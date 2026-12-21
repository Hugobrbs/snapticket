import { createServer } from "node:http";
import { toNodeListener } from "@snapticket/server/node";
import { checkTranscription, createHub } from "./app";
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
  const transcription = config.transcription;
  if (transcription) {
    console.log(`[snapticket-hub] transcription active : whisper-server sur ${new URL(transcription.url).host}`);
    // Non bloquant : un whisper-server encore en train de charger son modèle ne retarde pas le hub.
    void checkTranscription(transcription.url).then((warning) => {
      if (warning) console.warn(`[snapticket-hub] attention : ${warning}`);
    });
  }
});

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => server.close(() => process.exit(0)));
}
