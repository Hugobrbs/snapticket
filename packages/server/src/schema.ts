import { z } from "zod";
import { isPlainObject, jsonBytes, MAX_APP_TARGET_BYTES } from "./app-target";

// Schéma du rapport envoyé par @snapticket/core. Tout ce qui vient du navigateur est borné et nettoyé :
// le rapport est écrit par n'importe qui (le endpoint est public) et finit dans un outil de tickets,
// parfois lu par un agent.

// Caractères de contrôle C0/C1 (sauf saut de ligne et tabulation, gérés à part), DEL, contrôles
// bidirectionnels (U+202A-202E, U+2066-2069) et caractères invisibles (U+200B-200F, U+2028-2029, U+FEFF) :
// ils servent à masquer ou retourner du texte dans un ticket, ou à piéger un terminal (séquences ANSI).
const INVISIBLE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F\u200B-\u200F\u2028-\u202E\u2066-\u2069\uFEFF]/g;

export const clean = (value: string) => value.replace(INVISIBLE, "");

// Les champs de diagnostic sont tronqués plutôt que rejetés : une URL GraphQL trop longue ne doit pas
// faire perdre tout le retour. La taille totale reste bornée par maxBodyBytes.
const cut = (value: string, max: number) => (value.length > max ? `${value.slice(0, max - 1)}…` : value);

/** Une ligne : contrôles retirés, blancs (dont sauts de ligne) réduits à une espace, tronquée. */
const line = (max: number) => z.string().transform((value) => cut(clean(value).replace(/\s+/g, " ").trim(), max));

/** Texte libre sur plusieurs lignes : contrôles retirés, tronqué. */
const multiline = (max: number) => z.string().transform((value) => cut(clean(value).replace(/\r\n?/g, "\n"), max));

/**
 * URL absolue de la page, normalisée (espaces et chevrons encodés). Tout schéma est accepté
 * (capacitor://, app://, file:// pour les apps hybrides) : seul le http(s) devient un lien dans le ticket.
 */
const pageUrl = z
  .string()
  .max(8000)
  .transform((value, ctx) => {
    try {
      return cut(new URL(clean(value)).href, 2000);
    } catch {
      ctx.addIssue({ code: "custom", message: "URL attendue" });
      return z.NEVER;
    }
  });

const isoDate = z.string().max(40).regex(/^\d{4}-\d{2}-\d{2}T[\d:.]+Z?$/, "Date ISO attendue");
const finite = (min: number, max: number) => z.number().min(min).max(max);

const Rect = z.object({
  x: finite(-1e6, 1e6),
  y: finite(-1e6, 1e6),
  width: finite(0, 1e6),
  height: finite(0, 1e6),
});

export const ElementInfoSchema = z.object({
  selector: line(1000),
  tag: z.string().max(60).regex(/^[a-z][a-z0-9-]*$/i, "Balise invalide"),
  text: line(500).optional(),
  source: line(500).optional(),
  testId: line(200).optional(),
  role: line(100).optional(),
  ariaLabel: line(300).optional(),
});

const MAX_METADATA_KEYS = 50;

/** Nombre d'étapes gardées : les dernières, celles qui mènent au retour. */
const MAX_STEPS = 30;

/**
 * Étape de reproduction relevée par le widget (clic, saisie, navigation…). Jamais la valeur d'un champ :
 * le libellé décrit l'élément (« button « Exporter » », « champ « Nom » »), le chemin est déjà masqué.
 */
export const StepSchema = z.object({
  type: z.enum(["click", "input", "change", "submit", "navigate", "key"]),
  label: line(200),
  at: isoDate,
  path: line(500).optional(),
});

const reportType = z.string().max(50).regex(/^[a-z0-9_-]+$/i, "Type invalide");

/** Captures par rapport : défaut de l'option maxScreenshots du handler, et plafond qu'elle ne peut dépasser. */
export const DEFAULT_MAX_CAPTURES = 5;
export const MAX_CAPTURES_LIMIT = 20;

const Scroll = z.object({ x: finite(-1e7, 1e7), y: finite(-1e7, 1e7) });

/**
 * Une capture du retour : une zone, un élément ou une page, éventuellement sur une autre page de l'app
 * (le testeur a navigué entre deux captures). Contexte propre à chaque capture ; l'image, si hasImage,
 * arrive dans une part multipart "screenshot", dans l'ordre des captures qui en ont une.
 */
export const CaptureSchema = z.object({
  kind: z.enum(["element", "area", "page"]),
  element: ElementInfoSchema.optional(),
  /** Rectangle de la capture dans la fenêtre (pixels CSS) : zone dessinée, boîte de l'élément ou fenêtre. */
  area: Rect.optional(),
  /** Défilement de la page au moment de la capture. Avec area, permet de reconstruire selection (capture 1). */
  scroll: Scroll.optional(),
  /** Page au moment de la capture, nettoyée comme page.url (le widget masque les jetons, le serveur normalise). */
  url: pageUrl,
  title: line(500).optional(),
  at: isoDate,
  /** Capture différée de quelques secondes (info-bulle, survol). */
  delayed: z.boolean().optional(),
  /** Légende tapée par le testeur : texte non fiable, une ligne. */
  caption: line(200).optional(),
  annotated: z.boolean().optional(),
  /** false : le testeur a retiré l'image mais garde le contexte ; aucune part "screenshot" pour elle. */
  hasImage: z.boolean(),
});

/** Dictée : durée maximale acceptée (une heure), qui borne aussi les repères des segments. */
const MAX_DICTATION_MS = 3_600_000;
const MAX_TRANSCRIPT = 10_000;
const MAX_SEGMENTS = 200;

/**
 * « Parler et montrer » : le rapport ne porte que du texte, traité comme la description (non fiable, échappé,
 * cité), qu'il ait été reconnu dans le navigateur ou transcrit par le serveur (?action=transcribe).
 */
export const DictationSchema = z.object({
  transcript: multiline(MAX_TRANSCRIPT),
  /** Langue de la reconnaissance (BCP 47, ex. fr-FR). */
  lang: z.string().max(50).regex(/^[A-Za-z0-9-]*$/, "Langue invalide"),
  /**
   * local : reconnaissance sur l'appareil ; cloud : service en ligne du navigateur ; hub : transcrite par le
   * serveur. Déclaré par le widget : un simple libellé dans le ticket, jamais une preuve.
   */
  engine: z.enum(["local", "cloud", "hub"]),
  durationMs: finite(0, MAX_DICTATION_MS),
  /**
   * Transcription découpée dans l'ordre de la parole. Quand des segments portent du texte, le ticket les
   * affiche à la place de transcript, avec un repère « → Capture N » après chaque segment dont capture
   * est défini (index dans report.captures, à partir de 0). Le texte total est borné comme transcript :
   * au-delà, le texte des segments suivants est vidé, leurs repères de capture restent.
   */
  segments: z
    .array(
      z.object({
        atMs: finite(0, MAX_DICTATION_MS),
        text: line(1000),
        capture: z.number().int().min(0).max(MAX_CAPTURES_LIMIT - 1).optional(),
      }),
    )
    .max(MAX_SEGMENTS)
    .transform((segments) => {
      let budget = MAX_TRANSCRIPT;
      return segments.map((segment) => {
        const text = segment.text.slice(0, Math.max(0, budget));
        budget -= text.length;
        return { ...segment, text };
      });
    })
    .optional(),
});

/**
 * Cible choisie par l'app (champ target de son snapticket.config.json) : objet JSON de 8 Ko au plus. Son
 * contenu n'est validé qu'ensuite, par le fournisseur (parseAppTarget), et seulement si le projet l'autorise.
 * L'objet reçu est gardé tel quel (pas recopié) : une clé « __proto__ » reste une clé, refusée plus loin.
 */
export const AppTargetSchema = z.custom<Record<string, unknown>>(
  (value) => isPlainObject(value) && jsonBytes(value) <= MAX_APP_TARGET_BYTES,
  `Objet JSON de ${MAX_APP_TARGET_BYTES / 1024} Ko au plus attendu`,
);

/** Critères d'acceptation jugés par le testeur (cahier de recette) : texte affiché, conforme ou non. */
export const CheckedCriteria = z.array(z.object({ text: line(500), ok: z.boolean() })).max(50);

const ReportObject = z.object({
  version: z.literal(1),
  id: z.uuid(),
  project: z.string().min(1).max(100).regex(/^[\w.-]+$/, "Projet invalide"),
  type: reportType,
  /** Requis, sauf avec une dictée : elle dit tout, et l'agent de l'outil de tickets écrira le titre. */
  title: line(200),
  description: multiline(5000).optional(),
  severity: z.enum(["blocking", "major", "minor"]).optional(),
  page: z.object({ url: pageUrl, title: line(500) }),
  selection: z
    .object({
      kind: z.enum(["area", "element", "page"]),
      rect: Rect,
      scroll: z.object({ x: finite(-1e7, 1e7), y: finite(-1e7, 1e7) }),
      element: ElementInfoSchema.optional(),
    })
    .optional(),
  environment: z.object({
    viewport: z.object({ width: finite(0, 1e5), height: finite(0, 1e5) }),
    screen: z.object({ width: finite(0, 1e5), height: finite(0, 1e5) }),
    devicePixelRatio: finite(0, 16),
    userAgent: line(1000),
    language: z.string().max(50).regex(/^[A-Za-z0-9-]*$/, "Langue invalide"),
    timezone: z.string().max(100).regex(/^[A-Za-z0-9_+\-/]*$/, "Fuseau invalide"),
    colorScheme: z.enum(["light", "dark"]),
    env: line(50).optional(),
    release: line(100).optional(),
  }),
  reporter: z.object({ name: line(120).optional(), email: line(200).optional() }).optional(),
  console: z
    .array(z.object({ level: z.enum(["error", "warn"]), message: multiline(2000), at: isoDate }))
    .max(200)
    .transform((entries) => entries.slice(-50))
    .optional(),
  network: z
    .array(
      z.object({
        method: z.string().max(16).regex(/^[A-Za-z]+$/, "Méthode invalide"),
        url: line(2000),
        status: z.number().int().min(0).max(999),
        durationMs: finite(0, 1e7),
        at: isoDate,
      }),
    )
    .max(200)
    .transform((entries) => entries.slice(-50))
    .optional(),
  metadata: z
    .record(line(100), z.union([line(1000), z.number(), z.boolean(), z.null()]))
    .transform((value) => Object.fromEntries(Object.entries(value).slice(0, MAX_METADATA_KEYS)))
    .optional(),
  steps: z
    .array(StepSchema)
    .max(200)
    .transform((steps) => steps.slice(-MAX_STEPS))
    .optional(),
  dictation: DictationSchema.optional(),
  target: AppTargetSchema.optional(),
  /**
   * Bug constaté en recette sur un ticket existant : le rapport devient un commentaire de ce ticket, au lieu
   * d'en créer un. criteria : critères d'acceptation jugés par le testeur.
   */
  review: z
    .object({
      ticketId: z.string().min(1).max(200),
      criteria: CheckedCriteria.optional(),
    })
    .optional(),
  /** Ticket existant choisi par le testeur : le rapport devient un commentaire, au lieu d'un nouveau ticket. */
  duplicateOf: z.object({ ticketId: z.string().min(1).max(200) }).optional(),
  createdAt: isoDate,
});

type Capture = z.infer<typeof CaptureSchema>;
type Selection = NonNullable<z.infer<typeof ReportObject>["selection"]>;

/**
 * Schéma du rapport, avec au plus maxCaptures captures (option maxScreenshots du handler).
 *
 * Règle de la capture 1 (aucune incohérence possible entre les deux formats) :
 *
 * - captures absent (ancien widget) : rien ne change. La capture 1 est décrite par selection, la page par
 *   page, et le multipart porte 0 ou 1 part "screenshot".
 *
 * - captures présent, même vide : captures fait foi, pour toutes les captures. captures[0] est la capture 1,
 *   et selection n'est plus lue : le serveur la recalcule depuis captures[0] ({ kind, rect: area, scroll,
 *   element }) quand area et scroll y figurent, et la retire sinon. Ce que le widget envoie dans selection
 *   ne sert donc qu'à un serveur plus ancien, qui ignore captures (le widget y recopie captures[0]).
 *   page reste la page du rapport (celle de l'envoi, de la console et des requêtes) ; captures[i].url est
 *   la page de chaque capture, affichée quand elle diffère.
 *
 * Les index de capture cités par la dictée (segments[].capture) doivent exister dans captures.
 */
export function createReportSchema(options: { maxCaptures?: number } = {}) {
  const maxCaptures = options.maxCaptures ?? DEFAULT_MAX_CAPTURES;
  return ReportObject.extend({ captures: z.array(CaptureSchema).max(maxCaptures).optional() })
    .superRefine((report, ctx) => {
      const count = report.captures?.length ?? 0;
      report.dictation?.segments?.forEach((segment, i) => {
        if (segment.capture !== undefined && segment.capture >= count) {
          ctx.addIssue({
            code: "custom",
            path: ["dictation", "segments", i, "capture"],
            message: count ? `Capture inexistante (${count} au plus, à partir de 0)` : "Aucune capture à citer",
          });
        }
      });
    })
    .refine((report) => report.title !== "" || /\S/.test(report.dictation?.transcript ?? ""), {
      message: "Titre requis",
      path: ["title"],
      // Vérifié même si un autre champ est faux : le testeur voit toutes ses erreurs d'un coup.
      when: (payload) => typeof (payload.value as { title?: unknown } | null)?.title === "string",
    })
    .transform((report): typeof report => {
      if (!report.captures) return report;
      const { selection: _ignored, ...rest } = report;
      const selection = selectionOf(report.captures[0]);
      return selection ? { ...rest, selection } : rest;
    });
}

/** selection reconstruite depuis la capture 1, ou absente si elle ne porte pas sa géométrie complète. */
function selectionOf(capture: Capture | undefined): Selection | undefined {
  if (!capture?.area || !capture.scroll) return undefined;
  return {
    kind: capture.kind,
    rect: capture.area,
    scroll: capture.scroll,
    ...(capture.element && { element: capture.element }),
  };
}

export const ReportSchema = createReportSchema();

export type Report = z.infer<typeof ReportSchema>;
export type Step = z.infer<typeof StepSchema>;
export type { Capture };
export type Dictation = z.infer<typeof DictationSchema>;

// -----------------------------------------------------------------------------
// Corps des actions (?action=…) : mêmes règles que le rapport, bornés plus court.
// -----------------------------------------------------------------------------

/** TicketResult.id renvoyé à la création : comparé tel quel aux tickets du store, jamais interprété. */
export const ticketId = z.string().min(1).max(200);

/** Recherche d'un ticket : un numéro, ou des mots de son titre. */
export const searchQuery = line(200).pipe(z.string().min(1));

/** Texte libre non vide (un message fait d'espaces ne vaut rien). */
export const message = (max: number) => multiline(max).pipe(z.string().regex(/\S/, "Message requis"));

/** « Déjà signalé ? » : ce que le widget sait avant l'envoi. */
export const SimilarRequestSchema = z.object({
  type: reportType,
  title: line(200).optional(),
  page: z.object({ url: pageUrl }),
  selector: line(1000).optional(),
  source: line(500).optional(),
});

/** « C'est le même » : le retour devient un commentaire sur le ticket existant. */
export const CommentRequestSchema = z.object({
  ticketId,
  message: message(5000),
  context: z
    .object({
      url: pageUrl.optional(),
      env: line(50).optional(),
      release: line(100).optional(),
      userAgent: line(1000).optional(),
    })
    .optional(),
});

export const ValidateRequestSchema = z.object({ ticketId });

/** « Toujours KO » : message facultatif. */
export const ReopenRequestSchema = z.object({ ticketId, message: message(5000).optional() });

export type SimilarRequest = z.infer<typeof SimilarRequestSchema>;
export type CommentRequest = z.infer<typeof CommentRequestSchema>;
export type ReopenRequest = z.infer<typeof ReopenRequestSchema>;
