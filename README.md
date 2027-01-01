<!--
SPDX-FileCopyrightText: Copyright (c) 2026, ByteGenie.
SPDX-License-Identifier: Apache-2.0
-->
<div align="center" id="top">
  <img src="./docs/assets/logo.png" height="64" alt="OntoloGenie logo" />

  <h1>OntoloGenie</h1>

  <h3>Open-Source Enterprise Semantic Studio, Multi-Dashboard BI &amp; MCP Server — Powered by ByteGenie</h3>

  <p>
    Connect 22+ enterprise data warehouses and CSVs, discover governed semantic models and business rules with <strong>ByteGenie</strong>, explore cross-system <strong>Data &amp; Metric Lineage</strong> with clickable KaTeX formulas, chat with your data and pin live charts onto <strong>Executive BI Dashboards</strong>, export to <strong>Power BI, Tableau, dbt, and Apache Ossie</strong>, and serve governed business context to AI agents via <strong>MCP</strong>.
  </p>

  <p>
    <a href="#quickstart"><strong>Quickstart ↓</strong></a>
    &nbsp;·&nbsp;
    <a href="#core-capabilities"><strong>Capabilities</strong></a>
    &nbsp;·&nbsp;
    <a href="#enterprise-bi-benchmark"><strong>Benchmarks</strong></a>
    &nbsp;·&nbsp;
    <a href="#bi--semantic-layer-exports"><strong>BI Exports</strong></a>
    &nbsp;·&nbsp;
    <a href="#mcp-server-for-ai-agents"><strong>MCP Server</strong></a>
    &nbsp;·&nbsp;
    <a href="https://www.byte-genie.com/ontologenie/"><strong>Website</strong></a>
    &nbsp;·&nbsp;
    <a href="https://docs.byte-genie.com/"><strong>Docs</strong></a>
    &nbsp;·&nbsp;
    <a href="https://www.byte-genie.com/#get-api-key"><strong>Free API Key</strong></a>
  </p>

  <p>
    <a href="./LICENSE"><img src="https://img.shields.io/badge/License-Apache_2.0-blue.svg" alt="License: Apache 2.0" /></a>
    <a href="https://github.com/byte-genie/OntoloGenie/actions/workflows/ci.yml"><img src="https://github.com/byte-genie/OntoloGenie/actions/workflows/ci.yml/badge.svg" alt="CI" /></a>
    <img src="https://img.shields.io/badge/Connectors-22%2B_SQL_%26_Cloud_Warehouses-0a7ea4" alt="22+ SQL & Cloud Warehouses" />
    <img src="https://img.shields.io/badge/Exports-Power_BI_%7C_Tableau_%7C_dbt_%7C_Ossie-475569" alt="Exports: Power BI | Tableau | dbt | Ossie" />
    <img src="https://img.shields.io/badge/Agents-MCP_Server_%2B_REST_API-6d28d9" alt="MCP Server + REST API" />
    <a href="#enterprise-bi-benchmark"><img src="https://img.shields.io/badge/Enterprise_BI_Benchmark-95%25_Accuracy-00875a" alt="Enterprise BI Benchmark: 95% Accuracy" /></a>
  </p>

  <p>
    <a href="https://render.com/deploy?repo=https://github.com/byte-genie/OntoloGenie"><img src="https://render.com/images/deploy-to-render-button.svg" alt="Deploy to Render" height="32" /></a>
    &nbsp;&nbsp;
    <a href="https://codespaces.new/byte-genie/OntoloGenie?quickstart=1"><img src="https://github.com/codespaces/badge.svg" alt="Open in GitHub Codespaces" height="32" /></a>
    <br/>
    <sub>Deploy in 1 click on Render (no GitHub account required) or launch in GitHub Codespaces — zero local Docker install, zero signup</sub>
  </p>
</div>

---

## Core Capabilities

1. **Cross-System Data & Metric Lineage Graph (`/exploration`):**
   - Automatically discover [business ontologies](https://www.byte-genie.com/use-cases/business-ontology/)—entities, primary/foreign keys, cross-system relationships, calculated columns, and governed KPI measures—from connected SQL warehouses or uploaded CSVs paired with natural-language business rules (`POST /v1/bi/datasets` & `POST /v1/semantic-models/discover`).
   - Inspect **Source System → Entity Table → KPI / Rule** lineage grouped by source system with routed cross-system joins, inline typeset KaTeX formulas (piecewise curly braces & aligned predicates), clickable column-dependency jumps, and one-click toggle to **Physical Schema & Data Objects** lineage.

<div align="center">
  <img src="./docs/assets/semantic-graph.png" width="100%" alt="OntoloGenie Cross-System Data and Metric Lineage Graph displaying Microsoft Dynamics 365, Zoho CRM & Desk, and HRStop HRIS entities, routed cross-system joins, and inline KaTeX KPI cards" />
</div>

2. **Natural-Language BI Chat & Multi-Dashboard Canvas (`/chat` & `/dashboards`):**
   - Ask complex cross-system questions in plain English with live progress streaming, explicit assumption and interpretation cards, inspectable SQL, customizable workspace **Chart & Presentation Guidance**, and in-place **`Chart | Table`** + **CSV** switching (`0` warehouse row probes on governed semantic models).
   - Pin any chart or result table to **multiple named Executive BI Dashboards** (or run **Quick Add** templates directly on `/dashboards`) with live ByteGenie tile refresh and a slide-over **Semantic Lineage Drawer** showing governed KaTeX KPI formulas, SQL, and source entity links.

<div align="center">
  <img src="./docs/assets/bi-dashboard.png" width="100%" alt="OntoloGenie Executive BI Dashboard with multi-dashboard tabs, headline KPI summary cards, Chart/Table switcher, and live cross-system bar charts" />
</div>

3. **22+ Enterprise Data Connectors & Instant CSV Uploads:**
   - Native & Wren-powered connectors for **PostgreSQL, Snowflake, Databricks, BigQuery, Redshift, ClickHouse, Trino, MySQL, SQL Server, Oracle, DuckDB, Microsoft Fabric**, and multi-file CSV uploads.
4. **Bounded SQL Validation & Portable BI Exports:**
   - Run automated SQL validation checks over primary-key uniqueness, foreign-key coverage, join cardinalities, and metric expressions, [verify business rules](https://www.byte-genie.com/blog/verify-ai-reasoning/) (`POST /v1/semantic-models/{id}/verify`), and export [executable semantic models](https://www.byte-genie.com/blog/executable-semantic-models/) directly to **Power BI (`.bim` + SQL views)**, **Tableau (`.tds` + SQL views)**, **dbt Semantic Layer (`schema.yml`)**, **Apache Ossie YAML**, **PostgreSQL Views**, or **JSON**.
5. **Model Context Protocol (`MCP`) Server for AI Agents:**
   - Expose your certified business glossary, table/join lineage, and governed `ask_question` tool to Claude Desktop, Cursor, Codex, and custom agent harnesses over OAuth 2.1 or API tokens.

---

## Enterprise BI Benchmark

On the open **[`semantic-modelling-benchmarks`](https://github.com/byte-genie/semantic-modelling-benchmarks)** suite (**100 cross-SaaS analytical queries** across **19 tables** in Microsoft Dynamics 365, Zoho CRM & Desk, and HRStop HRIS — preloaded out of the box in OntoloGenie's Docker quickstart):

<div align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./docs/assets/benchmark-dark.png" />
    <img src="./docs/assets/benchmark-light.png" width="100%" alt="Enterprise Cross-System BI Benchmark comparing ByteGenie against Auto-Ontology and Codex Agentic Text-to-SQL on accuracy, Net Reliability, and query cost" />
  </picture>
</div>

| System / Tier | Numeric Accuracy | Abstained | Silent Wrong | **Net Reliability** | 100-Query Cost | **Net Reliable / \$1** | DB Probes / Query |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| **ByteGenie (Small, v1.0)** | **95.0%** (95/100) | **0.0%** | **5.0%** | **+90.0%** | **\$10.66** | **+8.44** | **0** |
| **ByteGenie (Medium, v1.0)** | **94.0%** (94/100) | **0.0%** | 6.0% | **+88.0%** | \$24.44 | +3.60 | **0** |
| **Auto-Ontology + Rules** *(Gemini 4 Neon)* | 30.0% (30/100) | 59.0% | 11.0% | +19.0% | \$43.99 *(+\$2.43 build)* | +0.43 | 10.4 |
| **Codex Agentic** *(GPT-6.3 Astra (medium reasoning) + Model + SQL)* | 36.0% (36/100) | 0.0% | 64.0% | −28.0% | \$13.59 *(+\$1.41 build)* | −2.06 | 1.8 |

Explore the interactive breakdown and methodology at **[byte-genie.com/benchmarks](https://www.byte-genie.com/benchmarks/)** and read **[Neuro-Symbolic AI vs. LLM Text-to-SQL](https://www.byte-genie.com/blog/neuro-symbolic-ai-vs-llm-text-to-sql/)**.

---

## Quickstart

### Option A — 1-click cloud deploy on Render (no GitHub account or local Docker required)

[![Deploy to Render](https://render.com/images/deploy-to-render-button.svg)](https://render.com/deploy?repo=https://github.com/byte-genie/OntoloGenie)

Uses [`render.yaml`](./render.yaml) to provision OntoloGenie Web Studio (`ghcr.io/byte-genie/ontologenie-frontend:latest`), FastAPI backend & ingestion services (`ghcr.io/byte-genie/ontologenie:latest`), and two managed PostgreSQL 17 databases (catalog metadata + the 19-table `dynamics_zoho_hrstop` enterprise starter warehouse) at your own HTTPS URL. Render prompts you to choose `AUTO_ONTOLOGY_ADMIN_PASSWORD` during setup; sign in as `admin@byte-genie.com` to explore preloaded Data & Metric Lineage, BI Chat, and Executive BI Dashboards right away.

### Option B — 1-click in GitHub Codespaces (browser IDE, zero local Docker)

[![Open in GitHub Codespaces](https://github.com/codespaces/badge.svg)](https://codespaces.new/byte-genie/OntoloGenie?quickstart=1)

Starts PostgreSQL 17 + OntoloGenie preloaded with the 19-table `dynamics_zoho_hrstop` warehouse, its ByteGenie semantic model, and a scoped public demo key — no local install or signup required. Once the container finishes booting, the terminal prints your **URL**, **`admin@byte-genie.com`** login, and generated **password**, and port `3000` opens automatically.

### Option C — Local Docker Compose

[`docker-compose.yml`](./docker-compose.yml) includes a zero-signup, rate-limited demo key scoped to the bundled 19-table synthetic ERP/CRM/HR warehouse (`dynamics_zoho_hrstop`), so only **Docker Compose** is required to try OntoloGenie locally:

**1. Launch PostgreSQL + OntoloGenie**

```bash
git clone https://github.com/byte-genie/OntoloGenie.git
cd OntoloGenie
docker compose up -d --build
```

Docker Compose starts `ontologenie-postgres` (`pgvector`), runs schema migrations, **automatically seeds and ingests `dynamics_zoho_hrstop`**, hydrates its starter semantic model, and launches:
- **OntoloGenie Web Studio, Chat & Dashboards:** `http://localhost:3000` (`admin@byte-genie.com` / `ontologenie-admin-123` unless overridden in `.env`)
- **OntoloGenie Python API:** `http://localhost:3001`
- **Catalog Ingestion Service:** `http://localhost:3002`

*(Optional: pass `--profile mcp` to also launch the **OntoloGenie MCP Server** on `http://localhost:3003/mcp`.)*

**2. *(Optional)* Add your own ByteGenie API key for custom semantic models**

To connect your own SQL/cloud warehouses or CSVs and run **Discover & Publish**, get a free developer key at [byte-genie.com](https://www.byte-genie.com/#get-api-key), set it in `.env`, and recreate the backend containers:

```bash
cp .env.example .env
# Edit .env to set BYTEGENIE_API_KEY=bg_..., AUTH_SECRET, and AUTO_ONTOLOGY_ADMIN_PASSWORD
docker compose up -d --force-recreate ontologenie-server ingestion-service ontologenie-web
```

**3. Explore Data & Metric Lineage, Chat, Dashboards & Exports**

1. Inspect cross-system entity and KaTeX metric lineage in **Exploration**, ask natural-language BI questions in **Chat**, and pin live charts onto named **Dashboards** (with full SQL & formula lineage inspection).
2. Connect additional warehouses under **Settings → Connections**, refine domain rules or **Chart & Presentation Guidance** under **Settings → Configurations**, or export to Power BI / Tableau / dbt under **Settings → Import / Export**.

---

## Architecture

```mermaid
flowchart LR
  subgraph Sources["Enterprise Data Sources"]
    PG["PostgreSQL / MySQL / SQL Server"]
    CW["Snowflake / Databricks / BigQuery"]
    CSV["Uploaded CSVs / DuckDB"]
  end

  subgraph OG["OntoloGenie Workspace (Self-Hosted Docker / K8s)"]
    ING["Catalog Ingestion & SQL Validator"]
    DB[("Workspace Catalog & Dashboards DB")]
    API["FastAPI Backend (:3001)"]
    WEB["Next.js Studio, BI Chat & Dashboards (:3000)"]
    MCP["MCP Server (:3003)"]
  end

  BG["ByteGenie /v1 API\n(Semantic Discovery, Verification & BI Planning)"]
  OUT["BI & Agent Targets\nPower BI · Tableau · dbt · Ossie · Claude / Cursor"]

  Sources -->|Read-only schema & SQL execution| ING
  Sources -->|Local query execution| API
  ING --> DB
  DB <--> API
  WEB <--> API
  MCP <--> WEB
  API <-->|HTTPS /v1| BG
  API --> OUT
  MCP --> OUT
```

---

## BI & Semantic Layer Exports

Open **Settings → Import / Export** (or call `POST /api/model/export`) to export governed semantic models across your analytics stack:

| Export Format | Artifact Produced | Description |
| :--- | :--- | :--- |
| **Power BI** (`powerbi`) | `ontologenie-powerbi.zip` | Tabular `model.bim`, translated DAX measures, active-cycle spanning-tree relationships, and SQL staging views |
| **Tableau** (`tableau`) | `ontologenie-tableau.zip` | Tableau `.tds` XML datasources with calculated measures and companion SQL views |
| **dbt Semantic Layer** (`dbt`) | `ontologenie-dbt.zip` | MetricFlow v2 `schema.yml` defining primary/foreign entities, dimensions, and governed metrics |
| **Apache Ossie** (`ossie`) | `ossie-model.yaml` / `.zip` | Open Semantic Interchange specification for cross-vendor semantic portability |
| **PostgreSQL Views** (`sql`) | `ontologenie-sql.zip` | Auditable `CREATE VIEW` DDL statements and metric SQL queries |
| **OntoloGenie / JSON** (`auto_ontology`, `json`) | `.yaml` / `.json` | Complete lossless workspace backup including entities, joins, and KaTeX/LaTeX calculations |

---

## MCP Server for AI Agents

Launch the MCP server alongside the stack:

```bash
docker compose --profile mcp up -d --build
```

Connect Claude Desktop, Cursor, Codex, or any MCP-compatible agent to `http://localhost:3003/mcp` (authenticating via OAuth 2.1 browser sign-in or an API token created under **Account → API Tokens**; see [Serving Business Logic to AI Agents via MCP](https://www.byte-genie.com/blog/business-logic-mcp-tools/)). Published read-only tools:
- `check_readiness` — verifies catalog, live SQL connection, and active semantic model readiness.
- `search_terms`, `get_term`, `get_term_columns`, `get_term_sql_attributes`, `get_sql_attribute`, `describe_table` — inspects governed business definitions, column mappings, and verified joins.
- `check_answerable` — fast pre-flight entity coverage check over the semantic catalog.
- `ask_question` — executes a governed natural-language BI query and returns the explanation, verified SQL, and result rows.

---

## Related ByteGenie Open-Source Projects & Guides

- **[OntoloGenie Overview (`byte-genie.com/ontologenie`)](https://www.byte-genie.com/ontologenie/):** Architecture overview, BI export matrix, and interactive benchmarks — part of the **[ByteGenie Open Source Hub](https://www.byte-genie.com/open-source/)**.
- **[SupersetGenie](https://github.com/byte-genie/SupersetGenie)** ([Apache Superset Semantic Layer guide](https://www.byte-genie.com/superset-semantic-layer/)): Native Apache Superset 6.1 SQL Lab extension for natural-language SQL, charts, and one-click Superset dashboards powered by ByteGenie.
- **[Semantic Modelling Benchmarks](https://github.com/byte-genie/semantic-modelling-benchmarks)** ([Interactive results & methodology](https://www.byte-genie.com/benchmarks/)): Open 100-query multi-SaaS BI benchmark suite evaluating accuracy, Net Reliability, warehouse privacy, and cost.

---

## Frequently Asked Questions (FAQ)

<details>
<summary><strong>Do I need OpenAI, Gemini, or NVIDIA API keys to run OntoloGenie?</strong></summary>
<br/>
<strong>No.</strong> OntoloGenie runs semantic model discovery, rule verification, natural-language BI chat, and chart planning through <strong>ByteGenie</strong> using only a <code>BYTEGENIE_API_KEY</code> (<a href="https://www.byte-genie.com/#get-api-key">get a free key</a>). No separate LLM or embedding API keys are required.
</details>

<details>
<summary><strong>Does ByteGenie probe live database rows during chat query planning?</strong></summary>
<br/>
<strong>Not when answered from a governed semantic model.</strong> When your entities, joins, and business rules resolve the question, ByteGenie compiles the SQL plan directly from the semantic model with <strong>0 warehouse row probes</strong> (as measured on the benchmark above). When a database has incomplete metadata or underspecified rules that leave multiple valid interpretations, ByteGenie can run <strong>bounded, targeted read-only disambiguation checks</strong> against the database to resolve specific schema or filter ambiguities—never open-ended <code>SELECT *</code> exploration—before executing the final read-only SQL.
</details>

<details>
<summary><strong>How do charts and Executive BI Dashboards work?</strong></summary>
<br/>
OntoloGenie sends standing <strong>Chart &amp; Presentation Guidance</strong> (customizable in <strong>Settings → Configurations → ByteGenie Semantic Studio</strong>) with every <code>/v1/bi/ask</code> query so ByteGenie returns structured chart specifications alongside verified SQL, with explicit chart requests in a chat prompt overriding defaults automatically. Users can toggle <strong>Chart | Table</strong> in-place, download CSVs, and pin tiles across multiple named <strong>Dashboards</strong> with live refresh and a slide-over <strong>Semantic Lineage Drawer</strong>.
</details>

<details>
<summary><strong>Which databases and data warehouses can OntoloGenie connect to?</strong></summary>
<br/>
OntoloGenie supports <strong>22+ data sources</strong> out of the box — including PostgreSQL, Snowflake, Databricks, Google BigQuery, Amazon Redshift, ClickHouse, Trino, MySQL, SQL Server, Oracle, DuckDB, Microsoft Fabric, and direct multi-file CSV uploads.
</details>

<details>
<summary><strong>Can I export discovered semantic models to Power BI, Tableau, dbt, or Apache Superset?</strong></summary>
<br/>
<strong>Yes.</strong> OntoloGenie exports directly to Power BI (<code>model.bim</code> + DAX + SQL views), Tableau (<code>.tds</code>), dbt Semantic Layer v2 (<code>schema.yml</code>), Apache Ossie YAML, and PostgreSQL views — and any model built in OntoloGenie is immediately queryable in Apache Superset via <a href="https://github.com/byte-genie/SupersetGenie">SupersetGenie</a> using the same <code>BYTEGENIE_API_KEY</code>.
</details>

---

## License & Attribution

Licensed under the [**Apache License 2.0**](./LICENSE).

OntoloGenie builds on open-source components from the Apache-2.0 licensed [NVIDIA Auto Ontology](https://github.com/NVIDIA/auto-ontology) project; see [`NOTICE`](./NOTICE), [`OPEN_SOURCE_NOTICE`](./OPEN_SOURCE_NOTICE), and [`THIRD_PARTY_NOTICES.md`](./THIRD_PARTY_NOTICES.md) for copyright and third-party attributions.
