#!/usr/bin/env bash
# SPDX-License-Identifier: Apache-2.0
set -euo pipefail

COMPOSE_FILE=".devcontainer/compose.codespaces.yaml"
ENV_CACHE=".devcontainer/.codespaces.env"

if [ ! -f "$ENV_CACHE" ]; then
  umask 077
  cat >"$ENV_CACHE" <<EOF
AUTH_SECRET=$(openssl rand -base64 32)
AUTO_ONTOLOGY_ADMIN_EMAIL=admin@byte-genie.com
AUTO_ONTOLOGY_ADMIN_PASSWORD=$(openssl rand -base64 18 | tr -dc 'A-Za-z0-9' | head -c 20)
EOF
fi

set -a
# shellcheck disable=SC1090
source "$ENV_CACHE"
set +a

echo ""
echo "==> Starting PostgreSQL 17 + OntoloGenie Studio, BI & Ingestion..."
if ! docker compose -f "$COMPOSE_FILE" up -d; then
  echo "==> Prebuilt images unavailable; building locally..."
  docker compose -f "$COMPOSE_FILE" up -d --build
fi

echo "==> Waiting for OntoloGenie web studio on port 3000..."
for _ in $(seq 1 90); do
  if curl -fsS http://127.0.0.1:3000/login >/dev/null 2>&1; then
    break
  fi
  sleep 3
done

if ! curl -fsS http://127.0.0.1:3000/login >/dev/null 2>&1; then
  echo "OntoloGenie did not become healthy in time. Inspect logs with:"
  echo "  docker compose -f $COMPOSE_FILE logs -f ontologenie-web ontologenie-server"
  exit 1
fi

if [ -n "${CODESPACE_NAME:-}" ] && [ -n "${GITHUB_CODESPACES_PORT_FORWARDING_DOMAIN:-}" ]; then
  APP_URL="https://${CODESPACE_NAME}-3000.${GITHUB_CODESPACES_PORT_FORWARDING_DOMAIN}"
else
  APP_URL="http://localhost:3000"
fi

echo ""
echo "================================================================"
echo "  OntoloGenie is ready!"
echo "  URL:      ${APP_URL}"
echo "  Email:    ${AUTO_ONTOLOGY_ADMIN_EMAIL}"
echo "  Password: ${AUTO_ONTOLOGY_ADMIN_PASSWORD}"
echo ""
echo "  Preloaded with the 19-table 'dynamics_zoho_hrstop' warehouse"
echo "  and ByteGenie semantic model — explore Data & Metric Lineage,"
echo "  Chat, and Executive BI Dashboards right away!"
echo "================================================================"
echo ""
