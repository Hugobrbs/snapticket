/**
 * JSON avec commentaires (`//`, `/* … *\/`) et virgules finales, comme un tsconfig.json : le fichier de
 * configuration du hub peut être annoté.
 *
 * Commentaires et virgules finales sont remplacés par des espaces, sauts de ligne gardés : les positions
 * signalées par JSON.parse en cas d'erreur restent celles du fichier d'origine.
 */
export function parseJsonc(text: string): unknown {
  const out = text.split("");
  let inString = false;
  /** Dernier caractère significatif (hors espaces et commentaires) : une virgule avant } ou ] est retirée. */
  let last = -1;
  let i = 0;
  while (i < text.length) {
    const c = text[i]!;
    if (inString) {
      if (c === "\\") {
        i += 2; // caractère échappé, guillemet compris
        continue;
      }
      if (c === '"') inString = false;
      i++;
      continue;
    }
    if (c === "/" && text[i + 1] === "/") {
      for (; i < text.length && text[i] !== "\n"; i++) out[i] = " ";
      continue;
    }
    if (c === "/" && text[i + 1] === "*") {
      const end = text.indexOf("*/", i + 2);
      const stop = end === -1 ? text.length : end + 2;
      for (; i < stop; i++) if (text[i] !== "\n") out[i] = " ";
      continue;
    }
    if ((c === "}" || c === "]") && last >= 0 && text[last] === ",") out[last] = " ";
    if (c === '"') inString = true;
    if (!/\s/.test(c)) last = i;
    i++;
  }
  return JSON.parse(out.join(""));
}
