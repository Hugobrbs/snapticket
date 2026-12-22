import { checkTranscription, createHub } from "./app";
import { configWarnings, loadConfig } from "./config";
import { createHubServer } from "./server";

const config = loadConfig();
const server = createHubServer(createHub(config), config);

for (const warning of configWarnings(config)) console.warn(`[snapticket-hub] attention : ${warning}`);

server.listen(config.port, config.host, () => {
  console.log(
    `[snapticket-hub] ${config.host}:${config.port} (réseau interne seulement) · ${config.provider} · projets : ${Object.keys(config.projects).join(", ")}`,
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
