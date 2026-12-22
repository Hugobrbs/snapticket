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

export type { DiscussionLimits, MessageQuota } from "./rate-limit";
export { createSnapticketHandler, matchOrigin, sendAttempt, sniffImage, type HandlerOptions } from "./handler";
export { createRelay, type RelayOptions } from "./relay";
export { CLIENT_IP_HEADER, ipFromHeader, readLimited } from "./http";
export { renderMarkdown, ticketTitle, typeLabel, type RenderedImage, type RenderOptions } from "./markdown";
export { ReportSchema, type Report } from "./schema";
// Plusieurs captures par retour, dictée vocale.
export {
  createReportSchema,
  CaptureSchema,
  DictationSchema,
  DEFAULT_MAX_CAPTURES,
  MAX_CAPTURES_LIMIT,
  type Capture,
  type Dictation,
} from "./schema";
export { imagesOf } from "./types";
export { cloudflareAccess, type CloudflareAccessOptions } from "./auth/cloudflare-access";
export { multicaLogin, MulticaLoginError, type MulticaLoginOptions } from "./auth/multica-login";
export { createLogin, type LoginOptions, type LoginProvider, type LoginStorage, type LoginUser } from "./login";
export { jwtIdentity, MIN_JWT_SECRET_BYTES, type JwtIdentityOptions } from "./auth/jwt";
export {
  multica,
  resolveRoute,
  DEFAULT_MULTICA_ROUTING,
  MulticaError,
  type MulticaOptions,
  type MulticaReview,
  type MulticaTarget,
  type MulticaRoute,
  type MulticaPriority,
} from "./providers/multica";
export { memoryProvider, type MemoryProviderOptions, type StoredTicket } from "./providers/memory";
export type { Identity, Locale, ProjectConfig, Provider, Screenshot, TicketInput, TicketResult } from "./types";

// Recette v2 : étapes, commentaires, store des tickets, actions du widget (Mes retours, doublons).
export { renderComment, type CommentKind, type CommentOptions } from "./markdown";
export { memoryStore, type MemoryStoreOptions, type TicketRecord, type TicketStore } from "./store";
export type { MyTicket, SimilarTicket } from "./actions";
// Cahier de recette : les tickets d'une colonne, vérifiés par un humain.
export { acceptanceCriteria, type Criterion } from "./acceptance";
export { renderReview, reviewText, type ReviewCommentOptions, type ReviewOutcome } from "./markdown";
export type {
  ReviewDetail,
  ReviewMessage,
  ReviewProvider,
  ReviewRecordInput,
  ReviewResult,
  ReviewState,
  ReviewTicket,
} from "./types";
export type { Step } from "./schema";
export type { StoredComment } from "./providers/memory";
export type { CommentInput, StatusChangeInput, TicketRef, TicketStatus, TicketStatusInfo } from "./types";
// Anti-doublon des renvois entre instances (dedupe "provider").
export type { FindByReportInput } from "./types";

// Dictée transcrite par le serveur (option transcription du handler, whisper-server).
export {
  whisperServer,
  WhisperError,
  checkWav,
  cleanTranscript,
  isHallucination,
  type Transcriber,
  type TranscriptionOptions,
  type WhisperServerOptions,
} from "./transcribe";

// Autres outils de tickets.
export {
  github,
  GitHubError,
  DEFAULT_GITHUB_LABELS,
  GITHUB_ASSETS_BRANCH,
  type GitHubOptions,
  type GitHubTarget,
} from "./providers/github";
export { gitlab, GitLabError, DEFAULT_GITLAB_LABELS, type GitLabOptions, type GitLabTarget } from "./providers/gitlab";
export {
  jira,
  JiraError,
  DEFAULT_JIRA_PRIORITIES,
  type JiraDeployment,
  type JiraOptions,
  type JiraTarget,
} from "./providers/jira";
export { markdownToAdf, markdownToWiki } from "./providers/jira-format";
export { linear, LinearError, type LinearOptions, type LinearTarget } from "./providers/linear";
