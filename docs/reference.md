# Référence

- [Widget](#widget) : options, attributs du script, charte graphique
- [Frameworks](#frameworks) : React, Vue, Angular, Svelte, Solid, Astro, sans framework
- [Hub](#hub) : configuration, variables d'environnement, proxy
- [Route serveur sans hub](#route-serveur-sans-hub) : Next.js, Hono, Express, relais
- [Multica](#multica) : routage, agent, labels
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
| `hotkey` | `"alt+shift+s"` | `mod` = Cmd sur macOS, Ctrl ailleurs. `false` pour désactiver. |
| `screenshot`, `console`, `network` | `true` | Capture, erreurs console et requêtes en échec. |
| `mask` | | Sélecteurs masqués sur la capture, en plus des champs sensibles (voir [Données sensibles](#données-sensibles)). |
| `headers`, `credentials` | | En-têtes ajoutés à l'envoi (objet ou fonction asynchrone). `credentials: "include"` pour un hub protégé par cookie. |
| `metadata` | | Fonction qui renvoie des données libres : compte, tenant, feature flags… |
| `beforeSend` | | Modifie le rapport avant l'envoi, ou l'annule en renvoyant `false`. |
| `onSubmitted`, `onError` | | Callbacks. |
| `nonce` | nonce d'un `<script nonce>` | CSP stricte, pour les navigateurs sans feuilles de style construites. |
| `zIndex` | `2147483000` | |

Le contrôleur renvoyé par `createSnapticket(options)` expose :
- `update(options)` : recrée le widget seulement si une option structurelle change ;
- `open("select" | "page")` et `close()` ;
- `setUser(user)` ;
- `destroy()`.

**Utilisation** : cliquer sur un élément, ou glisser pour dessiner une zone. « Page entière » capture tout l'écran, `Échap` annule et `Ctrl/Cmd + Entrée` envoie.

### Attributs du script

`data-endpoint` et `data-project` sont requis. Les autres attributs sont optionnels : `data-env`, `data-release`, `data-locale`, `data-position`, `data-offset="100,36"`, `data-accent`, `data-theme`, `data-hotkey`, `data-credentials`, `data-nonce`.

Pour passer l'utilisateur ou des callbacks, chargez le script sans `data-endpoint`, puis appelez `window.Snapticket.init({ … })`.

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

Autres variables : `--st-bg`, `--st-fg`, `--st-muted`, `--st-border`, `--st-danger`, `--st-success`, `--st-shadow`.

## Frameworks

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

Configuration : un fichier JSON (`SNAPTICKET_CONFIG=chemin`) ou son contenu (`SNAPTICKET_CONFIG_JSON`). Exemple : [`apps/hub/snapticket.example.json`](../apps/hub/snapticket.example.json).

| Clé | Défaut | Rôle |
|---|---|---|
| `provider` | `"multica"` | `"memory"` pour des essais locaux : tickets sur `/tickets`, écoute sur `127.0.0.1`, refusé si `NODE_ENV=production`. |
| `multica` | | `{ apiUrl, workspace, webUrl? }` |
| `projects.<clé>.origins` | | Origines autorisées : `https://recette.app.fr`, `https://*.preview.app.fr`. `"*"` accepte n'importe quel site, sans cookies, et refuse l'identité vérifiée. |
| `projects.<clé>.target` | | `{ projectId, agentId, routing, allowUnverifiedAgent }` (voir [Multica](#multica)). |
| `locale` | `"en"` | Langue des tickets. |
| `cloudflareAccess` | | `{ teamDomain, audience }` : auteur vérifié par le JWT Cloudflare Access. |
| `requireIdentity` | `false` | Refuse les retours sans auteur vérifié. |
| `rateLimit` | 30 / 10 min | `{ max, windowMs }` par IP et par projet, ou `false`. |
| `trustProxy` | `false` | Nombre de proxys de confiance devant le hub (`true` = 1). L'IP retenue est celle que votre proxy ajoute à `X-Forwarded-For`, jamais celle écrite par le client. |
| `ipHeader` | | En-tête d'IP posé par la plateforme : `cf-connecting-ip` derrière Cloudflare, `fly-client-ip` sur Fly.io… À utiliser seulement si le hub n'est joignable que par elle. |
| `publicUrl`, `memoryLimit` | | Mode memory : URL des liens, nombre de tickets gardés (200). |

| Variable | Rôle |
|---|---|
| `MULTICA_TOKEN` | Jeton personnel du compte qui crée les tickets. |
| `MULTICA_CF_ACCESS_CLIENT_ID` / `_SECRET` | Service token, si l'API Multica est derrière Cloudflare Access. |
| `PORT`, `HOST` | `3000`. `HOST` vaut `0.0.0.0`, ou `127.0.0.1` en mode memory. |

Endpoints :
- `POST /v1/reports` ;
- `GET /snapticket.js`, servi avec un ETag et revalidé à chaque chargement ;
- `GET /health`.

Au démarrage, le hub avertit d'une configuration risquée : agent sans identité vérifiée, origine `"*"`, `allowUnverifiedAgent`.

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

export { handler as POST };
```

- **Hono, Bun, Deno, Workers** : `app.all("/api/snapticket", (c) => handler(c.req.raw))`.
- **Node, Express** : `app.post("/api/snapticket", toNodeListener(handler, { trustProxy: 1 }))`, importé depuis `@snapticket/server/node`, sans body-parser sur cette route.

Options du handler :
- `maxBodyBytes` : 6 Mo ;
- `maxScreenshotBytes` : 5 Mo ;
- `maxConcurrent` : 16 ;
- `rateLimit`, `clientIp`, `requireIdentity` ;
- `onError`.

Le projet, l'origine et le débit sont contrôlés avant la lecture du corps de la requête.

**Relais** : quand le hub est sur un réseau privé, une route de l'app transmet avec `createRelay({ target, headers, forwardHeaders })`. Les secrets restent côté serveur.

## Multica

| Type | Statut | Priorité | Agent (auteur vérifié) |
|---|---|---|---|
| `bug` | `todo` | selon la gravité : bloquant → urgent, majeur → high, mineur → low | assigné et lancé |
| `improvement` | `backlog` | medium | assigné, non lancé |
| `idea` | `backlog` | low | non assigné |
| `question` | `backlog` | none | non assigné |

Chaque ligne se modifie par projet : `target.routing.bug = { status, priority, assignAgent, runAgent, labels }`.

**L'agent n'est jamais assigné pour un auteur non vérifié.** Le texte d'un ticket peut contenir des consignes écrites par n'importe qui. `allowUnverifiedAgent: true` lève cette règle : à réserver à un hub fermé (VPN, réseau privé). En tête de chaque ticket, un avertissement rappelle à l'agent que le contenu est une donnée à analyser.

Les labels `bug`, `improvement`, `idea` et `question` sont retrouvés par leur nom, s'ils existent dans Multica. La capture est jointe à l'issue. Si le dépôt échoue, le ticket part quand même, avec une note.

> Les versions de Multica antérieures à 0.7 ignorent `suppress_run`, `attachment_ids` et `label_ids`. L'agent y démarre dès qu'il est assigné.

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
  - le type réel de l'image est lu dans ses octets ;
  - le texte du testeur est échappé : il ne peut produire ni image, ni lien caché, ni HTML, ni mention.

**CSP de la page testée** : `img-src data: blob:` pour la capture, et `connect-src` vers le hub.

## Limites connues

- La capture est un rendu du DOM. Les iframes d'un autre domaine, les canvas « tainted » et certaines vidéos apparaissent vides.
- L'idempotence et la limite de débit sont en mémoire. Avec plusieurs instances du hub derrière un répartiteur, un renvoi peut créer un doublon.
