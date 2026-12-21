// =============================================================================
// @snapticket/server
// =============================================================================
//
//   import { createSnapticketHandler, multica } from "@snapticket/server";
//
//   const handler = createSnapticketHandler({
//     provider: multica({ apiUrl, token, workspace, webUrl }),
//     projects: { "mon-app": { target: { projectId, agentId } } },
//     locale: "fr",
//   });

export { createSnapticketHandler, matchOrigin, sniffImage, type HandlerOptions } from "./handler";
export { createRelay, type RelayOptions } from "./relay";
export { ipFromHeader, readLimited } from "./http";
export { renderMarkdown, ticketTitle, typeLabel, type RenderOptions } from "./markdown";
export { ReportSchema, type Report } from "./schema";
export { cloudflareAccess, type CloudflareAccessOptions } from "./auth/cloudflare-access";
export {
  multica,
  resolveRoute,
  DEFAULT_MULTICA_ROUTING,
  MulticaError,
  type MulticaOptions,
  type MulticaTarget,
  type MulticaRoute,
  type MulticaPriority,
} from "./providers/multica";
export { memoryProvider, type MemoryProviderOptions, type StoredTicket } from "./providers/memory";
export type { Identity, Locale, ProjectConfig, Provider, Screenshot, TicketInput, TicketResult } from "./types";
