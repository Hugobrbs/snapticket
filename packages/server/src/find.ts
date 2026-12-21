// =============================================================================
// Recherche d'un ticket par report.id (findByReport), commune aux fournisseurs
// =============================================================================
//
// Chaque ticket se termine par « <sub>Envoyé avec Snapticket · `<report.id>`</sub> » (markdown.ts) : un
// renvoi du même rapport (file hors ligne du widget, délai dépassé, 504 d'un proxy alors que le ticket a
// été créé) peut ainsi être reconnu par n'importe quelle instance du serveur, même sans store partagé.
//
// Une recherche plein texte renvoie des approximations : le fournisseur VÉRIFIE toujours que le ticket
// trouvé porte l'identifiant exact, en code en ligne. Un texte libre du rapport (titre, description) est
// échappé caractère par caractère par le rendu (« \` », « \- ») : il ne peut pas imiter ce code en ligne.
// Seule une valeur technique rendue en code (métadonnée…) égale à l'UUID le pourrait : il faudrait
// connaître l'identifiant aléatoire d'un autre rapport, et l'effet se limite à renvoyer ce ticket-là.

/** Fenêtre de recherche par défaut : la file hors ligne du widget garde un rapport 7 jours au plus. */
export const FIND_WINDOW_MS = 7 * 24 * 60 * 60_000;

/**
 * report.id est un UUID (schéma) : seule une telle valeur est cherchée. Les requêtes (JQL, recherche GitHub,
 * GraphQL…) ne reçoivent ainsi jamais de guillemet, d'opérateur ni d'espace venus de l'extérieur.
 */
const REPORT_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isReportId(value: string): boolean {
  return REPORT_ID.test(value);
}

/** Début de la fenêtre : since s'il est valide, sinon les 7 derniers jours. */
export function findSince(since?: Date): Date {
  return since instanceof Date && Number.isFinite(since.getTime()) ? since : new Date(Date.now() - FIND_WINDOW_MS);
}

/** Le Markdown (ou le texte) d'un ticket porte-t-il l'identifiant du rapport en code en ligne, comme le pied de page ? */
export function mentionsReport(text: unknown, reportId: string): boolean {
  return typeof text === "string" && text.includes(`\`${reportId}\``);
}
