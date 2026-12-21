import { vi } from "vitest";

// Le widget interroge son endpoint (« Mes retours », doublons) : aucun réseau dans les tests.
vi.stubGlobal("fetch", vi.fn(async () => new Response(null, { status: 404 })));
