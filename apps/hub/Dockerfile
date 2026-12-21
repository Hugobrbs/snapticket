# Build depuis la racine du dépôt : docker build -f apps/hub/Dockerfile -t snapticket-hub .
FROM node:22-alpine@sha256:83d923b3c7447fd998cbada9d918d67f64efc7375a104f4ce681f0e8cd496400 AS build
RUN corepack enable
WORKDIR /app
COPY package.json pnpm-workspace.yaml pnpm-lock.yaml tsconfig.base.json ./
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

FROM node:22-alpine@sha256:83d923b3c7447fd998cbada9d918d67f64efc7375a104f4ce681f0e8cd496400
ENV NODE_ENV=production
WORKDIR /app
COPY --from=build /out ./
USER node
EXPOSE 3000
HEALTHCHECK CMD wget -qO- http://127.0.0.1:${PORT:-3000}/health || exit 1
CMD ["node", "dist/index.js"]
