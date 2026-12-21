import { Widget } from "./widget";
import type { FeedbackType, SnapticketInstance, SnapticketOptions } from "./types";

/** Identifiant de type accepté par le serveur (routage, labels). */
const TYPE_ID = /^[a-z0-9_-]{1,50}$/i;
/** Taille maximale de la cible acceptée par le serveur (report.target sérialisé). */
const MAX_TARGET_BYTES = 8 * 1024;

let current: Widget | null = null;

/** Widget derrière une instance, pour le contrôleur (remontage différé). Hors API publique. */
const widgets = new WeakMap<SnapticketInstance, Widget>();
export const widgetOf = (instance: SnapticketInstance): Widget | undefined => widgets.get(instance);

const noop: SnapticketInstance = {
  open() {},
  close() {},
  setUser() {},
  destroy() {},
};

/** Monte le widget. Un second appel remplace le premier. Sans DOM (SSR), ne fait rien. */
export function init(options: SnapticketOptions): SnapticketInstance {
  if (typeof window === "undefined" || typeof document === "undefined") return noop;
  if (!options?.endpoint || !options.project) {
    throw new Error("[snapticket] endpoint et project sont obligatoires");
  }
  current?.destroy();
  const widget = new Widget({
    ...options,
    ...(options.types && { types: validTypes(options.types) }),
    target: validTarget(options.target),
  });
  current = widget;
  const instance: SnapticketInstance = {
    open: (mode) => widget.open(mode),
    close: () => widget.close(),
    setUser: (user) => widget.setUser(user),
    destroy: () => {
      widget.destroy();
      if (current === widget) current = null;
    },
  };
  widgets.set(instance, widget);
  return instance;
}

/**
 * Cible de l'app : un objet JSON, copié une fois (le rapport en file hors ligne doit se cloner, et l'app ne
 * peut plus le modifier en cours de route). Le serveur la valide : ici, seulement un avertissement.
 */
function validTarget(target: unknown): Record<string, unknown> | undefined {
  if (target === undefined) return undefined;
  try {
    if (target && typeof target === "object" && !Array.isArray(target)) {
      const json = JSON.stringify(target);
      if (new TextEncoder().encode(json).length > MAX_TARGET_BYTES) {
        console.warn("[snapticket] target dépasse 8 Ko : le serveur refusera les retours");
      }
      return JSON.parse(json) as Record<string, unknown>;
    }
  } catch {
    // Référence circulaire, BigInt… : ignorée comme une valeur qui n'est pas un objet.
  }
  console.warn("[snapticket] target ignoré : objet JSON attendu");
  return undefined;
}

function validTypes(types: FeedbackType[]): FeedbackType[] {
  return types.filter((type) => {
    if (typeof type?.id === "string" && TYPE_ID.test(type.id)) return true;
    console.warn(`[snapticket] type ignoré, identifiant invalide (lettres, chiffres, - et _ ; 50 au plus) : ${String(type?.id)}`);
    return false;
  });
}
