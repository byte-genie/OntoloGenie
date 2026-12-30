<!--
SPDX-FileCopyrightText: Copyright 2026 ByteGenie
SPDX-License-Identifier: Apache-2.0
-->

# Contributing to OntoloGenie

Thank you for your interest in contributing to **OntoloGenie**! We welcome bug fixes, warehouse connectors, UI/visualization improvements, BI exporters, MCP enhancements, and documentation updates.

Please report security vulnerabilities privately via [SECURITY.md](SECURITY.md) rather than opening a public issue.

## Before You Start

- **Bug reports:** Search [existing issues](https://github.com/byte-genie/OntoloGenie/issues) first, then open an issue with clear reproduction steps, environment details, and connector/database type.
- **New connectors, BI exporters, or larger features:** Open an [integration or feature issue](https://github.com/byte-genie/OntoloGenie/issues/new/choose) to align on the design before submitting a large pull request.

## Local Development Setup

Prerequisites:
- **Python 3.12+** with [`uv`](https://docs.astral.sh/uv/)
- **Node.js 22+** with [`pnpm`](https://pnpm.io/) (`corepack enable`)
- **Docker** with Docker Compose v2

Install dependencies:

```bash
uv sync --extra kumo
(cd frontend && pnpm install)
```

To launch the full local stack (PostgreSQL + seeded `dynamics_zoho_hrstop` demo warehouse + FastAPI + Ingestion + Next.js Studio), follow the [Quickstart in README.md](README.md#quickstart).

## Quality Checks Before Opening a Pull Request

Run the relevant checks locally before pushing:

- **Python lint & tests:**
  ```bash
  uv run ruff check auto_ontology alembic dev_tools
  uv run pytest dev_tools/tests auto_ontology/tests auto_ontology/server/tests -q
  ```
- **MCP package:**
  ```bash
  (cd mcp && uv run ruff check . && uv run pytest -q)
  ```
- **Frontend typecheck, lint, tests & production build:**
  ```bash
  (cd frontend && pnpm exec tsc --noEmit && pnpm lint && pnpm exec vitest run && pnpm build)
  ```
- **Database schema changes (`auto_ontology/dal/schema.py`):**
  Generate an Alembic migration via `uv run alembic revision --autogenerate -m "describe change"`.

## License & SPDX Headers

- Every new source file must include an `SPDX-License-Identifier: Apache-2.0` header at the top of the file (`dev_tools/tests/test_licensing.py` enforces this in CI).
- Preserve existing `SPDX-FileCopyrightText` attribution lines when editing files originated upstream.
- If you update any root notice file (`LICENSE`, `OPEN_SOURCE_NOTICE`, `THIRD_PARTY_NOTICES.md`, `CONTAINER_THIRD_PARTY_NOTICES.md`), copy it into `frontend/` and `mcp/` so standalone container build contexts stay in sync.

By submitting a pull request to OntoloGenie, you agree that your contributions are licensed under the [Apache License 2.0](LICENSE).
