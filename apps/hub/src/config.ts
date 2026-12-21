import { readFileSync } from "node:fs";
import { z } from "zod";

// Configuration du hub : un fichier JSON (SNAPTICKET_CONFIG=chemin) ou une variable (SNAPTICKET_CONFIG_JSON).
// Les secrets restent dans l'environnement : MULTICA_TOKEN, jamais dans le fichier.

const Route = z.object({
  status: z.string().optional(),
  priority: z.enum(["urgent", "high", "medium", "low", "none"]).optional(),
  assignAgent: z.boolean().optional(),
  runAgent: z.boolean().optional(),
  labels: z.array(z.string()).optional(),
});

const Project = z.object({
  origins: z.array(z.string()).optional(),
  target: z
    .object({
      projectId: z.uuid().optional(),
      agentId: z.uuid().optional(),
      routing: z.record(z.string(), Route).optional(),
      /** Confie aussi à l'agent les retours d'auteurs non vérifiés. Dangereux si le hub est public. */
      allowUnverifiedAgent: z.boolean().optional(),
    })
    .default({}),
});

const Config = z.object({
  locale: z.enum(["fr", "en"]).default("en"),
  /** multica : tickets dans Multica. memory : tickets gardés en mémoire et visibles sur /tickets (essais locaux). */
  provider: z.enum(["multica", "memory"]).default("multica"),
  multica: z
    .object({
      apiUrl: z.url(),
      workspace: z.string().min(1),
      webUrl: z.url().optional(),
    })
    .optional(),
  /** URL publique du hub, pour les liens vers les tickets en mode memory. Défaut : http://localhost:PORT */
  publicUrl: z.url().optional(),
  projects: z.record(z.string(), Project).refine((p) => Object.keys(p).length > 0, "Au moins un projet"),
  cloudflareAccess: z
    .object({ teamDomain: z.string(), audience: z.union([z.string(), z.array(z.string())]) })
    .optional(),
  requireIdentity: z.boolean().default(false),
  rateLimit: z.union([z.literal(false), z.object({ max: z.number().int().positive(), windowMs: z.number().int().positive() })]).optional(),
  /**
   * Proxys de confiance devant le hub (Railway, Render, nginx) : true = un, ou leur nombre.
   * false (défaut) : IP de la socket. Ne l'activez que si le hub n'est joignable que par ce proxy.
   */
  trustProxy: z.union([z.boolean(), z.number().int().min(0).max(10)]).default(false),
  /** En-tête d'IP posé par la plateforme, ex. "cf-connecting-ip" derrière Cloudflare, "fly-client-ip" sur Fly.io. */
  ipHeader: z.string().regex(/^[a-z0-9-]+$/i).optional(),
  /** Nombre maximal de tickets gardés en mode memory (les plus anciens sont oubliés). */
  memoryLimit: z.number().int().positive().max(10_000).default(200),
}).refine((c) => c.provider !== "multica" || c.multica, {
  message: "La section multica est requise avec provider: multica",
  path: ["multica"],
});

export type HubConfig = z.infer<typeof Config> & {
  port: number;
  /** Adresse d'écoute. Défaut : 127.0.0.1 en mode memory (essais locaux), 0.0.0.0 sinon. */
  host: string;
  /** Absent en mode memory. */
  multicaToken?: string;
  multicaHeaders: Record<string, string>;
};

/** Avertissements de configuration affichés au démarrage. */
export function configWarnings(config: HubConfig): string[] {
  const warnings: string[] = [];
  const verified = Boolean(config.cloudflareAccess);
  for (const [name, project] of Object.entries(config.projects)) {
    if (project.origins?.includes("*")) {
      warnings.push(`${name} : origins ["*"] accepte les rapports de n'importe quel site`);
    }
    if (project.target.allowUnverifiedAgent) {
      warnings.push(`${name} : allowUnverifiedAgent confie à l'agent des consignes écrites par n'importe qui`);
    } else if (project.target.agentId && !verified) {
      warnings.push(
        `${name} : agentId configuré sans identité vérifiée (cloudflareAccess) : les tickets restent non assignés`,
      );
    }
  }
  return warnings;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): HubConfig {
  const raw = env.SNAPTICKET_CONFIG_JSON ?? (env.SNAPTICKET_CONFIG ? readFileSync(env.SNAPTICKET_CONFIG, "utf8") : null);
  if (!raw) throw new Error("SNAPTICKET_CONFIG (chemin) ou SNAPTICKET_CONFIG_JSON est requis");
  const config = Config.parse(JSON.parse(raw));

  const token = env.MULTICA_TOKEN;
  if (config.provider === "multica" && !token) throw new Error("MULTICA_TOKEN est requis");

  // Le mode memory garde les tickets et leurs captures sans authentification sur /tickets :
  // c'est un outil d'essai local, jamais un déploiement.
  if (config.provider === "memory" && env.NODE_ENV === "production" && env.SNAPTICKET_ALLOW_MEMORY !== "1") {
    throw new Error("provider: memory est réservé aux essais locaux (NODE_ENV=production)");
  }

  // Optionnel : service token Cloudflare Access si l'API Multica est derrière Access.
  const multicaHeaders: Record<string, string> = {};
  if (env.MULTICA_CF_ACCESS_CLIENT_ID && env.MULTICA_CF_ACCESS_CLIENT_SECRET) {
    multicaHeaders["CF-Access-Client-Id"] = env.MULTICA_CF_ACCESS_CLIENT_ID;
    multicaHeaders["CF-Access-Client-Secret"] = env.MULTICA_CF_ACCESS_CLIENT_SECRET;
  }

  const host = env.HOST ?? (config.provider === "memory" ? "127.0.0.1" : "0.0.0.0");
  return { ...config, port: Number(env.PORT ?? 3000), host, ...(token && { multicaToken: token }), multicaHeaders };
}
