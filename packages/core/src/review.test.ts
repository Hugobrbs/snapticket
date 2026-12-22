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
    expect($(".review-progress").textContent).toBe("1 / 6");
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

  it("ticket commencé : « En cours » dans la fiche et la liste, en tête, même dans un nouvel onglet", async () => {
    start();
    await openTicket();
    expect($(".review-detail .state, .review-panel .state").textContent).toBe("À tester");
    $<HTMLElement>('[data-check="0-1"]').click();
    expect($(".review-panel .state-started").textContent).toBe("En cours 1/2");
    $<HTMLElement>(".review-panel [aria-label='Retour']")?.click();
    instance!.destroy();
    sessionStorage.clear(); // nouvel onglet
    start();
    await open();
    expect($$(".review-row .state").map((el) => el.textContent)).toEqual(["Réponse reçue", "En cours 1/2", "À retester", "Question en attente", "Bug signalé", "Validé"]);
    $<HTMLElement>('[data-ticket="t2"]').click();
    await vi.waitFor(() => expect($('[data-check="0-1"]')).toBeTruthy());
    $<HTMLElement>('[data-check="0-1"]').click(); // avis retiré : plus commencé
    expect($(".review-panel .state").textContent).toBe("À tester");
  });

  it("question envoyée : elle est tout de suite dans le fil, et n'y rejoue pas son entrée quand le serveur la renvoie", async () => {
    start();
    await openTicket();
    button("Question")!.click();
    type($<HTMLTextAreaElement>(".composer textarea"), "Et la TVA ?");
    $<HTMLFormElement>(".composer").dispatchEvent(new Event("submit", { cancelable: true }));
    await vi.waitFor(() => expect($(".bubble.new")?.textContent).toContain("Et la TVA ?"));
    current = detail({ state: "question", messages: [{ id: "srv", author: "tester", outcome: "question", text: "Et la TVA ?", createdAt: "2026-12-01T00:00:00Z" }] });
    await vi.waitFor(() => expect($(".bubble.new")).toBeNull(), { timeout: 2000 });
    expect($$(".bubble")).toHaveLength(1);
  });

  it("réponse de l'agent : on répond dessous, Entrée envoie, et le texte survit à un rafraîchissement", async () => {
    current = detail({ state: "answered", messages: [
      { id: "1", author: "tester", outcome: "question", text: "Et la TVA ?", createdAt: "" },
      { id: "2", author: "agent", name: "Robin", text: "Sur quelle page ?", createdAt: "" },
    ] });
    start();
    await openTicket();
    const input = () => $<HTMLTextAreaElement>(".reply textarea");
    expect(input().placeholder).toBe("Répondre à Robin");
    expect($<HTMLButtonElement>(".reply-send").disabled).toBe(true);
    input().focus();
    type(input(), "Le panier");
    $<HTMLElement>('[data-check="0-1"]').click(); // tout est redessiné
    expect(input().value).toBe("Le panier");
    const press = (shiftKey: boolean) => input().dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", shiftKey, bubbles: true, cancelable: true }));
    press(true);
    await flush();
    expect(callsTo(mock, "review-question")).toHaveLength(0);
    press(false);
    await vi.waitFor(() => expect($(".review-notice").textContent).toBe("Réponse envoyée à l'agent."));
    expect(jsonBody(callsTo(mock, "review-question")[0]![1])).toMatchObject({ ticketId: "t2", message: "Le panier", reply: true });
    expect($$(".bubble").at(-1)!.textContent).toContain("Le panier");
    expect(input()).toBeNull(); // la balle est chez l'agent
    expect($(".waiting")).toBeTruthy();
  });

  it("réponse refusée : le texte reste, prêt à repartir", async () => {
    current = detail({ state: "answered", messages: [{ id: "2", author: "agent", text: "Où ?", createdAt: "" }] });
    start();
    await openTicket();
    writes = { status: 502, body: { error: "non" } as never };
    type($<HTMLTextAreaElement>(".reply textarea"), "Le panier");
    $<HTMLFormElement>(".reply").dispatchEvent(new Event("submit", { cancelable: true }));
    await vi.waitFor(() => expect($(".review-notice").hidden).toBe(false));
    expect($<HTMLTextAreaElement>(".reply textarea").value).toBe("Le panier");
    expect($<HTMLButtonElement>(".reply-send").disabled).toBe(false);
  });

  it("beaucoup de tickets : des groupes, ce qui attend le testeur d'abord, et des pages", async () => {
    const states = ["validated", "pending", "answered"] as const;
    const many = Array.from({ length: 45 }, (_, i) => ({ ...rows()[0]!, id: `m${i}`, key: `APP-${i}`, title: `Ticket ${i}`, state: states[i % 3]! }));
    vi.stubGlobal("fetch", routed(() => Response.json({}), (url) => (url.searchParams.get("action") === "review" ? Response.json({ tickets: many, truncated: false }) : Response.json({ ticket: current }))));
    start();
    await open();
    const groups = () => $$(".review-group h3").map((el) => el.textContent);
    expect(groups()).toEqual(["Réponses reçues15", "À tester15"]);
    expect($$(".review-row")).toHaveLength(20);
    expect($(".review-pager").textContent).toBe("1 à 20 sur 45");
    expect($<HTMLButtonElement>('[data-page="-1"]').disabled).toBe(true);
    $<HTMLElement>('[data-page="1"]').click();
    expect(groups()).toEqual(["À tester15", "Validés15"]);
    $<HTMLElement>('[data-page="1"]').click();
    expect($(".review-pager").textContent).toBe("41 à 45 sur 45");
    expect($$(".review-row")).toHaveLength(5);
    $<HTMLElement>('[data-filter="validated"]').click();
    expect($(".review-pager")).toBeNull();
    expect(groups()).toEqual([]); // un seul groupe : le filtre suffit
  });

  it("envoi refusé par la limite : le temps à attendre est dit", async () => {
    start();
    await openTicket();
    writes = { status: 429, body: { error: "Too many", retryInMs: 120_000 } as never };
    button("Valider")!.click();
    await vi.waitFor(() => expect($(".review-notice").textContent).toContain("Réessayez dans 2 min"));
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
      expect(localStorage.getItem("snapticket:review:app")).not.toContain("t2");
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
    expect($(".picker")).toBeNull(); // déjà rattaché à un ticket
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

describe("garde-fous et description", () => {
  const quota = (remaining: number, reason = "unanswered") => ({ remaining, reason, resetInMs: remaining ? 0 : 40 * 60_000 });
  let left: object | undefined;
  beforeEach(() => {
    left = undefined;
    const inner = mock;
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      const res = await inner(input as string, init);
      return left && String(input).includes("review-ticket") ? Response.json({ ...(await res.json()), quota: left }) : res;
    });
  });

  it("dit combien de messages restent, puis met la discussion en pause", async () => {
    current = detail({ messages: [{ id: "m1", author: "tester", outcome: "question", text: "Pourquoi ?", createdAt: new Date().toISOString() }], state: "question" });
    left = quota(2);
    start();
    await openTicket();
    expect($(".quota").textContent).toBe("Encore 2 messages possibles avant d'avoir une réponse.");
    // Le même message, sans réponse : pas renvoyé.
    $<HTMLElement>('[data-act="ask"]').click();
    type($<HTMLTextAreaElement>("textarea[name=question]"), " Pourquoi ? ");
    $<HTMLFormElement>(".composer").requestSubmit();
    await flush();
    expect($(".review-notice").textContent).toContain("déjà envoyé");
    expect(callsTo(mock, "review-question")).toHaveLength(0);
    // Refus du serveur : la limite s'affiche, le texte reste.
    writes = { status: 429, body: { error: "Too many messages", retryInMs: 2400_000, quota: quota(0) } };
    type($<HTMLTextAreaElement>("textarea[name=question]"), "Et là ?");
    $<HTMLFormElement>(".composer").requestSubmit();
    await vi.waitFor(() => expect($(".review-notice").textContent).toContain("sinon dans 40 min"));
    expect($<HTMLTextAreaElement>("textarea[name=question]").value).toBe("Et là ?");
  });

  it("limite atteinte : « Question » dit pourquoi, « Bug » et « Valider » restent possibles", async () => {
    left = quota(0, "ticket");
    start();
    await openTicket();
    const ask = $<HTMLElement>('[data-act="ask"]');
    expect(ask.getAttribute("aria-disabled")).toBe("true");
    ask.click();
    expect($("textarea[name=question]")).toBeNull();
    expect($(".review-notice").textContent).toContain("écrire à nouveau dans 40 min");
    expect($('[data-act="bug"]').getAttribute("aria-disabled")).toBeNull();
    expect($('[data-act="validate"]').getAttribute("aria-disabled")).toBeNull();
  });

  it("description repliée quand il y a des critères, et gardée ouverte par un rafraîchissement", async () => {
    start();
    await openTicket();
    const toggle = () => $<HTMLElement>('[data-act="description"]');
    const content = () => $("#st-review-description");
    expect(content().hidden).toBe(true);
    toggle().click();
    expect(toggle().getAttribute("aria-expanded")).toBe("true");
    expect(content().hidden).toBe(false);
    current = detail({ messages: [{ id: "m2", author: "agent", text: "Voilà", createdAt: new Date().toISOString() }] });
    document.dispatchEvent(new Event("visibilitychange"));
    await vi.waitFor(() => expect($(".bubble")).toBeTruthy());
    expect(content().hidden).toBe(false);
    toggle().click();
    await vi.waitFor(() => expect(content().hidden).toBe(true)); // après son animation
  });
});

describe("rien ne se perd", () => {
  const answered = (over: object = {}) => detail({ state: "answered", messages: [{ id: "a1", author: "agent", name: "Robin", text: "Où ?", createdAt: "" }], ...over } as never);
  const reply = () => $<HTMLTextAreaElement>(".reply textarea");
  const send = (selector: string) => $<HTMLFormElement>(selector).dispatchEvent(new Event("submit", { cancelable: true }));
  const refresh = () => document.dispatchEvent(new Event("visibilitychange"));
  const escape = (el: EventTarget) => el.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, composed: true, cancelable: true }));
  const reopen = async () => {
    $<HTMLElement>('[data-ticket="t2"]').click();
    await vi.waitFor(() => expect($(".review-foot").hidden).toBe(false));
  };

  it("un texte commencé survit à la liste, à un bug abandonné et à un changement de page", async () => {
    current = answered();
    start();
    await openTicket();
    type(reply(), "Le panier");
    button("Question")!.click();
    type($<HTMLTextAreaElement>("[name=question]"), "Et la TVA ?");
    escape($(".composer"));
    escape($(".review-panel h2"));
    await vi.waitFor(() => expect($$(".review-row")).toHaveLength(6));
    await reopen();
    expect(reply().value).toBe("Le panier");
    button("Bug")!.click();
    await vi.waitFor(() => expect($(".hint")).toBeTruthy());
    escape(document.body);
    await vi.waitFor(() => expect(reply()?.value).toBe("Le panier"));
    instance!.destroy();
    start();
    await vi.waitFor(() => expect(reply()?.value).toBe("Le panier"));
    // La réponse part ; la question commencée reste.
    send(".reply");
    await vi.waitFor(() => expect($(".review-notice").textContent).toBe("Réponse envoyée à l'agent."));
    button("Question")!.click();
    expect($<HTMLTextAreaElement>("[name=question]").value).toBe("Et la TVA ?");
    instance!.setUser({ name: "Ali" });
    expect(sessionStorage.getItem("snapticket:review:app")).not.toContain("TVA");
  });

  it("une lecture partie avant l'envoi n'efface pas le message envoyé", async () => {
    current = answered();
    const old = Response.json({ ticket: current });
    let slow: ((res: Response) => void) | undefined;
    let hold = false;
    const inner = mock;
    vi.stubGlobal("fetch", (input: string, init?: RequestInit) =>
      hold && input.includes("action=review-ticket") ? ((hold = false), new Promise<Response>((resolve) => (slow = resolve))) : inner(input, init),
    );
    start();
    await openTicket();
    hold = true;
    refresh();
    await vi.waitFor(() => expect(slow).toBeTruthy());
    type(reply(), "Le panier");
    send(".reply");
    await vi.waitFor(() => expect($$(".bubble")).toHaveLength(2));
    slow!(old);
    await wait(20);
    expect($$(".bubble")).toHaveLength(2);
  });

  it("réponse du serveur perdue : le message arrivé quitte le champ", async () => {
    current = answered();
    start();
    await openTicket();
    writes = { status: 502, body: { error: "non" } as never };
    reply().focus();
    type(reply(), "Le panier");
    send(".reply");
    expect(shadow().activeElement).toBe($(".review-panel h2")); // pas dans l'app pendant l'envoi
    await vi.waitFor(() => expect($(".review-notice").textContent).toBe("L'envoi a échoué. Réessayez."));
    expect(shadow().activeElement).toBe(reply()); // et de retour dans le champ
    current = answered({ messages: [...current.messages, { id: "s", author: "tester", outcome: "question", text: "Le panier", createdAt: "" }], state: "question" });
    refresh();
    await vi.waitFor(() => expect($$(".bubble")).toHaveLength(2));
    current = answered({ messages: [...current.messages, { id: "a2", author: "agent", text: "Vu", createdAt: "" }] });
    refresh();
    await vi.waitFor(() => expect($$(".bubble")).toHaveLength(3));
    expect(reply().value).toBe("");
  });

  it("liste relue sans rien de neuf : la même ligne reste en place, avec le focus", async () => {
    const list = { tickets: rows(), truncated: false };
    const inner = mock;
    vi.stubGlobal("fetch", (input: string, init?: RequestInit) => (input.includes("action=review&") || input.endsWith("action=review") ? (void inner(input, init), Promise.resolve(Response.json(list))) : inner(input, init)));
    start();
    await open();
    const row = $<HTMLElement>('[data-ticket="t2"]');
    row.focus();
    const before = callsTo(mock, "review").length;
    refresh();
    await vi.waitFor(() => expect(callsTo(mock, "review").length).toBeGreaterThan(before));
    await flush();
    expect($('[data-ticket="t2"]')).toBe(row);
    expect(shadow().activeElement).toBe(row);
  });

  it("deux onglets : les avis de l'un n'effacent pas ceux de l'autre", async () => {
    const key = "snapticket:review:app";
    start();
    await openTicket();
    const { owner } = JSON.parse(sessionStorage.getItem(key)!) as { owner: string };
    localStorage.setItem(key, JSON.stringify({ checks: { t0: "abc:10" }, owner }));
    $<HTMLElement>('[data-check="0-1"]').click();
    const { checks } = JSON.parse(localStorage.getItem(key)!) as { checks: Record<string, string> };
    expect(checks).toEqual({ t0: "abc:10", t2: expect.stringMatching(/:1-$/) });
    // Avis d'un autre testeur : pas mélangés.
    localStorage.setItem(key, JSON.stringify({ checks: { t5: "abc:10" }, owner: "autre" }));
    $<HTMLElement>('[data-check="1-1"]').click();
    expect(localStorage.getItem(key)).not.toContain("t5");
  });

  it("saisie assistée (japonais, chinois) : Entrée valide le mot, sans envoyer", async () => {
    current = answered();
    start();
    await openTicket();
    type(reply(), "kagi");
    reply().dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", keyCode: 229, bubbles: true, cancelable: true } as KeyboardEventInit));
    await flush();
    expect(callsTo(mock, "review-question")).toHaveLength(0);
  });

  it("dictée coupée par le projet : pas de micro dans la réponse", async () => {
    current = answered();
    start({ dictation: false });
    await openTicket();
    expect($(".reply .voice")).toBeNull();
  });
});
