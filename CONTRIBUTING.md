# Contribuer

Les issues et pull requests sont bienvenues.

```bash
pnpm install
pnpm build && pnpm typecheck && pnpm test
pnpm e2e    # parcours du testeur dans Chromium (une fois : pnpm --filter @snapticket/e2e exec playwright install chromium)
pnpm demo   # http://localhost:4848, tickets sur /tickets
```

- Une PR = un sujet, avec ses tests.
- Le widget (`packages/core`) n'a aucune dépendance au rendu et ne touche jamais `innerHTML` : tout passe par `h()`.
- Tout ce qui vient du navigateur est hostile côté serveur : validé, borné, échappé.
- Aucun secret, jeton, URL interne ni donnée personnelle dans le code, les tests ou les captures.
- Une faille de sécurité se signale en privé : voir [SECURITY.md](SECURITY.md).
