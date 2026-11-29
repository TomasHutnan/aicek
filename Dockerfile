# aicek quality-gate image. Build: docker build -t aicek:0.1.0 .
#
# No ENTRYPOINT on purpose: GitHub `container:` jobs run their steps through a shell inside
# the container, so the image must start a shell, not aicek. Run it as
#   docker run --rm -v "$PWD:/work" -w /work aicek:0.1.0 aicek verify main..HEAD
#
# Default user is the non-root `node` (uid 1000). In GitHub `container:` jobs the runner mounts
# the workspace owned by its own uid, so the demo workflow sets `options: --user root`.

# node:24-slim (Node 24.22.3), multi-arch index digest, pulled 2026-11-28.
ARG NODE_IMAGE=node:24-slim@sha256:873f586f3794f52281bd039bf02c048a0be08fde619338f9941bad1eb6b34530

FROM ${NODE_IMAGE} AS build
WORKDIR /opt/aicek
ENV NPM_CONFIG_UPDATE_NOTIFIER=false NPM_CONFIG_FUND=false NPM_CONFIG_AUDIT=false
COPY aicek/package.json aicek/package-lock.json ./
# Install scripts stay enabled here (npm default), so postinstalls such as esbuild's run.
RUN npm ci
COPY aicek/tsconfig.json ./
COPY aicek/src ./src
COPY aicek/bin ./bin
COPY aicek/scripts ./scripts
# The skills' single source of truth is .agents/skills; the build bundles aicek-* into dist/bundled-skills
# (scripts/bundle-skills.mjs reads ../.agents/skills, which is /opt/.agents/skills here). The runtime stage
# copies dist, so `aicek skills install` works in the image.
COPY .agents/skills /opt/.agents/skills
RUN npm run build && npm prune --omit=dev

FROM ${NODE_IMAGE} AS runtime
# apt packages are not version-pinned: a rebuild may pick up a newer git. CI never rebuilds;
# it pulls the published image by digest, so what runs on stage is fixed.
RUN apt-get update \
 && apt-get install -y --no-install-recommends git ca-certificates \
 && rm -rf /var/lib/apt/lists/* \
 # Checkouts in CI containers are owned by another uid; git would refuse them otherwise.
 && git config --system --add safe.directory '*'
WORKDIR /opt/aicek
COPY --from=build /opt/aicek/package.json ./
COPY --from=build /opt/aicek/bin ./bin
COPY --from=build /opt/aicek/dist ./dist
COPY --from=build /opt/aicek/node_modules ./node_modules
RUN ln -s /opt/aicek/bin/aicek /usr/local/bin/aicek && mkdir /work && chown node:node /work
ENV NPM_CONFIG_UPDATE_NOTIFIER=false NPM_CONFIG_FUND=false NPM_CONFIG_AUDIT=false \
    LC_ALL=C TZ=UTC NO_COLOR=1
LABEL org.opencontainers.image.title="aicek" \
      org.opencontainers.image.description="Deterministic quality gate for AI-written code"
USER node
WORKDIR /work
CMD ["bash"]
