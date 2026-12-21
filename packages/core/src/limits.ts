import type { Metadata } from "./types";

// Bornes du rapport, alignées sur le schéma de @snapticket/server : un champ trop long
// ferait rejeter tout le rapport (400), et un nouvel essai n'y changerait rien.
export const LIMITS = {
  title: 200,
  description: 5000,
  pageTitle: 500,
  selector: 1000,
  text: 500,
  source: 500,
  testId: 200,
  role: 100,
  ariaLabel: 300,
  url: 2000,
  consoleMessage: 2000,
  reporterName: 120,
  reporterEmail: 200,
  env: 50,
  release: 100,
  userAgent: 1000,
  metadataKeys: 50,
  metadataKey: 100,
  metadataValue: 1000,
  steps: 30,
  stepLabel: 200,
  stepPath: 500,
  message: 5000,
  caption: 200,
  transcript: 10_000,
  segment: 1000,
  segments: 200,
  dictationMs: 3_600_000,
} as const;

/** Tronque à `max` unités UTF-16 (limite du serveur), sans couper une paire de substitution. */
export function clip(value: string, max: number): string {
  if (value.length <= max) return value;
  let cut = max - 1;
  const code = value.charCodeAt(cut - 1);
  if (code >= 0xd800 && code <= 0xdbff) cut--;
  return `${value.slice(0, cut)}…`;
}

/** Métadonnées conformes au serveur : 50 clés au plus, valeurs simples, textes bornés. */
export function cleanMetadata(metadata: unknown): Metadata | undefined {
  if (!metadata || typeof metadata !== "object" || Array.isArray(metadata)) return undefined;
  const out: Metadata = {};
  let count = 0;
  for (const [key, value] of Object.entries(metadata)) {
    if (count >= LIMITS.metadataKeys) break;
    let clean: Metadata[string] | undefined;
    if (typeof value === "string") clean = clip(value, LIMITS.metadataValue);
    else if (typeof value === "number") clean = Number.isFinite(value) ? value : null;
    else if (typeof value === "boolean" || value === null) clean = value;
    if (clean === undefined) continue; // objets, fonctions, undefined : ignorés
    out[clip(key, LIMITS.metadataKey)] = clean;
    count++;
  }
  return count ? out : undefined;
}
