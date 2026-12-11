# syntax=docker/dockerfile:1.7
# docker/Dockerfile.app
FROM node:24-alpine@sha256:a34ab6d7f6f4813f4d0c5469d74685604b962fbdbf5793a7bc7b4998ecb867c8 AS deps
WORKDIR /repo
# pnpm workspace: install the version package.json pins ("packageManager").
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN npm install -g "$(node -p "require('./package.json').packageManager")"
COPY lib/ ./lib/
COPY app/package.json ./app/
COPY web/package.json ./web/
# pnpm deploy writes a self-contained copy of app's prod deps (real dirs, no
# links into the workspace store) to /out — the runner copies only node_modules.
RUN --mount=type=cache,target=/root/.local/share/pnpm/store \
    pnpm install --frozen-lockfile --filter folionix-app --prod && \
    pnpm deploy --filter folionix-app --prod /out

FROM node:24-alpine@sha256:a34ab6d7f6f4813f4d0c5469d74685604b962fbdbf5793a7bc7b4998ecb867c8 AS builder
WORKDIR /repo
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN npm install -g "$(node -p "require('./package.json').packageManager")"
COPY lib/ ./lib/
COPY app/package.json ./app/
COPY web/package.json ./web/
RUN --mount=type=cache,target=/root/.local/share/pnpm/store \
    pnpm install --frozen-lockfile --filter folionix-app
COPY app/ ./app/
RUN cd app && node build.mjs

FROM node:24-alpine@sha256:a34ab6d7f6f4813f4d0c5469d74685604b962fbdbf5793a7bc7b4998ecb867c8 AS runner
ARG GIT_COMMIT=dev
ENV GIT_COMMIT=$GIT_COMMIT
WORKDIR /app
RUN addgroup -S appuser && adduser -S appuser -G appuser
COPY --from=builder /repo/app/dist ./dist
COPY --from=deps /out/node_modules ./node_modules
# Migration SQL is read at runtime by src/db/migrate.ts (found by walking up
# from the workdir for db/migrations), so it must ship inside the image.
COPY db/ ./db/
USER appuser
