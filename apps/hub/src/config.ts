import { readFileSync } from "node:fs";
import { isIP } from "node:net";
import { MIN_JWT_SECRET_BYTES } from "@snapticket/server";
import { z } from "zod";
import { interpolateEnv } from "./env";
import { isInternalAddress } from "./internal";
import { parseJsonc } from "./jsonc";

// Configuration du hub : un fichier JSON (SNAPTICKET_CONFIG=chemin) ou une variable (SNAPTICKET_CONFIG_JSON).
// Commentaires et virgules finales y sont permis, comme dans un tsconfig.json, ainsi que des variables
// d'environnement dans les chaînes : "${MULTICA_WORKSPACE}", "${APP_ORIGIN:-http://localhost:5173}".
// Les secrets restent dans l'environnement (MULTICA_TOKEN, GITHUB_TOKEN, GITLAB_TOKEN, JIRA_TOKEN,
// LINEAR_API_KEY, SNAPTICKET_JWT_SECRET, SNAPTICKET_JWT_SECRET_<CLÉ>), jamais dans le fichier.

const RateLimit = z.union([
  z.literal(false),
  z.object({ max: z.number().int().positive(), windowMs: z.number().int().positive() }),
]);
const LabelsByType = z.record(z.string(), z.array(z.string()));

// Cible d'un projet, propre à chaque outil. Objets stricts : une faute de frappe est signalée au démarrage.
const TARGETS = {
  multica: z.strictObject({
    projectId: z.uuid().optional(),
    agentId: z.uuid().optional(),
    routing: z
      .record(
        z.string(),
        z.strictObject({
          status: z.string().optional(),
          priority: z.enum(["urgent", "high", "medium", "low", "none"]).optional(),
          assignAgent: z.boolean().optional(),
          runAgent: z.boolean().optional(),
          labels: z.array(z.string()).optional(),
        }),
      )
      .optional(),
    /** Confie aussi à l'agent les retours d'auteurs non vérifiés. Dangereux si le hub est public. */
    allowUnverifiedAgent: z.boolean().optional(),
    /** Statut d'une issue rouverte par le testeur. Défaut : todo. */
    reopenStatus: z.string().optional(),
    /** Cahier de recette : la colonne à faire vérifier par un humain, et où vont les tickets ensuite. */
    review: z
      .strictObject({
        status: z.string().optional(),
        validatedStatus: z.union([z.literal(false), z.string()]).optional(),
        bugStatus: z.union([z.literal(false), z.string()]).optional(),
      })
      .optional(),
  }),
  github: z.strictObject({
    owner: z.string().min(1),
    repo: z.string().min(1),
    labels: LabelsByType.optional(),
    assignees: z.array(z.string()).optional(),
    toValidateLabel: z.string().optional(),
    allowPublicScreenshots: z.boolean().optional(),
  }),
  gitlab: z.strictObject({
    projectId: z.union([z.string().min(1), z.number().int().positive()]),
    labels: LabelsByType.optional(),
    toValidateLabel: z.string().optional(),
  }),
  jira: z.strictObject({
    projectKey: z.string().min(1),
    issueTypes: z.record(z.string(), z.string()).optional(),
    labels: LabelsByType.optional(),
    priorities: z
      .union([z.literal(false), z.strictObject({ blocking: z.string(), major: z.string(), minor: z.string() }).partial()])
      .optional(),
    toValidateStatus: z.string().optional(),
    transitions: z.strictObject({ done: z.string().optional(), reopened: z.string().optional() }).optional(),
  }),
  linear: z.strictObject({
    teamId: z.string().min(1),
    projectId: z.string().optional(),
    labelIds: LabelsByType.optional(),
    toValidateState: z.string().optional(),
  }),
  memory: z.record(z.string(), z.unknown()),
} as const;

export type ProviderName = keyof typeof TARGETS;

/** Adresse d'écoute joignable depuis cette machine seulement. */
const isLoopback = (host: string) => host === "localhost" || host === "::1" || /^127\./.test(host);

const Jwt = z
  .strictObject({
    audience: z.union([z.string().min(1), z.array(z.string().min(1)).min(1)]),
    issuer: z.string().min(1).optional(),
    jwksUrl: z.url({ protocol: /^https?$/ }).optional(),
  })
  .refine((jwt) => !jwt.jwksUrl || jwt.issuer, "issuer est requis avec jwksUrl");

const Project = z.object({
  origins: z.array(z.string()).optional(),
  /** Validée ensuite selon le fournisseur choisi. Avec appTarget : les défauts, précisés par chaque app. */
  target: z.record(z.string(), z.unknown()).default({}),
  /**
   * L'app peut préciser la cible dans son snapticket.config.json (champ target) : true, ou
   * { projectIds: [...] } pour limiter les projets qu'elle peut viser. Défaut : false (retours refusés).
   */
  appTarget: z
    .union([
      z.boolean(),
      z.strictObject({
        projectIds: z.array(z.string().trim().min(1)).max(500).optional(),
        /** Colonnes dont les apps peuvent montrer les tickets (cahier de recette). Défaut : aucune, hors target.review. */
        reviewStatuses: z.array(z.string().trim().min(1)).max(20).optional(),
      }),
    ])
    .optional(),
  /**
   * Consigne de l'équipe pour l'agent, en tête des tickets dictés, avant la zone non fiable. Texte de
   * confiance : il vient de ce fichier, jamais d'un testeur ni d'une app. Défaut : aucune.
   */
  dictationBrief: z.string().trim().min(1).max(4000).optional(),
  /** Libellé des tickets dictés. Défaut : « dictée » (fr) ou « dictation » (en). false : aucun. */
  dictationLabel: z.union([z.literal(false), z.string().trim().min(1).max(50)]).optional(),
  /**
   * Cahier de recette (contenu des tickets de la colonne) sans vérifier l'auteur. Défaut : true, car le hub ne
   * répond qu'au réseau interne. Sauf avec origins ["*"] : n'importe quel site ouvert par quelqu'un du réseau
   * interne lirait les tickets depuis son navigateur. false : auteur vérifié exigé.
   */
  allowUnverifiedReview: z.boolean().optional(),
  /**
   * Jeton signé propre à ce projet, à la place de jwt et cloudflareAccess à la racine : le back d'une autre app
   * ne peut pas écrire ici. L'auteur devient obligatoire. Sans jwksUrl, le secret est lu dans
   * SNAPTICKET_JWT_SECRET_<CLÉ> (mon-app : SNAPTICKET_JWT_SECRET_MON_APP).
   */
  jwt: Jwt.optional(),
  /**
   * Connexion obligatoire avec un compte Multica, membre du workspace : l'auteur est alors ce compte. En plus de
   * jwt et cloudflareAccess s'ils sont là. callbackUrl : l'adresse de /v1/reports vue du navigateur (celle du
   * relais dans le back de l'app), où Multica renvoie après la connexion.
   */
  login: z
    .strictObject({
      callbackUrl: z.url().refine((url) => {
        const { protocol, hostname, hash } = new URL(url);
        return !hash && (protocol === "https:" || (protocol === "http:" && isLoopback(hostname.replace(/^\[|\]$/g, ""))));
      }, "https obligatoire, sauf sur localhost"),
    })
    .optional(),
});

const Config = z
  .object({
    locale: z.enum(["fr", "en"]).default("en"),
    /** Connexion des testeurs avec Multica (projects.<clé>.login). sessionHours : durée d'une session, 30 jours par défaut (comme Multica). */
    login: z.strictObject({ sessionHours: z.number().positive().max(24 * 365).optional() }).optional(),
    /** Outil de tickets. memory : tickets gardés en mémoire et visibles sur /tickets (essais locaux). */
    provider: z.enum(["multica", "github", "gitlab", "jira", "linear", "memory"]).default("multica"),
    multica: z.object({ apiUrl: z.url(), workspace: z.string().min(1), webUrl: z.url().optional() }).optional(),
    github: z.object({ apiUrl: z.url().optional() }).optional(),
    gitlab: z.object({ apiUrl: z.url().optional() }).optional(),
    jira: z
      .object({
        baseUrl: z.url(),
        /** Jira Cloud : e-mail du compte du jeton (authentification Basic). Absent : jeton Bearer (Data Center). */
        email: z.string().optional(),
        deployment: z.enum(["cloud", "datacenter"]).optional(),
        webUrl: z.url().optional(),
      })
      .optional(),
    linear: z.object({ apiUrl: z.url().optional() }).optional(),
    /** URL publique du hub, pour les liens vers les tickets en mode memory. Défaut : http://localhost:PORT */
    publicUrl: z.url().optional(),
    /** Un projet par app, par clé (data-project ou project du snapticket.config.json) ; "*" sert à toutes les autres. */
    projects: z.record(z.string(), Project).refine((p) => Object.keys(p).length > 0, "Au moins un projet"),
    cloudflareAccess: z
      .object({ teamDomain: z.string(), audience: z.union([z.string(), z.array(z.string())]) })
      .optional(),
    /**
     * Auteur vérifié par un jeton signé (Authorization: Bearer), pour une app sans Cloudflare Access.
     * Avec jwksUrl : jetons d'un SSO (OIDC). Sans : jetons HS256 signés par le back de l'app avec le secret
     * partagé SNAPTICKET_JWT_SECRET, lu dans l'environnement seulement.
     */
    jwt: Jwt.optional(),
    requireIdentity: z.boolean().default(false),
    /** Retours par IP et par projet. Défaut : 30 par heure. */
    rateLimit: RateLimit.optional(),
    /** Garde-fous des questions et réponses de la recette. Défaut : 30 par heure, 10 par ticket, 3 sans réponse. */
    discussion: z
      .union([
        z.literal(false),
        z.strictObject({
          perHour: z.number().int().positive().optional(),
          perTicket: z.number().int().positive().optional(),
          unanswered: z.number().int().positive().optional(),
        }),
      ])
      .optional(),
    /** Requêtes de consultation (doublons, « Mes retours ») par IP et par projet. Défaut : 120 / 10 min. */
    lookupRateLimit: RateLimit.optional(),
    /** Captures par retour (1 à 20). Défaut : 5. */
    maxScreenshots: z.number().int().min(1).max(20).optional(),
    /**
     * Retours traités en même temps (au-delà : 503, le widget réessaie). Défaut : 16. Mémoire au pire :
     * environ 2 × 10 Mo par retour en cours ; sur un conteneur limité à 256 Mo, mettez 8.
     */
    maxConcurrent: z.number().int().min(1).max(64).optional(),
    /**
     * true quand les retours passent par le back de l'app (relais) : l'IP du testeur est alors celle qu'il
     * transmet. Derrière un proxy interne (Ingress interne, nginx) : true = un, ou leur nombre.
     * false (défaut) : IP de la socket.
     */
    trustProxy: z.union([z.boolean(), z.number().int().min(0).max(10)]).default(false),
    /** En-tête d'IP posé par un proxy interne, ex. "x-real-ip". */
    ipHeader: z.string().regex(/^[a-z0-9-]+$/i).optional(),
    /**
     * Dossier de données (ou SNAPTICKET_DATA_DIR) : la mémoire des tickets (doublons, « Mes retours »)
     * y est écrite et survit aux redémarrages. Absent : gardée en mémoire seulement.
     */
    dataDir: z.string().min(1).optional(),
    /** Nombre maximal de tickets gardés en mode memory (les plus anciens sont oubliés). */
    memoryLimit: z.number().int().positive().max(10_000).default(200),
    /**
     * Dictée transcrite par le hub : whisper-server (whisper.cpp) à côté, souvent "${WHISPER_URL}". Le son
     * des testeurs y part par morceaux, n'est jamais gardé, et seul le texte revient. Absente : le widget
     * garde la reconnaissance du navigateur.
     */
    transcription: z
      .strictObject({
        /** URL de whisper-server : http://whisper:8080 (Compose), http://localhost:8080 (même pod). */
        url: z.url({ protocol: /^https?$/ }),
        /** Attente et transcription d'un morceau (au-delà : 504). Défaut : 30 s. */
        timeoutMs: z.number().int().min(1000).max(300_000).optional(),
        /** Morceaux transcrits en même temps. Défaut : 2. */
        maxConcurrent: z.number().int().min(1).max(64).optional(),
        /** Morceaux en attente ; au-delà : 503, le widget réessaie. Défaut : 8. */
        maxQueue: z.number().int().min(0).max(1000).optional(),
        /** Morceaux par IP et par projet. Défaut : 200 / 10 min. false : pas de limite. */
        rateLimit: RateLimit.optional(),
        /** Texte affiché pendant que le testeur parle. false : à la fin de chaque passage. Défaut : true. */
        live: z.boolean().optional(),
      })
      .optional(),
  })
  .refine((c) => c.provider !== "multica" || c.multica, {
    message: "La section multica est requise avec provider: multica",
    path: ["multica"],
  })
  .refine((c) => c.provider !== "jira" || c.jira, {
    message: "La section jira (baseUrl) est requise avec provider: jira",
    path: ["jira"],
  });

/** Variable d'environnement du secret de chaque outil. */
const SECRET_ENV: Record<Exclude<ProviderName, "memory">, string> = {
  multica: "MULTICA_TOKEN",
  github: "GITHUB_TOKEN",
  gitlab: "GITLAB_TOKEN",
  jira: "JIRA_TOKEN",
  linear: "LINEAR_API_KEY",
};

export type HubConfig = z.infer<typeof Config> & {
  port: number;
  /** Adresse d'écoute. Défaut : 127.0.0.1 en mode memory (essais locaux), 0.0.0.0 sinon. */
  host: string;
  /** Secret partagé avec le back de l'app (jwt sans jwksUrl). */
  jwtSecret?: string;
  /** Secrets des projets qui ont leur propre jwt, par clé de projet. */
  projectJwtSecrets: Record<string, string>;
  /** Secret de l'outil de tickets, lu dans l'environnement. Absent en mode memory. */
  token?: string;
  /** En-têtes ajoutés aux appels à l'outil (service token Cloudflare Access devant Multica). */
  providerHeaders: Record<string, string>;
};

/** appTarget sans liste de projets : l'app vise tout ce que le jeton atteint. */
const targetsAnyProject = (appTarget: HubConfig["projects"][string]["appTarget"]) =>
  appTarget === true || (typeof appTarget === "object" && !appTarget.projectIds);

/** Auteur exigé pour ce projet : partout, ou parce qu'il a son propre jeton. */
const needsAuthor = (config: Pick<HubConfig, "requireIdentity">, project: HubConfig["projects"][string]) =>
  config.requireIdentity || !!project.jwt || !!project.login;

/** Variable d'environnement du secret d'un projet : mon-app → SNAPTICKET_JWT_SECRET_MON_APP. */
const projectSecretEnv = (key: string) => `SNAPTICKET_JWT_SECRET_${key.toUpperCase().replace(/[^A-Z0-9]+/g, "_")}`;

/** Secret HS256 lu dans l'environnement, assez long pour ne pas se deviner. */
function readJwtSecret(env: NodeJS.ProcessEnv, name: string, where: string): string {
  const secret = env[name] ?? "";
  if (Buffer.byteLength(secret) < MIN_JWT_SECRET_BYTES) {
    throw new Error(`${name} est requis avec ${where} sans jwksUrl : ${MIN_JWT_SECRET_BYTES} caractères aléatoires au moins`);
  }
  return secret;
}

/** Avertissements de configuration affichés au démarrage. */
export function configWarnings(config: HubConfig): string[] {
  const warnings: string[] = [];
  const open = Object.values(config.projects).some((project) => !needsAuthor(config, project));
  // Internet est toujours refusé (internal.ts). Sur le réseau interne, une origine se falsifie hors d'un
  // navigateur : seul un auteur vérifié prouve qui écrit.
  if (open && !isLoopback(config.host)) {
    warnings.push(
      "requireIdentity désactivé : quiconque joint le hub depuis le réseau interne peut créer des tickets",
    );
    if (config.rateLimit === false) warnings.push("rateLimit désactivé sur un hub sans auteur vérifié : rien ne limite le nombre de tickets");
  }
  if (!config.dataDir && config.provider !== "memory") {
    warnings.push("pas de dataDir : doublons et « Mes retours » sont oubliés à chaque redémarrage");
  }
  if (config.multica && !config.multica.webUrl && Object.values(config.projects).some((project) => project.login)) {
    warnings.push("login sans multica.webUrl : si le site de Multica n'a pas la même adresse que son API, la connexion y sera refusée");
  }
  const guarded = Object.keys(config.projects).filter((name) => config.projects[name]!.jwt);
  for (const [name, project] of Object.entries(config.projects)) {
    if (guarded.some((other) => other !== name) && targetsAnyProject(project.appTarget)) {
      warnings.push(`${name} : appTarget sans projectIds : cette app peut créer des tickets dans les projets des autres`);
    }
    const verified = Boolean(project.jwt || project.login || config.cloudflareAccess || config.jwt);
    if (project.origins?.includes("*")) {
      warnings.push(
        name === "*"
          ? `* : origins ["*"] accepte les rapports de n'importe quel site, sous n'importe quel nom de projet`
          : `${name} : origins ["*"] accepte les rapports de n'importe quel site`,
      );
    }
    if (project.appTarget && !needsAuthor(config, project)) {
      const reach = targetsAnyProject(project.appTarget)
        ? "n'importe quel projet du workspace"
        : "n'importe lequel des projets de appTarget.projectIds";
      warnings.push(`${name} : appTarget sans requireIdentity : quiconque joint le hub peut viser ${reach}`);
    }
    if (project.allowUnverifiedReview && !needsAuthor(config, project) && project.origins?.includes("*")) {
      warnings.push(`${name} : allowUnverifiedReview avec origins ["*"] : tout site ouvert depuis le réseau interne peut lire les tickets de la colonne`);
    }
    if (config.provider !== "multica") continue;
    if (project.target.review && !verified && !project.allowUnverifiedReview) {
      warnings.push(`${name} : cahier de recette (review) sans identité vérifiée (jwt ou cloudflareAccess) : il reste fermé`);
    }
    if (project.target.allowUnverifiedAgent) {
      warnings.push(`${name} : allowUnverifiedAgent confie à l'agent des consignes écrites par n'importe qui`);
    } else if (project.target.agentId && !verified) {
      warnings.push(
        `${name} : agentId configuré sans identité vérifiée (jwt ou cloudflareAccess) : les tickets restent non assignés`,
      );
    }
  }
  return warnings;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): HubConfig {
  const raw = env.SNAPTICKET_CONFIG_JSON ?? (env.SNAPTICKET_CONFIG ? readFileSync(env.SNAPTICKET_CONFIG, "utf8") : null);
  if (!raw) throw new Error("SNAPTICKET_CONFIG (chemin) ou SNAPTICKET_CONFIG_JSON est requis");
  const config = Config.parse(interpolateEnv(parseJsonc(raw), env));

  // Cible de chaque projet, validée selon l'outil choisi.
  const schema = TARGETS[config.provider];
  for (const [name, project] of Object.entries(config.projects)) {
    const result = schema.safeParse(project.target);
    if (!result.success) {
      throw new Error(`projects.${name}.target (${config.provider}) : ${z.prettifyError(result.error)}`);
    }
    project.target = result.data as Record<string, unknown>;
    // Sans liste, seul l'hôte de la requête compterait : une page piégée dont le nom de domaine se met à pointer vers
    // le hub (DNS rebinding) lirait les tickets depuis le navigateur d'un membre de l'équipe.
    if (!project.origins?.length) throw new Error(`projects.${name}.origins est requis : les adresses de recette de l'app, par exemple ["https://preprod.mon-app.fr"]`);
    project.allowUnverifiedReview ??= !project.origins?.includes("*");
  }

  let token: string | undefined;
  if (config.provider !== "memory") {
    const name = SECRET_ENV[config.provider];
    token = env[name];
    if (!token) throw new Error(`${name} est requis avec provider: ${config.provider}`);
  }

  // Le mode memory garde les tickets et leurs captures sans authentification sur /tickets :
  // c'est un outil d'essai local, jamais un déploiement.
  if (config.provider === "memory" && env.NODE_ENV === "production" && env.SNAPTICKET_ALLOW_MEMORY !== "1") {
    throw new Error("provider: memory est réservé aux essais locaux (NODE_ENV=production)");
  }

  const host = env.HOST ?? (config.provider === "memory" ? "127.0.0.1" : "0.0.0.0");
  if (isIP(host) && host !== "0.0.0.0" && host !== "::" && !isInternalAddress(host)) {
    throw new Error(`HOST=${host} est une adresse publique : le hub n'écoute que sur un réseau interne`);
  }

  // Exiger un auteur vérifié sans moyen de le vérifier refuserait tous les retours.
  if (config.requireIdentity && !config.jwt && !config.cloudflareAccess && Object.values(config.projects).some((project) => !project.jwt)) {
    throw new Error("requireIdentity demande jwt ou cloudflareAccess, pour vérifier l'auteur");
  }
  const jwtSecret = config.jwt && !config.jwt.jwksUrl ? readJwtSecret(env, "SNAPTICKET_JWT_SECRET", "jwt") : undefined;

  for (const [name, project] of Object.entries(config.projects)) {
    if (!project.login) continue;
    if (config.provider !== "multica") throw new Error(`projects.${name}.login : la connexion ne marche qu'avec Multica`);
    if (project.origins?.includes("*")) throw new Error(`projects.${name}.login est incompatible avec origins ["*"] : listez les adresses de recette`);
  }

  // Un secret par projet. Deux projets au même secret n'en font qu'un : chacun pourrait signer pour l'autre.
  const projectJwtSecrets: Record<string, string> = {};
  const owners = new Map(jwtSecret ? [[jwtSecret, "SNAPTICKET_JWT_SECRET"]] : []);
  // Même chose avec un SSO : à audience égale, le jeton d'une app ouvrirait l'autre.
  const audiences = new Map<string, string>();
  const claim = (jwt: NonNullable<HubConfig["jwt"]>, where: string) => {
    for (const audience of [jwt.audience].flat()) {
      const key = `${jwt.jwksUrl}\n${audience}`;
      const other = audiences.get(key);
      if (other) throw new Error(`${where} et ${other} acceptent les mêmes jetons (audience "${audience}") : donnez la sienne à chaque projet`);
      audiences.set(key, where);
    }
  };
  if (config.jwt?.jwksUrl) claim(config.jwt, "jwt");
  for (const [name, project] of Object.entries(config.projects)) {
    if (!project.jwt) continue;
    if (name === "*") throw new Error(`projects."*".jwt : cette entrée sert à plusieurs apps, écrivez jwt à la racine`);
    if (project.origins?.includes("*")) throw new Error(`projects.${name}.jwt est incompatible avec origins ["*"] : listez les adresses de recette`);
    if (project.jwt.jwksUrl) {
      claim(project.jwt, `projects.${name}.jwt`);
      continue;
    }
    const variable = projectSecretEnv(name);
    const secret = readJwtSecret(env, variable, `projects.${name}.jwt`);
    const owner = owners.get(secret);
    if (owner) throw new Error(`${variable} et ${owner} ont le même secret : donnez le sien à chaque projet`);
    owners.set(secret, variable);
    projectJwtSecrets[name] = secret;
  }

  // Refus de démarrer : hub joignable du réseau, auteur non vérifié, et une app libre de viser n'importe quel
  // projet. Le navigateur choisit alors la destination, donc quiconque joint le hub écrit partout. Hors
  // Multica, une app ne choisit jamais la destination.
  if (config.provider === "multica" && !isLoopback(host)) {
    const open = Object.entries(config.projects).find(([, project]) => targetsAnyProject(project.appTarget) && !needsAuthor(config, project));
    if (open) {
      throw new Error(
        `projects.${open[0]}.appTarget : quiconque joint le hub pourrait créer des tickets dans n'importe quel projet Multica. ` +
          `Vérifiez les auteurs ("requireIdentity": true, avec jwt ou cloudflareAccess), ou listez les projets permis ("appTarget": { "projectIds": [...] })`,
      );
    }
  }

  // Optionnel : service token Cloudflare Access si l'API Multica est derrière Access.
  const providerHeaders: Record<string, string> = {};
  if (env.MULTICA_CF_ACCESS_CLIENT_ID && env.MULTICA_CF_ACCESS_CLIENT_SECRET) {
    providerHeaders["CF-Access-Client-Id"] = env.MULTICA_CF_ACCESS_CLIENT_ID;
    providerHeaders["CF-Access-Client-Secret"] = env.MULTICA_CF_ACCESS_CLIENT_SECRET;
  }

  const dataDir = env.SNAPTICKET_DATA_DIR ?? config.dataDir;
  return {
    ...config,
    ...(dataDir && { dataDir }),
    port: Number(env.PORT ?? 3000),
    host,
    ...(token && { token }),
    ...(jwtSecret && { jwtSecret }),
    projectJwtSecrets,
    providerHeaders,
  };
}
