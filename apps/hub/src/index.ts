import { createServer } from "node:http";
import { toNodeListener } from "@snapticket/server/node";
import { createHub } from "./app";
import { configWarnings, loadConfig } from "./config";

const config = loadConfig();
const server = createServer(
  {
    // Un client lent ne garde pas une connexion (et un emplacement de traitement) indéfiniment.
    requestTimeout: 30_000,
    headersTimeout: 10_000,
  },
  toNodeListener(createHub(config), { trustProxy: config.trustProxy, ...(config.ipHeader && { ipHeader: config.ipHeader }) }),
);
server.keepAliveTimeout = 5_000;

for (const warning of configWarnings(config)) console.warn(`[snapticket-hub] attention : ${warning}`);

server.listen(config.port, config.host, () => {
  console.log(
    `[snapticket-hub] ${config.host}:${config.port} · ${config.provider} · projets : ${Object.keys(config.projects).join(", ")}`,
  );
});

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => server.close(() => process.exit(0)));
}
