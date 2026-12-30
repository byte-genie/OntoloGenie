<!--
SPDX-FileCopyrightText: Copyright 2026 ByteGenie
SPDX-License-Identifier: Apache-2.0
-->

# CLAUDE.md — OntoloGenie Maintainer Reference

Full-stack workspace: Next.js 16 frontend (`/frontend`), FastAPI backend & ingestion service (`/auto_ontology`), and FastMCP server (`/mcp`).

## Local Dev Commands

Run backend commands from the repository root:

| Command | Description |
| :--- | :--- |
| `uv run uvicorn auto_ontology.server.__main__:create_app --factory --reload --host 127.0.0.1 --port 3001` | Start FastAPI server on `:3001` with hot reload |
| `uv run python -m auto_ontology.server` | Start FastAPI server on `:3001` (production mode) |
| `uv run python -m auto_ontology.ingestion_service` | Start catalog ingestion service on `:3002` |
| `(cd frontend && pnpm dev)` | Start Next.js web app on `:3000` |

## Codebase Conventions

- **PostgreSQL DAL:** `auto_ontology/dal/` uses SQLAlchemy Core (`auto_ontology/dal/schema.py` is the source of truth for the `public` schema; Prisma owns the `frontend` schema in `frontend/prisma/schema.prisma`). Generate schema migrations with `uv run alembic revision --autogenerate -m "..."`.
- **ByteGenie Public `/v1` Surface Only:** `auto_ontology/bytegenie.py` communicates strictly through public `/v1/` endpoints using `BYTEGENIE_API_KEY` (or the scoped starter demo key `bg_demo_dynamics_zoho_hrstop_v1`).
- **SPDX Headers & Notice Sync:** Every tracked source file must carry `SPDX-License-Identifier: Apache-2.0` (`dev_tools/tests/test_licensing.py`). Whenever root `LICENSE`, `OPEN_SOURCE_NOTICE`, `THIRD_PARTY_NOTICES.md`, or `CONTAINER_THIRD_PARTY_NOTICES.md` changes, copy it into `frontend/` and `mcp/`.

## Verification Before Committing

```bash
uv run ruff check auto_ontology alembic dev_tools
uv run pytest dev_tools/tests/test_licensing.py auto_ontology/tests/test_postgres_connection_url.py auto_ontology/server/tests/test_bytegenie.py auto_ontology/server/tests/test_deterministic_viz.py -q
(cd frontend && pnpm exec tsc --noEmit && pnpm lint && pnpm exec vitest run)
```
