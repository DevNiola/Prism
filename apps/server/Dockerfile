# syntax=docker/dockerfile:1
# =============================================================================
# Prism Server — hardened multi-stage build
#
# Security posture:
#   - Base image pinned by digest (SHA-256) to prevent supply-chain drift.
#   - Container runs as the unprivileged `node` user (uid 1000).
#   - Build cache mount used for pnpm store to speed CI without leaking state.
# =============================================================================

# renovate: datasource=docker depName=node
ARG NODE_IMAGE=node:24-bookworm-slim@sha256:c532b0f4b23cdf5a800358de69bab4870c59fedf9f63e735a6572bea86de89f8

FROM ${NODE_IMAGE} AS base
RUN corepack enable
WORKDIR /app

FROM base AS deps
COPY package.json pnpm-workspace.yaml pnpm-lock.yaml ./
COPY apps/server/package.json apps/server/
RUN --mount=type=cache,id=pnpm-server,target=/root/.local/share/pnpm/store \
    pnpm --filter grat-server install --frozen-lockfile

FROM deps AS build
COPY apps/server ./apps/server
RUN pnpm --filter grat-server build:container

FROM base AS prod-deps
COPY package.json pnpm-workspace.yaml pnpm-lock.yaml ./
COPY apps/server/package.json apps/server/
RUN --mount=type=cache,id=pnpm-server-prod,target=/root/.local/share/pnpm/store \
    pnpm --filter grat-server install --prod --frozen-lockfile

FROM ${NODE_IMAGE} AS runner
WORKDIR /app
ENV NODE_ENV=production
COPY --from=prod-deps /app/node_modules ./node_modules
COPY --from=prod-deps /app/apps/server/node_modules ./apps/server/node_modules
COPY --from=build /app/apps/server/dist ./apps/server/dist

USER node
EXPOSE 3001
CMD ["node", "apps/server/dist/index.js"]
