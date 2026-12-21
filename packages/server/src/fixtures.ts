import type { Report } from "./schema";

// Données de test partagées (non exportées par le paquet).

export const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46, 0x49, 0x46]);

export function makeReport(overrides: Partial<Report> = {}): Report {
  return {
    version: 1,
    id: "3f8a2c1e-7b4d-4e2a-9c1f-0a1b2c3d4e5f",
    project: "demo",
    type: "bug",
    title: "Le bouton Exporter déborde",
    description: "Sur 1440px le bouton sort de sa carte.",
    severity: "major",
    page: { url: "https://recette.acme.test/profil?tab=1", title: "Profil" },
    selection: {
      kind: "element",
      rect: { x: 10, y: 20, width: 300, height: 40 },
      scroll: { x: 0, y: 120 },
      element: { selector: "#export", tag: "button", text: "Exporter", source: "src/pages/Profile.tsx:52" },
    },
    environment: {
      viewport: { width: 1440, height: 900 },
      screen: { width: 1440, height: 900 },
      devicePixelRatio: 2,
      userAgent: "Mozilla/5.0 Test",
      language: "fr-FR",
      timezone: "Europe/Paris",
      colorScheme: "light",
      env: "recette",
      release: "a1b2c3d",
    },
    reporter: { name: "Camille", email: "camille@acme.test" },
    console: [{ level: "error", message: "TypeError: x is undefined", at: "2026-12-21T10:00:00.000Z" }],
    network: [{ method: "GET", url: "/api/orders", status: 503, durationMs: 120, at: "2026-12-21T10:00:01.000Z" }],
    createdAt: "2026-12-21T10:00:02.000Z",
    ...overrides,
  };
}

export function multipart(
  report: unknown,
  screenshot?: Uint8Array,
  init: { origin?: string; headers?: Record<string, string>; project?: string } = {},
) {
  const form = new FormData();
  form.append("report", new Blob([JSON.stringify(report)], { type: "application/json" }), "report.json");
  if (screenshot) form.append("screenshot", new Blob([screenshot as BlobPart], { type: "image/jpeg" }), "s.jpg");
  const headers: Record<string, string> = { host: "recette.acme.test", ...init.headers };
  if (init.origin) headers.origin = init.origin;
  const query = init.project === undefined ? "" : `?project=${encodeURIComponent(init.project)}`;
  return new Request(`https://recette.acme.test/api/snapticket${query}`, { method: "POST", body: form, headers });
}

export const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0x0d]);
export const WEBP = new TextEncoder().encode("RIFF\0\0\0\0WEBPVP8 ");

type Capture = NonNullable<Report["captures"]>[number];

/** Capture du nouveau format ; la première reprend la cible et la page de makeReport. */
export function makeCapture(overrides: Partial<Capture> = {}): Capture {
  return {
    kind: "element",
    element: { selector: "#export", tag: "button", text: "Exporter", source: "src/pages/Profile.tsx:52" },
    area: { x: 10, y: 20, width: 300, height: 40 },
    scroll: { x: 0, y: 120 },
    url: "https://recette.acme.test/profil?tab=1",
    title: "Profil",
    at: "2026-12-21T10:00:01.000Z",
    hasImage: true,
    ...overrides,
  };
}

/** Rapport multipart avec plusieurs parts "screenshot", dans l'ordre donné. */
export function multipartFiles(
  report: unknown,
  files: Uint8Array[],
  init: { origin?: string; headers?: Record<string, string>; project?: string } = {},
) {
  const form = new FormData();
  form.append("report", new Blob([JSON.stringify(report)], { type: "application/json" }), "report.json");
  for (const [i, file] of files.entries()) form.append("screenshot", new Blob([file as BlobPart], { type: "image/jpeg" }), `s${i + 1}.jpg`);
  const headers: Record<string, string> = { host: "recette.acme.test", ...init.headers };
  if (init.origin) headers.origin = init.origin;
  const query = init.project === undefined ? "" : `?project=${encodeURIComponent(init.project)}`;
  return new Request(`https://recette.acme.test/api/snapticket${query}`, { method: "POST", body: form, headers });
}

/**
 * WAV de test : PCM 16 bits mono 16 kHz par défaut, durée en ms. Les autres champs servent à fabriquer des
 * fichiers refusés (stéréo, 44,1 kHz, flottant…). extra : blocs RIFF ajoutés avant data.
 */
export function makeWav(
  ms: number,
  format: { codec?: number; channels?: number; rate?: number; bits?: number; extra?: Uint8Array } = {},
): Uint8Array {
  const { codec = 1, channels = 1, rate = 16_000, bits = 16, extra = new Uint8Array() } = format;
  const align = (channels * bits) / 8;
  const dataBytes = Math.round((rate * ms) / 1000) * align;
  const out = new Uint8Array(44 + extra.byteLength + dataBytes);
  const view = new DataView(out.buffer);
  const text = (at: number, value: string) => [...value].forEach((c, i) => (out[at + i] = c.charCodeAt(0)));
  text(0, "RIFF");
  view.setUint32(4, out.byteLength - 8, true);
  text(8, "WAVE");
  text(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, codec, true);
  view.setUint16(22, channels, true);
  view.setUint32(24, rate, true);
  view.setUint32(28, rate * align, true);
  view.setUint16(32, align, true);
  view.setUint16(34, bits, true);
  out.set(extra, 36);
  text(36 + extra.byteLength, "data");
  view.setUint32(40 + extra.byteLength, dataBytes, true);
  // Une sinusoïde (environ 500 Hz) : un vrai son, pas des zéros.
  for (let i = 0; i < dataBytes / 2; i++) view.setInt16(44 + extra.byteLength + i * 2, Math.round(Math.sin(i / 5) * 8000), true);
  return out;
}

/** Requête ?action=transcribe : WAV brut, langue en en-tête. */
export function transcribeRequest(
  body: Uint8Array | null,
  init: { origin?: string; project?: string; headers?: Record<string, string>; method?: string } = {},
) {
  const headers: Record<string, string> = { host: "recette.acme.test", "content-type": "audio/wav", "x-snapticket-lang": "fr-FR", ...init.headers };
  if (init.origin) headers.origin = init.origin;
  const project = init.project ?? "demo";
  return new Request(`https://recette.acme.test/api/snapticket?project=${encodeURIComponent(project)}&action=transcribe`, {
    method: init.method ?? "POST",
    headers,
    ...(body && { body: body as BodyInit }),
  });
}
