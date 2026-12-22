import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey, type JWTVerifyOptions } from "jose";
import type { Identity } from "../types";

interface JwtCommon {
  /** Audience attendue (aud) : un jeton émis pour un autre service est refusé. */
  audience: string | string[];
  /** Émetteur attendu (iss). Obligatoire avec jwksUrl. */
  issuer?: string;
}

/**
 * Deux façons de signer :
 * - secret : le back de l'app signe un jeton court (HS256) pour son utilisateur connecté ;
 * - jwksUrl : un SSO (OIDC) signe, ses clés publiques sont lues à cette adresse.
 */
export type JwtIdentityOptions = JwtCommon & ({ secret: string; jwksUrl?: undefined } | { jwksUrl: string; issuer: string; secret?: undefined });

/** Longueur minimale du secret HS256 : 256 bits, la taille de l'empreinte (RFC 7518, 3.2). */
export const MIN_JWT_SECRET_BYTES = 32;

/**
 * Jamais les deux familles à la fois : un secret partagé n'accepte que HS256, une clé publique que des
 * signatures asymétriques. Sans cette séparation, une clé publique pourrait servir de secret HS256.
 */
const ASYMMETRIC = ["RS256", "RS384", "RS512", "PS256", "PS384", "PS512", "ES256", "ES384", "ES512", "EdDSA"];

/**
 * Identité vérifiée par un jeton signé, envoyé par le widget dans « Authorization: Bearer … » (option headers).
 * À utiliser dans l'option identify du handler. Jeton absent, expiré, sans date d'expiration, mal signé ou
 * destiné à un autre service : pas d'identité (null), jamais une exception.
 */
export function jwtIdentity(options: JwtIdentityOptions) {
  const common: JWTVerifyOptions = {
    audience: options.audience,
    ...(options.issuer && { issuer: options.issuer }),
    requiredClaims: ["exp"],
    clockTolerance: 30,
  };
  let verify: (token: string) => ReturnType<typeof jwtVerify>;
  if (options.secret !== undefined) {
    const key = new TextEncoder().encode(options.secret);
    if (key.byteLength < MIN_JWT_SECRET_BYTES) {
      throw new Error(`[snapticket] jwtIdentity : secret de ${MIN_JWT_SECRET_BYTES} octets au moins`);
    }
    verify = (token) => jwtVerify(token, key, { ...common, algorithms: ["HS256"] });
  } else {
    if (!options.issuer) throw new Error("[snapticket] jwtIdentity : issuer est requis avec jwksUrl");
    const jwks: JWTVerifyGetKey = createRemoteJWKSet(new URL(options.jwksUrl));
    verify = (token) => jwtVerify(token, jwks, { ...common, algorithms: ASYMMETRIC });
  }

  return async (request: Request): Promise<Identity | null> => {
    const token = /^Bearer +([A-Za-z0-9._~+/=-]+)$/i.exec(request.headers.get("authorization") ?? "")?.[1];
    if (!token) return null;
    try {
      const { payload } = await verify(token);
      // Une adresse que le SSO déclare non vérifiée ne prouve rien : n'importe qui a pu la saisir. Certains SSO
      // l'écrivent en texte ("false"). Sans ce champ, l'adresse est acceptée : tous ne le donnent pas.
      const email = typeof payload.email === "string" && [undefined, true, "true"].includes(payload.email_verified as boolean | string | undefined) ? payload.email : undefined;
      const name = typeof payload.name === "string" ? payload.name : undefined;
      if (!email && !name) return null;
      return { ...(email && { email }), ...(name && { name }), verified: true, via: "JWT" };
    } catch {
      return null;
    }
  };
}
