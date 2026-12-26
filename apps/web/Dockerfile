# syntax=docker/dockerfile:1
# =============================================================================
# Prism Web — hardened multi-stage build
#
# Security posture:
#   - Base image pinned by digest (SHA-256) to prevent supply-chain drift.
#   - Container runs as the unprivileged `node` user (uid 1000).
#   - Build cache mount used for pnpm store to speed CI without leaking state.
#   - Next.js telemetry disabled at build and runtime.
# =============================================================================

# renovate: datasource=docker depName=node
ARG NODE_IMAGE=node:24-bookworm-slim@sha256:c532b0f4b23cdf5a800358de69bab4870c59fedf9f63e735a6572bea86de89f8

FROM ${NODE_IMAGE} AS build
RUN corepack enable
WORKDIR /app
COPY package.json pnpm-workspace.yaml pnpm-lock.yaml ./
COPY apps/web/package.json apps/web/
RUN --mount=type=cache,id=pnpm-web,target=/root/.local/share/pnpm/store \
    pnpm --filter grat-web install --frozen-lockfile
COPY apps/web ./apps/web
ENV NEXT_TELEMETRY_DISABLED=1
RUN pnpm --filter grat-web build

FROM ${NODE_IMAGE} AS runner
WORKDIR /app
ENV NODE_ENV=production
ENV NEXT_TELEMETRY_DISABLED=1
ENV PORT=3000
ENV HOSTNAME="0.0.0.0"

COPY --chown=node:node --from=build /app/apps/web/.next/standalone ./
COPY --chown=node:node --from=build /app/apps/web/.next/static ./apps/web/.next/static
COPY --chown=node:node --from=build /app/apps/web/public ./apps/web/public

USER node
EXPOSE 3000
CMD ["node", "apps/web/server.js"]
