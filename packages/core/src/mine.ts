import { applyStyles, h, icon, ICONS, trapFocus } from "./dom";
import type { Messages } from "./i18n";
import { styles } from "./mine-styles";
import { busy, spinner, statusPill, ticketLink } from "./tickets";
import type { Locale, MyTicket } from "./types";

// =============================================================================
// Panneau « Mes retours » : les tickets signalés depuis ce navigateur, et pour ceux « à valider »,
// « Valider » ou « Toujours KO ». Chargé à la demande (import dynamique), avec ses styles.
// Tout le texte vient du serveur : posé en textContent (via h), liens http(s) seulement (revalidés par api.ts).
// =============================================================================

export interface MinePanelOptions {
  t: Messages;
  locale: Locale;
  root: ShadowRoot;
  /** Nonce CSP (balise <style> de repli). */
  nonce?: string;
  load: () => Promise<MyTicket[]>;
  validate: (ticketId: string) => Promise<void>;
  reopen: (ticketId: string, message?: string) => Promise<void>;
  /** Liste chargée : met à jour le point du lanceur. */
  onLoaded: (tickets: MyTicket[]) => void;
  /** L'endpoint ne connaît pas l'action (404/501) : renvoie true pour afficher « non activé ». */
  unsupported: (error: unknown) => boolean;
  onClose: () => void;
  onNew: () => void;
}

export function minePanel(o: MinePanelOptions): { backdrop: HTMLElement; refresh(): void; focus(): void } {
  const { t } = o;
  applyStyles(o.root, styles, o.nonce);
  const headingId = "snapticket-mine-heading";
  const heading = h("h2", { id: headingId, tabindex: -1 }, t.mine);
  const status = h("p", { class: "mine-status", role: "status" });
  const list = h("ul", { class: "tickets" });
  const date = new Intl.DateTimeFormat(o.locale === "fr" ? "fr-FR" : "en", { dateStyle: "medium" });
  let generation = 0;

  const setStatus = (...content: Array<Node | string>) => {
    status.replaceChildren(...content);
    status.hidden = content.length === 0;
  };

  const formatDate = (value: string) => {
    const time = Date.parse(value);
    return Number.isFinite(time) ? date.format(time) : "";
  };

  /** Charge la liste. `message` : retour d'une action, gardé au-dessus de la liste. */
  const refresh = async (message?: string) => {
    const current = ++generation;
    list.setAttribute("aria-busy", "true");
    if (!message) setStatus(spinner(), t.loading);
    try {
      const tickets = await o.load();
      if (current !== generation) return;
      o.onLoaded(tickets);
      // Ce qui attend le testeur d'abord, puis l'ordre du serveur (du plus récent).
      const sorted = [...tickets].sort((a, b) => Number(b.status === "to_validate") - Number(a.status === "to_validate"));
      list.replaceChildren(...sorted.map(renderTicket));
      if (message) setStatus(message);
      else if (tickets.length === 0) setStatus(t.mineEmpty);
      else setStatus();
    } catch (error) {
      if (current !== generation) return;
      list.replaceChildren();
      if (o.unsupported(error)) setStatus(t.mineUnavailable);
      else setStatus(t.mineError, " ", h("button", { class: "btn small", type: "button", onclick: () => void refresh() }, t.retry));
    } finally {
      if (current === generation) list.removeAttribute("aria-busy");
    }
  };

  /** Après une action : la liste est redessinée, le focus revient au titre du panneau. */
  const afterAction = async (message: string) => {
    await refresh(message);
    heading.focus({ preventScroll: true });
  };

  const renderTicket = (ticket: MyTicket): HTMLElement => {
    const item = h(
      "li",
      { class: ticket.status === "to_validate" ? "ticket waiting" : "ticket" },
      h(
        "div",
        { class: "ticket-head" },
        ticket.key && h("span", { class: "ticket-key" }, ticket.key),
        statusPill(ticket.status, t, ticket.statusLabel),
        h("span", { class: "ticket-date" }, formatDate(ticket.createdAt)),
        ticketLink(ticket, t),
      ),
      h("p", { class: "ticket-title" }, ticket.title),
    );
    if (ticket.status !== "to_validate") return item;

    const message = h("textarea", { class: "input", name: "reopen", maxlength: 5000, rows: 3, placeholder: t.reopenPlaceholder });
    const validate = h("button", { class: "btn small primary", type: "button" }, t.validate);
    const stillBroken = h("button", { class: "btn small", type: "button", "aria-expanded": "false" }, t.stillBroken);
    const sendReopen = h("button", { class: "btn small primary", type: "submit" }, t.send);
    const reopenForm = h(
      "form",
      { class: "reopen", hidden: true, novalidate: true },
      h("label", { class: "field" }, h("span", {}, t.reopenLabel), message),
      h(
        "div",
        { class: "ticket-actions" },
        h(
          "button",
          {
            class: "btn small ghost",
            type: "button",
            onclick: () => {
              reopenForm.hidden = true;
              stillBroken.setAttribute("aria-expanded", "false");
              stillBroken.focus();
            },
          },
          t.cancel,
        ),
        sendReopen,
      ),
    );
    const actions = h("div", { class: "ticket-actions" }, validate, stillBroken);

    validate.addEventListener("click", async () => {
      const restore = busy(validate, t.validate);
      stillBroken.disabled = true;
      try {
        await o.validate(ticket.id);
        await afterAction(t.validated);
      } catch {
        restore();
        stillBroken.disabled = false;
        setStatus(t.actionError);
      }
    });
    stillBroken.addEventListener("click", () => {
      reopenForm.hidden = false;
      stillBroken.setAttribute("aria-expanded", "true");
      message.focus();
    });
    reopenForm.addEventListener("submit", async (e) => {
      e.preventDefault();
      const restore = busy(sendReopen, t.sending);
      validate.disabled = true;
      try {
        await o.reopen(ticket.id, message.value);
        await afterAction(t.reopened);
      } catch {
        restore();
        validate.disabled = false;
        setStatus(t.actionError);
      }
    });

    item.append(actions, reopenForm);
    return item;
  };

  const dialog = h(
    "div",
    { class: "dialog mine", role: "dialog", "aria-modal": "true", "aria-labelledby": headingId },
    h(
      "header",
      {},
      h("span", { class: "badge", "aria-hidden": "true" }, icon(ICONS.list)),
      h("div", { class: "heading" }, heading, h("p", { class: "subtitle" }, t.mineSubtitle)),
      h("button", { class: "icon-btn", "data-motion": "close", type: "button", "aria-label": t.close, onclick: () => o.onClose() }, icon(ICONS.close)),
    ),
    h("div", { class: "body" }, status, list),
    h(
      "div",
      { class: "actions" },
      h("button", { class: "btn primary", type: "button", onclick: () => o.onNew() }, icon(ICONS.report), t.newFeedback),
    ),
  );

  // Même règle que le formulaire : le clavier reste dans le widget, Échap ferme, Tab tourne en boucle.
  for (const type of ["keydown", "keyup", "keypress"] as const) {
    dialog.addEventListener(type, (event) => {
      event.stopPropagation();
      if (type !== "keydown") return;
      const e = event as KeyboardEvent;
      if (e.key === "Escape") {
        e.preventDefault();
        o.onClose();
      } else if (e.key === "Tab") {
        trapFocus(e, dialog, o.root);
      }
    });
  }

  void refresh();
  const backdrop = h("div", { class: "backdrop" }, dialog);
  return { backdrop, refresh: () => void refresh(), focus: () => heading.focus({ preventScroll: true }) };
}
