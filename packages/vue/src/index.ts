// =============================================================================
// @snapticket/vue : Vue 3.3+ et Nuxt 3/4
// =============================================================================
//
//   // main.ts : pour toute l'application
//   app.use(SnapticketPlugin, { endpoint: "/api/snapticket", project: "mon-app" });
//
//   // les options peuvent être réactives (utilisateur connecté...) :
//   app.use(SnapticketPlugin, () => ({ endpoint: "/api/snapticket", project: "mon-app", user: auth.user }));
//
//   // dans un composant : ouvrir le widget depuis un menu
//   const snapticket = useSnapticket();
//   snapticket.open();
//
//   // ou monter le widget pour la durée de vie d'un composant
//   useSnapticket({ endpoint: "/api/snapticket", project: "mon-app" });
//
// Nuxt : plugins/snapticket.client.ts →
//   export default defineNuxtPlugin((nuxtApp) => nuxtApp.vueApp.use(SnapticketPlugin, { ... }));

import { createSnapticket, type OpenMode, type Reporter, type SnapticketController, type SnapticketOptions } from "@snapticket/core";
import {
  effectScope,
  getCurrentInstance,
  getCurrentScope,
  inject,
  onMounted,
  onScopeDispose,
  toValue,
  watch,
  type App,
  type InjectionKey,
  type MaybeRefOrGetter,
  type Plugin,
} from "vue";

export type SnapticketVueOptions = SnapticketOptions & {
  /** Monte le widget. Défaut : true. Pratique pour ne l'activer qu'en recette. */
  enabled?: boolean;
};

export interface SnapticketHandle {
  /**
   * select : sélection d'une zone · page : formulaire sur toute la page · mine : « Mes retours » ·
   * delayed : capture de la page après un décompte, le temps d'ouvrir un menu ou de survoler une info-bulle ·
   * dictate : dictée vocale. Un retour mis de côté (« Réduire ») est repris à la place.
   */
  open(mode?: OpenMode): void;
  close(): void;
  setUser(user?: Reporter): void;
}

export const SNAPTICKET_KEY: InjectionKey<SnapticketHandle> = Symbol("snapticket");

const NOOP: SnapticketHandle = { open() {}, close() {}, setUser() {} };

/** Suit des options (éventuellement réactives) et garde le widget à jour. */
function connect(source: MaybeRefOrGetter<SnapticketVueOptions>) {
  let controller: SnapticketController | null = null;

  const apply = (value: SnapticketVueOptions) => {
    const { enabled = true, ...options } = value;
    if (!enabled) {
      controller?.destroy();
      controller = null;
    } else if (controller) {
      controller.update(options);
    } else {
      controller = createSnapticket(options);
    }
  };

  const handle: SnapticketHandle = {
    open: (mode) => controller?.open(mode),
    close: () => controller?.close(),
    setUser: (user) => controller?.setUser(user),
  };

  return {
    handle,
    start: () => watch(() => toValue(source), apply, { immediate: true, deep: true }),
    stop: () => {
      controller?.destroy();
      controller = null;
    },
  };
}

/** app.use(SnapticketPlugin, options) : un widget pour toute l'application. */
export const SnapticketPlugin: Plugin<[MaybeRefOrGetter<SnapticketVueOptions>]> = {
  install(app: App, options: MaybeRefOrGetter<SnapticketVueOptions>) {
    // Rendu serveur : une app est créée par requête, aucun watcher ne doit lui survivre.
    if (typeof window === "undefined") {
      app.provide(SNAPTICKET_KEY, NOOP);
      return;
    }
    const { handle, start, stop } = connect(options);
    const scope = effectScope(true);
    scope.run(start);
    app.provide(SNAPTICKET_KEY, handle);

    const dispose = () => {
      scope.stop();
      stop();
    };
    // app.onUnmount existe depuis Vue 3.5 ; avant, on enveloppe app.unmount.
    const withHook = app as App & { onUnmount?: (fn: () => void) => void };
    if (typeof withHook.onUnmount === "function") {
      withHook.onUnmount(dispose);
    } else {
      const unmount = app.unmount.bind(app);
      app.unmount = () => {
        dispose();
        unmount();
      };
    }
  },
};

/** Sans argument : le widget installé par SnapticketPlugin. */
export function useSnapticket(): SnapticketHandle;
/** Avec des options : un widget monté pendant la vie du composant (ou du scope) appelant. */
export function useSnapticket(options: MaybeRefOrGetter<SnapticketVueOptions>): SnapticketHandle;
export function useSnapticket(options?: MaybeRefOrGetter<SnapticketVueOptions>): SnapticketHandle {
  if (options === undefined) {
    const handle = inject(SNAPTICKET_KEY, null);
    if (!handle) throw new Error("[snapticket] useSnapticket() sans options demande app.use(SnapticketPlugin, ...)");
    return handle;
  }
  if (!getCurrentScope()) {
    // Hors composant et hors effectScope, rien ne démonterait le widget.
    throw new Error("[snapticket] useSnapticket(options) s'appelle dans un setup() ou un effectScope()");
  }
  const { handle, start, stop } = connect(options);
  // Dans un composant, on attend le montage (pas de widget pendant le rendu serveur ni l'hydratation).
  if (getCurrentInstance()) onMounted(start);
  else if (typeof window !== "undefined") start();
  onScopeDispose(stop);
  return handle;
}

export type {
  FeedbackType,
  Reporter,
  SnapReport,
  SnapticketInstance,
  SnapticketOptions,
  SubmitResult,
} from "@snapticket/core";
