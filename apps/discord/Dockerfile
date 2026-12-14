# syntax=docker/dockerfile:1
#
# Build context is the repository root:
#   docker build -f apps/discord/Dockerfile -t artisann-discord .
#
# The image carries no configuration: all variables come from the run-time
# environment (compose env_file). No secret is passed as ARG or ENV, and root
# .dockerignore keeps every .env*/.npmrc file, .git and host node_modules out of
# the context. Node never loads a .env file unless --env-file is passed.
#
# node:24-bookworm-slim publishes linux/amd64 and linux/arm64. Corepack installs
# the pnpm version pinned by the root packageManager field. Build on the host
# that will run the container so sharp's native packages match that
# architecture; never copy host (macOS) node_modules into the image.

FROM node:24-bookworm-slim AS manifests
ENV COREPACK_ENABLE_DOWNLOAD_PROMPT=0
RUN corepack enable pnpm
WORKDIR /app
# Manifests only, so dependency layers cache until they change. Every workspace
# manifest keeps its original relative path, which the lockfile resolves against.
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/discord/package.json apps/discord/package.json
COPY packages/presence/package.json packages/presence/package.json
COPY packages/portfolio-domain/package.json packages/portfolio-domain/package.json
COPY packages/assets/package.json packages/assets/package.json
COPY packages/typescript-config/package.json packages/typescript-config/package.json
# pnpm resolves root file: dependencies even during a filtered install.
COPY tools/oxlint/oxlint-plugin-jev/package.json tools/oxlint/oxlint-plugin-jev/package.json

# The bot and its workspace dependencies (dev dependencies included) for
# bundling. Filtering avoids installing unrelated workspaces. Scripts stay off:
# the root `prepare` needs git, and sharp and esbuild ship prebuilt binaries.
FROM manifests AS build-deps
RUN pnpm install --frozen-lockfile --ignore-scripts --filter "@artisann-port/discord..."

# Runtime dependencies: only sharp, which the bundle keeps external. Optional
# dependencies stay enabled so sharp's Linux @img/* packages match this
# architecture.
FROM manifests AS prod-deps
RUN pnpm install --frozen-lockfile --ignore-scripts --prod --filter @artisann-port/discord

# Bundle inside Linux with the app's own build script.
FROM build-deps AS builder
COPY packages/presence packages/presence
COPY packages/portfolio-domain packages/portfolio-domain
COPY packages/assets packages/assets
COPY apps/discord apps/discord
RUN pnpm --filter @artisann-port/discord run build

FROM node:24-bookworm-slim AS runtime
WORKDIR /app
ENV NODE_ENV=production
# The root virtual store (node_modules/.pnpm) plus the app-local node_modules
# directory, both in their original relative layout so pnpm's relative symlinks
# resolve; no symlink is created by hand.
COPY --from=prod-deps /app/node_modules node_modules
COPY --from=prod-deps /app/apps/discord/node_modules apps/discord/node_modules
COPY --from=prod-deps /app/apps/discord/package.json apps/discord/package.json
# sharp is external to the bundle and loads from its installed Linux module.
COPY --from=builder /app/apps/discord/dist apps/discord/dist

# Files stay root-owned and read-only for the unprivileged `node` user. No port
# and no volume: the bot only makes outbound Discord and presence-Worker HTTP
# connections.
USER node
ENTRYPOINT ["node", "apps/discord/dist/main.js"]
