# Snapticket

Les retours de recette, directement en tickets.

![Le formulaire de retour, ouvert sur une app en recette : la capture à gauche, le type, le titre et la description à droite](docs/images/formulaire.png)

Sur une app en recette, le testeur clique sur **Signaler**, puis sur un élément, ou dessine une zone. Il choisit le type de retour (bug, amélioration, idée, question), écrit deux lignes et envoie. Le ticket arrive dans **Multica, GitHub, GitLab, Jira ou Linear** avec tout le contexte :
- la capture, que le testeur peut annoter (flèche, cadre, texte, flou) ;
- les **étapes qui ont mené au problème** (clics, champs, navigations, sans aucune valeur saisie) ;
- la page et l'élément ciblé (jusqu'au fichier source et à la ligne) ;
- le navigateur ;
- les erreurs console et les requêtes en échec.

Côté testeur :
- **Ticket existant** : le testeur cherche un ticket par son numéro ou son titre, et y ajoute son retour au lieu d'en créer un doublon.
- **« Mes retours »** : le testeur suit ses tickets, et valide ou rouvre ceux qui sont à revalider.
- **« Recette »** (Multica) : les tickets d'une colonne à vérifier, avec leurs critères d'acceptation, à côté de l'app. Le testeur valide, pose une question à l'agent et lit sa réponse, ou signale un bug, le tout dans le ticket existant et avec l'agent qui en a la charge (voir [Cahier de recette](#cahier-de-recette)).
- **Plusieurs captures par retour** : jusqu'à 5 zones, sur plusieurs pages, chacune avec sa légende.
- **Dictée** : le testeur décrit le problème à voix haute en utilisant l'app, ajoute des captures s'il le veut, puis crée le ticket en un clic ou le relit d'abord. L'agent Multica, s'il est assigné au ticket, le rédige. Avec whisper.cpp à côté du hub, c'est le hub qui transcrit : Chrome, Edge, Firefox et Safari, sous Windows, macOS et Linux, sans rien à installer chez le testeur (voir [Dictée transcrite par le hub](#6-dictée-transcrite-par-le-hub)). Les réponses à l'agent, dans la recette, se dictent aussi. Sans whisper.cpp, la reconnaissance tourne sur l'appareil (Chrome récent) ; ailleurs, un message conseille Chrome.
- **Hors ligne** : un retour envoyé sans réseau part dès que la connexion revient.
- **Limites visibles** : le testeur voit combien d'envois il lui reste (30 par heure par défaut), et quand reprendre.
- Le widget reste utilisable dans les modales, menus, popovers et en plein écran de l'app.

## En images

L'app et les données sont fictives.

| | |
|---|---|
| **1. Choisir l'élément**, ou dessiner une zone<br><br>![Une carte de l'app entourée en bleu, avec son fichier source](docs/images/selection.png) | **2. Ou le dire à voix haute**, en continuant d'utiliser l'app<br><br>![Le panneau de dictée affiche le texte entendu](docs/images/dictee.png) |
| **3. Le ticket arrive complet** : capture, fichier source, étapes, navigateur<br><br>![Le ticket créé, avec sa capture et son contexte](docs/images/ticket.png) | **4. Recetter les tickets livrés**, critère par critère (Multica)<br><br>![Le cahier de recette à côté de l'app](docs/images/recette.png) |

## Qui parle à qui

![Le navigateur du testeur passe par le back de l'app, qui relaie au hub sur le réseau interne. Le hub crée le ticket avec son jeton. Internet ne peut pas joindre le hub.](docs/images/infra.svg)

**Le hub n'est jamais sur Internet** : il ne répond qu'au réseau interne, et refuse le reste. Seuls ceux qui peuvent ouvrir l'app en recette l'atteignent, par elle.

Marche avec n'importe quel front : React, Next.js, Vue, Nuxt, Angular, Svelte, Solid, Astro, ou une simple page HTML.

**Sommaire** : [En images](#en-images) · [Qui parle à qui](#qui-parle-à-qui) · [Déployer le hub](#1-déployer-le-hub) · [Relier l'app au hub](#relier-lapp-au-hub) · [Ajouter le widget](#2-ajouter-le-widget) · [Config dans le projet](#config-dans-le-projet) · [Activer en préprod](#3-activer-seulement-en-préprod) · [Agent, identité et sécurité](#4-agent-multica-identité-et-sécurité) · [Config du hub](#5-configuration-complète-du-hub) · [Dictée](#6-dictée-transcrite-par-le-hub)

### Qui règle quoi

Un seul hub sert toutes les apps. Chaque app garde ses réglages dans son propre code.

| Où | Quoi | Visible dans le navigateur |
|---|---|---|
| `snapticket.config.json`, versionné dans l'app | Tout ce qui est propre au projet : bouton, charte, types de retour, captures, dictée, projet Multica, colonnes, priorités et labels | Oui : aucun secret dedans |
| Environnement de l'app | Le chemin du relais vers le hub (absent : pas de widget) et le nom de l'environnement | Oui |
| Back de l'app | La route qui relaie vers le hub, pour les utilisateurs connectés | Non |
| Config du hub | Sites autorisés, projets que les apps peuvent viser, vérification des auteurs, limites de débit, whisper-server | Non |
| Environnement du hub | Le jeton de l'outil de tickets | Non |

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
  "trustProxy": true,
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
# Sur le réseau Docker du back de l'app, sans -p : aucun port ouvert sur la machine.
docker run --name snapticket-hub --network mon-reseau -v snapticket-data:/data \
  -e MULTICA_TOKEN=mul_xxx -e SNAPTICKET_CONFIG_JSON="$(cat snapticket.json)" \
  ghcr.io/hugobrbs/snapticket-hub:0.1
```

- **La première version de l'image n'est pas encore publiée.** D'ici là, construisez-la depuis le dépôt, puis lancez `snapticket-hub` à la place de `ghcr.io/hugobrbs/snapticket-hub:0.1` : `docker build -f apps/hub/Dockerfile -t snapticket-hub .`
- Le volume `/data` garde la mémoire des tickets (doublons, « Mes retours ») entre deux redémarrages.
- **Kubernetes** : le chart [`deploy/helm/snapticket-hub`](deploy/helm/snapticket-hub/values.yaml) installe le hub et whisper.cpp dans le même pod. Le Service est interne, sans Ingress, et une `NetworkPolicy` n'ouvre le hub qu'au back des apps listées dans `clients` (le réseau du cluster doit appliquer les NetworkPolicy). Créez d'abord le Secret des jetons :

  ```bash
  kubectl create namespace snapticket
  kubectl -n snapticket create secret generic snapticket-hub --from-env-file=hub.env   # MULTICA_TOKEN, SNAPTICKET_JWT_SECRET_<CLÉ>…
  helm install snapticket-hub deploy/helm/snapticket-hub -n snapticket -f mes-valeurs.yaml
  ```

**Viser le bon Multica :**

| Valeur | Où la trouver |
|---|---|
| `multica.apiUrl` | L'URL de l'API de votre instance Multica. |
| `multica.workspace` | Le slug du workspace, visible dans l'URL de Multica. |
| `multica.webUrl` | L'adresse du site Multica, celle que vous voyez dans votre navigateur. Sert au lien des tickets, et obligatoire pour [se connecter avec Multica](#se-connecter-avec-multica) si elle diffère de `apiUrl`. |
| `MULTICA_TOKEN` | Un jeton personnel (**Settings → Tokens**) du compte qui créera les tickets. Il se passe dans l'environnement, jamais dans le fichier. |
| `projectId`, `agentId` | Les UUID du projet et de l'agent dans Multica (dans l'URL de leur page). |

**Un autre outil ?** Indiquez `"provider": "github"`, `"gitlab"`, `"jira"` ou `"linear"`, et passez son secret dans l'environnement (`GITHUB_TOKEN`, `GITLAB_TOKEN`, `JIRA_TOKEN` ou `LINEAR_API_KEY`). La cible de chaque projet est décrite dans la [référence](docs/reference.md#outils-de-tickets).

**Essayer en local, sans outil de tickets** : le mode `memory` garde les tickets en mémoire et les affiche sur `http://localhost:3000/tickets`. Rien ne sort de la machine.

```bash
docker run --rm -p 127.0.0.1:3000:3000 -e HOST=0.0.0.0 -e SNAPTICKET_ALLOW_MEMORY=1 \
  -e SNAPTICKET_CONFIG_JSON='{"provider":"memory","locale":"fr","projects":{"*":{"origins":["http://localhost:5173"]}}}' \
  snapticket-hub
```

Ce mode n'a pas d'authentification : l'image le refuse sans `SNAPTICKET_ALLOW_MEMORY=1`, à réserver aux essais locaux. Retirez aussi `target` du fichier de config de l'app, qui ne vaut que pour un vrai outil.

### Relier l'app au hub

Le hub refuse (`403`) toute requête venue d'Internet, sans réglage pour l'éviter : connexion depuis une adresse publique, ou visiteur public noté par un proxy (Ingress, Cloudflare, tunnel). Le navigateur passe donc par l'app, sur un chemin comme `/snapticket/`, **réservé à ceux qui y ont accès**.

**L'app est derrière nginx** : rien à coder. `auth_request` laisse passer les utilisateurs connectés ; il est inutile si toute l'app est déjà fermée par Cloudflare Access ou un VPN.

```nginx
# Le navigateur n'envoie pas Origin sur un GET de l'app vers elle-même : le hub attend l'adresse de l'app.
map $http_origin $snapticket_origin { default $http_origin; "" https://preprod.mon-app.fr; }

server {
  # … votre configuration actuelle

  location /snapticket/ {
    auth_request /api/me;                     # une route de l'app qui répond 401 sans session
    client_max_body_size 10m;
    proxy_pass http://snapticket-hub:3000/;
    proxy_set_header Origin $snapticket_origin;
    proxy_set_header X-Snapticket-Client-Ip $remote_addr; # chaque testeur a sa limite de débit
    # Le hub refuse les adresses publiques dans ces en-têtes. C'est auth_request qui protège ce chemin.
    proxy_set_header X-Forwarded-For "";
    proxy_set_header X-Real-IP "";
    proxy_set_header CF-Connecting-IP "";
  }
}
```

**Ou une route dans le back de l'app**, quel que soit le langage : elle vérifie la session, puis transmet au hub ([ce qu'elle doit transmettre](docs/reference.md#relais)). En Node, `createRelay` le fait.

**Si le hub est dans un autre cluster que l'app** : reliez-les par un réseau privé (VPN, peering, équilibreur interne). Gardez de préférence un hub à côté de chaque app : lui peut appeler l'API Multica à distance.

Un équilibreur TCP public qui masque l'adresse des visiteurs est la seule exposition que le hub ne voit pas. Sur Kubernetes, une NetworkPolicy ferme ce cas :

```yaml
apiVersion: networking.k8s.io/v1
kind: NetworkPolicy
metadata: { name: snapticket-hub }
spec:
  podSelector: { matchLabels: { app: snapticket-hub } }
  policyTypes: [Ingress]
  ingress:
    - from: [{ podSelector: { matchLabels: { app: mon-app-back } } }]
      ports: [{ port: 3000 }]
```

## 2. Ajouter le widget

Le hub sert le widget sur `/snapticket.js`, et l'app le relaie : rien à installer, quelle que soit la stack.

**React, Vue, Angular, Svelte…** : importez le fichier de config du projet, et chargez le script au démarrage de l'app, seulement si le chemin du relais est défini :

```ts
// main.ts : VITE_SNAPTICKET_URL=/snapticket, définie seulement en préprod
// (NEXT_PUBLIC_SNAPTICKET_URL avec Next.js, environment.snapticketUrl avec Angular…).
import config from "../snapticket.config.json";

const hub = import.meta.env.VITE_SNAPTICKET_URL;
if (hub) {
  const script = Object.assign(document.createElement("script"), { src: `${hub}/snapticket.js` });
  script.onload = () => {
    const snapticket = window.Snapticket.init({ ...config, endpoint: `${hub}/v1/reports`, env: "preprod" });
    auth.onChange((user) => snapticket.setUser(user && { name: user.name, email: user.email }));
  };
  document.head.append(script);
}
```

En TypeScript, déclarez le global une fois : `declare global { interface Window { Snapticket: any } }`, et activez `resolveJsonModule`.

**Page HTML ou rendu serveur** (Symfony, Rails, Django, Laravel, WordPress…) : l'app sert le fichier de config, et la balise donne son chemin.

```html
<script src="/snapticket/snapticket.js"
        data-endpoint="/snapticket/v1/reports"
        data-config="/snapticket.config.json" data-env="preprod" defer></script>
```

- Le fichier n'est lu que sur l'origine de la page. Les autres `data-*` de la balise l'emportent sur lui.
- Sans fichier de config, `data-project="mon-app"` suffit, avec une cible écrite dans le hub.

Tout reste sur le domaine de l'app : une CSP avec `'self'` dans `script-src` et `connect-src` suffit.

**En local**, le hub tourne sur votre machine et le widget peut l'appeler directement : `VITE_SNAPTICKET_URL=http://localhost:3000`. De même sur un VPN, avec l'adresse interne du hub (Chrome peut demander au testeur la permission d'accéder au réseau local).

### Config dans le projet

Tout ce qui est propre à une app vit dans son code, dans un `snapticket.config.json` versionné. Avec une entrée `"*"` dans le hub ([section 5](#5-configuration-complète-du-hub)), une nouvelle app ne demande aucun changement côté hub, tant que son adresse est couverte par `origins` et son projet par `appTarget`.

Voici **toutes les options**. Seul `project` est obligatoire : le reste a une valeur par défaut, ou peut venir du hub pour `target`.

```jsonc
// snapticket.config.json, à la racine de l'app (ou dans public/ avec data-config)
{
  "$schema": "https://raw.githubusercontent.com/Hugobrbs/snapticket/main/packages/core/snapticket.schema.json", // autocomplétion
  "project": "mon-app",            // clé du projet dans le hub (ou son entrée "*")
  "locale": "fr",                  // "fr" ou "en". Défaut : langue du navigateur

  // Bouton
  "launcher": true,                // false : ouvrir depuis votre propre bouton, avec open()
  "position": "bottom-right",      // bottom-right, bottom-left, top-right, top-left
  "offset": { "x": 20, "y": 20 },  // distance aux bords, en pixels (à côté d'une bulle de chat, par exemple)
  "movable": true,                 // l'utilisateur peut déplacer les boutons, la recette et la dictée
  "zIndex": 2147483000,
  "hotkey": "alt+shift+s",         // mod = Cmd sur macOS, Ctrl ailleurs. false : aucun raccourci

  // Charte de l'app
  "theme": "light",                // light, dark, ou auto pour suivre le système
  "accentColor": "#339be3",
  "cssVars": {
    "--st-font": "var(--font-sans)",  // les variables CSS de l'app sont permises
    "--st-accent-hover": "#2f90d3",
    "--st-radius": "20px",            // fenêtre
    "--st-control-radius": "10px",    // champs et boutons
    "--st-bg": "#ffffff",             // une couleur fixée ici vaut aussi en thème sombre
    "--st-fg": "#171717",
    "--st-muted": "#5c5c5c",
    "--st-border": "#ebebeb",
    "--st-danger": "#fb3748",
    "--st-success": "#1fc16b",
    "--st-ai-b": "#3d84f1",           // teintes des dégradés animés
    "--st-ai-c": "#3eb0f2"
  },

  // Formulaire
  "login": false,                  // true : se connecter avec Multica avant tout retour (avec projects.<clé>.login dans le hub)
  "askReporter": true,             // demande nom et e-mail quand l'app ne passe pas l'utilisateur
  "types": [                       // l'id sert au routage ; vos propres types sont permis
    { "id": "bug", "label": "Bug", "severity": true }, // severity : affiche le champ gravité
    { "id": "improvement", "label": "Amélioration" },
    { "id": "idea", "label": "Idée" },
    { "id": "question", "label": "Question" }
  ],

  // Captures et contexte joint
  "screenshot": true,
  "maxCaptures": 5,                // de 1 à 20 ; le hub doit en accepter autant (maxScreenshots)
  "review": true,                  // bouton « Recette » (colonne dans target.review). false : pas de bouton
  "captureDelay": 3,               // décompte de « Dans 3 s », de 1 à 10
  "mask": [".salaire"],            // sélecteurs masqués, en plus des mots de passe, cartes et [data-snap-mask]
  "console": true,                 // erreurs console
  "network": true,                 // requêtes en échec
  "steps": true,                   // étapes de reproduction, sans les valeurs saisies

  // Dictée. false à la place de l'objet : pas de bouton « Dicter »
  "dictation": {
    "engine": "auto",              // auto : le hub s'il transcrit, sinon le navigateur. hub ou browser : l'un des deux seulement
    "lang": "fr-FR",
    "cloud": false,                // true : permet le service en ligne du navigateur (le son part chez son éditeur)
    "maxDurationMs": 300000
  },

  // Où et comment créer les tickets. Le hub doit l'autoriser (appTarget), sinon les retours sont refusés.
  "target": {
    "projectId": "2b7c4c1e-8d3f-4a6b-9f10-5e2d7a1c9b40", // projet Multica de l'app
    "agentId": "9d0e6f3a-1b2c-4d5e-8f70-a1b2c3d4e5f6",   // assigné à un nouveau ticket seulement si l'auteur est vérifié

    // Par type : colonne (status), priorité, labels existants, agent assigné et lancé tout de suite ou non.
    //   Statuts : backlog, todo, in_progress, in_review, done, blocked, cancelled.
    //   Priorités : urgent, high, medium, low, none. Sans priorité écrite, un bug suit la gravité choisie.
    "routing": {
      "bug": { "status": "todo", "labels": ["bug"], "assignAgent": true, "runAgent": true },
      "improvement": { "status": "backlog", "priority": "medium", "labels": ["improvement"], "assignAgent": true, "runAgent": false },
      "idea": { "status": "backlog", "priority": "low", "labels": ["idea"], "assignAgent": false },
      "question": { "status": "backlog", "priority": "none", "labels": ["question"], "assignAgent": false }
    },
    "reopenStatus": "todo",        // colonne d'un ticket rouvert (« Toujours KO »)

    // Cahier de recette : la colonne à faire vérifier, puis où va le ticket. false : il ne bouge pas.
    "review": { "status": "in_review", "validatedStatus": "done", "bugStatus": "todo" },
    "dictationLabel": "dictée"     // label des tickets dictés. false : aucun
  }
}
```

- **Le vrai fichier est du JSON strict, sans commentaires.** L'éditeur affiche les explications grâce à `$schema`.
- `env` et `release` (version déployée) sont aussi acceptés, mais changent à chaque déploiement : passez-les plutôt à `init()`, ou en `data-env` et `data-release`.
- L'adresse du hub et l'utilisateur connecté restent dans le code ou l'environnement de l'app.

**`target` avec les autres outils** : l'app ne règle que les labels et les statuts. Le dépôt, le projet ou l'équipe restent dans le hub ([détail](docs/reference.md#config-dans-le-projet)).

```jsonc
// GitHub ou GitLab
"target": { "labels": { "bug": ["bug"], "idea": ["idea"] }, "toValidateLabel": "to-validate" }

// Jira
"target": {
  "issueTypes": { "bug": "Bug", "idea": "Story" },
  "labels": { "bug": ["recette"] },
  "priorities": { "blocking": "Highest", "major": "High", "minor": "Low" }, // false : ne jamais fixer la priorité
  "toValidateStatus": "In Review"
}

// Linear
"target": { "labelIds": { "bug": ["4f9a1c2e-7b3d-4e5f-8a60-1c2d3e4f5a6b"] }, "toValidateState": "In Review" }
```

### Cahier de recette

Avec `target.review` (Multica), un bouton **Recette** s'ajoute à côté de « Signaler ». Il ouvre un volet qui laisse l'app utilisable, avec les tickets de la colonne choisie, groupés par état. Ce qui attend le testeur est en haut : réponses reçues, en cours, à retester, à tester. Viennent ensuite les questions en attente, les bugs signalés et les tickets validés. Le volet se déplace par son en-tête, s'étire par ses côtés et le bas, et se replie.

Pour chaque ticket, le testeur voit les **critères d'acceptation**, lus dans la description (section « Critères d'acceptation » ou « Acceptance criteria » : Gherkin, liste, cases à cocher ou tableau), et les marque conformes ou non. Dès le premier, le ticket passe « En cours » dans sa liste. Ensuite :

| Action | Dans le ticket Multica |
|---|---|
| **Valider** | Un commentaire « Validé en recette » avec les critères vérifiés, puis la colonne `validatedStatus` |
| **Question** | Un commentaire qui appelle l'agent. Sa réponse s'affiche dans le volet, et le testeur répond juste en dessous, au clavier ou à la voix (micro dans le champ) |
| **Bug** | Le formulaire habituel (captures, console, étapes), posté en commentaire avec appel de l'agent, puis la colonne `bugStatus`. Aucun nouveau ticket |

**Le circuit d'un bug** : l'agent est appelé dans le ticket et vérifie d'abord que le bug est réel. S'il l'est, il passe le ticket en cours, corrige et explique ; sinon, il dit pourquoi. Il remet ensuite le ticket dans la colonne, où le testeur le retrouve « À retester ». S'il lui manque une information, sa question arrive en tête de liste, « Réponse reçue ».

L'agent appelé est celui assigné au ticket (ou son équipe d'agents), sinon le dernier à y avoir écrit, sinon `target.agentId`. Sans aucun des trois, le volet dit que personne n'a été prévenu.

**Garde-fous** : chaque question ou réponse appelle un agent, donc leur nombre est limité : 3 d'affilée sans réponse, 10 par heure sur un même ticket, 30 par heure et par testeur. Le volet dit ce qui reste et quand reprendre ; « Bug » et « Valider » restent possibles. Tout se règle dans le hub (`discussion`).

**Écrire des tickets recettables** : le skill [`ticket-recettable`](skills/ticket-recettable/SKILL.md) donne le format à vos agents, pour créer les tickets comme pour répondre au testeur. Copiez-le dans vos skills Claude Code ou Multica.

**Côté hub**, la colonne doit être permise : `"appTarget": { "projectIds": […], "reviewStatuses": ["in_review"] }`.

**Aucune vérification à régler** : le hub ne répond qu'au réseau interne, donc le volet s'ouvre à tous ceux qui ont accès à l'app. `"allowUnverifiedReview": false` exige un auteur vérifié, et c'est le défaut avec `"origins": ["*"]`. L'agent y est appelé pour tous les testeurs ; `"allowUnverifiedAgent": false` dans le hub le réserve aux auteurs vérifiés ([détail](docs/reference.md#cahier-de-recette)).

## 3. Activer seulement en préprod

Deux verrous indépendants :

1. **Le front ne charge le widget qu'en recette.** La balise `<script>` n'est ajoutée qu'en préprod, ou la variable (`VITE_SNAPTICKET_URL`, `NEXT_PUBLIC_SNAPTICKET_URL`, `environment.snapticketUrl`…) n'est définie que dans l'environnement de préprod.
2. **Le hub n'accepte que les origines listées.** `origins` ne contient que les URL de recette. Si le widget part en production par erreur, le hub répond `403` et aucun ticket n'est créé.

## 4. Agent Multica, identité et sécurité

### L'agent

Un retour est écrit dans un navigateur. Pour que personne ne puisse donner de consignes à un agent sans se nommer, **l'agent n'est assigné que si l'auteur est vérifié**. On vérifie l'auteur avec `jwt` ou `cloudflareAccess` dans la config du hub ([ci-dessous](#vérifier-les-auteurs)), ou avec `identify` dans une route serveur. Les autres retours arrivent non assignés, pour un tri humain. Le [cahier de recette](#cahier-de-recette) fait exception : il est réservé à l'équipe, et ses questions et ses bugs appellent toujours l'agent.

Par défaut :
- un bug part en `todo` et lance l'agent ;
- une amélioration va en backlog, assignée sans lancer l'agent ;
- une idée ou une question va en backlog, non assignée.

Tout se règle dans `target.routing` : par l'app dans son `snapticket.config.json`, ou par projet dans le hub.

### Ce que voit le navigateur

`snapticket.config.json` est public, comme tout le code d'un front. Il ne contient aucun secret : l'UUID d'un projet Multica ne donne accès à rien sans le jeton, et le jeton reste dans le hub.

En revanche, **ce que l'app choisit, un visiteur peut le changer** avant l'envoi. Et `origins` arrête les autres sites web, pas un script lancé hors d'un navigateur, qui écrit l'origine qu'il veut. Quelqu'un qui a accès à l'app ou au réseau interne pourrait donc créer de faux tickets dans les projets permis, et lire ou commenter les tickets proches et ceux de la recette. Il ne peut ni lire le jeton, ni toucher aux réglages du hub, ni faire assigner un nouveau ticket à l'agent sans auteur vérifié. Depuis la recette, en revanche, il peut appeler l'agent, dans la limite des garde-fous : si des personnes extérieures à l'équipe ont accès à l'app, mettez `"allowUnverifiedAgent": false` ou exigez un auteur vérifié.

Le réseau interne est la première barrière. Les suivantes :

- **Fermez le chemin du relais** aux utilisateurs connectés : sans ce contrôle, il rouvrirait le hub à Internet.
- **Vérifiez les auteurs** si vous voulez savoir qui a écrit quoi : `"requireIdentity": true`, avec `jwt` ou `cloudflareAccess`. Sans preuve d'identité, plus rien ne passe : ni retour, ni titres de tickets, ni commentaire, ni dictée.
- **Limitez les projets** : `"appTarget": { "projectIds": ["…"] }`. Avec `true`, une app peut viser tout projet accessible au jeton.
- **Gardez les limites** (`rateLimit` pour les envois, `discussion` pour les messages à l'agent), actives par défaut.
- **Donnez au jeton le minimum de droits** : un compte dédié, membre des seuls projets concernés.

Le hub **refuse de démarrer** avec `"appTarget": true` si n'importe qui peut le joindre sans prouver son identité, et avertit des autres réglages risqués. Le reste est dans [SECURITY.md](SECURITY.md).

### Vérifier les auteurs

Le hub ne connaît pas les comptes de votre app. Il lui faut donc une preuve, par ordre de simplicité :

- **Cloudflare Access devant l'app** : `cloudflareAccess`, avec l'audience de l'app. Rien à coder : nginx transmet l'en-tête `Cf-Access-Jwt-Assertion` au hub.
- **Un SSO (OIDC) dans l'app** : `"jwt": { "jwksUrl", "issuer", "audience" }`, et le widget envoie le jeton du SSO. Ce jeton doit porter `email` ou `name`.
- **Une session classique** (cookie) : le back de l'app signe un jeton de quelques minutes pour l'utilisateur connecté, avec un secret partagé avec le hub.

Pour ce dernier cas, dans le hub, avec la variable `SNAPTICKET_JWT_SECRET` (`openssl rand -hex 32`) :

```json
"jwt": { "audience": "snapticket" },
"requireIdentity": true
```

Dans le back de l'app, une route réservée aux utilisateurs connectés (ici Node et `jose` ; toute bibliothèque JWT convient, en HS256 avec les octets UTF-8 du secret) :

```ts
const secret = new TextEncoder().encode(process.env.SNAPTICKET_JWT_SECRET);

app.get("/api/snapticket-token", requireLogin, async (req, res) => {
  const token = await new SignJWT({ email: req.user.email, name: req.user.name })
    .setProtectedHeader({ alg: "HS256" })
    .setAudience("snapticket")
    .setExpirationTime("5m")
    .sign(secret);
  res.json({ token });
});
```

Dans le front, le widget demande un jeton frais à chaque appel :

```ts
init({
  endpoint: "/snapticket/v1/reports",
  project: "mon-app",
  headers: async () => {
    const { token } = await (await fetch("/api/snapticket-token")).json();
    return { Authorization: `Bearer ${token}` };
  },
});
```

Le secret ne va jamais dans le front : il permettrait à n'importe qui de signer des jetons.

**Le relais est une route du back ?** Encore plus simple : la route signe elle-même le jeton et l'ajoute dans `Authorization` en transmettant au hub. Rien à changer dans le front, et le navigateur ne voit aucun jeton.

### Plusieurs apps sur un même hub

Donnez à chaque app son entrée dans `projects`, avec **son propre secret**. Sans cela, le back d'une app pourrait écrire et lire dans les tickets d'une autre.

```json
"projects": {
  "app-a": {
    "origins": ["https://preprod.app-a.fr"],
    "jwt": { "audience": "snapticket" },
    "appTarget": { "projectIds": ["<projet Multica de A>"], "reviewStatuses": ["in_review"] }
  },
  "app-b": {
    "origins": ["https://preprod.app-b.fr"],
    "jwt": { "audience": "snapticket" },
    "appTarget": { "projectIds": ["<projet Multica de B>"], "reviewStatuses": ["in_review"] }
  }
}
```

- Le secret de chaque app est dans `SNAPTICKET_JWT_SECRET_<CLÉ>`, ici `SNAPTICKET_JWT_SECRET_APP_A` et `SNAPTICKET_JWT_SECRET_APP_B`. Le hub refuse de démarrer si deux apps ont le même.
- Une entrée qui a son `jwt` n'accepte que lui, et l'auteur y est toujours exigé.
- N'ajoutez pas d'entrée `"*"` : elle accueillerait aussi les apps que vous n'avez pas déclarées.

### Se connecter avec Multica

Avec Multica, vous pouvez exiger en plus que chaque testeur soit **membre de votre workspace**. Avoir accès à la préproduction ne suffit alors plus : au premier retour, le widget ouvre Multica, qui demande de se connecter (sauf si on l'est déjà), puis d'autoriser. Les tickets portent le nom de ce compte.

1. Dans le hub, **les deux adresses de Multica**, une fois pour toutes les apps. Beaucoup d'installations en ont une pour l'API et une pour le site :

```json
"multica": {
  "apiUrl": "https://api.multica.example.com",
  "webUrl": "https://multica.example.com",
  "workspace": "mon-equipe"
}
```

`webUrl` est l'adresse que vous voyez dans votre navigateur quand vous utilisez Multica. Sans elle, Multica affiche « Impossible d'autoriser le client : resource origin does not match this Multica server ». Une seule adresse pour les deux : `apiUrl` suffit.

2. Toujours dans le hub, sur l'entrée du projet, l'adresse de `/v1/reports` **vue du navigateur** (celle du relais dans le back de l'app) :

```json
"app-a": {
  "origins": ["https://preprod.app-a.fr"],
  "jwt": { "audience": "snapticket" },
  "login": { "callbackUrl": "https://api.preprod.app-a.fr/snapticket/v1/reports" }
}
```

3. Dans le `snapticket.config.json` de l'app : `"login": true`.

- Rien à créer dans Multica : le hub s'y enregistre à la première connexion, sous le nom « Snapticket ».
- L'autorisation demandée est en lecture seule. Elle sert à savoir qui se connecte, puis elle est révoquée aussitôt.
- Une connexion dure 30 jours et se prolonge tant qu'on s'en sert, comme sur Multica. Si votre Multica a un autre `AUTH_TOKEN_TTL`, reportez-le dans `login.sessionHours`. Une personne retirée du workspace perd l'accès en 5 minutes environ. Se déconnecter de Multica ne ferme pas la connexion à Snapticket : le formulaire a son propre « Se déconnecter ».
- Il faut un Multica qui propose OAuth : `https://<api multica>/.well-known/oauth-authorization-server` doit répondre.
- `createRelay` transmet tout ce qu'il faut. Un relais écrit à la main doit aussi passer l'en-tête `X-Snapticket-Session`, et le retour de Multica ([détail](docs/reference.md#relais)).
- Le hub garde les applications enregistrées dans Multica dans `/data/login-clients.json`. Si votre Multica repart de zéro, supprimez ce fichier et relancez le hub.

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
    "webUrl": "https://multica.example.com",      // le site, vu du navigateur : lien des tickets, et connexion avec Multica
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
        // Cahier de recette (bouton « Recette ») : colonne à vérifier, puis où va le ticket. false : il ne bouge pas.
        "review": { "status": "in_review", "validatedStatus": "done", "bugStatus": "todo" },
        // "allowUnverifiedAgent" absent : l'agent est appelé depuis la recette, mais n'est assigné à un nouveau ticket
        // que si l'auteur est vérifié. true : assigné pour tous (app que seule l'équipe ouvre). false : jamais sans vérification.
      },

      // Retours dictés à la voix : consigne de l'équipe placée en tête du ticket, pour l'agent.
      // Texte de confiance, écrit ici et jamais par un testeur. Défaut : aucune.
      "dictationBrief": "Reformule la dictée en ticket : étapes, résultat attendu, résultat obtenu. Appuie-toi sur les captures.",
      // Libellé ajouté aux tickets dictés. Défaut : "dictée" (fr) ou "dictation" (en). false : aucun.
      "dictationLabel": "dictée",
      // Cahier de recette ouvert à tous ceux qui ont accès à l'app. false : auteur vérifié exigé.
      // Défaut : true, ou false avec "origins": ["*"]
      "allowUnverifiedReview": true,
      // Jeton signé propre à cette app, à la place de "jwt" plus bas : le back d'une autre app ne peut pas écrire
      // ici. Auteur toujours exigé. Secret dans SNAPTICKET_JWT_SECRET_<CLÉ>. Défaut : absent.
      // "jwt": { "audience": "snapticket" },
      // Connexion obligatoire avec un compte Multica du workspace, en plus du jeton : adresse de /v1/reports vue du
      // navigateur. Incompatible avec "origins": ["*"].
      // "login": { "callbackUrl": "https://api.preprod.mon-app.fr/snapticket/v1/reports" },
    },

    // Toute app sans entrée à son nom : un seul hub pour toute l'organisation, chaque app réglée par son
    // snapticket.config.json. Même contrôle d'origine ; limite de débit par clé de projet réelle.
    "*": {
      "origins": ["https://*.example.com", "http://localhost:5173"],
      // L'app choisit sa cible (projet, colonnes, labels…), fusionnée sur "target" ci-dessous. true, ou
      // { "projectIds": […] } pour limiter les projets qu'elle peut viser. Défaut : false (retour refusé).
      // true sans requireIdentity : le hub refuse de démarrer s'il est joignable du réseau.
      // reviewStatuses : colonnes dont les apps peuvent montrer les tickets (cahier de recette). Défaut : aucune.
      "appTarget": { "projectIds": ["2b7c4c1e-8d3f-4a6b-9f10-5e2d7a1c9b40"], "reviewStatuses": ["in_review"] },
      "target": { "routing": { "bug": { "labels": ["bug", "recette"] } } }, // défauts de toutes les apps
      // Jamais choisie par l'app : la consigne de confiance reste ici, pour toutes les apps.
      "dictationBrief": "Reformule la dictée en ticket : étapes, résultat attendu, résultat obtenu.",
    },
  },

  // Auteur vérifié par Cloudflare Access. Sans auteur vérifié, un nouveau ticket n'est pas assigné à l'agent.
  "cloudflareAccess": { "teamDomain": "mon-equipe.cloudflareaccess.com", "audience": "AUD-de-l-application" },
  // Ou par un jeton signé, que le widget envoie dans Authorization (option headers). Avec jwksUrl et issuer :
  // jeton d'un SSO (OIDC). Sans eux : jeton signé par le back de l'app avec SNAPTICKET_JWT_SECRET.
  "jwt": {
    "audience": "snapticket",
    "issuer": "https://sso.example.com",
    "jwksUrl": "https://sso.example.com/.well-known/jwks.json",
  },
  // true : refuse toute requête sans auteur vérifié. Défaut : false
  "requireIdentity": true,
  // Durée d'une connexion avec Multica (projects.<clé>.login), prolongée à l'usage. Défaut : 720 (30 jours).
  "login": { "sessionHours": 720 },

  // Retours par IP et par projet. false : pas de limite. Défaut : 30 par heure.
  "rateLimit": { "max": 30, "windowMs": 3600000 },
  // Questions et réponses de la recette, qui appellent un agent : par heure et par testeur, sur un même ticket,
  // et d'affilée sans réponse. false : pas de limite. Défaut : ces valeurs.
  "discussion": { "perHour": 30, "perTicket": 10, "unanswered": 3 },
  // Consultations (recherche de tickets, recette, « Mes retours ») par IP et par projet. Défaut : 120 par 10 min.
  "lookupRateLimit": { "max": 120, "windowMs": 600000 },

  // Captures par retour, de 1 à 20. Défaut : 5.
  "maxScreenshots": 5,
  // Retours traités en même temps ; au-delà, le widget réessaie un peu plus tard. Défaut : 16.
  // Compter environ 20 Mo de mémoire par retour en cours : 8 suffit pour un conteneur limité à 256 Mo.
  "maxConcurrent": 16,

  // true quand les retours passent par l'app : la limite de débit compte par testeur (X-Snapticket-Client-Ip),
  // pas pour toute l'app d'un coup. Derrière un proxy interne : leur nombre. Défaut : false (IP de la connexion).
  "trustProxy": true,
  // Ou l'en-tête d'IP posé par un proxy interne.
  // "ipHeader": "x-real-ip",

  // Mémoire des tickets (doublons, « Mes retours ») sur disque. L'image Docker utilise /data.
  "dataDir": "/data",

  // Mode memory seulement : URL du hub (liens vers les tickets) et nombre de tickets gardés.
  "publicUrl": "http://localhost:3000",
  "memoryLimit": 200,

  // Dictée transcrite par le hub : whisper-server (whisper.cpp) à côté du hub. Le son de la dictée y passe
  // le temps de la transcription, n'est jamais gardé et ne part nulle part ailleurs. Absente : le navigateur
  // reconnaît la voix lui-même. Voir « Dictée transcrite par le hub ».
  "transcription": {
    "url": "${WHISPER_URL:-http://whisper:8080}", // http://localhost:8080 si whisper-server est dans le même pod
    "timeoutMs": 30000,   // attente et transcription d'un morceau (30 s de parole au plus). Défaut : 30 s
    "maxConcurrent": 2,   // morceaux transcrits en même temps. Défaut : 2
    "maxQueue": 8,        // morceaux en attente ; au-delà, 503 et le widget réessaie. Défaut : 8
    "rateLimit": { "max": 200, "windowMs": 600000 }, // morceaux par IP et par projet. Défaut : 200 par 10 min
    "live": true,         // le texte s'affiche pendant que le testeur parle. Défaut : true
  },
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
| `PORT`, `HOST` | Écoute du hub. Défaut : `3000`, sur `0.0.0.0` (`127.0.0.1` en mode memory). Une adresse publique est refusée. |
| `SNAPTICKET_DATA_DIR` | Remplace `dataDir`. Vaut `/data` dans l'image Docker. |
| `WHISPER_URL` (au choix) | URL de whisper-server, lue par `"transcription": { "url": "${WHISPER_URL}" }`. |

## 6. Dictée transcrite par le hub

Sans réglage, la dictée compte sur le navigateur du testeur : la reconnaissance sur l'appareil de Chrome. Avec **whisper-server** ([whisper.cpp](https://github.com/ggml-org/whisper.cpp)) à côté du hub, c'est le hub qui transcrit. La dictée marche alors dans Chrome, Edge, Firefox et Safari, sous Windows, macOS et Linux, sans modèle à télécharger chez le testeur.

- Le widget découpe la parole sur les silences et envoie chaque passage au hub (WAV 16 kHz mono, 30 s au plus). Le hub le passe à whisper-server et renvoie le texte.
- Le texte s'affiche pendant que le testeur parle : le passage en cours est transcrit au fur et à mesure, puis remplacé par sa version définitive à la première pause. Le rythme suit la vitesse du serveur, et un passage terminé passe toujours devant. `"live": false` l'enlève, pour une machine trop lente.
- Le son ne part que vers votre whisper-server. Il n'est ni gardé, ni journalisé, ni joint au ticket : seul le texte y entre.
- Le hub retire les phrases que Whisper invente sur un silence (« Sous-titres réalisés par la communauté d'Amara.org », « Merci d'avoir regardé ») et les bruits notés (`[Musique]`, `(rires)`).
- Si le hub ne transcrit pas, le widget revient à la reconnaissance du navigateur. `data-dictation-engine="browser"` la choisit toujours ; `"hub"` interdit ce repli.

**Docker Compose** : le hub et whisper-server côte à côte, le modèle sur un volume.

```yaml
services:
  hub:
    image: ghcr.io/hugobrbs/snapticket-hub:0.1
    # Aucun port publié : le back de l'app, sur le même réseau, appelle http://hub:3000
    environment:
      MULTICA_TOKEN: ${MULTICA_TOKEN}
      SNAPTICKET_CONFIG: /config/snapticket.json # avec "transcription": { "url": "${WHISPER_URL}" }
      WHISPER_URL: http://whisper:8080
    volumes:
      - ./snapticket.json:/config/snapticket.json:ro
      - snapticket-data:/data
  whisper:
    image: ghcr.io/ggml-org/whisper.cpp:main
    # -sns : pas de bruits notés ([Musique]…). Aucun port publié : seul le hub l'appelle.
    command: ["whisper-server --host 0.0.0.0 --port 8080 -m /models/ggml-small-q5_1.bin -sns"]
    volumes:
      - whisper-models:/models
volumes:
  snapticket-data:
  whisper-models:
```

Téléchargez le modèle une fois, dans le volume, avant le premier démarrage :

```bash
docker compose run --rm whisper "download-ggml-model.sh small-q5_1 /models"
docker compose up -d
```

Au démarrage, le hub écrit `transcription active : whisper-server sur whisper:8080`, et avertit, sans s'arrêter, si whisper-server ne répond pas encore.

**Kubernetes** : whisper-server en sidecar, dans le même pod que le hub, et `"url": "http://localhost:8080"`. Aucun Service à exposer. Le modèle va sur un volume, rempli par un initContainer qui lance `download-ggml-model.sh small-q5_1 /models` s'il manque. Réservez la mémoire du modèle au conteneur whisper.

**Sur sa machine, sans Docker** : sur macOS avec Homebrew (ailleurs, compilez whisper.cpp ou prenez l'image ci-dessus).

```bash
brew install whisper-cpp
curl -L -o ggml-small-q5_1.bin https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-small-q5_1.bin
whisper-server --host 127.0.0.1 --port 8178 -m ggml-small-q5_1.bin -sns
```

Puis `"transcription": { "url": "http://127.0.0.1:8178" }` dans la config du hub. Tout reste sur la machine : le son n'en sort pas.

| Modèle | Disque | Mémoire | Pour qui |
|---|---|---|---|
| `base` | 142 Mio | ~388 Mo | Petites machines ; moins juste sur le vocabulaire métier. |
| `small-q5_1` | 182 Mo (466 Mio non quantifié) | ~852 Mo non quantifié, moins en q5_1 | Le bon compromis, conseillé. |
| `large-v3-turbo-q5_0` | 547 Mio | | Le plus juste, demande nettement plus de CPU. |

La vitesse dépend du CPU : mesurez-la sur votre propre cluster. Un passage doit être transcrit en moins de `timeoutMs` (30 s), file d'attente comprise ; sinon, baissez le modèle ou montez `maxConcurrent` avec les cœurs.

## Aller plus loin

- [Référence](docs/reference.md) : options réservées au code (`beforeSend`, `metadata`, `headers`…), route serveur sans hub (Next.js, Hono, Express), fichier source et ligne dans les tickets, masquage des données sensibles.
- Des paquets pour React, Vue, Angular et les autres frameworks sont prêts dans le dépôt (`packages/`), mais pas publiés sur npm : la balise du hub suffit.
- [Sécurité](SECURITY.md) : ce qui est protégé, et comment signaler une faille.

## Développement

```bash
pnpm install && pnpm build && pnpm test
pnpm demo   # http://localhost:4848
node apps/e2e/captures.mjs   # refait les captures de ce README
```

## Licence

[MIT](LICENSE)
