# The frontend release image: one release (shell + every remote, MF-04) built by `pnpm build:release`, plus the
# tool that installs it into the releases volume nginx serves (infra/deploy/release-volume.mjs, W11).
#
#   docker build -f infra/docker/web.Dockerfile \
#     --build-arg RELEASE_COMMIT=$(git rev-parse HEAD) --build-arg RELEASE_VERSION=<version> -t mish-web:<version> .
#
# nginx itself stays the stock image with the config from infra/nginx; this image never serves anything. The deploy
# runs it once (`install`, then `switch`) against the volume, as the unprivileged `node` user. Old releases stay in
# the volume, which is what makes the rollback a symlink switch.
#
# TLS-intercepting proxy: --secret id=extra_ca,src=/path/to/ca.pem (see app.Dockerfile; never written into a layer).

ARG NODE_IMAGE=node:24.22.3-alpine3.24@sha256:116b800c3754b440ee0aa3ed2f20f5bf3d99a554bfd9adeea09ea8017f6e85f5

FROM ${NODE_IMAGE} AS build
ENV CI=true COREPACK_ENABLE_DOWNLOAD_PROMPT=0 PNPM_HOME=/pnpm PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1 TURBO_TELEMETRY_DISABLED=1
WORKDIR /repo
COPY . .
# Downloads go through BuildKit cache mounts (pnpm store and metadata), so a rebuild does not fetch again and the
# runtime stage never contains them. The proxy CA, if any, is a secret mount only for this step.
ARG RELEASE_COMMIT
ARG RELEASE_VERSION
# build:release refuses a missing or malformed commit, assembles release/<version> and runs MF-01 (exit 1 = no image).
RUN --mount=type=secret,id=extra_ca,required=false \
    --mount=type=cache,id=pnpm-store,target=/pnpm/store \
    --mount=type=cache,id=pnpm-cache,target=/root/.cache/pnpm \
    if [ -s /run/secrets/extra_ca ]; then export NODE_EXTRA_CA_CERTS=/run/secrets/extra_ca; fi; \
    corepack enable && pnpm config set store-dir /pnpm/store && \
    test -n "$RELEASE_COMMIT" && test -n "$RELEASE_VERSION" \
    && pnpm install --frozen-lockfile \
    && RELEASE_COMMIT="$RELEASE_COMMIT" RELEASE_VERSION="$RELEASE_VERSION" pnpm build:release \
    && mkdir -p /out/meta && mv "release/$RELEASE_VERSION" /out/ && mv "release/meta/$RELEASE_VERSION" /out/meta/

FROM ${NODE_IMAGE} AS runtime
ARG RELEASE_COMMIT
ARG RELEASE_VERSION
ENV RELEASE_VERSION=${RELEASE_VERSION} RELEASES_DIR=/srv/releases
LABEL org.opencontainers.image.title="mish-web" \
      org.opencontainers.image.source="https://github.com/zlesak/mish" \
      org.opencontainers.image.revision="${RELEASE_COMMIT}" \
      org.opencontainers.image.version="${RELEASE_VERSION}"
COPY --from=build /out /release
COPY infra/deploy/release-volume.mjs /usr/local/lib/release-volume.mjs
# No package managers at runtime (DEVCR-V4 N1): nothing in a running container may install or fetch code.
RUN rm -rf /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/corepack /opt/yarn-* \
    /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack /usr/local/bin/yarn /usr/local/bin/yarnpkg
USER node
ENTRYPOINT ["node", "/usr/local/lib/release-volume.mjs"]
CMD ["list"]
