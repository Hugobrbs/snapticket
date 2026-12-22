import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("./capture", async () => {
  const { fakeScreenshot } = await import("./test-utils");
  return { captureViewport: vi.fn(async () => fakeScreenshot()), preloadCapture: vi.fn() };
});

import { captureViewport } from "./capture";
import { createSnapticket, init } from "./index";
import { $, $$, button, callsTo, flush, header, reportOf, routed, shadow, submitForm, type, wait } from "./test-utils";
import type { SnapticketInstance } from "./types";
import { maxCaptures } from "./widget";

let instance: SnapticketInstance | undefined;
let urls = 0;

beforeEach(() => {
  document.body.innerHTML = `<main><h1>App</h1><button id="save">Enregistrer</button></main>`;
  localStorage.clear();
  history.replaceState(null, "", "/");
  urls = 0;
  // Une URL par capture : on suit qui est affiché et qui est libéré.
  vi.mocked(captureViewport).mockImplementation(async () => {
    const { fakeScreenshot } = await import("./test-utils");
    return fakeScreenshot(`blob:capture-${++urls}`);
  });
  vi.stubGlobal("fetch", routed(() => Response.json({ id: "1", key: "APP-1" }, { status: 201 })));
});
afterEach(() => {
  instance?.destroy();
  instance = undefined;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const escape = () => window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
const addButton = () => $<HTMLButtonElement>(".btn.add");
/** « Ajouter une capture », puis « Page entière » dans la barre de sélection. */
async function addPage() {
  addButton().click();
  expect(shadow().querySelector(".dialog")).toBeNull();
  button("Page entière")!.click();
  await vi.waitFor(() => expect(shadow().querySelector(".dialog")).not.toBeNull());
}
const thumbs = () => $$<HTMLButtonElement>(".shot");
const lastReport = async (mock: ReturnType<typeof routed>) => {
  const calls = callsTo(mock, null);
  return { report: await reportOf(calls.at(-1)![1]), init: calls.at(-1)![1] };
};

describe("captures multiples", () => {
  it("maxCaptures : 5 par défaut, entre 1 et 20", () => {
    expect(maxCaptures(undefined)).toBe(5);
    expect(maxCaptures(0)).toBe(1);
    expect(maxCaptures(50)).toBe(20);
    expect(maxCaptures("3")).toBe(3);
    expect(maxCaptures(Number.NaN)).toBe(5);
  });

  it("ajoute une capture sans rien perdre ; Échap pendant l'ajout revient au formulaire", async () => {
    instance = init({ endpoint: "/api/snapticket", project: "demo", locale: "fr" });
    instance.open("page");
    await flush();
    type($("input[name=title]"), "Solde faux");
    expect(thumbs()).toHaveLength(0); // une seule capture : pas de vignettes
    expect($(".captures-foot").textContent).toContain("1 capture sur 5");

    addButton().click();
    expect(shadow().querySelector(".dialog")).toBeNull();
    expect(shadow().querySelector(".overlay")).not.toBeNull();
    expect(button("Mes retours")).toBeNull(); // rien à faire au milieu d'un retour
    escape();
    expect(shadow().querySelector(".overlay")).toBeNull();
    expect($<HTMLInputElement>("input[name=title]").value).toBe("Solde faux");
    expect($<HTMLImageElement>(".preview img").getAttribute("src")).toBe("blob:capture-1");

    // « Annuler » de la barre de sélection : pareil.
    addButton().click();
    button("Annuler")!.click();
    expect($<HTMLInputElement>("input[name=title]").value).toBe("Solde faux");

    history.pushState(null, "", "/conges?token=secret");
    await addPage();
    expect(thumbs()).toHaveLength(2);
    expect(thumbs()[1]!.getAttribute("aria-pressed")).toBe("true");
    expect($<HTMLImageElement>(".preview img").getAttribute("src")).toBe("blob:capture-2");
    // Le focus va à la légende de la nouvelle capture.
    expect(shadow().activeElement).toBe($(".caption"));
    expect($(".caption").getAttribute("aria-label")).toBe("Légende de la capture 2");
    expect($<HTMLInputElement>("input[name=title]").value).toBe("Solde faux");
  });

  it("envoie chaque capture avec son contexte, sa légende, et une image par capture qui la garde", async () => {
    const fetchMock = routed(() => Response.json({ id: "1", key: "APP-1" }, { status: 201 }));
    vi.stubGlobal("fetch", fetchMock);
    instance = init({ endpoint: "/api/snapticket", project: "demo", locale: "fr" });
    history.pushState(null, "", "/tableau?vue=kpi");
    document.title = "Tableau";
    instance.open("page");
    await flush();
    type($("input[name=title]"), "Soldes de congés");
    type($(".caption"), "  Masse   salariale à NaN ");

    history.pushState(null, "", "/conges");
    document.title = "Congés";
    await addPage();
    type($(".caption"), "Solde négatif");
    await addPage();
    // Troisième capture : supprimée. Deuxième : image retirée, contexte gardé.
    const revoke = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
    $<HTMLButtonElement>(".btn.danger").click();
    expect(revoke).toHaveBeenCalledWith("blob:capture-3");
    expect(thumbs()).toHaveLength(2);
    expect(shadow().activeElement).toBe(addButton());
    thumbs()[1]!.click();
    button("Retirer l'image")!.click();
    expect($(".preview-note").textContent).toContain("Image retirée");
    expect(thumbs()[1]!.querySelector("img")).toBeNull();
    expect(button("Annoter")).toBeNull();
    expect(shadow().activeElement).toBe(button("Remettre l'image"));

    submitForm();
    await vi.waitFor(() => expect(callsTo(fetchMock, null)).toHaveLength(1));
    const { report, init: request } = await lastReport(fetchMock);
    expect(report.captures).toHaveLength(2);
    expect(report.captures[0]).toMatchObject({
      kind: "page",
      url: `${location.origin}/tableau?vue=kpi`,
      title: "Tableau",
      caption: "Masse salariale à NaN",
      hasImage: true,
      scroll: { x: 0, y: 0 },
    });
    expect(report.captures[0].at).toMatch(/^\d{4}-\d\d-\d\dT/);
    expect(report.captures[1]).toMatchObject({ kind: "page", url: `${location.origin}/conges`, title: "Congés", caption: "Solde négatif", hasImage: false });
    // Copie de la capture 1 pour un ancien serveur ; la page, c'est celle de l'envoi.
    expect(report.selection).toMatchObject({ kind: "page", scroll: { x: 0, y: 0 } });
    expect(report.page.url).toBe(`${location.origin}/conges`);
    const body = request.body as FormData;
    expect(body.getAll("screenshot")).toHaveLength(1);
    expect(header(request, "x-snapticket-attempt")).toBe("1");
  });

  it("limite d'ajout : bouton désactivé avec l'explication, réactivé après une suppression", async () => {
    instance = init({ endpoint: "/x", project: "demo", locale: "fr", maxCaptures: 2 });
    instance.open("page");
    await flush();
    await addPage();
    const add = addButton();
    expect(add.getAttribute("aria-disabled")).toBe("true");
    expect($("#st-captures-count").textContent).toBe("Maximum atteint : 2 captures par retour. Supprimez-en une pour en ajouter une autre.");
    add.click();
    expect(shadow().querySelector(".overlay")).toBeNull(); // rien ne se passe
    vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
    $<HTMLButtonElement>(".btn.danger").click();
    expect(addButton().getAttribute("aria-disabled")).toBeNull();
    expect($("#st-captures-count").textContent).toBe("1 capture sur 2");
  });

  it("toutes les captures supprimées : le retour part sans capture", async () => {
    const fetchMock = routed(() => Response.json({ id: "1" }, { status: 201 }));
    vi.stubGlobal("fetch", fetchMock);
    vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
    instance = init({ endpoint: "/x", project: "demo", locale: "fr" });
    instance.open("page");
    await flush();
    $<HTMLButtonElement>(".btn.danger").click();
    expect($(".preview.empty").textContent).toContain("Aucune capture jointe");
    expect($(".dialog").classList.contains("split")).toBe(false); // une seule colonne : plus rien à montrer à gauche
    type($("input[name=title]"), "Sans image");
    submitForm();
    await vi.waitFor(() => expect(callsTo(fetchMock, null)).toHaveLength(1));
    const { report, init: request } = await lastReport(fetchMock);
    expect(report.captures).toEqual([]);
    expect(report.selection).toBeUndefined();
    expect((request.body as FormData).getAll("screenshot")).toHaveLength(0);
  });

  it("nouvel essai après un échec : même id, X-Snapticket-Attempt 1 puis 2", async () => {
    const responses = [Response.json({ error: "down" }, { status: 502 }), Response.json({ id: "1" }, { status: 201 })];
    const fetchMock = routed(() => responses.shift()!);
    vi.stubGlobal("fetch", fetchMock);
    const onError = vi.fn();
    instance = init({ endpoint: "/x", project: "demo", locale: "fr", onError });
    instance.open("page");
    await flush();
    type($("input[name=title]"), "Bouton cassé");
    submitForm();
    await vi.waitFor(() => expect(onError).toHaveBeenCalled());
    submitForm();
    await vi.waitFor(() => expect(callsTo(fetchMock, null)).toHaveLength(2));
    const [first, second] = callsTo(fetchMock, null);
    expect([header(first![1], "x-snapticket-attempt"), header(second![1], "x-snapticket-attempt")]).toEqual(["1", "2"]);
    expect((await reportOf(second![1])).id).toBe((await reportOf(first![1])).id);
  });
});

describe("réduire et reprendre", () => {
  async function park() {
    type($("input[name=title]"), "Brouillon");
    type($(".caption"), "Légende gardée");
    $<HTMLButtonElement>('button[aria-label="Réduire"]').click();
    await wait(250); // sortie animée
    expect(shadow().querySelector(".dialog")).toBeNull();
  }

  it("le retour attend dans le lanceur (badge), puis se rouvre tel quel", async () => {
    instance = init({ endpoint: "/x", project: "demo", locale: "fr" });
    instance.open("page");
    await flush();
    await park();
    const launcher = $<HTMLButtonElement>("button.launcher");
    expect(launcher.hidden).toBe(false);
    expect(launcher.textContent).toContain("Reprendre");
    expect($(".launcher-count").textContent).toBe("1");
    expect(launcher.getAttribute("aria-label")).toBe("Reprendre le retour en cours (1 capture)");
    expect(shadow().activeElement).toBe(launcher);
    expect($<HTMLButtonElement>("button.dictate").hidden).toBe(true); // un seul retour à la fois

    launcher.click();
    expect($<HTMLInputElement>("input[name=title]").value).toBe("Brouillon");
    expect($<HTMLInputElement>(".caption").value).toBe("Légende gardée");
    expect($<HTMLImageElement>(".preview img").getAttribute("src")).toBe("blob:capture-1");
    expect(launcher.hidden).toBe(true);
    expect($(".launcher-count").hidden).toBe(true);
    expect(launcher.textContent).toContain("Signaler");
  });

  it("survit à update() (options changées) et à un nouvel init du même projet, pas d'un autre", async () => {
    const controller = createSnapticket({ endpoint: "/x", project: "demo", locale: "fr" });
    controller.open("page");
    await flush();
    await park();

    controller.update({ endpoint: "/x", project: "demo", locale: "en" });
    await flush();
    expect($("button.launcher").textContent).toContain("Resume");
    expect($("button.launcher").getAttribute("aria-label")).toBe("Resume report in progress (1 screenshot)");

    instance = init({ endpoint: "/x", project: "demo", locale: "fr" });
    expect($("button.launcher").textContent).toContain("Reprendre");
    instance.open();
    expect($<HTMLInputElement>("input[name=title]").value).toBe("Brouillon");
    expect($<HTMLInputElement>(".caption").value).toBe("Légende gardée");
    instance.close();
    controller.destroy();

    // Brouillon d'un autre projet : jamais repris.
    instance = init({ endpoint: "/x", project: "demo", locale: "fr" });
    instance.open("page");
    await flush();
    await park();
    instance = init({ endpoint: "/x", project: "autre", locale: "fr" });
    expect($("button.launcher").textContent).toContain("Signaler");
  });

  it("le retour reste à son auteur : jeté à la déconnexion ou au changement de compte, gardé au remontage", async () => {
    const alice = { name: "Alice", email: "Alice@example.com" };
    instance = init({ endpoint: "/x", project: "demo", locale: "fr", user: alice });
    instance.open("page");
    await flush();
    await park();

    // Remontage (StrictMode, nouvel init) : l'utilisateur arrive après coup, c'est le même, le retour reste.
    instance = init({ endpoint: "/x", project: "demo", locale: "fr" });
    instance.setUser(undefined);
    instance.setUser({ name: "Alice", email: "alice@example.com" });
    expect($("button.launcher").textContent).toContain("Reprendre");

    // Déconnexion : le retour (et ses captures) disparaît.
    instance.setUser(undefined);
    expect($("button.launcher").textContent).toContain("Signaler");
    instance.open("page");
    await flush();
    expect($<HTMLInputElement>("input[name=title]").value).toBe("");
    instance.close();
    await wait(250);

    // Un autre compte au démarrage du widget suivant : le retour d'Alice ne lui est jamais montré.
    instance.setUser(alice);
    instance.open("page");
    await flush();
    await park();
    instance = init({ endpoint: "/x", project: "demo", locale: "fr", user: { name: "Bob", email: "bob@example.com" } });
    expect($("button.launcher").textContent).toContain("Signaler");
  });

  it("fermer le formulaire repris abandonne le brouillon", async () => {
    instance = init({ endpoint: "/x", project: "demo", locale: "fr" });
    instance.open("page");
    await flush();
    await park();
    instance.open();
    instance.close();
    await wait(250);
    expect($("button.launcher").textContent).toContain("Signaler");
    instance.open("page");
    await flush();
    expect($<HTMLInputElement>("input[name=title]").value).toBe("");
  });
});
