import { describe, expect, it } from "vitest";
import { makeReport } from "./fixtures";
import { CommentRequestSchema, ReopenRequestSchema, ReportSchema, SimilarRequestSchema } from "./schema";

describe("ReportSchema", () => {
  it("retire les caractères de contrôle, bidirectionnels et invisibles", () => {
    const report = ReportSchema.parse(
      makeReport({ title: "Bouton\u202E\u0007 cassé\u200B\u001b[31m", description: "a\u2066b\r\nc\u0000" }),
    );
    expect(report.title).toBe("Bouton cassé[31m");
    expect(report.description).toBe("ab\nc");
  });

  it("une ligne reste sur une ligne", () => {
    const report = ReportSchema.parse(makeReport({ environment: { ...makeReport().environment, env: "prod\n### Faux titre" } }));
    expect(report.environment.env).toBe("prod ### Faux titre");
  });

  it("tronque les diagnostics trop longs au lieu de rejeter le rapport", () => {
    const long = `/graphql?query=${"x".repeat(5000)}`;
    const report = ReportSchema.parse(
      makeReport({ network: [{ method: "GET", url: long, status: 500, durationMs: 1, at: "2026-01-01T10:00:00.000Z" }] }),
    );
    expect(report.network![0]!.url.length).toBe(2000);
  });

  it("normalise l'URL de la page et accepte les apps hybrides", () => {
    expect(ReportSchema.parse(makeReport({ page: { url: "https://a.test/a b<c>", title: "" } })).page.url).toBe(
      "https://a.test/a%20b%3Cc%3E",
    );
    expect(ReportSchema.parse(makeReport({ page: { url: "capacitor://localhost/", title: "" } })).page.url).toBe(
      "capacitor://localhost/",
    );
    expect(ReportSchema.safeParse(makeReport({ page: { url: "pas une url", title: "" } })).success).toBe(false);
  });

  it("refuse méthode, langue et fuseau farfelus ; garde 50 métadonnées", () => {
    const base = makeReport();
    const bad = (patch: object) => ReportSchema.safeParse({ ...base, ...patch }).success;
    expect(bad({ environment: { ...base.environment, language: "fr`) [x](y" } })).toBe(false);
    expect(bad({ environment: { ...base.environment, timezone: "Europe/Paris\n# x" } })).toBe(false);
    expect(bad({ network: [{ method: "GET |", url: "/", status: 1, durationMs: 1, at: "2026-01-01T10:00:00.000Z" }] })).toBe(false);
    const metadata = Object.fromEntries(Array.from({ length: 80 }, (_, i) => [`k${i}`, i]));
    expect(Object.keys(ReportSchema.parse({ ...base, metadata }).metadata!)).toHaveLength(50);
  });
});

describe("steps", () => {
  const step = (i: number) => ({ type: "click" as const, label: `button « ${i} »`, at: "2026-12-21T10:02:03.000Z", path: "/factures" });

  it("garde les 30 dernières étapes et refuse au-delà de 200", () => {
    const steps = Array.from({ length: 45 }, (_, i) => step(i));
    const report = ReportSchema.parse(makeReport({ steps }));
    expect(report.steps).toHaveLength(30);
    expect(report.steps![0]!.label).toBe("button « 15 »");
    expect(ReportSchema.safeParse(makeReport({ steps: Array.from({ length: 201 }, (_, i) => step(i)) })).success).toBe(false);
  });

  it("nettoie et borne libellé et chemin ; refuse un type ou une date inventés", () => {
    const report = ReportSchema.parse(
      makeReport({ steps: [{ type: "input", label: `champ\u202E « Nom »\n### x${"a".repeat(300)}`, at: "2026-12-21T10:00:00Z", path: "/p".repeat(400) }] }),
    );
    const [s] = report.steps!;
    expect(s!.label.startsWith("champ « Nom » ### x")).toBe(true);
    expect(s!.label).toHaveLength(200);
    expect(s!.path).toHaveLength(500);
    const bad = (patch: object) => ReportSchema.safeParse(makeReport({ steps: [{ ...step(1), ...patch }] as never })).success;
    expect(bad({ type: "eval" })).toBe(false);
    expect(bad({ at: "hier" })).toBe(false);
    expect(bad({ label: 42 })).toBe(false);
  });
});

describe("corps des actions", () => {
  it("similar : URL normalisée, type contrôlé, champs inconnus ignorés", () => {
    const parsed = SimilarRequestSchema.parse({ type: "bug", page: { url: "https://a.test/a b" }, extra: "x" });
    expect(parsed).toEqual({ type: "bug", page: { url: "https://a.test/a%20b" } });
    expect(SimilarRequestSchema.safeParse({ type: "bug |", page: { url: "https://a.test/" } }).success).toBe(false);
    expect(SimilarRequestSchema.safeParse({ type: "bug", page: { url: "pas une url" } }).success).toBe(false);
  });

  it("comment : message non vide et nettoyé, contexte borné", () => {
    const parsed = CommentRequestSchema.parse({
      ticketId: "iss-1",
      message: "Toujours\u200B là\r\nencore",
      context: { url: "https://a.test/x", env: "recette\n# titre", userAgent: "UA" },
    });
    expect(parsed.message).toBe("Toujours là\nencore");
    expect(parsed.context?.env).toBe("recette # titre");
    expect(CommentRequestSchema.safeParse({ ticketId: "iss-1", message: "  \n " }).success).toBe(false);
    expect(CommentRequestSchema.safeParse({ ticketId: "", message: "x" }).success).toBe(false);
    expect(CommentRequestSchema.safeParse({ ticketId: "x".repeat(201), message: "x" }).success).toBe(false);
  });

  it("reopen : message facultatif", () => {
    expect(ReopenRequestSchema.parse({ ticketId: "1" })).toEqual({ ticketId: "1" });
    expect(ReopenRequestSchema.safeParse({ ticketId: 1 }).success).toBe(false);
  });
});
