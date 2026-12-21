import { captureViewport, preloadCapture, type Screenshot } from "./capture";
import { collectEnvironment, redactUrl, startRecorder, type Recorder } from "./context";
import { h, icon, ICONS } from "./dom";
import { describeElement, hoverLabel } from "./element";
import { messages, resolveLocale, type Messages } from "./i18n";
import { cleanMetadata, clip, LIMITS } from "./limits";
import { buildMask } from "./mask";
import { styles } from "./styles";
import { SubmitError, sendReport, uuid } from "./submit";
import type {
  ElementInfo,
  Environment,
  FeedbackType,
  Rect,
  Reporter,
  Selection,
  Severity,
  SnapReport,
  SnapticketOptions,
  SubmitResult,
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

type State = "idle" | "selecting" | "capturing" | "editing" | "sending";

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
}

export class Widget {
  private readonly host: HTMLElement;
  private readonly root: ShadowRoot;
  private readonly t: Messages;
  private readonly types: FeedbackType[];
  private readonly recorder: Recorder;
  private readonly matchesHotkey: ((e: KeyboardEvent) => boolean) | null;
  private readonly launcher: HTMLButtonElement | null = null;
  /** Sélecteur des zones sensibles : masquées sur la capture, texte jamais envoyé. */
  private readonly mask: string;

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

  constructor(private readonly options: SnapticketOptions) {
    this.t = messages(resolveLocale(options.locale));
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
    applyStyles(this.root, options.nonce ?? pageNonce());
    for (const type of HOST_EVENTS) this.host.addEventListener(type, stopPropagation, { passive: true });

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
      );
      this.root.append(this.launcher);
    }

    // Sous <html> et non <body> : les routeurs qui remplacent le body (Turbo, Astro, htmx) ne l'emportent pas,
    // et les modales qui masquent les enfants du body (aria-hidden) ne le cachent pas.
    try {
      document.documentElement.append(this.host);
      window.addEventListener("keydown", this.onWindowKeydown, true);
      // L'enregistreur en dernier : si le montage échoue, la page n'est jamais laissée avec nos crochets.
      this.recorder = startRecorder({
        console: options.console !== false,
        network: options.network !== false,
        ignoreUrl: options.endpoint,
      });
    } catch (error) {
      window.removeEventListener("keydown", this.onWindowKeydown, true);
      this.host.remove();
      throw error;
    }
  }

  private get position() {
    return this.options.position ?? "bottom-right";
  }

  // ---------------------------------------------------------------------------
  // API publique
  // ---------------------------------------------------------------------------

  open(mode: "select" | "page" = "select") {
    if (this.destroyed || this.state !== "idle") return;
    if (!this.host.isConnected) document.documentElement.append(this.host);
    // Le moteur de capture se charge pendant que le testeur choisit sa zone.
    if (this.options.screenshot !== false) void preloadCapture();
    const active = document.activeElement;
    this.returnFocus = active instanceof HTMLElement ? active : null;
    if (mode === "page") void this.selectPage();
    else this.startSelection();
  }

  close() {
    this.generation++;
    this.sendAbort?.abort();
    this.sendAbort = null;
    this.cleanupSelection?.();
    this.cleanupSelection = null;
    this.removeCaptureUi();
    this.removeDialog(true);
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
    window.removeEventListener("keydown", this.onWindowKeydown, true);
    this.recorder.stop();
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
    const hint = h(
      "div",
      { class: "hint", role: "toolbar", "aria-label": t.hint },
      h("span", {}, t.hint),
      h("kbd", {}, "Esc"),
      h("button", { class: "btn small", type: "button", onclick: () => void this.selectPage() }, t.wholePage),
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
    });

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

    const form = h(
      "form",
      { novalidate: true },
      h(
        "div",
        { class: "body" },
        this.renderPreview(draft),
        typeField,
        severityField,
        h("label", { class: "field" }, h("span", {}, t.title), title),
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
    this.dialog = { backdrop, dialog, sendButton, error, title };
    title.focus({ preventScroll: true });
  }

  private renderPreview(draft: Draft): HTMLElement {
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
    return container;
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
    this.removeDialog();
    this.startSelection();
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
    error.hidden = true;
    setSending(true);
    // Fermé (ou rouvert sur un autre brouillon) pendant une attente : ce résultat ne concerne plus personne.
    const stillSending = () => this.draft === draft && this.state === "sending";
    const abort = new AbortController();
    this.sendAbort = abort;
    const timer = setTimeout(() => abort.abort(new DOMException("Timeout", "TimeoutError")), SEND_TIMEOUT_MS);

    try {
      let report: SnapReport | false = this.buildReport(draft);
      if (this.options.beforeSend) report = await this.options.beforeSend(report);
      if (!stillSending()) return;
      if (report === false) {
        this.state = "editing";
        setSending(false);
        return;
      }
      const headers = typeof this.options.headers === "function" ? await this.options.headers() : this.options.headers;
      if (!stillSending()) return;
      const result = await sendReport({
        endpoint: this.options.endpoint,
        report,
        screenshot: draft.includeScreenshot ? draft.screenshot?.blob : null,
        headers,
        credentials: this.options.credentials,
        signal: abort.signal,
      });
      if (!stillSending()) return;
      saveReporter(draft.reporter);
      this.close();
      this.showToast(result);
      this.options.onSubmitted?.(result, report);
    } catch (err) {
      if (!stillSending()) return; // fermé entre-temps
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
      if (consoleEntries.length) report.console = consoleEntries;
      if (networkEntries.length) report.network = networkEntries;
    }
    const metadata = cleanMetadata(this.options.metadata?.());
    if (metadata) report.metadata = metadata;
    return report;
  }

  private showToast(result: SubmitResult) {
    if (this.toast) leave(this.toast, false);
    clearTimeout(this.toastTimer);
    const link =
      result.url && /^https?:\/\//i.test(result.url)
        ? h("a", { href: result.url, target: "_blank", rel: "noopener noreferrer" }, this.t.viewTicket)
        : null;
    const toast = h(
      "div",
      { class: `toast pos-${this.position}`, role: "status" },
      h("span", { class: "dot" }),
      h("span", {}, this.t.sent(result.key)),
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
    if (e.key === "Escape" && (this.state === "selecting" || this.state === "capturing" || this.state === "editing")) {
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

function trapFocus(e: KeyboardEvent, container: HTMLElement, root: ShadowRoot) {
  const focusable = Array.from(
    container.querySelectorAll<HTMLElement>("button:not([disabled]), input:not([disabled]), textarea, a[href]"),
  ).filter((el) => !el.closest("[hidden]") && (el.tagName !== "INPUT" || (el as HTMLInputElement).type !== "radio" || (el as HTMLInputElement).checked));
  if (focusable.length === 0) return;
  const first = focusable[0]!;
  const last = focusable[focusable.length - 1]!;
  const active = root.activeElement;
  if (e.shiftKey && active === first) {
    e.preventDefault();
    last.focus();
  } else if (!e.shiftKey && active === last) {
    e.preventDefault();
    first.focus();
  }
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

/**
 * Styles du widget. Une feuille construite (adoptedStyleSheets) n'est pas concernée par la CSP style-src :
 * le widget reste stylé sur une page sans 'unsafe-inline'. Sinon, une balise <style> avec le nonce de la page.
 */
function applyStyles(root: ShadowRoot, nonce: string | undefined) {
  try {
    if ("adoptedStyleSheets" in root && typeof CSSStyleSheet === "function" && "replaceSync" in CSSStyleSheet.prototype) {
      const sheet = new CSSStyleSheet();
      sheet.replaceSync(styles);
      root.adoptedStyleSheets = [...root.adoptedStyleSheets, sheet];
      return;
    }
  } catch {
    // Feuilles construites indisponibles : balise <style>.
  }
  const style = h("style", {}, styles);
  if (nonce) style.setAttribute("nonce", nonce);
  root.append(style);
}

/** Nonce CSP de la page, lu sur un script qui en porte un (la propriété reste lisible, l'attribut est masqué). */
function pageNonce(): string | undefined {
  const script = document.querySelector<HTMLScriptElement>("script[nonce]");
  return script?.nonce || script?.getAttribute("nonce") || undefined;
}

/** Nom lisible d'un élément pour la légende : fichier source, sinon son texte, sinon la fin du sélecteur. */
export function elementName(el: ElementInfo): string {
  if (el.source) return el.source;
  const text = (el.ariaLabel ?? el.text)?.replace(/\s+/g, " ").trim();
  if (text) return `${el.tag} « ${text.length > 48 ? `${text.slice(0, 47)}…` : text} »`;
  return el.selector.split(" > ").pop() ?? el.tag;
}

const LEAVE_MS = 200;

/** Retire un élément après son animation de sortie (classe leaving), sauf si le mouvement est réduit. */
function leave(el: HTMLElement, animate: boolean) {
  const reduced = typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
  if (!animate || reduced || !el.isConnected) {
    el.remove();
    return;
  }
  el.classList.add("leaving");
  el.inert = true;
  setTimeout(() => el.remove(), LEAVE_MS);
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

