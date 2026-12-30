<!--
SPDX-FileCopyrightText: Copyright 2026 ByteGenie
SPDX-License-Identifier: Apache-2.0
-->

# Deploying OntoloGenie

## Published Container Images

Prebuilt container images are published to GitHub Container Registry (`GHCR`):

| Component | Image |
| :--- | :--- |
| Backend API, Migrations, Demo Seeder & Ingestion | `ghcr.io/byte-genie/ontologenie:latest` |
| Web Studio, BI Chat & Dashboards (Next.js) | `ghcr.io/byte-genie/ontologenie-frontend:latest` |

---

## Option 1 — 1-Click Cloud Deploy on Render

Click **Deploy to Render** in [README.md](README.md#quickstart) or deploy [`render.yaml`](./render.yaml) directly as a Render Blueprint:
- Provisions two managed PostgreSQL 17 databases (`ontologenie-meta` and `ontologenie-demo`), `ontologenie-web` (public HTTPS), `ontologenie-server` (private port `3001`), and `ontologenie-ingestion` (private port `3002`).
- Prompts for `AUTO_ONTOLOGY_ADMIN_PASSWORD` during setup and signs in with `admin@byte-genie.com`.
- Preloads the 19-table `dynamics_zoho_hrstop` starter warehouse and scoped demo key (`BYTEGENIE_API_KEY=bg_demo_dynamics_zoho_hrstop_v1`); set your own `BYTEGENIE_API_KEY` ([get a free key](https://www.byte-genie.com/#get-api-key)) in Render Environment Variables to run **Discover & Publish** on custom data sources.

---

## Option 2 — 1-Click Browser IDE in GitHub Codespaces

Launch `https://codespaces.new/byte-genie/OntoloGenie?quickstart=1`:
- Uses [`.devcontainer/devcontainer.json`](./.devcontainer/devcontainer.json) and [`.devcontainer/compose.codespaces.yaml`](./.devcontainer/compose.codespaces.yaml).
- Automatically generates `AUTH_SECRET` and admin credentials, starts PostgreSQL 17 + OntoloGenie, forwards port `3000`, and prints the login URL and password in the terminal.

---

## Option 3 — Self-Hosted Docker Compose

```bash
git clone https://github.com/byte-genie/OntoloGenie.git
cd OntoloGenie
cp .env.example .env
# Edit .env with your BYTEGENIE_API_KEY, AUTH_SECRET, POSTGRES_PASSWORD, and AUTO_ONTOLOGY_ADMIN_PASSWORD
docker compose up -d --build
```

To also run the read-only **MCP Server** on port `3003`:

```bash
docker compose --profile mcp up -d --build
```

---

## Option 4 — Kubernetes (Helm Chart)

A Kubernetes Helm chart is included under [`helm/auto-ontology`](./helm/auto-ontology). Create a restricted secrets file (`chmod 600 secrets.yaml`, never committed to git):

```yaml
postgresPassword: <POSTGRES-PASSWORD>
adminEmail: admin@your-org.com
adminPassword: <ADMIN-PASSWORD>
appUrl: https://ontologenie.your-org.com
```

Override image repositories to `ghcr.io/byte-genie/ontologenie` and `ghcr.io/byte-genie/ontologenie-frontend` in your Helm values and install with `helm install ontologenie ./helm/auto-ontology -f secrets.yaml`.
