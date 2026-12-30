<!--
SPDX-FileCopyrightText: Copyright 2026 ByteGenie
SPDX-License-Identifier: Apache-2.0
-->

# AGENTS.md — OntoloGenie Agent & MCP Guide

This guide explains how AI coding and analytics agents interact with a running **OntoloGenie** deployment and contribute to this repository.

## Connecting AI Agents via MCP (Read-Only Semantic & BI Layer)

OntoloGenie ships a dedicated FastMCP server ([`mcp/auto_ontology_mcp/`](./mcp/auto_ontology_mcp)) exposing governed, read-only business context and natural-language BI queries:

- `check_readiness` — verify catalog, SQL warehouse connectivity, and semantic model readiness.
- `search_terms`, `get_term`, `get_term_columns`, `get_term_sql_attributes`, `get_sql_attribute`, `describe_table` — inspect business definitions, column mappings, primary keys, and verified cross-system joins.
- `check_answerable` — check entity coverage before issuing an analytical query.
- `ask_question` — execute a governed natural-language BI question against the active semantic model and return the explanation, verified SQL, and result rows.

Start the MCP server via `docker compose --profile mcp up -d --build` (`http://localhost:3003/mcp`) and authenticate with OAuth 2.1 or an API token generated under **Account → API Tokens**.

## Key Repository Architecture

- **`auto_ontology/bytegenie.py`** — Public ByteGenie `/v1` adapter (`/v1/bi/datasets`, `/v1/semantic-models/discover`, `/v1/semantic-models/{id}/verify`, `/v1/bi/ask`, `/v1/bi/plan`), catalog hydration, and precedence-aware KaTeX formula compilation.
- **`auto_ontology/retrieval/text_to_sql/visualization/deterministic.py`** — Deterministic chart spec compiler and ByteGenie `chart_specs` adapter.
- **`auto_ontology/server/model_interchange/bi_exporters.py`** — Semantic model exporters for Power BI (`model.bim` + DAX), Tableau (`.tds`), dbt Semantic Layer v2 (`schema.yml`), Apache Ossie YAML, PostgreSQL views, and JSON.
- **`frontend/components/explorationPage/SemanticSwimlaneGraph.tsx`** — Deterministic 3-tier Semantic & Physical Data Objects Swimlane Graph with clickable KaTeX formula lineage.
- **`frontend/components/dashboardsPage/DashboardsView.tsx`** — Multi-dashboard Executive BI Canvas with live refresh and SQL/KPI Lineage Drawer.
- **`frontend/app/settings/management/EnginePanel.tsx`** — ByteGenie Semantic Studio configuration, **Chart & Presentation Guidance** editor, rule verification, and KaTeX calculation inspector.

For maintainer build, test, and schema conventions, see [`CLAUDE.md`](./CLAUDE.md) and [`CONTRIBUTING.md`](./CONTRIBUTING.md).
