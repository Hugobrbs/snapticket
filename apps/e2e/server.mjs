// Serveur des tests de bout en bout : la page de démo, le widget construit et un handler en mémoire.
// /config : une app réglée par son snapticket.config.json (data-config), servie par l'entrée "*" du serveur ;
// /config-cross : la même, mais le fichier est demandé sur une autre origine (refusé par le widget).
// /voice : la démo branchée sur /api/voice, un handler qui transcrit la dictée (whisper-server simulé).
// Routes de contrôle réservées aux tests (jamais dans un vrai serveur) :
//   GET  /__tickets            tickets créés (statut, commentaires, Markdown, captures et images, dictée)
//   GET  /__voice              morceaux de son reçus par la transcription simulée (mesures seulement, pas le son)
//   POST /__status/:id?s=…     simule l'équipe qui change le statut d'un ticket
//   POST /__reset              repart de zéro entre deux tests

import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { createSnapticketHandler, memoryProvider, memoryStore } from "@snapticket/server";
import { toNodeListener } from "@snapticket/server/node";

const port = Number(process.env.PORT ?? 4849);
const page = await readFile(new URL("../demo/index.html", import.meta.url));
const voicePage = page.toString("utf8").replace('data-endpoint="/api/snapticket"', 'data-endpoint="/api/voice"');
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
/** Handler qui transcrit la dictée : mêmes tickets, transcription simulée. */
let voice;
/** Morceaux entendus : langue, durée et niveau, pour vérifier la capture du micro. Jamais le son. */
let heard = [];

/**
 * whisper-server simulé, déterministe : « passage 1 », « passage 2 »… Le handler a déjà vérifié le WAV
 * (RIFF, PCM 16 bits, mono, 16 kHz, durée) ; on mesure ici le niveau, pour s'assurer que c'est bien du son.
 */
async function fakeWhisper({ audio, language }) {
  const view = new DataView(audio.buffer, audio.byteOffset, audio.byteLength);
  let at = 12;
  while (at + 8 <= audio.byteLength && String.fromCharCode(...audio.subarray(at, at + 4)) !== "data") {
    at += 8 + view.getUint32(at + 4, true) + (view.getUint32(at + 4, true) % 2);
  }
  const size = view.getUint32(at + 4, true);
  let sum = 0;
  for (let i = 0; i < size / 2; i++) sum += (view.getInt16(at + 8 + i * 2, true) / 32768) ** 2;
  const rms = Math.sqrt(sum / Math.max(1, size / 2));
  heard.push({ language, durationMs: Math.round(size / 32), rms: Number(rms.toFixed(4)) });
  // Un morceau sans voix : Whisper ne rendrait rien.
  return rms < 0.01 ? "" : `passage ${heard.filter((h) => h.rms >= 0.01).length}`;
}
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
  voice = createSnapticketHandler({
    provider,
    store,
    projects: { demo: { target: {} } },
    locale: "fr",
    rateLimit: false,
    transcription: { transcribe: fakeWhisper },
  });
}
function reset() {
  provider = memoryProvider({ baseUrl: `http://localhost:${port}`, prefix: "DEMO" });
  attempts.clear();
  heard = [];
  store = memoryStore();
  rebuild();
}
reset();

async function app(request) {
  const url = new URL(request.url);
  // La démo change d'URL sans recharger (?vue=conges) : un rechargement retombe aussi sur la page.
  if (url.pathname === "/") return new Response(page, { headers: { "Content-Type": "text/html; charset=utf-8" } });
  if (url.pathname === "/layers") return new Response(layers, { headers: { "Content-Type": "text/html; charset=utf-8" } });
  if (url.pathname === "/voice") return new Response(voicePage, { headers: { "Content-Type": "text/html; charset=utf-8" } });
  if (url.pathname === "/api/voice") return voice(request);
  if (url.pathname === "/__voice") return Response.json(heard);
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
