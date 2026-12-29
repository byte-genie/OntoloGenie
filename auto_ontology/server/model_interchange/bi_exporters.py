# SPDX-License-Identifier: Apache-2.0
"""Export Auto Ontology catalog + semantic models to Power BI, Tableau, dbt, SQL, and JSON."""

from __future__ import annotations

import io
import json
import os
import re
import zipfile
from typing import Any
from uuid import UUID
from xml.etree import ElementTree as ET

import httpx

from auto_ontology.bytegenie import table_aliases
from auto_ontology.server.model_interchange.schemas import (
    AutoOntologyModelDocument,
    ExportRequest,
    ModelFormat,
)

_SIMPLE_AGG_RE = re.compile(
    r"^\s*(count_rows|count_distinct|count|sum|avg|min|max)\s*\(\s*(?:[A-Za-z_][A-Za-z0-9_]*\.)?\"?([A-Za-z_][A-Za-z0-9_]*|\*)\"?\s*\)\s*$",
    re.IGNORECASE,
)


def _dump_json(value: Any) -> str:
    return json.dumps(value, indent=2, ensure_ascii=False)


def _quote_sql(value: str) -> str:
    return '"' + value.replace('"', '""') + '"'


def _bracket(value: str) -> str:
    return "[" + value.replace("]", "]]") + "]"


def _view_name(alias: str) -> str:
    return "ao_" + alias.lower()


def _canon_type(raw: str) -> str:
    low = (raw or "").lower()
    if any(k in low for k in ("int", "serial", "bigint", "smallint")):
        return "integer"
    if any(k in low for k in ("num", "dec", "float", "double", "real", "money")):
        return "decimal"
    if "bool" in low:
        return "boolean"
    if "timestamp" in low or "datetime" in low:
        return "datetime"
    if "date" in low:
        return "date"
    return "text"


def _pretty(name: str) -> str:
    return re.sub(r"[_\s]+", " ", name).strip().title() or name


def build_portable_model(
    document: AutoOntologyModelDocument,
    calculations: list[dict[str, Any]] | None = None,
    *,
    name: str = "AutoOntologyModel",
) -> dict[str, Any]:
    """Convert *document* and optional *calculations* into a portable BI semantic model."""
    calcs = calculations or []
    flat_tables: list[dict[str, Any]] = []
    for db in document.data_layer.databases:
        for schema in db.schemas:
            for tbl in schema.tables:
                flat_tables.append(
                    {
                        "id": tbl.id,
                        "database_id": db.id,
                        "schema_id": schema.id,
                        "database_name": schema.database_name or db.id,
                        "schema_name": schema.name or "public",
                        "name": tbl.name,
                        "table_type": tbl.type or "BASE TABLE",
                        "description": tbl.description,
                        "pk": list(tbl.pk),
                        "columns": tbl.columns,
                    }
                )
    aliases = table_aliases(flat_tables) if flat_tables else {}

    # Map terms and column attributes onto tables/columns
    term_by_table: dict[str, Any] = {}
    attr_by_col: dict[str, Any] = {}
    col_by_attr_id: dict[str, tuple[str, str]] = {}
    col_by_id: dict[str, tuple[str, str]] = {}

    for t in flat_tables:
        alias = aliases[str(t["id"])]
        for col in t["columns"]:
            col_by_id[col.id] = (alias, col.name)

    for term in document.semantic_layer.terms:
        for tid in term.represents:
            term_by_table.setdefault(tid, term)
        for attr in term.columns_attributes:
            attr_by_col[attr.column_id] = attr
            if attr.column_id in col_by_id:
                col_by_attr_id[attr.id] = col_by_id[attr.column_id]

    entities: list[dict[str, Any]] = []
    for t in sorted(flat_tables, key=lambda r: aliases[str(r["id"])]):
        tid = str(t["id"])
        alias = aliases[tid]
        term = term_by_table.get(tid)
        cols = []
        for c in t["columns"]:
            attr = attr_by_col.get(c.id)
            ctype = _canon_type(c.type)
            role = (
                "identifier"
                if c.name in t["pk"]
                else ("measure" if ctype in ("integer", "decimal") else "dimension")
            )
            cols.append(
                {
                    "name": c.name,
                    "label": (attr.name if attr and attr.name else _pretty(c.name)),
                    "type": ctype,
                    "raw_type": c.type or ctype,
                    "role": role,
                    "nullable": c.is_nullable,
                    "is_unique": c.is_unique,
                    "description": (
                        attr.description if attr and attr.description else c.description
                    )
                    or "",
                    "physical_description": c.description or "",
                    "hidden": False,
                }
            )
        entities.append(
            {
                "table_id": tid,
                "database_id": t["database_id"],
                "schema_id": t["schema_id"],
                "term_id": term.id if term else None,
                "table_type": t["table_type"],
                "alias": alias,
                "label": term.name if term and term.name else _pretty(t["name"]),
                "description": (
                    term.description if term and term.description else t["description"]
                )
                or "",
                "physical_description": t["description"] or "",
                "database": t["database_name"],
                "namespace": t["schema_name"],
                "table": t["name"],
                "key": [k for k in t["pk"] if any(c["name"] == k for c in cols)],
                "columns": cols,
            }
        )

    # Relationships (semantic FKs first, then declared FKs).
    # Automatically deactivate cycle-closing edges via spanning tree for Power BI / Tableau safety.
    seen_pairs: set[tuple[str, str, str, str]] = set()
    semantic_pairs: set[tuple[str, str, str, str]] = set()
    declared_pairs: set[tuple[str, str, str, str]] = set()
    raw_edges: list[tuple[str, str, str, str, str]] = []
    for sfk in document.semantic_layer.semantic_fks:
        if not sfk.use_in_join_paths:
            continue
        src = col_by_id.get(sfk.column_id)
        tgt = col_by_attr_id.get(sfk.column_attribute_id)
        if src and tgt and src[0] != tgt[0]:
            key = (src[0], src[1], tgt[0], tgt[1])
            semantic_pairs.add(key)
            if key not in seen_pairs:
                seen_pairs.add(key)
                raw_edges.append((*key, sfk.rationale or sfk.method or "semantic_fk"))

    for fk in document.data_layer.foreign_keys:
        src = col_by_id.get(fk.source_column_id)
        tgt = col_by_id.get(fk.target_column_id)
        if src and tgt and src[0] != tgt[0]:
            key = (src[0], src[1], tgt[0], tgt[1])
            declared_pairs.add(key)
            if key not in seen_pairs:
                seen_pairs.add(key)
                raw_edges.append((*key, "declared_fk"))

    uf_parent = {e["alias"]: e["alias"] for e in entities}

    def uf_find(x: str) -> str:
        while uf_parent[x] != x:
            uf_parent[x] = uf_parent[uf_parent[x]]
            x = uf_parent[x]
        return x

    relationships: list[dict[str, Any]] = []
    for left, lcol, right, rcol, rationale in raw_edges:
        ra, rb = uf_find(left), uf_find(right)
        active = ra != rb
        if active:
            uf_parent[ra] = rb
        pair_key = (left, lcol, right, rcol)
        relationships.append(
            {
                "left": left,
                "right": right,
                "columns": [lcol],
                "references": [rcol],
                "cardinality": "many_to_one",
                "active": active,
                "declared": pair_key in declared_pairs,
                "semantic": pair_key in semantic_pairs,
                "rationale": rationale,
            }
        )

    metrics: list[dict[str, Any]] = []
    normalized_calcs: list[dict[str, Any]] = []
    for c in calcs:
        tid = str(c.get("table_id") or "")
        ent_alias = aliases.get(tid)
        item = {
            "name": str(c.get("name") or ""),
            "kind": str(c.get("kind") or "constraint"),
            "entity": ent_alias,
            "formula": str(c.get("formula") or ""),
            "latex": str(c.get("latex") or ""),
            "description": str(c.get("description") or ""),
            "scope": str(c.get("scope") or ""),
            "grain": str(c.get("grain") or ""),
            "format": str(c.get("format") or ""),
            "dependencies": list(c.get("dependencies") or []),
        }
        normalized_calcs.append(item)
        if item["kind"] == "metric" and ent_alias:
            m_match = _SIMPLE_AGG_RE.match(item["formula"])
            if m_match:
                agg_op = m_match.group(1).lower()
                col_name = m_match.group(2)
                metrics.append(
                    {
                        "name": item["name"],
                        "entity": ent_alias,
                        "aggregation": "count_rows" if col_name == "*" else agg_op,
                        "column": col_name,
                        "description": item["description"],
                        "format": item["format"],
                    }
                )

    return {
        "name": name,
        "entities": entities,
        "relationships": relationships,
        "metrics": metrics,
        "calculations": normalized_calcs,
    }


def _dax_expr(m: dict[str, Any]) -> str:
    table = "'" + m["entity"] + "'"
    if m["aggregation"] == "count_rows":
        return f"COUNTROWS({table})"
    agg = {
        "avg": "AVERAGE",
        "count_distinct": "DISTINCTCOUNTNOBLANK",
        "count": "COUNTA",
    }.get(m["aggregation"], m["aggregation"].upper())
    return f"{agg}({table}{_bracket(m['column'])})"


def _render_sql_views(
    model: dict[str, Any], opt: ExportRequest, *, staged: bool
) -> str:
    lines: list[str] = []
    for e in model["entities"]:
        if not e["columns"]:
            continue
        cols = ", ".join(_quote_sql(c["name"]) for c in e["columns"])
        schema, tbl = (
            ("staging", e["alias"].lower()) if staged else (e["namespace"], e["table"])
        )
        vname = _view_name(e["alias"])
        lines.append(
            f"CREATE VIEW {_quote_sql(opt.namespace)}.{_quote_sql(vname)} "
            f"AS SELECT {cols} FROM {_quote_sql(schema)}.{_quote_sql(tbl)};"
        )
        for m in model["metrics"]:
            if m["entity"] != e["alias"]:
                continue
            col = _quote_sql(m["column"])
            expr = {
                "count_rows": "COUNT(*)",
                "count_distinct": f"COUNT(DISTINCT {col})",
            }.get(m["aggregation"], f"{m['aggregation'].upper()}({col})")
            lines.append(
                f"SELECT {expr} AS {_quote_sql(m['name'])} "
                f"FROM {_quote_sql(opt.namespace)}.{_quote_sql(vname)};"
            )
    return "\n".join(lines)


def build_powerbi_bim(
    model: dict[str, Any], opt: ExportRequest, *, push: bool = False
) -> dict[str, Any]:
    datatype = {
        "integer": "int64",
        "text": "string",
        "decimal": "double",
        "date": "dateTime",
        "datetime": "dateTime",
        "boolean": "boolean",
    }
    tables = []
    for e in model["entities"]:
        alias = e["alias"]
        t: dict[str, Any] = {"name": alias, "columns": [], "measures": []}
        for c in e["columns"]:
            col: dict[str, Any] = {
                "name": c["name"],
                "dataType": datatype[c["type"]],
                "isHidden": bool(c.get("hidden", False)),
            }
            if not push:
                col.update(
                    sourceColumn=c["name"],
                    description=c["description"] or c["label"],
                )
            t["columns"].append(col)
        for m in model["metrics"]:
            if m["entity"] == alias:
                measure: dict[str, Any] = {
                    "name": m["name"],
                    "expression": _dax_expr(m),
                }
                if m.get("format"):
                    measure["formatString"] = m["format"]
                if not push:
                    measure["description"] = m.get("description") or ""
                t["measures"].append(measure)
        if not push:
            expression = (
                f'let Source = PostgreSQL.Database("{opt.server}:{opt.port}", '
                f'"{opt.target_database}"), Data = Source{{[Schema="{opt.namespace}",'
                f'Item="{_view_name(alias)}"]}}[Data] in Data'
            )
            t["partitions"] = [
                {
                    "name": alias,
                    "mode": "import",
                    "source": {"type": "m", "expression": expression},
                }
            ]
        tables.append(t)

    links = []
    for i, r in enumerate(model["relationships"]):
        if len(r["columns"]) > 1 or r["cardinality"] == "many_to_many":
            continue
        if push and not r["active"]:
            continue
        a, b, x, y = r["left"], r["right"], r["columns"][0], r["references"][0]
        if r["cardinality"] == "one_to_many":
            a, b, x, y = b, a, y, x
        rel: dict[str, Any] = {
            "name": f"join_{i}",
            "fromTable": a,
            "toTable": b,
            "fromColumn": x,
            "toColumn": y,
            "crossFilteringBehavior": "oneDirection",
        }
        if not push:
            rel["isActive"] = bool(r["active"])
            rel["fromCardinality"] = (
                "one" if r["cardinality"] == "one_to_one" else "many"
            )
            rel["toCardinality"] = "one"
            if r["cardinality"] == "one_to_one":
                rel["crossFilteringBehavior"] = "bothDirections"
        links.append(rel)

    if push:
        return {
            "name": model["name"],
            "defaultMode": "Push",
            "tables": tables,
            "relationships": links,
        }
    return {
        "name": model["name"],
        "compatibilityLevel": 1600,
        "model": {"culture": "en-US", "tables": tables, "relationships": links},
    }


def _build_tableau_tds(
    model: dict[str, Any], entity: dict[str, Any], opt: ExportRequest
) -> str:
    alias = entity["alias"]
    vname = _view_name(alias)
    root = ET.Element(
        "datasource",
        {
            "inline": "true",
            "version": "18.1",
            "name": alias,
            "caption": entity["label"],
        },
    )
    conn = ET.SubElement(
        root,
        "connection",
        {
            "class": "postgres",
            "server": opt.server,
            "port": str(opt.port),
            "dbname": opt.target_database,
            "authentication": "username-password",
        },
    )
    ET.SubElement(
        conn,
        "relation",
        type="table",
        name=vname,
        table=_bracket(opt.namespace) + "." + _bracket(vname),
    )
    for c in entity["columns"]:
        ET.SubElement(
            root,
            "column",
            name=_bracket(c["name"]),
            caption=c["label"],
            datatype={"text": "string", "decimal": "real"}.get(c["type"], c["type"]),
            role="measure" if c["role"] == "measure" else "dimension",
            type="quantitative" if c["role"] == "measure" else "nominal",
            hidden=str(bool(c.get("hidden", False))).lower(),
        )
    for m in model["metrics"]:
        if m["entity"] != alias:
            continue
        agg = (
            "COUNTD"
            if m["aggregation"] == "count_distinct"
            else m["aggregation"].upper()
        )
        expr = "SUM(1)" if agg == "COUNT_ROWS" else f"{agg}({_bracket(m['column'])})"
        node = ET.SubElement(
            root,
            "column",
            name=_bracket(m["name"]),
            datatype="real",
            role="measure",
            type="quantitative",
        )
        ET.SubElement(node, "calculation", {"class": "tableau", "formula": expr})
    ET.indent(root)
    return ET.tostring(root, encoding="unicode")


def _build_dbt_files(
    model: dict[str, Any], opt: ExportRequest, warnings: list[str]
) -> dict[str, str]:
    dbt_models = []
    files: dict[str, str] = {}
    for e in model["entities"]:
        alias = e["alias"]
        vname = _view_name(alias)
        files[f"models/{vname}.sql"] = (
            f"select * from {_quote_sql(opt.namespace)}.{_quote_sql(vname)}"
        )
        date_col = next(
            (c["name"] for c in e["columns"] if c["type"] in ("date", "datetime")),
            None,
        )
        enabled = bool(date_col and len(e["key"]) == 1)
        spec: dict[str, Any] = {
            "name": vname,
            "description": e["description"] or e["label"],
            "columns": [],
        }
        if enabled:
            spec.update(semantic_model={"enabled": True}, agg_time_dimension=date_col)
        else:
            warnings.append(
                f"{alias}: dbt model only. Add a single primary key and time dimension for semantic metrics."
            )
        for c in e["columns"]:
            item: dict[str, Any] = {
                "name": c["name"],
                "description": c["description"] or c["label"],
            }
            if e["key"] == [c["name"]]:
                item["data_tests"] = ["unique", "not_null"]
                if enabled:
                    item["entity"] = {"name": alias.lower(), "type": "primary"}
            elif enabled:
                ref = next(
                    (
                        r
                        for r in model["relationships"]
                        if r["active"]
                        and r["left"] == alias
                        and r["columns"] == [c["name"]]
                        and r["cardinality"] == "many_to_one"
                    ),
                    None,
                )
                if ref:
                    item["entity"] = {"name": ref["right"].lower(), "type": "foreign"}
                elif c["type"] in ("date", "datetime"):
                    item.update(granularity="day", dimension={"type": "time"})
                elif c["role"] == "dimension":
                    item["dimension"] = {"type": "categorical"}
            spec["columns"].append(item)
        if enabled:
            for idx, m in enumerate(model["metrics"]):
                if m["entity"] != alias:
                    continue
                spec.setdefault("metrics", []).append(
                    {
                        "name": f"metric_{idx}_"
                        + re.sub(r"[^a-z0-9]+", "_", m["name"].lower()).strip("_"),
                        "label": m["name"],
                        "type": "simple",
                        "agg": {"count_rows": "count", "avg": "average"}.get(
                            m["aggregation"], m["aggregation"]
                        ),
                        "expr": (
                            "1"
                            if m["aggregation"] == "count_rows"
                            else _quote_sql(m["column"])
                        ),
                    }
                )
        dbt_models.append(spec)
    content = _dump_json({"version": 2, "models": dbt_models})
    if any(delim in content for delim in ("{{", "{%", "{#")):
        raise ValueError(
            "Remove Jinja template delimiters from model text before dbt export"
        )
    files["models/schema.yml"] = content
    return files


def package_bi_export(
    document: AutoOntologyModelDocument,
    opt: ExportRequest,
    calculations: list[dict[str, Any]] | None = None,
) -> tuple[dict[str, str], list[str]]:
    """Build export files and compatibility notes for json, powerbi, tableau, dbt, or sql."""
    model = build_portable_model(document, calculations)
    warnings: list[str] = []
    files: dict[str, str] = {"model.json": _dump_json(model)}
    if opt.format is ModelFormat.JSON:
        return files, warnings

    staged = len({e["database"] for e in model["entities"]}) > 1
    warnings.append(
        "Stage each table as ao_<lowercase alias> in the target PostgreSQL schema. "
        "Inspect views.sql before running. No data or credentials are bundled."
    )
    if staged:
        warnings.append(
            "Multiple source databases detected: load each table into the staging schema "
            "under its lowercase alias before running views.sql."
        )
    if model["calculations"]:
        warnings.append(
            "Formal calculations and constraints are preserved in model.json."
        )
    files["views.sql"] = _render_sql_views(model, opt, staged=staged)

    if opt.format is ModelFormat.POWERBI:
        files["Ontolo.SemanticModel/model.bim"] = _dump_json(
            build_powerbi_bim(model, opt)
        )
        files["Ontolo.SemanticModel/definition.pbism"] = _dump_json(
            {"version": "1.0", "settings": {}}
        )
        for rel in model["relationships"]:
            if not rel["active"]:
                warnings.append(
                    f"{rel['left']} → {rel['right']}: marked inactive (isActive=false) "
                    "to prevent ambiguous Power BI relationship cycles."
                )
    elif opt.format is ModelFormat.TABLEAU:
        for e in model["entities"]:
            files[_view_name(e["alias"]) + ".tds"] = _build_tableau_tds(model, e, opt)
        warnings.append(
            "One Tableau data source (.tds) per entity. Recreate cross-table joins "
            "using model.json and supply database credentials."
        )
    elif opt.format is ModelFormat.DBT:
        files.update(_build_dbt_files(model, opt, warnings))
        warnings.append(
            "Use a separate dbt output schema. Only single-column many-to-one foreign keys are mapped."
        )
    elif opt.format is ModelFormat.SQL:
        warnings.append("Views preserve table grain. Apply joins using model.json.")

    return files, warnings


def zip_bi_package(files: dict[str, str], warnings: list[str]) -> bytes:
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as archive:
        for fname, content in files.items():
            archive.writestr(fname, content)
        archive.writestr("compatibility.txt", "\n".join(warnings))
    return buf.getvalue()


def publish_powerbi_push_dataset(
    document: AutoOntologyModelDocument,
    calculations: list[dict[str, Any]] | None = None,
    *,
    dataset_name: str = "AutoOntologyModel",
) -> dict[str, str]:
    """Publish a Push semantic model to Power BI Service when credentials are configured."""
    token = os.getenv("POWERBI_TOKEN", "").strip()
    ws_raw = os.getenv("POWERBI_WORKSPACE_ID", "").strip()
    if not token or not ws_raw:
        raise ValueError(
            "Configure POWERBI_TOKEN and POWERBI_WORKSPACE_ID on the server"
        )
    workspace = UUID(ws_raw)
    model = build_portable_model(document, calculations, name=dataset_name)
    payload = build_powerbi_bim(
        model, ExportRequest(format=ModelFormat.POWERBI), push=True
    )
    res = httpx.post(
        f"https://api.powerbi.com/v1.0/myorg/groups/{workspace}/datasets",
        headers={"Authorization": f"Bearer {token}"},
        json=payload,
        timeout=60.0,
    )
    res.raise_for_status()
    return {"id": str(res.json()["id"]), "workspace": str(workspace)}
