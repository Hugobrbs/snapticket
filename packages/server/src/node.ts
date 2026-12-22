// Adaptateur Node (http, Express, Fastify en mode raw) pour un handler Fetch API.
//
//   import { createServer } from "node:http";
//   import { toNodeListener } from "@snapticket/server/node";
//   createServer(toNodeListener(handler)).listen(3000);
//
//   app.post("/api/snapticket", toNodeListener(handler)); // Express, sans body-parser sur cette route

import type { IncomingMessage, ServerResponse } from "node:http";
import { isIP } from "node:net";
import { Readable } from "node:stream";
import { attachClientIp } from "./http";

type FetchHandler = (request: Request) => Promise<Response>;

export interface NodeListenerOptions {
  /**
   * Proxys de confiance devant le serveur (Railway, Render, nginx, load balancer).
   * false (défaut) : l'IP est celle de la socket et les en-têtes X-Forwarded-* sont ignorés.
   * true ou un nombre n : l'IP du client est la n-ième entrée en partant de la droite de X-Forwarded-For
   * (celle ajoutée par votre propre proxy ; les entrées de gauche sont écrites par le client).
   */
  trustProxy?: boolean | number;
  /**
   * En-tête posé et écrasé par la plateforme, prioritaire sur X-Forwarded-For : "cf-connecting-ip"
   * derrière Cloudflare, "fly-client-ip" sur Fly.io... Seulement si le serveur n'est joignable que par elle.
   */
  ipHeader?: string;
}

export function toNodeListener(handler: FetchHandler, options: NodeListenerOptions = {}) {
  const hops = options.trustProxy === true ? 1 : typeof options.trustProxy === "number" ? options.trustProxy : 0;
  return async (req: IncomingMessage, res: ServerResponse) => {
    try {
      const response = await handler(toRequest(req, hops, options.ipHeader?.toLowerCase()));
      res.statusCode = response.status;
      response.headers.forEach((value, key) => res.setHeader(key, value));
      if (response.body) {
        Readable.fromWeb(response.body as import("node:stream/web").ReadableStream).pipe(res);
      } else {
        res.end();
      }
    } catch (error) {
      console.error("[snapticket]", error);
      if (!res.headersSent) res.statusCode = 500;
      res.end();
    }
  };
}

function toRequest(req: IncomingMessage, hops: number, ipHeader: string | undefined): Request {
  const trustProxy = hops > 0;
  const protocol = trustProxy ? (String(req.headers["x-forwarded-proto"] ?? "").split(",")[0]?.trim() || "http") : "http";
  const host = req.headers.host ?? "localhost";
  const url = new URL(req.url ?? "/", `${protocol}://${host}`);

  const headers = new Headers();
  for (const [key, value] of Object.entries(req.headers)) {
    if (value === undefined) continue;
    if (Array.isArray(value)) for (const v of value) headers.append(key, v);
    else headers.set(key, value);
  }
  // IP du client : la socket, ou le saut ajouté par notre propre proxy. Jamais l'entrée de gauche
  // de X-Forwarded-For, que le client écrit lui-même.
  let ip = req.socket.remoteAddress;
  // Une valeur qui n'est pas une adresse est ignorée : elle servirait à fabriquer des clés de limitation à volonté.
  const given = ipHeader ? headers.get(ipHeader)?.split(",")[0]?.trim() : undefined;
  if (given && isIP(given)) {
    ip = given;
  } else if (trustProxy) {
    const chain = (headers.get("x-forwarded-for") ?? "").split(",").map((part) => part.trim()).filter(Boolean);
    ip = chain[chain.length - hops] ?? ip;
  }
  if (!trustProxy) {
    // Rien de ce que le client écrit sur son adresse ou l'hôte n'est transmis au handler.
    for (const name of ["x-forwarded-for", "x-forwarded-host", "x-forwarded-proto", "x-real-ip", "forwarded"]) {
      headers.delete(name);
    }
  }

  const hasBody = req.method !== "GET" && req.method !== "HEAD";
  const request = new Request(url, {
    method: req.method,
    headers,
    ...(hasBody && { body: Readable.toWeb(req) as ReadableStream, duplex: "half" }),
  } as RequestInit);
  return attachClientIp(request, ip);
}
