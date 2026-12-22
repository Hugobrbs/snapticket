import { applyStyles, h, icon, ICONS, inComposition, resize, reveal, setTip, stillness, TYPE_ICONS } from "./dom";
import { ApiError } from "./api";
import type { Messages } from "./i18n";
import { minutes } from "./limit";
import { renderMarkdown } from "./markdown";
import { fingerprint } from "./review-api";
import type { ReviewDetail, ReviewInput, ReviewMessage, ReviewOutcome, ReviewState, ReviewTicket } from "./review-api";
import { styles } from "./review-styles";
import { uuid } from "./submit";
import { grip } from "./move";
import { busy, ticketLink } from "./tickets";
import type { CheckedCriterion, Locale } from "./types";

// =============================================================================
// Panneau « Recette » : les tickets d'une colonne, leurs critères d'acceptation, et le verdict du testeur.
// Volet latéral non modal : l'app reste utilisable, on vérifie les critères en l'ayant sous les yeux.
// Chargé à la demande. Tout le texte vient du serveur : posé en textContent, liens http(s) seulement.
// =============================================================================

/** Ce qui survit à une fermeture du panneau et à un changement de page (sessionStorage) ; les avis, aussi à celle de l'onglet (localStorage). */
export interface ReviewMemory {
  /** Ticket ouvert. */
  ticket?: string;
  /** Empreinte du testeur : ses avis ne sont jamais montrés à un autre. */
  owner?: string;
  /**
   * Avis par ticket : empreinte des critères, puis un caractère par critère (« 1 » conforme, « 0 » non conforme,
   * « - » pas encore jugé).
   */
  checks: Record<string, string>;
  /** Textes commencés et pas encore envoyés, par ticket (sessionStorage seulement). */
  drafts?: Record<string, Partial<Record<DraftField, string>>>;
  /** Ticket où un bug vient d'être envoyé par le formulaire : son message s'anime au retour. */
  sent?: string;
}

/** Réponse sous le dernier message, ou nouvelle question. */
export type DraftField = "reply" | "question";

export interface ReviewPanelOptions {
  /** Une poignée dans l'en-tête : le panneau se déplace. */
  movable: boolean;
  t: Messages;
  locale: Locale;
  root: ShadowRoot;
  nonce?: string;
  /** Bord de l'écran, celui du lanceur. */
  side: "left" | "right";
  memory: ReviewMemory;
  /** Mémoire modifiée : à enregistrer. */
  remember: () => void;
  load: (signal: AbortSignal) => Promise<{ tickets: ReviewTicket[]; truncated: boolean }>;
  detail: (ticketId: string, signal: AbortSignal) => Promise<ReviewDetail>;
  send: (action: "validate" | "question", input: ReviewInput) => Promise<ReviewOutcome>;
  onLoaded: (tickets: ReviewTicket[]) => void;
  /** « Signaler un bug » : le formulaire habituel, rattaché au ticket. */
  onBug: (ticket: ReviewTicket, criteria: CheckedCriterion[]) => void;
  /**
   * Dicte un message dans la zone donnée ; renvoie l'arrêt (micro coupé, sans suite). end reçoit le texte, ou rien
   * après « Annuler », ou un message d'échec. Absent : dictée désactivée par le projet.
   */
  dictate?: (slot: HTMLElement, end: (text?: string, failure?: string) => void) => () => void;
  /** Explication d'un échec de chargement (auteur non vérifié, serveur sans recette…). */
  explain: (error: unknown, ticket: boolean) => string;
  onClose: () => void;
}

type Filter = "all" | "test" | "question" | "bug" | "validated";
const FILTERS: Record<Filter, ReviewState[]> = {
  all: ["answered", "retest", "pending", "question", "bug", "validated"],
  test: ["retest", "pending"], // « En cours » compris : commencé, pas encore jugé
  question: ["answered", "question"],
  bug: ["bug"],
  validated: ["validated"],
};
/** Groupes de la liste : ce qui attend le testeur d'abord. « started » : des critères sont déjà jugés. */
const GROUPS = ["answered", "started", "retest", "pending", "question", "bug", "validated"] as const;
type Group = (typeof GROUPS)[number];
const PAGE_SIZE = 20;

const STATE_ICONS: Record<ReviewState, string> = {
  pending: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18z",
  question: TYPE_ICONS.question!,
  answered: "M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z|M9 10l2 2 4-4",
  bug: TYPE_ICONS.bug!,
  retest: "M3 12a9 9 0 0 1 15-6.7L21 8|M21 3v5h-5|M21 12a9 9 0 0 1-15 6.7L3 16|M3 21v-5h5",
  validated: ICONS.check,
};

/** Rafraîchissement : serré juste après une action (l'agent répond vite), puis espacé. */
const POLL_FAST_MS = 20_000;
const POLL_SLOW_MS = 60_000;
const FAST_WINDOW_MS = 3 * 60_000;
/** Après un envoi : le temps que le message arrive dans le fil, puis qu'il soit suivi jusqu'en bas. */
const SETTLE_MS = 900;
const FOLLOW_MS = 1500;
const LOCAL_ID = "local:";
/** En dessous, le testeur voit combien de messages il lui reste. */
const QUOTA_SHOWN = 3;
const STEP = /^(given|when|then|and|but|[ée]tant donn[ée]e?s?|soit|quand|lorsque|alors|et|mais)(?=\s)/i;

/** Deux lectures identiques ? Le temps à attendre baisse sans cesse : seules ses minutes affichées comptent. */
const snapshot = ({ quota, ...d }: ReviewDetail) => JSON.stringify([d, quota && [quota.reason, quota.remaining, quota.remaining ? 0 : minutes(quota.resetInMs)]]);

/** Derniers messages du testeur, encore sans réponse. */
function unanswered(d: ReviewDetail): string[] {
  const texts: string[] = [];
  for (const { author, text } of [...d.messages].reverse()) {
    if (author !== "tester") break;
    texts.push(text.trim());
  }
  return texts;
}

export function reviewPanel(o: ReviewPanelOptions): { element: HTMLElement; refresh(): void; focus(): void; destroy(): void } {
  const { t } = o;
  const r = t.review;
  applyStyles(o.root, styles, o.nonce);

  let tickets: ReviewTicket[] | null = null;
  let truncated = false;
  let filter: Filter = "all";
  let page = 0;
  /** Ticket ouvert ; detail arrive ensuite. */
  let current: ReviewTicket | null = null;
  let detail: ReviewDetail | null = null;
  let composing = false;
  let described: { id: string; text: string; open: boolean; element: HTMLElement } | undefined;
  let sending = false;
  /** « Valider » a déjà demandé confirmation (un critère n'est pas conforme). */
  let confirming = false;
  /** Dernier envoi échoué : le même, réessayé, garde son identifiant. */
  let failedSend: { content: string; id: string; ticket: string; message?: string; field: DraftField } | null = null;
  /** Dictée en cours dans un champ. */
  let dictating: { box: HTMLElement; end(): void } | null = null;
  let saving: ReturnType<typeof setTimeout> | undefined;
  let closed = false;
  let lastAction = Date.now();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let abort = new AbortController();

  const relative = new Intl.RelativeTimeFormat(o.locale === "fr" ? "fr-FR" : "en", { numeric: "auto", style: "short" });
  const ago = (value: string) => {
    const seconds = (Date.parse(value) - Date.now()) / 1000;
    if (!Number.isFinite(seconds)) return "";
    if (seconds > -60) return r.now;
    if (seconds > -3600) return relative.format(Math.round(seconds / 60), "minute");
    if (seconds > -86_400) return relative.format(Math.round(seconds / 3600), "hour");
    return relative.format(Math.round(seconds / 86_400), "day");
  };

  const draftOf = (field: DraftField) => (current && o.memory.drafts?.[current.id]?.[field]) || "";
  /** Garde le texte en cours : il survit à un retour à la liste, à un bug signalé et à un changement de page. */
  const keepDraft = (field: DraftField, value: string, id = current!.id) => {
    const drafts = (o.memory.drafts ??= {});
    const next = { ...drafts[id], [field]: value.trim() ? value : undefined };
    if (next.reply || next.question) drafts[id] = next;
    else delete drafts[id];
    clearTimeout(saving);
    saving = setTimeout(o.remember, 300);
  };

  const heading = h("h2", { id: "snapticket-review-heading", tabindex: -1 });
  const subtitle = h("p", { class: "subtitle" });
  const back = h("button", { class: "icon-btn", "data-motion": "back", type: "button", "aria-label": r.back, title: r.back, onclick: () => openList(true) }, icon(ICONS.back));
  const badge = h("span", { class: "badge", "aria-hidden": "true" }, icon(ICONS.checklist));
  const fold = h("button", { class: "icon-btn fold", type: "button", "aria-expanded": "true", "aria-label": r.fold, title: r.fold }, icon(ICONS.expand));
  const body = h("div", { class: "review-body" });
  const foot = h("div", { class: "review-foot", hidden: true });
  const notice = h("p", { class: "review-notice", role: "status", hidden: true });
  const element = h(
    "section",
    { class: `review-panel side-${o.side}`, role: "dialog", "aria-modal": "false", "aria-labelledby": "snapticket-review-heading" },
    h(
      "header",
      {},
      o.movable && grip(t.move, t.resizeHint),
      back,
      badge,
      h("div", { class: "heading" }, heading, subtitle),
      fold,
      h("button", { class: "icon-btn", "data-motion": "close", type: "button", "aria-label": t.close, title: t.close, onclick: () => o.onClose() }, icon(ICONS.close)),
    ),
    notice,
    body,
    foot,
  );

  /** Repli ou dépli en cours. */
  let folding: Animation | null = null;
  fold.addEventListener("click", () => {
    const from = element.offsetHeight;
    folding?.finished?.catch(() => {}); // interrompu exprès : pas une erreur dans la console de l'app
    folding?.cancel();
    element.classList.remove("folding");
    element.removeAttribute("data-enter"); // réaffiché, le contenu rejouerait son entrée
    dictating?.end(); // jamais de micro ouvert sans qu'on le voie
    const folded = element.classList.toggle("folded");
    fold.setAttribute("aria-expanded", String(!folded));
    const label = folded ? r.unfold : r.fold;
    fold.setAttribute("aria-label", label);
    setTip(fold, label);
    const to = element.offsetHeight;
    if (typeof element.animate !== "function" || stillness() || from === to) return;
    // Près du bas de l'écran, le panneau remonte en s'ouvrant : move.ts suit sa hauteur à chaque image.
    element.classList.add("folding");
    folding = element.animate([{ height: `${from}px` }, { height: `${to}px` }], { duration: 420, easing: "cubic-bezier(0.3, 0.9, 0.3, 1)" });
    folding.onfinish = () => {
      folding = null;
      element.classList.remove("folding");
    };
  });

  const tell = (message: string, tone: "ok" | "warn" = "ok") => {
    if (message) {
      resize(notice, () => {
        notice.textContent = message;
        notice.className = `review-notice ${tone}`;
      });
    }
    reveal(notice, !!message);
  };

  /** Ticket à tester dont des critères sont déjà jugés : combien, sur combien. */
  const started = (ticket: ReviewTicket): [done: number, total: number] | null => {
    if (!FILTERS.test.includes(ticket.state)) return null;
    // Ticket ouvert : ses critères sont là, des avis périmés (critères réécrits) ne comptent plus.
    const marks = detail?.id === ticket.id ? verdicts().map((ok) => (ok === undefined ? "-" : "1")) : Array.from(o.memory.checks[ticket.id]?.split(":")[1] ?? "");
    const done = marks.filter((mark) => mark !== "-").length;
    return done ? [done, marks.length] : null;
  };

  const pill = (ticket: ReviewTicket, changed = false) => {
    const progress = started(ticket);
    const state = progress ? "started" : ticket.state;
    const ring = progress && h("i", { class: "state-ring", "aria-hidden": "true" });
    ring?.style.setProperty("--st-part", String(progress![0] / progress![1]));
    return h(
      "span",
      { class: `state state-${state}${changed ? " changed" : ""}`, title: progress ? r.startedHint : undefined },
      ring || icon(STATE_ICONS[ticket.state]),
      progress ? r.started(...progress) : r.states[ticket.state],
    );
  };

  // --- Mouvement ----------------------------------------------------------------
  // Tout est redessiné à chaque changement : sans ce suivi, les entrées se rejoueraient à chaque clic et à
  // chaque rafraîchissement.

  /** Vue affichée ; une autre joue son entrée, dans le sens de la navigation. */
  let view = "";
  const enter = (next: string, direction: "up" | "forward" | "back" | "filter") => {
    if (next === view) {
      element.removeAttribute("data-enter");
      return false;
    }
    view = next;
    element.dataset.enter = direction;
    return true;
  };
  let lastDone = "0%";
  /** Critère jugé à l'instant : lui seul s'anime. */
  let judgedIndex = -1;
  let lastState: ReviewState | "started" | undefined;
  const known = new Set<string>();
  /** Message envoyé d'ici : montré tout de suite, avant que le serveur ne le rende sous son propre identifiant. */
  let sent = "";
  /** Réponse en cours d'écriture sous le dernier message : la même zone à chaque nouveau rendu. */
  let reply: { form: HTMLFormElement; input: HTMLTextAreaElement } | null = null;
  /** Jusque-là, le fil reste en vue : le message envoyé vient d'y arriver. */
  let followUntil = 0;

  const confetti = (pieces: number) => {
    const burst = h("div", { class: "confetti", "aria-hidden": "true" });
    for (let i = 0; i < pieces; i++) {
      const piece = h("i");
      piece.style.setProperty("--x", `${Math.round((Math.random() - 0.6) * 300)}px`);
      piece.style.setProperty("--y", `${-Math.round(90 + Math.random() * 230)}px`);
      piece.style.setProperty("--r", `${Math.round((Math.random() - 0.5) * 1080)}deg`);
      piece.style.animationDelay = `${Math.round(Math.random() * 120)}ms`;
      burst.append(piece);
    }
    element.append(burst);
    setTimeout(() => burst.remove(), 1600);
  };

  // --- Liste ------------------------------------------------------------------

  const count = (name: Filter) => tickets!.filter((ticket) => FILTERS[name].includes(ticket.state)).length;

  const failure = (error: unknown, retry: () => void) =>
    h("div", { class: "review-empty" }, h("p", {}, o.explain(error, current !== null)), h("button", { class: "btn small", type: "button", onclick: retry }, t.retry));

  const loading = () => h("div", { class: "review-skeleton", role: "status" }, h("span", { class: "sr-only" }, t.loading), h("i"), h("i"), h("i"));

  function renderList(focus?: string) {
    heading.textContent = r.title;
    back.hidden = true;
    badge.hidden = false;
    foot.hidden = true;
    if (!tickets) {
      enter("loading", view ? "back" : "up");
      subtitle.textContent = "";
      body.replaceChildren(loading());
      return;
    }
    const total = tickets.length;
    const done = count("validated");
    subtitle.textContent = total ? r.progress(done, total) : "";
    if (!total) {
      enter("empty", "up");
      body.replaceChildren(h("div", { class: "review-empty" }, icon(ICONS.checklist), h("p", {}, r.empty)));
      return;
    }
    const fromList = view.startsWith("list:");
    const fromTicket = view.startsWith("ticket:");
    const shown = listed();
    page = Math.min(page, Math.max(0, Math.ceil(shown.length / PAGE_SIZE) - 1)); // la liste a pu raccourcir
    const [, oldFilter, oldPage] = view.split(":");
    const turned = fromList && oldFilter === filter ? (Number(oldPage) < page ? "forward" : "back") : "filter";
    const changedFilter = enter(`list:${filter}:${page}`, fromList ? turned : fromTicket ? "back" : "up") && fromList;
    // Mesuré avant de redessiner : la case choisie glissera depuis cet endroit.
    const before = changedFilter ? body.querySelector<HTMLElement>('.chip[aria-pressed="true"]') : null;
    const origin = before && { left: before.offsetLeft, width: before.offsetWidth };
    const bar = h("div", { "data-done": done === total, class: "review-bar", role: "progressbar", "aria-label": r.title, "aria-valuemin": 0, "aria-valuemax": total, "aria-valuenow": done }, h("i"));
    const fill = (bar.firstElementChild as HTMLElement).style;
    fill.setProperty("--st-was", lastDone);
    fill.width = lastDone = `${(done / total) * 100}%`;
    // Vide, la barre seule ne dit pas ce qu'elle mesure. Le lecteur d'écran a déjà la barre et le sous-titre.
    const progress = h("div", { class: "review-progress" }, bar, h("span", { "aria-hidden": "true" }, `${done} / ${total}`));
    const chips = h(
      "div",
      { class: "review-filters", role: "group", "aria-label": r.filter },
      ...(Object.keys(FILTERS) as Filter[]).map((name) =>
        h(
          "button",
          {
            class: "chip",
            type: "button",
            "aria-pressed": String(filter === name),
            "data-filter": name,
            onclick: () => {
              filter = name;
              page = 0;
              renderList(`[data-filter="${name}"]`);
            },
          },
          r.filters[name],
          count(name) > 0 && h("span", { class: "chip-count" }, String(count(name))),
        ),
      ),
    );
    const scroll = body.scrollTop;
    body.replaceChildren(
      progress,
      chips,
      ...(shown.length ? groupsOf(shown) : [h("p", { class: "review-empty" }, r.emptyFilter)]),
      ...(shown.length > PAGE_SIZE ? [pager(shown.length)] : []),
      ...(truncated ? [h("p", { class: "review-note" }, r.truncated)] : []),
    );
    body.scrollTop = scroll;
    const pressed = body.querySelector<HTMLElement>('.chip[aria-pressed="true"]');
    if (origin?.width && pressed?.offsetWidth) {
      pressed.style.setProperty("--st-dx", `${origin.left - pressed.offsetLeft}px`);
      pressed.style.setProperty("--st-sx", String(origin.width / pressed.offsetWidth));
      pressed.classList.add("slid");
    }
    if (focus) body.querySelector<HTMLElement>(focus)?.focus({ preventScroll: true });
  }

  const groupOf = (ticket: ReviewTicket): Group => (started(ticket) ? "started" : ticket.state);
  /** Tickets du filtre choisi, par groupe ; dans un groupe, l'ordre du serveur (le plus récent d'abord). */
  const listed = () =>
    tickets!.filter((ticket) => FILTERS[filter].includes(ticket.state)).sort((a, b) => GROUPS.indexOf(groupOf(a)) - GROUPS.indexOf(groupOf(b)));

  /** Page affichée, un titre par groupe. Un seul groupe : le filtre dit déjà lequel. */
  const groupsOf = (shown: ReviewTicket[]) => {
    const visible = shown.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE);
    const titled = groupOf(shown[0]!) !== groupOf(shown.at(-1)!);
    return GROUPS.flatMap((group) => {
      const members = visible.filter((ticket) => groupOf(ticket) === group);
      if (!members.length) return [];
      const list = h("ul", { class: "review-list", "aria-label": r.groups[group] }, ...members.map((ticket) => h("li", {}, row(ticket))));
      if (!titled) return [list];
      const total = shown.filter((ticket) => groupOf(ticket) === group).length;
      return [h("section", { class: `review-group group-${group}` }, h("h3", {}, h("i", { "aria-hidden": "true" }), r.groups[group], h("span", { class: "chip-count" }, String(total))), list)];
    });
  };

  const pager = (total: number) => {
    const turn = (step: number, label: string, path: string) =>
      h(
        "button",
        {
          class: "icon-btn",
          type: "button",
          "aria-label": label,
          title: label,
          "data-page": step,
          disabled: page + step < 0 || (page + step) * PAGE_SIZE >= total,
          onclick: () => {
            page += step;
            renderList();
            body.scrollTop = 0;
            // En bout de liste, le bouton est désactivé : le focus passe à l'autre.
            (body.querySelector<HTMLElement>(`[data-page="${step}"]:not(:disabled)`) ?? body.querySelector<HTMLElement>("[data-page]:not(:disabled)"))?.focus({ preventScroll: true });
          },
        },
        icon(path),
      );
    return h(
      "nav",
      { class: "review-pager", "aria-label": r.page(1, total, total) },
      turn(-1, r.previous, ICONS.previous),
      h("span", { role: "status" }, r.page(page * PAGE_SIZE + 1, Math.min(total, (page + 1) * PAGE_SIZE), total)),
      turn(1, r.next, ICONS.next),
    );
  };

  const row = (ticket: ReviewTicket) =>
    h(
      "button",
      { class: `review-row row-${ticket.state}`, type: "button", "data-ticket": ticket.id, onclick: () => void openTicket(ticket, true) },
      h("span", { class: "row-head" }, ticket.key && h("span", { class: "ticket-key" }, ticket.key), pill(ticket)),
      h("span", { class: "row-title" }, ticket.title),
      h("span", { class: "row-meta" }, h("time", { "data-at": ticket.updatedAt }, ago(ticket.updatedAt)), ticket.by && ` · ${r.by(ticket.by)}`),
    );

  function openList(focus = false) {
    if (sending) return;
    const from = current?.id;
    // Validé : ses avis ont servi. S'il revient à retester, on repart de zéro.
    if (from && detail?.state === "validated") delete o.memory.checks[from];
    current = null;
    detail = null;
    composing = false;
    confirming = false;
    dictating?.end();
    reply = null;
    // Retour à la page du ticket quitté : son groupe a pu changer.
    if (from && tickets) page = Math.floor(Math.max(0, listed().findIndex((ticket) => ticket.id === from)) / PAGE_SIZE);
    o.memory.ticket = undefined;
    o.remember();
    tell("");
    body.scrollTop = 0;
    renderList();
    void refresh();
    if (!focus) return;
    const origin = Array.from(body.querySelectorAll<HTMLElement>("[data-ticket]")).find((el) => el.dataset.ticket === from);
    (origin ?? heading).focus();
  }

  // --- Ticket -----------------------------------------------------------------

  const printOf = (d: ReviewDetail) => fingerprint(JSON.stringify(d.criteria));
  const verdicts = (): Array<boolean | undefined> => {
    const d = detail!;
    const [print, marks = ""] = (o.memory.checks[d.id] ?? "").split(":");
    // Critères réécrits entre-temps : les avis d'avant ne veulent plus rien dire.
    const valid = d.criteria.length > 0 && marks.length === d.criteria.length && print === printOf(d);
    return d.criteria.map((_, i) => (valid && marks[i] !== "-" ? marks[i] === "1" : undefined));
  };
  const checked = (): CheckedCriterion[] =>
    verdicts().flatMap((ok, i) => (ok === undefined ? [] : [{ text: detail!.criteria[i]!.text, ok }]));

  function judge(index: number, ok: boolean) {
    const next = verdicts();
    next[index] = next[index] === ok ? undefined : ok;
    o.memory.checks[detail!.id] = `${printOf(detail!)}:${next.map((value) => (value === undefined ? "-" : value ? "1" : "0")).join("")}`;
    confirming = false;
    judgedIndex = index;
    o.remember();
    renderTicket(`[data-check="${index}-${ok ? 1 : 0}"]`);
  }

  async function openTicket(ticket: ReviewTicket, focus = false) {
    current = ticket;
    detail = null;
    confirming = false;
    o.memory.ticket = ticket.id;
    o.remember();
    tell("");
    body.scrollTop = 0;
    renderTicket();
    if (focus) heading.focus({ preventScroll: true });
    await refresh();
  }

  function criteriaSection(d: ReviewDetail): HTMLElement {
    const values = verdicts();
    const judged = values.filter((value) => value !== undefined).length;
    return h(
      "section",
      { class: "review-section" },
      h("h3", {}, r.criteria, (judged > 0 || d.state !== "validated") && h("span", { class: "chip-count" }, `${judged}/${values.length}`)),
      h(
        "ol",
        { class: "criteria" },
        ...d.criteria.map((criterion, i) => {
          const value = values[i];
          const toggle = (ok: boolean) =>
            h(
              "button",
              {
                class: ok ? "verdict ok" : "verdict ko",
                type: "button",
                "aria-pressed": String(value === ok),
                "aria-label": `${ok ? r.conform : r.notConform} : ${criterion.text}`,
                title: ok ? r.conform : r.notConform,
                "data-check": `${i}-${ok ? 1 : 0}`,
                onclick: () => judge(i, ok),
              },
              icon(ok ? ICONS.check : ICONS.close),
            );
          return h(
            "li",
            { class: `criterion${value === undefined ? "" : value ? " is-ok" : " is-ko"}${i === judgedIndex ? " is-fresh" : ""}` },
            h(
              "div",
              { class: "criterion-text" },
              h("p", {}, criterion.text),
              criterion.steps.length > 0 &&
                h(
                  "ul",
                  {},
                  ...criterion.steps.map((step) => {
                    const keyword = STEP.exec(step)?.[0];
                    return h("li", {}, keyword && h("b", {}, keyword), keyword ? step.slice(keyword.length) : step);
                  }),
                ),
            ),
            h("div", { class: "verdicts" }, toggle(true), toggle(false)),
          );
        }),
      ),
    );
  }

  const bubble = (message: ReviewMessage, isNew: boolean) => {
    const who = message.author === "tester" ? r.tester : (message.name ?? (message.author === "agent" ? r.agent : r.team));
    const label = message.outcome && message.outcome !== "question" ? r.outcomes[message.outcome] : "";
    const content = message.author === "tester" ? h("p", {}, message.text || label) : h("div", { class: "md" }, renderMarkdown(message.text));
    return h(
      "li",
      { class: `bubble from-${message.author}${isNew ? " new" : ""}` },
      h("p", { class: "bubble-head" }, h("b", {}, who), message.text && label && h("span", {}, label), h("time", { "data-at": message.createdAt }, ago(message.createdAt))),
      content,
    );
  };

  // --- Dictée dans un champ ------------------------------------------------------

  /**
   * Bouton micro d'un champ, et la zone où la dictée se déroule, à la place du champ s'il est vide. Le texte dicté
   * s'ajoute au champ, à relire : rien ne part tout seul.
   */
  const voiceIn = (box: HTMLElement, input: HTMLTextAreaElement, label?: string): { button: HTMLElement; slot: HTMLElement } | null => {
    if (!o.dictate) return null;
    const slot = h("div", { class: "voice-slot", hidden: true });
    const start = () => {
      if (sending) return;
      dictating?.end();
      let open = true;
      const end = (text?: string, failure?: string) => {
        if (!open) return;
        open = false;
        dictating = null;
        stop();
        watch?.disconnect();
        if (closed) return;
        const inside = !o.root.activeElement || slot.contains(o.root.activeElement);
        resize(box, () => {
          box.classList.remove("dictating");
          slot.hidden = true;
          slot.replaceChildren();
          if (text) {
            const before = input.value.trimEnd();
            input.value = `${before}${before && " "}${text}`.slice(0, input.maxLength);
            input.dispatchEvent(new Event("input"));
          }
        });
        if (failure) tell(failure, "warn");
        if (inside && input.isConnected) {
          input.focus({ preventScroll: true });
          input.setSelectionRange(input.value.length, input.value.length);
        }
      };
      const watch = typeof ResizeObserver === "function" ? new ResizeObserver(() => follow()) : null;
      let stop = () => {};
      dictating = { box, end };
      resize(box, () => {
        box.classList.toggle("filled", !!input.value.trim());
        box.classList.add("dictating");
        slot.hidden = false;
        stop = o.dictate!(slot, end);
      });
      // La zone grandit (entrée, puis texte reconnu) : elle reste en vue, sauf si le testeur est remonté lire.
      const opened = performance.now();
      if (body.contains(box)) {
        watch?.observe(slot);
        watch?.observe(box);
      }
      function follow() {
        const below = body.scrollHeight - body.scrollTop - body.clientHeight;
        if (below > 0 && (performance.now() - opened < 1500 || below < 90)) body.scrollTop = body.scrollHeight;
      }
    };
    const button = h("button", { class: label ? "btn small ghost voice" : "voice", type: "button", "aria-label": r.dictate, title: r.dictate, onclick: start }, icon(ICONS.mic), label);
    return { button, slot };
  };
  /** Le champ dicté n'est plus à l'écran (ticket validé, question refermée) : le micro se coupe. */
  const dropDictation = () => {
    if (dictating && !element.contains(dictating.box)) dictating.end();
  };

  /** « Répondre » sous le dernier message de l'agent ou de l'équipe : la discussion continue sans en ouvrir une autre. */
  const replyForm = (d: ReviewDetail): HTMLElement | null => {
    const last = d.messages.at(-1);
    if (!last || last.author === "tester" || d.state === "validated" || d.quota?.remaining === 0) return null;
    const label = r.reply(last.name ?? (last.author === "agent" ? r.agent : r.team));
    if (!reply) {
      const input = h("textarea", { class: "input", name: "reply", maxlength: 5000, rows: 1 });
      input.value = draftOf("reply");
      const submit = h("button", { class: "btn primary reply-send", type: "submit", "aria-label": r.sendReply, title: r.sendReply }, icon(ICONS.send));
      const form = h("form", { class: "reply", novalidate: true });
      const voice = voiceIn(form, input);
      form.append(...[input, voice?.slot, voice?.button, submit].filter((item): item is HTMLElement => !!item));
      form.classList.toggle("with-voice", !!voice);
      const fit = () => {
        input.style.height = "auto";
        input.style.height = `${input.scrollHeight + 2}px`;
      };
      const paint = () => {
        submit.disabled = !input.value.trim();
        form.classList.toggle("filled", !submit.disabled);
      };
      const post = () => {
        if (input.value.trim()) void act("question", submit, input.value, true);
      };
      input.addEventListener("input", () => {
        paint();
        fit();
        keepDraft("reply", input.value);
      });
      input.addEventListener("keydown", (e) => {
        // Comme dans une messagerie : Entrée envoie, Maj + Entrée va à la ligne.
        if (e.key !== "Enter" || e.shiftKey || inComposition(e)) return;
        e.preventDefault();
        post();
      });
      form.addEventListener("submit", (e) => {
        e.preventDefault();
        post();
      });
      reply = { form, input };
      paint();
      if (input.value) requestAnimationFrame(fit);
    }
    // Un autre message arrive pendant l'écriture ou la dictée : le champ reste, seul son destinataire change.
    reply.input.placeholder = label;
    reply.input.setAttribute("aria-label", label);
    return reply.form;
  };

  /** Garde-fou : chaque message appelle un agent, le serveur en limite le nombre. Dit avant d'écrire, pas au refus. */
  const quotaText = (d: ReviewDetail) =>
    d.quota && d.quota.remaining < QUOTA_SHOWN ? r.quota(d.quota.reason, d.quota.remaining, minutes(d.quota.resetInMs)) : "";
  const quotaNote = (d: ReviewDetail) => {
    const note = d.state === "validated" ? "" : quotaText(d);
    return note && h("p", { class: `quota${d.quota!.remaining ? "" : " paused"}` }, icon(d.quota!.remaining ? ICONS.info : ICONS.timer), h("span", {}, note));
  };

  /** Description du ticket, repliée ou non. Gardée d'un affichage à l'autre : son animation n'est pas coupée. */
  const descriptionSection = (d: ReviewDetail): HTMLElement => {
    const same = described?.id === d.id;
    if (same && described!.text === d.description) return described!.element;
    const open = same ? described!.open : d.criteria.length === 0;
    const content = h("div", { id: "st-review-description", hidden: !open }, h("div", { class: "md" }, renderMarkdown(d.description || r.noDescription)));
    const toggle = h(
      "button",
      { type: "button", "data-act": "description", "aria-expanded": open ? "true" : "false", "aria-controls": content.id },
      icon(ICONS.expand),
      t.description,
    );
    const section = { id: d.id, text: d.description, open, element: h("section", { class: "review-section" }, h("h3", {}, toggle), content) };
    toggle.addEventListener("click", () => {
      section.open = !section.open;
      toggle.setAttribute("aria-expanded", String(section.open));
      reveal(content, section.open);
    });
    described = section;
    return section.element;
  };

  function renderTicket(focus?: string) {
    const ticket = detail ?? current!;
    heading.textContent = ticket.title;
    setTip(heading, ticket.title);
    subtitle.replaceChildren(...[ticket.key, ticket.statusLabel].filter(Boolean).join(" · "));
    back.hidden = false;
    badge.hidden = true;
    const scroll = body.scrollTop;

    if (!detail) {
      enter(`loading:${ticket.id}`, "forward");
      foot.hidden = true;
      body.replaceChildren(loading());
      return;
    }
    const d = detail;
    const entered = enter(`ticket:${d.id}`, "up");
    const state = started(d) ? "started" : d.state;
    const changed = !entered && lastState !== state;
    lastState = state;
    // Retour du formulaire de bug : le message qu'on vient d'envoyer arrive dans le fil, les autres y sont déjà.
    const returned = entered && o.memory.sent === d.id;
    if (returned) {
      delete o.memory.sent;
      followUntil = performance.now() + FOLLOW_MS;
    }
    const fresh = returned ? d.messages.filter((message) => message.author === "tester").at(-1)?.id : undefined;
    if (entered) for (const message of d.messages) if (message.id !== fresh) known.add(message.id);
    // Le message déjà montré revient avec l'identifiant du serveur : il ne rejoue pas son entrée.
    const echo = sent && d.messages.find((message) => !known.has(message.id) && message.author === "tester" && message.text.trim() === sent);
    if (echo && !echo.id.startsWith(LOCAL_ID)) {
      known.add(echo.id);
      sent = "";
    }
    const active = o.root.activeElement as HTMLElement | null;
    const writing = active && reply?.form.contains(active) ? active : null;
    body.replaceChildren(
      h("div", { class: "review-state" }, pill(d, changed), d.by && h("span", {}, r.by(d.by)), ticketLink(d as never, t)),
      d.criteria.length ? criteriaSection(d) : h("p", { class: "review-note" }, r.noCriteria),
      descriptionSection(d),
      ...(d.messages.length || d.state === "question"
        ? [
            h(
              "section",
              { class: "review-section" },
              h("h3", {}, r.thread),
              h("ul", { class: "thread" }, ...d.messages.map((message) => bubble(message, !known.has(message.id)))),
              d.state === "question" && h("p", { class: "waiting", role: "status" }, h("i", { "aria-hidden": "true" }, h("b"), h("b"), h("b")), r.waiting),
              replyForm(d),
              quotaNote(d),
            ),
          ]
        : []),
    );
    body.scrollTop = scroll;
    writing?.focus({ preventScroll: true });
    dropDictation();
    if (performance.now() < followUntil) body.scrollTo?.({ top: body.scrollHeight, behavior: stillness() ? "auto" : "smooth" });
    for (const message of d.messages) known.add(message.id);
    judgedIndex = -1;
    renderFoot(d);
    if (focus) element.querySelector<HTMLElement>(focus)?.focus({ preventScroll: true });
  }

  function renderFoot(d: ReviewDetail, force = false) {
    // Une saisie ou un envoi en cours n'est jamais redessiné par le rafraîchissement.
    if (!force && !foot.hidden && foot.dataset.ticket === d.id && (sending || (composing && foot.querySelector("textarea")))) return;
    foot.hidden = false;
    foot.dataset.ticket = d.id;
    if (composing) {
      const input = h("textarea", { class: "input", name: "question", maxlength: 5000, rows: 3, placeholder: r.questionPlaceholder, "aria-label": r.question });
      input.value = draftOf("question");
      const submit = h("button", { class: "btn small primary", type: "submit" }, r.send);
      const form = h("form", { class: "composer", novalidate: true });
      const voice = voiceIn(form, input, t.dictate);
      const cancel = h("button", { class: "btn small ghost", type: "button", onclick: () => compose(false) }, t.cancel);
      form.append(...[input, voice?.slot, h("div", { class: "composer-actions" }, voice?.button, cancel, submit)].filter((item): item is HTMLElement => !!item));
      const post = () => {
        if (!input.value.trim()) input.focus();
        else void act("question", submit, input.value);
      };
      input.addEventListener("input", () => keepDraft("question", input.value));
      input.addEventListener("keydown", (e) => {
        if (e.key !== "Enter" || !(e.metaKey || e.ctrlKey) || inComposition(e)) return;
        e.preventDefault();
        post();
      });
      form.addEventListener("submit", (e) => {
        e.preventDefault();
        post();
      });
      foot.replaceChildren(form);
      return;
    }
    const failed = verdicts().filter((value) => value === false).length;
    const validate = h("button", { class: failed ? "btn" : "btn primary", type: "button" }, icon(ICONS.check), r.validate);
    validate.dataset.act = "validate";
    // Un critère non conforme et « Valider » : sans doute un oubli, on demande une seconde fois.
    if (failed && confirming) validate.replaceChildren(icon(ICONS.check), r.validateAnyway);
    validate.addEventListener("click", () => {
      if (!failed || confirming) return void act("validate", validate);
      confirming = true;
      tell(r.confirmFailed(failed), "warn");
      validate.replaceChildren(icon(ICONS.check), r.validateAnyway);
    });
    foot.replaceChildren(
      h(
        "button",
        {
          class: "btn",
          type: "button",
          "data-act": "ask",
          // Pas « disabled » : le bouton garde le focus et dit pourquoi il ne répond pas.
          "aria-disabled": d.quota?.remaining === 0 && "true",
          title: d.quota?.remaining === 0 && quotaText(d),
          onclick: () => (detail?.quota?.remaining === 0 ? tell(quotaText(detail), "warn") : compose(true)),
        },
        icon(TYPE_ICONS.question!),
        r.ask,
      ),
      h(
        "button",
        { class: failed ? "btn bug strong" : "btn bug", type: "button", "data-act": "bug", onclick: () => !sending && o.onBug(d, checked()) },
        icon(TYPE_ICONS.bug!),
        r.bug,
      ),
      ...(d.state === "validated" ? [] : [validate]),
    );
  }

  function compose(open: boolean) {
    composing = open;
    confirming = false;
    resize(foot, () => renderFoot(detail!, true));
    dropDictation();
    foot.querySelector<HTMLElement>(open ? "textarea" : '[data-act="ask"]')?.focus();
  }

  async function act(action: "validate" | "question", button: HTMLButtonElement, message?: string, replying = false) {
    if (sending || !detail) return;
    const d = detail;
    if (message && unanswered(d).includes(message.trim())) return tell(r.alreadyAsked, "warn"); // l'agent a déjà été appelé
    dictating?.end();
    // Une lecture en cours daterait d'avant cet envoi : elle effacerait le message à son retour.
    clearTimeout(timer);
    abort.abort();
    sending = true;
    // Le champ se fige : sans ce détour, le focus et les frappes suivantes partiraient dans l'app.
    const held = o.root.activeElement as HTMLElement | null;
    const holding = !!held && (foot.contains(held) || !!reply?.form.contains(held));
    if (holding) heading.focus({ preventScroll: true });
    let failed = false;
    const field: DraftField = replying ? "reply" : "question";
    const restore = busy(button, replying ? "" : t.sending);
    foot.inert = true;
    if (reply) reply.form.inert = true;
    const input = { ticketId: d.id, message, criteria: replying ? [] : checked(), ...(replying && { reply: true }) };
    const content = JSON.stringify([action, input]);
    // Une réponse perdue n'est pas un envoi perdu : le même contenu réessayé n'est pas posté deux fois.
    const requestId = failedSend?.content === content ? failedSend.id : uuid();
    try {
      const result = await o.send(action, { ...input, requestId });
      failedSend = null;
      if (closed) return;
      lastAction = Date.now();
      composing = false;
      confirming = false;
      sending = false;
      if (message) keepDraft(field, "", d.id); // seul le texte envoyé s'efface, pas l'autre brouillon
      if (replying) reply = null;
      const asked = replying ? [r.replied, r.repliedQuietly] : [r.asked, r.askedQuietly];
      const done = action === "validate" ? r.validated(d.key) : asked[result.agentNotified ? 0 : 1]!;
      tell(result.incomplete ? r.incomplete : done, result.incomplete || (action === "question" && !result.agentNotified) ? "warn" : "ok");
      // L'état change tout de suite à l'écran ; le serveur confirme juste après.
      const messages = [...d.messages];
      if (message) {
        sent = message.trim();
        messages.push({ id: LOCAL_ID + requestId, author: "tester", outcome: "question", text: sent, createdAt: new Date().toISOString() });
        followUntil = performance.now() + FOLLOW_MS;
      }
      detail = { ...d, messages, state: action === "validate" ? "validated" : "question", quota: result.quota ?? d.quota };
      if (tickets) tickets = tickets.map((ticket) => (ticket.id === d.id ? { ...ticket, state: detail!.state } : ticket));
      resize(foot, renderTicket);
      // Dernier ticket de la liste : on fête la recette entière.
      if (action === "validate" && !result.incomplete) confetti(tickets?.every((ticket) => ticket.state === "validated") ? 60 : 26);
      heading.focus({ preventScroll: true });
      // Redessiné trop tôt, le fil couperait l'arrivée du message.
      clearTimeout(timer);
      timer = setTimeout(() => void refresh(), SETTLE_MS);
    } catch (error) {
      failedSend = { content, id: requestId, ticket: d.id, message: message?.trim(), field };
      if (closed) return;
      failed = true;
      sending = false;
      restore();
      const wait = error instanceof ApiError && error.retryInMs;
      // Refusé par un garde-fou : l'affichage le dit, avec le temps à attendre. Le texte écrit reste.
      const quota = error instanceof ApiError ? error.quota : undefined;
      if (quota) detail = { ...d, quota };
      tell(quota ? quotaText(detail!) : wait ? t.limit.refused(minutes(wait)) : r.sendError, "warn");
    } finally {
      foot.inert = false;
      if (reply) reply.form.inert = false;
      if (failed) {
        if (holding && o.root.activeElement === heading) held.focus({ preventScroll: true });
        schedule();
      }
    }
  }

  /** L'envoi avait échoué ici, mais il est bien arrivé : le serveur le rend. Le champ ne garde pas un texte déjà parti. */
  function settleFailedSend(next: ReviewDetail) {
    const lost = failedSend;
    if (!lost?.message || lost.ticket !== next.id || !unanswered(next).includes(lost.message)) return;
    failedSend = null;
    tell("");
    if (draftOf(lost.field).trim() !== lost.message) return; // réécrit depuis : à lui
    keepDraft(lost.field, "");
    if (lost.field === "reply") reply = null;
    else if (composing) compose(false);
  }

  // --- Chargement ---------------------------------------------------------------

  const passTime = () => {
    for (const time of Array.from(body.querySelectorAll("time"))) time.textContent = ago(time.dataset.at ?? "");
  };
  const retry = () => {
    heading.focus({ preventScroll: true }); // le bouton « Réessayer » disparaît
    body.replaceChildren(loading());
    void refresh();
  };

  /** Recharge ce qui est affiché. En arrière-plan, un échec laisse l'affichage en place. */
  async function refresh() {
    clearTimeout(timer);
    abort.abort();
    abort = new AbortController();
    const { signal } = abort;
    const id = current?.id;
    try {
      if (id) {
        const next = await o.detail(id, signal);
        if (closed || signal.aborted) return;
        const answered = detail?.state === "question" && next.state === "answered";
        if (detail && snapshot(detail) === snapshot(next)) {
          // Rien de neuf : ni le focus ni un texte sélectionné ne sont perdus. Seules les heures avancent.
          passTime();
        } else {
          const active = o.root.activeElement as HTMLElement | null;
          const inside = !!active && (body.contains(active) || foot.contains(active));
          const { check, act: action } = active?.dataset ?? {};
          // Le testeur attendait en bas du fil : la réponse arrive sous ses yeux.
          if (answered && body.scrollHeight - body.scrollTop - body.clientHeight < 60) followUntil = performance.now() + FOLLOW_MS;
          detail = next;
          settleFailedSend(next);
          renderTicket(check ? `[data-check="${check}"]` : action ? `[data-act="${action}"]` : undefined);
          // L'élément qui avait le focus n'existe plus : il reste dans le panneau, pas dans l'app.
          if (inside && !element.contains(o.root.activeElement)) heading.focus({ preventScroll: true });
        }
        if (answered) tell(r.answered);
        if (tickets) {
          tickets = tickets.map((ticket) => (ticket.id === id ? next : ticket));
          o.onLoaded(tickets);
        }
      } else {
        const next = await o.load(signal);
        if (closed || signal.aborted) return;
        const same = JSON.stringify([tickets, truncated]) === JSON.stringify([next.tickets, next.truncated]);
        ({ tickets, truncated } = next);
        o.onLoaded(tickets);
        // Rien de neuf : redessiner ferait perdre le focus, ou le clic en cours sur une ligne.
        if (same) {
          passTime();
          return schedule();
        }
        // La liste est redessinée : le filtre, la page ou la ligne qui avait le focus le retrouve.
        const active = o.root.activeElement as HTMLElement | null;
        const inside = !!active && body.contains(active);
        const { filter: chip, ticket, page: turn } = active?.dataset ?? {};
        renderList(chip ? `[data-filter="${chip}"]` : turn ? `[data-page="${turn}"]:not(:disabled)` : undefined);
        if (ticket) Array.from(body.querySelectorAll<HTMLElement>("[data-ticket]")).find((el) => el.dataset.ticket === ticket)?.focus({ preventScroll: true });
        if (inside && !element.contains(o.root.activeElement)) heading.focus({ preventScroll: true });
      }
    } catch (error) {
      if (closed || signal.aborted) return;
      if (id ? !detail : !tickets) body.replaceChildren(failure(error, retry));
    }
    schedule();
  }

  function schedule() {
    clearTimeout(timer);
    if (closed) return;
    const delay = Date.now() - lastAction < FAST_WINDOW_MS && detail?.state === "question" ? POLL_FAST_MS : POLL_SLOW_MS;
    // Onglet caché : rien ne part, le retour sur l'onglet rafraîchit.
    timer = setTimeout(() => (document.hidden || sending ? schedule() : void refresh()), delay);
  }
  const onVisible = () => !document.hidden && !sending && void refresh();
  document.addEventListener("visibilitychange", onVisible);

  // Le clavier du panneau ne déclenche pas les raccourcis de l'app. Échap : un cran en arrière.
  for (const type of ["keydown", "keyup", "keypress"] as const) {
    element.addEventListener(type, (event) => {
      event.stopPropagation();
      const e = event as KeyboardEvent;
      if (type !== "keydown" || inComposition(e)) return;
      if (e.key === "Escape") {
        e.preventDefault();
        if (sending) return;
        if (dictating) dictating.end();
        else if (composing) compose(false);
        else if (current) openList(true);
        else o.onClose();
      }
    });
  }

  const reopened = o.memory.ticket;
  if (reopened) {
    current = { id: reopened, title: r.title, state: "pending", statusLabel: "", updatedAt: "" };
    renderTicket();
  } else renderList();
  void refresh();

  return {
    element,
    refresh: () => void (sending || refresh()),
    focus: () => heading.focus({ preventScroll: true }),
    destroy() {
      closed = true;
      dictating?.end();
      clearTimeout(timer);
      clearTimeout(saving);
      o.remember();
      abort.abort();
      document.removeEventListener("visibilitychange", onVisible);
    },
  };
}
