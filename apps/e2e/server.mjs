// Serveur des tests de bout en bout : la page de démo, le widget construit et un handler en mémoire.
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

let provider;
let store;
let reports;
/** En-têtes X-Snapticket-Attempt reçus, par id de rapport (lu dans le multipart). */
const attempts = new Map();
/** Handler neuf sur les mêmes tickets : son cache de statuts (60 s) repart vide. */
function rebuild() {
  reports = createSnapticketHandler({ provider, store, projects: { demo: { target: {} } }, locale: "fr", rateLimit: false });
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
