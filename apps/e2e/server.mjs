// Serveur des tests de bout en bout : la page de démo, le widget construit et un handler en mémoire.
// /config : une app réglée par son snapticket.config.json (data-config), servie par l'entrée "*" du serveur ;
// /config-cross : la même, mais le fichier est demandé sur une autre origine (refusé par le widget).
// /voice : la démo branchée sur /api/voice, un handler qui transcrit la dictée (whisper-server simulé).
// /recette : une app dont le fichier demande le cahier de recette (target.review), auteur vérifié simulé.
// /connexion : une app qui demande de se connecter avec Multica (simulé sur une autre origine, /__multica).
// Routes de contrôle réservées aux tests (jamais dans un vrai serveur) :
//   GET  /__tickets            tickets créés (statut, commentaires, Markdown, captures et images, dictée)
//   GET  /__voice              morceaux de son reçus par la transcription simulée (mesures seulement, pas le son)
//   POST /__status/:id?s=…     simule l'équipe qui change le statut d'un ticket
//   POST /__seed               trois tickets à recetter, avec critères d'acceptation
//   POST /__reply/:id          l'agent répond dans le ticket (corps : Markdown)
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
const reviewConfig = { project: "recette", locale: "fr", target: { review: { status: "in_review" } } };
const loginConfig = { project: "connexion", locale: "fr", login: true, dictation: false };
/** Page de Multica simulée : se connecter si besoin, puis autoriser ou refuser. */
const multicaPage = (url) => {
  const back = new URL(url.searchParams.get("redirect_uri"));
  back.searchParams.set("state", url.searchParams.get("state"));
  const go = (name, value) => {
    const to = new URL(back);
    to.searchParams.set(name, value);
    return to.href.replace(/&/g, "&amp;");
  };
  return `<!doctype html><html lang="fr"><title>Multica</title><body><h1>Multica</h1>
    <a href="${go("code", "membre")}">Autoriser</a> <a href="${go("code", "autre")}">Autoriser Louis</a> <a href="${go("code", "inconnu")}">Autoriser sans accès</a> <a href="${go("error", "access_denied")}">Refuser</a></body></html>`;
};
let members;
const fakeMultica = {
  name: "Multica",
  authorizeUrl: async ({ callbackUrl, state, challenge }) =>
    `http://localhost:${port}/__multica?${new URLSearchParams({ redirect_uri: callbackUrl, state, code_challenge: challenge })}`,
  exchange: async ({ code }) => (members.get({ membre: "u1", autre: "u2" }[code]) ?? null),
  member: async (id) => members.get(id) ?? null,
};
/** Description d'un ticket à recetter, telle que l'équipe l'écrit. */
const reviewSeeds = [
  {
    title: "Exporter les commandes filtrées en CSV",
    markdown: `## Contexte\nLes gestionnaires recopient les commandes **à la main**. Voir la [maquette](https://example.com/maquette).\n\n## Critères d'acceptation\n\n\`\`\`gherkin\nScénario: Export de la liste filtrée\n  Étant donné une liste filtrée sur « Payées »\n  Quand je clique sur Exporter\n  Alors un fichier CSV est téléchargé avec les seules lignes filtrées\n\nScénario: Liste vide\n  Étant donné une liste sans résultat\n  Alors le bouton Exporter est désactivé\n\`\`\`\n\n## Technique\n- Route \`GET /orders.csv\`\n  - séparateur \`;\``,
  },
  { title: "Le total du panier inclut la TVA", markdown: "## Critères d'acceptation\n- [ ] Le total affiché est TTC\n- [ ] Le détail de la TVA est visible au survol" },
  { title: "Raccourci clavier pour la recherche", markdown: "Appuyer sur \`/\` place le curseur dans la recherche." },
];
const configPage = (configUrl, endpoint = "/api/snapticket") => `<!doctype html>
<html lang="fr">
  <head><meta charset="utf-8" /><title>App réglée par fichier</title></head>
  <body>
    <main><h1>Factures</h1><button type="button" data-testid="export">Exporter en CSV</button></main>
    <script src="/snapticket.global.js" data-endpoint="${endpoint}" data-config="${configUrl}" data-env="recette" defer></script>
  </body>
</html>`;

let provider;
let store;
let reports;
/** Handler qui transcrit la dictée : mêmes tickets, transcription simulée. */
let voice;
/** Handler du cahier de recette : mêmes tickets, testeur vérifié. */
let review;
/** Handler qui demande la connexion. */
let connected;
/** Morceaux entendus : langue, durée et niveau, pour vérifier la capture du micro. Jamais le son. */
let heard = [];

/**
 * whisper-server simulé, déterministe : « passage 1 », « passage 2 »… Le handler a déjà vérifié le WAV
 * (RIFF, PCM 16 bits, mono, 16 kHz, durée) ; on mesure ici le niveau, pour s'assurer que c'est bien du son.
 */
async function fakeWhisper({ audio, language, live }) {
  if (live) return "aperçu en direct";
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
  review = createSnapticketHandler({
    provider,
    store,
    projects: { recette: { target: {}, appTarget: true } },
    locale: "fr",
    rateLimit: false,
    discussion: {},
    transcription: { transcribe: fakeWhisper },
    identify: async () => ({ name: "Zoé", email: "zoe@example.com", verified: true, via: "SSO" }),
  });
  connected = createSnapticketHandler({
    provider,
    store,
    projects: { connexion: { target: {}, login: { callbackUrl: `http://127.0.0.1:${port}/api/connexion` } } },
    login: { provider: fakeMultica },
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
  members = new Map([
    ["u1", { id: "u1", name: "Camille Martin", email: "camille@example.com" }],
    ["u2", { id: "u2", name: "Louis Bernard", email: "louis@example.com" }],
  ]);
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
  if (url.pathname === "/recette") return new Response(configPage("/recette.config.json", "/api/recette"), { headers: html });
  if (url.pathname === "/recette.config.json") return Response.json(reviewConfig);
  if (url.pathname === "/api/recette") return review(request);
  if (url.pathname === "/connexion") return new Response(configPage("/connexion.config.json", "/api/connexion"), { headers: html });
  if (url.pathname === "/connexion.config.json") return Response.json(loginConfig);
  if (url.pathname === "/api/connexion") return connected(request);
  if (url.pathname === "/__multica") return new Response(multicaPage(url), { headers: html });
  if (url.pathname === "/__retirer") return members.delete("u1"), Response.json({ ok: true });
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
  if (url.pathname === "/__seed" && request.method === "POST") {
    const at = (minutes) => new Date(Date.now() - minutes * 60_000).toISOString();
    reviewSeeds.forEach((seed, i) => {
      const id = `r${i + 1}`;
      const report = { id, project: "recette", type: "improvement" };
      provider.tickets.push({ id, key: `DEMO-${i + 41}`, status: "to_validate", comments: [], report, createdAt: at(90 * (i + 1)), ...seed });
    });
    return new Response(null, { status: 204 });
  }
  const reply = url.pathname.match(/^\/__reply\/(\w+)$/);
  if (reply && request.method === "POST") {
    const ticket = provider.tickets.find((t) => t.id === reply[1]);
    ticket.comments.push({ markdown: await request.text(), trusted: true, author: "agent", name: "Agent Dev", createdAt: new Date().toISOString() });
    rebuild(); // la liste du cahier de recette est gardée 10 s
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
