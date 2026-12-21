import type { AnnotateSession } from "./annotate";
import {
  addComment,
  findSimilar,
  isUnsupported,
  KEY_HEADER,
  listMine,
  reopenTicket,
  safeUrl,
  testerKey,
  validateTicket,
  type Action,
  type ApiContext,
  type SimilarQuery,
} from "./api";
import { captureViewport, preloadCapture, type Screenshot } from "./capture";
import { collectEnvironment, redactUrl, startRecorder, type Recorder } from "./context";
import { applyStyles, h, icon, ICONS, leave, pageNonce, trapFocus } from "./dom";
import { describeElement, hoverLabel } from "./element";
import { messages, resolveLocale, type Messages } from "./i18n";
import { cleanMetadata, clip, LIMITS } from "./limits";
import { buildMask } from "./mask";
import { isRetryable, startOutbox, type OutboxRunner } from "./outbox";
import { styles } from "./styles";
import { SubmitError, sendReport, uuid } from "./submit";
import { busy, similarBox, type SimilarBox } from "./tickets";
import type {
  ElementInfo,
  Environment,
  FeedbackType,
  HeaderMap,
  Locale,
  MyTicket,
  OpenMode,
  Rect,
  Reporter,
  Selection,
  Severity,
  SimilarTicket,
  SnapReport,
  SnapticketOptions,
} from "./types";

export const DEFAULT_TYPES: FeedbackType[] = [
  { id: "bug", severity: true },
  { id: "improvement" },
  { id: "idea" },
  { id: "question" },
];

const SEVERITIES: Severity[] = ["blocking", "major", "minor"];
const REPORTER_STORAGE_KEY = "snapticket:reporter";
const CLICK_TOLERANCE = 5;
const MIN_AREA = 8;
const TOAST_MS = 8000;
const SEND_TIMEOUT_MS = 60_000;
/** Anti-rebond de la recherche de doublons pendant la saisie du titre. */
const SIMILAR_DEBOUNCE_MS = 600;
/** Premier coup d'œil à « Mes retours » après l'init, pour le point du lanceur. */
const MINE_CHECK_DELAY_MS = 3000;

// Événements arrêtés à l'hôte du widget : les modales de la page (Radix, MUI, Headless UI...) ne doivent
// ni se fermer sur un clic « à l'extérieur », ni reprendre le focus, ni bloquer le défilement du formulaire.
const HOST_EVENTS = [
  "pointerdown",
  "pointerup",
  "mousedown",
  "mouseup",
  "click",
  "touchstart",
  "touchend",
  "touchmove",
  "wheel",
  "focusin",
  "focusout",
  "keydown",
  "keyup",
] as const;

// Touches qui font défiler la page : bloquées pendant la capture, pour que les masques restent en place.
const SCROLL_KEYS = new Set([" ", "PageDown", "PageUp", "ArrowDown", "ArrowUp", "ArrowLeft", "ArrowRight", "Home", "End"]);

type State = "idle" | "selecting" | "capturing" | "editing" | "sending" | "mine";

interface Draft {
  /** Réutilisé à chaque nouvel essai : le serveur ne crée pas de doublon. */
  id: string;
  type: string;
  title: string;
  description: string;
  severity?: Severity;
  technical: boolean;
  reporter: Reporter;
  selection?: Selection;
  page?: SnapReport["page"];
  environment?: Environment;
  screenshot: Screenshot | null;
  includeScreenshot: boolean;
}

interface DialogRefs {
  backdrop: HTMLElement;
  dialog: HTMLElement;
  sendButton: HTMLButtonElement;
  error: HTMLElement;
  title: HTMLInputElement;
  similar: SimilarBox;
  /** Redessine l'aperçu (après annotation). */
  refreshPreview: () => void;
}

export class Widget {
  private readonly host: HTMLElement;
  private readonly root: ShadowRoot;
  private readonly t: Messages;
  private readonly types: FeedbackType[];
  private readonly recorder: Recorder;
  private readonly matchesHotkey: ((e: KeyboardEvent) => boolean) | null;
  private readonly launcher: HTMLButtonElement | null = null;
  private readonly launcherDot: HTMLElement;
  /** Sélecteur des zones sensibles : masquées sur la capture, texte jamais envoyé. */
  private readonly mask: string;
  private readonly locale: Locale;
  /** Nonce CSP pour les feuilles de style en balise <style> (navigateurs sans adoptedStyleSheets). */
  private readonly nonce: string | undefined;
  private readonly api: ApiContext;
  private readonly outbox: OutboxRunner;

  private state: State = "idle";
  private user: Reporter | undefined;
  private draft: Draft | null = null;
  private dialog: DialogRefs | null = null;
  private cleanupSelection: (() => void) | null = null;
  private toast: HTMLElement | null = null;
  private toastTimer: ReturnType<typeof setTimeout> | undefined;
  private returnFocus: HTMLElement | null = null;
  /** Incrémenté à chaque capture et à chaque fermeture : une capture dépassée est ignorée. */
  private generation = 0;
  private captureUi: HTMLElement[] = [];
  private sendAbort: AbortController | null = null;
  private destroyed = false;
  private readonly idleListeners = new Set<() => void>();
  /** Actions que l'endpoint ne connaît pas (404/501) : on ne les redemande plus. */
  private readonly unsupported = new Set<Action>();
  private similarTimer: ReturnType<typeof setTimeout> | undefined;
  private similarAbort: AbortController | null = null;
  private mineTimer: ReturnType<typeof setTimeout> | undefined;
  private badgeLoading = false;
  /** Tickets à valider, d'après le dernier « Mes retours ». */
  private toValidate = 0;
  /** Bouton « Mes retours » de la barre de sélection, mis à jour quand le compteur arrive. */
  private mineButton: HTMLElement | null = null;
  private panel: HTMLElement | null = null;
  /** Éditeur d'annotations ouvert (ou en cours de chargement). */
  private annotating = false;
  private annotator: AnnotateSession | null = null;

  constructor(private readonly options: SnapticketOptions) {
    this.locale = resolveLocale(options.locale);
    this.t = messages(this.locale);
    this.types = options.types?.length ? options.types : DEFAULT_TYPES;
    this.user = options.user;
    this.mask = buildMask(options.mask);
    this.matchesHotkey = options.hotkey === false ? null : parseHotkey(options.hotkey ?? "alt+shift+s");

    this.host = document.createElement("snapticket-widget");
    this.host.setAttribute("data-snapticket", "");
    this.host.style.cssText = `position:fixed;top:0;left:0;width:0;height:0;z-index:${options.zIndex ?? 2147483000};`;
    if (options.accentColor) this.host.style.setProperty("--st-accent", options.accentColor);
    this.host.setAttribute("data-theme", options.theme ?? "light");
    for (const [name, value] of Object.entries(options.cssVars ?? {})) {
      if (name.startsWith("--st-")) this.host.style.setProperty(name, value);
    }
    if (options.offset?.x !== undefined) this.host.style.setProperty("--st-x", `${options.offset.x}px`);
    if (options.offset?.y !== undefined) this.host.style.setProperty("--st-y", `${options.offset.y}px`);
    this.root = this.host.attachShadow({ mode: "open" });
    this.nonce = options.nonce ?? pageNonce();
    applyStyles(this.root, styles, this.nonce);
    for (const type of HOST_EVENTS) this.host.addEventListener(type, stopPropagation, { passive: true });

    // Point « à valider » : posé sur le lanceur quand un ticket attend l'avis du testeur.
    this.launcherDot = h("span", { class: "launcher-dot", hidden: true, "aria-hidden": "true" });
    if (options.launcher !== false) {
      this.launcher = h(
        "button",
        {
          class: `launcher pos-${this.position}`,
          type: "button",
          "aria-label": this.t.launcher,
          onclick: () => this.open(),
        },
        icon(ICONS.report),
        h("span", {}, this.t.launcher),
        this.launcherDot,
      );
      this.root.append(this.launcher);
    }

    this.api = {
      endpoint: options.endpoint,
      project: options.project,
      credentials: options.credentials,
      headers: () => this.userHeaders(),
    };

    // Sous <html> et non <body> : les routeurs qui remplacent le body (Turbo, Astro, htmx) ne l'emportent pas,
    // et les modales qui masquent les enfants du body (aria-hidden) ne le cachent pas.
    try {
      document.documentElement.append(this.host);
      window.addEventListener("keydown", this.onWindowKeydown, true);
      // L'enregistreur en dernier : si le montage échoue, la page n'est jamais laissée avec nos crochets.
      this.recorder = startRecorder({
        console: options.console !== false,
        network: options.network !== false,
        steps: options.steps !== false,
        ignoreUrl: options.endpoint,
        exclude: this.host,
        mask: this.mask,
        keyLabels: this.t.keys,
      });
    } catch (error) {
      window.removeEventListener("keydown", this.onWindowKeydown, true);
      this.host.remove();
      throw error;
    }

    // Rapports restés en file (réseau coupé, serveur saturé) : renvoyés au démarrage, au retour du réseau, puis
    // toutes les 60 s.
    this.outbox = startOutbox({
      endpoint: options.endpoint,
      project: options.project,
      send: (report, screenshot) => this.sendQueued(report, screenshot),
      onSent: (result, report) => {
        if (this.destroyed) return;
        if (!this.isBusy()) this.showToast(this.t.sent(result.key), { url: result.url });
        this.options.onSubmitted?.(result, report);
      },
      onFailed: (error) => this.options.onError?.(error),
    });
    if (this.launcher) this.mineTimer = setTimeout(() => void this.refreshBadge(), MINE_CHECK_DELAY_MS);
  }

  private get position() {
    return this.options.position ?? "bottom-right";
  }

  // ---------------------------------------------------------------------------
  // API publique
  // ---------------------------------------------------------------------------

  open(mode: OpenMode = "select") {
    if (this.destroyed || this.state !== "idle") return;
    if (!this.host.isConnected) document.documentElement.append(this.host);
    const active = document.activeElement;
    this.returnFocus = active instanceof HTMLElement ? active : null;
    if (mode === "mine") {
      void this.showMine();
      return;
    }
    // Le moteur de capture se charge pendant que le testeur choisit sa zone.
    if (this.options.screenshot !== false) void preloadCapture();
    void this.refreshBadge();
    if (mode === "page") void this.selectPage();
    else this.startSelection();
  }

  close() {
    this.generation++;
    this.sendAbort?.abort();
    this.sendAbort = null;
    this.stopSimilar();
    this.annotator?.cancel();
    this.annotator = null;
    this.cleanupSelection?.();
    this.cleanupSelection = null;
    this.removeCaptureUi();
    this.removeDialog(true);
    if (this.panel) leave(this.panel, true);
    this.panel = null;
    releaseScreenshot(this.draft?.screenshot);
    this.draft = null;
    this.state = "idle";
    this.setLauncherVisible(true);
    this.returnFocus?.focus?.();
    this.returnFocus = null;
    if (!this.destroyed) for (const listener of Array.from(this.idleListeners)) listener();
  }

  setUser(user: Reporter | undefined) {
    this.user = user;
  }

  /** Sélection, capture, formulaire ou envoi en cours. */
  isBusy(): boolean {
    return this.state !== "idle";
  }

  /** Appelé à chaque retour au repos (formulaire fermé ou envoyé). Renvoie le désabonnement. */
  onIdle(listener: () => void): () => void {
    this.idleListeners.add(listener);
    return () => this.idleListeners.delete(listener);
  }

  destroy() {
    this.destroyed = true;
    this.idleListeners.clear();
    this.close();
    clearTimeout(this.toastTimer);
    clearTimeout(this.mineTimer);
    window.removeEventListener("keydown", this.onWindowKeydown, true);
    this.recorder.stop();
    this.outbox.stop();
    this.host.remove();
  }

  // ---------------------------------------------------------------------------
  // Sélection : survol = élément, glisser = zone
  // ---------------------------------------------------------------------------

  private startSelection() {
    this.state = "selecting";
    this.setLauncherVisible(false);
    const t = this.t;

    const overlay = h("div", { class: "overlay", "data-testid": "snapticket-overlay" });
    const label = h("span", { class: "box-label" });
    const box = h("div", { class: "box", hidden: true }, label);
    const mine =
      !this.unsupported.has("mine") &&
      h(
        "button",
        {
          class: "btn small ghost",
          type: "button",
          onclick: () => {
            this.cleanupSelection?.();
            this.cleanupSelection = null;
            void this.showMine();
          },
        },
        icon(ICONS.list),
        t.mine,
      );
    // Le compteur est redemandé à chaque ouverture : il s'affiche dès que la réponse arrive.
    this.mineButton = mine || null;
    this.paintMineButton();
    const hint = h(
      "div",
      { class: "hint", role: "toolbar", "aria-label": t.hint },
      h("span", {}, t.hint),
      h("kbd", {}, "Esc"),
      h("button", { class: "btn small", type: "button", onclick: () => void this.selectPage() }, t.wholePage),
      mine,
      h("button", { class: "btn small ghost", type: "button", onclick: () => this.close() }, t.cancel),
    );

    let start: { x: number; y: number } | null = null;
    // Le survol est traité une fois par image (requestAnimationFrame), et seulement si l'élément change.
    let frame = 0;
    let pending: { x: number; y: number } | null = null;
    let hovered: Element | null = null;

    const show = (rect: Rect, text: string, drawing: boolean) => {
      box.hidden = false;
      box.classList.toggle("drawing", drawing);
      // Position par transform : pas de recalcul de mise en page avant le prochain elementsFromPoint.
      Object.assign(box.style, {
        transform: `translate(${rect.x}px, ${rect.y}px)`,
        width: `${rect.width}px`,
        height: `${rect.height}px`,
      });
      label.textContent = text;
      label.style.top = rect.y < 34 ? `${rect.height + 6}px` : "-30px";
    };

    const render = () => {
      frame = 0;
      const point = pending;
      if (!point) return;
      if (start) {
        const rect = rectBetween(start, point);
        if (rect.width >= CLICK_TOLERANCE || rect.height >= CLICK_TOLERANCE) {
          show(rect, t.areaLabel(Math.round(rect.width), Math.round(rect.height)), true);
        }
        return;
      }
      const el = this.elementAt(point.x, point.y);
      if (el === hovered) return;
      hovered = el;
      if (!el) {
        box.hidden = true;
        return;
      }
      show(rectOf(el), hoverLabel(el), false);
    };

    const onMove = (e: PointerEvent) => {
      pending = { x: e.clientX, y: e.clientY };
      if (!frame) frame = requestAnimationFrame(render);
    };
    // La page défile sous le calque (molette) : l'élément survolé a bougé, on le recalcule.
    const onScroll = () => {
      hovered = null;
      if (!frame) frame = requestAnimationFrame(render);
    };
    window.addEventListener("scroll", onScroll, { capture: true, passive: true });

    const onDown = (e: PointerEvent) => {
      if (e.button !== 0) return;
      e.preventDefault();
      start = { x: e.clientX, y: e.clientY };
      overlay.setPointerCapture?.(e.pointerId);
    };

    const onUp = (e: PointerEvent) => {
      if (!start) return;
      hovered = null;
      const rect = rectBetween(start, { x: e.clientX, y: e.clientY });
      start = null;
      if (rect.width < CLICK_TOLERANCE && rect.height < CLICK_TOLERANCE) {
        const el = this.elementAt(e.clientX, e.clientY);
        if (el) void this.finishSelection({ kind: "element", rect: rectOf(el), element: describeElement(el, this.mask) });
        return;
      }
      if (rect.width < MIN_AREA || rect.height < MIN_AREA) {
        box.hidden = true;
        return;
      }
      // Pour une zone, on note aussi l'élément sous son centre : c'est souvent lui qui pose problème.
      const center = this.elementAt(rect.x + rect.width / 2, rect.y + rect.height / 2);
      void this.finishSelection({
        kind: "area",
        rect,
        ...(center && { element: describeElement(center, this.mask) }),
      });
    };

    // Geste interrompu (appel entrant, défilement natif, capture perdue) : on oublie le point de départ.
    const onCancel = () => {
      if (!start) return;
      start = null;
      hovered = null;
      box.hidden = true;
    };

    overlay.addEventListener("pointermove", onMove);
    overlay.addEventListener("pointerdown", onDown);
    overlay.addEventListener("pointerup", onUp);
    overlay.addEventListener("pointercancel", onCancel);
    overlay.addEventListener("lostpointercapture", onCancel);
    this.root.append(overlay, box, hint);
    hint.querySelector("button")?.focus({ preventScroll: true });

    this.cleanupSelection = () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("scroll", onScroll, { capture: true });
      overlay.remove();
      box.remove();
      hint.remove();
    };
  }

  /** Élément de la page sous le pointeur, en ignorant le widget lui-même. */
  private elementAt(x: number, y: number): Element | null {
    for (const el of document.elementsFromPoint(x, y)) {
      if (el === this.host || this.host.contains(el)) continue;
      if (el === document.documentElement) continue;
      return el;
    }
    return null;
  }

  private async selectPage() {
    await this.finishSelection({
      kind: "page",
      rect: { x: 0, y: 0, width: window.innerWidth, height: window.innerHeight },
    });
  }

  private async finishSelection(selection: Omit<Selection, "scroll">) {
    this.cleanupSelection?.();
    this.cleanupSelection = null;
    this.setLauncherVisible(false);
    this.state = "capturing";
    const generation = ++this.generation;

    const fullSelection: Selection = { ...selection, scroll: { x: window.scrollX, y: window.scrollY } };
    // Le calque empêche un clic pendant la capture d'atteindre la page (lancer une vidéo, suivre un lien...)
    // et la page de défiler : les zones masquées, mesurées au départ, restent à leur place.
    const shield = h("div", { class: "shield" });
    const block = (e: Event) => e.preventDefault();
    shield.addEventListener("wheel", block, { passive: false });
    shield.addEventListener("touchmove", block, { passive: false });
    const pill = h("div", { class: "pill", role: "status" }, h("span", { class: "spinner", "aria-hidden": "true" }), this.t.capturing);
    this.root.append(shield, pill);
    this.captureUi = [shield, pill];

    let screenshot: Screenshot | null = null;
    if (this.options.screenshot !== false) {
      // La capture télécharge images et polices par fetch : ce ne sont pas des erreurs de l'app.
      const resume = this.recorder.pause();
      try {
        screenshot = await captureViewport({
          exclude: this.host,
          mask: this.mask,
          highlight: selection.kind === "page" ? undefined : selection.rect,
          accent: this.accent(),
        });
      } finally {
        resume();
      }
    }
    // Fermé, détruit ou remplacé par une autre capture pendant le rendu : on jette l'image.
    if (generation !== this.generation || this.state !== "capturing") {
      releaseScreenshot(screenshot);
      return;
    }
    this.removeCaptureUi();

    // Une nouvelle sélection garde le texte déjà saisi.
    const draft = this.draft ?? this.newDraft();
    draft.selection = fullSelection;
    draft.page = { url: redactUrl(location.href), title: clip(document.title, LIMITS.pageTitle) };
    draft.environment = collectEnvironment(this.options.env, this.options.release);
    releaseScreenshot(draft.screenshot);
    draft.screenshot = screenshot;
    draft.includeScreenshot = screenshot !== null;
    this.draft = draft;
    this.renderDialog();
  }

  private newDraft(): Draft {
    return {
      id: uuid(),
      type: this.types[0]!.id,
      title: "",
      description: "",
      technical: true,
      reporter: loadReporter(),
      screenshot: null,
      includeScreenshot: false,
    };
  }

  // ---------------------------------------------------------------------------
  // Formulaire
  // ---------------------------------------------------------------------------

  private renderDialog() {
    this.removeDialog();
    this.state = "editing";
    const t = this.t;
    const draft = this.draft!;
    const headingId = "snapticket-heading";

    const hasSeverity = () => this.types.find((type) => type.id === draft.type)?.severity === true;

    const severityField = h(
      "fieldset",
      { hidden: !hasSeverity() },
      h("legend", {}, t.severity),
      h(
        "div",
        { class: "choices" },
        ...SEVERITIES.map((severity) =>
          choice("severity", severity, t.severities[severity], draft.severity === severity, () => {
            draft.severity = severity;
          }),
        ),
      ),
    );

    const typeField = h(
      "fieldset",
      {},
      h("legend", {}, t.type),
      h(
        "div",
        { class: "choices" },
        ...this.types.map((type) =>
          choice("type", type.id, type.label ?? t.types[type.id] ?? type.id, draft.type === type.id, () => {
            draft.type = type.id;
            severityField.hidden = !hasSeverity();
            this.scheduleSimilar(); // les doublons se cherchent parmi les tickets du même type
          }),
        ),
      ),
    );

    const title = h("input", {
      class: "input",
      name: "title",
      maxlength: 200,
      autocomplete: "off",
      placeholder: t.titlePlaceholder,
      "aria-required": "true",
    });
    title.value = draft.title;
    title.addEventListener("input", () => {
      draft.title = title.value;
      title.removeAttribute("aria-invalid");
      this.scheduleSimilar();
    });
    const similar = similarBox(t, (match, button) => void this.sendDuplicate(match, button));

    const description = h("textarea", {
      class: "input",
      name: "description",
      maxlength: 5000,
      placeholder: t.descriptionPlaceholder,
    });
    description.value = draft.description;
    description.addEventListener("input", () => {
      draft.description = description.value;
    });

    const askReporter = this.options.askReporter !== false && !this.user?.email && !this.user?.name;
    const reporterRow = askReporter ? this.renderReporterFields(draft) : null;

    const technical = h("input", { type: "checkbox", name: "technical" });
    technical.checked = draft.technical;
    technical.addEventListener("change", () => {
      draft.technical = technical.checked;
    });

    const error = h("p", { class: "error", role: "alert", hidden: true });
    const sendButton = h("button", { class: "btn primary", type: "submit" }, t.send);
    const preview = this.renderPreview(draft);

    const form = h(
      "form",
      { novalidate: true },
      h(
        "div",
        { class: "body" },
        preview.element,
        typeField,
        severityField,
        h("label", { class: "field" }, h("span", {}, t.title), title),
        similar.element,
        h("label", { class: "field" }, h("span", {}, t.description), description),
        reporterRow,
        h("label", { class: "check" }, technical, h("span", {}, t.technical)),
        error,
      ),
      h(
        "div",
        { class: "actions" },
        h("button", { class: "btn", type: "button", onclick: () => this.close() }, t.cancel),
        sendButton,
      ),
      similar.announcer,
    );
    form.addEventListener("submit", (e) => {
      e.preventDefault();
      void this.submit();
    });

    const dialog = h(
      "div",
      { class: "dialog", role: "dialog", "aria-modal": "true", "aria-labelledby": headingId },
      h(
        "header",
        {},
        h("span", { class: "badge", "aria-hidden": "true" }, icon(ICONS.report)),
        h(
          "div",
          { class: "heading" },
          h("h2", { id: headingId }, t.dialogTitle),
          h("p", { class: "subtitle" }, t.dialogSubtitle(location.pathname)),
        ),
        h(
          "button",
          { class: "icon-btn", type: "button", "aria-label": t.close, onclick: () => this.close() },
          icon(ICONS.close),
        ),
      ),
      form,
    );

    // Le clavier reste dans le widget : les raccourcis de la page ne se déclenchent pas pendant la saisie.
    for (const type of ["keydown", "keyup", "keypress"] as const) {
      dialog.addEventListener(type, (e) => {
        e.stopPropagation();
        if (type !== "keydown") return;
        const key = e as KeyboardEvent;
        if (key.key === "Escape") {
          key.preventDefault();
          if (this.state !== "sending") this.close(); // pas d'annulation accidentelle d'un envoi
        } else if (key.key === "Enter" && (key.metaKey || key.ctrlKey)) {
          key.preventDefault();
          void this.submit();
        } else if (key.key === "Tab") {
          trapFocus(key, dialog, this.root);
        }
      });
    }

    const backdrop = h("div", { class: "backdrop" }, dialog);
    this.root.append(backdrop);
    this.dialog = { backdrop, dialog, sendButton, error, title, similar, refreshPreview: preview.refresh };
    title.focus({ preventScroll: true });
    // Déjà signalé ? Première recherche dès l'ouverture : page et élément suffisent souvent.
    void this.querySimilar();
  }

  private renderPreview(draft: Draft): { element: HTMLElement; refresh: () => void } {
    const t = this.t;
    const container = h("div", { class: "preview" });
    const render = () => {
      container.replaceChildren();
      if (draft.screenshot && draft.includeScreenshot) {
        container.append(previewImage(draft.screenshot, t.screenshot));
      }
      const actions = h(
        "div",
        { class: "preview-actions" },
        draft.screenshot &&
          draft.includeScreenshot &&
          h(
            "button",
            { class: "btn small annotate", type: "button", onclick: () => void this.openAnnotator() },
            icon(ICONS.pen),
            t.annotate,
          ),
        h("button", { class: "btn small ghost", type: "button", onclick: () => this.reselect() }, t.reselect),
        draft.screenshot &&
          draft.includeScreenshot &&
          h(
            "button",
            {
              class: "btn small ghost",
              type: "button",
              onclick: () => {
                draft.includeScreenshot = false;
                render();
              },
            },
            t.removeScreenshot,
          ),
      );
      const caption = draft.screenshot ? this.selectionLabel(draft.selection) : t.noScreenshot;
      // Le sélecteur complet reste dans l'infobulle et dans le ticket.
      const tooltip = draft.selection?.element?.selector ?? caption;
      container.append(h("div", { class: "preview-meta" }, h("span", { title: tooltip }, caption), actions));
    };
    render();
    return { element: container, refresh: render };
  }

  private renderReporterFields(draft: Draft): HTMLElement {
    const t = this.t;
    const name = h("input", { class: "input", name: "name", autocomplete: "name", maxlength: 120 });
    name.value = draft.reporter.name ?? "";
    name.addEventListener("input", () => {
      draft.reporter.name = name.value;
    });
    const email = h("input", { class: "input", name: "email", type: "email", autocomplete: "email", maxlength: 200 });
    email.value = draft.reporter.email ?? "";
    email.addEventListener("input", () => {
      draft.reporter.email = email.value;
    });
    return h(
      "div",
      { class: "row" },
      h("label", { class: "field" }, h("span", {}, t.reporterName), name),
      h("label", { class: "field" }, h("span", {}, t.reporterEmail), email),
    );
  }

  private selectionLabel(selection?: Selection): string {
    const t = this.t;
    if (!selection || selection.kind === "page") return t.pageLabel;
    const size = t.areaLabel(Math.round(selection.rect.width), Math.round(selection.rect.height));
    const target = selection.element && elementName(selection.element);
    if (selection.kind === "area") return target ? `${size} · ${target}` : size;
    return target ? `${t.elementLabel} · ${target}` : t.elementLabel;
  }

  private reselect() {
    this.stopSimilar();
    this.removeDialog();
    this.startSelection();
  }

  // ---------------------------------------------------------------------------
  // Annotations (éditeur chargé à la demande)
  // ---------------------------------------------------------------------------

  private async openAnnotator() {
    const draft = this.draft;
    const dialog = this.dialog;
    if (!draft?.screenshot || !dialog || this.state !== "editing" || this.annotating) return;
    this.annotating = true;
    dialog.backdrop.inert = true;
    const current = () => this.dialog === dialog && this.draft === draft && this.state === "editing";
    try {
      const { annotate } = await import("./annotate");
      if (!current() || !draft.screenshot) return;
      const session = annotate({ root: this.root, screenshot: draft.screenshot, t: this.t, nonce: this.nonce });
      this.annotator = session;
      const result = await session.result;
      if (!result) return;
      if (!current()) {
        releaseScreenshot(result);
        return;
      }
      // La capture annotée remplace l'ancienne : on libère l'URL de l'ancienne.
      releaseScreenshot(draft.screenshot);
      draft.screenshot = result;
      draft.includeScreenshot = true;
      dialog.refreshPreview();
    } catch (error) {
      if (current()) showError(dialog.error, this.t.annotateError);
      console.debug?.("[snapticket] annotations impossibles", error);
    } finally {
      this.annotating = false;
      this.annotator = null;
      if (this.dialog === dialog) {
        dialog.backdrop.inert = false;
        dialog.dialog.querySelector<HTMLElement>(".annotate")?.focus({ preventScroll: true });
      }
    }
  }

  // ---------------------------------------------------------------------------
  // Déjà signalé ?
  // ---------------------------------------------------------------------------

  private scheduleSimilar() {
    clearTimeout(this.similarTimer);
    if (this.unsupported.has("similar")) return;
    this.similarTimer = setTimeout(() => void this.querySimilar(), SIMILAR_DEBOUNCE_MS);
  }

  private stopSimilar() {
    clearTimeout(this.similarTimer);
    this.similarAbort?.abort();
    this.similarAbort = null;
  }

  /** Cherche des tickets proches. Silencieux en cas d'échec : la suggestion ne doit jamais gêner l'envoi. */
  private async querySimilar() {
    const draft = this.draft;
    const dialog = this.dialog;
    if (!draft || !dialog || this.state !== "editing" || this.unsupported.has("similar")) return;
    this.stopSimilar(); // la requête précédente est annulée
    const abort = new AbortController();
    this.similarAbort = abort;
    const element = draft.selection?.element;
    const title = clip(draft.title.trim(), LIMITS.title);
    const query: SimilarQuery = {
      type: draft.type,
      page: { url: draft.page?.url ?? redactUrl(location.href) },
      ...(title && { title }),
      ...(element?.selector && { selector: element.selector }),
      ...(element?.source && { source: element.source }),
    };
    try {
      const matches = await findSimilar(this.api, query, abort.signal);
      if (!abort.signal.aborted && this.dialog === dialog) dialog.similar.show(matches);
    } catch (error) {
      if (isUnsupported(error)) this.unsupported.add("similar");
    } finally {
      if (this.similarAbort === abort) this.similarAbort = null;
    }
  }

  /** « C'est le même » : le retour devient un commentaire sur le ticket existant, au lieu d'un nouveau ticket. */
  private async sendDuplicate(match: SimilarTicket, button: HTMLButtonElement) {
    if (this.state !== "editing" || !this.draft || !this.dialog) return;
    const draft = this.draft;
    const { error } = this.dialog;
    const t = this.t;
    this.state = "sending";
    this.stopSimilar();
    error.hidden = true;
    const restore = busy(button, t.sending);
    const stillSending = () => this.draft === draft && this.state === "sending";
    const abort = new AbortController();
    this.sendAbort = abort;

    const text = [draft.title.trim(), draft.description.trim()].filter(Boolean).join("\n\n");
    const environment = draft.environment;
    try {
      const result = await addComment(
        this.api,
        {
          ticketId: match.id,
          message: clip(text || t.duplicateDefault, LIMITS.message),
          context: {
            url: draft.page?.url ?? redactUrl(location.href),
            ...(environment?.env && { env: environment.env }),
            ...(environment?.release && { release: environment.release }),
            ...(environment?.userAgent && { userAgent: environment.userAgent }),
          },
        },
        abort.signal,
      );
      if (!stillSending()) return;
      this.close();
      this.showToast(t.commented(match.key), { url: result.url ?? match.url });
    } catch (err) {
      if (!stillSending()) return;
      this.state = "editing";
      restore();
      showError(error, t.commentError);
      this.options.onError?.(err);
    } finally {
      if (this.sendAbort === abort) this.sendAbort = null;
    }
  }

  // ---------------------------------------------------------------------------
  // Mes retours
  // ---------------------------------------------------------------------------

  /** Panneau « Mes retours », chargé à la demande. */
  private async showMine() {
    this.state = "mine";
    this.setLauncherVisible(false);
    const generation = this.generation;
    let minePanel: typeof import("./mine").minePanel;
    try {
      ({ minePanel } = await import("./mine"));
    } catch (error) {
      // Module introuvable (réseau coupé, nouveau déploiement) : on referme proprement.
      console.debug?.("[snapticket] « Mes retours » indisponible", error);
      if (generation === this.generation && this.state === "mine") {
        this.close();
        this.showToast(this.t.mineError, { tone: "pending" });
      }
      return;
    }
    if (generation !== this.generation || this.state !== "mine" || this.destroyed) return; // fermé entre-temps
    const panel = minePanel({
      t: this.t,
      locale: this.locale,
      root: this.root,
      nonce: this.nonce,
      load: () => listMine(this.api),
      validate: (id) => validateTicket(this.api, id),
      reopen: (id, message) => reopenTicket(this.api, id, message),
      onLoaded: (tickets) => this.setBadge(tickets),
      unsupported: (error) => {
        if (!isUnsupported(error)) return false;
        this.unsupported.add("mine");
        return true;
      },
      onClose: () => this.close(),
      onNew: () => {
        if (this.state !== "mine") return;
        if (this.panel) leave(this.panel, false);
        this.panel = null;
        if (this.options.screenshot !== false) void preloadCapture();
        this.startSelection();
      },
    });
    this.panel = panel.backdrop;
    this.root.append(panel.backdrop);
    panel.focus();
  }

  /** Met à jour le point du lanceur, une fois après l'init puis à chaque ouverture. Silencieux en cas d'échec. */
  private async refreshBadge() {
    if (!this.launcher || this.destroyed || this.badgeLoading || this.unsupported.has("mine")) return;
    this.badgeLoading = true;
    try {
      const tickets = await listMine(this.api);
      if (!this.destroyed) this.setBadge(tickets);
    } catch (error) {
      if (isUnsupported(error)) {
        this.unsupported.add("mine");
        this.mineButton?.remove();
      }
    } finally {
      this.badgeLoading = false;
    }
  }

  /** Compteur des tickets à valider sur le bouton « Mes retours » de la barre, s'il est affiché. */
  private paintMineButton() {
    const button = this.mineButton;
    if (!button) return;
    const waiting = this.toValidate;
    button.querySelector(".count")?.remove();
    if (waiting > 0) {
      button.append(h("span", { class: "count", "aria-hidden": "true" }, String(waiting)));
      button.setAttribute("aria-label", `${this.t.mine} (${this.t.toValidate(waiting)})`);
    } else {
      button.removeAttribute("aria-label");
    }
  }

  private setBadge(tickets: MyTicket[]) {
    const count = tickets.filter((ticket) => ticket.status === "to_validate").length;
    this.toValidate = count;
    this.launcherDot.hidden = count === 0;
    this.paintMineButton();
    this.launcher?.setAttribute("aria-label", count ? `${this.t.launcher} (${this.t.toValidate(count)})` : this.t.launcher);
  }

  private removeCaptureUi() {
    for (const el of this.captureUi.splice(0)) el.remove();
  }

  private removeDialog(animate = false) {
    const current = this.dialog;
    this.dialog = null;
    if (current) leave(current.backdrop, animate);
  }

  // ---------------------------------------------------------------------------
  // Envoi
  // ---------------------------------------------------------------------------

  private async submit() {
    if (this.state !== "editing" || !this.draft || !this.dialog) return;
    const { sendButton, error, title } = this.dialog;
    const draft = this.draft;
    const t = this.t;

    if (!draft.title.trim()) {
      showError(error, t.titleRequired);
      title.setAttribute("aria-invalid", "true");
      title.focus();
      return;
    }

    const setSending = (sending: boolean) => {
      sendButton.disabled = sending;
      sendButton.toggleAttribute("aria-busy", sending);
      if (sending) sendButton.replaceChildren(h("span", { class: "spinner", "aria-hidden": "true" }), t.sending);
      else sendButton.textContent = t.send;
    };

    this.state = "sending";
    this.stopSimilar();
    error.hidden = true;
    setSending(true);
    // Fermé (ou rouvert sur un autre brouillon) pendant une attente : ce résultat ne concerne plus personne.
    const stillSending = () => this.draft === draft && this.state === "sending";
    const abort = new AbortController();
    this.sendAbort = abort;
    const timer = setTimeout(() => abort.abort(new DOMException("Timeout", "TimeoutError")), SEND_TIMEOUT_MS);
    const screenshot = draft.includeScreenshot ? (draft.screenshot?.blob ?? null) : null;
    /** Rapport parti vers le serveur : seul un échec de l'envoi lui-même le met en file (pas beforeSend ni headers). */
    let sent: SnapReport | null = null;

    try {
      let report: SnapReport | false = this.buildReport(draft);
      if (this.options.beforeSend) report = await this.options.beforeSend(report);
      if (!stillSending()) return;
      if (report === false) {
        this.state = "editing";
        setSending(false);
        return;
      }
      const headers = await this.requestHeaders();
      if (!stillSending()) return;
      sent = report;
      const result = await sendReport({
        endpoint: this.options.endpoint,
        report,
        screenshot,
        headers,
        credentials: this.options.credentials,
        signal: abort.signal,
      });
      if (!stillSending()) return;
      saveReporter(draft.reporter);
      this.close();
      this.showToast(t.sent(result.key), { url: result.url });
      this.options.onSubmitted?.(result, report);
    } catch (err) {
      if (!stillSending()) return; // fermé entre-temps
      // Réseau coupé, serveur saturé ou redémarré : le rapport attend dans le navigateur et repartira seul.
      if (sent && isRetryable(err) && (await this.outbox.add(sent, screenshot))) {
        if (!stillSending()) return;
        saveReporter(draft.reporter);
        this.close();
        this.showToast(t.queued, { tone: "pending" });
        return;
      }
      if (!stillSending()) return;
      this.state = "editing";
      setSending(false);
      const status = err instanceof SubmitError && err.status ? ` (${err.status})` : "";
      showError(error, `${t.error}${status}`);
      this.options.onError?.(err);
    } finally {
      clearTimeout(timer);
      if (this.sendAbort === abort) this.sendAbort = null;
    }
  }

  private buildReport(draft: Draft): SnapReport {
    const report: SnapReport = {
      version: 1,
      id: draft.id,
      project: this.options.project,
      type: draft.type,
      title: clip(draft.title.trim(), LIMITS.title),
      page: draft.page ?? { url: redactUrl(location.href), title: clip(document.title, LIMITS.pageTitle) },
      environment: draft.environment ?? collectEnvironment(this.options.env, this.options.release),
      createdAt: new Date().toISOString(),
    };
    const description = draft.description.trim();
    if (description) report.description = clip(description, LIMITS.description);
    const type = this.types.find((item) => item.id === draft.type);
    if (type?.severity && draft.severity) report.severity = draft.severity;
    if (draft.selection) report.selection = draft.selection;

    const reporter = cleanReporter(this.user ?? draft.reporter);
    if (reporter) report.reporter = reporter;

    if (draft.technical) {
      const consoleEntries = this.recorder.console();
      const networkEntries = this.recorder.network();
      const steps = this.recorder.steps();
      if (consoleEntries.length) report.console = consoleEntries;
      if (networkEntries.length) report.network = networkEntries;
      if (steps.length) report.steps = steps;
    }
    const metadata = cleanMetadata(this.options.metadata?.());
    if (metadata) report.metadata = metadata;
    return report;
  }

  /** En-têtes de l'option headers (réévalués à chaque appel : jeton frais). */
  private async userHeaders(): Promise<HeaderMap | undefined> {
    return typeof this.options.headers === "function" ? await this.options.headers() : this.options.headers;
  }

  /** En-têtes de l'envoi : ceux de l'app, plus la clé du testeur. */
  private async requestHeaders(): Promise<Headers> {
    const headers = new Headers(await this.userHeaders());
    const key = testerKey();
    if (key) headers.set(KEY_HEADER, key);
    return headers;
  }

  /** Renvoi d'un rapport en file : mêmes en-têtes et mêmes règles que l'envoi direct. */
  private async sendQueued(report: SnapReport, screenshot: Blob | null) {
    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(new DOMException("Timeout", "TimeoutError")), SEND_TIMEOUT_MS);
    try {
      return await sendReport({
        endpoint: this.options.endpoint,
        report,
        screenshot,
        headers: await this.requestHeaders(),
        credentials: this.options.credentials,
        signal: abort.signal,
      });
    } finally {
      clearTimeout(timer);
    }
  }

  private showToast(message: string, options: { url?: string; tone?: "success" | "pending" } = {}) {
    if (this.toast) leave(this.toast, false);
    clearTimeout(this.toastTimer);
    const link = safeUrl(options.url)
      ? h("a", { href: options.url, target: "_blank", rel: "noopener noreferrer" }, this.t.viewTicket)
      : null;
    const toast = h(
      "div",
      { class: `toast pos-${this.position}`, role: "status" },
      h("span", { class: options.tone === "pending" ? "dot pending" : "dot" }),
      h("span", {}, message),
      link,
      h(
        "button",
        { class: "icon-btn", type: "button", "aria-label": this.t.close, onclick: () => leave(toast, true) },
        icon(ICONS.close),
      ),
    );
    this.root.append(toast);
    this.toast = toast;
    this.toastTimer = setTimeout(() => leave(toast, true), TOAST_MS);
  }

  // ---------------------------------------------------------------------------
  // Divers
  // ---------------------------------------------------------------------------

  private onWindowKeydown = (e: KeyboardEvent) => {
    // Le raccourci ne se déclenche pas pendant une saisie (champ de la page ou du formulaire) : Alt+Maj+S
    // tape un caractère sur macOS, et fermer le formulaire ferait perdre le brouillon.
    if (this.matchesHotkey?.(e) && !isEditable(e.composedPath?.()[0] ?? e.target)) {
      e.preventDefault();
      if (this.state === "idle") this.open();
      else this.close();
      return;
    }
    // L'éditeur d'annotations traite Échap lui-même (abandon du texte en cours, puis fermeture de l'éditeur).
    if (e.key === "Escape" && this.annotating) return;
    if (
      e.key === "Escape" &&
      (this.state === "selecting" || this.state === "capturing" || this.state === "editing" || this.state === "mine")
    ) {
      e.preventDefault();
      e.stopPropagation();
      this.close();
      return;
    }
    if (this.state === "capturing" && SCROLL_KEYS.has(e.key)) e.preventDefault();
  };

  private setLauncherVisible(visible: boolean) {
    if (this.launcher) this.launcher.hidden = !visible;
  }

  private accent(): string {
    const value = getComputedStyle(this.host).getPropertyValue("--st-accent").trim();
    return value || this.options.accentColor || "#4f46e5";
  }
}

// -----------------------------------------------------------------------------

function choice(name: string, value: string, label: string, checked: boolean, onSelect: () => void) {
  const input = h("input", { type: "radio", name, value });
  input.checked = checked;
  input.addEventListener("change", () => {
    if (input.checked) onSelect();
  });
  return h("label", { class: "choice" }, input, h("span", {}, label));
}

function rectBetween(a: { x: number; y: number }, b: { x: number; y: number }): Rect {
  return {
    x: Math.min(a.x, b.x),
    y: Math.min(a.y, b.y),
    width: Math.abs(a.x - b.x),
    height: Math.abs(a.y - b.y),
  };
}

function rectOf(el: Element): Rect {
  const r = el.getBoundingClientRect();
  return { x: r.left, y: r.top, width: r.width, height: r.height };
}

/** "alt+shift+s", "mod+k"… mod = Cmd sur macOS, Ctrl ailleurs. Comparé sur e.code : indépendant du clavier. */
export function parseHotkey(spec: string): (e: KeyboardEvent) => boolean {
  const parts = spec.toLowerCase().split("+").map((part) => part.trim());
  const key = parts.pop() ?? "";
  const isMac = typeof navigator !== "undefined" && /mac|iphone|ipad/i.test(navigator.platform || navigator.userAgent);
  const want = {
    alt: parts.includes("alt") || parts.includes("option"),
    shift: parts.includes("shift"),
    ctrl: parts.includes("ctrl") || (parts.includes("mod") && !isMac),
    meta: parts.includes("meta") || parts.includes("cmd") || (parts.includes("mod") && isMac),
  };
  const code = /^[a-z]$/.test(key) ? `Key${key.toUpperCase()}` : /^[0-9]$/.test(key) ? `Digit${key}` : null;
  return (e) =>
    e.altKey === want.alt &&
    e.shiftKey === want.shift &&
    e.ctrlKey === want.ctrl &&
    e.metaKey === want.meta &&
    (code ? e.code === code : e.key.toLowerCase() === key);
}

/** Testeur mémorisé. La valeur stockée est revalidée : une autre version, ou un autre script, a pu l'écrire. */
function loadReporter(): Reporter {
  try {
    const raw = localStorage.getItem(REPORTER_STORAGE_KEY);
    const value: unknown = raw ? JSON.parse(raw) : null;
    if (!value || typeof value !== "object" || Array.isArray(value)) return {};
    const { name, email } = value as Record<string, unknown>;
    return {
      ...(typeof name === "string" && { name: clip(name, LIMITS.reporterName) }),
      ...(typeof email === "string" && { email: clip(email, LIMITS.reporterEmail) }),
    };
  } catch {
    return {};
  }
}

function saveReporter(reporter: Reporter) {
  const clean = cleanReporter(reporter);
  if (!clean) return;
  try {
    localStorage.setItem(REPORTER_STORAGE_KEY, JSON.stringify(clean));
  } catch {
    // Stockage indisponible (navigation privée…) : on redemandera.
  }
}

function cleanReporter(reporter: Reporter): Reporter | undefined {
  const name = typeof reporter.name === "string" ? clip(reporter.name.trim(), LIMITS.reporterName) : "";
  const email = typeof reporter.email === "string" ? clip(reporter.email.trim(), LIMITS.reporterEmail) : "";
  if (!name && !email) return undefined;
  return { ...(name && { name }), ...(email && { email }) };
}

/** Champ de saisie (y compris dans notre shadow root) : le raccourci clavier y est ignoré. */
function isEditable(target: EventTarget | null | undefined): boolean {
  if (!(target instanceof Element)) return false;
  if (target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement) return true;
  if (target instanceof HTMLInputElement) {
    return !["checkbox", "radio", "button", "submit", "reset", "range", "color", "file", "image"].includes(target.type);
  }
  return (target as HTMLElement).isContentEditable === true || target.closest('[contenteditable]:not([contenteditable="false"])') !== null;
}

const stopPropagation = (e: Event) => e.stopPropagation();

/** Nom lisible d'un élément pour la légende : fichier source, sinon son texte, sinon la fin du sélecteur. */
export function elementName(el: ElementInfo): string {
  if (el.source) return el.source;
  const text = (el.ariaLabel ?? el.text)?.replace(/\s+/g, " ").trim();
  if (text) return `${el.tag} « ${text.length > 48 ? `${text.slice(0, 47)}…` : text} »`;
  return el.selector.split(" > ").pop() ?? el.tag;
}

/** Affiche le message d'erreur et rejoue son animation, même s'il était déjà visible. */
function showError(error: HTMLElement, message: string) {
  error.textContent = message;
  error.hidden = true;
  void error.offsetWidth;
  error.hidden = false;
}

/** Aperçu de la capture. Si la CSP de la page refuse les URL blob:, on se rabat sur une data URL. */
function previewImage(screenshot: Screenshot, alt: string): HTMLImageElement {
  const img = h("img", { src: screenshot.url, alt });
  img.addEventListener(
    "error",
    () => {
      const reader = new FileReader();
      reader.onload = () => {
        if (typeof reader.result === "string") img.src = reader.result;
      };
      reader.readAsDataURL(screenshot.blob);
    },
    { once: true },
  );
  return img;
}

function releaseScreenshot(screenshot: Screenshot | null | undefined) {
  if (screenshot) URL.revokeObjectURL(screenshot.url);
}

