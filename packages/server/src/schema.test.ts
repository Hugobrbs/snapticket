import { describe, expect, it } from "vitest";
import { makeReport } from "./fixtures";
import { ReportSchema } from "./schema";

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
