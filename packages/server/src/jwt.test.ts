import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { exportJWK, generateKeyPair, SignJWT, UnsecuredJWT } from "jose";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { jwtIdentity } from "./auth/jwt";

const SECRET = "un-secret-de-test-d-au-moins-32-octets";
const key = (secret = SECRET) => new TextEncoder().encode(secret);
const request = (token?: string, scheme = "Bearer") =>
  new Request("https://hub.test/v1/reports", { headers: token ? { authorization: `${scheme} ${token}` } : {} });
const token = (claims: Record<string, unknown> = { email: "camille@acme.test", name: "Camille" }) =>
  new SignJWT(claims).setProtectedHeader({ alg: "HS256" }).setAudience("snapticket").setExpirationTime("2m");

describe("jwtIdentity : secret partagé", () => {
  const identify = jwtIdentity({ secret: SECRET, audience: "snapticket" });

  it("jeton valide : auteur vérifié", async () => {
    const good = await token().sign(key());
    expect(await identify(request(good))).toEqual({ email: "camille@acme.test", name: "Camille", verified: true, via: "JWT" });
    expect(await identify(request(good, "bearer"))).not.toBeNull();
  });

  it("refuse : absent, autre secret, autre audience, expiré, sans expiration, non signé, sans identité", async () => {
    const claims = { email: "camille@acme.test" };
    const refused = [
      undefined,
      "n-importe-quoi",
      await token().sign(key("un-autre-secret-de-32-octets-minimum")),
      await token().setAudience("autre-service").sign(key()),
      await token().setExpirationTime("-5m").sign(key()),
      await new SignJWT(claims).setProtectedHeader({ alg: "HS256" }).setAudience("snapticket").sign(key()),
      new UnsecuredJWT(claims).setAudience("snapticket").setExpirationTime("2m").encode(),
      await token({}).sign(key()),
      await token({ email: "camille@acme.test", email_verified: false }).sign(key()),
      await token({ email: "camille@acme.test", email_verified: "false" }).sign(key()),
    ];
    for (const bad of refused) expect(await identify(request(bad)), String(bad)).toBeNull();
    expect(await identify(request(await token().sign(key()), "Basic"))).toBeNull();
  });

  it("issuer vérifié quand il est donné ; secret trop court refusé", async () => {
    const strict = jwtIdentity({ secret: SECRET, audience: "snapticket", issuer: "mon-app" });
    expect(await strict(request(await token().sign(key())))).toBeNull();
    expect(await strict(request(await token().setIssuer("mon-app").sign(key())))).not.toBeNull();
    expect(() => jwtIdentity({ secret: "court", audience: "snapticket" })).toThrow(/32 octets/);
  });
});

describe("jwtIdentity : clés publiques d'un SSO", () => {
  let server: Server;
  let url: string;
  let pair: Awaited<ReturnType<typeof generateKeyPair>>;
  let modulus: string;

  beforeAll(async () => {
    pair = await generateKeyPair("RS256");
    const jwk = { ...(await exportJWK(pair.publicKey)), kid: "k1", alg: "RS256" };
    modulus = jwk.n!;
    server = createServer((_req, res) => res.setHeader("content-type", "application/json").end(JSON.stringify({ keys: [jwk] })));
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/jwks`;
  });
  afterAll(() => server.close());

  it("accepte la clé du SSO ; refuse une autre clé, un autre émetteur, et la clé publique employée comme secret HS256", async () => {
    const identify = jwtIdentity({ jwksUrl: url, issuer: "https://sso.test", audience: "snapticket" });
    const sso = (issuer = "https://sso.test") =>
      new SignJWT({ email: "camille@acme.test" })
        .setProtectedHeader({ alg: "RS256", kid: "k1" })
        .setAudience("snapticket")
        .setIssuer(issuer)
        .setExpirationTime("2m");
    expect(await identify(request(await sso().sign(pair.privateKey)))).toMatchObject({ email: "camille@acme.test", verified: true });
    expect(await identify(request(await sso("https://pirate.test").sign(pair.privateKey)))).toBeNull();
    expect(await identify(request(await sso().sign((await generateKeyPair("RS256")).privateKey)))).toBeNull();
    const confused = await new SignJWT({ email: "camille@acme.test" })
      .setProtectedHeader({ alg: "HS256", kid: "k1" })
      .setAudience("snapticket")
      .setIssuer("https://sso.test")
      .setExpirationTime("2m")
      .sign(key(modulus));
    expect(await identify(request(confused))).toBeNull();
  });

  it("SSO injoignable : pas d'identité, pas d'exception", async () => {
    const identify = jwtIdentity({ jwksUrl: "http://127.0.0.1:9/jwks", issuer: "https://sso.test", audience: "snapticket" });
    const jwt = await new SignJWT({ email: "a@b.c" })
      .setProtectedHeader({ alg: "RS256" })
      .setAudience("snapticket")
      .setIssuer("https://sso.test")
      .setExpirationTime("2m")
      .sign(pair.privateKey);
    expect(await identify(request(jwt))).toBeNull();
  });
});
