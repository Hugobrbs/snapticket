import { fieldLabel, shortLabel } from "./element";
import { clip, LIMITS } from "./limits";
import type { ConsoleEntry, Environment, NetworkEntry, StepEntry } from "./types";

const MAX_CONSOLE = 30;
const MAX_NETWORK = 20;
const MAX_MESSAGE = 1000;
const REDACTED = "[redacted]";

// -----------------------------------------------------------------------------
// Données sensibles : URL et messages console sont nettoyés avant d'entrer dans le rapport.
// -----------------------------------------------------------------------------

// Paramètres d'URL dont la valeur n'est jamais envoyée telle quelle.
const SENSITIVE_PARAM = /token|secret|pass|pwd|auth|session|key|code|sig|jwt|bearer|otp|email|credential/i;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const JWT = /^eyJ[\w-]+\.[\w-]+\.[\w-]*$/;

/** Segment de chemin qui ressemble à un jeton : JWT, hexadécimal long, ou base64 long à casse mêlée. */
function looksLikeToken(segment: string): boolean {
  if (JWT.test(segment)) return true;
  if (segment.length < 32 || UUID.test(segment)) return false;
  if (/^[0-9a-f]+$/i.test(segment)) return true;
  return /^[\w-]+={0,2}$/.test(segment) && /\d/.test(segment) && /[a-z]/.test(segment) && /[A-Z]/.test(segment);
}

function redactPath(path: string): string {
  return path
    .split("/")
    .map((segment) => (looksLikeToken(segment) ? ":redacted" : segment))
    .join("/");
}

/** Masque la valeur des paramètres sensibles d'une chaîne "a=1&b=2", sans réencoder les autres. */
function redactParams(query: string): string {
  if (!query) return query;
  return query
    .split("&")
    .map((pair) => {
      const eq = pair.indexOf("=");
      if (eq < 0) return pair;
      let key = pair.slice(0, eq);
      try {
        key = decodeURIComponent(key.replace(/\+/g, " "));
      } catch {
        // clé mal encodée : testée telle quelle
      }
      return SENSITIVE_PARAM.test(key) ? `${pair.slice(0, eq)}=${REDACTED}` : pair;
    })
    .join("&");
}

/**
 * Nettoie une URL avant de l'envoyer : identifiants retirés, valeurs des paramètres sensibles
 * (requête et fragment : #access_token=, #code=...) masquées, segments de chemin ressemblant à des jetons remplacés.
 */
export function redactUrl(raw: string): string {
  let url: URL;
  try {
    url = new URL(raw, typeof location === "undefined" ? "http://localhost" : location.href);
  } catch {
    return clip(raw, 500);
  }
  if (url.username || url.password) {
    url.username = "";
    url.password = "";
  }
  if (url.search) url.search = redactParams(url.search.slice(1));
  url.pathname = redactPath(url.pathname);
  if (url.hash.length > 1) {
    // "#/route?code=..." (routeur par fragment) ou "#access_token=...&state=..." (OAuth implicite).
    const hash = url.hash.slice(1);
    const q = hash.indexOf("?");
    if (q >= 0) url.hash = `${redactPath(hash.slice(0, q))}?${redactParams(hash.slice(q + 1))}`;
    else if (hash.includes("=") && !hash.startsWith("/")) url.hash = redactParams(hash);
    else url.hash = redactPath(hash);
  }
  return clip(url.href, LIMITS.url);
}

type Replacer = (match: string, ...groups: string[]) => string;

const SECRET_PATTERNS: Array<[RegExp, string | Replacer]> = [
  // JWT
  [/\beyJ[\w-]{4,}\.[\w-]{4,}\.[\w-]*/g, REDACTED],
  // En-tête Authorization
  [/\b(Bearer|Basic|Token)\s+[\w\-.~+/]{8,}=*/gi, (_match, scheme) => `${scheme} ${REDACTED}`],
  // token=..., "password": "...", api_key: ... (un « code » de moins de 4 caractères est un code HTTP, pas un secret)
  [
    /\b([\w-]*(?:token|passw(?:or)?d|pwd|secret|api[_-]?key|apikey|auth|session(?:id)?|signature|code)[\w-]*)(["']?\s*[:=]\s*["']?)(?!(?:Bearer|Basic|Token)\s|\[redacted\])([^\s"'&,;}\])]+)/gi,
    (match, key, separator, value) =>
      /code$/i.test(key!) && value!.length < 4 ? match : `${key}${separator}${REDACTED}`,
  ],
];

/** Masque jetons, en-têtes d'autorisation et valeurs de paramètres sensibles dans un texte libre. */
export function redactText(text: string): string {
  let out = text;
  for (const [pattern, replacement] of SECRET_PATTERNS) {
    out = typeof replacement === "string" ? out.replace(pattern, replacement) : out.replace(pattern, replacement);
  }
  // URL complètes dans le message : mêmes règles que les URL réseau.
  return out.replace(/\bhttps?:\/\/[^\s"'<>]+/g, (url) => redactUrl(url));
}

// -----------------------------------------------------------------------------
// Environnement
// -----------------------------------------------------------------------------

export function collectEnvironment(env?: string, release?: string): Environment {
  const environment: Environment = {
    viewport: { width: window.innerWidth, height: window.innerHeight },
    screen: { width: window.screen?.width ?? 0, height: window.screen?.height ?? 0 },
    devicePixelRatio: window.devicePixelRatio || 1,
    userAgent: clip(navigator.userAgent, LIMITS.userAgent),
    language: /^[A-Za-z0-9-]{0,50}$/.test(navigator.language) ? navigator.language : "",
    timezone: safeTimezone(),
    colorScheme: window.matchMedia?.("(prefers-color-scheme: dark)").matches ? "dark" : "light",
  };
  if (env) environment.env = clip(env, LIMITS.env);
  if (release) environment.release = clip(release, LIMITS.release);
  return environment;
}

function safeTimezone(): string {
  try {
    const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    return /^[A-Za-z0-9_+\-/]{0,100}$/.test(zone) ? zone : "";
  } catch {
    return "";
  }
}

// -----------------------------------------------------------------------------
// Enregistreur : erreurs console, requêtes en échec et étapes de reproduction
// -----------------------------------------------------------------------------

export interface RecorderOptions {
  console: boolean;
  network: boolean;
  /** Étapes de reproduction (clics, champs, envois de formulaire, navigations, Entrée et Échap). */
  steps?: boolean;
  ignoreUrl: string;
  /** Hôte du widget : ses propres interactions ne sont jamais des étapes. */
  exclude?: Element;
  /** Zones masquées : leur texte n'entre jamais dans une étape. */
  mask?: string;
  /** Noms des touches dans la langue du widget. */
  keyLabels?: { Enter: string; Escape: string };
}

export interface Recorder {
  console(): ConsoleEntry[];
  network(): NetworkEntry[];
  steps(): StepEntry[];
  /** Suspend l'enregistrement (ex. pendant la capture, qui télécharge images et polices). Renvoie la reprise. */
  pause(): () => void;
  stop(): void;
}

/**
 * Enregistre en continu les erreurs console et les requêtes en échec, dans des tampons bornés.
 * Démarré à l'initialisation pour capter ce qui se passe avant l'ouverture du widget.
 *
 * Règle d'or : ne jamais changer le comportement de la page. Toute la comptabilité est protégée
 * (une erreur ici ne fait jamais échouer un fetch réussi), et l'arrêt ne retire nos crochets que
 * s'ils sont encore en place : un outil installé après nous (Sentry, Datadog...) n'est pas débranché,
 * notre crochet devient simplement transparent.
 */
export function startRecorder(options: RecorderOptions): Recorder {
  const consoleEntries: ConsoleEntry[] = [];
  const networkEntries: NetworkEntry[] = [];
  const cleanups: Array<() => void> = [];
  let active = true;
  let pauses = 0;
  const recording = () => active && pauses === 0;
  const ignored = (url: string) => url.startsWith(options.ignoreUrl) || url.includes(options.ignoreUrl);

  const pushConsole = (level: ConsoleEntry["level"], args: unknown[]) => {
    if (!recording()) return;
    try {
      // Le masquage peut allonger le texte : on borne après.
      consoleEntries.push({ level, message: clip(redactText(formatArgs(args)), MAX_MESSAGE), at: now() });
      if (consoleEntries.length > MAX_CONSOLE) consoleEntries.shift();
    } catch {
      // Jamais d'erreur dans la page à cause de nous.
    }
  };
  const pushNetwork = (method: string, url: string, status: number, started: number) => {
    if (!recording()) return;
    try {
      if (ignored(url)) return;
      networkEntries.push({
        method: method.replace(/[^A-Za-z]/g, "").slice(0, 16).toUpperCase() || "GET",
        url: redactUrl(url),
        status,
        durationMs: elapsed(started),
        at: now(),
      });
      if (networkEntries.length > MAX_NETWORK) networkEntries.shift();
    } catch {
      // Idem.
    }
  };

  if (options.console) {
    for (const level of ["error", "warn"] as const) {
      const original = console[level];
      const wrapper = function (this: Console, ...args: unknown[]) {
        pushConsole(level, args);
        return original.apply(this, args);
      };
      console[level] = wrapper;
      cleanups.push(() => {
        if (console[level] === wrapper) console[level] = original;
      });
    }
    const onError = (e: ErrorEvent) => pushConsole("error", [e.error ?? e.message]);
    const onRejection = (e: PromiseRejectionEvent) => pushConsole("error", ["Unhandled rejection:", e.reason]);
    window.addEventListener("error", onError);
    window.addEventListener("unhandledrejection", onRejection);
    cleanups.push(() => {
      window.removeEventListener("error", onError);
      window.removeEventListener("unhandledrejection", onRejection);
    });
  }

  if (options.network) {
    if (typeof window.fetch === "function") {
      const originalFetch = window.fetch;
      const wrapper = function (input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
        const promise = originalFetch.call(window, input, init);
        if (!recording()) return promise;
        let info: { method: string; url: string; started: number };
        try {
          info = { method: requestMethod(input, init), url: requestUrl(input), started: performance.now() };
        } catch {
          return promise;
        }
        return promise.then(
          (res) => {
            if (!res.ok) pushNetwork(info.method, info.url, res.status, info.started);
            return res;
          },
          (error: unknown) => {
            // Une requête abandonnée par l'app n'est pas une panne.
            if (!isAbort(error, init)) pushNetwork(info.method, info.url, 0, info.started);
            throw error;
          },
        );
      };
      window.fetch = wrapper as typeof fetch;
      cleanups.push(() => {
        if (window.fetch === wrapper) window.fetch = originalFetch;
      });
    }

    if (typeof XMLHttpRequest !== "undefined") {
      const proto = XMLHttpRequest.prototype;
      const originalOpen = proto.open;
      const originalSend = proto.send;
      const meta = new WeakMap<XMLHttpRequest, { method: string; url: string }>();
      const open = function (this: XMLHttpRequest, method: string, url: string | URL, ...rest: unknown[]) {
        try {
          meta.set(this, { method: String(method), url: String(url) });
        } catch {
          // Comptabilité seulement.
        }
        return (originalOpen as (...a: unknown[]) => void).call(this, method, url, ...rest);
      } as typeof proto.open;
      const send = function (this: XMLHttpRequest, body?: Document | XMLHttpRequestBodyInit | null) {
        try {
          const info = meta.get(this);
          if (info && recording()) {
            const started = performance.now();
            let aborted = false;
            this.addEventListener("abort", () => (aborted = true), { once: true });
            this.addEventListener(
              "loadend",
              () => {
                if (!aborted && (this.status === 0 || this.status >= 400)) {
                  pushNetwork(info.method, info.url, this.status, started);
                }
              },
              { once: true },
            );
          }
        } catch {
          // Idem.
        }
        return originalSend.call(this, body);
      };
      proto.open = open;
      proto.send = send;
      cleanups.push(() => {
        if (proto.open === open) proto.open = originalOpen;
        if (proto.send === send) proto.send = originalSend;
      });
    }
  }

  const steps = options.steps ? recordSteps(options, recording, cleanups) : null;

  return {
    console: () => consoleEntries.slice(),
    network: () => networkEntries.slice(),
    steps: () => steps?.map((step) => ({ ...step })) ?? [],
    pause() {
      pauses++;
      let resumed = false;
      return () => {
        if (!resumed) pauses--;
        resumed = true;
      };
    },
    stop: () => {
      active = false;
      for (const cleanup of cleanups.splice(0)) cleanup();
    },
  };
}

// -----------------------------------------------------------------------------
// Étapes de reproduction
// -----------------------------------------------------------------------------

/** Champs dont la saisie se fait au clavier : une étape « input » par champ, pas par frappe. */
const TEXT_INPUTS = new Set(["text", "search", "email", "tel", "url", "number", "password", ""]);
/** Ce qu'un clic vise vraiment : on remonte de l'icône au bouton, du texte au lien. */
const INTERACTIVE =
  'a[href], button, summary, label, input, select, textarea, [role="button"], [role="link"], [role="menuitem"], ' +
  '[role="tab"], [role="checkbox"], [role="radio"], [role="switch"], [role="option"], [contenteditable]:not([contenteditable="false"])';

/** Chemin, requête et fragment de la page courante, nettoyés. */
export function currentPath(): string {
  try {
    const url = new URL(redactUrl(location.href));
    return clip(`${url.pathname}${url.search}${url.hash}`, LIMITS.stepPath);
  } catch {
    return "";
  }
}

function isTextField(el: Element): boolean {
  if (el instanceof HTMLTextAreaElement) return true;
  if (el instanceof HTMLInputElement) return TEXT_INPUTS.has(el.type);
  return (el as HTMLElement).isContentEditable === true;
}

function isFormControl(el: Element): boolean {
  if (el instanceof HTMLInputElement) return !["button", "submit", "reset", "image"].includes(el.type);
  return el instanceof HTMLSelectElement || el instanceof HTMLTextAreaElement || (el as HTMLElement).isContentEditable === true;
}

/** Champ associé à un <label> : le clic sur le libellé d'une case à cocher devient l'étape « change » du champ. */
function labelControl(label: Element): boolean {
  if (!(label instanceof HTMLLabelElement)) return false;
  return Boolean(label.control ?? label.querySelector("input, select, textarea"));
}

/** Élément d'origine de l'événement, y compris dans un composant à shadow root ouvert. */
function eventElement(e: Event): Element | null {
  const first = e.composedPath?.()[0] ?? e.target;
  if (first instanceof Element) return first;
  return e.target instanceof Element ? e.target : null;
}

/**
 * Enregistre les dernières actions du testeur dans un tampon borné, pour que le ticket dise comment
 * reproduire. Écoute en phase de capture sur window (l'app ne peut pas nous les cacher), ignore tout
 * ce qui vient du widget, et ne lit jamais la valeur d'un champ.
 */
function recordSteps(options: RecorderOptions, recording: () => boolean, cleanups: Array<() => void>): StepEntry[] {
  const steps: StepEntry[] = [];
  const mask = options.mask;
  const keyLabels = options.keyLabels ?? { Enter: "Enter", Escape: "Escape" };
  /** Dernier champ saisi : les frappes suivantes dans le même champ mettent l'étape à jour. */
  let typing: Element | null = null;
  let lastPath = currentPath();

  const fromWidget = (e: Event) => {
    const host = options.exclude;
    if (!host) return false;
    if (e.composedPath?.().includes(host)) return true;
    return e.target instanceof Node && (e.target === host || host.contains(e.target));
  };

  const push = (type: StepEntry["type"], label: string, path: string | null = currentPath()) => {
    if (!recording()) return;
    const step: StepEntry = { type, label: clip(label, LIMITS.stepLabel), at: now() };
    if (path) step.path = path;
    steps.push(step);
    if (steps.length > LIMITS.steps) steps.shift();
    typing = null;
  };

  // Chaque écouteur est protégé : une erreur ici ne doit jamais remonter dans la page.
  const safe =
    <E extends Event>(handler: (e: E) => void) =>
    (e: E) => {
      try {
        if (!fromWidget(e)) handler(e);
      } catch {
        // Comptabilité seulement.
      }
    };

  const onClick = safe((e: MouseEvent) => {
    const el = eventElement(e);
    if (!el) return;
    const target = el.closest(INTERACTIVE) ?? el;
    // Champs et libellés de cases : l'étape « input » ou « change » qui suit dit mieux ce qui s'est passé.
    if (isFormControl(target) || labelControl(target)) return;
    push("click", shortLabel(target, mask));
  });

  const onInput = safe((e: Event) => {
    const el = eventElement(e);
    if (!el || !isTextField(el)) return;
    const last = steps[steps.length - 1];
    if (typing === el && last?.type === "input") {
      last.at = now();
      return;
    }
    push("input", fieldLabel(el, mask));
    typing = el;
  });

  const onChange = safe((e: Event) => {
    const el = eventElement(e);
    // Un champ texte a déjà son étape « input » : son « change » (à la perte du focus) n'apporte rien.
    if (!el || isTextField(el) || !isFormControl(el)) return;
    push("change", fieldLabel(el, mask));
  });

  const onSubmit = safe((e: SubmitEvent) => {
    const form = eventElement(e);
    if (!(form instanceof HTMLFormElement)) return;
    const name = squash(form.getAttribute("aria-label")) || squash(form.getAttribute("name")) || squash(form.id);
    if (name) push("submit", `form « ${clip(name, 60)} »`);
    else push("submit", e.submitter ? shortLabel(e.submitter, mask) : "form");
  });

  const onKeydown = safe((e: KeyboardEvent) => {
    if (e.key !== "Enter" && e.key !== "Escape") return;
    if (e.repeat || e.isComposing || e.altKey || e.ctrlKey || e.metaKey) return;
    const el = eventElement(e);
    // Entrée dans une zone de texte : un retour à la ligne, pas une action.
    if (e.key === "Enter" && el && (el instanceof HTMLTextAreaElement || (el as HTMLElement).isContentEditable)) return;
    const where =
      el && el !== document.body && el !== document.documentElement
        ? isFormControl(el)
          ? fieldLabel(el, mask)
          : shortLabel(el, mask)
        : "";
    push("key", where ? `${keyLabels[e.key]} · ${where}` : keyLabels[e.key]);
  });

  const onNavigate = () => {
    try {
      const path = currentPath();
      if (!path || path === lastPath) return; // replaceState sur la même URL (restauration du défilement…)
      lastPath = path;
      push("navigate", path, null);
    } catch {
      // Idem.
    }
  };

  // Point de départ : la page où commence l'enregistrement.
  if (lastPath) push("navigate", lastPath, null);

  const listeners: Array<[string, EventListener]> = [
    ["click", onClick as EventListener],
    ["input", onInput],
    ["change", onChange],
    ["submit", onSubmit as EventListener],
    ["keydown", onKeydown as EventListener],
  ];
  for (const [type, listener] of listeners) window.addEventListener(type, listener, { capture: true, passive: true });
  window.addEventListener("popstate", onNavigate);
  window.addEventListener("hashchange", onNavigate);
  cleanups.push(() => {
    for (const [type, listener] of listeners) window.removeEventListener(type, listener, { capture: true });
    window.removeEventListener("popstate", onNavigate);
    window.removeEventListener("hashchange", onNavigate);
  });

  // Routeurs des SPA : pushState et replaceState ne déclenchent aucun événement, on les enveloppe.
  // Même règle que pour fetch : à l'arrêt, on ne retire notre enveloppe que si elle est encore en place.
  if (typeof history !== "undefined") {
    for (const method of ["pushState", "replaceState"] as const) {
      const original = history[method];
      if (typeof original !== "function") continue;
      const wrapper = function (this: History, ...args: Parameters<History["pushState"]>) {
        const result = original.apply(this, args);
        onNavigate();
        return result;
      };
      history[method] = wrapper;
      cleanups.push(() => {
        if (history[method] === wrapper) history[method] = original;
      });
    }
  }

  return steps;
}

const squash = (value: string | null | undefined) => (value ?? "").replace(/\s+/g, " ").trim();

const now = () => new Date().toISOString();
const elapsed = (started: number) => Math.max(0, Math.round(performance.now() - started));

/** URL d'une entrée fetch : chaîne, URL, Request (même d'un autre contexte), ou tout objet convertible. */
function requestUrl(input: unknown): string {
  if (typeof input === "string") return input;
  if (input instanceof URL) return input.href;
  const url = (input as { url?: unknown } | null)?.url;
  return typeof url === "string" ? url : String(input);
}

function requestMethod(input: unknown, init?: RequestInit): string {
  const method = init?.method ?? (input as { method?: unknown } | null)?.method;
  return typeof method === "string" ? method : "GET";
}

function isAbort(error: unknown, init?: RequestInit): boolean {
  return (error as { name?: unknown } | null)?.name === "AbortError" || init?.signal?.aborted === true;
}

// -----------------------------------------------------------------------------
// Sérialisation bornée des arguments console : jamais de JSON.stringify d'un gros objet.
// -----------------------------------------------------------------------------

const MAX_DEPTH = 2;
const MAX_ITEMS = 10;

function formatArgs(args: unknown[]): string {
  let text = "";
  for (const arg of args) {
    if (text.length > MAX_MESSAGE) break;
    text += (text ? " " : "") + (typeof arg === "string" ? arg.slice(0, MAX_MESSAGE + 1) : serialize(arg, 0));
  }
  return clip(text, MAX_MESSAGE);
}

function serialize(value: unknown, depth: number): string {
  try {
    if (value === null || value === undefined) return String(value);
    switch (typeof value) {
      case "string":
        return depth === 0 ? value.slice(0, MAX_MESSAGE) : JSON.stringify(value.slice(0, 200));
      case "number":
      case "boolean":
      case "bigint":
      case "symbol":
        return String(value);
      case "function":
        return `[Function ${(value as { name?: string }).name || "anonymous"}]`;
    }
    if (value instanceof Error) return clip(value.stack ?? `${value.name}: ${value.message}`, MAX_MESSAGE);
    if (typeof Node !== "undefined" && value instanceof Node) {
      return value instanceof Element ? `<${value.tagName.toLowerCase()}>` : `[${value.nodeName}]`;
    }
    if (depth >= MAX_DEPTH) return Array.isArray(value) ? "[…]" : "{…}";
    if (Array.isArray(value)) {
      const items = value.slice(0, MAX_ITEMS).map((item) => serialize(item, depth + 1));
      if (value.length > MAX_ITEMS) items.push("…");
      return `[${items.join(",")}]`;
    }
    const entries: string[] = [];
    let count = 0;
    for (const key in value as Record<string, unknown>) {
      if (!Object.prototype.hasOwnProperty.call(value, key)) continue;
      if (count++ >= MAX_ITEMS) {
        entries.push("…");
        break;
      }
      entries.push(`${JSON.stringify(key)}:${serialize((value as Record<string, unknown>)[key], depth + 1)}`);
    }
    return `{${entries.join(",")}}`;
  } catch {
    return "[?]";
  }
}
