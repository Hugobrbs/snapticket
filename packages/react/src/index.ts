// =============================================================================
// @snapticket/react : React 17+, Next.js (App Router et Pages), Remix, Gatsby, Preact (compat)
// =============================================================================
//
//   <Snapticket endpoint="/api/snapticket" project="mon-app" env="recette"
//               enabled={process.env.NEXT_PUBLIC_SNAPTICKET === "1"} />
//
//   // ou, pour l'ouvrir aussi depuis un menu : le hook À LA PLACE du composant (un seul widget par page),
//   // dans le layout, et le handle transmis par props ou contexte.
//   const snapticket = useSnapticket({ endpoint: "/api/snapticket", project: "mon-app" });
//   <button onClick={() => snapticket.open()}>Signaler</button>
//
// Le widget vit hors de l'arbre React (Shadow DOM à la racine du document) : on le monte,
// on lui passe les nouvelles options à chaque rendu, on le démonte. Le fichier compilé
// commence par "use client" : il s'importe tel quel depuis un Server Component.

import { createSnapticket, type OpenMode, type Reporter, type SnapticketController, type SnapticketOptions } from "@snapticket/core";
import { useEffect, useMemo, useRef } from "react";

export type SnapticketProps = SnapticketOptions & {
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

/** Monte le widget pendant la vie du composant appelant et renvoie de quoi le piloter. */
export function useSnapticket({ enabled = true, ...options }: SnapticketProps): SnapticketHandle {
  const controller = useRef<SnapticketController | null>(null);

  // Monté avec les options du rendu qui l'active ; les rendus suivants passent par update().
  useEffect(() => {
    if (!enabled) return;
    const created = createSnapticket(options);
    controller.current = created;
    return () => {
      created.destroy();
      controller.current = null;
    };
  }, [enabled]);

  // Après chaque rendu : le contrôleur décide s'il faut remonter, ou seulement mettre à jour.
  useEffect(() => {
    controller.current?.update(options);
  });

  return useMemo(
    () => ({
      open: (mode) => controller.current?.open(mode),
      close: () => controller.current?.close(),
      setUser: (user) => controller.current?.setUser(user),
    }),
    [],
  );
}

/** Composant sans rendu : <Snapticket {...options} />. */
export function Snapticket(props: SnapticketProps): null {
  useSnapticket(props);
  return null;
}

export type {
  FeedbackType,
  Reporter,
  SnapReport,
  SnapticketInstance,
  SnapticketOptions,
  SubmitResult,
} from "@snapticket/core";
