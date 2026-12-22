import { createServer, type Server } from "node:http";
import { CLIENT_IP_HEADER } from "@snapticket/server";
import { toNodeListener } from "@snapticket/server/node";
import type { HubConfig } from "./config";
import { internalOnly } from "./internal";

/** Serveur HTTP du hub : réseau interne seulement, délais courts, adresse du testeur donnée par le relais. */
export function createHubServer(hub: (request: Request) => Promise<Response>, config: Pick<HubConfig, "trustProxy" | "ipHeader">): Server {
  // Derrière le back de l'app, tous les testeurs ont la même adresse : le relais donne la leur dans un en-tête
  // à part. Lu seulement avec trustProxy, et il ne sert qu'à compter le débit de chacun.
  const ipHeader = config.ipHeader ?? (config.trustProxy ? CLIENT_IP_HEADER : undefined);
  const server = createServer(
    {
      // Un client lent ne garde pas une connexion (et un emplacement de traitement) indéfiniment.
      requestTimeout: 30_000,
      headersTimeout: 10_000,
    },
    internalOnly(toNodeListener(hub, { trustProxy: config.trustProxy, ...(ipHeader && { ipHeader }) })),
  );
  server.keepAliveTimeout = 5_000;
  return server;
}
