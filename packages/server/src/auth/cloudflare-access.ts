import { createRemoteJWKSet, jwtVerify } from "jose";
import type { Identity } from "../types";

export interface CloudflareAccessOptions {
  /** Domaine de l'équipe, ex. "mon-equipe.cloudflareaccess.com". */
  teamDomain: string;
  /** AUD des applications Access autorisées. */
  audience: string | string[];
  /**
   * En-tête qui porte le JWT. Défaut : cf-access-jwt-assertion (posé par Cloudflare devant l'app).
   * Derrière un relais, le JWT de l'utilisateur peut être transmis dans un autre en-tête.
   */
  header?: string;
}

/**
 * Identité vérifiée par Cloudflare Access : le JWT est contrôlé avec les clés publiques de l'équipe.
 * À utiliser dans l'option identify du handler.
 */
export function cloudflareAccess(options: CloudflareAccessOptions) {
  const issuer = `https://${options.teamDomain.replace(/^https?:\/\//, "").replace(/\/$/, "")}`;
  const jwks = createRemoteJWKSet(new URL(`${issuer}/cdn-cgi/access/certs`));
  const header = options.header ?? "cf-access-jwt-assertion";

  return async (request: Request): Promise<Identity | null> => {
    const token = request.headers.get(header);
    if (!token) return null;
    try {
      const { payload } = await jwtVerify(token, jwks, { issuer, audience: options.audience, algorithms: ["RS256"] });
      const email = typeof payload.email === "string" ? payload.email : undefined;
      const name = typeof payload.name === "string" ? payload.name : undefined;
      if (!email && !name) return null;
      return { ...(email && { email }), ...(name && { name }), verified: true, via: "Cloudflare Access" };
    } catch {
      return null;
    }
  };
}
