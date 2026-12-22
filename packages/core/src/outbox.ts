import { SubmitError } from "./submit";
import type { SnapReport, SubmitResult } from "./types";

// =============================================================================
// File d'envoi hors ligne : un rapport qui n'a pas pu partir (réseau coupé, serveur saturé ou
// redémarré) attend dans IndexedDB et repart plus tard. Le serveur ne crée pas de doublon :
// un renvoi porte le même report.id.
// =============================================================================

const DB_NAME = "snapticket-outbox";
const STORE = "reports";
/** Drapeau posé tant que la file n'est pas vide : sans lui, on n'ouvre pas IndexedDB au démarrage. */
const PENDING_FLAG = "snapticket:outbox";

export const OUTBOX = {
  /** Éléments gardés au plus : au-delà, les plus anciens partent. */
  maxItems: 20,
  /** Âge maximal d'un élément. */
  maxAgeMs: 7 * 24 * 60 * 60 * 1000,
  /** Premier délai avant un nouvel essai, doublé à chaque échec. */
  retryMs: 60_000,
  maxRetryMs: 60 * 60_000,
} as const;

/** Échecs passagers : le même envoi a de bonnes chances de réussir plus tard. */
const RETRY_STATUSES = new Set([429, 502, 503, 504]);

export interface OutboxItem {
  /** report.id */
  id: string;
  endpoint: string;
  project: string;
  report: SnapReport;
  /** Images en octets, dans l'ordre des captures (un Blob dans IndexedDB n'est pas fiable partout). */
  screenshots?: StoredImage[];
  /** Ancien format (une seule capture) : relu tel quel, et renvoyé comme avant. */
  screenshot?: StoredImage;
  queuedAt: number;
  /** Envois déjà tentés : le prochain porte le numéro attempts + 1 (X-Snapticket-Attempt). */
  attempts: number;
  nextAt: number;
  /** Empreinte du compte connecté à la mise en file : un autre ne l'envoie jamais à son nom. */
  owner?: string;
}

export interface StoredImage {
  type: string;
  data: ArrayBuffer;
}

/** Images d'un élément, nouveau format ou ancien (une seule capture). */
export const imagesOf = (item: OutboxItem): Blob[] =>
  (item.screenshots ?? (item.screenshot ? [item.screenshot] : [])).map((image) => new Blob([image.data], { type: image.type }));

export interface OutboxStore {
  all(): Promise<OutboxItem[]>;
  put(item: OutboxItem): Promise<void>;
  delete(id: string): Promise<void>;
}

/** Échec réseau (fetch rejeté), délai dépassé, ou 429 / 502 / 503 / 504. */
export function isRetryable(error: unknown): boolean {
  if (error instanceof SubmitError) return RETRY_STATUSES.has(error.status);
  const name = (error as { name?: unknown } | null)?.name;
  return error instanceof TypeError || name === "TimeoutError" || name === "NetworkError";
}

/**
 * Échec que le testeur peut lever sans refaire son retour : session expirée (401), ou recette réservée aux
 * testeurs identifiés (403). Au renvoi, l'élément attend une prochaine connexion au lieu d'être perdu.
 */
const awaitsIdentity = (error: unknown, item: OutboxItem) =>
  error instanceof SubmitError && (error.status === 401 || (error.status === 403 && !!item.report.review));

/** Délai avant l'essai suivant : 1 min, 2, 4… plafonné à 1 h. */
export function retryDelay(attempts: number): number {
  return Math.min(OUTBOX.retryMs * 2 ** Math.max(0, attempts - 1), OUTBOX.maxRetryMs);
}

/** Ajoute un rapport : retire l'expiré et garde 20 éléments au plus (le même id remplace l'ancien). */
export async function enqueue(store: OutboxStore, item: OutboxItem, now: number): Promise<void> {
  const others = (await store.all()).filter((other) => other.id !== item.id);
  const expired = others.filter((other) => now - other.queuedAt > OUTBOX.maxAgeMs);
  const kept = others.filter((other) => !expired.includes(other)).sort((a, b) => a.queuedAt - b.queuedAt);
  const overflow = kept.slice(0, Math.max(0, kept.length - (OUTBOX.maxItems - 1)));
  for (const old of [...expired, ...overflow]) await store.delete(old.id);
  await store.put(item);
}

export interface FlushOptions {
  endpoint: string;
  project: string;
  now: number;
  /** Renvoie tout, sans attendre le délai de chaque élément (retour du réseau, démarrage). */
  force?: boolean;
  /** Ce compte peut-il envoyer un élément de owner ? Défaut : oui. */
  allowed?: (owner: string | undefined) => boolean;
  send: (item: OutboxItem) => Promise<SubmitResult>;
}

export interface FlushOutcome {
  sent: Array<{ item: OutboxItem; result: SubmitResult }>;
  /** Refusés pour de bon (400, 413…) : retirés de la file. */
  failed: Array<{ item: OutboxItem; error: unknown }>;
  /** Éléments encore en attente, tous endpoints confondus. */
  remaining: number;
}

/** Renvoie les éléments dus de cet endpoint, du plus ancien au plus récent. */
export async function flush(store: OutboxStore, options: FlushOptions): Promise<FlushOutcome> {
  const outcome: FlushOutcome = { sent: [], failed: [], remaining: 0 };
  const items = (await store.all()).sort((a, b) => a.queuedAt - b.queuedAt);
  let offline = false;
  for (const item of items) {
    if (options.now - item.queuedAt > OUTBOX.maxAgeMs) {
      await store.delete(item.id);
      continue;
    }
    const mine = item.endpoint === options.endpoint && item.project === options.project;
    if (offline || !mine || options.allowed?.(item.owner) === false || (!options.force && item.nextAt > options.now)) {
      outcome.remaining++;
      continue;
    }
    try {
      const result = await options.send(item);
      await store.delete(item.id);
      outcome.sent.push({ item, result });
    } catch (error) {
      if ((item.report.review || item.report.duplicateOf) && error instanceof SubmitError && error.status === 404) {
        // Le ticket visé n'est plus là (déplacé, supprimé) : le retour part en ticket normal plutôt que perdu.
        const { review: _review, duplicateOf: _duplicate, ...report } = item.report;
        await store.put({ ...item, report, nextAt: options.now });
        outcome.remaining++;
      } else if (isRetryable(error) || awaitsIdentity(error, item)) {
        const attempts = item.attempts + 1;
        await store.put({ ...item, attempts, nextAt: options.now + retryDelay(attempts) });
        outcome.remaining++;
        // Réseau coupé : inutile d'essayer les suivants maintenant.
        if (!(error instanceof SubmitError)) offline = true;
      } else {
        await store.delete(item.id);
        outcome.failed.push({ item, error });
      }
    }
  }
  return outcome;
}

// -----------------------------------------------------------------------------
// Drapeau « file non vide » (localStorage) : évite d'ouvrir IndexedDB à chaque chargement de page.
// -----------------------------------------------------------------------------

export function hasPending(): boolean {
  try {
    return localStorage.getItem(PENDING_FLAG) === "1";
  } catch {
    return true; // on ne sait pas : on regarde dans la file
  }
}

export function setPending(pending: boolean) {
  try {
    if (pending) localStorage.setItem(PENDING_FLAG, "1");
    else localStorage.removeItem(PENDING_FLAG);
  } catch {
    // Stockage indisponible : la file sera relue au prochain démarrage.
  }
}

// -----------------------------------------------------------------------------
// IndexedDB natif, sans dépendance. Une connexion par opération : la file sert rarement, et une
// connexion gardée ouverte bloquerait une future montée de version dans un autre onglet.
// -----------------------------------------------------------------------------

/** File dans IndexedDB, ou null si le navigateur n'en a pas (navigation privée de certains navigateurs). */
export function idbOutbox(): OutboxStore | null {
  let factory: IDBFactory | undefined;
  try {
    factory = typeof indexedDB === "undefined" ? undefined : indexedDB;
  } catch {
    factory = undefined; // accès refusé (iframe sandboxée, cookies bloqués)
  }
  if (!factory) return null;
  const idb = factory;

  const open = () =>
    new Promise<IDBDatabase>((resolve, reject) => {
      const request = idb.open(DB_NAME, 1);
      request.onupgradeneeded = () => {
        if (!request.result.objectStoreNames.contains(STORE)) request.result.createObjectStore(STORE, { keyPath: "id" });
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error ?? new Error("IndexedDB indisponible"));
      request.onblocked = () => reject(new Error("IndexedDB bloquée"));
    });

  const run = async <T>(mode: IDBTransactionMode, operation: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> => {
    const db = await open();
    try {
      return await new Promise<T>((resolve, reject) => {
        const tx = db.transaction(STORE, mode);
        const request = operation(tx.objectStore(STORE));
        tx.oncomplete = () => resolve(request.result);
        tx.onerror = () => reject(tx.error ?? request.error);
        tx.onabort = () => reject(tx.error ?? new Error("Transaction annulée"));
      });
    } finally {
      db.close();
    }
  };

  return {
    all: async () => {
      const items = await run("readonly", (store) => store.getAll());
      return (Array.isArray(items) ? items : []).filter(isItem);
    },
    put: async (item) => {
      await run("readwrite", (store) => store.put(item));
    },
    delete: async (id) => {
      await run("readwrite", (store) => store.delete(id));
    },
  };
}

/** Un élément écrit par une autre version (ou abîmé) est ignoré, puis expire. */
function isItem(value: unknown): value is OutboxItem {
  const item = value as Partial<OutboxItem> | null;
  return (
    typeof item?.id === "string" &&
    typeof item.endpoint === "string" &&
    typeof item.project === "string" &&
    typeof item.queuedAt === "number" &&
    typeof item.attempts === "number" &&
    typeof item.nextAt === "number" &&
    typeof item.report === "object" &&
    item.report !== null
  );
}

// -----------------------------------------------------------------------------
// Pilotage : renvoi au démarrage, au retour du réseau, puis toutes les 60 s tant que la file n'est pas vide.
// -----------------------------------------------------------------------------

/** Délai avant le premier renvoi au démarrage : la page de l'app passe d'abord. */
const START_DELAY_MS = 2000;

export interface OutboxRunnerOptions {
  endpoint: string;
  project: string;
  /** Envoi réel (en-têtes et clé du testeur réévalués à chaque essai), avec le numéro de l'essai. */
  send: (report: SnapReport, screenshots: Blob[], attempt: number) => Promise<SubmitResult>;
  /** Compte connecté (empreinte), noté sur chaque élément. */
  owner?: () => string | undefined;
  allowed?: (owner: string | undefined) => boolean;
  onSent?: (result: SubmitResult, report: SnapReport) => void;
  onFailed?: (error: unknown, report: SnapReport) => void;
  /** File utilisée. Défaut : IndexedDB. */
  store?: () => OutboxStore | null;
}

export interface OutboxRunner {
  /**
   * Met un rapport en file, après attempts envois manqués. false sans IndexedDB (ou quota dépassé) : l'appelant
   * affiche l'erreur.
   */
  /** waitMs : délai demandé par le serveur avant le prochain essai. */
  add(report: SnapReport, screenshots: Blob[], attempts?: number, waitMs?: number): Promise<boolean>;
  flush(force?: boolean): Promise<void>;
  stop(): void;
}

export function startOutbox(options: OutboxRunnerOptions): OutboxRunner {
  const storeOf = options.store ?? idbOutbox;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let running: Promise<void> | null = null;
  let stopped = false;

  const arm = () => {
    clearTimeout(timer);
    if (!stopped) timer = setTimeout(() => void run(false), OUTBOX.retryMs);
  };

  const run = (force = false): Promise<void> => {
    if (stopped || !hasPending()) return Promise.resolve();
    if (running) return running;
    const store = storeOf();
    if (!store) return Promise.resolve();
    running = (async () => {
      try {
        const outcome = await flush(store, {
          endpoint: options.endpoint,
          project: options.project,
          now: Date.now(),
          force,
          allowed: options.allowed,
          send: (item) => options.send(item.report, imagesOf(item), item.attempts + 1),
        });
        for (const { item, result } of outcome.sent) options.onSent?.(result, item.report);
        for (const { item, error } of outcome.failed) options.onFailed?.(error, item.report);
        if (outcome.remaining) arm();
        else setPending(false);
      } catch {
        arm(); // IndexedDB indisponible un instant : on réessaiera
      } finally {
        running = null;
      }
    })();
    return running;
  };

  const onOnline = () => void run(true);
  window.addEventListener("online", onOnline);
  const start = setTimeout(() => void run(true), START_DELAY_MS);

  return {
    async add(report, screenshots, attempts = 1, waitMs) {
      const store = storeOf();
      if (!store || stopped) return false;
      try {
        const now = Date.now();
        const owner = options.owner?.();
        const images = await Promise.all(screenshots.map(async (image) => ({ type: image.type, data: await image.arrayBuffer() })));
        await enqueue(
          store,
          {
            id: report.id,
            endpoint: options.endpoint,
            project: options.project,
            report,
            ...(images.length && { screenshots: images }),
            queuedAt: now,
            attempts,
            nextAt: now + (waitMs ?? retryDelay(attempts)),
            ...(owner && { owner }),
          },
          now,
        );
        setPending(true);
        arm();
        return true;
      } catch {
        return false;
      }
    },
    flush: run,
    stop() {
      stopped = true;
      clearTimeout(timer);
      clearTimeout(start);
      window.removeEventListener("online", onOnline);
    },
  };
}
