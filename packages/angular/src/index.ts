// =============================================================================
// @snapticket/angular : Angular 19+ (standalone, zone.js ou zoneless, SSR)
// =============================================================================
//
//   // app.config.ts
//   providers: [
//     provideSnapticket({ endpoint: "/api/snapticket", project: "mon-app", env: "recette" }),
//   ]
//
//   // options calculées : la fonction s'exécute dans un contexte d'injection, et si elle lit
//   // des signals, le widget suit leurs changements (utilisateur connecté...).
//   provideSnapticket(() => ({ endpoint: "/api/snapticket", project: "mon-app", user: inject(Auth).user() }))
//
//   // ouvrir le widget depuis un menu
//   inject(SNAPTICKET).open();
//
// Pas de décorateur ni de composant : rien à compiler par Angular, la bibliothèque s'utilise
// avec n'importe quelle version de l'outillage. Le widget tourne hors de la zone Angular,
// pour ne pas déclencher la détection de changements à chaque mouvement de souris.

import { createSnapticket, type OpenMode, type Reporter, type SnapticketOptions } from "@snapticket/core";
import {
  DestroyRef,
  effect,
  EnvironmentInjector,
  InjectionToken,
  NgZone,
  PLATFORM_ID,
  inject,
  makeEnvironmentProviders,
  provideEnvironmentInitializer,
  runInInjectionContext,
  untracked,
  type EnvironmentProviders,
} from "@angular/core";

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

export type SnapticketAngularOptions = SnapticketOptions & {
  /** Monte le widget. Défaut : true. Pratique pour ne l'activer qu'en recette. */
  enabled?: boolean;
};

const NOOP: SnapticketHandle = { open() {}, close() {}, setUser() {} };

/** Le widget de l'application : inject(SNAPTICKET).open(). */
export const SNAPTICKET = new InjectionToken<SnapticketHandle>("snapticket");

export function provideSnapticket(
  options: SnapticketAngularOptions | (() => SnapticketAngularOptions),
): EnvironmentProviders {
  return makeEnvironmentProviders([
    {
      provide: SNAPTICKET,
      useFactory: (): SnapticketHandle => {
        // Rendu serveur : pas de widget.
        if (inject(PLATFORM_ID) !== "browser") return NOOP;
        const zone = inject(NgZone);
        const injector = inject(EnvironmentInjector);
        const read = () => (typeof options === "function" ? runInInjectionContext(injector, options) : options);

        // Les callbacks de l'application reviennent dans la zone Angular.
        const prepare = ({ enabled: _enabled, ...o }: SnapticketAngularOptions): SnapticketOptions => ({
          ...o,
          ...(o.onSubmitted && { onSubmitted: (result, report) => zone.run(() => o.onSubmitted!(result, report)) }),
          ...(o.onError && { onError: (error) => zone.run(() => o.onError!(error)) }),
        });

        const initial = untracked(read);
        let controller =
          initial.enabled === false ? null : zone.runOutsideAngular(() => createSnapticket(prepare(initial)));

        if (typeof options === "function") {
          effect(
            () => {
              const next = read();
              untracked(() =>
                zone.runOutsideAngular(() => {
                  if (next.enabled === false) {
                    controller?.destroy();
                    controller = null;
                  } else if (controller) {
                    controller.update(prepare(next));
                  } else {
                    controller = createSnapticket(prepare(next));
                  }
                }),
              );
            },
            { injector },
          );
        }

        inject(DestroyRef).onDestroy(() => controller?.destroy());
        return {
          open: (mode) => zone.runOutsideAngular(() => controller?.open(mode)),
          close: () => zone.runOutsideAngular(() => controller?.close()),
          setUser: (user) => controller?.setUser(user),
        };
      },
    },
    // Monte le widget au démarrage, sans attendre qu'un composant injecte SNAPTICKET.
    provideEnvironmentInitializer(() => {
      inject(SNAPTICKET);
    }),
  ]);
}

export type {
  FeedbackType,
  Reporter,
  SnapReport,
  SnapticketInstance,
  SnapticketOptions,
  SubmitResult,
} from "@snapticket/core";
