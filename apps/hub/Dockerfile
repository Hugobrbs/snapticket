# Build depuis la racine du dépôt : docker build -f apps/hub/Dockerfile -t snapticket-hub .
FROM node:26-alpine@sha256:5f34ae846dc28d3666d2929d94301a3cf79ca946c36f467525ee869dfb171e33 AS build
WORKDIR /app
COPY package.json pnpm-workspace.yaml pnpm-lock.yaml tsconfig.base.json ./
# Node 25+ ne livre plus corepack : pnpm est installé à la version exacte de packageManager.
RUN npm install -g --ignore-scripts "pnpm@$(node -p "require('./package.json').packageManager.split('@')[1]")"
COPY packages/server/package.json packages/server/
COPY packages/core/package.json packages/core/
COPY apps/hub/package.json apps/hub/
RUN pnpm install --frozen-lockfile --filter @snapticket/hub...
COPY packages/server packages/server
COPY packages/core packages/core
COPY apps/hub apps/hub
RUN pnpm --filter @snapticket/core build \
 && pnpm --filter @snapticket/server build \
 && pnpm --filter @snapticket/hub build \
 && pnpm --filter @snapticket/hub deploy --prod --legacy /out

FROM node:26-alpine@sha256:5f34ae846dc28d3666d2929d94301a3cf79ca946c36f467525ee869dfb171e33
ENV NODE_ENV=production
WORKDIR /app
COPY --from=build /out ./
# Mémoire des tickets (doublons, « Mes retours ») : montez un volume sur /data pour la garder.
ENV SNAPTICKET_DATA_DIR=/data
RUN mkdir -p /data && chown node:node /data
VOLUME /data
USER node
EXPOSE 3000
HEALTHCHECK CMD wget -qO- http://127.0.0.1:${PORT:-3000}/health || exit 1
CMD ["node", "dist/index.js"]
