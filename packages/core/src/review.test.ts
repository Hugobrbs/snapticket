import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { $, $$, button, callsTo, fakeScreenshot, flush, jsonBody, reportOf, routed, shadow, submitForm, type, wait } from "./test-utils";

vi.mock("./capture", () => ({ captureViewport: vi.fn(async () => fakeScreenshot()), preloadCapture: vi.fn() }));

import { init } from "./init";
import type { SnapticketInstance, SnapticketOptions } from "./types";

const target = { projectId: "p", review: { status: "in_review" } };
const states = ["validated", "question", "pending", "answered", "bug", "retest"];
const rows = () => states.map((state, i) => ({ id: `t${i}`, key: `APP-${i}`, title: `Ticket ${state}`, state, statusLabel: "In Review", updatedAt: new Date().toISOString() }));
const detail = (over: object = {}) => ({
  ...rows()[2]!,
  url: "https://tickets.test/2",
  description: "**Description** <img src=x>",
  criteria: [{ text: "Le bouton est visible", steps: ["Quand je clique", "Alors ça marche"] }, { text: "Le fichier est en CSV" }],
  messages: [],
  ...over,
});

let instance: SnapticketInstance | undefined;
let current: ReturnType<typeof detail>;
let listStatus = 200;
let writes: { status: number; body: object };
let mock: ReturnType<typeof routed>;

function start(options: Partial<SnapticketOptions> = {}) {
  instance = init({ endpoint: "https://hub.test/v1", project: "app", locale: "fr", target, user: { name: "Zoé" }, ...options });
}
const open = async () => {
  instance!.open("review");
  await vi.waitFor(() => expect($(".review-panel")).toBeTruthy());
  await vi.waitFor(() => expect($(".review-panel .spinner")).toBeNull());
};
const openTicket = async () => {
  await open();
  $<HTMLElement>('[data-ticket="t2"]').click();
  await vi.waitFor(() => expect($(".review-foot").hidden).toBe(false));
};

beforeEach(() => {
  sessionStorage.clear();
  localStorage.clear();
  current = detail();
  listStatus = 200;
  writes = { status: 201, body: { id: "t2", key: "APP-2", agentNotified: true } };
  mock = routed(
    () => Response.json({ id: "t2", key: "APP-2", agentNotified: true }, { status: 201 }),
    (url) => {
      const action = url.searchParams.get("action");
      if (action === "review") return Response.json(listStatus === 200 ? { tickets: rows(), truncated: false } : { error: "non" }, { status: listStatus });
      if (action === "review-ticket") return Response.json({ ticket: current });
      if (action?.startsWith("review-")) return Response.json(writes.body, { status: writes.status });
      return Response.json({ error: "inconnu" }, { status: 404 });
    },
  );
  vi.stubGlobal("fetch", mock);
});
afterEach(() => {
  instance?.destroy();
  instance = undefined;
  vi.unstubAllGlobals();
});

describe("panneau de recette", () => {
  it("n'apparaît que si l'app désigne une colonne", () => {
    start({ target: { projectId: "p" } });
    expect($(".review-open")).toBeNull();
    instance!.destroy();
    start({ review: false });
    expect($(".review-open")).toBeNull();
    instance!.destroy();
    start();
    expect($(".review-open")).toBeTruthy();
  });

  it("liste les tickets par état, ce qui attend le testeur d'abord, et filtre", async () => {
    start();
    await open();
    expect(jsonBody(callsTo(mock, "review")[0]![1])).toEqual({ target });
    expect($$(".review-row .state").map((el) => el.textContent)).toEqual([
      "Réponse reçue", "À retester", "À tester", "Question en attente", "Bug signalé", "Validé",
    ]);
    expect($(".subtitle").textContent).toBe("1 validé sur 6");
    $<HTMLElement>('[data-filter="question"]').click();
    expect($$(".review-row")).toHaveLength(2);
    $<HTMLElement>(".review-panel [aria-label='Fermer']").click();
    expect($(".review-count").textContent).toBe("3");
  });

  it("juge les critères, garde les avis après une navigation, et valide avec eux", async () => {
    start();
    await openTicket();
    expect($(".review-panel img")).toBeNull();
    $<HTMLElement>('[data-check="0-1"]').click();
    expect($('[data-check="0-1"]').getAttribute("aria-pressed")).toBe("true");
    instance!.destroy();
    // Autre page de l'app : le panneau revient sur le même ticket, sans prendre le focus.
    start();
    await vi.waitFor(() => expect($('[data-check="0-1"]')?.getAttribute("aria-pressed")).toBe("true"));
    expect(document.activeElement).toBe(document.body);
    button("Valider")!.click();
    await vi.waitFor(() => expect(callsTo(mock, "review-validate")).toHaveLength(1));
    expect(jsonBody(callsTo(mock, "review-validate")[0]![1])).toEqual({ target, requestId: expect.any(String), ticketId: "t2", criteria: [{ text: "Le bouton est visible", ok: true }] });
    await vi.waitFor(() => expect($(".review-notice").textContent).toContain("APP-2 validé"));
  });

  it("critère non conforme : « Valider » demande confirmation", async () => {
    start();
    await openTicket();
    $<HTMLElement>('[data-check="1-0"]').click();
    button("Valider")!.click();
    await flush();
    expect(callsTo(mock, "review-validate")).toHaveLength(0);
    expect($(".review-notice").textContent).toContain("Un critère est marqué non conforme");
    button("Valider quand même")!.click();
    await vi.waitFor(() => expect(callsTo(mock, "review-validate")).toHaveLength(1));
  });

  it("question : envoyée à l'agent, puis sa réponse s'affiche en Markdown", async () => {
    start();
    await openTicket();
    button("Question")!.click();
    type($<HTMLTextAreaElement>(".composer textarea"), "Et la TVA ?");
    current = detail({ state: "question", messages: [{ id: "1", author: "tester", outcome: "question", text: "Et la TVA ?", createdAt: "" }] });
    $<HTMLFormElement>(".composer").dispatchEvent(new Event("submit", { cancelable: true }));
    await vi.waitFor(() => expect($(".waiting")).toBeTruthy());
    expect(jsonBody(callsTo(mock, "review-question")[0]![1])).toEqual({ target, requestId: expect.any(String), ticketId: "t2", message: "Et la TVA ?" });
    expect($(".review-notice").textContent).toBe("Question envoyée à l'agent.");

    current = detail({ state: "answered", messages: [...current.messages, { id: "2", author: "agent", name: "Dev", text: "C'est **voulu**.", createdAt: "" }] as never });
    document.dispatchEvent(new Event("visibilitychange"));
    await vi.waitFor(() => expect($(".from-agent strong")?.textContent).toBe("voulu"));
    expect($(".review-notice").textContent).toBe("Une réponse est arrivée.");
  });

  it("le dit quand l'agent n'a pas été appelé, ou quand l'envoi échoue sans perdre la saisie", async () => {
    start();
    await openTicket();
    button("Question")!.click();
    type($<HTMLTextAreaElement>(".composer textarea"), "Alors ?");
    writes = { status: 502, body: { error: "non" } };
    $<HTMLFormElement>(".composer").dispatchEvent(new Event("submit", { cancelable: true }));
    await vi.waitFor(() => expect($(".review-notice").textContent).toBe("L'envoi a échoué. Réessayez."));
    expect($<HTMLTextAreaElement>(".composer textarea").value).toBe("Alors ?");
    expect($(".review-foot").inert).toBe(false);
    writes = { status: 201, body: { id: "t2", agentNotified: false } };
    $<HTMLFormElement>(".composer").dispatchEvent(new Event("submit", { cancelable: true }));
    await vi.waitFor(() => expect($(".review-notice").textContent).toContain("aucun agent n'a été appelé"));
    // Le même envoi, réessayé, garde son identifiant : le serveur ne le poste qu'une fois.
    const [first, second] = callsTo(mock, "review-question").map(([, init]) => jsonBody(init) as { requestId: string });
    expect(second!.requestId).toBe(first!.requestId);
  });

  it("pendant un envoi, « Retour » n'emmène pas sur un autre ticket", async () => {
    start();
    await openTicket();
    button("Valider")!.click();
    $<HTMLElement>('[aria-label="Retour à la liste"]').click();
    expect($$(".review-row")).toHaveLength(0);
    await vi.waitFor(() => expect($(".review-notice").textContent).toContain("APP-2 validé"));
  });

  it("un rafraîchissement garde le focus, et la confirmation demandée", async () => {
    start();
    await openTicket();
    $<HTMLElement>('[data-check="1-0"]').click();
    button("Valider")!.click();
    button("Valider quand même")!.focus();
    const refreshed = async () => {
      const before = callsTo(mock, "review-ticket").length;
      document.dispatchEvent(new Event("visibilitychange"));
      await vi.waitFor(() => expect(callsTo(mock, "review-ticket").length).toBeGreaterThan(before));
      await flush();
    };
    const same = button("Valider quand même");
    await refreshed();
    expect(button("Valider quand même")).toBe(same); // rien de neuf : rien n'est redessiné
    current = detail({ messages: [{ id: "9", author: "team", text: "Vu", createdAt: "" }] as never });
    await refreshed();
    await vi.waitFor(() => expect($$(".bubble")).toHaveLength(1));
    expect(button("Valider quand même")).toBeTruthy();
    expect(shadow().activeElement).toBe(button("Valider quand même"));
  });

  it("critères réécrits, même nombre : les anciens avis ne s'appliquent plus", async () => {
    start();
    await openTicket();
    $<HTMLElement>('[data-check="0-1"]').click();
    instance!.destroy();
    current = detail({ criteria: [{ text: "Autre chose" }, { text: "Le fichier est en CSV" }] as never });
    start();
    await vi.waitFor(() => expect($('[data-check="0-1"]')).toBeTruthy());
    expect($('[data-check="0-1"]').getAttribute("aria-pressed")).toBe("false");
  });

  it("autre testeur après un rechargement : ni ses avis ni son ticket", async () => {
    for (const late of [false, true]) {
      sessionStorage.clear();
      start();
      await openTicket();
      $<HTMLElement>('[data-check="0-1"]').click();
      instance!.destroy();
      start({ user: late ? undefined : { name: "Ali" } });
      if (late) instance!.setUser({ name: "Ali" }); // utilisateur connu après coup
      await wait(250);
      expect($(".review-panel")).toBeNull();
      expect(sessionStorage.getItem("snapticket:review:app")).not.toContain("t2");
      instance!.destroy();
    }
  });

  it("bug : le formulaire habituel, rattaché au ticket, puis retour au ticket", async () => {
    start();
    await openTicket();
    $<HTMLElement>('[data-check="1-0"]').click();
    button("Bug")!.click();
    await vi.waitFor(() => expect($(".hint")).toBeTruthy());
    expect($(".review-panel")).toBeNull();
    button("Page entière")!.click();
    await vi.waitFor(() => expect($(".dialog.report")).toBeTruthy());
    expect($(".dialog h2").textContent).toBe("Bug sur APP-2");
    expect($(".types")).toBeNull();
    expect(callsTo(mock, "similar")).toHaveLength(0);
    type($<HTMLInputElement>("input.title"), "Le fichier est vide");
    submitForm();
    await vi.waitFor(() => expect(callsTo(mock, null)).toHaveLength(1));
    const report = await reportOf(callsTo(mock, null)[0]![1]);
    expect(report).toMatchObject({ type: "bug", review: { ticketId: "t2", criteria: [{ text: "Le fichier est en CSV", ok: false }] }, target });
    await vi.waitFor(() => expect($(".review-panel")).toBeTruthy());
    expect($(".toast").textContent).toContain("Bug ajouté à APP-2, l'agent est prévenu");
  });

  it("Échap : de la sélection au ticket, du ticket à la liste, de la liste à la fermeture", async () => {
    start();
    await openTicket();
    button("Bug")!.click();
    await vi.waitFor(() => expect($(".hint")).toBeTruthy());
    const escape = (el: EventTarget) => el.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, composed: true, cancelable: true }));
    escape(document.body);
    await vi.waitFor(() => expect($(".review-foot")?.hidden).toBe(false));
    // L'Échap de l'app lui appartient.
    escape(document.body);
    expect($(".review-foot").hidden).toBe(false);
    escape($(".review-panel h2"));
    await vi.waitFor(() => expect($$(".review-row")).toHaveLength(6));
    escape($(".review-panel h2"));
    await wait(250);
    expect($(".review-panel")).toBeNull();
    expect($(".launcher").hidden).toBe(false);
  });

  it("explique un refus : testeur non identifié, serveur sans recette", async () => {
    start();
    listStatus = 403;
    await open();
    expect($(".review-empty").textContent).toContain("réservée aux testeurs identifiés");
    listStatus = 501;
    button("Réessayer")!.click();
    await vi.waitFor(() => expect($(".review-empty").textContent).toContain("n'est pas activée"));
  });

  it("changement de testeur : le panneau se ferme et les avis sont oubliés", async () => {
    start();
    await openTicket();
    $<HTMLElement>('[data-check="0-1"]').click();
    instance!.setUser({ name: "Ali" });
    await wait(250);
    expect($(".review-panel")).toBeNull();
    expect(sessionStorage.getItem("snapticket:review:app")).not.toContain("t2");
  });
});
