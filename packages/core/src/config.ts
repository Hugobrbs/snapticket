import type { SnapticketOptions } from "./types";

// =============================================================================
// snapticket.config.json : la config du widget, versionnée dans le code de l'app
// =============================================================================
//
//   <script src="https://snapticket.example.com/snapticket.js"
//           data-endpoint="https://snapticket.example.com/v1/reports"
//           data-config="/snapticket.config.json" defer></script>
//
// Même forme que les options de init(), sans les fonctions. Restent dans le code ou l'environnement de
// l'app : l'endpoint (avec credentials et headers), l'activation, l'utilisateur et le nonce CSP.
// Le fichier n'est lu que sur l'origine de la page : un fichier d'un autre site pourrait choisir la cible
// des tickets à la place de l'app. Les attributs data-* l'emportent sur le fichier.

/** Options que le fichier peut porter. */
export type FileOptions = Partial<
  Omit<
    SnapticketOptions,
    "endpoint" | "user" | "headers" | "credentials" | "nonce" | "metadata" | "beforeSend" | "onSubmitted" | "onError"
  >
>;

type Check = (value: unknown) => boolean;

const isObject = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);
const str: Check = (value) => typeof value === "string";
const bool: Check = (value) => typeof value === "boolean";
const num: Check = (value) => typeof value === "number" && Number.isFinite(value);
const oneOf =
  (...values: unknown[]): Check =>
  (value) =>
    values.includes(value);
const each =
  (check: Check): Check =>
  (value) =>
    (Array.isArray(value) ? value : isObject(value) ? Object.values(value) : null)?.every(check) ?? false;

/**
 * Clés du fichier et vérification sommaire de leur type (le widget borne ensuite les valeurs, le serveur
 * valide la cible). Alignées sur snapticket.schema.json : un test y veille.
 */
export const FILE_OPTIONS: Record<keyof FileOptions, Check> = {
  project: str,
  env: str,
  release: str,
  locale: oneOf("fr", "en"),
  position: oneOf("bottom-right", "bottom-left", "top-right", "top-left"),
  offset: (value) => isObject(value) && each(num)(value),
  accentColor: str,
  theme: oneOf("light", "dark", "auto"),
  cssVars: (value) => isObject(value) && each(str)(value),
  zIndex: num,
  launcher: bool,
  movable: bool,
  hotkey: (value) => str(value) || value === false,
  askReporter: bool,
  types: (value) => Array.isArray(value) && each((type) => isObject(type) && str(type.id))(value),
  screenshot: bool,
  console: bool,
  network: bool,
  steps: bool,
  captureDelay: num,
  maxCaptures: num,
  review: bool,
  dictation: (value) => value === false || isObject(value),
  mask: (value) => Array.isArray(value) && each(str)(value),
  target: isObject,
};

/** Options du code de l'app : présentes dans le fichier, elles sont ignorées. */
const CODE_ONLY = new Set(["endpoint", "user", "headers", "credentials", "nonce"]);

/**
 * Contenu du fichier, vérifié sommairement. Lève une erreur pour une valeur du mauvais type ; ignore
 * "$schema", et signale dans la console une clé inconnue ou réservée au code de l'app.
 */
export function readConfig(json: unknown): FileOptions {
  if (!isObject(json)) throw new Error("un objet JSON est attendu");
  const options: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(json)) {
    if (key === "$schema") continue;
    if (!Object.hasOwn(FILE_OPTIONS, key)) {
      console.warn(`[snapticket] config : « ${key} » ignorée (${CODE_ONLY.has(key) ? "elle reste dans le code de l'app" : "option inconnue"})`);
      continue;
    }
    if (!FILE_OPTIONS[key as keyof FileOptions](value)) throw new Error(`valeur invalide pour « ${key} »`);
    options[key] = value;
  }
  return options as FileOptions;
}

/** Télécharge et lit le fichier, sur l'origine de la page seulement (redirections comprises). */
export async function loadConfig(path: string): Promise<FileOptions> {
  const url = new URL(path, location.href);
  if (url.origin !== location.origin) {
    throw new Error(`${url.origin} n'est pas l'origine de la page : le fichier doit être servi par l'app`);
  }
  // mode same-origin : une redirection vers un autre site échoue aussi.
  const res = await fetch(url.href, { mode: "same-origin", credentials: "same-origin", cache: "no-cache" });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  let json: unknown;
  try {
    json = await res.json();
  } catch {
    throw new Error("JSON invalide");
  }
  return readConfig(json);
}

/** Le fichier, puis les attributs data-*, qui l'emportent ; dictation et offset fusionnés champ par champ. */
export function mergeOptions<T extends Partial<SnapticketOptions>>(file: FileOptions, attributes: T): FileOptions & T {
  const options: Record<string, unknown> = { ...file, ...attributes };
  for (const key of ["dictation", "offset"] as const) {
    const base = file[key];
    const over = attributes[key];
    if (isObject(base) && isObject(over)) options[key] = { ...base, ...over };
  }
  return options as FileOptions & T;
}
