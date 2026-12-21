import { appendFile, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { createRecordIndex, isTicketRecord, type TicketRecord, type TicketStore } from "./store";

// =============================================================================
// @snapticket/server/file-store : store des tickets dans un fichier JSON Lines (Node, Bun, Deno)
// =============================================================================
//
//   import { fileStore } from "@snapticket/server/file-store";
//   createSnapticketHandler({ ..., store: fileStore("/var/lib/snapticket/tickets.jsonl") });
//
// Point d'entrée séparé : node:fs ne doit pas entrer dans le paquet principal (Workers, edge).
// Un seul processus écrit le fichier : pas de verrou entre processus. Le fichier contient des e-mails
// vérifiés et des empreintes de clés : il est créé en lecture-écriture pour son propriétaire seul (0600).

export interface FileStoreOptions {
  /**
   * Nombre d'enregistrements gardés (les plus anciens sont oubliés). Défaut : 20 000.
   * Le fichier, écrit en ajout, est réécrit (compacté) quand il dépasse 2 × max lignes :
   * une réécriture complète à chaque ticket serait trop coûteuse.
   */
  max?: number;
}

export function fileStore(path: string, options: FileStoreOptions = {}): TicketStore {
  const max = options.max ?? 20_000;
  const index = createRecordIndex(max);
  let lines = 0;
  let queue: Promise<unknown> = Promise.resolve();

  const ready = load();
  ready.catch(() => {}); // l'erreur est renvoyée à chaque appel, pas en rejet non géré

  async function load(): Promise<void> {
    let text: string;
    try {
      text = await readFile(path, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        await mkdir(dirname(path), { recursive: true });
        return;
      }
      throw error;
    }
    for (const row of text.split("\n")) {
      if (!row.trim()) continue;
      lines++;
      try {
        const value: unknown = JSON.parse(row);
        if (isTicketRecord(value)) index.add(value);
      } catch {
        // Ligne tronquée (arrêt pendant une écriture) : ignorée, supprimée au prochain compactage.
      }
    }
    if (lines > 2 * max) await compact();
  }

  /** Réécrit le fichier avec les seuls enregistrements gardés, de façon atomique (fichier temporaire + rename). */
  async function compact(): Promise<void> {
    const records = index.values();
    const tmp = `${path}.tmp`;
    await writeFile(tmp, records.map((r) => `${JSON.stringify(r)}\n`).join(""), { mode: 0o600 });
    await rename(tmp, path);
    lines = records.length;
  }

  /** Les écritures passent une par une : jamais deux ajouts entrelacés ni un ajout pendant un compactage. */
  function serial<T>(operation: () => Promise<T>): Promise<T> {
    const run = queue.then(operation, operation);
    queue = run.catch(() => {});
    return run;
  }

  return {
    async add(record: TicketRecord) {
      await ready;
      await serial(async () => {
        // En mémoire d'abord : si le disque refuse l'écriture, le ticket reste visible jusqu'au redémarrage.
        index.add(record);
        await appendFile(path, `${JSON.stringify(record)}\n`, { mode: 0o600 });
        lines++;
        if (lines > 2 * max) await compact();
      });
    },
    async get(project, ticketId) {
      await ready;
      return index.get(project, ticketId);
    },
    async byReport(project, reportId) {
      await ready;
      return index.byReport(project, reportId);
    },
    async byReporter(project, match, limit) {
      await ready;
      return index.byReporter(project, match, limit);
    },
    async recent(project, limit) {
      await ready;
      return index.recent(project, limit);
    },
  };
}

export type { TicketRecord, TicketStore } from "./store";
