import { ApiError, call, isUnsupported, SESSION_HEADER, type ApiContext } from "./api";
import { h, icon, ICONS, leave } from "./dom";
import type { Messages } from "./i18n";
import type { Reporter } from "./types";

// Connexion du testeur avec le compte de l'outil de tickets (option login). Le hub refuse de toute façon tout
// ce qui n'a pas de session : ce module ne fait que la demander, la garder et la présenter.

const SESSION_FORMAT = /^[A-Za-z0-9_-]{43}$/;
const POPUP = "popup,width=520,height=760";

export interface LoginGate {
  /** L'app ou le serveur demande la connexion. */
  readonly required: boolean;
  /** La connexion est demandée et personne n'est connecté. */
  readonly needed: boolean;
  /** Compte connecté ; absent tant que le serveur ne l'a pas dit (check). */
  readonly user: Reporter | undefined;
  readonly shown: boolean;
  headers(): Record<string, string>;
  /**
   * Session refusée par le serveur : sent est celle que la requête portait. Renvoie true si une autre l'a
   * remplacée entre-temps (reconnexion, autre onglet) : la requête peut repartir.
   */
  expire(sent: string | null): boolean;
  /** Panneau de connexion ; then est appelé une fois connecté. */
  show(then?: () => void): void;
  close(): void;
  logout(): void;
  /** Vérifie la session gardée, et relit le nom du compte. */
  check(): Promise<void>;
  destroy(): void;
}

interface LoginHost {
  root: ParentNode & Node;
  /** Option login : demandée avant même la première réponse du serveur. */
  required: boolean;
  api: ApiContext;
  t: Messages;
  onChange(): void;
  /** Panneau fermé, connecté ou non. */
  onClose(connected: boolean): void;
  /** Le focus n'a nulle part où revenir. */
  refocus(): void;
}

const text = (value: unknown) => (typeof value === "string" && value.trim() ? value.trim().slice(0, 200) : undefined);

function userOf(value: unknown): Reporter {
  const user = (value ?? {}) as { name?: unknown; email?: unknown };
  const [name, email] = [text(user.name), text(user.email)];
  return { ...(name && { name }), ...(email && { email }) };
}

export function createLoginGate(host: LoginHost): LoginGate {
  const t = host.t.login;
  const storageKey = `snapticket:session:${host.api.endpoint}\n${host.api.project}`;
  let required = host.required;
  let session = readSession();
  let user: Reporter | undefined;
  let panel: { element: HTMLElement; previous: HTMLElement | null; stop: () => void } | null = null;
  let checking: Promise<void> | null = null;

  function readSession(): string | undefined {
    try {
      const value = localStorage.getItem(storageKey);
      return value && SESSION_FORMAT.test(value) ? value : undefined;
    } catch {
      return undefined;
    }
  }

  function setSession(value: string | undefined, who?: Reporter) {
    const before = session;
    session = value;
    user = value ? who : undefined;
    try {
      if (value) localStorage.setItem(storageKey, value);
      // Un autre onglet a pu se reconnecter : sa session n'est pas la nôtre à effacer.
      else if (localStorage.getItem(storageKey) === before) localStorage.removeItem(storageKey);
    } catch {
      // Stockage indisponible : la session vit le temps de la page.
    }
    host.onChange();
  }

  /** Session posée ou retirée par un autre onglet. */
  function adopt() {
    const stored = readSession();
    if (stored === session) return;
    session = stored;
    user = undefined;
    if (stored) close(true);
    host.onChange();
    if (stored) void check();
  }
  const onStorage = (event: StorageEvent) => {
    if (event.key === storageKey || event.key === null) adopt();
  };
  window.addEventListener("storage", onStorage);

  function check(): Promise<void> {
    if (!required || !session || user) return Promise.resolve();
    checking ??= (async () => {
      const asked = session;
      try {
        const answer = (await call(host.api, "login", { method: "GET" })) as { required?: unknown; user?: unknown } | null;
        if (asked !== session) return;
        if (answer?.required === false) required = false;
        else if (answer?.user) user = userOf(answer.user);
        else return setSession(undefined);
        host.onChange();
      } catch {
        // Serveur injoignable : la session gardée sera vérifiée au prochain appel.
      }
    })().finally(() => {
      checking = null;
    });
    return checking;
  }

  function close(connected = false) {
    if (!panel) return;
    const { element, stop, previous } = panel;
    panel = null;
    stop();
    leave(element, true);
    if (previous?.isConnected && !previous.closest("[hidden]")) previous.focus({ preventScroll: true });
    else host.refocus();
    if (!connected) host.onClose(false);
  }

  function show(then?: () => void) {
    if (panel) return;
    const previous = (host.root as ShadowRoot).activeElement as HTMLElement | null;
    const abort = new AbortController();
    let popup: Window | null = null;
    let watch: ReturnType<typeof setInterval> | undefined;
    let attempt = 0;

    const error = h("p", { class: "error", role: "alert", hidden: true });
    const button = h("button", { class: "btn primary", type: "button", onclick: () => void connect() });
    const paint = (waiting: boolean) => {
      button.replaceChildren(
        ...(waiting ? [h("span", { class: "spinner", "aria-hidden": "true" }), t.waiting] : [t.button]),
      );
      if (waiting) button.setAttribute("aria-busy", "true");
      else button.removeAttribute("aria-busy");
      retry.hidden = !waiting;
    };
    const retry = h("button", { class: "btn small ghost", type: "button", hidden: true, onclick: () => void connect() }, t.reopen);
    const settle = (message?: string) => {
      clearInterval(watch);
      paint(false);
      error.hidden = !message;
      error.textContent = message ?? "";
    };

    async function connect() {
      const mine = ++attempt;
      clearInterval(watch);
      error.hidden = true;
      paint(true);
      popup?.close();
      // Ouverte pendant le clic, avant toute attente : sinon le navigateur la bloque.
      popup = window.open("", "", POPUP);
      const opened = popup;
      if (!opened) return settle(t.blocked);
      try {
        const answer = (await call(host.api, "login", { body: {}, signal: abort.signal })) as { url?: unknown; state?: unknown } | null;
        if (mine !== attempt) return;
        const url = new URL(String(answer?.url));
        if (!/^https?:$/.test(url.protocol) || typeof answer?.state !== "string") throw new Error("Invalid login answer");
        const state = answer.state;
        const code = await new Promise<string>((resolve, reject) => {
          const listener = (event: MessageEvent) => {
            const data = event.data as { source?: unknown; state?: unknown; code?: unknown; error?: unknown } | null;
            if (event.source !== opened || data?.source !== "snapticket-login" || data.state !== state) return;
            if (typeof data.code === "string") resolve(data.code);
            else reject(new LoginFailure(data.error === "denied" ? t.denied : t.failed));
          };
          window.addEventListener("message", listener, { signal: abort.signal });
          let closedFor = 0;
          watch = setInterval(() => {
            // Le message part juste avant la fermeture : un tour de marge.
            closedFor = opened.closed ? closedFor + 1 : 0;
            if (closedFor > 1) reject(new LoginFailure(undefined));
          }, 400);
          opened.location.href = url.href;
        });
        const result = (await call(host.api, "login-finish", { body: { state, code }, signal: abort.signal })) as { session?: unknown; user?: unknown } | null;
        if (mine !== attempt || !panel) return;
        if (typeof result?.session !== "string" || !SESSION_FORMAT.test(result.session)) throw new Error("Invalid session");
        close(true);
        setSession(result.session, userOf(result.user));
        then?.();
        host.onClose(true);
      } catch (cause) {
        if (mine !== attempt || abort.signal.aborted) return;
        opened.close();
        // Un hub sans connexion : rien à demander.
        if (isUnsupported(cause) && !/^unknown project/i.test((cause as ApiError).message)) {
          required = false;
          close(true);
          host.onChange();
          then?.();
          host.onClose(true);
          return;
        }
        if (cause instanceof LoginFailure) settle(cause.text);
        else settle(cause instanceof ApiError && cause.status === 403 ? t.forbidden : t.failed);
      }
    }

    const dialog = h(
      "div",
      { class: "dialog login", role: "dialog", "aria-modal": "true", "aria-labelledby": "st-login-title", "aria-describedby": "st-login-text" },
      h("button", { class: "icon-btn", "data-motion": "close", type: "button", "aria-label": host.t.close, title: host.t.close, onclick: () => close() }, icon(ICONS.close)),
      h("span", { class: "login-mark", "aria-hidden": "true" }, icon(ICONS.user)),
      h("h2", { id: "st-login-title" }, t.title),
      h("p", { id: "st-login-text" }, t.text),
      error,
      button,
      retry,
    );
    dialog.addEventListener("keydown", (event) => {
      if (event.key !== "Tab") return;
      const stops = [...dialog.querySelectorAll<HTMLElement>("button:not([hidden])")];
      const edge = event.shiftKey ? stops[0] : stops.at(-1);
      if ((dialog.getRootNode() as ShadowRoot).activeElement !== edge) return;
      event.preventDefault();
      (event.shiftKey ? stops.at(-1) : stops[0])?.focus();
    });
    paint(false);
    const element = h("div", { class: "backdrop login-backdrop" }, dialog);
    host.root.append(element);
    panel = {
      element,
      previous,
      stop: () => {
        attempt++;
        clearInterval(watch);
        abort.abort();
        popup?.close();
      },
    };
    button.focus({ preventScroll: true });
  }

  return {
    get required() {
      return required;
    },
    get needed() {
      return required && !session;
    },
    get user() {
      return user;
    },
    get shown() {
      return !!panel;
    },
    headers: (): Record<string, string> => (session ? { [SESSION_HEADER]: session } : {}),
    expire(sent) {
      required = true;
      if ((sent ?? undefined) === session) {
        const stored = readSession();
        if (stored && stored !== session) adopt();
        else if (session) setSession(undefined);
      }
      return !!session;
    },
    show,
    close: () => close(),
    logout() {
      // La session part avec l'appel : les en-têtes de l'app se calculent après son effacement.
      if (session) void call(host.api, "logout", { body: {}, extra: { [SESSION_HEADER]: session } }).catch(() => {});
      setSession(undefined);
    },
    check,
    destroy() {
      window.removeEventListener("storage", onStorage);
      close(true);
    },
  };
}

class LoginFailure extends Error {
  constructor(readonly text: string | undefined) {
    super(text);
  }
}
