# Sécurité

## Signaler une faille

En privé, jamais dans une issue publique : **[Security → Report a vulnerability](https://github.com/Hugobrbs/snapticket/security/advisories/new)**. Précisez :
- le paquet et sa version ;
- l'impact ;
- un moyen de reproduire.

Réponse sous 7 jours. Le correctif est publié avec un avis de sécurité, qui vous crédite si vous le souhaitez.

Seule la dernière version publiée reçoit des correctifs.

## Modèle de menace

Le hub ne répond qu'au réseau interne ; les testeurs l'atteignent par le back de l'app. Mais un rapport est écrit dans un navigateur, et une route d'app sans hub peut être publique. Snapticket considère donc tout rapport comme écrit par un attaquant.

| Risque | Protection |
|---|---|
| Hub exposé sur Internet par erreur (Ingress, tunnel, port publié) | Toutes ses routes refusent (`403`) une connexion depuis une adresse publique, et une requête où un proxy a noté un visiteur public ou une valeur illisible. Aucun réglage ne lève ce contrôle, et le hub ne démarre pas sur une adresse publique. Limite : un équilibreur ou une redirection TCP qui remplace l'adresse du visiteur sans l'écrire est invisible pour le hub (Service `NodePort` ou `LoadBalancer` de Kubernetes en `externalTrafficPolicy: Cluster`, port publié par le proxy de Docker). Ne publiez aucun port du hub ; une NetworkPolicy ferme aussi ce cas. |
| Relais ouvert à tous | `createRelay` exige `authorize` et ne transmet rien sans lui, sauf le script du widget, identique pour tous. |
| Vol du jeton de l'outil de tickets | Le jeton reste côté serveur (hub ou route de l'app). Il n'est jamais envoyé au navigateur ni écrit dans les tickets. |
| Consignes injectées dans un agent (prompt injection) | L'agent n'est assigné que si l'auteur est vérifié (SSO, Cloudflare Access, session de l'app). En tête de chaque ticket, un avertissement rappelle à l'agent que le contenu est une donnée à analyser. Seule la consigne de l'équipe (`dictationBrief`, écrite dans la config du serveur, jamais par une app) passe avant cet avertissement. Tout le texte du testeur (description, dictée, légendes) vient après, échappé et borné : il ne peut ni imiter la consigne ni les repères « → Capture N », écrits par le serveur. |
| Markdown malveillant (pixel espion, lien caché, faux titre, mention, HTML) | Le texte libre est échappé, les valeurs techniques passent en code, et le seul lien est l'URL de la page, normalisée. |
| Caractères invisibles ou bidirectionnels, séquences ANSI | Retirés de toutes les chaînes à la validation. |
| Rapports envoyés depuis un autre site, ou nom de domaine détourné vers le hub (DNS rebinding) | Origines autorisées par projet, obligatoires : le hub ne démarre pas sans elles. Une origine `"*"` est servie sans cookies et refusée avec une identité vérifiée. |
| Cible des tickets choisie par l'app (`snapticket.config.json`, `report.target`) | Elle passe par le navigateur : n'importe qui peut l'écrire. Refusée sauf si le projet l'autorise (`appTarget`), éventuellement limitée à une liste de projets (`projectIds`). Sans liste ni auteur exigé (`requireIdentity`), un hub joignable du réseau refuse de démarrer. Chaque outil n'accepte qu'une liste blanche stricte : colonnes, labels et agent par type, projet et agent pour Multica ; hors Multica, jamais le dépôt, le projet ni l'équipe. Tout champ inconnu, réservé ou invalide fait refuser le retour. La cible est bornée (8 Ko, 20 types, 10 labels de 50 caractères, sans caractère invisible), et l'agent n'est toujours assigné que pour un auteur vérifié. Le widget ne lit le fichier que sur l'origine de la page. |
| Origine falsifiée hors d'un navigateur (script, `curl`) | `origins` ne protège que des autres sites. Avec `requireIdentity`, chaque requête doit prouver son auteur (Cloudflare Access, SSO, ou jeton signé par le back de l'app) avant de créer, lire ou commenter un ticket, et avant de transcrire un son. |
| Back d'une app qui écrit ou lit dans les tickets d'une autre, sur un hub partagé | `projects.<clé>.jwt` donne à chaque projet son secret : un jeton signé pour un autre projet, ou avec le secret commun, y est refusé (`401`) pour toutes les actions. L'auteur y est toujours exigé, et deux projets au même secret empêchent le hub de démarrer. |
| Personne qui a accès à l'app, mais pas à Multica | `projects.<clé>.login` exige un compte membre du workspace, revérifié en continu. Le code d'autorisation est lié à un secret PKCE gardé par le hub et à la page qui a lancé la connexion : une adresse de connexion envoyée à quelqu'un n'ouvre pas de session chez l'expéditeur. Le jeton Multica du testeur est révoqué dès que son identité est lue, et le hub ne garde que l'empreinte des sessions. |
| Jeton d'identité forgé (`jwt`) | Signature, audience, expiration (obligatoire) et émetteur vérifiés. HS256 seulement avec un secret partagé de 32 octets au moins, signatures asymétriques seulement avec `jwksUrl` : une clé publique ne peut pas servir de secret. Une adresse que le SSO déclare non vérifiée est ignorée ; s'il ne dit rien (`email_verified` absent), elle est acceptée. |
| Projet joker `"*"` | Même contrôle d'origine qu'un projet nommé. La limite de débit compte par nom de projet réel, avec un plafond commun par IP (10 fois la limite) : varier le nom ne la contourne pas. La clé doit avoir la forme d'un nom de projet. |
| Saturation (débit, mémoire, connexions lentes) | Le projet, l'origine et la limite par IP (préfixe /64 en IPv6) sont vérifiés avant la lecture du corps. S'y ajoutent des tailles maximales, une limite de requêtes simultanées, une mémoire bornée et des délais d'expiration. |
| IP usurpée par `X-Forwarded-For` | Par défaut, seule l'IP de la socket compte. Derrière un proxy, l'IP retenue est celle que ce proxy ajoute, jamais celle écrite par le client. L'en-tête du relais n'est lu que sans `X-Forwarded-For` : un proxy générique qui le laisserait passer ne permet pas de choisir son adresse. Une valeur qui n'est pas une IP est ignorée. |
| Faux fichier image, images en trop | Le nombre d'images est contrôlé avant leur lecture et doit correspondre aux captures. Le type de chacune est lu dans ses octets (PNG, JPEG, WebP), jamais dans le `Content-Type` déclaré. Une image refusée par l'outil est remplacée par une note, sans bloquer le ticket. |
| Données personnelles dans la capture ou le contexte | Les mots de passe, cartes bancaires, codes à usage unique et `[data-snap-mask]` sont masqués sur la capture, et leur texte n'est jamais envoyé. Les jetons sont retirés des URL et des messages console. Le testeur voit tout ce qui part, et peut retirer la capture. |
| Lecture ou modification des tickets d'un autre testeur (« Mes retours », valider, rouvrir) | Chaque navigateur a une clé aléatoire de 256 bits. Le serveur n'en garde que l'empreinte SHA-256 et ne montre à une clé que ses propres tickets. Le serveur vérifie le statut du ticket avant de le valider ou de le rouvrir. |
| Commentaire, validation ou réouverture qui relance un agent | Pour un auteur non vérifié, le commentaire est posté sans déclencher l'agent, et la réouverture ne relance aucune exécution. |
| Lecture des tickets par le cahier de recette (`?action=review…`) | Il montre la description et les commentaires des tickets : le hub, fermé à Internet, l'ouvre à ceux qui ont accès à l'app, sauf avec `allowUnverifiedReview: false` ou `origins: ["*"]` ; dans une route sans hub, `403` pour un auteur non vérifié, sauf `allowUnverifiedReview: true`. Seuls répondent les tickets du projet qui sont dans la colonne ou déjà recettés ; les autres répondent `404`, comme un ticket inconnu. Une app ne choisit le projet et la colonne lus que dans les listes du serveur (`appTarget.projectIds` et `reviewStatuses`, vide par défaut). Ces listes valent pour toutes les apps d'une même entrée : pour isoler deux projets, donnez à chacun son entrée dans `projects`. |
| Agent appelé depuis le cahier de recette | Question, réponse et bug appellent l'agent même pour un auteur non vérifié : le hub ne répond qu'au réseau interne, et le cahier est réservé à l'équipe. `allowUnverifiedAgent: false` limite l'appel aux auteurs vérifiés, `discussion` le nombre de questions et de réponses (30 par heure, 10 par ticket, 3 sans réponse ; sur l'entrée `"*"`, un plafond commun de 10 fois la limite horaire par IP), `rateLimit` celui des bugs, `allowUnverifiedReview: false` ferme le cahier aux autres. La mention et une consigne fixe sont écrites par le serveur, avant l'avertissement ; le texte du testeur vient après, échappé : il ne peut ni mentionner un agent, même dans un extrait de code ou une ligne de console, ni imiter un verdict. |
| Contenu d'un ticket affiché dans le widget | Le Markdown est rendu sans aucun HTML : texte posé tel quel, liens `http(s)` seulement, images remplacées par un lien (rien n'est chargé depuis la page). |
| Requêtes de consultation forgées depuis un autre site | Elles exigent un `Content-Type: application/json` ou un en-tête dédié : le navigateur fait donc un préflight CORS, refusé hors des origines autorisées. Elles ont leur propre limite de débit. |
| Commandes cachées dans le texte (commandes rapides GitLab, wiki Jira, Copilot sur GitHub) | Commandes rapides neutralisées, wiki entièrement échappé. Copilot n'est assigné que pour un auteur vérifié. |
| Dictée | Reconnaissance du navigateur : sur l'appareil par défaut, aucun son n'est envoyé ; le service en ligne du navigateur demande `dictation: { cloud: true }`. Transcrite par le hub (`transcription`) : le son part par morceaux vers le hub, qui le passe à votre whisper-server et à lui seul ; il n'est jamais gardé ni journalisé (ni disque, ni journaux, ni `onError`, ni ticket), et côté navigateur il reste en mémoire le temps de l'envoi, jamais dans IndexedDB. Dans tous les cas, seul le texte entre dans le retour, traité comme la description : après l'avertissement à l'agent, échappé. Le micro est coupé dès la fin de la dictée, et dès que son champ disparaît (panneau replié ou fermé). Une réponse dictée dans la recette remplit le champ : rien ne part sans le testeur. |
| Son envoyé à `?action=transcribe` | Mêmes contrôles que les autres actions (projet, origine, préflight CORS, identité si `requireIdentity`) avant de lire le son, et un débit à part (200 morceaux par IP et par projet sur 10 min). Taille annoncée vérifiée, lecture bornée, WAV strictement validé (RIFF/WAVE, PCM 16 bits, mono, 16 kHz, blocs cohérents, 30 s au plus) : un autre format est refusé avant d'atteindre whisper-server. Transcriptions limitées en nombre (2 en même temps, 8 en attente, `503` au-delà) et en durée (`504`). Le texte rendu est borné (2000 caractères), nettoyé des caractères invisibles, et privé des phrases que Whisper invente sur un silence (« Sous-titres réalisés par… », « Merci d'avoir regardé »), en français et en anglais. |
| Retour mis de côté (« Réduire ») sur un poste partagé | Gardé en mémoire seulement, jamais écrit, et jeté à la déconnexion ou au changement de compte. Avec la connexion Multica, un retour en file hors ligne n'est jamais envoyé sous un autre compte. |
| Étapes de reproduction trop bavardes | Seuls le libellé ou le rôle d'un élément sont gardés, jamais une valeur saisie. Le texte des éléments masqués et les jetons des URL sont retirés. |
| Chemins des fichiers sources en production | Le plugin de build est désactivé par défaut sur un build de production. |

### Ce qu'une app ne choisit jamais

Une app peut régler dans son `snapticket.config.json` où et comment ses tickets sont créés, si le hub l'autorise. Avec `appTarget`, elle peut aussi choisir l'agent et les colonnes : c'est un choix assumé, borné au projet Multica. Pour les figer, écrivez-les dans le hub et retirez `appTarget`. Trois réglages restent toujours dans la config du serveur, même avec un outil maison qui accepterait tout :
- **`dictationBrief`** : c'est le seul texte placé avant l'avertissement « donnée, pas consigne », donc lu par l'agent comme une consigne de l'équipe. Venu du navigateur, il donnerait à n'importe qui le moyen de piloter l'agent : l'avertissement ne protégerait plus rien.
- **`allowUnverifiedAgent`** : il lève la règle « agent seulement pour un auteur vérifié ». Le laisser à l'app, c'est laisser l'attaquant décider s'il peut lancer l'agent.
- **`allowUnverifiedReview`** : il ouvre la lecture des tickets de la colonne sans vérifier l'auteur.

Pour la même raison, `allowPublicScreenshots` (GitHub) et `assignees` (assigner Copilot lance un agent) restent au serveur. Le ticket ne garde que la part choisie par l'app : un réglage durci dans le hub s'applique aussi aux tickets déjà créés.

## Bonnes pratiques de déploiement

- Lister des origines précises (`https://recette.app.fr`), pas `"*"`.
- Exiger des auteurs vérifiés : `requireIdentity` avec `jwt` ou `cloudflareAccess` dans le hub, ou `identify` dans une route serveur.
- Ne donner au hub ni Ingress, ni port publié, et réserver le relais de l'app aux utilisateurs connectés.
- Donner aux jetons `jwt` une durée de quelques minutes, et garder `SNAPTICKET_JWT_SECRET` hors du front et du dépôt.
- Garder `allowUnverifiedAgent` désactivé, sauf si seule l'équipe peut ouvrir l'app. Mettre `allowUnverifiedReview` à `false` si des personnes extérieures y ont accès : sinon, elles pourraient aussi appeler l'agent depuis le cahier de recette.
- Donner à chaque app d'un hub partagé son entrée et son secret (`projects.<clé>.jwt`), sans entrée `"*"`. Y lister `appTarget.projectIds`, sinon une app peut créer des tickets dans le projet d'une autre (le hub prévient au démarrage).
- N'activer `appTarget` qu'avec des auteurs vérifiés, et le limiter aux projets concernés avec `projectIds`.
- Régler `trustProxy` à `true` derrière le relais de l'app, ou sur le nombre exact de proxys internes devant le hub.
- Ne jamais utiliser `"provider": "memory"` en production : le hub le refuse quand `NODE_ENV=production`.
- Donner au compte du hub le minimum de droits : un membre dédié, limité aux projets concernés (jeton GitHub à grain fin, jeton de projet GitLab…).
- Sur GitHub, garder `allowPublicScreenshots` désactivé pour un dépôt public : les captures seraient visibles de tous.
- La recherche de tickets montre les titres des tickets ouverts du projet aux origines autorisées. N'autorisez que vos domaines de recette.

## Dépôt

- Toute modification de `main` passe par une pull request relue par le mainteneur.
- La CI tourne avec un jeton en lecture seule et des actions épinglées par SHA.
- Les dépendances sont analysées par Dependabot, CodeQL et la revue des dépendances.
- Les paquets npm sont publiés avec une attestation de provenance.
