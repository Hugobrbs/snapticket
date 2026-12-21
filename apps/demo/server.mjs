// Démo locale : une fausse app de recette + le serveur Snapticket avec un fournisseur en mémoire.
// pnpm demo → http://localhost:4848 (tickets visibles sur /tickets et dans le terminal).

import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { createSnapticketHandler, memoryProvider } from "@snapticket/server";
import { toNodeListener } from "@snapticket/server/node";

const port = Number(process.env.PORT ?? 4848);
const base = `http://localhost:${port}`;

const provider = memoryProvider({
  baseUrl: base,
  prefix: "DEMO",
  onTicket: (t) => console.log(`\n[demo] ${t.key} · ${t.title}\n${"-".repeat(60)}\n${t.markdown}\n`),
});

const reports = createSnapticketHandler({
  provider,
  projects: { demo: { target: {} } },
  locale: "fr",
  rateLimit: false,
});

const widget = new URL("../../packages/core/dist/snapticket.global.js", import.meta.url);
const page = new URL("./index.html", import.meta.url);

const escape = (s) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const html = (body) =>
  new Response(
    `<!doctype html><meta charset="utf-8"><title>Tickets démo</title>
     <style>body{font:15px system-ui;max-width:900px;margin:40px auto;padding:0 16px}pre{white-space:pre-wrap;background:#f6f7f9;padding:16px;border-radius:8px}img{max-width:100%;border:1px solid #ddd;border-radius:8px}a{color:#4f46e5}</style>${body}`,
    { headers: { "Content-Type": "text/html; charset=utf-8" } },
  );

async function app(request) {
  const { pathname } = new URL(request.url);

  if (pathname === "/api/snapticket") return reports(request);
  if (pathname === "/") return new Response(await readFile(page), { headers: { "Content-Type": "text/html; charset=utf-8" } });
  if (pathname === "/snapticket.global.js") {
    return new Response(await readFile(widget), { headers: { "Content-Type": "text/javascript" } });
  }
  if (pathname === "/api/orders") return Response.json({ error: "Service commandes indisponible" }, { status: 503 });

  if (pathname === "/tickets") {
    const items = provider.tickets
      .map((t) => `<li><a href="/tickets/${t.id}">${t.key}</a> · ${escape(t.title)}</li>`)
      .join("");
    return html(`<h1>Tickets créés</h1><ul>${items || "<li>Aucun ticket pour l'instant.</li>"}</ul><p><a href="/">← Retour à l'app</a></p>`);
  }

  const match = pathname.match(/^\/tickets\/(\d+)(\/screenshot)?$/);
  const ticket = match && provider.tickets.find((t) => t.id === match[1]);
  if (ticket && match[2]) {
    if (!ticket.screenshot) return new Response("Pas de capture", { status: 404 });
    return new Response(ticket.screenshot.data, { headers: { "Content-Type": ticket.screenshot.type } });
  }
  if (ticket) {
    const img = ticket.screenshot ? `<img src="/tickets/${ticket.id}/screenshot" alt="Capture">` : "";
    return html(
      `<p><a href="/tickets">← Tickets</a></p><h1>${ticket.key} · ${escape(ticket.title)}</h1>${img}<h2>Description (Markdown envoyé à l'outil)</h2><pre>${escape(ticket.markdown)}</pre>`,
    );
  }

  return new Response("Not found", { status: 404 });
}

createServer(toNodeListener(app)).listen(port, () => {
  console.log(`[demo] http://localhost:${port}  ·  tickets : http://localhost:${port}/tickets`);
});
