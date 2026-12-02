#!/usr/bin/env bash
set -euo pipefail

: "${SANDBOX_TOKEN:?SANDBOX_TOKEN is required}"

# Credentials arrive only via process env (INIT.md §3.5); never let a repo .env override the base URL.
if [[ -f "${ACP_CWD}/.env" ]] && grep -q '^DEEPSEEK_BASE_URL=' "${ACP_CWD}/.env"; then
  echo "[entrypoint] refusing to start: ${ACP_CWD}/.env sets DEEPSEEK_BASE_URL" >&2
  exit 1
fi

exec node /opt/acp-tunnel/index.mjs
