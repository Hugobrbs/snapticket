import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("./capture", async () => {
  const { fakeScreenshot } = await import("./test-utils");
  return { captureViewport: vi.fn(async () => fakeScreenshot()), preloadCapture: vi.fn() };
});

import { init } from "./index";
import { $, $$, button, callsTo, flush, header, jsonBody, routed, shadow, type, wait, type FetchHandler } from "./test-utils";
import type { SnapticketInstance, SnapticketOptions } from "./types";

let instance: SnapticketInstance | undefined;

beforeEach(() => {
  document.body.innerHTML = `<main><button id="export">Exporter</button></main>`;
  localStorage.clear();
});
afterEach(() => {
  instance?.destroy();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const options = (extra: Partial<SnapticketOptions> = {}): SnapticketOptions => ({
  endpoint: "/api/snapticket",
  project: "demo",
  locale: "fr",
  env: "recette",
  release: "abc123",
  ...extra,
});

function serve(actions: Record<string, FetchHandler>, report: FetchHandler = () => Response.json({ id: "1" }, { status: 201 })) {
  const fetchMock = routed(report, (url, init) => {
    const handler = actions[url.searchParams.get("action")!];
    return handler ? handler(url, init) : Response.json({ error: "inconnu" }, { status: 404 });
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

const SIMILAR = [
  { id: "t-3", key: "APP-3", url: "https://multica.test/i/3", title: "Export CSV vide", status: "in_progress", createdAt: "2026-12-01T10:00:00Z" },
  { id: "t-9", title: "Bouton export lent", status: "open", createdAt: "2026-12-02T10:00:00Z" },
];

describe("Tickets proches", () => {
  it("cherche à l'ouverture du formulaire, puis à la saisie du titre (anti-rebond 600 ms)", async () => {
    const fetchMock = serve({ similar: () => Response.json({ matches: [] }) });
    instance = init(options());
    instance.open("page");
    await flush();
    await vi.waitFor(() => expect(callsTo(fetchMock, "similar")).toHaveLength(1));
    const [url, first] = callsTo(fetchMock, "similar")[0]!;
    expect(new URL(url).searchParams.get("project")).toBe("demo");
    expect(jsonBody(first)).toEqual({ type: "bug", page: { url: location.href } });
    expect(header(first, "x-snapticket-key")).toBeNull();

    type($("input[name=title]"), "Exp");
    await wait(300);
    type($("input[name=title]"), "Export vide");
    await wait(300);
    expect(callsTo(fetchMock, "similar")).toHaveLength(1); // toujours dans l'anti-rebond
    await wait(400);
    expect(callsTo(fetchMock, "similar")).toHaveLength(2);
    expect(jsonBody(callsTo(fetchMock, "similar")[1]![1]).title).toBe("Export vide");
  });

  it("annule la recherche précédente quand une nouvelle part", async () => {
    const signals: AbortSignal[] = [];
    serve({
      similar: (_url, init) => {
        signals.push(init.signal!);
        return new Promise<Response>(() => {});
      },
    });
    instance = init(options());
    instance.open("page");
    await flush();
    type($("input[name=title]"), "Export");
    await wait(650);
    expect(signals).toHaveLength(2);
    expect(signals[0]!.aborted).toBe(true);
    expect(signals[1]!.aborted).toBe(false);
  });

  it("encart : clé, titre, statut, lien ; « Ajouter à ce ticket » commente au lieu de créer", async () => {
    const fetchMock = serve({
      similar: () => Response.json({ matches: SIMILAR }),
      comment: () => Response.json({ ok: true, url: "https://multica.test/i/3#c1" }, { status: 201 }),
    });
    const onSubmitted = vi.fn();
    instance = init(options({ onSubmitted }));
    instance.open("page");
    await vi.waitFor(() => expect($(".similar").hidden).toBe(false));
    expect($(".similar-title").textContent).toContain("C'est peut-être déjà signalé");
    const items = $$(".similar-item");
    expect(items).toHaveLength(2);
    expect(items[0]!.querySelector(".ticket-key")!.textContent).toBe("APP-3");
    expect(items[0]!.querySelector(".similar-text")!.textContent).toBe("Export CSV vide");
    expect(items[0]!.querySelector(".status")!.textContent).toBe("En cours");
    expect(items[0]!.querySelector<HTMLAnchorElement>("a")!.href).toBe("https://multica.test/i/3");
    expect(items[1]!.querySelector("a")).toBeNull();
    expect($(".sr-only[role=status]").textContent).toBe("2 tickets similaires déjà signalés");

    type($("input[name=title]"), "Export vide");
    type($("textarea[name=description]"), "Le fichier ne contient que l'en-tête.");
    items[0]!.querySelector("button")!.click();
    await vi.waitFor(() => expect(callsTo(fetchMock, "comment")).toHaveLength(1));
    const [, comment] = callsTo(fetchMock, "comment")[0]!;
    expect(jsonBody(comment)).toEqual({
      ticketId: "t-3",
      message: "Export vide\n\nLe fichier ne contient que l'en-tête.",
      context: { url: location.href, env: "recette", release: "abc123", userAgent: navigator.userAgent },
    });
    expect(header(comment, "x-snapticket-key")).toMatch(/^[A-Za-z0-9_-]{43}$/);
    await vi.waitFor(() => expect(shadow().querySelector(".toast")?.textContent).toContain("Ajouté au ticket APP-3"));
    expect($<HTMLAnchorElement>(".toast a").href).toBe("https://multica.test/i/3#c1");
    expect(callsTo(fetchMock, null)).toHaveLength(0); // aucun nouveau ticket
    expect(onSubmitted).not.toHaveBeenCalled();
  });

  it("sans titre ni description, le commentaire dit « Constaté à nouveau. »", async () => {
    const fetchMock = serve({
      similar: () => Response.json({ matches: SIMILAR }),
      comment: () => Response.json({ ok: true }, { status: 201 }),
    });
    instance = init(options());
    instance.open("page");
    await vi.waitFor(() => expect($(".similar").hidden).toBe(false));
    button("Ajouter à ce ticket")!.click();
    await vi.waitFor(() => expect(callsTo(fetchMock, "comment")).toHaveLength(1));
    expect(jsonBody(callsTo(fetchMock, "comment")[0]![1]).message).toBe("Constaté à nouveau.");
    // Pas d'URL renvoyée : le lien du ticket trouvé.
    await vi.waitFor(() => expect($<HTMLAnchorElement>(".toast a").href).toBe("https://multica.test/i/3"));
  });

  it("échec du commentaire : erreur affichée, saisie gardée, bouton rendu", async () => {
    serve({ similar: () => Response.json({ matches: SIMILAR }), comment: () => Response.json({ error: "x" }, { status: 500 }) });
    const onError = vi.fn();
    instance = init(options({ onError }));
    instance.open("page");
    await vi.waitFor(() => expect($(".similar").hidden).toBe(false));
    type($("input[name=title]"), "Export vide");
    button("Ajouter à ce ticket")!.click();
    await vi.waitFor(() => expect(onError).toHaveBeenCalled());
    expect($(".error").textContent).toContain("L'ajout au ticket a échoué");
    expect(button("Ajouter à ce ticket")!.disabled).toBe(false);
    expect($<HTMLInputElement>("input[name=title]").value).toBe("Export vide");
  });

  it("silencieux si l'endpoint ne connaît pas l'action, et ne redemande plus", async () => {
    const fetchMock = serve({}); // tout répond 404
    const onError = vi.fn();
    instance = init(options({ onError }));
    instance.open("page");
    await vi.waitFor(() => expect(callsTo(fetchMock, "similar")).toHaveLength(1));
    await flush();
    type($("input[name=title]"), "Export vide");
    await wait(650);
    expect(callsTo(fetchMock, "similar")).toHaveLength(1);
    expect($(".similar").hidden).toBe(true);
    expect($(".error").hidden).toBe(true);
    expect(onError).not.toHaveBeenCalled();
  });
});

const MINE = [
  { id: "t-1", key: "APP-1", url: "https://multica.test/i/1", title: "Libellé tronqué", type: "bug", status: "done", statusLabel: "Done", createdAt: "2026-12-01T10:00:00Z" },
  { id: "t-2", key: "APP-2", url: "https://multica.test/i/2", title: "Export CSV vide", type: "bug", status: "to_validate", statusLabel: "In review", createdAt: "2026-12-02T10:00:00Z" },
];

describe("Mes retours", () => {
  it("open('mine') liste les tickets (à valider d'abord) avec pastille de statut et lien", async () => {
    const fetchMock = serve({ mine: () => Response.json({ tickets: MINE }) });
    instance = init(options());
    instance.open("mine");
    await vi.waitFor(() => expect($$(".ticket")).toHaveLength(2));
    const [url, request] = callsTo(fetchMock, "mine")[0]!;
    expect(request.method).toBe("GET");
    expect(new URL(url).searchParams.get("project")).toBe("demo");
    expect(header(request, "x-snapticket-key")).toBe(localStorage.getItem("snapticket:key"));

    const dialog = $(".dialog.mine");
    expect(dialog.getAttribute("role")).toBe("dialog");
    expect(shadow().getElementById("snapticket-mine-heading")!.textContent).toBe("Mes retours");
    const [first, second] = $$(".ticket");
    expect(first!.querySelector(".ticket-key")!.textContent).toBe("APP-2");
    expect(first!.querySelector(".status")!.textContent).toBe("À valider");
    expect(first!.classList.contains("waiting")).toBe(true);
    expect(second!.querySelector(".status")!.textContent).toBe("Terminé");
    expect(second!.querySelector<HTMLAnchorElement>("a")!.href).toBe("https://multica.test/i/1");
    expect(second!.querySelector("button")).toBeNull(); // rien à valider
    expect($<HTMLButtonElement>("button.launcher").hidden).toBe(true);
  });

  it("Valider : action validate, puis la liste est rafraîchie", async () => {
    let tickets = MINE;
    const fetchMock = serve({
      mine: () => Response.json({ tickets }),
      validate: () => {
        tickets = MINE.map((ticket) => ({ ...ticket, status: "done" }));
        return Response.json({ status: "done" });
      },
    });
    instance = init(options());
    instance.open("mine");
    await vi.waitFor(() => expect(button("Valider")).not.toBeNull());
    button("Valider")!.click();
    await vi.waitFor(() => expect($(".mine-status").textContent).toBe("Merci ! Ticket validé."));
    const [, validate] = callsTo(fetchMock, "validate")[0]!;
    expect(jsonBody(validate)).toEqual({ ticketId: "t-2" });
    expect(header(validate, "x-snapticket-key")).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(callsTo(fetchMock, "mine")).toHaveLength(2);
    expect(button("Valider")).toBeNull();
    expect(shadow().activeElement?.id).toBe("snapticket-mine-heading");
  });

  it("Toujours KO : message facultatif, action reopen", async () => {
    const fetchMock = serve({ mine: () => Response.json({ tickets: MINE }), reopen: () => Response.json({ status: "open" }) });
    instance = init(options());
    instance.open("mine");
    await vi.waitFor(() => expect(button("Toujours KO")).not.toBeNull());
    const reopen = $<HTMLFormElement>(".reopen");
    expect(reopen.hidden).toBe(true);
    button("Toujours KO")!.click();
    expect(reopen.hidden).toBe(false);
    const message = reopen.querySelector("textarea")!;
    expect(shadow().activeElement).toBe(message);
    message.value = "Toujours vide sous Firefox";
    reopen.dispatchEvent(new Event("submit", { cancelable: true }));
    await vi.waitFor(() => expect($(".mine-status").textContent).toBe("Ticket renvoyé en correction."));
    expect(jsonBody(callsTo(fetchMock, "reopen")[0]![1])).toEqual({ ticketId: "t-2", message: "Toujours vide sous Firefox" });
  });

  it("échec d'une action : message, boutons rendus", async () => {
    serve({ mine: () => Response.json({ tickets: MINE }), validate: () => Response.json({ error: "x" }, { status: 502 }) });
    instance = init(options());
    instance.open("mine");
    await vi.waitFor(() => expect(button("Valider")).not.toBeNull());
    button("Valider")!.click();
    await vi.waitFor(() => expect($(".mine-status").textContent).toBe("L'action a échoué, réessayez."));
    expect(button("Valider")!.disabled).toBe(false);
    expect(button("Toujours KO")!.disabled).toBe(false);
  });

  it("point sur le lanceur 3 s après l'init quand un ticket attend une validation", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const fetchMock = serve({ mine: () => Response.json({ tickets: MINE }) });
    instance = init(options());
    const dot = $(".launcher-dot");
    expect(dot.hidden).toBe(true);
    await vi.advanceTimersByTimeAsync(2900);
    expect(callsTo(fetchMock, "mine")).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(100);
    await vi.waitFor(() => expect(dot.hidden).toBe(false));
    expect($("button.launcher").getAttribute("aria-label")).toBe("Signaler (1 retour à valider)");

    // À l'ouverture : nouvelle requête, et l'entrée « Mes retours » de la barre porte le compte.
    $<HTMLButtonElement>("button.launcher").click();
    await vi.waitFor(() => expect(callsTo(fetchMock, "mine")).toHaveLength(2));
    const entry = button("Mes retours1")!;
    expect(entry.getAttribute("aria-label")).toBe("Mes retours (1 retour à valider)");
    entry.click();
    expect(shadow().querySelector(".overlay")).toBeNull();
    await vi.waitFor(() => expect($$(".ticket")).toHaveLength(2));
  });

  it("barre de sélection : le compte s'affiche quand la réponse arrive, même si rien n'attendait avant", async () => {
    let tickets = [MINE[0]!];
    const fetchMock = serve({ mine: () => Response.json({ tickets }) });
    instance = init(options());
    tickets = MINE; // l'équipe vient de passer un ticket « à valider »
    $<HTMLButtonElement>("button.launcher").click();
    await vi.waitFor(() => expect(callsTo(fetchMock, "mine")).toHaveLength(1));
    await vi.waitFor(() => expect(button("Mes retours1")).toBeTruthy());
    expect(button("Mes retours1")!.getAttribute("aria-label")).toBe("Mes retours (1 retour à valider)");
  });

  it("silencieux si l'endpoint ne connaît pas l'action : pas de point, entrée retirée, panneau explicite", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const fetchMock = serve({});
    const onError = vi.fn();
    instance = init(options({ onError }));
    $<HTMLButtonElement>("button.launcher").click();
    expect(button("Mes retours")).not.toBeNull(); // pas encore de réponse
    instance.close();
    await vi.advanceTimersByTimeAsync(3000);
    await vi.waitFor(() => expect(callsTo(fetchMock, "mine").length).toBeGreaterThan(0));
    await vi.advanceTimersByTimeAsync(250);
    expect($(".launcher-dot").hidden).toBe(true);
    expect(onError).not.toHaveBeenCalled();
    const calls = callsTo(fetchMock, "mine").length;
    instance.open();
    expect(callsTo(fetchMock, "mine")).toHaveLength(calls); // plus redemandé
    expect(button("Mes retours")).toBeNull();
    instance.close();
    await vi.advanceTimersByTimeAsync(250);

    instance.open("mine");
    await vi.waitFor(() => expect($(".mine-status").textContent).toBe("Le suivi des retours n'est pas activé sur ce serveur."));
  });

  it("panneau et styles chargés à la demande ; fermé pendant le chargement, il n'apparaît pas", async () => {
    serve({ mine: () => Response.json({ tickets: MINE }) });
    instance = init(options());
    expect(shadow().adoptedStyleSheets).toHaveLength(1);
    instance.open("mine");
    instance.close();
    await wait(50);
    expect(shadow().querySelector(".dialog.mine")).toBeNull();
    expect($<HTMLButtonElement>("button.launcher").hidden).toBe(false);

    instance.open("mine");
    await vi.waitFor(() => expect($$(".ticket")).toHaveLength(2));
    expect(shadow().adoptedStyleSheets).toHaveLength(2);
  });

  it("Échap ferme le panneau ; « Nouveau retour » lance la sélection", async () => {
    serve({ mine: () => Response.json({ tickets: [] }) });
    instance = init(options());
    instance.open("mine");
    await vi.waitFor(() => expect($(".mine-status").textContent).toBe("Aucun retour pour l'instant."));
    button("Nouveau retour")!.click();
    expect(shadow().querySelector(".overlay")).not.toBeNull();
    expect(shadow().querySelector(".dialog.mine")).toBeNull();
    instance.close();
    await wait(250);

    instance.open("mine");
    await vi.waitFor(() => expect(shadow().querySelector(".dialog.mine")).not.toBeNull());
    $(".dialog.mine").dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, composed: true }));
    expect(shadow().querySelector(".backdrop")?.classList.contains("leaving")).toBe(true);
    expect($<HTMLButtonElement>("button.launcher").hidden).toBe(false);
  });
});

describe("rapport : étapes de reproduction", () => {
  it("jointes avec les infos techniques, sans ce qui vient du widget ; retirées si la case est décochée", async () => {
    const fetchMock = serve({});
    instance = init(options());
    document.querySelector<HTMLButtonElement>("#export")!.click();
    history.pushState({}, "", "/factures?page=2");
    instance.open("page");
    await flush();
    type($("input[name=title]"), "Export vide");
    $<HTMLFormElement>(".dialog form").dispatchEvent(new Event("submit", { cancelable: true }));
    await vi.waitFor(() => expect(callsTo(fetchMock, null)).toHaveLength(1));
    const body = callsTo(fetchMock, null)[0]![1].body as FormData;
    const report = JSON.parse(await (body.get("report") as Blob).text());
    expect(report.steps.map((step: { type: string; label: string }) => `${step.type} ${step.label}`)).toEqual([
      expect.stringMatching(/^navigate \//),
      "click button « Exporter »",
      "navigate /factures?page=2",
    ]);
    history.replaceState({}, "", "/");
  });

  it("case « infos techniques » décochée : pas d'étapes", async () => {
    const fetchMock = serve({});
    instance = init(options());
    document.querySelector<HTMLButtonElement>("#export")!.click();
    instance.open("page");
    await flush();
    expect($("label.check").textContent).toMatch(/^Joindre \d+ étapes?$/); // le compte exact de ce qui part
    const technical = $<HTMLInputElement>("input[name=technical]");
    technical.checked = false;
    technical.dispatchEvent(new Event("change"));
    type($("input[name=title]"), "Export vide");
    $<HTMLFormElement>(".dialog form").dispatchEvent(new Event("submit", { cancelable: true }));
    await vi.waitFor(() => expect(callsTo(fetchMock, null)).toHaveLength(1));
    const body = callsTo(fetchMock, null)[0]![1].body as FormData;
    expect(JSON.parse(await (body.get("report") as Blob).text()).steps).toBeUndefined();
  });

  it("« Voir » montre ce qui part, étape par étape, et le relit à chaque ouverture", async () => {
    serve({});
    instance = init(options());
    document.querySelector<HTMLButtonElement>("#export")!.click();
    instance.open("page");
    await flush();
    const toggle = $<HTMLButtonElement>(".log-toggle");
    const logs = $(".logs");
    expect(logs.hidden).toBe(true);
    toggle.click();
    expect(logs.hidden).toBe(false);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    const before = $$(".log").length;
    expect($$(".log").at(-1)!.textContent).toMatch(/^Clic.*Exporter/);
    toggle.click();
    await vi.waitFor(() => expect(logs.hidden).toBe(true)); // après sa fermeture animée
    document.querySelector<HTMLButtonElement>("#export")!.click();
    toggle.click();
    expect($$(".log")).toHaveLength(before + 1);
    expect($("label.check").textContent).toContain(String(before + 1));
  });

  it("option steps: false : rien n'est enregistré", async () => {
    const push = history.pushState;
    instance = init(options({ steps: false }));
    expect(history.pushState).toBe(push);
  });
});
