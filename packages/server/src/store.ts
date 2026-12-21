import { isPlainObject } from "./app-target";
import type { TicketResult } from "./types";

// =============================================================================
// Store des tickets créés
// =============================================================================
//
// Le serveur se souvient des tickets qu'il a créés : « Mes retours » (tickets d'un testeur), doublons
// (« Déjà signalé ? »), commentaires et validation. Seul ce qui sert à ces usages est gardé : jamais la
// description, la console ni la capture, et jamais la clé du testeur en clair (son SHA-256 seulement).
//
// memoryStore : par défaut, perdu au redémarrage, propre à chaque instance (serverless : une instance
// ne voit pas les tickets d'une autre). fileStore (@snapticket/server/file-store) : fichier JSON Lines,
// pour un serveur Node à un seul processus. Pour le reste, implémentez TicketStore (Redis, SQL, KV…).

export interface TicketRecord {
  /** Clé du projet (ProjectConfig). */
  project: string;
  /** report.id : un renvoi du même rapport ne crée pas un second enregistrement. */
  reportId: string;
  ticket: TicketResult;
  title: string;
  type: string;
  /** Origine + chemin de la page, sans query ni fragment (sauf route de type « #/… »). */
  page: string;
  selector?: string;
  source?: string;
  /** SHA-256 (base64url) de l'en-tête X-Snapticket-Key envoyé à la création. */
  reporterKey?: string;
  /** E-mail de l'auteur, en minuscules, seulement s'il est vérifié par le serveur. */
  reporterEmail?: string;
  verified: boolean;
  /**
   * Part de la cible choisie par l'app à la création (report.target, déjà validée par le fournisseur).
   * Les actions sur le ticket (statut, validation, réouverture, commentaire, doublons) la réappliquent sur
   * la cible actuelle du projet. Absente : la cible du projet seule (anciens enregistrements compris).
   */
  appTarget?: Record<string, unknown>;
  /** Date de création côté serveur (ISO). */
  createdAt: string;
}

export interface TicketStore {
  add(record: TicketRecord): Promise<void>;
  get(project: string, ticketId: string): Promise<TicketRecord | undefined>;
  /**
   * Ticket déjà créé pour ce rapport (report.id) : anti-doublon d'un renvoi. Avec un store partagé
   * (Redis, SQL…), il couvre aussi un renvoi arrivé sur une autre instance ou après un redémarrage.
   */
  byReport(project: string, reportId: string): Promise<TicketRecord | undefined>;
  /** Tickets d'un testeur (même clé, ou même e-mail vérifié), du plus récent au plus ancien. */
  byReporter(project: string, match: { key?: string; email?: string }, limit: number): Promise<TicketRecord[]>;
  /** Derniers tickets du projet, du plus récent au plus ancien. */
  recent(project: string, limit: number): Promise<TicketRecord[]>;
}

export interface MemoryStoreOptions {
  /** Nombre d'enregistrements gardés, tous projets confondus (les plus anciens sont oubliés). Défaut : 5000. */
  max?: number;
}

export function memoryStore(options: MemoryStoreOptions = {}): TicketStore {
  const index = createRecordIndex(options.max ?? 5000);
  return {
    async add(record) {
      index.add(record);
    },
    async get(project, ticketId) {
      return index.get(project, ticketId);
    },
    async byReport(project, reportId) {
      return index.byReport(project, reportId);
    },
    async byReporter(project, match, limit) {
      return index.byReporter(project, match, limit);
    },
    async recent(project, limit) {
      return index.recent(project, limit);
    },
  };
}

// -----------------------------------------------------------------------------
// Index en mémoire, partagé par memoryStore et fileStore
// -----------------------------------------------------------------------------

/** @internal */
export function createRecordIndex(max: number) {
  if (!Number.isInteger(max) || max < 1) throw new Error("[snapticket] store : max doit être un entier positif");
  // Map : ordre d'insertion = ordre chronologique ; un ticket ré-enregistré repasse en dernier.
  const records = new Map<string, TicketRecord>();
  // Index secondaire projet + report.id → clé de l'enregistrement : byReport en temps constant.
  const reports = new Map<string, string>();
  const id = (project: string, ticketId: string) => `${project}\u0000${ticketId}`;

  /** Retire l'entrée report.id d'un enregistrement qui s'en va, si elle pointe encore sur lui. */
  function forgetReport(record: TicketRecord, key: string) {
    const reportKey = id(record.project, record.reportId);
    if (reports.get(reportKey) === key) reports.delete(reportKey);
  }

  function* newestFirst(project: string): Generator<TicketRecord> {
    const all = [...records.values()];
    for (let i = all.length - 1; i >= 0; i--) if (all[i]!.project === project) yield all[i]!;
  }

  function take(source: Iterable<TicketRecord>, limit: number, keep: (r: TicketRecord) => boolean = () => true) {
    const out: TicketRecord[] = [];
    if (limit <= 0) return out;
    for (const record of source) {
      if (!keep(record)) continue;
      out.push(record);
      if (out.length >= limit) break;
    }
    return out;
  }

  return {
    add(record: TicketRecord) {
      const key = id(record.project, record.ticket.id);
      const previous = records.get(key);
      if (previous) forgetReport(previous, key);
      records.delete(key);
      records.set(key, record);
      reports.set(id(record.project, record.reportId), key);
      for (const [oldest, evicted] of records) {
        if (records.size <= max) break;
        records.delete(oldest);
        forgetReport(evicted, oldest);
      }
    },
    get(project: string, ticketId: string) {
      return records.get(id(project, ticketId));
    },
    byReport(project: string, reportId: string) {
      const key = reports.get(id(project, reportId));
      return key === undefined ? undefined : records.get(key);
    },
    byReporter(project: string, match: { key?: string; email?: string }, limit: number) {
      const email = match.email?.trim().toLowerCase();
      if (!match.key && !email) return [];
      return take(
        newestFirst(project),
        limit,
        (r) => (!!match.key && r.reporterKey === match.key) || (!!email && r.reporterEmail === email),
      );
    },
    recent(project: string, limit: number) {
      return take(newestFirst(project), limit);
    },
    values() {
      return [...records.values()];
    },
    get size() {
      return records.size;
    },
  };
}

/** Vérifie la forme d'un enregistrement relu (fichier, base) : une ligne abîmée est ignorée, pas fatale. */
export function isTicketRecord(value: unknown): value is TicketRecord {
  if (!value || typeof value !== "object") return false;
  const r = value as Record<string, unknown>;
  const str = (v: unknown) => typeof v === "string";
  const optStr = (v: unknown) => v === undefined || typeof v === "string";
  const ticket = r.ticket as Record<string, unknown> | null | undefined;
  return (
    str(r.project) &&
    str(r.reportId) &&
    !!ticket &&
    typeof ticket === "object" &&
    str(ticket.id) &&
    optStr(ticket.key) &&
    optStr(ticket.url) &&
    str(r.title) &&
    str(r.type) &&
    str(r.page) &&
    optStr(r.selector) &&
    optStr(r.source) &&
    optStr(r.reporterKey) &&
    optStr(r.reporterEmail) &&
    typeof r.verified === "boolean" &&
    (r.appTarget === undefined || isPlainObject(r.appTarget)) &&
    str(r.createdAt)
  );
}
