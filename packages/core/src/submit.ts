import { retryDelayOf } from "./api";
import type { SnapReport, SubmitResult } from "./types";

export class SubmitError extends Error {
  constructor(
    message: string,
    readonly status: number,
    /** Limite d'envois atteinte (429) : temps à attendre. */
    readonly retryInMs?: number,
  ) {
    super(message);
    this.name = "SubmitError";
  }
}

export interface SendOptions {
  endpoint: string;
  report: SnapReport;
  /** Une image par capture qui a hasImage, dans l'ordre des captures. */
  screenshots?: Blob[];
  /** Numéro d'essai : 1 au premier envoi, 2 et plus aux renvois (file hors ligne, nouvel essai du testeur). */
  attempt?: number;
  /** En-têtes de l'option headers, plus la clé du testeur (X-Snapticket-Key). */
  headers?: HeadersInit;
  credentials?: RequestCredentials;
  /** Annule l'envoi (fermeture du formulaire, délai dépassé). */
  signal?: AbortSignal;
  fetchImpl?: typeof fetch;
}

/**
 * URL d'envoi avec le projet en paramètre (?project=) : le serveur vérifie projet, origine et débit
 * avant de lire le corps de la requête.
 */
export function reportUrl(endpoint: string, project: string): string {
  try {
    const url = new URL(endpoint, location.href);
    url.searchParams.set("project", project);
    return url.href;
  } catch {
    return `${endpoint}${endpoint.includes("?") ? "&" : "?"}project=${encodeURIComponent(project)}`;
  }
}

/** En-tête du numéro d'essai : un renvoi fait chercher plus tôt, côté serveur, un ticket déjà créé. */
export const ATTEMPT_HEADER = "X-Snapticket-Attempt";

/** Envoie le rapport en multipart : "report" (JSON), puis une part "screenshot" par image, dans l'ordre. */
export async function sendReport(options: SendOptions): Promise<SubmitResult> {
  const body = new FormData();
  body.append("report", new Blob([JSON.stringify(options.report)], { type: "application/json" }), "report.json");
  (options.screenshots ?? []).forEach((image, i) => {
    const extension = image.type === "image/png" ? "png" : "jpg";
    body.append("screenshot", image, `screenshot${i ? `-${i + 1}` : ""}.${extension}`);
  });
  const headers = new Headers(options.headers);
  headers.set(ATTEMPT_HEADER, String(Math.min(50, Math.max(1, Math.floor(options.attempt ?? 1)))));

  const doFetch = options.fetchImpl ?? fetch;
  const res = await doFetch(reportUrl(options.endpoint, options.report.project), {
    method: "POST",
    body,
    headers,
    credentials: options.credentials ?? "same-origin",
    ...(options.signal && { signal: options.signal }),
  });

  const payload = (await res.json().catch(() => null)) as (SubmitResult & { error?: string }) | null;
  if (!res.ok || !payload?.id) {
    throw new SubmitError(payload?.error ?? `HTTP ${res.status}`, res.status, retryDelayOf(payload));
  }
  return {
    id: payload.id,
    key: payload.key,
    url: payload.url,
    // Bug de recette : commentaire sur un ticket existant.
    ...(options.report.review && { agentNotified: payload.agentNotified === true }),
  };
}

/** UUID v4, y compris hors contexte sécurisé (recette en http) où crypto.randomUUID n'existe pas. */
export function uuid(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    try {
      return crypto.randomUUID();
    } catch {
      // Contexte non sécurisé : on retombe sur getRandomValues.
    }
  }
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  bytes[6] = (bytes[6]! & 0x0f) | 0x40;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
