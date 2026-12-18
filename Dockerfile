# syntax=docker/dockerfile:1.7

# ---- build: install workspace deps, build SPA and bundle the server ----
FROM node:22-alpine AS build
WORKDIR /app
RUN corepack enable
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY packages/shared/package.json packages/shared/
COPY apps/server/package.json apps/server/
COPY apps/web/package.json apps/web/
RUN --mount=type=cache,id=pnpm-store,target=/root/.local/share/pnpm/store \
    pnpm install --frozen-lockfile
COPY packages packages
COPY apps apps
RUN pnpm --filter @talk-english/web build \
 && pnpm --filter @talk-english/server build

# ---- runtime: bare alpine + node binary + one bundled file + static assets ----
# No npm/corepack/yarn and no node_modules: only what `node server.mjs` needs.
# Keep the alpine version in sync with the node:22-alpine base above.
FROM alpine:3.23 AS runtime
RUN apk add --no-cache libstdc++ \
 && addgroup -g 1000 node && adduser -u 1000 -G node -s /sbin/nologin -D node \
 && mkdir -p /data && chown node:node /data
COPY --from=build /usr/local/bin/node /usr/local/bin/node
ENV NODE_ENV=production \
    NODE_OPTIONS=--max-old-space-size=96 \
    PORT=8787 \
    HOST=0.0.0.0 \
    DATA_DIR=/data \
    CONTENT_DIR=/app/content \
    STATIC_DIR=/app/public
WORKDIR /app
COPY --from=build /app/apps/server/dist/server.mjs ./server.mjs
COPY --from=build /app/apps/web/dist ./public
COPY content ./content
USER node
EXPOSE 8787
VOLUME ["/data"]
HEALTHCHECK --interval=30s --timeout=3s --start-period=5s --retries=3 \
  CMD wget -qO- http://127.0.0.1:8787/api/health >/dev/null || exit 1
CMD ["node", "server.mjs"]
