# Build context: repo root. Prerequisite: `vp run @repo/acp-tunnel#build` (see root `sandbox:build` script).
FROM node:24-bookworm-slim

# dsh only publishes prereleases; an unpinned `npm i -g @deepseek-ai/dsh` fails (INIT.md §3.1).
ARG DSH_VERSION=0.2.2-rc.5

RUN apt-get update \
 && apt-get install -y --no-install-recommends git bash curl ripgrep jq python3 ca-certificates \
 && rm -rf /var/lib/apt/lists/*

# dsh requires Node >=24.9.0; fail the build early if the base image drifts below that.
RUN node -e 'const [a,b]=process.versions.node.split(".").map(Number); if (a<24||(a===24&&b<9)) { console.error("Node "+process.version+" < 24.9.0"); process.exit(1) }'

RUN npm install -g "@deepseek-ai/dsh@${DSH_VERSION}" && npm cache clean --force

# node:24 images already ship user `node` with UID 1000; rename it to `agent`.
RUN usermod -l agent -d /home/agent -m node && groupmod -n agent node \
 && mkdir -p /workspace /home/agent/.dsh /opt/acp-tunnel \
 && chown -R agent:agent /workspace /home/agent

COPY packages/acp-tunnel/dist/ /opt/acp-tunnel/
COPY docker/sandbox/entrypoint.sh /usr/local/bin/entrypoint.sh
RUN chmod +x /usr/local/bin/entrypoint.sh

# The container is the isolation boundary. dsh's own command sandbox (bubblewrap/Landlock) cannot
# start under CapDrop ALL, so `workspace-write` makes every bash call fail once and then ask for
# escalation. `danger-full-access` also sets dsh's approval policy to `never` (INIT.md §8.9).
ENV PORT=3080 \
    ACP_AGENT_CMD="dsh --profile acp" \
    ACP_CWD=/workspace \
    DSH_HOME=/home/agent/.dsh \
    DSH_PERMISSION_MODE=danger-full-access

USER agent
WORKDIR /workspace
EXPOSE 3080
ENTRYPOINT ["/usr/local/bin/entrypoint.sh"]
