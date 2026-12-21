import type { SnapReport, SubmitResult } from "./types";

export class SubmitError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = "SubmitError";
  }
}

export interface SendOptions {
  endpoint: string;
  report: SnapReport;
  screenshot?: Blob | null;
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

/** Envoie le rapport en multipart : "report" (JSON) et, si présente, "screenshot" (image). */
export async function sendReport(options: SendOptions): Promise<SubmitResult> {
  const body = new FormData();
  body.append("report", new Blob([JSON.stringify(options.report)], { type: "application/json" }), "report.json");
  if (options.screenshot) {
    const extension = options.screenshot.type === "image/png" ? "png" : "jpg";
    body.append("screenshot", options.screenshot, `screenshot.${extension}`);
  }

  const doFetch = options.fetchImpl ?? fetch;
  const res = await doFetch(reportUrl(options.endpoint, options.report.project), {
    method: "POST",
    body,
    headers: options.headers,
    credentials: options.credentials ?? "same-origin",
    ...(options.signal && { signal: options.signal }),
  });

  const payload = (await res.json().catch(() => null)) as (SubmitResult & { error?: string }) | null;
  if (!res.ok || !payload?.id) {
    throw new SubmitError(payload?.error ?? `HTTP ${res.status}`, res.status);
  }
  return { id: payload.id, key: payload.key, url: payload.url };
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
