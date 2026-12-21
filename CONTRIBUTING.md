# Contribuer

Les issues et pull requests sont bienvenues.

```bash
pnpm install
pnpm build && pnpm typecheck && pnpm test
pnpm e2e    # parcours du testeur dans Chromium, Firefox et WebKit (une fois : pnpm --filter @snapticket/e2e exec playwright install) ; -- --project=chromium pour aller vite
pnpm demo   # http://localhost:4848, tickets sur /tickets
```

- Une PR = un sujet, avec ses tests.
- Le widget (`packages/core`) n'a aucune dépendance au rendu et ne touche jamais `innerHTML` : tout passe par `h()`.
- Tout ce qui vient du navigateur est hostile côté serveur : validé, borné, échappé.
- Aucun secret, jeton, URL interne ni donnée personnelle dans le code, les tests ou les captures.
- Une faille de sécurité se signale en privé : voir [SECURITY.md](SECURITY.md).

## Publier une version

Poussez un tag `vX.Y.Z` sur `main` : le workflow `release.yml` construit l'image du hub (amd64 et arm64) et la publie sur `ghcr.io/<propriétaire>/snapticket-hub`, taguée `X.Y.Z`, `X.Y` et `latest`, avec sa provenance signée.

```bash
git tag v0.1.0 && git push origin v0.1.0
```

À la première publication, vérifiez que le paquet est public : **Packages → snapticket-hub → Package settings → Change visibility**.

**Paquets npm (facultatif).** Le job `npm` ne tourne que si la variable de dépôt `NPM_PUBLISH` vaut `true`. Pour l'activer :
1. créer l'organisation npm `snapticket`, avec la double authentification ;
2. publier une première fois depuis sa machine : `pnpm build && pnpm -r --filter "./packages/**" publish --access public` ;
3. sur npmjs.com, pour chaque paquet : **Settings → Trusted publishing → GitHub Actions**, avec ce dépôt, `release.yml` et l'environnement `npm`, en autorisant `npm publish` ;
4. définir `NPM_PUBLISH=true` dans les variables du dépôt.
