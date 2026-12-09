# syntax=docker/dockerfile:1

# Base images. The defaults are Docker Hardened Images, which need `docker login dhi.io`. To build
# without a DHI login, use the official images instead:
#   docker build --build-arg NODE_IMAGE=node:26-slim --build-arg NODE_DEV_IMAGE=node:26 .
# NODE_DEV_IMAGE needs npm and git (one dependency is installed from GitHub); NODE_IMAGE needs only
# node. compose.yaml passes both from .env, so change them there when building with compose.
ARG NODE_IMAGE=dhi.io/node:26
ARG NODE_DEV_IMAGE=dhi.io/node:26-dev

# Include the build context (package-lock.json) in the SBOM attestation, not only the final image.
ARG BUILDKIT_SBOM_SCAN_CONTEXT=true

# ---- build: install, test, then keep only the runtime dependencies ----
FROM ${NODE_DEV_IMAGE} AS build
ENV NPM_CONFIG_UPDATE_NOTIFIER=false
WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund

COPY index.js ./
COPY src ./src
COPY test ./test

# The tests touch no database, Discord or network; --network=none proves it. They need no
# environment variables beyond what the test files set themselves.
RUN --network=none npm test

RUN npm prune --omit=dev --no-audit --no-fund \
 && rm -rf test

# ---- runtime: no shell in the DHI image, so every instruction below is exec form ----
FROM ${NODE_IMAGE} AS runtime

ARG GIT_SHA=unknown

LABEL org.opencontainers.image.title="Logger" \
      org.opencontainers.image.description="Discord bot that logs server events to channels" \
      org.opencontainers.image.source="https://github.com/werewolfboy13/logger" \
      org.opencontainers.image.url="https://github.com/werewolfboy13/logger" \
      org.opencontainers.image.documentation="https://github.com/werewolfboy13/logger/blob/development/docs/SELFHOST.md" \
      org.opencontainers.image.licenses="AGPL-3.0-or-later" \
      org.opencontainers.image.revision="${GIT_SHA}"

ENV NODE_ENV=production

# The app root: the slash command loader resolves src/... from the working directory.
WORKDIR /app

# Owned by root and not writable by the bot's user. The bot writes only its heartbeat in /tmp.
COPY --from=build /app/package.json /app/index.js ./
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/src ./src

# A fixed numeric non-root user. DHI's node image already runs as 1000; the official node image runs
# as root unless told otherwise. 1000 is the `node` user in both.
USER 1000:1000

# Smoke test: the runtime dependencies load on this Node, as this user, without the dev image.
# Loading these modules opens no connections.
RUN ["node", "-e", "require('./src/bot'); require('./src/healthcheck'); require('discord.js'); require('pg'); require('ioredis'); require('./src/miscellaneous/listenerIndexer')"]

# src/healthcheck.js exits 0 while the heartbeat file in /tmp is under 90 s old. The bot writes it
# every 30 s once connected to Discord, so give it time to log in first.
HEALTHCHECK --interval=30s --timeout=10s --start-period=2m --retries=3 \
  CMD ["node", "src/healthcheck.js"]

CMD ["node", "index.js"]
