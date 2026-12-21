// Script autonome : window.Snapticket.init(...), ou initialisation automatique par attributs.
//
//   <script src="https://unpkg.com/@snapticket/core/dist/snapticket.global.js"
//           data-endpoint="https://snapticket.example.com/v1/reports"
//           data-project="mon-app" data-env="recette" defer></script>
//
//   Autres attributs : data-release, data-locale, data-position, data-accent, data-theme, data-offset ("x,y"),
//   data-hotkey, data-credentials, data-nonce (CSP ; défaut : le nonce de la balise script elle-même).

import { init } from "./index";
import type { Locale, Position, SnapticketOptions } from "./types";

/** data-offset="100,36" → { x: 100, y: 36 } */
const parseOffset = (value: string) => {
  const [x, y] = value.split(",").map((part) => Number.parseInt(part, 10));
  return { ...(Number.isFinite(x) && { x }), ...(Number.isFinite(y) && { y }) };
};

const isTheme = (value?: string): value is NonNullable<SnapticketOptions["theme"]> =>
  value === "light" || value === "dark" || value === "auto";

export { init } from "./index";
export { createSnapticket, DEFAULT_TYPES, SOURCE_ATTRIBUTE } from "./index";

const script = typeof document !== "undefined" ? (document.currentScript as HTMLScriptElement | null) : null;
const data = script?.dataset;

if (data?.endpoint && data.project) {
  const options = {
    endpoint: data.endpoint,
    project: data.project,
    ...(data.env && { env: data.env }),
    ...(data.release && { release: data.release }),
    ...(data.locale && { locale: data.locale as Locale }),
    ...(data.position && { position: data.position as Position }),
    ...(data.accent && { accentColor: data.accent }),
    ...(isTheme(data.theme) && { theme: data.theme }),
    ...(data.offset && { offset: parseOffset(data.offset) }),
    ...(data.hotkey && { hotkey: data.hotkey === "false" ? (false as const) : data.hotkey }),
    ...(data.credentials && { credentials: data.credentials as RequestCredentials }),
    ...((data.nonce || script?.nonce) && { nonce: data.nonce || script!.nonce }),
  };
  const start = () => init(options);
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start, { once: true });
  else start();
}
