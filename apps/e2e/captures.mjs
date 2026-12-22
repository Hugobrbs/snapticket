// Refait les captures du README sur une app fictive (apps/demo/vitrine.html), avec des tickets en mémoire.
// pnpm build && node apps/e2e/captures.mjs → docs/images/*.png

import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { chromium } from "@playwright/test";
import { createSnapticketHandler, memoryProvider, memoryStore } from "@snapticket/server";
import { toNodeListener } from "@snapticket/server/node";

const file = (path) => readFile(new URL(path, import.meta.url));
const page = await file("../demo/vitrine.html");
const widget = await file("../../packages/core/dist/snapticket.global.js");
const out = (name) => fileURLToPath(new URL(`../../docs/images/${name}.png`, import.meta.url));

const provider = memoryProvider({ baseUrl: "http://127.0.0.1", prefix: "SHOP" });
const at = (minutes) => new Date(Date.now() - minutes * 60_000).toISOString();
const seed = (n, title, markdown, comments = []) =>
  provider.tickets.push({
    id: `t${n}`, key: `SHOP-${n}`, status: "to_validate", title, markdown, comments, createdAt: at(n),
    report: { id: `t${n}`, project: "boutique", type: "improvement" },
  });
seed(41, "Exporter les commandes filtrées en CSV", `## Contexte
Les gestionnaires recopient les commandes à la main.

## Critères d'acceptation

\`\`\`gherkin
Scénario: Export de la liste filtrée
  Étant donné une liste filtrée sur « Payées »
  Quand je clique sur « Exporter en CSV »
  Alors le fichier contient seulement ces commandes

Scénario: Liste vide
  Étant donné une liste sans résultat
  Alors le bouton « Exporter en CSV » est désactivé
\`\`\``);
seed(42, "Le total du panier inclut la TVA", "## Critères d'acceptation\n- [ ] Le total affiché est TTC\n- [ ] Le détail de la TVA est visible au survol");
seed(43, "Rechercher une commande par numéro", "## Critères d'acceptation\n- [ ] La recherche accepte `#1042` et `1042`");

const camille = { id: "u1", name: "Camille Martin", email: "camille@example.com" };
const reports = createSnapticketHandler({
  provider,
  store: memoryStore(),
  projects: { boutique: { target: {}, appTarget: true, login: { callbackUrl: "http://127.0.0.1/api/snapticket" } } },
  locale: "fr",
  login: {
    provider: {
      name: "Multica",
      authorizeUrl: async () => "http://127.0.0.1/",
      exchange: async () => camille,
      member: async () => camille,
    },
  },
});
/** Testeur déjà connecté : la session que le widget garderait après « Se connecter avec Multica ». */
async function signIn(origin) {
  const post = async (action, body) => {
    const request = new Request(`${origin}/api/snapticket?project=boutique&action=${action}`, {
      method: "POST",
      headers: { origin, "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    return (await reports(request)).json();
  };
  const { state } = await post("login", {});
  return (await post("login-finish", { state, code: "demo" })).session;
}
const config = {
  project: "boutique", locale: "fr", theme: "light", login: true,
  target: { review: { status: "in_review" } },
};
/** Le ticket dans un outil de tickets fictif : juste assez de Markdown pour ce que Snapticket écrit. */
function ticketPage(ticket) {
  const inline = (text) =>
    text
      .replace(/&/g, "&amp;")
      .replace(/<(?!\/?sub>|http)/g, "&lt;")
      .replace(/!\[[^\]]*\]\(<https?:\/\/[^/]+([^>]+)>\)/g, '<img src="$1">')
      .replace(/\[([^\]]+)\]\(<[^>]+>\)/g, "<a>$1</a>")
      .replace(/`([^`]+)`/g, "<code>$1</code>")
      .replace(/\*\*([^*]+)\*\*/g, "<b>$1</b>")
      .replace(/_\(([^)]+)\)_/g, "<i>($1)</i>");
  const body = ticket.markdown
    .split(/\n{2,}/)
    .map((block) => {
      const lines = block.split("\n");
      if (block.startsWith("### ")) return `<h3>${inline(block.slice(4))}</h3>`;
      if (block.startsWith("> ")) return `<blockquote>${inline(lines.map((l) => l.slice(2)).join(" "))}</blockquote>`;
      if (/^(-|\d+\.) /.test(block)) return `<ul>${lines.map((l) => `<li>${inline(l.replace(/^(-|\d+\.) /, ""))}</li>`).join("")}</ul>`;
      return `<p>${inline(block)}</p>`;
    })
    .join("");
  return `<!doctype html><html lang="fr"><meta charset="utf-8"><title>${ticket.key}</title><style>
    body { margin: 0; font: 14px/1.55 system-ui, sans-serif; color: #1c1c28; background: #f6f6f9; }
    header { padding: 14px 32px; border-bottom: 1px solid #e8e8ef; background: #fff; color: #6b6b7e; }
    main { max-width: 860px; margin: 24px auto; padding: 26px 34px; border: 1px solid #e8e8ef; border-radius: 14px; background: #fff; }
    h1 { margin: 0 0 14px; font-size: 22px; } h3 { margin: 20px 0 6px; font-size: 15px; } ul { margin: 6px 0; padding-left: 20px; }
    blockquote { margin: 8px 0; padding: 8px 14px; border-radius: 8px; background: #f6f6f9; color: #55556a; }
    code { padding: 1px 6px; border-radius: 5px; background: #f0f0f5; font-size: 12.5px; } a { color: #1c4f9c; }
    img { display: block; width: 560px; margin: 8px 0; border: 1px solid #e8e8ef; border-radius: 10px; } i { color: #14693a; font-style: normal; }
    </style><header>Tickets / Acme Boutique / ${ticket.key}</header><main><h1>${inline(ticket.title)}</h1>${body}</main></html>`;
}
const type = (value) => ({ headers: { "Content-Type": value } });
const server = createServer(
  toNodeListener(async (request) => {
    const { pathname } = new URL(request.url);
    if (pathname === "/") return new Response(page, type("text/html; charset=utf-8"));
    if (pathname === "/snapticket.global.js") return new Response(widget, type("text/javascript"));
    if (pathname === "/snapticket.config.json") return Response.json(config);
    if (pathname === "/ticket") return new Response(ticketPage(provider.tickets.at(-1)), type("text/html; charset=utf-8"));
    if (/^\/tickets\/.+\/screenshot$/.test(pathname)) {
      const { screenshot } = provider.tickets.at(-1);
      return new Response(screenshot.data, type(screenshot.type));
    }
    if (pathname === "/api/snapticket") return reports(request);
    return new Response(null, { status: 404 });
  }),
);
await new Promise((ready) => server.listen(0, "127.0.0.1", ready));

const browser = await chromium.launch();
const origin = `http://127.0.0.1:${server.address().port}`;
const context = await browser.newContext({ baseURL: origin, viewport: { width: 1280, height: 760 }, deviceScaleFactor: 1.5, locale: "fr-FR", userAgent: `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${parseInt(browser.version())}.0.0.0 Safari/537.36` });
await context.addInitScript((session) => localStorage.setItem("snapticket:session:/api/snapticket\nboutique", session), await signIn(origin));
// Reconnaissance vocale simulée : le navigateur sans écran n'a pas de micro.
await context.addInitScript(() => {
  window.SpeechRecognition = class {
    static async available() { return "available"; }
    start() { window.__speech = this; }
    stop() { this.onend?.(); }
    abort() {}
  };
});

/** Une page neuve par capture : elles ne dépendent pas les unes des autres. */
async function shoot(name, steps) {
  const tab = await context.newPage();
  tab.setDefaultTimeout(10_000);
  await tab.goto("/");
  await steps(tab);
  await tab.waitForTimeout(1200); // fin des animations d'entrée
  await tab.screenshot({ path: out(name), fullPage: name === "ticket" });
  await tab.close();
}
/** Le bord de la carte : l'élément visé est la carte entière, pas le montant. */
const edge = async (tab) => {
  const box = await tab.locator("#panier").boundingBox();
  return [box.x + box.width - 8, box.y + box.height - 8];
};
const select = async (tab) => {
  await tab.getByRole("button", { name: "Signaler", exact: true }).click();
  await tab.getByTestId("snapticket-overlay").waitFor();
  await tab.mouse.move(...(await edge(tab)), { steps: 4 });
};

try {
  await shoot("selection", select);

  const fillForm = async (tab) => {
    await select(tab);
    await tab.mouse.click(...(await edge(tab)));
    const form = tab.getByRole("dialog", { name: "Nouveau retour" });
    await form.getByRole("textbox", { name: "Titre" }).fill("Le panier moyen affiche « NaN € »");
    await form.getByRole("textbox", { name: "Description" }).fill("Il s'affichait bien hier. Attendu : un montant en euros.");
    await form.getByText("Majeur", { exact: true }).click();
    await form.getByText("Envoyé par Camille Martin").waitFor();
  };
  await shoot("formulaire", fillForm);

  await shoot("ticket", async (tab) => {
    await fillForm(tab);
    await tab.getByRole("button", { name: "Envoyer" }).click();
    await tab.getByText(/^Ticket SHOP-\d+ créé/).waitFor();
    await tab.goto("/ticket");
  });

  await shoot("dictee", async (tab) => {
    await tab.getByRole("button", { name: /^Dicter/ }).click();
    await tab.waitForFunction(() => window.__speech);
    await tab.evaluate(() => {
      const heard = [{ transcript: "Quand je filtre sur les commandes payées, l'export contient quand même toutes les commandes." }];
      heard.isFinal = true;
      window.__speech.onresult({ resultIndex: 0, results: [heard] });
    });
  });

  await shoot("recette", async (tab) => {
    await tab.getByRole("button", { name: /^Recette/ }).click();
    await tab.getByText("Exporter les commandes filtrées en CSV").click();
    await tab.getByRole("button", { name: /^Conforme/ }).first().click();
  });
} finally {
  await browser.close();
  server.close();
}
