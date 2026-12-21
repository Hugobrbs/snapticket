import { describe, expect, it } from "vitest";
import { makeCapture, makeReport } from "./fixtures";
import { CommentRequestSchema, createReportSchema, ReopenRequestSchema, ReportSchema, SimilarRequestSchema } from "./schema";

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

describe("captures", () => {
  const dictation = { transcript: "Le bouton déborde", lang: "fr-FR", engine: "local" as const, durationMs: 4200 };

  it("ancien format (sans captures) : selection gardée telle quelle", () => {
    const report = ReportSchema.parse(makeReport());
    expect(report.captures).toBeUndefined();
    expect(report.selection).toEqual(makeReport().selection);
  });

  it("captures[0] fait foi : selection recalculée depuis elle, celle envoyée est ignorée", () => {
    const first = makeCapture({ kind: "area", area: { x: 1, y: 2, width: 3, height: 4 }, scroll: { x: 0, y: 9 }, element: undefined });
    const report = ReportSchema.parse(makeReport({ captures: [first, makeCapture({ kind: "page" })] }));
    expect(report.selection).toEqual({ kind: "area", rect: { x: 1, y: 2, width: 3, height: 4 }, scroll: { x: 0, y: 9 } });
    expect(report.captures).toHaveLength(2);
  });

  it("sans géométrie complète dans captures[0], ou avec captures vide, selection est retirée", () => {
    expect(ReportSchema.parse(makeReport({ captures: [makeCapture({ scroll: undefined })] })).selection).toBeUndefined();
    expect(ReportSchema.parse(makeReport({ captures: [makeCapture({ area: undefined })] })).selection).toBeUndefined();
    const empty = ReportSchema.parse(makeReport({ captures: [] }));
    expect(empty.selection).toBeUndefined();
    expect("selection" in empty).toBe(false);
  });

  it("5 captures par défaut, réglable ; au-delà, refusé", () => {
    const six = makeReport({ captures: Array.from({ length: 6 }, () => makeCapture()) });
    expect(ReportSchema.safeParse(makeReport({ captures: Array.from({ length: 5 }, () => makeCapture()) })).success).toBe(true);
    const refused = ReportSchema.safeParse(six);
    expect(refused.success).toBe(false);
    expect(refused.error!.issues[0]!.path).toEqual(["captures"]);
    expect(createReportSchema({ maxCaptures: 8 }).safeParse(six).success).toBe(true);
  });

  it("légende et titre nettoyés et bornés, URL normalisée, champs obligatoires contrôlés", () => {
    const report = ReportSchema.parse(
      makeReport({
        captures: [makeCapture({ caption: `Ici\u202E le\n### faux titre ${"x".repeat(300)}`, title: "Fac\u200Btures", url: "https://a.test/a b" })],
      }),
    );
    const [c] = report.captures!;
    expect(c!.caption!.startsWith("Ici le ### faux titre x")).toBe(true);
    expect(c!.caption).toHaveLength(200);
    expect(c!.title).toBe("Factures");
    expect(c!.url).toBe("https://a.test/a%20b");
    const bad = (patch: object) => ReportSchema.safeParse(makeReport({ captures: [{ ...makeCapture(), ...patch }] as never })).success;
    expect(bad({ hasImage: undefined })).toBe(false);
    expect(bad({ kind: "video" })).toBe(false);
    expect(bad({ url: "pas une url" })).toBe(false);
    expect(bad({ at: "hier" })).toBe(false);
    expect(bad({ area: { x: 0, y: 0, width: -1, height: 1 } })).toBe(false);
    expect(bad({ element: { selector: "a", tag: "a b" } })).toBe(false);
  });

  it("dictée sans aucune capture : valide (captures absent ou vide)", () => {
    expect(ReportSchema.safeParse(makeReport({ selection: undefined, dictation })).success).toBe(true);
    expect(ReportSchema.safeParse(makeReport({ captures: [], dictation: { ...dictation, segments: [{ atMs: 0, text: "a" }] } })).success).toBe(true);
  });
});

describe("dictée", () => {
  const base = { transcript: "Le bouton déborde", lang: "fr-FR", engine: "cloud" as const, durationMs: 4200 };
  const parse = (dictation: object, captures = [makeCapture(), makeCapture()]) =>
    ReportSchema.safeParse(makeReport({ captures, dictation: dictation as never }));

  it("transcription nettoyée et bornée à 10 000 caractères", () => {
    const result = parse({ ...base, transcript: `a\u202Eb\r\nc\u0000${"x".repeat(12_000)}` });
    expect(result.success).toBe(true);
    const transcript = result.data!.dictation!.transcript;
    expect(transcript.startsWith("ab\nc")).toBe(true);
    expect(transcript).toHaveLength(10_000);
  });

  it("moteur, langue et durée contrôlés", () => {
    expect(parse({ ...base, engine: "serveur" }).success).toBe(false);
    expect(parse({ ...base, lang: "fr`) [x](y)" }).success).toBe(false);
    expect(parse({ ...base, durationMs: -1 }).success).toBe(false);
    expect(parse({ ...base, durationMs: 3_600_001 }).success).toBe(false);
    expect(parse({ ...base, transcript: undefined }).success).toBe(false);
  });

  it("segments : index de capture valide, à partir de 0 ; hors du tableau ou sans captures : refusé", () => {
    expect(parse({ ...base, segments: [{ atMs: 100, text: "ici", capture: 0 }, { atMs: 900, text: "là", capture: 1 }] }).success).toBe(true);
    const out = parse({ ...base, segments: [{ atMs: 100, text: "ici", capture: 2 }] });
    expect(out.success).toBe(false);
    expect(out.error!.issues[0]!.path).toEqual(["dictation", "segments", 0, "capture"]);
    expect(parse({ ...base, segments: [{ atMs: 100, text: "ici", capture: 0 }] }, []).success).toBe(false);
    expect(ReportSchema.safeParse(makeReport({ dictation: { ...base, segments: [{ atMs: 1, text: "a", capture: 0 }] } })).success).toBe(false);
    expect(parse({ ...base, segments: [{ atMs: 100, text: "ici", capture: -1 }] }).success).toBe(false);
    expect(parse({ ...base, segments: [{ atMs: 100, text: "ici", capture: 0.5 }] }).success).toBe(false);
  });

  it("segments : 200 au plus, repères bornés, texte total borné sans perdre les repères", () => {
    const many = Array.from({ length: 201 }, (_, i) => ({ atMs: i, text: "a" }));
    expect(parse({ ...base, segments: many }).success).toBe(false);
    expect(parse({ ...base, segments: [{ atMs: 3_600_001, text: "a" }] }).success).toBe(false);
    const long = Array.from({ length: 15 }, (_, i) => ({ atMs: i, text: "x".repeat(1000), ...(i === 14 && { capture: 1 }) }));
    const segments = parse({ ...base, segments: long }).data!.dictation!.segments!;
    expect(segments.reduce((sum, s) => sum + s.text.length, 0)).toBe(10_000);
    expect(segments[14]).toEqual({ atMs: 14, text: "", capture: 1 });
  });
});
