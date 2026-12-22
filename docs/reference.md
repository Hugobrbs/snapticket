# Référence

- [Widget](#widget) : options, attributs du script, config dans le projet, charte graphique
- [Frameworks](#frameworks) : React, Vue, Angular, Svelte, Solid, Astro, sans framework
- [Hub](#hub) : configuration, variables d'environnement, proxy
- [Route serveur sans hub](#route-serveur-sans-hub) : Next.js, Hono, Express, relais
- [Côté testeur](#côté-testeur) : étapes, annotations, ajout à un ticket, « Mes retours », hors ligne
- [Multica](#multica) : routage, agent, labels
- [Outils de tickets](#outils-de-tickets) : GitHub, GitLab, Jira, Linear
- [Fichier source dans les tickets](#fichier-source-dans-les-tickets)
- [Données sensibles](#données-sensibles)

---

## Widget

| Option | Défaut | Rôle |
|---|---|---|
| `endpoint` | requis | URL qui reçoit les rapports : hub (`…/v1/reports`) ou route de l'app. |
| `project` | requis | Clé du projet dans la configuration du serveur. |
| `env`, `release` | | Environnement et version, recopiés dans le ticket. |
| `user` | | `{ name, email }` de l'utilisateur connecté. Sans lui, le widget demande un nom et un e-mail, mémorisés dans le navigateur (`askReporter`). |
| `types` | bug, improvement, idea, question | `{ id, label?, severity? }`. `severity: true` affiche le champ gravité. |
| `locale` | langue du navigateur | `"fr"` ou `"en"`. |
| `position`, `offset` | `"bottom-right"`, `{ x: 20, y: 20 }` | Place du bouton, par exemple à côté d'une bulle de chat. |
| `theme` | `"light"` | `"light"`, `"dark"`, ou `"auto"` pour suivre le système. |
| `accentColor`, `cssVars` | | Couleur principale, et variables CSS `--st-*` pour reprendre la charte (voir plus bas). |
| `launcher` | `true` | `false` pour ouvrir le widget depuis votre propre bouton, avec `open()`. |
| `login` | `false` | Demande de se connecter avec Multica avant tout retour. À activer avec `projects.<clé>.login` dans le hub, qui refuse les retours sans connexion quoi que dise cette option. Voir [Se connecter avec Multica](../README.md#se-connecter-avec-multica). |
| `movable` | `true` | L'utilisateur déplace les boutons, le panneau de recette et la dictée en les glissant, ou aux flèches depuis la poignée. Le panneau de recette s'étire aussi par ses côtés et par le bas (Maj + flèches au clavier) ; le déplacer ne change pas sa taille. Double-clic sur la poignée : position et taille d'origine. Tout est retenu dans son navigateur. `false` pour tout figer. |
| `hotkey` | `"alt+shift+s"` | `mod` = Cmd sur macOS, Ctrl ailleurs. `false` pour désactiver. |
| `screenshot`, `console`, `network`, `steps` | `true` | Capture, erreurs console, requêtes en échec et étapes de reproduction. |
| `maxCaptures` | `5` | Captures par retour, de 1 à 20. Le serveur doit en accepter autant (`maxScreenshots`). |
| `review` | affiché avec `target.review` | `false` pour retirer le bouton « Recette ». Voir [Cahier de recette](#cahier-de-recette). |
| `captureDelay` | `3` | Décompte de la capture différée (« Dans 3 s »), en secondes, de 1 à 10. |
| `dictation` | activée | `{ engine?, cloud?, lang?, maxDurationMs? }`, ou `false` pour retirer « Dicter ». `engine` : `"auto"` (défaut : le hub s'il transcrit, sinon le navigateur), `"hub"` ou `"browser"`. Voir [Dictée](#dictée). |
| `mask` | | Sélecteurs masqués sur la capture, en plus des champs sensibles (voir [Données sensibles](#données-sensibles)). |
| `headers`, `credentials` | | En-têtes ajoutés à l'envoi (objet ou fonction asynchrone). `credentials: "include"` pour un hub protégé par cookie. |
| `metadata` | | Fonction qui renvoie des données libres : compte, tenant, feature flags… |
| `target` | | Où et comment le hub crée les tickets de l'app (projet, colonnes, labels…), envoyé dans chaque retour. Le hub doit l'autoriser (`appTarget`). Voir [Config dans le projet](#config-dans-le-projet). |
| `beforeSend` | | Modifie le rapport avant l'envoi, ou l'annule en renvoyant `false`. |
| `onSubmitted`, `onError` | | Callbacks. |
| `nonce` | nonce d'un `<script nonce>` | CSP stricte, pour les navigateurs sans feuilles de style construites. |
| `zIndex` | `2147483000` | |

Le contrôleur renvoyé par `createSnapticket(options)` expose :
- `update(options)` : recrée le widget seulement si une option structurelle change ;
- `open("select" | "page" | "delayed" | "dictate" | "mine" | "review")` et `close()`. `"delayed"` capture la page après le décompte, `"dictate"` lance la dictée, `"mine"` ouvre « Mes retours », `"review"` le cahier de recette. Un retour réduit est toujours repris en premier ;
- `setUser(user)` ;
- `destroy()`.

**Utilisation** : cliquer sur un élément, ou glisser pour dessiner une zone. « Page entière » capture tout l'écran, « Dans 3 s » laisse le temps d'ouvrir un menu ou de survoler une info-bulle. `Échap` annule et `Ctrl/Cmd + Entrée` envoie.

Le widget reste au-dessus de l'app et utilisable dans ses fenêtres modales (`<dialog>`, pièges à focus), ses popovers, ses menus et en plein écran. Il ne ferme pas les menus ouverts que le testeur veut signaler.

### Attributs du script

`data-endpoint` est requis, avec `data-project` ou `data-config` (voir plus bas). Les autres attributs sont optionnels : `data-env`, `data-release`, `data-locale`, `data-position`, `data-offset="100,36"`, `data-accent`, `data-theme`, `data-hotkey`, `data-credentials`, `data-capture-delay`, `data-max-captures`, `data-dictation="false"`, `data-dictation-engine="auto|hub|browser"`, `data-dictation-cloud="true"`, `data-dictation-lang="fr-FR"`, `data-nonce`.

Pour passer l'utilisateur ou des callbacks, chargez le script sans `data-endpoint`, puis appelez `window.Snapticket.init({ … })`.

### Config dans le projet

`snapticket.config.json` garde dans le code de l'app tout ce qui ne change pas d'un environnement à l'autre : même forme que les options de `init()`, sans les fonctions. Exemple complet : [README](../README.md#config-dans-le-projet).

- **Clés lues** : `project`, `env`, `release`, `locale`, `position`, `offset`, `accentColor`, `theme`, `cssVars`, `zIndex`, `launcher`, `movable`, `hotkey`, `askReporter`, `login`, `types`, `screenshot`, `console`, `network`, `steps`, `captureDelay`, `maxCaptures`, `review`, `dictation`, `mask`, `target`. `$schema` est ignoré.
- **Restent dans le code** : `endpoint`, `credentials`, `headers`, `user` et `nonce`, avec l'activation (variable d'environnement, balise ajoutée en préprod). Présentes dans le fichier, elles sont ignorées avec un avertissement, comme une clé inconnue.
- **`data-config="/snapticket.config.json"`** : le widget télécharge le fichier sur l'origine de la page seulement, redirections comprises. Une autre origine est refusée sans être contactée. Les `data-*` de la balise l'emportent ; `dictation` et `offset` sont fusionnés champ par champ.
- **Erreur** (réseau, HTTP, JSON invalide, valeur du mauvais type, `project` manquant) : un message dans la console, aucun widget, aucune exception dans la page.
- **Sans la balise** (React, Vue…) : importez le JSON et passez-le à `init({ ...config, endpoint })`.
- **Autocomplétion** : `"$schema": "https://<hub>/snapticket.schema.json"`. Le schéma est aussi publié dans `@snapticket/core/snapticket.schema.json`.

`target` part tel quel dans chaque retour (`report.target`, 8 Ko au plus). Le serveur ne l'accepte que si le projet l'autorise (`appTarget`), et seulement pour ce que l'outil permet à une app de choisir :

| Outil | L'app peut choisir | Reste au hub |
|---|---|---|
| Multica | `projectId`, `agentId`, `routing` (20 types, et par type : `status`, `priority`, `labels` (10), `assignAgent`, `runAgent`), `reopenStatus`, `review` (`status`, `validatedStatus`, `bugStatus`) | `allowUnverifiedAgent`, `allowUnverifiedReview` |
| GitHub | `labels` par type, `toValidateLabel` | `owner`, `repo`, `assignees`, `allowPublicScreenshots` |
| GitLab | `labels` par type, `toValidateLabel` | `projectId` |
| Jira | `issueTypes`, `labels` par type, `priorities`, `toValidateStatus` | `projectKey`, `transitions` |
| Linear | `labelIds` par type, `toValidateState` | `teamId`, `projectId` |

S'y ajoute, pour tous les outils, `dictationLabel` (libellé des tickets dictés). `dictationBrief` n'est jamais lu dans `target`.

Statuts Multica permis : `backlog`, `todo`, `in_progress`, `in_review`, `done`, `blocked`, `cancelled`, et l'identifiant d'une colonne propre au projet (`en_recette`, `pret_a_dev`…). Une clé de type s'écrit en minuscules (`a-z`, `0-9`, `-`, `_`). Un label fait 50 caractères au plus, sans virgule.

La cible de l'app est fusionnée sur celle du projet dans le hub : objet par objet, `routing` type par type puis champ par champ. Les champs de l'app l'emportent ; une liste remplace celle du hub (`"labels": []` retire les labels du type). Un nouveau ticket n'est toujours assigné à l'agent que pour un auteur vérifié.

Le ticket garde la part de l'app (`appTarget` dans la mémoire des tickets). Statut, « Mes retours », validation, réouverture, commentaires et doublons la réappliquent sur la cible actuelle du hub : un réglage de sécurité durci dans le hub vaut aussi pour les tickets déjà créés.

Un champ inconnu, réservé ou invalide fait refuser le retour (`400 Invalid target`, avec le détail), plutôt que d'être ignoré : une faute dans le fichier se voit au premier envoi, et une valeur forgée ne passe jamais en silence.

### Charte graphique

```ts
cssVars: {
  "--st-font": "var(--font-sans)",
  "--st-accent": "#45277f",
  "--st-accent-hover": "#3a1a75",
  "--st-radius": "20px",          // fenêtre
  "--st-control-radius": "10px",  // champs et boutons
}
```

Autres variables : `--st-bg`, `--st-weak` (fonds gris), `--st-fg`, `--st-muted`, `--st-border`, `--st-danger`, `--st-success`, `--st-warning`, `--st-feature` (violet : amélioration, à retester), `--st-shadow`.

Sans réglage, le widget est en bleu `#339be3` sur des gris neutres. Il utilise la police Inter si la page l'a déjà, sinon celle du système : il ne télécharge aucune police.

`--st-accent-text` est l'accent utilisé comme texte ou contour : liens, choix sélectionné, focus. Il reprend l'accent, assombri en thème clair si l'accent est trop clair pour un fond blanc, et éclairci en thème sombre. Fixez-le pour choisir vous-même la teinte. Le texte posé sur l'accent est blanc : avec un accent très clair (un jaune, par exemple), fixez aussi `--st-on-accent` à une couleur foncée.

Animations : le widget anime discrètement ses états à partir de la couleur principale.
- **Dictée** : micro animé, onde qui suit la voix (son niveau réel quand le hub transcrit), liseré dégradé.
- **Sélection, capture et envoi** : contour, ligne et bouton dégradés.
- **Confirmation** : la confirmation s'affiche avec une onde.

Les dégradés mêlent l'accent `--st-ai-a` (l'accent par défaut) à deux teintes voisines, `--st-ai-b` (bleu vif) et `--st-ai-c` (bleu ciel). Remplacez ces trois variables pour d'autres couleurs. Donnez-leur la valeur de l'accent pour un rendu sans dégradé. Si le système demande moins d'animations (`prefers-reduced-motion`), tout reste immobile.

## Frameworks

Ces paquets (`@snapticket/react`, `vue`, `angular`, `core`) ne sont pas encore publiés sur npm. En attendant, chargez le script du hub (voir le [README](../README.md#2-ajouter-le-widget)), qui marche avec tous les frameworks.

Un seul widget par page. Pour l'ouvrir depuis un menu, utilisez le handle de l'adaptateur.

**React / Next.js.** Le composant `<Snapticket {...options} enabled />` s'importe depuis un Server Component (le fichier commence par `"use client"`). Pour l'ouvrir aussi depuis un menu, appelez le hook `useSnapticket(options)` à la place du composant, dans le layout. Il renvoie `{ open, close, setUser }`.

**Vue 3 / Nuxt.** `app.use(SnapticketPlugin, options | () => options)`. Avec une fonction, les options sont réactives (utilisateur connecté, langue…). Ensuite, `useSnapticket().open()` dans n'importe quel composant.
- Nuxt : dans `plugins/snapticket.client.ts`, écrire `export default defineNuxtPlugin((n) => n.vueApp.use(SnapticketPlugin, …))`.
- Pour lier le widget à un seul composant : `useSnapticket(options)`.

**Angular 19+.** `provideSnapticket(options | () => options)`.
- Avec une fonction, elle s'exécute dans un contexte d'injection, et les signals lus sont suivis.
- Pour l'ouvrir depuis un menu : `inject(SNAPTICKET).open()`.
- Rien n'est monté côté serveur (SSR), et le widget tourne hors de la zone Angular.

**Svelte / SvelteKit**

```svelte
<script>
  import { onMount } from "svelte";
  import { createSnapticket } from "@snapticket/core";
  import { PUBLIC_SNAPTICKET } from "$env/static/public";

  onMount(() => {
    if (PUBLIC_SNAPTICKET !== "1") return;
    const snapticket = createSnapticket({ endpoint: HUB, project: "mon-app" });
    return () => snapticket.destroy();
  });
</script>
```

**Solid** : `onMount(() => { const s = createSnapticket(o); onCleanup(() => s.destroy()); })`.

**Astro** : dans le layout, `<script>import { init } from "@snapticket/core"; init({ … });</script>`. Le widget survit aux navigations du ClientRouter.

**Preact** : `@snapticket/react` via `preact/compat`, ou `@snapticket/core`.

**Rendu serveur classique** (Symfony, Rails, Django, Laravel, WordPress) : la balise `<script>` du hub, ajoutée par le gabarit seulement hors production.

## Hub

Configuration : un fichier JSON (`SNAPTICKET_CONFIG=chemin`) ou son contenu (`SNAPTICKET_CONFIG_JSON`). Commentaires et virgules finales y sont permis, ainsi que des variables d'environnement dans les chaînes : `"${NOM}"`, ou `"${NOM:-défaut}"` (`$${` pour un `${` littéral). Exemple court : [`apps/hub/snapticket.example.json`](../apps/hub/snapticket.example.json) ; toutes les options commentées : [README](../README.md#5-configuration-complète-du-hub).

| Clé | Défaut | Rôle |
|---|---|---|
| `provider` | `"multica"` | `"github"`, `"gitlab"`, `"jira"`, `"linear"`, ou `"memory"` pour des essais locaux : tickets sur `/tickets`, écoute sur `127.0.0.1`, refusé si `NODE_ENV=production`. |
| `multica`, `github`, `gitlab`, `jira`, `linear` | | Section de l'outil choisi (voir [Outils de tickets](#outils-de-tickets)). |
| `projects.<clé>.origins` | requis | Origines autorisées : `https://recette.app.fr`, `https://*.preview.app.fr`. `"*"` accepte n'importe quel site, sans cookies, et refuse l'identité vérifiée. Le joker couvre les sous-domaines, pas `preview.app.fr` lui-même ; un port s'écrit dans le motif. |
| `projects.<clé>.target` | | Cible dans l'outil : projet Multica, dépôt GitHub… Une clé inconnue est refusée au démarrage. Avec `appTarget`, ce sont les défauts que l'app précise. |
| `projects."*"` | | Entrée qui sert à tout projet non listé : un seul hub pour toute l'organisation. Même contrôle d'origine. Une entrée nommée garde la priorité. |
| `projects.<clé>.appTarget` | `false` | L'app peut préciser la cible dans son `snapticket.config.json` : `true`, ou `{ "projectIds": [...] }` pour limiter les projets visables. Sinon, un retour qui porte une cible est refusé (`400 Target not allowed`). |
| `projects.<clé>.dictationBrief` | | Consigne de l'équipe pour l'agent, placée en tête des tickets dictés, avant l'avertissement (4000 caractères au plus). Texte de confiance : il vient de la config, jamais d'un testeur ni d'une app. Sur `"*"`, elle sert à toutes les apps sans entrée propre. |
| `projects.<clé>.dictationLabel` | `"dictée"` / `"dictation"` | Libellé des tickets dictés, ou `false`. Multica ne l'applique que s'il existe déjà dans l'espace ; Linear ne l'applique pas (identifiants de libellé seulement). L'app peut le remplacer (`target.dictationLabel`) si `appTarget` l'autorise. |
| `projects.<clé>.appTarget.reviewStatuses` | | Colonnes dont l'app peut montrer les tickets dans le [cahier de recette](#cahier-de-recette). Sans elle, seule la colonne de `target.review` écrite dans le hub est lisible. |
| `projects.<clé>.allowUnverifiedReview` | `true` | [Cahier de recette](#cahier-de-recette) ouvert sans vérifier l'auteur, puisque le hub ne répond qu'au réseau interne. `false` exige un auteur vérifié ; c'est le défaut avec `origins: ["*"]`, où n'importe quel site ouvert depuis le réseau interne lirait les tickets. Leurs questions et bugs appellent l'agent, sauf avec `allowUnverifiedAgent: false`. |
| `projects.<clé>.jwt` | | Même forme que `jwt`, mais propre à ce projet : il n'accepte que ce jeton, et l'auteur y est toujours exigé. Sans `jwksUrl`, le secret est dans `SNAPTICKET_JWT_SECRET_<CLÉ>` ; avec, donnez une `audience` différente à chaque projet. À utiliser dès que [plusieurs apps](../README.md#plusieurs-apps-sur-un-même-hub) partagent le hub. Refusé sur `"*"`. |
| `projects.<clé>.login` | | `{ callbackUrl }` : connexion obligatoire avec un compte Multica membre du workspace, en plus de `jwt` ou `cloudflareAccess`. `callbackUrl` est l'adresse de `/v1/reports` vue du navigateur, en https (ou sur localhost). Refusé avec un autre outil que Multica, et avec `origins: ["*"]`. |
| `maxScreenshots` | `5` | Captures par retour, de 1 à 20. |
| `maxConcurrent` | `16` | Retours traités en même temps ; au-delà, `503` et le widget réessaie. Environ 20 Mo de mémoire par retour en cours au pire : `8` pour un conteneur limité à 256 Mo. |
| `dataDir` | | Dossier où le hub écrit la mémoire des tickets (`tickets.jsonl`). Sans lui, doublons et « Mes retours » repartent de zéro à chaque redémarrage. L'image Docker utilise `/data`. Ignoré en mode memory. |
| `lookupRateLimit` | 120 / 10 min | Recherche de tickets, « Mes retours », lecture et validations du cahier de recette, par IP et par projet. |
| `locale` | `"en"` | Langue des tickets. |
| `cloudflareAccess` | | `{ teamDomain, audience }` : auteur vérifié par le JWT Cloudflare Access. |
| `jwt` | | `{ audience, issuer?, jwksUrl? }` : auteur vérifié par un jeton signé, envoyé dans `Authorization: Bearer …` (option `headers` du widget). Avec `jwksUrl` (et `issuer`, alors obligatoire) : jeton d'un SSO, signature asymétrique. Sans : jeton HS256 signé par le back de l'app avec `SNAPTICKET_JWT_SECRET`. Le jeton doit porter `exp`, l'audience, et `email` ou `name`. Voir [Vérifier les auteurs](../README.md#vérifier-les-auteurs). |
| `login` | | `{ sessionHours }` : durée d'une connexion avec Multica, prolongée quand on s'en sert passé la moitié. Défaut : 720 (30 jours, comme Multica), 8760 au plus. Les connexions survivent à un redémarrage avec `dataDir`. |
| `requireIdentity` | `false` | Refuse toute requête sans auteur vérifié : retours, doublons, commentaires, « Mes retours », dictée (`401`). Demande `jwt` ou `cloudflareAccess`. |
| `discussion` | `{ perHour: 30, perTicket: 10, unanswered: 3 }` | Garde-fous des questions et réponses de la recette, qui appellent un agent : par heure et par testeur, sur un même ticket, et d'affilée sans réponse (tous testeurs confondus ; oubliés après une heure). Le volet affiche ce qui reste. Les bugs comptent dans `rateLimit`, les validations dans `lookupRateLimit`. `false` les désactive. |
| `rateLimit` | 30 / heure | `{ max, windowMs }` par IP et par projet, ou `false`. Derrière `"*"`, chaque nom de projet a son compteur, et toutes ces apps partagent en plus, par IP, un plafond de 10 fois la limite : changer de nom ne la contourne pas. Le formulaire affiche les envois restants ; au-delà, le retour est gardé dans le navigateur et part tout seul. |
| `trustProxy` | `false` | Nombre de proxys de confiance devant le hub (`true` = 1). L'IP retenue est celle que votre proxy ajoute à `X-Forwarded-For`, jamais celle écrite par le client. À `true` avec un [relais](#relais) : elle vient alors de `X-Snapticket-Client-Ip`, lu seulement quand la requête n'a pas de `X-Forwarded-For`. |
| `ipHeader` | | En-tête d'IP posé par un proxy interne, comme `x-real-ip`. Une valeur qui n'est pas une adresse IP est ignorée. |
| `publicUrl`, `memoryLimit` | | Mode memory : URL des liens, nombre de tickets gardés (200). |
| `transcription.url` | | Dictée transcrite par le hub : URL http(s) de whisper-server (`"${WHISPER_URL}"`). Absente : pas de transcription, le widget garde le navigateur. Voir [Dictée](#dictée). |
| `transcription.timeoutMs` | 30 s | Attente et transcription d'un morceau ; au-delà, `504`. |
| `transcription.maxConcurrent`, `transcription.maxQueue` | 2, 8 | Morceaux transcrits en même temps, et en attente. File pleine : `503 Busy` avec `Retry-After`, et le widget réessaie. |
| `transcription.rateLimit` | 200 / 10 min | Morceaux par IP et par projet, compteur à part de celui des retours. `false` : pas de limite. |
| `transcription.live` | `true` | Le texte s'affiche pendant que le testeur parle. `false` : à la fin de chaque passage, pour une machine lente. |

| Variable | Rôle |
|---|---|
| `MULTICA_TOKEN`, `GITHUB_TOKEN`, `GITLAB_TOKEN`, `JIRA_TOKEN`, `LINEAR_API_KEY` | Secret de l'outil choisi, du compte qui crée les tickets. |
| `SNAPTICKET_JWT_SECRET` | Secret partagé avec le back de l'app, 32 caractères aléatoires au moins (`openssl rand -hex 32`). Obligatoire avec `jwt` sans `jwksUrl`. |
| `SNAPTICKET_JWT_SECRET_<CLÉ>` | Secret du projet qui a son propre `jwt` : `mon-app` se lit dans `SNAPTICKET_JWT_SECRET_MON_APP`. Un par projet, tous différents. |
| `SNAPTICKET_DATA_DIR` | Remplace `dataDir`. |
| `MULTICA_CF_ACCESS_CLIENT_ID` / `_SECRET` | Service token, si l'API Multica est derrière Cloudflare Access. |
| `PORT`, `HOST` | `3000`. `HOST` vaut `0.0.0.0`, ou `127.0.0.1` en mode memory. Une adresse publique est refusée au démarrage. |

Endpoints :
- `POST /v1/reports` ; `?action=voice` et `?action=transcribe` pour la dictée transcrite (voir [Route serveur sans hub](#route-serveur-sans-hub)) ;
- `GET /snapticket.js`, servi avec un ETag et revalidé à chaque chargement ;
- `GET /snapticket.schema.json` : schéma de `snapticket.config.json`, pour l'autocomplétion (`"$schema"`) ;
- `GET /health`.

**Réseau interne seulement.** Toutes les routes répondent `403 This hub only answers its internal network`, sans réglage pour l'éviter, si :
- la connexion vient d'une adresse publique. Sont internes : `127.0.0.0/8`, `10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`, `100.64.0.0/10`, `169.254.0.0/16`, `::1`, `fc00::/7`, `fe80::/10` ;
- un proxy a noté un visiteur public, ou une valeur illisible, dans `X-Forwarded-For`, `Forwarded`, `X-Real-IP`, `CF-Connecting-IP`, `True-Client-IP`, `Fly-Client-IP`, `X-Client-IP`, `X-Original-Forwarded-For` ou `X-Envoy-External-Address`.

Le premier refus de chaque sorte est expliqué dans les journaux, sans l'adresse du visiteur. Les tests de santé d'un équilibreur doivent donc aussi venir d'une adresse interne.

Au démarrage, le hub avertit d'une configuration risquée : agent sans identité vérifiée, origine `"*"` (plus fort sur l'entrée `"*"`), `allowUnverifiedAgent`, hub joignable du réseau ou `appTarget` sans `requireIdentity`, limite de débit désactivée. Il refuse de démarrer avec un `appTarget` sans liste de projets (`true`) si l'auteur n'est pas exigé (`requireIdentity`), sauf s'il n'écoute que sur la machine (`HOST=127.0.0.1`). Avec `transcription`, il écrit l'hôte de whisper-server et vérifie, sans bloquer, qu'il répond.

## Route serveur sans hub

Pour une app qui a déjà un backend, le widget poste en même origine :

```ts
// app/api/snapticket/route.ts (Next.js)
import { createSnapticketHandler, multica } from "@snapticket/server";

const handler = createSnapticketHandler({
  provider: multica({ apiUrl, token: process.env.MULTICA_TOKEN!, workspace, webUrl }),
  projects: { "mon-app": { target: { projectId, agentId } } },
  locale: "fr",
  identify: async (req) => {
    const user = await getUser(req);
    return user && { email: user.email, name: user.name, verified: true, via: "session" };
  },
  clientIp: ipFromHeader("x-real-ip"), // Vercel ; cf-connecting-ip sur Cloudflare
});

export { handler as GET, handler as POST }; // GET : « Mes retours »
```

- **Hono, Bun, Deno, Workers** : `app.all("/api/snapticket", (c) => handler(c.req.raw))`.
- **Node, Express** : `app.post("/api/snapticket", toNodeListener(handler, { trustProxy: 1 }))`, importé depuis `@snapticket/server/node`, sans body-parser sur cette route.

Options du handler :
- `maxBodyBytes` : 10 Mo, toutes captures comprises (même valeur par défaut dans `createRelay`). Sur Vercel, une requête est limitée à 4,5 Mo : le widget compresse ses captures, mais gardez `maxScreenshots` bas ;
- `maxScreenshotBytes` : 5 Mo par image ;
- `maxScreenshots` : 5 captures par retour (1 à 20) ;
- `maxConcurrent` : 16. Au pire, environ 2 × `maxBodyBytes` de mémoire par retour en cours : baissez-le sur une petite machine plutôt que les tailles ;
- `projects.<clé>.dictationBrief`, `dictationLabel`, `appTarget` et `allowUnverifiedReview`, et l'entrée `projects["*"]` : comme dans le hub ;
- `rateLimit`, `lookupRateLimit`, `discussion`, `clientIp`, `requireIdentity` ;
- `store` : mémoire des tickets. Par défaut `memoryStore()`, ou `fileStore(chemin)` importé depuis `@snapticket/server/file-store` (Node). `false` désactive doublons et « Mes retours » ;
- `dedupe` : anti-doublon d'un renvoi du même rapport (file hors ligne, délai dépassé, 504 d'un proxy alors que le ticket a été créé). Valeurs :
  - `"memory"` : l'instance seulement ;
  - `"store"` : en plus, le store, ce qui couvre un redémarrage, ou plusieurs instances si le store est partagé ;
  - `"provider"` (défaut) : en plus, une recherche dans l'outil de tickets, seulement pour un renvoi annoncé par le widget (`X-Snapticket-Attempt` ≥ 2) ou un rapport créé dans le navigateur il y a 10 s ou plus. Un envoi normal n'attend donc rien de plus. Un ticket retrouvé répond 200 au lieu de 201, et n'entre pas dans « Mes retours » de celui qui renvoie : l'identifiant du rapport est lisible dans le ticket, ce n'est pas une preuve d'auteur ;
- `findTimeoutMs` : durée maximale de cette recherche (5 s), après quoi le ticket est créé ;
- `transcription` : dictée transcrite par le serveur. `{ transcribe, maxConcurrent?, maxQueue?, timeoutMs?, maxChunkMs?, rateLimit?, live? }`, où `transcribe({ audio, language, signal, live })` rend le texte d'un WAV (`live` : aperçu d'un passage encore en cours). `whisperServer({ url, timeoutMs?, prompt? })` en fournit un pour whisper-server (`POST {url}/inference`) ; `prompt` peut donner le vocabulaire de l'app. Défauts : 2 en même temps, 8 en attente, 30 s, morceaux de 30 s au plus (`maxChunkMs`, de 1 à 120 s), 200 morceaux par IP et par projet sur 10 min ;
- `onError(error, { project, reportId, ticketId?, action?, capture? })`. Une image refusée par l'outil n'empêche pas le ticket : une note la remplace, et `action: "screenshot"` avec `capture` signale laquelle. Une transcription en échec arrive avec `action: "transcribe"`, sans le son.

Le projet, l'origine et le débit sont contrôlés avant la lecture du corps de la requête.

**Dictée transcrite par le serveur** : deux actions, avec les mêmes contrôles que les autres (projet annoncé, origine, préflight CORS).
- `GET ?project=…&action=voice` : `{ transcription: true, sampleRate: 16000, maxChunkMs, live }`, ou `{ transcription: false }`. Le widget s'en sert pour choisir son moteur. Comptée avec les consultations (`lookupRateLimit`).
- `POST ?project=…&action=transcribe` : le corps est le WAV brut (`Content-Type: audio/wav`), la langue est dans l'en-tête `X-Snapticket-Lang` (BCP 47, réduite à `fr`, `en`… ; absente : détection automatique). Réponse : `{ text }`, 2000 caractères au plus, phrases inventées par Whisper retirées. Le débit (`transcription.rateLimit`) puis l'identité (`requireIdentity`) sont vérifiés avant de lire le son ; la taille annoncée aussi, et la lecture s'arrête à la limite.
- `POST ?project=…&action=transcribe-live` : la même chose pour un passage encore en cours. L'aperçu ne prend qu'une place libre (`503 Busy` sinon, jamais de file) et a son propre débit : 400 par minute, par IP et par projet. `404` avec `live: false`.
- Le WAV doit être RIFF/WAVE, PCM 16 bits, mono, 16 000 Hz, avec un bloc `data`, et durer au plus `maxChunkMs`. Erreurs : `415 Audio must be WAV`, `415 Audio must be PCM 16-bit mono 16 kHz`, `400 Malformed WAV: …`, `400 Invalid language`, `413 Audio too long`, `413 Payload too large`, `503 Busy` (avec `Retry-After`), `504 Transcription timed out`, `502 Transcription failed`, `404 Transcription not enabled`.
- Le son n'est jamais gardé ni journalisé : il ne vit que le temps de la requête.

**Recherche et limite**
- `POST ?project=…&action=search` (`{ query, target? }`) : `{ matches: [{ id, key?, url?, title, status, createdAt }] }`, 8 tickets ouverts au plus, par numéro (`APP-78`, `78`) ou par mots du titre. Cherche dans l'outil (Multica) si l'auteur a accès au cahier de recette, sinon parmi les tickets créés par Snapticket. `501` si l'outil ne sait pas commenter.
- Un retour avec `report.duplicateOf: { ticketId }` est ajouté en entier (texte, captures, étapes) au ticket choisi. `404 Ticket not found` s'il n'existe plus.
- `GET ?project=…&action=limits` : `{ reports: { max, remaining, windowMs, resetInMs } }`, ou `{ reports: null }` sans limite. Une réponse `429` donne le temps à attendre : `retryInMs` dans le corps, et l'en-tête `Retry-After`.

**Cahier de recette** : quatre actions en `POST ?project=…&action=…`, corps JSON avec `target` (celle de l'app, facultative), sans le `store`.
- `review` : `{ tickets: [{ id, key?, url?, title, state, statusLabel, updatedAt, by? }], truncated }`. Liste gardée 10 s. États : `pending`, `question`, `answered`, `bug`, `retest`, `validated`.
- `review-ticket` (`ticketId`) : `{ ticket }`, avec en plus `description`, `criteria: [{ text, steps? }]` et `messages` (20 derniers commentaires).
- `review-validate` (`ticketId`, `requestId?`, `message?`, `criteria?: [{ text, ok }]`) et `review-question` (`message` requis, `reply?: true` pour répondre au dernier message dans la même discussion) : `{ id, key?, url?, agentNotified, incomplete? }`. `incomplete` : commentaire posté, mais la colonne ou l'état n'a pas suivi. `requestId` (UUID) : gardé d'un essai à l'autre, il évite un second commentaire.
- Un bug est un retour normal avec `report.review: { ticketId, criteria? }` : il devient un commentaire du ticket, avec la même réponse.
- Erreurs : `403 Review requires a verified author`, `404 Review requires appTarget.projectIds` ou `appTarget.reviewStatuses` (l'app choisit un projet ou une colonne que le serveur ne liste pas), `404 Review not enabled`, `404 Ticket not found`, `501` si l'outil n'a pas de cahier de recette.

**Format d'un retour** (pour un client ou un relais maison) : `POST` en `multipart/form-data`, avec une part `report` (JSON) puis une part `screenshot` par capture qui a une image, dans l'ordre des captures. Le JSON seul est accepté sans image.
- `report.captures` : au plus `maxScreenshots` entrées `{ kind, element?, area?, scroll?, url, title?, at, delayed?, caption?, annotated?, hasImage }`. Dès qu'il est présent, il fait foi ; le widget recopie aussi `captures[0]` dans `selection` pour les serveurs plus anciens.
- `report.dictation` : `{ transcript, lang, engine: "local" | "cloud" | "hub", durationMs, segments? }`, où `segments[].capture` est l'index (à partir de 0) de la capture prise pendant ce passage. `engine` est déclaré par le widget, ce n'est pas une preuve. Avec une dictée qui a du texte, le titre, la description et les captures sont facultatifs. Sans titre, le ticket prend un titre neutre, que l'agent de l'outil réécrira : `[Bug] Retour dicté · /chemin` (`Dictated report` en anglais), avec le chemin de la page de la première capture, ou de l'envoi, sans requête ni fragment, 80 caractères au plus.
- `report.target` : objet JSON de 8 Ko au plus, la cible choisie par l'app (voir [Config dans le projet](#config-dans-le-projet)). Il n'est pas transmis à l'outil dans le rapport : seulement fusionné dans la cible.
- En-tête `X-Snapticket-Attempt` : `1` au premier envoi, `2` et plus pour un renvoi.
- Erreurs : `400 Too many screenshots`, `400 Screenshots do not match captures`, `400 Screenshot must be PNG, JPEG or WebP`, `413 Screenshot too large`, `413 Payload too large`, `400 Invalid report` (avec `details`), `400 Target not allowed`, `400 Invalid target` (avec `details`).

**Outil de tickets maison** : `createTicket` reçoit `screenshots` (toutes les images, chacune avec son numéro de capture), `labels` (libellés en plus, comme celui de la dictée), `agentBrief` (consigne de confiance à passer à `renderMarkdown`) et `onWarning` pour une image refusée. `imagesOf(input)` lit aussi l'ancien champ `screenshot`, déprécié. `parseAppTarget(raw)` déclare ce qu'une app peut choisir : renvoyer la part validée, lever une erreur (`ZodError` de préférence) pour tout le reste. Sans elle, `appTarget` est refusé au démarrage et toute cible venue d'une app est refusée. `review: { enabled, column?, list, get, record }` (`ReviewProvider`) ajoute le cahier de recette ; `renderReview` écrit ses commentaires et `reviewText` les relit.

### Relais

La route de l'app qui transmet au hub, par exemple sur `/snapticket/`. En Node :

```ts
const relay = createRelay({
  target: "http://snapticket-hub:3000/v1/reports",
  authorize: async (request) => Boolean(await getUser(request)), // obligatoire : qui a le droit de passer
  forwardHeaders: ["authorization"],                             // ou "cf-access-jwt-assertion"
  origin: "https://preprod.mon-app.fr",                          // facultatif : adresse publique de l'app, voir ci-dessous
});
export { relay as GET, relay as POST };
```

Le navigateur n'envoie pas d'`Origin` avec un `GET` vers sa propre origine : le relais la déduit du `Referer`, sinon de l'adresse de la requête. Précisez `origin` si l'app est derrière un proxy qui change le schéma ou l'hôte et qu'elle interdit le `Referer`.

Dans un autre langage, la route doit :
1. **vérifier la session**, et répondre `401` sinon. C'est elle qui protège le hub d'Internet. Seule exception, `GET …?action=login-callback` : c'est une navigation venue de Multica, sans jeton `Bearer` ni cookie `SameSite=Strict`, et la page ne fait que rendre un code au widget qui l'attend ;
2. transmettre `POST` et `GET` de `/v1/reports`, avec leur query (`project`, `action`, et `state`, `code`, `error` au retour de Multica), et `GET /snapticket.js`, qui peut rester sans session ;
3. passer le corps tel quel (10 Mo au plus), avec `Content-Type`, `Origin`, `X-Snapticket-Key`, `X-Snapticket-Session`, `X-Snapticket-Attempt`, `X-Snapticket-Lang`, et l'en-tête d'identité s'il y en a un. Un `GET` sans `Origin` : ajouter celle de l'app ;
4. mettre l'adresse du testeur dans `X-Snapticket-Client-Ip`, avec `"trustProxy": true` dans le hub, et **ne pas recopier** `X-Forwarded-For` et les autres en-têtes d'adresse ;
5. rendre le statut, le corps, `Content-Type`, `Content-Security-Policy`, `ETag`, `Cache-Control` et `Retry-After`.

## Côté testeur

**Étapes de reproduction.** Le widget garde les 30 dernières actions :
- clics (avec l'élément cliqué) ;
- champs modifiés (leur libellé, jamais leur valeur) ;
- envois de formulaire ;
- navigations, avec les jetons retirés des URL ;
- touches Entrée et Échap.

Le texte d'un élément masqué n'est jamais repris. Le ticket les liste dans « Étapes avant le retour ». Le testeur peut les retirer avec les autres infos techniques.

**Plusieurs captures.** « Ajouter une capture » relance la sélection, jusqu'à `maxCaptures`. Chaque capture garde sa page, sa cible et sa légende, et peut perdre son image en gardant son contexte. « Réduire » met le retour de côté dans le lanceur : le testeur navigue vers une autre page de l'app, puis le reprend. Ce brouillon reste en mémoire, jamais écrit, et disparaît à la déconnexion ou au changement de compte.

**Annotations.** « Annoter », sous l'aperçu, ouvre un éditeur plein écran : flèche, cadre, texte, flou, couleur. Une forme se sélectionne pour être déplacée, réorientée, redimensionnée (texte agrandi ou réduit) ou supprimée, et tout s'annule. Les annotations sont fusionnées dans l'image envoyée, et restent modifiables tant que le retour n'est pas parti.

### Dictée

« Dicter » : le testeur décrit le problème à voix haute pendant qu'il utilise l'app. Il peut ajouter des captures en parlant ; chacune est rattachée à la phrase en cours. À la fin, il voit le texte, choisit le type et peut encore ajouter une capture. « Créer le ticket » l'envoie tout de suite ; « Relire » ouvre le formulaire prérempli. Un envoi refusé ouvre aussi le formulaire, avec l'erreur et rien de perdu. Le titre y reste vide et facultatif (« Facultatif : la dictée suffit ») tant que la dictée a du texte. Le ticket reprend la dictée, passage par passage, avec ses repères de capture, et une consigne d'équipe pour l'agent (`dictationBrief` du projet).

Trois moteurs, choisis dans cet ordre avec `engine: "auto"` (défaut) :
- **Transcrite par le hub**, s'il a `transcription` (`?action=voice`) : tous les navigateurs récents, sans rien à télécharger. Le widget ouvre le micro, découpe la parole sur les silences (300 ms gardés avant la voix, fin après 0,75 s de silence, 25 s au plus) et envoie chaque passage en WAV 16 kHz mono, deux à la fois au plus, dans l'ordre. Pendant que le testeur parle, le passage en cours est aussi transcrit au fur et à mesure (un aperçu à la fois, au rythme du serveur) : le texte s'affiche en direct, puis sa version définitive le remplace. Un passage refusé parce que le serveur est occupé ou le réseau coupé est réessayé trois fois (1, 2, 4 s), puis signalé : « Un passage n'a pas pu être transcrit ». « Terminer » envoie le passage en cours et attend les derniers mots, 30 s au plus. Le micro et l'onde suivent le vrai niveau de la voix. Le son reste en mémoire le temps de l'envoi : jamais dans IndexedDB ni dans la file hors ligne, jamais dans le ticket.
- **Sur l'appareil** : la reconnaissance tourne dans le navigateur (Chrome récent, sous Windows, macOS et Linux), sans rien envoyer à un service vocal. Le modèle de la langue (qualité « dictée » si le navigateur la propose) se télécharge une fois. Le navigateur ne donne pas d'avancement : le widget montre une barre animée et le temps écoulé, et propose d'écrire le retour si le téléchargement dépasse une minute.
- **Service en ligne** seulement avec `dictation: { cloud: true }` : le son part alors chez l'éditeur du navigateur.
- **Aucun moteur possible** (hub sans transcription, et Firefox, ou Safari sans `cloud`) : le bouton reste, et un message conseille Google Chrome.

`engine: "hub"` n'utilise que le hub (jamais un service vocal du navigateur) ; `"browser"` ne le consulte pas. Le micro est coupé à « Terminer », « Annuler », à la fermeture de la page et à `destroy()`.

**Ajouter à un ticket existant.** Un lien en haut du formulaire ouvre une recherche par numéro ou par titre. Choisir un ticket n'envoie rien : il s'affiche en haut du formulaire, et « Envoyer » devient « Ajouter à APP-78 ». Le retour entier part alors en commentaire du ticket.

**Mes retours.** Le widget génère une clé aléatoire, gardée dans le navigateur. Le serveur n'en conserve que l'empreinte (SHA-256), et elle seule permet de consulter ses tickets.

« Mes retours » (barre de sélection, ou `open("mine")`) affiche le statut de chaque ticket. Un point sur le bouton signale un ticket à revalider. Pour ceux-là, le testeur choisit :
- « Valider » : le ticket passe en terminé ;
- « Toujours KO » : le ticket repart à faire, avec son message en commentaire.

Avec une identité vérifiée, ses tickets le suivent d'un navigateur à l'autre.

| Statut Snapticket | Multica | GitHub / GitLab | Jira | Linear |
|---|---|---|---|---|
| à faire | backlog, todo | ouvert | catégorie « À faire » | backlog, unstarted |
| en cours | in_progress, blocked | — | catégorie « En cours » | started |
| à revalider | in_review | label `to-validate` | statut `toValidateStatus` | état `toValidateState` |
| terminé | done | fermé (terminé) | catégorie « Terminé » | completed |

### Cahier de recette

« Recette » (Multica, avec `target.review`) ouvre un volet non bloquant : le testeur manipule l'app en gardant les critères sous les yeux. Le ticket ouvert et les critères jugés sont gardés le temps de l'onglet (`sessionStorage`), donc au fil des pages ; les critères jugés survivent aussi à sa fermeture (`localStorage`). Une réponse ou une question commencée y reste aussi, le temps de l'onglet. Tout est oublié au changement de compte. Une réponse attendue est cherchée toutes les 20 s pendant trois minutes, puis toutes les minutes, seulement si l'onglet est visible.

- **Critères** : section « Critères d'acceptation », « Critères de recette », « Acceptance criteria » ou « Definition of done », en titre, en gras ou seule sur sa ligne. Un critère par scénario Gherkin, par élément de liste, par ligne de tableau, sinon par ligne de texte ; 50 au plus. Plusieurs sections : celle en Gherkin l'emporte. Sans section : un bloc Gherkin, un tableau avec une colonne « Résultat attendu », ou le « Résultat attendu » d'un bug avec ses étapes de reproduction. Sinon, le volet montre la description. Le skill [`ticket-recettable`](../skills/ticket-recettable/SKILL.md) décrit ce format.
- **Liste** : par groupes, ce qui attend le testeur d'abord (réponses reçues, en cours, à retester, à tester, en attente, bugs, validés), et par pages de 20. « En cours » : des critères sont déjà jugés. Seul ce testeur le voit, dans son navigateur.
- **Colonnes** (`target.review`, dans le hub ou l'app) : `status` (défaut `in_review`), `validatedStatus` (défaut `done`), `bugStatus` (défaut `reopenStatus`, sinon `todo`). `false` laisse le ticket en place. `projectId` est requis. Une colonne choisie par l'app doit figurer dans `appTarget.reviewStatuses`, ou être celle du hub.
- **État partagé** : gardé dans les métadonnées de l'issue (`snapticket_review` et `snapticket_review_info`), donc commun à tous les testeurs et conservé au redémarrage du hub.
- **Agent** : question, réponse et bug mentionnent l'agent ou l'équipe en charge du ticket, sinon le dernier agent à y avoir écrit, sinon `agentId`. C'est vrai pour tous les testeurs ; `allowUnverifiedAgent: false` dans le hub le réserve aux auteurs vérifiés. Pour un bug, la consigne demande de vérifier, de corriger s'il est réel, puis de remettre le ticket dans la colonne `status`. Une réponse continue la même discussion. Une validation ne réveille personne. Le changement de colonne après un bug ne relance pas l'agent, déjà appelé par le commentaire.
- **Garde-fous** (`discussion`, dans le hub) : questions et réponses sont limitées à 30 par heure et par testeur, 10 sur un même ticket, et 3 d'affilée sans réponse de l'agent ou de l'équipe, tous testeurs confondus. Une réponse remet ce dernier compte à zéro ; sans réponse, il expire après une heure. Au-delà : `429`, avec `retryInMs` et `quota: { remaining, resetInMs, reason }` (`reason` : `hour`, `ticket` ou `unanswered`), que rendent aussi `review-ticket` et `review-question`. Le même message n'est pas renvoyé tant qu'il attend une réponse.
- **À la voix** : le micro d'une réponse ou d'une question ouvre la [dictée](#dictée) dans le champ, avec les mêmes réglages (`dictation`). Le texte s'ajoute au champ, à relire avant l'envoi. Replier ou fermer le volet coupe le micro. `dictation: false` retire le bouton.
- **Bug hors ligne** : il attend dans le navigateur, comme un retour. Session expirée : il repart à la prochaine connexion. Ticket sorti de la recette entre-temps : il devient un ticket normal.
- **Limites** : 500 tickets de la colonne, et 200 par état déjà recetté, du plus récent.

**Hors ligne.** Si le serveur est injoignable (réseau, 429, 502, 503, 504), le retour et sa capture sont gardés dans le navigateur (IndexedDB) :
- ils sont renvoyés au prochain chargement, au retour du réseau, puis toutes les minutes ;
- 20 retours et 7 jours au plus ;
- aucun ticket en double, grâce à l'identifiant du rapport. Un retour ajouté à un ticket existant n'a cette garantie qu'avec Multica : ailleurs, un renvoi après une réponse perdue peut répéter le commentaire.

Hors du cahier de recette, les commentaires, validations et réouvertures d'un testeur non vérifié ne déclenchent jamais d'agent.

## Multica

| Type | Statut | Priorité | Agent (auteur vérifié) |
|---|---|---|---|
| `bug` | `todo` | selon la gravité : bloquant → urgent, majeur → high, mineur → low | assigné et lancé |
| `improvement` | `backlog` | medium | assigné, non lancé |
| `idea` | `backlog` | low | non assigné |
| `question` | `backlog` | none | non assigné |

Chaque ligne se modifie par projet : `target.routing.bug = { status, priority, assignAgent, runAgent, labels }`, dans le hub ou dans le `snapticket.config.json` de l'app (les deux sont fusionnés champ par champ).

**Un nouveau ticket n'est jamais assigné à l'agent pour un auteur non vérifié.** Son texte peut contenir des consignes écrites par n'importe qui. Le cahier de recette, réservé à l'équipe, appelle l'agent pour tous. `allowUnverifiedAgent: true` lève la règle partout, `false` l'étend au cahier de recette. `true` est à réserver aux apps que seule l'équipe peut ouvrir. En tête de chaque ticket, un avertissement rappelle à l'agent que le contenu est une donnée à analyser.

Les labels `bug`, `improvement`, `idea` et `question` sont retrouvés par leur nom, s'ils existent dans Multica. La capture est jointe à l'issue. Si le dépôt échoue, le ticket part quand même, avec une note.

« Toujours KO » remet l'issue en `todo` (`target.reopenStatus` pour changer). Si l'auteur n'est pas vérifié, l'agent n'est pas relancé (`suppress_run`), et le commentaire ne le déclenche pas (`suppress_agent_ids`).

> Les versions de Multica antérieures à 0.7 ignorent `suppress_run`, `attachment_ids` et `label_ids`. L'agent y démarre dès qu'il est assigné.

## Outils de tickets

| `provider` | Section | Secret | `target` de chaque projet |
|---|---|---|---|
| `multica` | `{ apiUrl, workspace, webUrl? }` (`webUrl` : le site, s'il n'a pas la même adresse que l'API ; nécessaire à `login`) | `MULTICA_TOKEN` | `{ projectId?, agentId?, routing?, allowUnverifiedAgent?, reopenStatus?, review? }` |
| `github` | `{ apiUrl? }` (GitHub Enterprise) | `GITHUB_TOKEN` | `{ owner, repo, labels?, assignees?, toValidateLabel?, allowPublicScreenshots? }` |
| `gitlab` | `{ apiUrl? }` (`https://gitlab.com/api/v4`) | `GITLAB_TOKEN` | `{ projectId, labels?, toValidateLabel? }` |
| `jira` | `{ baseUrl, email?, deployment?, webUrl? }` | `JIRA_TOKEN` | `{ projectKey, issueTypes?, labels?, priorities?, toValidateStatus?, transitions? }` |
| `linear` | `{ apiUrl? }` | `LINEAR_API_KEY` | `{ teamId, projectId?, labelIds?, toValidateState? }` |

`labels` (ou `labelIds` pour Linear) associe un type de retour à des labels : `{ "bug": ["bug", "recette"] }`.

- **GitHub** : jeton à grain fin avec les droits Issues et Contents en écriture.
  - Les captures sont déposées sur une branche `snapticket-assets` du dépôt. Sur un dépôt public, elles ne le sont pas sans `allowPublicScreenshots: true` : la page de recette serait visible de tous.
  - Copilot n'est assigné que pour un auteur vérifié, car l'assigner lance un agent.
- **GitLab** : jeton de projet ou personnel, avec le scope `api`.
  - La capture est un upload du projet.
  - Les commandes rapides (`/close`, `/assign`…) sont neutralisées dans tout le texte envoyé.
- **Jira** :
  - **Cloud** : jeton d'API plus `email`, description en ADF, capture en pièce jointe.
  - **Data Center** : jeton personnel (Bearer), description en wiki markup, entièrement échappée.
  - Valider et rouvrir passe par les transitions du workflow : la première qui mène à la bonne catégorie, ou celle nommée dans `transitions`.
- **Linear** : clé d'API personnelle. La capture est déposée chez Linear (`fileUpload`).

## Fichier source dans les tickets

Chaque élément HTML reçoit `data-snap-src="src/components/Header.tsx:42"`. Le ticket indique alors le fichier et la ligne de l'élément ciblé.

```ts
// vite.config.ts : React, Preact, Solid (JSX)
import { snapticketSource } from "@snapticket/build";
plugins: [snapticketSource({ enabled: process.env.SNAPTICKET === "1" }), react()];

// vite.config.ts : Vue
import { snapticketVue } from "@snapticket/build";
vue({ template: { compilerOptions: { nodeTransforms: [snapticketVue({ enabled: process.env.SNAPTICKET === "1" })] } } });

// next.config.ts : Turbopack (webpack : même loader, avec enforce: "pre")
turbopack: { rules: { "*.tsx": { loaders: [{ loader: "@snapticket/build/loader", options: { enabled: true } }] } } }
```

Par défaut, la transformation est désactivée sur un build de production : les attributs exposent l'arborescence du code. Activez-la explicitement sur le build de recette. Seules les balises HTML et SVG natives sont annotées, et les objets 3D de React Three Fiber ne sont pas touchés.

## Données sensibles

- Le jeton Multica ne quitte jamais le serveur.
- Sur la capture, ces champs sont masqués :
  - les mots de passe ;
  - les champs de carte bancaire (`autocomplete="cc-*"`) ;
  - les codes à usage unique ;
  - `[data-snap-mask]` ;
  - vos sélecteurs `mask`.
  
  Ils sont cachés dans le clone rendu, puis recouverts. Leur texte n'est jamais envoyé.
- Les jetons sont masqués dans les URL (paramètres `token`, `code`, `session`, `key`… et segments qui ressemblent à un jeton) et dans les messages console (JWT, `Bearer …`).
- Le testeur peut retirer la capture et décocher les infos techniques avant d'envoyer.
- Côté serveur :
  - tout est validé, nettoyé (caractères de contrôle et bidirectionnels) et borné ;
  - le nombre d'images doit correspondre aux captures, et le type réel de chaque image est lu dans ses octets ;
  - le texte du testeur est échappé : il ne peut produire ni image, ni lien caché, ni HTML, ni mention.

**CSP de la page testée** : `img-src data: blob:` pour la capture, et `connect-src` vers le hub.

## Limites connues

- La capture est un rendu du DOM. Les iframes d'un autre domaine, les canvas « tainted » et certaines vidéos apparaissent vides.
- Les limites (envois, consultations, discussions) sont en mémoire, par instance du hub, et comptées par adresse IP : une équipe derrière la même adresse se les partage. Avec un auteur vérifié, celles des discussions comptent par personne.
- Anti-doublon des renvois avec plusieurs instances sans store partagé : la recherche dans l'outil le couvre « au mieux ». L'index de recherche de GitHub a jusqu'à une minute de retard, celui de Multica peut être légèrement décalé.
- Sans `transcription` sur le hub, la dictée dépend de la reconnaissance vocale du navigateur : sur l'appareil, seul Chrome récent la propose aujourd'hui.
- Dictée transcrite par le hub : la qualité et la vitesse dépendent du modèle Whisper et du CPU du hub. Le découpage sur les silences suppose un micro raisonnablement calme ; un bruit continu est appris comme fond en 3 s environ.
- L'historique (console, requêtes, étapes) suit l'onglet pendant 15 minutes, rechargements compris, mais pas un nouvel onglet.
- `fileStore` suppose un seul processus qui écrit le fichier : une instance de hub par dossier de données.
- Hors de Multica, on n'ajoute un retour qu'à un ticket créé par Snapticket.
- La limite d'envois affichée est celle du hub à l'ouverture du formulaire : un autre testeur derrière la même adresse peut la consommer entre-temps.
