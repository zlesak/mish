# The application image: apps/api (NestJS monolith) and its migrations (W11, ADR 0001, ADR 0002).
#
#   docker build -f infra/docker/app.Dockerfile \
#     --build-arg RELEASE_COMMIT=$(git rev-parse HEAD) --build-arg RELEASE_VERSION=<version> -t mish-app:<version> .
#
# infra/deploy/build-images.sh runs exactly this. Multi-stage: the build stage has pnpm, the sources and dev
# dependencies; the runtime stage only `pnpm deploy --prod` output, owned by root and run as the unprivileged `node`
# user, so the process cannot modify its own code.
#
# TLS-intercepting proxy (e.g. a corporate one on a developer laptop): pass its root CA as a BuildKit secret,
#   --secret id=extra_ca,src=/path/to/ca.pem
# It is mounted only for the RUN steps that download, never written into a layer, and nothing in this file names it.

# Base image pinned by tag and digest (no `latest`); Renovate bumps both. Node 24 LTS (.nvmrc).
ARG NODE_IMAGE=node:24.22.3-alpine3.24@sha256:116b800c3754b440ee0aa3ed2f20f5bf3d99a554bfd9adeea09ea8017f6e85f5

FROM ${NODE_IMAGE} AS build
ENV CI=true COREPACK_ENABLE_DOWNLOAD_PROMPT=0 PNPM_HOME=/pnpm PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1 TURBO_TELEMETRY_DISABLED=1
WORKDIR /repo
COPY . .
# Downloads go through BuildKit cache mounts (pnpm store and metadata), so a rebuild does not fetch again and the
# runtime stage never contains them. The proxy CA, if any, is a secret mount only for this step.
# pnpm deploy copies each @mish/* dependency as its package.json `files` lists it (dist only, #505), but the deployed
# project itself whole, so the rm drops apps/api's sources, tests and configs. infra/docker/check-app-contents.sh
# (run by e2e.yml on every built image) fails if a test file or test-only folder gets in again.
RUN --mount=type=secret,id=extra_ca,required=false \
    --mount=type=cache,id=pnpm-store,target=/pnpm/store \
    --mount=type=cache,id=pnpm-cache,target=/root/.cache/pnpm \
    if [ -s /run/secrets/extra_ca ]; then export NODE_EXTRA_CA_CERTS=/run/secrets/extra_ca; fi; \
    corepack enable && pnpm config set store-dir /pnpm/store && \
    pnpm install --frozen-lockfile --filter "@mish/api..." \
    && pnpm --filter "@mish/api..." run build \
    && pnpm --filter @mish/api deploy --prod /out \
    && rm -rf /out/src /out/tests /out/*.test.* /out/vitest.config.* /out/tsconfig*.json

FROM ${NODE_IMAGE} AS runtime
ARG RELEASE_COMMIT
ARG RELEASE_VERSION
# RELEASE_COMMIT is validated by the app (a full git SHA) and reported by GET /api/health as `version`.
ENV NODE_ENV=production PORT=3000 RELEASE_COMMIT=${RELEASE_COMMIT} RELEASE_VERSION=${RELEASE_VERSION}
LABEL org.opencontainers.image.title="mish-app" \
      org.opencontainers.image.source="https://github.com/zlesak/mish" \
      org.opencontainers.image.revision="${RELEASE_COMMIT}" \
      org.opencontainers.image.version="${RELEASE_VERSION}"
WORKDIR /app
COPY --from=build /out /app
# No package managers at runtime (DEVCR-V4 N1): nothing in a running container may install or fetch code.
RUN rm -rf /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/corepack /opt/yarn-* \
    /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack /usr/local/bin/yarn /usr/local/bin/yarnpkg
USER node
EXPOSE 3000
# Exec form: node is PID 1 and gets SIGTERM from `docker stop`, so Nest's shutdown hooks run (stop_grace_period).
CMD ["node", "dist/main.js"]
