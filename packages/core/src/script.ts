import { loadConfig, mergeOptions } from "./config";
import { init } from "./init";
import type { DictationOptions, Locale, Position, SnapticketInstance, SnapticketOptions } from "./types";

// Initialisation par les attributs de la balise <script> du script autonome (global.ts) :
//
//   <script src="https://snapticket.example.com/snapticket.js"
//           data-endpoint="https://snapticket.example.com/v1/reports"
//           data-project="mon-app" data-env="recette" defer></script>
//
//   data-config="/snapticket.config.json" : réglages versionnés dans le code de l'app (voir config.ts),
//   à la place de data-project ou en plus ; les data-* l'emportent.
//
//   Autres attributs : data-release, data-locale, data-position, data-accent, data-theme, data-offset ("x,y"),
//   data-hotkey, data-credentials, data-capture-delay (secondes), data-max-captures (1 à 20), data-dictation="false"
//   (sans dictée), data-dictation-cloud="true" (service en ligne du navigateur permis), data-dictation-lang (fr-FR),
//   data-nonce (CSP ; défaut : le nonce de la balise script elle-même).

/** data-offset="100,36" → { x: 100, y: 36 } */
const parseOffset = (value: string) => {
  const [x, y] = value.split(",").map((part) => Number.parseInt(part, 10));
  return { ...(Number.isFinite(x) && { x }), ...(Number.isFinite(y) && { y }) };
};

const ENGINES = ["auto", "hub", "browser"] as const;

/** data-dictation="false" : pas de dictée ; sinon ses réglages, s'il y en a. */
function parseDictation(data: DOMStringMap): SnapticketOptions["dictation"] | undefined {
  if (data.dictation === "false") return false;
  const engine = ENGINES.find((name) => name === data.dictationEngine);
  const options: DictationOptions = {
    ...(data.dictationCloud === "true" && { cloud: true }),
    ...(data.dictationLang && { lang: data.dictationLang }),
    ...(engine && { engine }),
  };
  return Object.keys(options).length ? options : undefined;
}

const isTheme = (value?: string): value is NonNullable<SnapticketOptions["theme"]> =>
  value === "light" || value === "dark" || value === "auto";

/** Options écrites en attributs data-* sur la balise. */
export function scriptOptions(script: HTMLScriptElement): Partial<SnapticketOptions> {
  const data = script.dataset;
  const dictation = parseDictation(data);
  return {
    ...(data.endpoint && { endpoint: data.endpoint }),
    ...(data.project && { project: data.project }),
    ...(data.env && { env: data.env }),
    ...(data.release && { release: data.release }),
    ...(data.locale && { locale: data.locale as Locale }),
    ...(data.position && { position: data.position as Position }),
    ...(data.accent && { accentColor: data.accent }),
    ...(isTheme(data.theme) && { theme: data.theme }),
    ...(data.offset && { offset: parseOffset(data.offset) }),
    ...(data.hotkey && { hotkey: data.hotkey === "false" ? (false as const) : data.hotkey }),
    ...(data.credentials && { credentials: data.credentials as RequestCredentials }),
    ...(data.captureDelay && { captureDelay: Number(data.captureDelay) }),
    ...(data.maxCaptures && { maxCaptures: Number(data.maxCaptures) }),
    ...(dictation !== undefined && { dictation }),
    ...((data.nonce || script.nonce) && { nonce: data.nonce || script.nonce }),
  };
}

/**
 * Monte le widget d'après la balise : data-endpoint, et data-project ou data-config. Avec data-config, le
 * fichier est lu d'abord. Ne lève jamais : une erreur (réseau, JSON invalide, autre origine) laisse la page
 * sans widget, avec un message dans la console. Sans data-endpoint, rien : l'app appellera init().
 */
export async function autoInit(script: HTMLScriptElement | null | undefined): Promise<SnapticketInstance | null> {
  const data = script?.dataset;
  if (!script || !data?.endpoint) {
    if (data?.config) console.error("[snapticket] data-config demande aussi data-endpoint : widget non chargé");
    return null;
  }
  if (!data.project && !data.config) return null;
  try {
    const attributes = scriptOptions(script);
    const options = data.config ? mergeOptions(await loadConfig(data.config), attributes) : attributes;
    if (document.readyState === "loading") {
      await new Promise((resolve) => document.addEventListener("DOMContentLoaded", resolve, { once: true }));
    }
    return init(options as SnapticketOptions);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    console.error(`[snapticket] ${data.config ? `config « ${data.config} » : ` : ""}${reason}. Widget non chargé.`);
    return null;
  }
}
