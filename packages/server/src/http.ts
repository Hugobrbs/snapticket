// Utilitaires HTTP partagés par le handler, le relais et l'adaptateur Node.

/**
 * IP du client posée par un adaptateur de confiance (toNodeListener) sur l'objet Request.
 * Un symbole global plutôt qu'un en-tête : un client ne peut pas l'envoyer, et il survit
 * aux bundles séparés (ESM/CJS) du paquet.
 */
export const CLIENT_IP = Symbol.for("snapticket.clientIp");

/**
 * IP du testeur, du relais vers le hub. À part de X-Forwarded-For : le hub y lit une adresse publique comme le
 * signe qu'il est exposé sur Internet, et refuse.
 */
export const CLIENT_IP_HEADER = "x-snapticket-client-ip";

export function attachClientIp(request: Request, ip: string | undefined): Request {
  if (ip) Object.defineProperty(request, CLIENT_IP, { value: ip });
  return request;
}

export function attachedClientIp(request: Request): string | undefined {
  return (request as unknown as Record<symbol, string | undefined>)[CLIENT_IP];
}

/** Lit l'IP dans un en-tête posé (et écrasé) par la plateforme : "cf-connecting-ip", "x-real-ip" sur Vercel... */
export function ipFromHeader(name: string) {
  return (request: Request): string | undefined => request.headers.get(name)?.split(",")[0]?.trim() || undefined;
}

/**
 * Clé de limitation pour une IP : une adresse IPv4, ou le préfixe /64 d'une IPv6
 * (un client obtient facilement des milliers d'adresses dans son /64).
 */
export function ipKey(ip: string | undefined): string {
  if (!ip) return "unknown";
  const value = ip.trim().toLowerCase().replace(/^\[|\]$/g, "").replace(/%.*$/, "");
  const mapped = value.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
  if (mapped) return mapped[1]!;
  if (!value.includes(":")) return value;
  const [head = "", tail = ""] = value.split("::");
  const left = head ? head.split(":") : [];
  const right = value.includes("::") && tail ? tail.split(":") : [];
  const groups = value.includes("::") ? [...left, ...Array(Math.max(0, 8 - left.length - right.length)).fill("0"), ...right] : left;
  return `${groups.slice(0, 4).map((g) => g.replace(/^0+(?=.)/, "")).join(":")}::/64`;
}

/** Lit le corps sans dépasser `limit` octets, même sans Content-Length (envoi par morceaux). */
export async function readLimited(request: Request, limit: number): Promise<Uint8Array | null> {
  const declared = Number(request.headers.get("content-length") ?? 0);
  if (declared > limit) return null;
  if (!request.body) return new Uint8Array();
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > limit) {
      await reader.cancel().catch(() => {});
      return null;
    }
    chunks.push(value);
  }
  if (chunks.length === 1) return chunks[0]!;
  const out = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

export function json(body: unknown, status: number, headers?: Record<string, string>): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store", ...headers },
  });
}

/**
 * Signal d'un appel à l'outil de tickets : délai propre au fournisseur (timeoutMs), et abandon demandé par
 * l'appelant (délai plus court du handler pour findByReport), le premier des deux l'emporte.
 */
export function callSignal(timeoutMs: number, signal?: AbortSignal): AbortSignal {
  const timeout = AbortSignal.timeout(timeoutMs);
  return signal ? AbortSignal.any([timeout, signal]) : timeout;
}

/** Retire les « / » finaux d'une URL de configuration, sans expression régulière (temps linéaire garanti). */
export function trimTrailingSlashes(url: string): string {
  let end = url.length;
  while (end > 0 && url.charCodeAt(end - 1) === 47) end--;
  return url.slice(0, end);
}
