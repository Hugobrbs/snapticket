import { init, widgetOf } from "./init";
import type { Reporter, SnapticketInstance, SnapticketOptions } from "./types";

/**
 * Widget piloté par des options qui changent dans le temps : la base des adaptateurs
 * (React, Vue, Angular) et la façon simple de l'utiliser avec Svelte, Solid, Astro, Lit...
 *
 *   const snapticket = createSnapticket({ endpoint: "/api/snapticket", project: "mon-app" });
 *   snapticket.update({ ...options, user });   // remonte seulement si une option structurante change
 *   snapticket.destroy();
 */
export interface SnapticketController extends SnapticketInstance {
  /** Applique de nouvelles options. Les callbacks et l'utilisateur sont mis à jour sans remonter le widget. */
  update(options: SnapticketOptions): void;
}

export function createSnapticket(options: SnapticketOptions): SnapticketController {
  let latest = options;
  let key = structuralKey(options);
  let user = userKey(options.user);
  let destroyed = false;

  // Les callbacks passent par `latest` : une nouvelle fonction à chaque rendu ne remonte pas le widget.
  const mount = () =>
    init({
      ...latest,
      headers: async () => {
        const headers = latest.headers;
        return (typeof headers === "function" ? await headers() : headers) ?? {};
      },
      metadata: () => latest.metadata?.() ?? {},
      beforeSend: (report) => (latest.beforeSend ? latest.beforeSend(report) : report),
      onSubmitted: (result, report) => latest.onSubmitted?.(result, report),
      onError: (error) => latest.onError?.(error),
    });

  let instance = mount();
  let stopWaiting: (() => void) | null = null;

  const remount = () => {
    stopWaiting?.();
    stopWaiting = null;
    instance.destroy();
    instance = mount();
  };

  return {
    update(next) {
      if (destroyed) return;
      latest = next;
      const nextKey = structuralKey(next);
      const nextUser = userKey(next.user);
      if (nextKey !== key) {
        key = nextKey;
        user = nextUser;
        // Formulaire ouvert (changement de langue, de thème...) : on attend qu'il soit fermé ou envoyé,
        // pour ne pas jeter la saisie du testeur.
        const widget = widgetOf(instance);
        if (widget?.isBusy()) {
          instance.setUser(next.user);
          stopWaiting ??= widget.onIdle(() => {
            if (!destroyed) queueMicrotask(remount);
          });
        } else {
          remount();
        }
      } else if (nextUser !== user) {
        user = nextUser;
        instance.setUser(next.user);
      }
    },
    open: (mode) => instance.open(mode),
    close: () => instance.close(),
    setUser: (next?: Reporter) => {
      user = userKey(next);
      instance.setUser(next);
    },
    destroy() {
      destroyed = true;
      stopWaiting?.();
      instance.destroy();
    },
  };
}

/** Tout ce qui demande de remonter le widget : les options sérialisables, hors utilisateur et callbacks. */
function structuralKey(options: SnapticketOptions): string {
  return JSON.stringify(options, (name, value) =>
    name === "user" || name === "headers" || typeof value === "function" ? undefined : value,
  );
}

function userKey(user: Reporter | undefined): string {
  return JSON.stringify(user ?? null);
}
