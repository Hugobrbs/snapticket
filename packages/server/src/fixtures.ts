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
