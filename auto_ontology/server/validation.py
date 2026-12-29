# SPDX-License-Identifier: Apache-2.0
"""Bounded, read-only SQL validation checks over a catalog database's semantic model."""

from __future__ import annotations

import math
import operator
import re
from collections import defaultdict
from decimal import Decimal, InvalidOperation
from typing import Any

from sqlalchemy import select

from auto_ontology.bytegenie import _find_connector, table_aliases
from auto_ontology.dal import schema as s
from auto_ontology.dal.datasources import fetch_table_column_names, fetch_table_context
from auto_ontology.dal.semantic_calculations import (
    fetch_database_calculations,
    fetch_database_semantic_config,
)
from auto_ontology.dal.session import store
from auto_ontology.utils.sql_identifiers import qualified_name

_AGG_RE = re.compile(
    r"^\s*(count_rows|count_distinct|count|sum|avg|min|max)\s*\(\s*(?:[A-Za-z_][A-Za-z0-9_]*\.)?\"?([A-Za-z_][A-Za-z0-9_]*|\*)\"?\s*\)\s*$",
    re.IGNORECASE,
)
_RULE_RE = re.compile(
    r"^\s*(?:[A-Za-z_][A-Za-z0-9_]*\.)?\"?([A-Za-z_][A-Za-z0-9_]*)\"?\s*(==|=|!=|>=|<=|>|<)\s*(-?[0-9]+(?:\.[0-9]+)?|'[^']*')\s*$"
)


def _canonical(v: Any) -> Any:
    if v is None:
        return None
    if isinstance(v, float) and math.isnan(v):
        return None
    if isinstance(v, (dict, list)):
        return str(v)
    return v


def _distinct_count(values: list[Any]) -> int:
    return len({_canonical(v) for v in values})


def compute_metric_preview(op: str, values: list[Any]) -> str | None:
    """Compute a bounded metric preview over sampled column values."""
    op_low = op.lower()
    if op_low == "count_rows":
        return str(len(values))
    present = [_canonical(v) for v in values]
    present = [v for v in present if v is not None]
    if op_low == "count":
        return str(len(present))
    if op_low == "count_distinct":
        return str(_distinct_count(present))
    if not present:
        return None
    nums = [Decimal(str(v)) for v in present]
    if not all(n.is_finite() for n in nums):
        raise ValueError("Non-finite value")
    fn = {
        "sum": sum,
        "avg": lambda a: sum(a) / len(a),
        "min": min,
        "max": max,
    }[op_low]
    return str(fn(nums))


def _normalize_kind_type(raw_dtype: str) -> str:
    low = (raw_dtype or "").lower()
    if any(t in low for t in ("int", "serial", "bigint", "smallint")):
        return "integer"
    if any(t in low for t in ("num", "dec", "float", "double", "real", "money")):
        return "decimal"
    if "bool" in low:
        return "boolean"
    if "timestamp" in low or "datetime" in low:
        return "datetime"
    if "date" in low:
        return "date"
    return "text"


def run_validation_checks(
    *,
    entities: list[dict[str, Any]],
    relationships: list[dict[str, Any]],
    metrics: list[dict[str, Any]],
    rules: list[dict[str, Any]],
    rows_by_entity: dict[str, list[dict[str, Any]]],
    limit: int,
) -> dict[str, Any]:
    """Pure validation engine over sampled rows (no arbitrary code execution)."""
    checks: list[dict[str, str]] = []
    aggregates: list[dict[str, Any]] = []
    samples: dict[str, list[dict[str, Any]]] = {}
    full: dict[str, bool] = {}
    types: dict[str, dict[str, str]] = {}

    def issue(level: str, subject: str, message: str) -> None:
        checks.append({"level": level, "subject": subject, "message": message})

    for ent in entities:
        name = str(ent["alias"])
        types[name] = {str(c["name"]): str(c["type"]) for c in ent["columns"]}
        raw_rows = rows_by_entity.get(name, [])
        full[name] = len(raw_rows) <= limit
        samples[name] = raw_rows[:limit]
        if not raw_rows:
            issue("warning", name, "No rows to test")
        pk = list(ent.get("pk") or [])
        if not pk:
            issue("warning", name, "No primary key selected")
        else:
            keys = [tuple(_canonical(row.get(k)) for k in pk) for row in samples[name]]
            if any(None in k for k in keys) or len(keys) != len(set(keys)):
                issue("error", name, "Primary key contains nulls or duplicates")
        if not full[name]:
            issue("warning", name, f"Only the first {limit} rows were checked")

    parent = {k: k for k in samples}

    def find(node: str) -> str:
        while node != parent[node]:
            node = parent[node]
        return node

    for link in relationships:
        if not link.get("active", True):
            continue
        a, b = str(link["left"]), str(link["right"])
        if a not in samples or b not in samples:
            continue
        subject = f"{a} → {b}"
        if find(a) == find(b):
            issue(
                "warning",
                subject,
                "Cycle or multiple paths. Review filter direction before use.",
            )
        parent[find(a)] = find(b)
        cardinality = str(link.get("cardinality") or "many_to_one")
        if cardinality == "many_to_many":
            issue("warning", subject, "Many-to-many joins may multiply measures")
        cols_l = list(link["columns"])
        cols_r = list(link["references"])
        for c, r in zip(cols_l, cols_r, strict=True):
            if types[a].get(c) != types[b].get(r):
                issue("warning", subject, f"Join types differ for {c} and {r}")

        def keyset(
            tname: str, fields: list[str], unique: bool, subj: str = subject
        ) -> set[tuple[Any, ...]]:
            tuples = [
                tuple(_canonical(row.get(col)) for col in fields)
                for row in samples[tname]
            ]
            present = [t for t in tuples if None not in t]
            if unique and len(set(present)) != len(present):
                issue("error", subj, "Cardinality violation on " + tname)
            return set(present)

        left_keys = keyset(a, cols_l, cardinality.startswith("one"))
        right_keys = keyset(b, cols_r, cardinality.endswith("one"))
        if left_keys and right_keys and not left_keys.intersection(right_keys):
            issue("warning", subject, "No matching keys found")
        if cardinality == "one_to_many":
            missing = right_keys - left_keys
            complete = full[a]
        else:
            missing = left_keys - right_keys
            complete = full[b]
        if missing:
            issue(
                "warning",
                subject,
                f"{len(missing)} unmatched keys"
                + (
                    ""
                    if complete
                    else " in independent samples. Verify against the full target."
                ),
            )

    for m in metrics:
        ent_name = str(m["entity"])
        if ent_name not in samples:
            continue
        col_name = m.get("column")
        agg_op = str(m["aggregation"])
        try:
            vals = (
                [1 for _ in samples[ent_name]]
                if agg_op == "count_rows" or col_name == "*"
                else [row.get(str(col_name)) for row in samples[ent_name]]
            )
            value = compute_metric_preview(agg_op, vals)
            aggregates.append(
                {
                    "name": m["name"],
                    "value": value,
                    "rows": len(samples[ent_name]),
                    "scope": "all" if full[ent_name] else "sample",
                }
            )
        except (ValueError, InvalidOperation, ArithmeticError, KeyError):
            issue(
                "error",
                str(m["name"]),
                "Numeric aggregation requires finite numeric values",
            )

    groups: dict[tuple[str, str], list[tuple[str, Any]]] = defaultdict(list)
    for rule in rules:
        ent_name = str(rule["entity"])
        col_name = str(rule["column"])
        if ent_name not in samples or col_name not in types[ent_name]:
            continue
        data = [_canonical(r.get(col_name)) for r in samples[ent_name]]
        values = [v for v in data if v is not None]
        op = str(rule["operator"])
        desc = str(
            rule.get("description") or rule.get("name") or f"{ent_name}.{col_name}"
        )
        if op == "required":
            failed = len(data) - len(values)
        elif op == "unique":
            failed = len(values) - _distinct_count(values)
        else:
            norm_op = "=" if op == "==" else op
            is_num = types[ent_name][col_name] in ("integer", "decimal")
            convert = Decimal if is_num else str
            raw_goal = str(rule["value"]).strip("'\"")
            try:
                goal = convert(raw_goal)
                if isinstance(goal, Decimal) and not goal.is_finite():
                    raise ValueError
                groups[(ent_name, col_name)].append((norm_op, goal))
                cmp_fn = {
                    "=": operator.eq,
                    "!=": operator.ne,
                    ">": operator.gt,
                    "<": operator.lt,
                    ">=": operator.ge,
                    "<=": operator.le,
                }[norm_op]
                failed = sum(not cmp_fn(convert(str(v)), goal) for v in values)
            except (ValueError, InvalidOperation):
                issue("error", desc, "Cannot compare the specified value")
                continue
        if failed:
            issue(
                "error",
                desc,
                f"{failed} violations among {len(data)} tested rows",
            )

    for field, terms in groups.items():
        lower = max(
            ((v, op == ">") for op, v in terms if op in (">", ">=", "=")),
            default=None,
        )
        upper = min(
            ((v, op != "<") for op, v in terms if op in ("<", "<=", "=")),
            default=None,
        )
        if (
            lower
            and upper
            and (
                lower[0] > upper[0]
                or (
                    lower[0] == upper[0]
                    and (lower[1] or not upper[1] or ("!=", lower[0]) in terms)
                )
            )
        ):
            issue("error", ".".join(field), "Conflicting rule boundaries")

    return {
        "issues": checks,
        "metrics": aggregates,
        "coverage": [
            {"entity": k, "rows": len(v), "scope": "all" if full[k] else "sample"}
            for k, v in samples.items()
        ],
        "passed": not any(c["level"] == "error" for c in checks),
    }


def validate_database(database_name: str, limit: int = 500) -> dict[str, Any]:
    """Run bounded SQL validation checks against a connected catalog database."""
    cfg = fetch_database_semantic_config(database_name)
    if not cfg:
        raise LookupError(f"Database {database_name!r} not found")
    tables = fetch_table_column_names(database_name)
    if not tables:
        raise ValueError(f"Database {database_name!r} has no ingested tables")

    connector = _find_connector(database_name)
    aliases = table_aliases(tables)
    tid_to_alias = {str(t["id"]): aliases[str(t["id"])] for t in tables}

    table_pks = {
        str(r["id"]): list(r["pk"] or [])
        for r in store().query_read(
            select(s.catalog_table.c.id, s.catalog_table.c.pk).where(
                s.catalog_table.c.id.in_(list(tid_to_alias))
            )
        )
    }

    entities: list[dict[str, Any]] = []
    rows_by_entity: dict[str, list[dict[str, Any]]] = {}
    col_id_to_ref: dict[str, tuple[str, str]] = {}

    for tbl in sorted(tables, key=lambda r: tid_to_alias[str(r["id"])]):
        tid = str(tbl["id"])
        alias = tid_to_alias[tid]
        ctx = fetch_table_context(tid)
        col_rows = ctx.get("columns") or []
        cols_meta = []
        col_names = []
        for c in col_rows:
            cname = str(c["name"])
            col_names.append(cname)
            if c.get("id"):
                col_id_to_ref[str(c["id"])] = (alias, cname)
            cols_meta.append(
                {
                    "name": cname,
                    "type": _normalize_kind_type(str(c.get("data_type") or "")),
                }
            )
        entities.append(
            {
                "alias": alias,
                "schema_name": tbl.get("schema_name"),
                "table_name": tbl["name"],
                "pk": [k for k in table_pks.get(tid, []) if k in col_names],
                "columns": cols_meta,
            }
        )
        if col_names:
            q_cols = ", ".join(
                qualified_name(c, dialect=connector.dialect) for c in col_names
            )
            q_tbl = connector.qualify(tbl.get("schema_name"), tbl["name"])
            df = connector.execute(
                f"SELECT {q_cols} FROM {q_tbl} LIMIT {int(limit) + 1}",
                timeout_s=30.0,
            )
            rows_by_entity[alias] = [
                {col_names[i]: _canonical(val) for i, val in enumerate(row)}
                for row in df.itertuples(index=False, name=None)
            ]
        else:
            rows_by_entity[alias] = []

    # Semantic FKs + declared FKs
    sem_fk_rows = store().query_read(
        select(
            s.column__semantic_fk.c.column_id.label("src_col_id"),
            s.column__has_attribute.c.column_id.label("tgt_col_id"),
        )
        .select_from(
            s.column__semantic_fk.join(
                s.column__has_attribute,
                s.column__has_attribute.c.attribute_id
                == s.column__semantic_fk.c.attribute_id,
            )
        )
        .where(
            s.column__semantic_fk.c.use_in_join_paths.is_(True),
            s.column__semantic_fk.c.column_id.in_(list(col_id_to_ref)),
        )
    )
    decl_fk_rows = store().query_read(
        select(
            s.column__foreign_key.c.source_column_id.label("src_col_id"),
            s.column__foreign_key.c.target_column_id.label("tgt_col_id"),
        ).where(s.column__foreign_key.c.source_column_id.in_(list(col_id_to_ref)))
    )

    seen_edges: set[tuple[str, str, str, str]] = set()
    relationships: list[dict[str, Any]] = []
    for edge in [*sem_fk_rows, *decl_fk_rows]:
        src = col_id_to_ref.get(str(edge["src_col_id"]))
        tgt = col_id_to_ref.get(str(edge["tgt_col_id"]))
        if not src or not tgt or src[0] == tgt[0]:
            continue
        key = (src[0], src[1], tgt[0], tgt[1])
        if key in seen_edges:
            continue
        seen_edges.add(key)
        relationships.append(
            {
                "left": src[0],
                "right": tgt[0],
                "columns": [src[1]],
                "references": [tgt[1]],
                "cardinality": "many_to_one",
                "active": True,
            }
        )

    metrics: list[dict[str, Any]] = []
    rules: list[dict[str, Any]] = []
    for calc in fetch_database_calculations(str(cfg["id"])):
        ent_alias = tid_to_alias.get(str(calc.get("table_id") or ""))
        if not ent_alias:
            continue
        formula = str(calc.get("formula") or "")
        if calc["kind"] == "metric":
            m_match = _AGG_RE.match(formula)
            if m_match:
                agg_op, col_name = m_match.group(1).lower(), m_match.group(2)
                metrics.append(
                    {
                        "name": calc["name"],
                        "entity": ent_alias,
                        "aggregation": "count_rows" if col_name == "*" else agg_op,
                        "column": col_name,
                    }
                )
        elif calc["kind"] == "constraint":
            r_match = _RULE_RE.match(formula)
            if r_match:
                rules.append(
                    {
                        "name": calc["name"],
                        "description": calc.get("description") or calc["name"],
                        "entity": ent_alias,
                        "column": r_match.group(1),
                        "operator": r_match.group(2),
                        "value": r_match.group(3),
                    }
                )

    report = run_validation_checks(
        entities=entities,
        relationships=relationships,
        metrics=metrics,
        rules=rules,
        rows_by_entity=rows_by_entity,
        limit=limit,
    )
    return {"database": database_name, **report}
