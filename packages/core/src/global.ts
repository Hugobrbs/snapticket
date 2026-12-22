// Script autonome : window.Snapticket.init(...), ou initialisation automatique par attributs.
//
//   <script src="/snapticket/snapticket.js"
//           data-endpoint="/snapticket/v1/reports"
//           data-project="mon-app" data-env="recette" defer></script>
//
//   data-config="/snapticket.config.json" lit les réglages versionnés dans le code de l'app (même origine
//   que la page). Tous les attributs : voir script.ts.

import { autoInit } from "./script";

export { init } from "./index";
export { createSnapticket, DEFAULT_TYPES, SOURCE_ATTRIBUTE } from "./index";

if (typeof document !== "undefined") void autoInit(document.currentScript as HTMLScriptElement | null);
