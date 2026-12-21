import type { StoredTicket } from "@snapticket/server";

// Pages de consultation des tickets du mode memory : essais locaux, sans outil de tickets.

const escape = (value: string) => value.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

function page(title: string, body: string): Response {
  return new Response(
    `<!doctype html><html lang="fr"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escape(title)}</title>
<style>
  body{font:15px/1.5 system-ui,sans-serif;max-width:960px;margin:40px auto;padding:0 16px;color:#0f172a}
  a{color:#4f46e5} li{margin:6px 0} pre{white-space:pre-wrap;background:#f6f7f9;padding:16px;border-radius:8px}
  img{max-width:100%;border:1px solid #e2e8f0;border-radius:8px} .muted{color:#64748b}
</style>${body}</html>`,
    {
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        // Aucun script, aucune ressource externe : un ticket ne peut rien exécuter ni appeler.
        "Content-Security-Policy": "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'",
        "Cache-Control": "no-store",
      },
    },
  );
}

export function viewer(tickets: StoredTicket[], pathname: string): Response | null {
  if (pathname === "/tickets") {
    const items = tickets
      .slice()
      .reverse()
      .map(
        (t) =>
          `<li><a href="/tickets/${t.id}">${t.key}</a> · ${escape(t.title)} <span class="muted">· ${escape(t.report.project)} · ${t.createdAt.slice(11, 19)} UTC</span></li>`,
      )
      .join("");
    return page(
      "Tickets Snapticket",
      `<h1>Tickets reçus</h1><p class="muted">Mode memory : les tickets restent dans ce processus et disparaissent au redémarrage.</p><ul>${items || "<li>Aucun ticket pour l'instant.</li>"}</ul>`,
    );
  }

  // /tickets/:id/screenshot : première image ; /tickets/:id/screenshot/N : N-ième (plusieurs captures).
  const match = pathname.match(/^\/tickets\/(\d+)(\/screenshot(?:\/(\d{1,2}))?)?$/);
  const ticket = match && tickets.find((t) => t.id === match[1]);
  if (!ticket) return null;

  const images = ticket.screenshots ?? (ticket.screenshot ? [ticket.screenshot] : []);
  if (match[2]) {
    const image = images[Number(match[3] ?? 1) - 1];
    if (!image) return new Response("Pas de capture", { status: 404 });
    return new Response(image.data as BodyInit, {
      headers: { "Content-Type": image.type, "Cache-Control": "no-store", "Content-Disposition": "inline" },
    });
  }
  const img = images
    .map((_, i) => `<img src="/tickets/${ticket.id}/screenshot${i ? `/${i + 1}` : ""}" alt="Capture ${i + 1}">`)
    .join("");
  return page(
    ticket.key,
    `<p><a href="/tickets">← Tickets</a></p><h1>${ticket.key} · ${escape(ticket.title)}</h1>${img}
     <h2>Description</h2><p class="muted">Markdown tel qu'il serait envoyé à Multica.</p><pre>${escape(ticket.markdown)}</pre>`,
  );
}
