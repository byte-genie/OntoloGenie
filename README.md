<!--
SPDX-FileCopyrightText: Copyright (c) 2026, ByteGenie.
SPDX-License-Identifier: Apache-2.0
-->
<div align="center" id="top">
  <img src="./docs/assets/logo.png" height="64" alt="OntoloGenie logo" />

  <h1>OntoloGenie</h1>

  <h3>Open-Source Enterprise Semantic Studio, Multi-Dashboard BI &amp; MCP Server — Powered by ByteGenie</h3>

  <p>
    Connect 22+ enterprise data warehouses and CSVs, discover governed semantic models and business rules with <strong>ByteGenie</strong>, explore deterministic cross-system swimlane graphs with clickable KaTeX metric lineage, chat with your data and pin live charts onto <strong>Executive BI Dashboards</strong>, export to <strong>Power BI, Tableau, dbt, and Apache Ossie</strong>, and serve governed business context to AI agents via <strong>MCP</strong>.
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
    <a href="#frequently-asked-questions-faq"><strong>FAQ</strong></a>
  </p>

  <p>
    <a href="https://www.byte-genie.com/#get-api-key" target="_blank" rel="noopener noreferrer">
      <img src="https://img.shields.io/badge/Get_ByteGenie_API_Key-00875a?style=for-the-badge" alt="Get ByteGenie API Key" />
    </a>
  </p>

  <p>
    <a href="./LICENSE"><img src="https://img.shields.io/badge/License-Apache_2.0-blue.svg" alt="License: Apache 2.0" /></a>
    <img src="https://img.shields.io/badge/Connectors-22%2B_SQL_%26_Cloud_Warehouses-0a7ea4" alt="22+ SQL & Cloud Warehouses" />
    <img src="https://img.shields.io/badge/Exports-Power_BI_%7C_Tableau_%7C_dbt_%7C_Ossie-475569" alt="Exports: Power BI | Tableau | dbt | Ossie" />
    <img src="https://img.shields.io/badge/Agents-MCP_Server_%2B_REST_API-6d28d9" alt="MCP Server + REST API" />
    <a href="#enterprise-bi-benchmark"><img src="https://img.shields.io/badge/Enterprise_BI_Benchmark-96%25_Accuracy-00875a" alt="Enterprise BI Benchmark: 96% Accuracy" /></a>
  </p>
</div>

---

## Core Capabilities

1. **Deterministic 3-Tier Semantic & Physical Swimlane Graph (`/exploration`):**
   - Automatically discover entities, primary/foreign keys, cross-system relationships, calculated columns, and governed KPI measures from connected SQL warehouses or uploaded CSVs paired with natural-language business rules (`POST /v1/bi/datasets` & `POST /v1/semantic-models/discover`).
   - Inspect **Source System → Entity Table → KPI / Rule** swimlanes with gutter-routed joins, inline typeset KaTeX formulas (piecewise curly braces & aligned predicates), clickable column-dependency jumps, and one-click toggle to **Physical Schema & Data Objects** swimlanes.

<div align="center">
  <img src="./docs/assets/semantic-graph.png" width="100%" alt="OntoloGenie 3-tier Semantic Swimlane Graph displaying Microsoft Dynamics 365, Zoho CRM & Desk, and HRStop HRIS entities, routed cross-system joins, and inline KaTeX KPI cards" />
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
   - Run automated SQL validation checks over primary-key uniqueness, foreign-key coverage, join cardinalities, and metric expressions, verify business rules (`POST /v1/semantic-models/{id}/verify`), and export governed models directly to **Power BI (`.bim` + SQL views)**, **Tableau (`.tds` + SQL views)**, **dbt Semantic Layer (`schema.yml`)**, **Apache Ossie YAML**, **PostgreSQL Views**, or **JSON**.
5. **Model Context Protocol (`MCP`) Server for AI Agents:**
   - Expose your certified business glossary, table/join lineage, and governed `ask_question` tool to Claude Desktop, Cursor, Codex, and custom agent harnesses over OAuth 2.1 or API tokens.

---

## Enterprise BI Benchmark

On the open **[`semantic-modelling-benchmarks`](https://github.com/byte-genie/semantic-modelling-benchmarks)** suite (**75 cross-SaaS analytical queries** across **19 tables** in Microsoft Dynamics 365, Zoho CRM & Desk, and HRStop HRIS — preloaded out of the box in OntoloGenie's Docker quickstart):

<div align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./docs/assets/benchmark-dark.png" />
    <img src="./docs/assets/benchmark-light.png" width="100%" alt="Enterprise Cross-System BI Benchmark comparing ByteGenie against Auto-Ontology and Codex Agentic Text-to-SQL on accuracy, Net Reliability, and query cost" />
  </picture>
</div>

| System / Tier | Numeric Accuracy | Abstained | Silent Wrong | **Net Reliability** | 75-Query Cost | **Net Reliable / \$1** | DB Probes / Query |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| **ByteGenie (Medium)** | **96.0%** (72/75) | **0.0%** | **4.0%** | **+92.0%** | \$16.30 | **+4.23** | **0** |
| **ByteGenie (Small)** | **93.3%** (70/75) | **0.0%** | 6.7% | **+86.7%** | **\$6.53** | **+9.95** | **0** |
| **Auto-Ontology + Rules** *(Gemini 4 Neon)* | 36.0% (27/75) | 50.7% | 13.3% | +22.7% | \$31.34 *(+\$2.43 build)* | +0.54 | 10.4 |
| **Codex Agentic** *(GPT-6.3 Astra + Model + SQL)* | 33.3% (25/75) | 0.0% | 66.7% | −33.3% | \$7.44 *(+\$1.03 build)* | −3.36 | 1.7 |

---

## Quickstart

### Prerequisites
- **Docker** with Docker Compose v2
- **`BYTEGENIE_API_KEY`** (<a href="https://www.byte-genie.com/#get-api-key" target="_blank" rel="noopener noreferrer">get a free developer API key</a> — no third-party LLM or embedding keys required)

### 1. Configure `.env`

```bash
git clone https://github.com/byte-genie/OntoloGenie.git
cd OntoloGenie
cp .env.example .env
```

Set your ByteGenie key and a random session secret in `.env`:

```dotenv
BYTEGENIE_API_KEY=bg_...
AUTH_SECRET=<output of: openssl rand -base64 32>
POSTGRES_PASSWORD=<choose a local Postgres password>
AUTO_ONTOLOGY_ADMIN_EMAIL=admin@byte-genie.com
AUTO_ONTOLOGY_ADMIN_PASSWORD=<choose an admin password>
```

### 2. Launch OntoloGenie (+ Pre-Seeded Enterprise Demo Warehouse)

```bash
docker compose up -d --build
```

Docker Compose starts `ontologenie-postgres` (`pgvector`), runs schema migrations, **automatically seeds the 19-table `dynamics_zoho_hrstop` enterprise demo warehouse** (Dynamics 365 + Zoho CRM/Desk + HRStop HRIS), ingests the catalog, and launches:
- **OntoloGenie Web Studio, Chat & Dashboards:** `http://localhost:3000`
- **OntoloGenie Python API:** `http://localhost:3001`
- **Catalog Ingestion Service:** `http://localhost:3002`

*(Optional: pass `--profile mcp` to also launch the **OntoloGenie MCP Server** on `http://localhost:3003/mcp`.)*

### 3. Build a Semantic Model, Chat & Pin Dashboards

1. Sign in at **`http://localhost:3000`** using `AUTO_ONTOLOGY_ADMIN_EMAIL` and `AUTO_ONTOLOGY_ADMIN_PASSWORD`.
2. Open **Settings → Configurations → ByteGenie Semantic Studio**, select `dynamics_zoho_hrstop` (or connect your own warehouse under **Settings → Connections**), optionally add domain rules or customize **Chart & Presentation Guidance**, and click **Discover & Publish**.
3. Inspect cross-system entity and KaTeX KPI swimlanes in **Exploration**, ask natural-language BI questions in **Chat**, pin charts onto named **Dashboards** (with full SQL & formula lineage inspection), or export to Power BI / Tableau / dbt under **Settings → Import / Export**.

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

Connect Claude Desktop, Cursor, Codex, or any MCP-compatible agent to `http://localhost:3003/mcp` (authenticating via OAuth 2.1 browser sign-in or an API token created under **Account → API Tokens**). Published read-only tools:
- `check_readiness` — verifies catalog, live SQL connection, and active semantic model readiness.
- `search_terms`, `get_term`, `get_term_columns`, `get_term_sql_attributes`, `get_sql_attribute`, `describe_table` — inspects governed business definitions, column mappings, and verified joins.
- `check_answerable` — fast pre-flight entity coverage check over the semantic catalog.
- `ask_question` — executes a governed natural-language BI query and returns the explanation, verified SQL, and result rows.

---

## Related ByteGenie Open-Source Projects

- **[SupersetGenie](https://github.com/byte-genie/SupersetGenie):** Native Apache Superset 6.1 SQL Lab extension for natural-language SQL, charts, and one-click Superset dashboards powered by ByteGenie.
- **[Semantic Modelling Benchmarks](https://github.com/byte-genie/semantic-modelling-benchmarks):** Open 75-query multi-SaaS BI benchmark suite evaluating accuracy, Net Reliability, warehouse privacy, and cost.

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
