import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { memoryStore, type TicketRecord, type TicketStore } from "./store";
import { fileStore } from "./store-file";

let n = 0;
function record(overrides: Partial<TicketRecord> = {}): TicketRecord {
  n++;
  return {
    project: "demo",
    reportId: `report-${n}`,
    ticket: { id: `t${n}`, key: `SNAP-${n}` },
    title: `Ticket ${n}`,
    type: "bug",
    page: "https://recette.acme.test/profil",
    verified: false,
    createdAt: new Date(Date.UTC(2026, 11, 21, 10, 0, n)).toISOString(),
    ...overrides,
  };
}

/** Comportements communs aux deux stores. */
function contract(name: string, create: () => Promise<TicketStore>) {
  describe(name, () => {
    it("retrouve un ticket par projet et identifiant, jamais dans un autre projet", async () => {
      const store = await create();
      const r = record();
      await store.add(r);
      expect(await store.get("demo", r.ticket.id)).toEqual(r);
      expect(await store.get("autre", r.ticket.id)).toBeUndefined();
      expect(await store.get("demo", "inconnu")).toBeUndefined();
    });

    it("tickets d'un testeur : même clé ou même e-mail vérifié, du plus récent, bornés", async () => {
      const store = await create();
      const a1 = record({ reporterKey: "clé-a" });
      const b1 = record({ reporterKey: "clé-b" });
      const a2 = record({ reporterKey: "clé-a" });
      const mail = record({ reporterKey: "clé-c", reporterEmail: "qa@acme.test", verified: true });
      const other = record({ reporterKey: "clé-a", project: "autre" });
      for (const r of [a1, b1, a2, mail, other]) await store.add(r);

      expect(await store.byReporter("demo", { key: "clé-a" }, 20)).toEqual([a2, a1]);
      expect(await store.byReporter("demo", { key: "clé-a", email: "QA@acme.test" }, 20)).toEqual([mail, a2, a1]);
      expect(await store.byReporter("demo", { key: "clé-a" }, 1)).toEqual([a2]);
      expect(await store.byReporter("demo", {}, 20)).toEqual([]);
      expect(await store.byReporter("demo", { key: "clé-z" }, 20)).toEqual([]);
    });

    it("retrouve un ticket par report.id, jamais dans un autre projet", async () => {
      const store = await create();
      const r = record();
      const other = record({ project: "autre", reportId: r.reportId });
      await store.add(r);
      await store.add(other);
      expect(await store.byReport("demo", r.reportId)).toEqual(r);
      expect(await store.byReport("autre", r.reportId)).toEqual(other);
      expect(await store.byReport("demo", "inconnu")).toBeUndefined();
      expect(await store.byReport("ailleurs", r.reportId)).toBeUndefined();
    });

    it("byReport suit un ticket ré-enregistré avec un autre report.id", async () => {
      const store = await create();
      const r = record();
      await store.add(r);
      const moved = { ...r, reportId: "report-renvoye" };
      await store.add(moved);
      expect(await store.byReport("demo", "report-renvoye")).toEqual(moved);
      expect(await store.byReport("demo", r.reportId)).toBeUndefined();
    });

    it("derniers tickets du projet, du plus récent", async () => {
      const store = await create();
      const rs = [record(), record(), record({ project: "autre" }), record()];
      for (const r of rs) await store.add(r);
      expect(await store.recent("demo", 2)).toEqual([rs[3], rs[1]]);
      expect(await store.recent("demo", 0)).toEqual([]);
    });
  });
}

contract("memoryStore", async () => memoryStore());

describe("memoryStore : mémoire bornée", () => {
  it("oublie les plus anciens au-delà de max", async () => {
    const store = memoryStore({ max: 2 });
    const rs = [record(), record(), record()];
    for (const r of rs) await store.add(r);
    expect(await store.get("demo", rs[0]!.ticket.id)).toBeUndefined();
    expect(await store.recent("demo", 10)).toEqual([rs[2], rs[1]]);
    // L'index par report.id oublie avec eux.
    expect(await store.byReport("demo", rs[0]!.reportId)).toBeUndefined();
    expect(await store.byReport("demo", rs[2]!.reportId)).toEqual(rs[2]);
  });

  it("refuse un max absurde", () => {
    expect(() => memoryStore({ max: 0 })).toThrow(/max/);
  });
});

describe("fileStore", () => {
  let dir: string;
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "snapticket-store-"));
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  contract("contrat commun", async () => fileStore(join(dir, `${++n}.jsonl`)));

  it("écrit en JSON Lines, relit au démarrage, crée le dossier et un fichier privé (0600)", async () => {
    const path = join(dir, "sous", "dossier", "tickets.jsonl");
    const store = fileStore(path);
    const rs = [record({ reporterKey: "k" }), record()];
    for (const r of rs) await store.add(r);

    const lines = (await readFile(path, "utf8")).trim().split("\n");
    expect(lines.map((l) => JSON.parse(l))).toEqual(rs);
    if (process.platform !== "win32") expect((await stat(path)).mode & 0o777).toBe(0o600);

    const reloaded = fileStore(path);
    expect(await reloaded.recent("demo", 10)).toEqual([rs[1], rs[0]]);
    expect(await reloaded.byReporter("demo", { key: "k" }, 10)).toEqual([rs[0]]);
    // Après un redémarrage, un renvoi retrouve son ticket.
    expect(await reloaded.byReport("demo", rs[1]!.reportId)).toEqual(rs[1]);
  });

  it("ignore les lignes abîmées ou mal formées au chargement", async () => {
    const path = join(dir, "tickets.jsonl");
    const good = record();
    await writeFile(
      path,
      [JSON.stringify(good), '{"project":"demo","ticket":', JSON.stringify({ project: "demo", ticket: { id: 1 } }), "[]", ""].join("\n"),
    );
    const store = fileStore(path);
    expect(await store.recent("demo", 10)).toEqual([good]);
  });

  it("compacte le fichier au-delà de 2 × max lignes et garde les max plus récents", async () => {
    const path = join(dir, "tickets.jsonl");
    const store = fileStore(path, { max: 3 });
    const rs = Array.from({ length: 7 }, () => record());
    for (const r of rs) await store.add(r);
    const lines = (await readFile(path, "utf8")).trim().split("\n");
    expect(lines.map((l) => JSON.parse(l))).toEqual(rs.slice(-3));
    expect(await fileStore(path, { max: 3 }).recent("demo", 10)).toEqual(rs.slice(-3).reverse());
  });

  it("des ajouts simultanés ne s'entrelacent pas", async () => {
    const path = join(dir, "tickets.jsonl");
    const store = fileStore(path);
    const rs = Array.from({ length: 50 }, () => record({ title: "x".repeat(2000) }));
    await Promise.all(rs.map((r) => store.add(r)));
    const lines = (await readFile(path, "utf8")).trim().split("\n");
    expect(lines).toHaveLength(50);
    for (const line of lines) expect(() => JSON.parse(line)).not.toThrow();
  });

  it("une erreur de lecture (autre qu'un fichier absent) est renvoyée à chaque appel", async () => {
    const store = fileStore(dir); // un dossier, pas un fichier
    await expect(store.recent("demo", 1)).rejects.toThrow();
    await expect(store.add(record())).rejects.toThrow();
  });
});
