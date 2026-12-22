import { z } from "zod";

// =============================================================================
// Cible choisie par l'app (report.target, champ target de son snapticket.config.json)
// =============================================================================
//
// Le hub est configuré une fois pour toute l'organisation. Chaque app peut préciser, dans un fichier
// versionné avec son code, où et comment ses tickets sont créés : projet Multica, colonne et labels par
// type de retour… Ce choix voyage dans le rapport : il est écrit par le navigateur, donc forgeable par
// quiconque joint le serveur depuis une origine permise. Trois verrous :
//
//   1. le projet l'autorise (ProjectConfig.appTarget), éventuellement limité à une liste de projectId ;
//   2. le fournisseur déclare ce qu'une app peut choisir (Provider.parseAppTarget), en liste blanche
//      stricte : jamais ce qui relâche la sécurité (allowUnverifiedAgent, allowPublicScreenshots,
//      assignees) et, hors Multica, jamais la destination (dépôt, projet, équipe) ;
//   3. dictationBrief, texte de confiance placé avant l'avertissement anti-injection, ne vient jamais de
//      l'app (refusé ici, quel que soit le fournisseur).
//
// La cible effective est celle du projet, précisée par celle de l'app (mergeTargets). Le ticket garde la
// part de l'app (TicketRecord.appTarget) : « Mes retours », validation, réouverture, commentaires et
// doublons la réappliquent sur la cible actuelle du projet (voir targetOf dans actions.ts).

/** Taille maximale de report.target, une fois sérialisé (octets UTF-8). */
export const MAX_APP_TARGET_BYTES = 8 * 1024;
/** Types de retour réglables par l'app (routing, labels par type…). */
export const MAX_APP_TYPES = 20;
/** Labels par type de retour. */
export const MAX_APP_LABELS = 10;

/**
 * Champs que l'app ne choisit jamais, quel que soit le fournisseur (même un fournisseur tiers trop
 * permissif) : la consigne de confiance de l'agent et la levée de la règle « auteur vérifié ».
 */
const RESERVED = ["dictationBrief", "allowUnverifiedAgent", "allowUnverifiedReview"] as const;

/** Clé d'un réglage par type : un identifiant de type de retour du widget, en minuscules. */
const TYPE_KEY = /^[a-z0-9_-]{1,50}$/;

/** Caractères de contrôle, bidirectionnels et invisibles : refusés dans tout texte choisi par l'app. */
const HIDDEN = /[\u0000-\u001F\u007F-\u009F\u200B-\u200F\u2028-\u202E\u2066-\u2069\uFEFF]/;

/** Texte court choisi par l'app : une ligne visible, sans blanc autour. */
export const appText = (max: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(max)
    .refine((value) => !HIDDEN.test(value), "Caractère de contrôle ou invisible");

/** Nom de label : 50 caractères, sans virgule (GitLab sépare les labels par des virgules). */
export const appLabel = appText(50).refine((value) => !value.includes(","), "Virgule interdite dans un label");

/** Liste de labels d'un type de retour. */
export const appLabels = z.array(appLabel).max(MAX_APP_LABELS);

/** Réglage par type de retour ({ "bug": …, "idea": … }), 20 types au plus. */
export function byType<T extends z.ZodType>(value: T) {
  return z
    .record(z.string().regex(TYPE_KEY, "Type de retour invalide (a-z, 0-9, - et _, 50 au plus)"), value)
    .refine((record) => Object.keys(record).length <= MAX_APP_TYPES, `${MAX_APP_TYPES} types de retour au plus`);
}

/** Libellé des tickets dictés choisi par l'app : comme ProjectConfig.dictationLabel. */
export const AppDictationLabel = z.union([z.literal(false), appLabel]);

/** Objet JSON simple (pas un tableau, pas une instance de classe). */
export function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

/** Taille d'une valeur JSON sérialisée, en octets UTF-8 (Infinity si elle ne se sérialise pas). */
export function jsonBytes(value: unknown): number {
  try {
    return new TextEncoder().encode(JSON.stringify(value)).byteLength;
  } catch {
    return Infinity;
  }
}

/**
 * Cible du projet précisée par celle de l'app. Les objets sont fusionnés clé par clé, à toute profondeur :
 * routing type par type puis champ par champ, labels type par type. Les champs de l'app l'emportent ; un
 * tableau ou une valeur simple de l'app remplace celle du projet (labels: [] retire les labels du type).
 * Ni la cible du projet ni celle de l'app ne sont modifiées.
 */
export function mergeTargets<T>(base: T, app: unknown): T {
  return merge(base, app) as T;
}

function merge(base: unknown, over: unknown): unknown {
  if (over === undefined) return base;
  if (!isPlainObject(base) || !isPlainObject(over)) return over;
  const keys = new Set([...Object.keys(base), ...Object.keys(over)]);
  // Object.fromEntries crée des propriétés propres : une clé « __proto__ » ne touche jamais au prototype.
  return Object.fromEntries([...keys].map((key) => [key, Object.hasOwn(over, key) ? merge(base[key], over[key]) : base[key]]));
}

/** Limites de ce qu'une app peut choisir (ProjectConfig.appTarget). */
export interface AppTargetLimits {
  /** Projets qu'elle peut viser. Absent : tous ceux que le jeton voit. */
  projectIds?: string[];
  /** Colonnes dont elle peut montrer les tickets (cahier de recette). Absent : seulement celle du projet. */
  reviewStatuses?: string[];
}

/** Choix de l'app, validé : part de la cible (pour le fournisseur) et libellé des tickets dictés. */
export interface AppChoice<TTarget> {
  target: Partial<TTarget>;
  dictationLabel?: string | false;
}

export type AppTargetResult<TTarget> =
  | ({ ok: true } & AppChoice<TTarget>)
  | { ok: false; error: "Target not allowed" | "Invalid target"; details?: string[] };

/**
 * Lit report.target pour un projet : refus si le projet ne l'autorise pas ou si le fournisseur ne déclare
 * pas parseAppTarget (« Target not allowed »), refus d'un champ réservé, inconnu ou invalide (« Invalid
 * target », avec le détail), refus d'un projectId hors de appTarget.projectIds (« Target not allowed »).
 */
export function readAppTarget<TTarget>(
  raw: Record<string, unknown>,
  allowed: boolean | AppTargetLimits | undefined,
  parse: ((raw: unknown) => Partial<TTarget>) | undefined,
): AppTargetResult<TTarget> {
  if (!allowed || !parse) return { ok: false, error: "Target not allowed" };

  const reserved = RESERVED.filter((key) => Object.hasOwn(raw, key));
  if (reserved.length) {
    return { ok: false, error: "Invalid target", details: reserved.map((key) => `${key} : réservé à la config du serveur`) };
  }

  // Le libellé des tickets dictés est commun à tous les outils : lu ici, le fournisseur ne le voit pas.
  const { dictationLabel: rawLabel, ...rest } = raw;
  let dictationLabel: string | false | undefined;
  if (rawLabel !== undefined) {
    const label = AppDictationLabel.safeParse(rawLabel);
    if (!label.success) return { ok: false, error: "Invalid target", details: issues(label.error, "dictationLabel") };
    dictationLabel = label.data;
  }

  let target: Partial<TTarget>;
  try {
    target = parse(rest);
  } catch (error) {
    return { ok: false, error: "Invalid target", ...(error instanceof z.ZodError && { details: issues(error) }) };
  }
  if (!isPlainObject(target)) return { ok: false, error: "Invalid target" };

  if (typeof allowed === "object" && allowed.projectIds && Object.hasOwn(target, "projectId")) {
    const wanted = String((target as { projectId?: unknown }).projectId).toLowerCase();
    if (!allowed.projectIds.some((id) => id.toLowerCase() === wanted)) return { ok: false, error: "Target not allowed" };
  }
  return { ok: true, target, ...(dictationLabel !== undefined && { dictationLabel }) };
}

/** Erreurs de validation lisibles, bornées : « routing.bug.status : Invalid option… ». */
function issues(error: z.ZodError, prefix?: string): string[] {
  return error.issues.slice(0, 10).map((issue) => {
    const path = [prefix, ...issue.path.map(String)].filter(Boolean).join(".") || "target";
    return `${path} : ${issue.message}`.slice(0, 300);
  });
}

/** Vérifie ProjectConfig.appTarget au démarrage (il vient du code ou d'un fichier de config). */
export function checkAppTargetOption(name: string, allowed: unknown, providerName: string, canParse: boolean): void {
  if (allowed === undefined || allowed === false) return;
  const valid =
    allowed === true ||
    (isPlainObject(allowed) &&
      Object.keys(allowed).every((key) => key === "projectIds" || key === "reviewStatuses") &&
      Object.values(allowed).every(
        (list) => list === undefined || (Array.isArray(list) && list.every((id) => typeof id === "string" && id.length > 0)),
      ));
  if (!valid) throw new Error(`[snapticket] projects.${name}.appTarget : true, false ou { projectIds: ["…"], reviewStatuses: ["…"] }`);
  if (!canParse) {
    throw new Error(`[snapticket] projects.${name}.appTarget : le fournisseur ${providerName} ne laisse pas les apps choisir la cible (parseAppTarget)`);
  }
}
