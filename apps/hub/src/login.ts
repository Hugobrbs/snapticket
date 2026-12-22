import { randomBytes } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { multicaLogin, type LoginOptions } from "@snapticket/server";
import type { HubConfig } from "./config";

/** Fichier réécrit d'un bloc, lisible par le hub seul. */
function textFile(path: string) {
  return {
    async load(): Promise<string | null> {
      return readFile(path, "utf8").catch((error: NodeJS.ErrnoException) => {
        if (error.code === "ENOENT") return null;
        throw error;
      });
    },
    async save(content: string): Promise<void> {
      await mkdir(dirname(path), { recursive: true });
      const next = `${path}.${randomBytes(6).toString("hex")}`;
      await writeFile(next, content, { mode: 0o600 });
      await rename(next, path);
    },
  };
}

/** Clients OAuth enregistrés auprès de Multica : un par adresse de retour, gardé pour ne pas en recréer. */
function clientFile(path: string) {
  const file = textFile(path);
  let clients: Promise<Record<string, string>> | undefined;
  const load = () => (clients ??= file.load().then((content) => (content ? (JSON.parse(content) as Record<string, string>) : {})).catch((): Record<string, string> => ({})));
  return {
    get: async (callbackUrl: string) => (await load())[callbackUrl],
    async set(callbackUrl: string, clientId: string) {
      const all = await load();
      all[callbackUrl] = clientId;
      await file.save(JSON.stringify(all));
    },
  };
}

/** Connexion des testeurs avec leur compte Multica, si un projet la demande. */
export function loginOptions(config: HubConfig): { login?: LoginOptions } {
  if (!Object.values(config.projects).some((project) => project.login)) return {};
  const file = (name: string) => config.dataDir && join(config.dataDir, name);
  const clients = file("login-clients.json");
  const sessions = file("login-sessions.json");
  return {
    login: {
      provider: multicaLogin({
        apiUrl: config.multica!.apiUrl,
        ...(config.multica!.webUrl && { webUrl: config.multica!.webUrl }),
        workspace: config.multica!.workspace,
        token: config.token!,
        headers: config.providerHeaders,
        ...(clients && { clients: clientFile(clients) }),
      }),
      ...(config.login?.sessionHours && { sessionMs: config.login.sessionHours * 3600_000 }),
      ...(sessions && { storage: textFile(sessions) }),
    },
  };
}
