// =============================================================================
// @snapticket/core
// =============================================================================
//
//   import { init } from "@snapticket/core";        // ou createSnapticket() pour des options qui changent
//   const snapticket = init({ endpoint: "/api/snapticket", project: "mon-app", env: "recette" });
//
// Le widget ne connaît jamais le jeton de l'outil de tickets : il poste à un serveur
// (@snapticket/server, dans l'app ou en hub) qui crée le ticket.
// =============================================================================

export { init } from "./init";
export { createSnapticket, type SnapticketController } from "./controller";
export { DEFAULT_TYPES } from "./widget";
export { SOURCE_ATTRIBUTE } from "./element";
export type * from "./types";
