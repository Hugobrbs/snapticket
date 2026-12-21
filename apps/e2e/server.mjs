// Serveur des tests de bout en bout : la page de démo, le widget construit et un handler en mémoire.
// /config : une app réglée par son snapticket.config.json (data-config), servie par l'entrée "*" du serveur ;
// /config-cross : la même, mais le fichier est demandé sur une autre origine (refusé par le widget).
// Routes de contrôle réservées aux tests (jamais dans un vrai serveur) :
//   GET  /__tickets            tickets créés (statut, commentaires, Markdown, captures et images, dictée)
//   POST /__status/:id?s=…     simule l'équipe qui change le statut d'un ticket
//   POST /__reset              repart de zéro entre deux tests

import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { createSnapticketHandler, memoryProvider, memoryStore } from "@snapticket/server";
import { toNodeListener } from "@snapticket/server/node";

const port = Number(process.env.PORT ?? 4849);
const page = await readFile(new URL("../demo/index.html", import.meta.url));
// Fenêtres, popovers, menus, info-bulles, piège à focus, plein écran : tout ce qu'une app pose sur sa page.
const layers = await readFile(new URL("./layers.html", import.meta.url));
const widget = await readFile(new URL("../../packages/core/dist/snapticket.global.js", import.meta.url));

/** snapticket.config.json de l'app « app-fichier » : versionné avec son code, il choisit sa cible. */
const appConfig = {
  $schema: "/snapticket.schema.json",
  project: "app-fichier",
  locale: "fr",
  accentColor: "#45277F",
  types: [{ id: "bug", severity: true }, { id: "idea" }],
  target: {
    projectId: "2b7c4c1e-8d3f-4a6b-9f10-5e2d7a1c9b40",
    routing: { bug: { status: "backlog", priority: "high" } },
    reopenStatus: "todo",
  },
};
const configPage = (configUrl) => `<!doctype html>
<html lang="fr">
  <head><meta charset="utf-8" /><title>App réglée par fichier</title></head>
  <body>
    <main><h1>Factures</h1><button type="button" data-testid="export">Exporter en CSV</button></main>
    <script src="/snapticket.global.js" data-endpoint="/api/snapticket" data-config="${configUrl}" data-env="recette" defer></script>
  </body>
</html>`;

let provider;
let store;
let reports;
/** En-têtes X-Snapticket-Attempt reçus, par id de rapport (lu dans le multipart). */
const attempts = new Map();
/** Handler neuf sur les mêmes tickets : son cache de statuts (60 s) repart vide. */
function rebuild() {
  reports = createSnapticketHandler({
    provider,
    store,
    projects: {
      demo: { target: {} },
      // Toute autre app : défauts du serveur, précisés par le target de son snapticket.config.json.
      "*": { target: { routing: { bug: { labels: ["recette"] } } }, appTarget: true },
    },
    locale: "fr",
    rateLimit: false,
  });
}
function reset() {
  provider = memoryProvider({ baseUrl: `http://localhost:${port}`, prefix: "DEMO" });
  attempts.clear();
  store = memoryStore();
  rebuild();
}
reset();

async function app(request) {
  const url = new URL(request.url);
  // La démo change d'URL sans recharger (?vue=conges) : un rechargement retombe aussi sur la page.
  if (url.pathname === "/") return new Response(page, { headers: { "Content-Type": "text/html; charset=utf-8" } });
  if (url.pathname === "/layers") return new Response(layers, { headers: { "Content-Type": "text/html; charset=utf-8" } });
  if (url.pathname === "/snapticket.global.js") return new Response(widget, { headers: { "Content-Type": "text/javascript" } });
  const html = { "Content-Type": "text/html; charset=utf-8" };
  if (url.pathname === "/config") return new Response(configPage("/snapticket.config.json"), { headers: html });
  // Le test ouvre la page sur 127.0.0.1 : localhost est une autre origine.
  if (url.pathname === "/config-cross") return new Response(configPage(`http://localhost:${port}/snapticket.config.json`), { headers: html });
  if (url.pathname === "/snapticket.config.json") {
    return Response.json(appConfig, { headers: { "Access-Control-Allow-Origin": "*" } });
  }
  if (url.pathname === "/api/snapticket") {
    const attempt = request.headers.get("x-snapticket-attempt");
    if (request.method === "POST" && attempt) {
      const form = await request.clone().formData().catch(() => null);
      const part = form?.get("report");
      const id = part ? JSON.parse(typeof part === "string" ? part : await part.text()).id : null;
      if (id) attempts.set(id, [...(attempts.get(id) ?? []), attempt]);
    }
    return reports(request);
  }
  if (url.pathname === "/api/orders") return Response.json({ error: "Service commandes indisponible" }, { status: 503 });

  if (url.pathname === "/__reset" && request.method === "POST") {
    reset();
    return new Response(null, { status: 204 });
  }
  if (url.pathname === "/__tickets") {
    return Response.json(
      provider.tickets.map((t) => ({
        id: t.id,
        key: t.key,
        project: t.report.project,
        target: t.target ?? null,
        title: t.title,
        status: t.status,
        markdown: t.markdown,
        comments: t.comments.map((c) => c.markdown),
        screenshot: t.screenshot ? { type: t.screenshot.type, bytes: t.screenshot.data.byteLength } : null,
        screenshots: (t.screenshots ?? []).map((s) => ({ type: s.type, bytes: s.data.byteLength })),
        captures: t.report.captures ?? null,
        dictation: t.report.dictation ?? null,
        attempts: attempts.get(t.report.id) ?? [],
      })),
    );
  }
  const status = url.pathname.match(/^\/__status\/(\w+)$/);
  if (status && request.method === "POST") {
    const ticket = provider.tickets.find((t) => t.id === status[1]);
    if (!ticket) return new Response("Not found", { status: 404 });
    ticket.status = url.searchParams.get("s");
    rebuild(); // le widget doit voir le nouveau statut tout de suite
    return new Response(null, { status: 204 });
  }
  return new Response("Not found", { status: 404 });
}

createServer(toNodeListener(app)).listen(port, "127.0.0.1", () => console.log(`[e2e] http://127.0.0.1:${port}`));
