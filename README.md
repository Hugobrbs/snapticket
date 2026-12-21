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
- **Hors ligne** : un retour envoyé sans réseau part dès que la connexion revient.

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
      "target": { "projectId": "UUID-du-projet-multica", "agentId": "UUID-de-l-agent" }
    }
  }
}
```

```bash
docker build -f apps/hub/Dockerfile -t snapticket-hub .
docker run -p 3000:3000 -v snapticket-data:/data \
  -e MULTICA_TOKEN=mul_xxx -e SNAPTICKET_CONFIG_JSON="$(cat snapticket.json)" snapticket-hub
```

Le volume `/data` garde la mémoire des tickets (doublons, « Mes retours ») entre deux redémarrages.

**Viser le bon Multica :**

| Valeur | Où la trouver |
|---|---|
| `multica.apiUrl` | L'URL de l'API de votre instance Multica. |
| `multica.workspace` | Le slug du workspace, visible dans l'URL de Multica. |
| `multica.webUrl` | L'URL de l'interface, pour le lien renvoyé au testeur. |
| `MULTICA_TOKEN` | Un jeton personnel (**Settings → Tokens**) du compte qui créera les tickets. Il se passe dans l'environnement, jamais dans le fichier. |
| `projectId`, `agentId` | Les UUID du projet et de l'agent dans Multica. |

**Un autre outil ?** Indiquez `"provider": "github"`, `"gitlab"`, `"jira"` ou `"linear"`, et passez son secret dans l'environnement (`GITHUB_TOKEN`, `GITLAB_TOKEN`, `JIRA_TOKEN` ou `LINEAR_API_KEY`). La cible de chaque projet est décrite dans la [référence](docs/reference.md#outils-de-tickets).

Pour essayer sans aucun outil, utilisez `"provider": "memory"`. Les tickets s'affichent alors sur `http://localhost:3000/tickets`.

## 2. Ajouter le widget

Le hub sert le widget sur `/snapticket.js`. Le plus simple, quelle que soit la stack (y compris Symfony, Rails, Django, Laravel ou WordPress) :

```html
<script src="https://snapticket.example.com/snapticket.js"
        data-endpoint="https://snapticket.example.com/v1/reports"
        data-project="mon-app" data-env="preprod" defer></script>
```

Avec un framework, installez son paquet :

**React / Next.js** : `npm i @snapticket/react`

```tsx
<Snapticket endpoint={HUB} project="mon-app" enabled={process.env.NEXT_PUBLIC_SNAPTICKET === "1"}
            user={user && { name: user.name, email: user.email }} />
```

**Vue / Nuxt** : `npm i @snapticket/vue`

```ts
app.use(SnapticketPlugin, () => ({ endpoint: HUB, project: "mon-app", enabled: import.meta.env.VITE_SNAPTICKET === "1", user: auth.user }));
```

**Angular 19+** : `npm i @snapticket/angular`

```ts
providers: [provideSnapticket(() => ({ endpoint: HUB, project: "mon-app", enabled: environment.snapticket, user: inject(Auth).user() }))]
```

**Svelte, Solid, Astro, Preact, Lit, vanilla** : `npm i @snapticket/core`

```ts
import { createSnapticket } from "@snapticket/core";

const snapticket = createSnapticket({ endpoint: HUB, project: "mon-app" }); // dans onMount
snapticket.destroy();                                                       // au démontage
```

`HUB` vaut `https://snapticket.example.com/v1/reports`.

## 3. Activer seulement en préprod

Deux verrous indépendants :

1. **Le front ne charge le widget qu'en recette.** Avec `enabled`, ou en n'ajoutant la balise `<script>` que hors production. La variable (`VITE_SNAPTICKET=1`, `NEXT_PUBLIC_SNAPTICKET=1`, `environment.snapticket`…) n'est définie que dans l'environnement de préprod.
2. **Le hub n'accepte que les origines listées.** `origins` ne contient que les URL de recette. Si le widget part en production par erreur, le hub répond `403` et aucun ticket n'est créé.

## 4. Agent Multica et identité

Le hub est joignable depuis le navigateur. Pour qu'un inconnu ne puisse pas donner de consignes à un agent, **l'agent n'est assigné que si l'auteur est vérifié**. On vérifie l'auteur avec `cloudflareAccess` dans la config du hub, ou avec `identify` dans une route serveur. Les autres retours arrivent non assignés, pour un tri humain.

Par défaut :
- un bug part en `todo` et lance l'agent ;
- une amélioration va en backlog, assignée sans lancer l'agent ;
- une idée ou une question va en backlog, non assignée.

Tout se règle par projet dans `target.routing`.

## Aller plus loin

- [Toutes les options](docs/reference.md) : widget, hub, route serveur sans hub (Next.js, Hono, Express), fichier source et ligne dans les tickets, masquage des données sensibles.
- [Sécurité](SECURITY.md) : ce qui est protégé, et comment signaler une faille.

## Développement

```bash
pnpm install && pnpm build && pnpm test
pnpm demo   # http://localhost:4848
```

## Licence

[MIT](LICENSE)
