import { h, icon, ICONS, inComposition, resize, reveal } from "./dom";
import type { Messages } from "./i18n";
import type { SimilarTicket, TicketStatus } from "./types";

// =============================================================================
// Interfaces autour des tickets existants : pastilles, liens, choix du ticket auquel ajouter un retour.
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
// « Ajouter à un ticket existant » : une recherche par numéro ou par titre, puis le ticket choisi.
// Rien ne part au choix : c'est le bouton d'envoi du formulaire qui ajoute le retour au ticket.
// -----------------------------------------------------------------------------

const SEARCH_DEBOUNCE_MS = 250;

export interface TicketPickerOptions {
  t: Messages;
  /** Ticket déjà choisi (formulaire redessiné après l'ajout d'une capture). */
  chosen?: SimilarTicket;
  search(query: string, signal: AbortSignal): Promise<SimilarTicket[]>;
  /** Le serveur ne sait pas chercher : le choix disparaît. */
  unsupported(error: unknown): boolean;
  /** Le choix vient de disparaître sous le curseur : le focus va ailleurs dans le formulaire. */
  onGone(): void;
  onChange(ticket?: SimilarTicket): void;
}

export function ticketPicker(o: TicketPickerOptions): { element: HTMLElement; stop(): void } {
  const { t } = o;
  let results: SimilarTicket[] = [];
  let active = -1;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let abort: AbortController | null = null;
  let searched = "";

  const open = h("button", { class: "picker-open", type: "button", "aria-expanded": "false" }, icon(ICONS.search), t.existing);
  const input = h("input", {
    class: "input",
    type: "text",
    name: "ticket",
    maxlength: 200,
    autocomplete: "off",
    spellcheck: "false",
    placeholder: t.findPlaceholder,
    role: "combobox",
    "aria-label": t.findLabel,
    "aria-expanded": "false",
    "aria-autocomplete": "list",
    "aria-controls": "st-tickets",
  });
  const list = h("ul", { class: "finder-list", id: "st-tickets", role: "listbox", "aria-label": t.findLabel, hidden: true });
  const note = h("p", { class: "finder-note", role: "status" }, t.findHint);
  const finder = h(
    "div",
    { class: "finder", hidden: true },
    h(
      "div",
      { class: "finder-field" },
      icon(ICONS.search),
      input,
      h("button", { class: "icon-btn", "data-motion": "close", type: "button", "aria-label": t.findClose, title: t.findClose, onclick: () => close() }, icon(ICONS.close)),
    ),
    list,
    note,
  );
  const chosen = h("div", { class: "chosen", role: "group", "aria-label": t.chosen, hidden: true });
  const element = h("div", { class: "picker" }, open, finder, chosen);

  const stop = () => {
    clearTimeout(timer);
    abort?.abort();
    abort = null;
    finder.classList.remove("busy");
  };

  /** Une seule des trois formes est visible : le lien, la recherche, ou le ticket choisi. */
  const show = (part: HTMLElement) => {
    for (const item of [open, finder, chosen]) reveal(item, item === part);
    open.setAttribute("aria-expanded", String(part === finder));
  };

  const tell = (message: string) => {
    if (note.textContent !== message) resize(note, () => (note.textContent = message));
  };

  const move = (index: number) => {
    active = index;
    const options = Array.from(list.children) as HTMLElement[];
    options.forEach((option, i) => option.setAttribute("aria-selected", String(i === index)));
    const current = options[index];
    if (current) {
      input.setAttribute("aria-activedescendant", current.id);
      current.scrollIntoView?.({ block: "nearest" });
    } else input.removeAttribute("aria-activedescendant");
  };

  const paint = (found: SimilarTicket[]) => {
    results = found;
    input.setAttribute("aria-expanded", String(found.length > 0));
    const items = found.map((ticket, i) =>
      h(
        "li",
        { class: "finder-item", id: `st-ticket-${i}`, role: "option", "aria-selected": "false", onclick: () => choose(ticket), onpointermove: () => active !== i && move(i) },
        ticket.key && h("span", { class: "ticket-key" }, ticket.key),
        h("span", { class: "finder-title", title: ticket.title }, ticket.title),
        ticket.status !== "unknown" && statusPill(ticket.status, t),
      ),
    );
    if (list.hidden) list.replaceChildren(...items);
    else if (items.length) resize(list, () => list.replaceChildren(...items));
    reveal(list, items.length > 0);
    move(items.length ? 0 : -1); // Entrée prend le premier
  };

  const run = async () => {
    const query = input.value.trim();
    stop();
    if (!query) {
      paint([]);
      return tell(t.findHint);
    }
    const request = new AbortController();
    abort = request;
    finder.classList.add("busy");
    try {
      const found = await o.search(query, request.signal);
      if (request.signal.aborted) return;
      searched = query;
      paint(found);
      tell(found.length ? t.findFound(found.length) : t.findNone);
    } catch (error) {
      if (request.signal.aborted) return;
      paint([]);
      if (!o.unsupported(error)) return tell(t.findError);
      const inside = element.contains((element.getRootNode() as ShadowRoot).activeElement);
      reveal(element, false);
      if (inside) o.onGone();
    } finally {
      if (abort === request) stop();
    }
  };

  function close() {
    stop();
    show(open);
    open.focus({ preventScroll: true });
  }

  function choose(ticket: SimilarTicket) {
    stop();
    fill(ticket);
    show(chosen);
    o.onChange(ticket);
    chosen.querySelector<HTMLElement>("button")?.focus({ preventScroll: true });
  }

  function fill(ticket: SimilarTicket) {
    chosen.replaceChildren(
      h("span", { class: "chosen-dot", "aria-hidden": "true" }, icon(ICONS.check)),
      h(
        "div",
        { class: "chosen-main" },
        h("span", { class: "chosen-label" }, t.chosen, ticketLink(ticket, t)),
        h("span", { class: "chosen-ticket" }, ticket.key && h("span", { class: "ticket-key" }, ticket.key), h("span", { class: "chosen-title", title: ticket.title }, ticket.title)),
      ),
      h(
        "button",
        {
          class: "icon-btn",
          "data-motion": "close",
          type: "button",
          "aria-label": t.unchoose,
          title: t.unchoose,
          onclick: () => {
            o.onChange();
            close();
          },
        },
        icon(ICONS.close),
      ),
    );
  }

  open.addEventListener("click", () => {
    show(finder);
    input.focus({ preventScroll: true });
    input.select();
  });
  input.addEventListener("input", () => {
    clearTimeout(timer);
    timer = setTimeout(() => void run(), SEARCH_DEBOUNCE_MS);
  });
  finder.addEventListener("keydown", (e) => {
    if (inComposition(e)) return e.stopPropagation();
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation(); // ferme la recherche, pas le formulaire
      close();
    } else if (e.target !== input) return;
    else if ((e.key === "ArrowDown" || e.key === "ArrowUp") && results.length) {
      e.preventDefault();
      move((active + (e.key === "ArrowDown" ? 1 : -1) + results.length) % results.length);
    } else if (e.key === "Enter" && !e.metaKey && !e.ctrlKey) {
      e.preventDefault(); // n'envoie pas le formulaire
      const ticket = results[active];
      // La frappe en cours n'a pas encore été cherchée : la liste ne correspond plus au champ.
      if (ticket && searched === input.value.trim()) choose(ticket);
      else void run();
    }
  });
  if (o.chosen) {
    fill(o.chosen);
    open.hidden = true;
    chosen.hidden = false;
  }
  return { element, stop };
}
