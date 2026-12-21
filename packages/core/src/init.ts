import { Widget } from "./widget";
import type { FeedbackType, SnapticketInstance, SnapticketOptions } from "./types";

/** Identifiant de type accepté par le serveur (routage, labels). */
const TYPE_ID = /^[a-z0-9_-]{1,50}$/i;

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
  const widget = new Widget({ ...options, ...(options.types && { types: validTypes(options.types) }) });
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

function validTypes(types: FeedbackType[]): FeedbackType[] {
  return types.filter((type) => {
    if (typeof type?.id === "string" && TYPE_ID.test(type.id)) return true;
    console.warn(`[snapticket] type ignoré, identifiant invalide (lettres, chiffres, - et _ ; 50 au plus) : ${String(type?.id)}`);
    return false;
  });
}
