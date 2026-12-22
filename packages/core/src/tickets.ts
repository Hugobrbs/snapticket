import { h, icon, ICONS, resize, reveal } from "./dom";
import type { Messages } from "./i18n";
import type { SimilarTicket, TicketStatus } from "./types";

// =============================================================================
// Interfaces autour des tickets existants : pastilles, liens, encart des tickets proches.
// Le panneau « Mes retours » est dans mine.ts, chargé à la demande.
// Tout le texte vient du serveur : posé en textContent (via h), liens http(s) seulement (revalidés par api.ts).
// =============================================================================

/** Pastille de statut. Pour un statut inconnu, le libellé de l'outil de tickets s'il existe. */
export function statusPill(status: TicketStatus, t: Messages, label?: string): HTMLElement {
  const text = status === "unknown" && label ? label : t.statuses[status];
  return h("span", { class: `status status-${status}`, title: label && label !== text ? label : undefined }, text);
}

export function ticketLink(ticket: SimilarTicket, t: Messages): HTMLAnchorElement | null {
  if (!ticket.url) return null;
  return h(
    "a",
    {
      class: "ticket-link",
      href: ticket.url,
      target: "_blank",
      rel: "noopener noreferrer",
      "aria-label": `${t.viewTicket} ${ticket.key ?? ticket.title}`,
    },
    t.viewTicket,
  );
}

export const spinner = () => h("span", { class: "spinner", "aria-hidden": "true" });

/** Bouton en attente : désactivé, avec un indicateur. Renvoie la remise en état. */
export function busy(button: HTMLButtonElement, label: string): () => void {
  const before = Array.from(button.childNodes);
  button.disabled = true;
  button.setAttribute("aria-busy", "true");
  button.replaceChildren(spinner(), label);
  return () => {
    button.disabled = false;
    button.removeAttribute("aria-busy");
    button.replaceChildren(...before);
  };
}

// -----------------------------------------------------------------------------
// Tickets proches : « Ce problème est peut-être déjà signalé »
// -----------------------------------------------------------------------------

export interface SimilarBox {
  /** L'encart, caché tant qu'il n'y a pas de correspondance. */
  element: HTMLElement;
  /** Annonce pour les lecteurs d'écran (à placer hors de l'encart, qui peut être caché). */
  announcer: HTMLElement;
  show(matches: SimilarTicket[]): void;
}

export function similarBox(t: Messages, onSame: (match: SimilarTicket, button: HTMLButtonElement) => void): SimilarBox {
  const list = h("ul", { class: "similar-list" });
  const element = h(
    "section",
    { class: "similar", hidden: true, "aria-label": t.similarTitle },
    h("p", { class: "similar-title" }, icon(ICONS.copies), h("strong", {}, t.similarTitle), h("span", {}, t.similarHint)),
    list,
  );
  const announcer = h("span", { class: "sr-only", role: "status" });
  let shown = "";

  return {
    element,
    announcer,
    show(matches) {
      // Mêmes tickets qu'avant : on ne redessine pas (pas de saut sous le curseur pendant la frappe).
      const signature = matches.map((m) => `${m.id}:${m.status}`).join("|");
      if (signature === shown) return;
      shown = signature;
      announcer.textContent = matches.length ? t.similarFound(matches.length) : "";
      if (!matches.length) return reveal(element, false); // il se referme sur son contenu
      const items = matches.map((match) => {
          const same = h("button", { class: "btn small", type: "button", title: t.sameIssueHint }, t.sameIssue);
          same.addEventListener("click", () => onSame(match, same));
          return h(
            "li",
            { class: "similar-item" },
            h(
              "div",
              { class: "similar-main" },
              h("span", { class: "similar-text", title: match.title }, match.title),
              h("span", { class: "similar-meta" }, match.key && h("span", { class: "ticket-key" }, match.key), statusPill(match.status, t), ticketLink(match, t)),
            ),
            same,
          );
        });
      if (element.hidden) list.replaceChildren(...items);
      else resize(element, () => list.replaceChildren(...items));
      reveal(element, true);
    },
  };
}
