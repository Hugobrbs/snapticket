# Snapticket

Les retours de recette, directement en tickets.

Sur une app en recette, le testeur clique sur **Signaler**, puis sur un élément, ou dessine une zone. Il choisit le type de retour (bug, amélioration, idée, question), écrit deux lignes et envoie. Le ticket arrive dans **Multica, GitHub, GitLab, Jira ou Linear** avec tout le contexte :
- la capture, que le testeur peut annoter (flèche, cadre, texte, flou) ;
- les **étapes qui ont mené au problème** (clics, champs, navigations, sans aucune valeur saisie) ;
- la page et l'élément ciblé (jusqu'au fichier source et à la ligne) ;
- le navigateur ;
- les erreurs console et les requêtes en échec.

Côté testeur :
- **« Déjà signalé ? »** : le widget propose les tickets proches, pour commenter au lieu de créer un doublon.
- **« Mes retours »** : le testeur suit ses tickets, et valide ou rouvre ceux qui sont à revalider.
- **Plusieurs captures par retour** : jusqu'à 5 zones, sur plusieurs pages, chacune avec sa légende.
- **Dictée** : le testeur décrit le problème à voix haute en utilisant l'app, ajoute des captures s'il le veut, et l'agent Multica rédige le ticket. La reconnaissance tourne sur l'appareil (Chrome récent, sous Windows, macOS et Linux) ; ailleurs, un message conseille Chrome.
- **Hors ligne** : un retour envoyé sans réseau part dès que la connexion revient.
- Le widget reste utilisable dans les modales, menus, popovers et en plein écran de l'app.

```
App en recette ──(widget)──▶ Hub Snapticket ──(jeton, côté serveur)──▶ Multica, GitHub, GitLab, Jira, Linear
```

Marche avec n'importe quel front : React, Next.js, Vue, Nuxt, Angular, Svelte, Solid, Astro, ou une simple page HTML.

---

## 1. Déployer le hub

Le hub reçoit les retours et crée les tickets. Il garde le jeton Multica : le navigateur ne le voit jamais.

**`snapticket.json`** (aucun secret dedans) :

```json
{
  "locale": "fr",
  "multica": {
    "apiUrl": "https://api.multica.example.com",
    "workspace": "mon-equipe",
    "webUrl": "https://multica.example.com"
  },
  "projects": {
    "mon-app": {
      "origins": ["https://preprod.mon-app.fr"],
      "target": {
        "projectId": "2b7c4c1e-8d3f-4a6b-9f10-5e2d7a1c9b40",
        "agentId": "9d0e6f3a-1b2c-4d5e-8f70-a1b2c3d4e5f6"
      }
    }
  }
}
```

```bash
docker run -p 3000:3000 -v snapticket-data:/data \
  -e MULTICA_TOKEN=mul_xxx -e SNAPTICKET_CONFIG_JSON="$(cat snapticket.json)" \
  ghcr.io/hugobrbs/snapticket-hub:0.1
```

- L'image est publiée à chaque version, pour amd64 et arm64, avec sa provenance signée. Pour la construire soi-même : `docker build -f apps/hub/Dockerfile -t snapticket-hub .`
- Le volume `/data` garde la mémoire des tickets (doublons, « Mes retours ») entre deux redémarrages.
- **Kubernetes** : un Deployment d'une seule réplique, le jeton dans un Secret, la config dans une ConfigMap montée en fichier (`SNAPTICKET_CONFIG=/config/snapticket.json`), un volume persistant sur `/data` et une Ingress HTTPS. Le hub peut appeler l'API Multica par son adresse interne au cluster.

**Viser le bon Multica :**

| Valeur | Où la trouver |
|---|---|
| `multica.apiUrl` | L'URL de l'API de votre instance Multica. |
| `multica.workspace` | Le slug du workspace, visible dans l'URL de Multica. |
| `multica.webUrl` | L'URL de l'interface, pour le lien renvoyé au testeur. |
| `MULTICA_TOKEN` | Un jeton personnel (**Settings → Tokens**) du compte qui créera les tickets. Il se passe dans l'environnement, jamais dans le fichier. |
| `projectId`, `agentId` | Les UUID du projet et de l'agent dans Multica (dans l'URL de leur page). |

**Un autre outil ?** Indiquez `"provider": "github"`, `"gitlab"`, `"jira"` ou `"linear"`, et passez son secret dans l'environnement (`GITHUB_TOKEN`, `GITLAB_TOKEN`, `JIRA_TOKEN` ou `LINEAR_API_KEY`). La cible de chaque projet est décrite dans la [référence](docs/reference.md#outils-de-tickets).

Pour essayer sans aucun outil, utilisez `"provider": "memory"`. Les tickets s'affichent alors sur `http://localhost:3000/tickets`.

## 2. Ajouter le widget

Le hub sert le widget sur `/snapticket.js` : rien à installer dans l'app, quelle que soit la stack.

**Page HTML ou rendu serveur** (Symfony, Rails, Django, Laravel, WordPress…) :

```html
<script src="https://snapticket.example.com/snapticket.js"
        data-endpoint="https://snapticket.example.com/v1/reports"
        data-project="mon-app" data-env="preprod" defer></script>
```

**React, Vue, Angular, Svelte…** : chargez le script au démarrage de l'app, seulement si l'URL du hub est définie, puis passez-lui l'utilisateur connecté :

```ts
// main.ts : VITE_SNAPTICKET_URL n'est définie qu'en préprod
// (NEXT_PUBLIC_SNAPTICKET_URL avec Next.js, environment.snapticketUrl avec Angular…).
const hub = import.meta.env.VITE_SNAPTICKET_URL;
if (hub) {
  const script = Object.assign(document.createElement("script"), { src: `${hub}/snapticket.js` });
  script.onload = () => {
    const snapticket = window.Snapticket.init({ endpoint: `${hub}/v1/reports`, project: "mon-app", env: "preprod" });
    auth.onChange((user) => snapticket.setUser(user && { name: user.name, email: user.email }));
  };
  document.head.append(script);
}
```

En TypeScript, déclarez le global une fois : `declare global { interface Window { Snapticket: any } }`.

Si l'app a une CSP, ajoutez le domaine du hub à `script-src` et `connect-src`.

### Config dans le projet

Les réglages du widget et la cible des tickets peuvent vivre dans le code de chaque app, dans un `snapticket.config.json` versionné. Le hub reste unique pour toute l'organisation : une nouvelle app n'y change rien (entrée `"*"`, voir la [section 5](#5-configuration-complète-du-hub)).

```jsonc
// public/snapticket.config.json, servi par l'app
{
  "$schema": "https://snapticket.example.com/snapticket.schema.json", // autocomplétion, servie par le hub
  "project": "mon-app",            // clé du projet dans le hub (ou son entrée "*")
  "locale": "fr",
  "position": "bottom-right",
  "accentColor": "#45277F",
  "maxCaptures": 5,                // le hub doit en accepter autant (maxScreenshots)
  "dictation": { "lang": "fr-FR" },
  "types": [{ "id": "bug", "severity": true }, { "id": "improvement" }, { "id": "idea" }, { "id": "question" }],

  // Où et comment créer les tickets. Le hub doit l'autoriser (appTarget), sinon les retours sont refusés.
  "target": {
    "projectId": "2b7c4c1e-8d3f-4a6b-9f10-5e2d7a1c9b40", // projet Multica de l'app
    "agentId": "9d0e6f3a-1b2c-4d5e-8f70-a1b2c3d4e5f6",   // assigné seulement si l'auteur est vérifié
    // Colonne, priorité, labels et agent par type, fusionnés avec le routage du hub champ par champ.
    "routing": {
      "bug": { "status": "todo", "priority": "high", "labels": ["bug"] },
      "idea": { "status": "backlog" }
    },
    "reopenStatus": "todo",    // colonne d'un ticket rouvert (« Toujours KO »)
    "dictationLabel": "dictée" // libellé des tickets dictés
  }
}
```

Le vrai fichier est du JSON strict, sans commentaires : l'éditeur affiche les mêmes explications grâce à `$schema`.

- **Balise du hub** : `data-config="/snapticket.config.json"` à la place de `data-project`. Les autres `data-*` l'emportent sur le fichier, qui n'est lu que sur l'origine de la page.
- **React, Vue, Angular…** : importez le fichier, puis ``window.Snapticket.init({ ...config, endpoint: `${hub}/v1/reports` })``.
- L'endpoint, l'activation (section 3) et l'utilisateur restent dans le code ou l'environnement de l'app.
- Avec GitHub, GitLab, Jira ou Linear, `target` ne règle que les labels et statuts par type : le dépôt, le projet ou l'équipe restent dans le hub ([détail](docs/reference.md#config-dans-le-projet)).

## 3. Activer seulement en préprod

Deux verrous indépendants :

1. **Le front ne charge le widget qu'en recette.** La balise `<script>` n'est ajoutée qu'en préprod, ou la variable (`VITE_SNAPTICKET_URL`, `NEXT_PUBLIC_SNAPTICKET_URL`, `environment.snapticketUrl`…) n'est définie que dans l'environnement de préprod.
2. **Le hub n'accepte que les origines listées.** `origins` ne contient que les URL de recette. Si le widget part en production par erreur, le hub répond `403` et aucun ticket n'est créé.

## 4. Agent Multica et identité

Le hub est joignable depuis le navigateur. Pour qu'un inconnu ne puisse pas donner de consignes à un agent, **l'agent n'est assigné que si l'auteur est vérifié**. On vérifie l'auteur avec `cloudflareAccess` dans la config du hub, ou avec `identify` dans une route serveur. Les autres retours arrivent non assignés, pour un tri humain.

Par défaut :
- un bug part en `todo` et lance l'agent ;
- une amélioration va en backlog, assignée sans lancer l'agent ;
- une idée ou une question va en backlog, non assignée.

Tout se règle dans `target.routing` : par projet dans le hub, ou par l'app dans son `snapticket.config.json`.

## 5. Configuration complète du hub

Toutes les options du fichier, avec leurs valeurs par défaut. Les commentaires et les virgules finales sont permis, comme dans un `tsconfig.json`. Seuls `projects` et la section de l'outil choisi sont obligatoires.

Toute chaîne peut lire une variable d'environnement : `"${MULTICA_WORKSPACE}"`, ou `"${APP_ORIGIN:-http://localhost:5173}"` avec une valeur par défaut. Le même fichier sert alors partout (ConfigMap, image), et seules les variables changent d'un environnement à l'autre. Une variable requise absente ou vide arrête le hub au démarrage, avec son nom.

```jsonc
// snapticket.json : aucun secret ici, les jetons passent par l'environnement.
{
  // Langue des tickets et des messages : "fr" ou "en". Défaut : "en".
  "locale": "fr",

  // Outil de tickets : "multica" (défaut), "github", "gitlab", "jira", "linear",
  // ou "memory" pour essayer sans outil (tickets visibles sur /tickets, jamais en production).
  "provider": "multica",

  // Multica. Jeton : MULTICA_TOKEN.
  "multica": {
    "apiUrl": "https://api.multica.example.com", // ou l'adresse interne du cluster si le hub tourne à côté de Multica
    "workspace": "mon-equipe",                    // slug du workspace, visible dans l'URL de Multica
    "webUrl": "https://multica.example.com",      // pour le lien renvoyé au testeur
  },

  // Les autres outils : seule la section désignée par "provider" est lue.
  "github": { "apiUrl": "https://api.github.com" },    // GITHUB_TOKEN. GitHub Enterprise : https://ghe.example.com/api/v3
  "gitlab": { "apiUrl": "https://gitlab.com/api/v4" }, // GITLAB_TOKEN. Auto-hébergé : https://gitlab.example.com/api/v4
  "jira": {                                            // JIRA_TOKEN
    "baseUrl": "https://mon-equipe.atlassian.net",
    "email": "robot@example.com", // Jira Cloud : e-mail du compte du jeton. Sans e-mail : jeton personnel (Data Center)
    "deployment": "cloud",        // "cloud" ou "datacenter". Défaut : cloud avec un e-mail ou un site atlassian.net
    "webUrl": "https://mon-equipe.atlassian.net",
  },
  "linear": { "apiUrl": "https://api.linear.app/graphql" }, // LINEAR_API_KEY

  // Un projet par app (ou par app et environnement). La clé est le data-project du widget.
  "projects": {
    "mon-app": {
      // Sites autorisés à envoyer des retours : les URL de recette, jamais la production.
      // Joker de sous-domaine permis. ["*"] accepte n'importe quel site, sans identité vérifiée (déconseillé).
      "origins": ["https://preprod.mon-app.fr", "https://*.preview.mon-app.fr"],

      // Où et comment créer les tickets. Ici Multica ; les cibles des autres outils sont plus bas.
      "target": {
        "projectId": "2b7c4c1e-8d3f-4a6b-9f10-5e2d7a1c9b40", // UUID du projet dans le workspace
        "agentId": "9d0e6f3a-1b2c-4d5e-8f70-a1b2c3d4e5f6",   // UUID de l'agent qui reçoit les tickets (auteur vérifié seulement)

        // Par type de retour : colonne de départ (statut), priorité, labels, agent assigné ou non,
        // lancé tout de suite ou en attente. Seul ce qui change par rapport aux défauts est à écrire.
        //   Statuts : backlog, todo, in_progress, in_review, done, blocked, cancelled.
        //   Priorités : urgent, high, medium, low, none. Sans priorité fixée, un bug suit la gravité choisie.
        // Les clés sont les types de retour du widget, y compris des types personnalisés.
        "routing": {
          "bug": { "status": "todo", "assignAgent": true, "runAgent": true, "labels": ["bug", "recette"] },
          "improvement": { "status": "backlog", "priority": "medium", "assignAgent": true, "runAgent": false, "labels": ["improvement"] },
          "idea": { "status": "backlog", "priority": "low", "assignAgent": false, "labels": ["idea"] },
          "question": { "status": "backlog", "priority": "none", "assignAgent": false, "labels": ["question"] },
        },

        "reopenStatus": "todo",        // statut d'un ticket rouvert par le testeur (« Toujours KO »). Défaut : todo
        "allowUnverifiedAgent": false, // true : l'agent reçoit aussi les retours d'auteurs non vérifiés. Dangereux si le hub est public
      },

      // Retours dictés à la voix : consigne de l'équipe placée en tête du ticket, pour l'agent.
      // Texte de confiance, écrit ici et jamais par un testeur. Défaut : aucune.
      "dictationBrief": "Reformule la dictée en ticket : étapes, résultat attendu, résultat obtenu. Appuie-toi sur les captures.",
      // Libellé ajouté aux tickets dictés. Défaut : "dictée" (fr) ou "dictation" (en). false : aucun.
      "dictationLabel": "dictée",
    },

    // Toute app sans entrée à son nom : un seul hub pour toute l'organisation, chaque app réglée par son
    // snapticket.config.json. Même contrôle d'origine ; limite de débit par clé de projet réelle.
    "*": {
      "origins": ["https://*.example.com", "http://localhost:5173"],
      // L'app choisit sa cible (projet, colonnes, labels…), fusionnée sur "target" ci-dessous. true, ou
      // { "projectIds": […] } pour limiter les projets qu'elle peut viser. Défaut : false (retour refusé).
      // À réserver à un hub aux auteurs vérifiés (cloudflareAccess, requireIdentity).
      "appTarget": { "projectIds": ["2b7c4c1e-8d3f-4a6b-9f10-5e2d7a1c9b40"] },
      "target": { "routing": { "bug": { "labels": ["bug", "recette"] } } }, // défauts de toutes les apps
      // Jamais choisie par l'app : la consigne de confiance reste ici, pour toutes les apps.
      "dictationBrief": "Reformule la dictée en ticket : étapes, résultat attendu, résultat obtenu.",
    },
  },

  // Auteur vérifié par Cloudflare Access. Sans auteur vérifié, l'agent n'est jamais assigné.
  "cloudflareAccess": { "teamDomain": "mon-equipe.cloudflareaccess.com", "audience": "AUD-de-l-application" },
  "requireIdentity": false, // true : refuse tout retour sans auteur vérifié

  // Retours par IP et par projet. false : pas de limite. Défaut : 30 par 10 min.
  "rateLimit": { "max": 30, "windowMs": 600000 },
  // Consultations (« Déjà signalé ? », « Mes retours ») par IP et par projet. Défaut : 120 par 10 min.
  "lookupRateLimit": { "max": 120, "windowMs": 600000 },

  // Captures par retour, de 1 à 20. Défaut : 5.
  "maxScreenshots": 5,
  // Retours traités en même temps ; au-delà, le widget réessaie un peu plus tard. Défaut : 16.
  // Compter environ 20 Mo de mémoire par retour en cours : 8 suffit pour un conteneur limité à 256 Mo.
  "maxConcurrent": 16,

  // IP du client derrière un proxy (Ingress, nginx, Railway…) : true pour un proxy, ou leur nombre.
  // Seulement si le hub n'est joignable que par ce proxy. Défaut : false (IP de la connexion).
  "trustProxy": 1,
  // Ou l'en-tête d'IP posé par la plateforme : "cf-connecting-ip" (Cloudflare), "fly-client-ip" (Fly.io).
  // "ipHeader": "cf-connecting-ip",

  // Mémoire des tickets (doublons, « Mes retours ») sur disque. L'image Docker utilise /data.
  "dataDir": "/data",

  // Mode memory seulement : URL publique du hub (liens vers les tickets) et nombre de tickets gardés.
  "publicUrl": "https://snapticket.example.com",
  "memoryLimit": 200,
}
```

**`target` des autres outils**, à mettre à la place de la cible Multica :

```jsonc
// GitHub : jeton à grain fin, droits Issues et Contents en écriture.
"target": {
  "owner": "mon-org",
  "repo": "mon-app",
  "labels": { "bug": ["bug"], "improvement": ["enhancement"], "idea": ["idea"], "question": ["question"] },
  "assignees": ["alice"],            // Copilot n'est assigné que pour un auteur vérifié
  "toValidateLabel": "to-validate",  // label qui passe le ticket en « à valider » pour le testeur (défaut)
  "allowPublicScreenshots": false,   // dépôt public : captures publiées seulement si true
}

// GitLab : jeton de projet ou personnel, scope api.
"target": {
  "projectId": "mon-groupe/mon-app", // chemin du projet, ou son id numérique
  "labels": { "bug": ["bug"], "idea": ["idée"] },
  "toValidateLabel": "to-validate",
}

// Jira : noms tels qu'ils apparaissent dans Jira.
"target": {
  "projectKey": "APP",
  "issueTypes": { "bug": "Bug", "improvement": "Story", "idea": "Story", "question": "Task" }, // défaut : Bug, sinon Task
  "labels": { "bug": ["recette"] },
  "priorities": { "blocking": "Highest", "major": "High", "minor": "Low" },                    // false : ne jamais fixer la priorité
  "toValidateStatus": "In Review",                          // statut qui veut dire « corrigé, à revalider »
  "transitions": { "done": "Terminé", "reopened": "À faire" }, // sinon choisies d'après la catégorie du statut
}

// Linear
"target": {
  "teamId": "UUID-de-l-equipe",
  "projectId": "UUID-du-projet",       // facultatif
  "labelIds": { "bug": ["UUID-du-label"] },
  "toValidateState": "In Review",      // état qui veut dire « corrigé, à revalider »
}
```

**Variables d'environnement**

| Variable | Rôle |
|---|---|
| `SNAPTICKET_CONFIG` ou `SNAPTICKET_CONFIG_JSON` | Chemin du fichier, ou son contenu. |
| `MULTICA_TOKEN`, `GITHUB_TOKEN`, `GITLAB_TOKEN`, `JIRA_TOKEN`, `LINEAR_API_KEY` | Le secret de l'outil choisi. |
| `MULTICA_CF_ACCESS_CLIENT_ID`, `MULTICA_CF_ACCESS_CLIENT_SECRET` | Service token, si l'API Multica est derrière Cloudflare Access. |
| `PORT`, `HOST` | Écoute du hub. Défaut : `3000`, sur `0.0.0.0` (`127.0.0.1` en mode memory). |
| `SNAPTICKET_DATA_DIR` | Remplace `dataDir`. Vaut `/data` dans l'image Docker. |

## Aller plus loin

- [Toutes les options](docs/reference.md) : widget, hub, route serveur sans hub (Next.js, Hono, Express), fichier source et ligne dans les tickets, masquage des données sensibles.
- Des paquets pour React, Vue, Angular et les autres frameworks sont prêts dans le dépôt (`packages/`), mais pas publiés sur npm : la balise du hub suffit.
- [Sécurité](SECURITY.md) : ce qui est protégé, et comment signaler une faille.

## Développement

```bash
pnpm install && pnpm build && pnpm test
pnpm demo   # http://localhost:4848
```

## Licence

[MIT](LICENSE)
