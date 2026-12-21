import type { RenderedImage } from "../markdown";
import type { Locale, Screenshot, TicketInput } from "../types";

// Utilitaires communs aux fournisseurs intégrés : images refusées et libellés ajoutés par le serveur.
//
// Politique des images : une image refusée par l'outil (quota, taille, droits, panne) ne fait jamais perdre
// le ticket. Le ticket est créé, la capture concernée garde sa légende et son contexte, et une note
// remplace l'image (« Capture non jointe : … ») ; l'erreur part dans onError (action "screenshot") pour
// l'opérateur. Le testeur, lui, reçoit son ticket : un renvoi ne referait pas mieux (le même rapport renvoie
// le même ticket) et lui ferait perdre la dictée ou la description s'il abandonnait.

/** Note affichée à la place d'une image refusée par l'outil (detail : « HTTP 500 », jamais un jeton). */
export function rejectedNote(locale: Locale, tool: string, detail: string): string {
  return locale === "fr"
    ? `Capture non jointe : ${tool} a refusé le fichier (${detail}).`
    : `Screenshot not attached: ${tool} rejected the file (${detail}).`;
}

/** Numéro de capture d'une image : posé par le handler, sinon sa position (fournisseur appelé à la main). */
export function captureNumber(image: Screenshot, index: number): number {
  return image.capture ?? index + 1;
}

/**
 * Image refusée : note pour le ticket, et signalement au handler (onError). Renvoie l'entrée à passer à
 * renderMarkdown.
 */
export function rejected(
  input: Pick<TicketInput<unknown>, "locale" | "onWarning">,
  tool: string,
  image: Screenshot,
  index: number,
  error: unknown,
  detail: string,
): RenderedImage {
  input.onWarning?.(error, { action: "screenshot", capture: captureNumber(image, index) });
  return { note: rejectedNote(input.locale, tool, detail) };
}

/** Libellés du type, puis ceux décidés par le serveur (dictée), sans doublon (casse ignorée). */
export function mergeLabels(base: string[], extra: string[] | undefined): string[] {
  const seen = new Set(base.map((label) => label.toLowerCase()));
  const out = [...base];
  for (const label of extra ?? []) {
    const value = label.trim();
    if (!value || seen.has(value.toLowerCase())) continue;
    seen.add(value.toLowerCase());
    out.push(value);
  }
  return out;
}
