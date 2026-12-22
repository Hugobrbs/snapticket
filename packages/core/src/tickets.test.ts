import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("./capture", async () => {
  const { fakeScreenshot } = await import("./test-utils");
  return { captureViewport: vi.fn(async () => fakeScreenshot()), preloadCapture: vi.fn() };
});

import { init } from "./index";
import { $, $$, button, callsTo, flush, header, jsonBody, reportOf, routed, shadow, submitForm, type, wait, type FetchHandler } from "./test-utils";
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

const FOUND = [
  { id: "t-3", key: "APP-3", url: "https://multica.test/i/3", title: "Export CSV vide", status: "in_progress", createdAt: "2026-12-01T10:00:00Z" },
  { id: "t-9", title: "Bouton export lent", status: "open", createdAt: "2026-12-02T10:00:00Z" },
];

describe("Ajouter à un ticket existant", () => {
  const openForm = async (extra: Partial<SnapticketOptions> = {}) => {
    instance = init(options(extra));
    instance.open("page");
    await vi.waitFor(() => expect($(".picker")).not.toBeNull());
  };
  const search = async (query: string) => {
    if ($(".finder").hidden) button("Ajouter à un ticket existant")!.click();
    type($("input[name=ticket]"), query);
  };
  const key = (name: string, target = $("input[name=ticket]")) => target.dispatchEvent(new KeyboardEvent("keydown", { key: name, bubbles: true, composed: true, cancelable: true }));
  const sendButton = () => $("button[type=submit]");

  it("ne cherche rien tout seul ; la frappe cherche, après une pause, dans la cible de l'app", async () => {
    const fetchMock = serve({ search: () => Response.json({ matches: FOUND }) });
    await openForm({ target: { projectId: "p" } });
    type($("input[name=title]"), "Export vide");
    await wait(400);
    expect(callsTo(fetchMock, "search")).toHaveLength(0);
    await search("exp");
    await search("export");
    await vi.waitFor(() => expect($$(".finder-item")).toHaveLength(2));
    expect(callsTo(fetchMock, "search")).toHaveLength(1);
    expect(jsonBody(callsTo(fetchMock, "search")[0]![1])).toEqual({ query: "export", target: { projectId: "p" } });
    expect($(".finder-note").textContent).toBe("2 tickets trouvés");
  });

  it("choisir n'envoie rien ; le bouton d'envoi ajoute alors tout le retour au ticket", async () => {
    const fetchMock = serve({ search: () => Response.json({ matches: FOUND }) }, () => Response.json({ id: "t-3", key: "APP-3" }, { status: 201 }));
    const onSubmitted = vi.fn();
    await openForm({ onSubmitted });
    await search("export");
    await vi.waitFor(() => expect($$(".finder-item")).toHaveLength(2));
    $$(".finder-item")[0]!.click();
    expect($(".chosen").hidden).toBe(false);
    expect($(".chosen-title").textContent).toBe("Export CSV vide");
    expect($<HTMLAnchorElement>(".chosen a").href).toBe("https://multica.test/i/3");
    expect(sendButton().textContent).toContain("Ajouter à APP-3");
    await flush();
    expect(callsTo(fetchMock, null)).toHaveLength(0);

    submitForm(); // sans titre : refusé, comme un retour normal
    expect($(".error").hidden).toBe(false);
    type($("input[name=title]"), "Export vide");
    type($("textarea[name=description]"), "Que l'en-tête.");
    submitForm();
    await vi.waitFor(() => expect(shadow().querySelector(".toast")?.textContent).toContain("Ajouté au ticket APP-3"));
    const report = await reportOf(callsTo(fetchMock, null)[0]![1]);
    expect(report).toMatchObject({ title: "Export vide", description: "Que l'en-tête.", duplicateOf: { ticketId: "t-3" } });
    expect(report.captures).toHaveLength(1);
    expect($<HTMLAnchorElement>(".toast a").href).toBe("https://multica.test/i/3");
    expect(onSubmitted).toHaveBeenCalledTimes(1);
  });

  it("retirer le ticket : un retour normal repart", async () => {
    const fetchMock = serve({ search: () => Response.json({ matches: FOUND }) });
    await openForm();
    await search("export");
    await vi.waitFor(() => expect($$(".finder-item")).toHaveLength(2));
    $$(".finder-item")[1]!.click();
    expect(sendButton().textContent).toContain("Ajouter au ticket");
    $<HTMLButtonElement>(".chosen button").click();
    expect(sendButton().textContent).toContain("Envoyer");
    type($("input[name=title]"), "Autre");
    submitForm();
    await vi.waitFor(() => expect(callsTo(fetchMock, null)).toHaveLength(1));
    expect((await reportOf(callsTo(fetchMock, null)[0]![1])).duplicateOf).toBeUndefined();
  });

  it("clavier : flèches, Entrée choisit sans envoyer, Échap ferme la recherche et pas le formulaire", async () => {
    const fetchMock = serve({ search: () => Response.json({ matches: FOUND }) });
    await openForm();
    await search("export");
    await vi.waitFor(() => expect($$(".finder-item")).toHaveLength(2));
    key("Escape");
    expect($(".picker-open").hidden).toBe(false);
    expect($(".dialog")).not.toBeNull();
    button("Ajouter à un ticket existant")!.click();
    key("ArrowDown");
    expect($("input[name=ticket]").getAttribute("aria-activedescendant")).toBe("st-ticket-1");
    key("Enter");
    expect($(".chosen-title").textContent).toBe("Bouton export lent");
    expect(callsTo(fetchMock, null)).toHaveLength(0);
  });

  it("annule la recherche précédente ; dit quand rien ne correspond ou que ça échoue ; disparaît si le serveur ne sait pas", async () => {
    const signals: AbortSignal[] = [];
    let answer: () => Response | Promise<Response> = () => new Promise<Response>(() => {});
    serve({
      search: (_url, init) => {
        signals.push(init.signal!);
        return answer();
      },
    });
    await openForm();
    await search("a");
    await vi.waitFor(() => expect(signals).toHaveLength(1));
    answer = () => Response.json({ matches: [] });
    await search("ab");
    await vi.waitFor(() => expect($(".finder-note").textContent).toBe("Aucun ticket ouvert ne correspond."));
    expect(signals[0]!.aborted).toBe(true);
    answer = () => Response.json({}, { status: 500 });
    await search("abc");
    await vi.waitFor(() => expect($(".finder-note").textContent).toContain("a échoué"));
    answer = () => Response.json({}, { status: 501 });
    await search("abcd");
    await vi.waitFor(() => expect($(".picker").hidden).toBe(true));
  });

  it("ticket disparu entre-temps : c'est dit, la saisie et le choix restent", async () => {
    serve({ search: () => Response.json({ matches: FOUND }) }, () => Response.json({ error: "Ticket not found" }, { status: 404 }));
    await openForm({ onError: vi.fn() });
    await search("export");
    await vi.waitFor(() => expect($$(".finder-item")).toHaveLength(2));
    $$(".finder-item")[0]!.click();
    type($("input[name=title]"), "Export vide");
    submitForm();
    await vi.waitFor(() => expect($(".error").textContent).toContain("introuvable"));
    expect(sendButton().textContent).toContain("Ajouter à APP-3");
  });
});

describe("Limite d'envois", () => {
  const limits = (remaining: number) => ({ limits: () => Response.json({ reports: { max: 30, remaining, windowMs: 3600_000, resetInMs: 240_000 } }) });
  const pill = async (remaining: number) => {
    serve(limits(remaining));
    instance = init(options());
    instance.open("page");
    await vi.waitFor(() => expect($(".limit")?.hidden).toBe(false));
    return $(".limit");
  };

  it("le formulaire dit ce qui reste, prévient quand il reste peu, puis combien attendre", async () => {
    expect((await pill(28)).querySelector("span")!.textContent).toBe("28 envois restants");
    expect($(".limit").dataset.tip).toContain("30 envois au plus par heure");
    expect($(".limit").title).toBe(""); // jamais l'infobulle du navigateur
    instance!.destroy();
    expect((await pill(1)).classList.contains("low")).toBe(true);
    expect($(".limit span").textContent).toBe("1 envoi restant");
    instance!.destroy();
    expect((await pill(0)).querySelector("span")!.textContent).toBe("Limite atteinte, 4 min");
  });

  it("rien si le serveur ne le dit pas", async () => {
    const fetchMock = serve({});
    instance = init(options());
    instance.open("page");
    await vi.waitFor(() => expect(callsTo(fetchMock, "limits")).toHaveLength(1));
    await flush();
    expect($(".limit").hidden).toBe(true);
  });

  it("envoi refusé et rien pour le garder : le temps à attendre", async () => {
    serve({}, () => Response.json({ error: "Too many", retryInMs: 200_000 }, { status: 429 }));
    vi.stubGlobal("indexedDB", undefined);
    instance = init(options({ onError: vi.fn() }));
    instance.open("page");
    await vi.waitFor(() => expect($("input[name=title]")).not.toBeNull());
    type($("input[name=title]"), "Export vide");
    submitForm();
    await vi.waitFor(() => expect($(".error").textContent).toBe("Limite d'envois atteinte. Réessayez dans 4 min."));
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
    expect(dot.textContent).toBe("1");
    expect($("button.launcher").dataset.tip).toBe("Un de vos retours est prêt à valider. Cliquez, puis ouvrez « Mes retours ».");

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
    expect($("button.launcher").dataset.tip).toBeUndefined();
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
