import { createServer, type Server } from "node:http";
import { CLIENT_IP_HEADER } from "@snapticket/server";
import { toNodeListener } from "@snapticket/server/node";
import type { HubConfig } from "./config";
import { internalOnly } from "./internal";

/** Serveur HTTP du hub : réseau interne seulement, délais courts, adresse du testeur donnée par le relais. */
export function createHubServer(hub: (request: Request) => Promise<Response>, config: Pick<HubConfig, "trustProxy" | "ipHeader">): Server {
  // Derrière le back de l'app, tous les testeurs ont la même adresse : le relais donne la leur dans un en-tête
  // à part. Lu seulement avec trustProxy, et il ne sert qu'à compter le débit de chacun. Le relais n'envoie jamais
  // X-Forwarded-For : si cet en-tête est là, un proxy générique (Ingress, nginx) a transmis la requête telle quelle,
  // et l'en-tête du relais a pu être écrit par le navigateur. L'adresse notée par le proxy fait alors foi.
  const direct = toNodeListener(hub, { trustProxy: config.trustProxy, ipHeader: config.ipHeader });
  const relayed = config.trustProxy && !config.ipHeader ? toNodeListener(hub, { trustProxy: config.trustProxy, ipHeader: CLIENT_IP_HEADER }) : direct;
  const server = createServer(
    {
      // Un client lent ne garde pas une connexion (et un emplacement de traitement) indéfiniment.
      requestTimeout: 30_000,
      headersTimeout: 10_000,
    },
    internalOnly((req, res) => (req.headers["x-forwarded-for"]?.length ? direct : relayed)(req, res)),
  );
  server.keepAliveTimeout = 5_000;
  return server;
}
