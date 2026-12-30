# SPDX-License-Identifier: Apache-2.0
"""ByteGenie /v1 semantic discovery, publishing, verification, and chat adapter."""

from __future__ import annotations

import base64
import csv
import functools
import inspect
import io
import json
import logging
import math
import os
import queue
import re
import threading
import time
from collections import defaultdict
from collections.abc import Callable, Iterator
from datetime import datetime, timezone
from typing import Any
from urllib.parse import quote

import httpx
from sqlalchemy import select, update

from auto_ontology.dal import schema as s
from auto_ontology.dal.attributes import (
    SemanticFkEvidence,
    find_column_attribute_by_column_id,
    merge_column_attribute,
    merge_semantic_fk,
)
from auto_ontology.dal.datasources import (
    fetch_table_column_names,
    fetch_table_context,
)
from auto_ontology.dal.semantic_calculations import (
    append_semantic_job_event,
    create_semantic_job,
    database_has_native_ontology,
    fetch_all_database_semantic_configs,
    fetch_database_calculations,
    fetch_database_semantic_config,
    finish_semantic_job,
    replace_database_calculations,
    update_database_semantic_config,
)
from auto_ontology.dal.session import store
from auto_ontology.dal.terms import (
    fetch_term_and_column_attributes_for_embedding,
    upsert_table_term,
)
from auto_ontology.semantic.constants import SQL_ATTR_SOURCE_BYTEGENIE
from auto_ontology.semantic.embed import build_semantic_embedder
from auto_ontology.utils.sql_identifiers import qualified_name

logger = logging.getLogger(__name__)

Record = dict[str, Any]
PENDING = {"accepted", "running", "queued", "pending", "processing", "started"}
PUBLIC_DEMO_API_KEY = "bg_demo_dynamics_zoho_hrstop_v1"
STARTER_DEMO_MODEL_ID = "dynamics-zoho-hrstop"


def is_public_demo_key() -> bool:
    """Return True when BYTEGENIE_API_KEY is set to the scoped public demo key."""
    return os.getenv("BYTEGENIE_API_KEY", "").strip() == PUBLIC_DEMO_API_KEY

DEFAULT_PRESENTATION_GUIDANCE = "\n".join(
    [
        "The audience is business users, so favor charts that make the answer obvious at a glance; tables are secondary.",
        "- Propose at least one chart for every result, including single-row summaries of several metrics.",
        "- Headline metrics or actual vs target: `bar` comparing the values; use `waterfall` to show a gap or variance.",
        "- Trends over time (months, dates, periods): `line`, or `area` for cumulative totals.",
        "- Rankings or top-N lists: `horizontal_bar`, sorted descending, with `top_n` when there are many categories.",
        "- Breakdowns by two dimensions: `grouped_bar` to compare, `stacked_bar` to show composition.",
        "- Use `table_only` only when the user asks for a table or the result is a record listing with no measure to plot.",
        "- Emit at most 2 charts, with short plain-English titles (no column names or jargon).",
    ]
)


def configured() -> bool:
    """Return True when BYTEGENIE_API_KEY is configured on the server."""
    return bool(os.getenv("BYTEGENIE_API_KEY", "").strip())


def bytegenie_v1() -> tuple[str, dict[str, str]]:
    """Return the public /v1 base URL and auth headers."""
    key = os.environ["BYTEGENIE_API_KEY"].strip()
    base = os.getenv("BYTEGENIE_BASE_URL", "https://api.byte-genie.com").rstrip("/")
    return f"{base}/v1/", {"Authorization": f"Bearer {key}", "X-API-Key": key}


def _invoke_emit(emit: Callable[..., None], msg: str, stamp: str | None) -> None:
    try:
        params = list(inspect.signature(emit).parameters.values())
        accepts_two = (
            any(p.kind == inspect.Parameter.VAR_POSITIONAL for p in params)
            or len(
                [
                    p
                    for p in params
                    if p.kind
                    in (
                        inspect.Parameter.POSITIONAL_ONLY,
                        inspect.Parameter.POSITIONAL_OR_KEYWORD,
                    )
                ]
            )
            >= 2
        )
    except (TypeError, ValueError):
        accepts_two = False
    if accepts_two:
        emit(msg, stamp)
    else:
        emit(msg)


def call(
    path: str,
    payload: Record | None = None,
    *,
    emit: Callable[..., None] | None = None,
    timeout_s: float = 1800.0,
) -> Record:
    """Call a public ByteGenie /v1 endpoint and poll /v1/tasks/{id} when async."""
    base_url, headers = bytegenie_v1()
    clean_path = path.lstrip("/")
    if "/internal" in base_url or clean_path.startswith("internal/"):
        raise ValueError("Internal routes are forbidden; use public /v1 endpoints")
    with httpx.Client(base_url=base_url, timeout=120.0, headers=headers) as client:
        if payload is None:
            data = client.get(clean_path).raise_for_status().json()
        else:
            data = client.post(clean_path, json=payload).raise_for_status().json()
        task = data.get("task_id")
        seen_seq = 0
        interval = 0.4
        deadline = time.monotonic() + timeout_s
        while task and data.get("status") in PENDING:
            if time.monotonic() >= deadline:
                raise TimeoutError("ByteGenie task timed out")
            time.sleep(interval)
            interval = min(interval * 1.35, 1.5 if emit else 2.5)
            data = (
                client.get("tasks/" + quote(str(task), safe=""))
                .raise_for_status()
                .json()
            )
            if emit and isinstance(data.get("logs"), list):
                for idx, log_item in enumerate(data["logs"]):
                    if not isinstance(log_item, dict):
                        continue
                    raw_seq = log_item.get("sequence")
                    seq = raw_seq if isinstance(raw_seq, int) else idx + 1
                    msg = log_item.get("message")
                    if seq > seen_seq and msg:
                        seen_seq = seq
                        stamp = (
                            str(log_item["timestamp"]).strip()
                            if log_item.get("timestamp")
                            else None
                        )
                        _invoke_emit(emit, str(msg), stamp)
        if data.get("status") in PENDING | {"failed", "error", "cancelled", "canceled"}:
            err_msg = str(data.get("error") or "").strip()
            log_err = ""
            if isinstance(data.get("logs"), list):
                for entry in reversed(data["logs"]):
                    if (
                        isinstance(entry, dict)
                        and str(entry.get("severity") or "").upper() == "ERROR"
                        and entry.get("message")
                    ):
                        log_err = str(entry["message"]).strip()
                        break
            if err_msg and log_err and log_err not in err_msg:
                raise ValueError(f"{err_msg} ({log_err})")
            raise ValueError(err_msg or log_err or "ByteGenie task failed")
        result = (
            (data.get("result") or data) if data.get("status") == "completed" else data
        )
        if not isinstance(result, dict):
            raise ValueError("Unexpected ByteGenie response")
        return result


def list_datasets() -> list[Record]:
    """List registered ByteGenie datasets and their versions via GET /v1/bi/datasets."""
    data = call("bi/datasets")
    datasets = data.get("datasets") or []
    return [
        {
            "dataset_id": str(d["dataset_id"]),
            "versions": sorted((int(v) for v in d.get("versions", [])), reverse=True),
            "latest_version": d.get("latest_version"),
        }
        for d in datasets
        if isinstance(d, dict) and d.get("dataset_id") and d.get("versions")
    ]


def list_models() -> list[Record]:
    """List completed ByteGenie semantic models via GET /v1/semantic-models."""
    data = call("semantic-models")
    models = data.get("models") or []
    return [
        {
            "model_id": str(m["model_id"]),
            "name": str(m.get("name") or m["model_id"]),
            "status": str(m.get("status") or ""),
            "updated_at": m.get("updated_at"),
        }
        for m in models
        if isinstance(m, dict) and m.get("model_id")
    ]


def preferences() -> Record:
    """Read workspace-level query engine, verification, and presentation guidance."""
    defaults: Record = {
        "query": "bytegenie",
        "verification": False,
        "presentation_guidance": DEFAULT_PRESENTATION_GUIDANCE,
        "default_presentation_guidance": DEFAULT_PRESENTATION_GUIDANCE,
    }
    if not configured():
        return defaults
    try:
        from auto_ontology.infra.feature_flags import _read_configuration_row

        row = _read_configuration_row("bytegenie_engines")
        if row:
            parsed = json.loads(row[0])
            raw_guidance = str(parsed.get("presentation_guidance") or "").strip()[:2000]
            return {
                "query": parsed.get("query", "bytegenie"),
                "verification": bool(parsed.get("verification", False)),
                "presentation_guidance": raw_guidance or DEFAULT_PRESENTATION_GUIDANCE,
                "default_presentation_guidance": DEFAULT_PRESENTATION_GUIDANCE,
            }
    except Exception:
        logger.debug("Could not read bytegenie_engines configuration", exc_info=True)
    return defaults


def resolve_bytegenie_target(
    target_db: str | None = None,
    bytegenie_db: str | None = None,
) -> tuple[str, str] | None:
    """Return ``(database_name, bytegenie_model_id)`` for chat or verification."""
    explicit = bytegenie_db or target_db
    try:
        configs = fetch_all_database_semantic_configs()
    except Exception:
        configs = []
    by_id = {c["id"]: c for c in configs}
    by_name = {c["name"].casefold(): c for c in configs}

    if explicit:
        match = by_id.get(explicit) or by_name.get(explicit.casefold())
        if match and match.get("bytegenie_model_id"):
            return str(match["name"]), str(match["bytegenie_model_id"])
        # When comparing a Native database against the sole ByteGenie database:
        if bytegenie_db is None and target_db:
            with_bg = [c for c in configs if c.get("bytegenie_model_id")]
            if len(with_bg) == 1:
                return str(with_bg[0]["name"]), str(with_bg[0]["bytegenie_model_id"])
        return None

    with_bg = [c for c in configs if c.get("bytegenie_model_id")]
    if len(with_bg) == 1:
        return str(with_bg[0]["name"]), str(with_bg[0]["bytegenie_model_id"])
    return None


def _format_answer_item(item: Record) -> tuple[str, list[Record] | None]:
    if item.get("kind") == "table" and isinstance(item.get("rows"), list):
        rows = item["rows"]
        if not rows:
            return "No matching rows.", []
        # Table rows are attached via sql_response_from_db and rendered in the
        # dedicated Query results / chart bubble; don't dump raw JSON in prose.
        return "", rows
    val = item.get("value")
    conds = item.get("conditions") or []
    suffix = f" ({'; '.join(map(str, conds))})" if conds else ""
    return f"{val}{suffix}", None


def _format_logical_query_expr(
    expr: Any,
    alias_by_qid: dict[str, str],
) -> str:
    if not isinstance(expr, dict):
        return str(expr)
    kind = expr.get("kind")
    if kind in ("field_ref", "variable"):
        raw = str(expr.get("field") or expr.get("name") or "").strip()
        return alias_by_qid.get(raw, raw)
    if kind == "literal":
        val = expr.get("value")
        return f"'{val}'" if isinstance(val, str) else ("NULL" if val is None else str(val))
    if kind == "binary":
        left = _format_logical_query_expr(expr.get("left"), alias_by_qid)
        right = _format_logical_query_expr(expr.get("right"), alias_by_qid)
        op = str(expr.get("operator") or "=")
        return f"{left} {op} {right}"
    if kind == "window":
        fn = str(expr.get("function") or "rank").upper()
        return f"{fn}() OVER (...)"
    if kind == "aggregate":
        fn = str(expr.get("function") or "agg").upper()
        inner = _format_logical_query_expr(expr.get("value_expr") or {"kind": "literal", "value": "*"}, alias_by_qid)
        return f"{fn}({inner})"
    return str(kind or "expr")


def _synthesize_logical_sql(details: Record | None) -> str:
    if not isinstance(details, dict):
        return ""
    q = details.get("query")
    if not isinstance(q, dict):
        return ""
    assumed_by_name: dict[str, str] = {}
    for aq in details.get("assumed_quantities") or []:
        if isinstance(aq, dict) and aq.get("name") and aq.get("expression"):
            assumed_by_name[str(aq["name"])] = str(aq["expression"]).strip()
    alias_by_qid: dict[str, str] = {}
    select_map = q.get("select") if isinstance(q.get("select"), dict) else {}
    for alias, expr in select_map.items():
        if isinstance(expr, dict) and expr.get("kind") == "field_ref" and expr.get("field"):
            field_id = str(expr["field"])
            if field_id.startswith("quantity_"):
                alias_by_qid[field_id] = str(alias)
    select_lines: list[str] = []
    for alias, expr in select_map.items():
        formula = assumed_by_name.get(str(alias), "")
        if formula:
            select_lines.append(f"  {formula} AS {alias}")
        else:
            rendered = _format_logical_query_expr(expr, alias_by_qid)
            select_lines.append(
                f"  {alias}" if rendered == alias else f"  {rendered} AS {alias}"
            )
    source_tables: list[str] = []
    for step in details.get("steps") or []:
        if isinstance(step, dict) and step.get("dataset"):
            ds = str(step["dataset"]).strip()
            if ds and ds not in source_tables:
                source_tables.append(ds)
    lines = ["SELECT", ",\n".join(select_lines) if select_lines else "  *"]
    pop = str(q.get("population") or "").strip()
    if pop:
        joined = [t for t in source_tables if t != pop]
        suffix = f"  -- joins: {', '.join(joined)}" if joined else ""
        lines.append(f"FROM {pop}{suffix}")
    elif source_tables:
        lines.append(f"FROM {', '.join(source_tables)}")
    if q.get("where"):
        lines.append(f"WHERE {_format_logical_query_expr(q['where'], alias_by_qid)}")
    group_by = q.get("group_by")
    if isinstance(group_by, list) and group_by:
        lines.append(f"GROUP BY {', '.join(map(str, group_by))}")
    return "\n".join(lines)


def _extract_sql_code(sql_info: Any, details: Record | None = None) -> str:
    if isinstance(sql_info, str) and sql_info.strip():
        return sql_info.strip()
    if isinstance(sql_info, dict):
        stmt = sql_info.get("statement")
        if (
            isinstance(stmt, dict)
            and isinstance(stmt.get("query"), str)
            and stmt["query"].strip()
        ):
            return stmt["query"].strip()
        frag_stmts = sql_info.get("fragment_statements")
        if isinstance(frag_stmts, list):
            clean_queries = [
                str(f["query"]).strip()
                for f in frag_stmts
                if isinstance(f, dict)
                and isinstance(f.get("query"), str)
                and str(f["query"]).strip()
            ]
            if clean_queries:
                return "\n\n".join(clean_queries)
        direct = sql_info.get("query") or sql_info.get("sql")
        if isinstance(direct, str) and direct.strip():
            return direct.strip()
        model_q = sql_info.get("model_query")
        if isinstance(model_q, str) and model_q.strip():
            return model_q.strip()
        frags = sql_info.get("fragments")
        if isinstance(frags, list):
            queries = [
                str(f["query"]).strip()
                for f in frags
                if isinstance(f, dict)
                and isinstance(f.get("query"), str)
                and str(f["query"]).strip()
            ]
            if queries:
                return "\n\n".join(queries)
    return _synthesize_logical_sql(details)


def _format_assumptions(raw: Any) -> list[str]:
    if not raw:
        return []
    if isinstance(raw, list):
        out: list[str] = []
        for item in raw:
            if isinstance(item, str) and item.strip():
                out.append(item.strip())
            elif isinstance(item, dict):
                src = str(item.get("from") or "").strip()
                dst = str(item.get("to") or "").strip()
                desc = str(item.get("description") or item.get("text") or "").strip()
                if src and dst:
                    out.append(f"`{src}` → `{dst}`")
                elif desc:
                    out.append(desc)
                else:
                    out.append(json.dumps(item, ensure_ascii=False))
        return list(dict.fromkeys(out))
    if isinstance(raw, dict):
        return [f"`{k}`: {v}" for k, v in raw.items()]
    text = str(raw).strip()
    return [text] if text else []


def _execute_local_sql(database_name: str, sql_code: str) -> list[Record]:
    """Execute a verified read-only SQL query locally against *database_name*."""
    connector = _find_connector(database_name)
    df = connector.execute(sql_code)
    if df is None or df.empty:
        return []
    cols = [str(c) for c in df.columns]
    out_rows: list[Record] = []
    for raw_row in df.itertuples(index=False, name=None):
        rec: Record = {}
        for col, val in zip(cols, raw_row):
            if val is None or (isinstance(val, float) and math.isnan(val)):
                rec[col] = None
            elif hasattr(val, "item") and callable(val.item):
                rec[col] = val.item()
            elif isinstance(val, (str, int, float, bool)):
                rec[col] = val
            else:
                rec[col] = str(val)
        out_rows.append(rec)
    return out_rows


def query(
    question: str,
    *,
    model_id: str | None = None,
    target_db: str | None = None,
    emit: Callable[..., None] | None = None,
) -> Record:
    """Answer a natural-language BI question via /v1/bi/ask or /v1/bi/plan + local SQL."""
    resolved_db = target_db or ""
    resolved_model = model_id
    if not resolved_model:
        resolved = resolve_bytegenie_target(target_db)
        if not resolved:
            raise ValueError("No ByteGenie semantic model configured for this database")
        resolved_db, resolved_model = resolved
    elif not resolved_db:
        resolved = resolve_bytegenie_target(target_db)
        if resolved:
            resolved_db = resolved[0]

    thoughts_log: list[str] = []

    def record_entry(msg: str, stamp: str | None = None) -> None:
        clean = msg.strip()
        if not clean:
            return
        iso = stamp or datetime.now(timezone.utc).isoformat()
        formatted = f"[{iso}] {clean}"
        if not thoughts_log or thoughts_log[-1].split("] ", 1)[-1] != clean:
            thoughts_log.append(formatted)
        if emit is not None:
            _invoke_emit(emit, clean, iso)

    record_entry("Submitting question to ByteGenie semantic engine.")
    viz_enabled = True
    try:
        from auto_ontology.infra.feature_flags import is_flag_enabled

        viz_enabled = is_flag_enabled("visualization_enabled")
    except Exception:
        viz_enabled = True

    guidance = (
        str(preferences().get("presentation_guidance") or DEFAULT_PRESENTATION_GUIDANCE)
        .strip()[:2000]
        if viz_enabled
        else ""
    )
    exec_mode = os.getenv("BYTEGENIE_EXECUTION_MODE", "").strip()
    use_local_plan = is_public_demo_key() or resolved_model == STARTER_DEMO_MODEL_ID

    def _call_local_plan() -> Record:
        plan_payload: dict[str, Any] = {
            "model_id": resolved_model,
            "question": question,
            "sql_target": "superset",
            "allow_assumptions": True,
            "dashboard_mode": False,
            **({"presentation_guidance": guidance} if guidance else {}),
        }
        if exec_mode:
            plan_payload["execution_mode"] = exec_mode
        return call(
            "bi/plan?async=true",
            plan_payload,
            emit=record_entry,
            timeout_s=900.0,
        )

    if use_local_plan:
        result = _call_local_plan()
    else:
        ask_payload: dict[str, Any] = {
            "model_id": resolved_model,
            "question": question,
            "include_sql": True,
            "include_details": True,
            "allow_assumptions": True,
            "dashboard_mode": False,
            **({"presentation_guidance": guidance} if guidance else {}),
        }
        if exec_mode:
            ask_payload["execution_mode"] = exec_mode
        try:
            result = call(
                "bi/ask?async=true",
                ask_payload,
                emit=record_entry,
                timeout_s=900.0,
            )
        except httpx.HTTPStatusError as exc:
            body_text = exc.response.text if exc.response is not None else ""
            if exc.response is not None and exc.response.status_code == 403 and "local SQL" in body_text:
                use_local_plan = True
                result = _call_local_plan()
            else:
                raise
    status = result.get("status")
    details = result.get("details") if isinstance(result.get("details"), dict) else {}
    interpretation = str(result.get("interpretation") or "").strip()
    assumptions_list = _format_assumptions(
        result.get("assumptions") or details.get("assumptions")
    )

    if status == "needs_clarification":
        questions = [
            str(q).strip() for q in (result.get("questions") or []) if str(q).strip()
        ]
        parts = []
        if questions:
            parts.append("\n".join(questions))
        elif interpretation:
            parts.append(interpretation)
        else:
            parts.append("Please clarify the metric, time period, or filter.")
        if assumptions_list:
            parts.append(
                "**Assumptions considered:**\n"
                + "\n".join(f"- {a}" for a in assumptions_list)
            )
        out_clarify: Record = {"response": "\n\n".join(parts)}
        if thoughts_log:
            out_clarify["thoughts"] = "\n".join(thoughts_log)
        return out_clarify

    sql_code = _extract_sql_code(result.get("sql"), details)

    explanation = result.get("natural_language_explanation") or {}
    summary = (
        str(explanation.get("summary") or "").strip()
        if isinstance(explanation, dict)
        else str(explanation or "").strip()
    )
    answers = result.get("answers") or []
    rendered_parts: list[str] = []
    table_rows: list[Record] | None = None
    for ans in answers:
        if isinstance(ans, dict):
            text_part, rows = _format_answer_item(ans)
            if text_part:
                rendered_parts.append(text_part)
            if rows is not None and table_rows is None:
                table_rows = rows
        else:
            rendered_parts.append(str(ans))

    if use_local_plan and status == "ready" and sql_code and table_rows is None and resolved_db:
        record_entry(f"Executing verified SQL locally against {resolved_db}.")
        table_rows = _execute_local_sql(resolved_db, sql_code)
        if not table_rows:
            rendered_parts.append("No matching rows.")

    body_lines: list[str] = []
    if interpretation:
        body_lines.append(interpretation)
    if summary and summary.casefold() != interpretation.casefold():
        body_lines.append(summary)
    if status and status not in ("solved", "ready"):
        report = str(details.get("report") or "").strip()
        missing = result.get("missing_facts") or []
        if report:
            body_lines.append(report)
        elif not body_lines:
            body_lines.append(f"Query status — {status}")
        if isinstance(missing, list) and missing:
            body_lines.append(
                "**Missing inputs:** " + ", ".join(str(m) for m in missing[:8])
            )
    if rendered_parts:
        joined_ans = "\n\n".join(rendered_parts)
        if joined_ans == "No matching rows.":
            body_lines.append(joined_ans)
        else:
            body_lines.append(f"**Answer:** {joined_ans}")
    if assumptions_list:
        body_lines.append(
            "**Assumptions applied:**\n"
            + "\n".join(f"- {a}" for a in assumptions_list)
        )
    response_text = "\n\n".join(body_lines) or f"Query status — {status or 'unknown'}"
    out: Record = {"response": response_text, "sql_code": sql_code}
    if thoughts_log:
        out["thoughts"] = "\n".join(thoughts_log)
    if table_rows is not None:
        out["sql_response_from_db"] = [json.dumps(table_rows, ensure_ascii=False)]
    raw_chart_specs = result.get("chart_specs")
    if isinstance(raw_chart_specs, list) and raw_chart_specs:
        out["chart_specs"] = raw_chart_specs
    return out


@functools.lru_cache(maxsize=32)
def _fetch_bytegenie_model_cached(model_id: str) -> Record:
    return call(f"semantic-models/{quote(model_id.strip(), safe='')}")


def build_bytegenie_prompt_context(database_name: str | None) -> str:
    """Build an authoritative ByteGenie semantic-model prompt block for local Native SQL runs."""
    resolved = resolve_bytegenie_target(database_name)
    if not resolved:
        return ""
    db_name, model_id = resolved
    cfg = fetch_database_semantic_config(db_name)
    if not cfg:
        return ""
    try:
        meta_by_alias = _catalog_table_meta(db_name)
    except Exception:
        meta_by_alias = {}
    alias_keys = set(meta_by_alias)

    def sql_table(alias: str | None) -> str:
        if not alias or alias not in meta_by_alias:
            return str(alias or "")
        m = meta_by_alias[alias]
        sc = str(m.get("schema_name") or "").strip()
        tn = str(m.get("table_name") or "").strip()
        return f"{sc}.{tn}" if sc else tn

    discovered: Record = {}
    if configured() and model_id:
        try:
            discovered = _fetch_bytegenie_model_cached(model_id)
        except Exception:
            logger.warning(
                "Could not fetch ByteGenie model %s for prompt context; using stored calculations",
                model_id,
                exc_info=True,
            )

    lines: list[str] = [
        f"AUTHORITATIVE BYTEGENIE SEMANTIC MODEL FOR DATABASE {db_name} (model {model_id}):",
        "Use the verified entity keys, cross-system join paths, and formal metric/rule definitions below when writing SQL.",
    ]

    entity_lines: list[str] = []
    for tbl in discovered.get("tables") or []:
        alias = _match_alias_key(tbl.get("name"), alias_keys, meta_by_alias)
        if not alias:
            continue
        pk = tbl.get("primary_key") or (tbl.get("key_resolution") or {}).get(
            "primary_key"
        )
        grain = str(
            (tbl.get("key_resolution") or {}).get("grain")
            or tbl.get("description")
            or ""
        ).strip()
        pk_str = f" [PK: {', '.join(map(str, pk))}]" if pk else ""
        grain_str = f" — {grain}" if grain else ""
        entity_lines.append(f"- {sql_table(alias)}{pk_str}{grain_str}")
    if entity_lines:
        lines.append("\nEntities & Primary Keys:\n" + "\n".join(entity_lines))

    join_lines: list[str] = []
    for rel in discovered.get("relationships") or []:
        if rel.get("isActive") is False:
            continue
        la = _match_alias_key(rel.get("fromTable"), alias_keys, meta_by_alias)
        ra = _match_alias_key(rel.get("toTable"), alias_keys, meta_by_alias)
        lc = str(rel.get("fromColumn") or "").strip()
        rc = str(rel.get("toColumn") or "").strip()
        if la and ra and lc and rc:
            card = str(rel.get("cardinality") or "").strip()
            card_str = f" ({card})" if card else ""
            join_lines.append(
                f"- {sql_table(la)}.{quote_name(lc)} = {sql_table(ra)}.{quote_name(rc)}{card_str}"
            )
    if join_lines:
        lines.append("\nVerified Cross-System Joins:\n" + "\n".join(join_lines))

    calcs = fetch_database_calculations(str(cfg["id"]))
    tid_to_sql = {
        str(m["table_id"]): sql_table(alias) for alias, m in meta_by_alias.items()
    }
    calc_lines: list[str] = []
    for c in calcs:
        owner = tid_to_sql.get(str(c.get("table_id") or ""), "")
        prefix = f"{owner}." if owner else ""
        formula = str(c.get("formula") or "").strip()
        desc = str(c.get("description") or "").strip()
        grain = str(c.get("grain") or "").strip()
        extras = " | ".join(
            part
            for part in (
                f"grain: {grain}" if grain else "",
                desc,
            )
            if part
        )
        suffix = f" ({extras})" if extras else ""
        calc_lines.append(
            f"- [{c.get('kind', 'metric')}] {prefix}{c['name']}"
            + (f" = {formula}" if formula else "")
            + suffix
        )
    if calc_lines:
        lines.append(
            "\nFormal Metrics, Calculated Columns & Constraints:\n"
            + "\n".join(calc_lines)
        )

    rules = str(cfg.get("business_rules") or "").strip()
    if rules:
        lines.append("\nDomain Business Rules:\n" + rules)

    return "\n".join(lines)


def _stream_bytegenie_query(
    question: str,
    *,
    model_id: str,
    target_db: str,
    label_prefix: str = "",
) -> Iterator[tuple[str, Any]]:
    """Run ``query()`` in a helper thread and yield ``('step', event)`` then ``('done', result_or_exc)``."""
    q: "queue.Queue[tuple[str, Any]]" = queue.Queue()
    step_seq = 0

    def on_log(msg: str, stamp: str | None = None) -> None:
        nonlocal step_seq
        step_seq += 1
        label = f"{label_prefix}{msg}" if label_prefix else msg
        q.put(
            (
                "step",
                {
                    "type": "step",
                    "node": f"bytegenie_{step_seq}",
                    "label": label,
                    "phase": "start",
                    "timestamp": stamp or datetime.now(timezone.utc).isoformat(),
                },
            )
        )

    def runner() -> None:
        try:
            if not model_id:
                raise ValueError("No ByteGenie model configured")
            ans = query(
                question,
                model_id=model_id,
                target_db=target_db,
                emit=on_log,
            )
            q.put(("done", ans))
        except BaseException as exc:  # noqa: BLE001
            q.put(("error", exc))

    t = threading.Thread(target=runner, daemon=True)
    t.start()
    while True:
        try:
            kind, payload = q.get(timeout=0.25)
        except queue.Empty:
            if not t.is_alive():
                yield (
                    "error",
                    RuntimeError("ByteGenie query worker exited unexpectedly"),
                )
                return
            continue
        if kind == "step":
            yield ("step", payload)
        else:
            yield (kind, payload)
            return


def chat_events(
    engine: str,
    question: str,
    native: Callable[[], Iterator[Record]],
    *,
    target_db: str | None = None,
    bytegenie_db: str | None = None,
) -> Iterator[Record]:
    """Stream SSE chat events for 'native', 'native_bytegenie', 'bytegenie', or side-by-side 'compare'."""
    if engine in ("native", "native_bytegenie"):
        yield from native()
        return

    resolved = resolve_bytegenie_target(target_db, bytegenie_db)
    bg_db_name, bg_model_id = resolved if resolved else ("", "")

    start = time.monotonic()
    answer: Record = {"response": "ByteGenie query failed."}
    prefix = "ByteGenie: " if engine == "compare" else ""
    failed_exc: BaseException | None = None
    for kind, payload in _stream_bytegenie_query(
        question,
        model_id=bg_model_id,
        target_db=bg_db_name,
        label_prefix=prefix,
    ):
        if kind == "step":
            yield payload
        elif kind == "done":
            answer = payload
        elif kind == "error":
            failed_exc = payload
    duration = time.monotonic() - start

    if failed_exc is not None:
        logger.warning("ByteGenie query failed", exc_info=True)
        detail = str(failed_exc).strip() if isinstance(failed_exc, ValueError) else ""
        msg = (
            f"ByteGenie query failed: {detail}"
            if detail and not detail.lower().startswith("bytegenie")
            else (detail or "ByteGenie query failed.")
        )
        if engine == "bytegenie":
            yield {"type": "error", "message": msg}
            return
        answer = {"response": msg}

    if engine == "compare":
        start = time.monotonic()
        first: Record = {"response": "Native query failed."}
        try:
            for event in native():
                if event.get("type") == "result":
                    first = event["answer"]
                elif event.get("type") == "step":
                    yield event
        except Exception:
            logger.warning("Native query failed during compare", exc_info=True)
            first = {"response": "Native query failed."}

        def section(name: str, item: Record, seconds: float) -> str:
            text = f"**{name} · {seconds:.2f}s**\n\n{item.get('response', '')}"
            if item.get("sql_code"):
                text += "\n\n```sql\n" + str(item["sql_code"]) + "\n```"
            return text

        answer = {
            "response": section("Native", first, time.monotonic() - start)
            + "\n\n---\n\n"
            + section("ByteGenie", answer, duration),
            "sql_code": answer.get("sql_code") or first.get("sql_code") or "",
        }
    yield {
        "type": "result",
        "answer": answer,
        "target_db": bg_db_name or target_db or "",
    }


def table_aliases(tables: list[Record]) -> dict[str, str]:
    """Deterministic file/entity aliases for catalog tables (no dots)."""
    aliases: dict[str, str] = {}
    used: set[str] = set()
    unique_table_names = len({t["name"].casefold() for t in tables}) == len(tables)
    for table in sorted(tables, key=lambda row: str(row["id"])):
        raw = (
            table["name"]
            if unique_table_names
            else "__".join(filter(None, [table.get("schema_name"), table["name"]]))
        )
        base = re.sub(r"[^A-Za-z0-9_]+", "_", raw).strip("_") or "table"
        alias = base
        index = 1
        while alias.casefold() in used:
            index += 1
            alias = f"{base}_{index}"
        aliases[str(table["id"])] = alias
        used.add(alias.casefold())
    return aliases


def quote_name(name: str) -> str:
    return '"' + name.replace('"', '""') + '"'


def arithmetic(expr: Record, columns: set[str]) -> str:
    """Draft SQL for unambiguous row-local arithmetic."""
    kind = expr.get("kind")
    if (
        kind == "field_ref"
        and expr.get("field") in columns
        and not expr.get("origin")
        and expr.get("source") in (None, "", "r")
    ):
        return quote_name(str(expr["field"]))
    value = expr.get("value")
    if kind == "literal" and type(value) in (float, int) and math.isfinite(value):
        return str(value)
    if kind == "binary" and expr.get("operator") in ("+", "-", "*"):
        return (
            f"({arithmetic(expr['left'], columns)} "
            f"{expr['operator']} "
            f"{arithmetic(expr['right'], columns)})"
        )
    raise ValueError("Expression requires manual review")


def _render_ir(
    node: Any,
    refs: list[tuple[str | None, str]],
    domain: str | None = None,
    math_mode: bool = False,
) -> str:
    """Render public expression IR to human formula or KaTeX math without leaking rows."""
    if not isinstance(node, dict):
        return ""
    k = node.get("kind")
    table = node.get("domain") or domain

    def render(child: Any) -> str:
        return _render_ir(child, refs, table, math_mode)

    def args(items: list[Any]) -> str:
        return ", ".join(render(i) for i in items)

    if k == "literal":
        val = node.get("value")
        return repr(val) if isinstance(val, (str, float, int, bool)) else "NULL"
    if k in ("field_ref", "variable", "indexed_variable", "required_output"):
        name = str(node.get("field") or node.get("name") or "")
        source = node.get("source")
        if source in (None, "r", "row"):
            source = table
        refs.append((str(source) if source else None, name))
        if math_mode and re.fullmatch(r"[a-zA-Z0-9_.]+", name) and not node.get("keys"):
            return r"\mathrm{" + name.replace("_", r"\_") + "}"
        suffix = "[" + args(node["keys"]) + "]" if node.get("keys") else ""
        return (f"{source}." if source else "") + name + suffix
    if k == "binary":
        left, right, op = (
            render(node["left"]),
            render(node["right"]),
            str(node["operator"]),
        )
        if math_mode:
            if op == "/":
                return r"\frac{" + left + "}{" + right + "}"
            op = {
                "*": r"\cdot",
                "==": "=",
                "<=": r"\le",
                ">=": r"\ge",
                "!=": r"\ne",
            }.get(op, op)
        return f"({left} {op} {right})"
    if k == "unary":
        return f"{node['operator']}({render(node['operand'])})"
    if k == "function":
        return f"{node['name']}({args(node.get('args', []))})"
    if k == "if_then_else":
        return (
            "IF("
            + args([node["condition"], node["then_expr"], node["else_expr"]])
            + ")"
        )
    if k in ("aggregate", "forall_group", "forall_row"):
        val_str = render(node.get("value_expr") or node.get("body"))
        formula = f"{str(node.get('function', k)).upper()}({val_str})"
        if node.get("predicate"):
            formula += " WHERE " + render(node["predicate"])
        if node.get("group_by"):
            formula += " BY " + ", ".join(map(str, node["group_by"]))
            refs.extend((table, str(col)) for col in node["group_by"])
        return formula
    if k == "lookup":
        target = str(node["table"])
        fields = [str(f) for f in node.get("key_fields", [])]
        refs.extend((target, col) for col in [*fields, str(node["value_field"])])
        return (
            f"LOOKUP({target}.{node['value_field']}, "
            f"{', '.join(fields)} = {args(node.get('key_values') or [])})"
        )
    return ""


def _escape_latex_text(raw: str) -> str:
    out = raw.replace("\\", r"\textbackslash{}")
    out = re.sub(r"([#$%&_{}])", r"\\\1", out)
    out = out.replace("~", r"\textasciitilde{}").replace("^", r"\textasciicircum{}")
    return out


def _escape_math_ident(raw: str) -> str:
    return re.sub(r"([#$%&_{}])", r"\\\1", raw)


_FORMULA_TOKEN_RE = re.compile(
    r"""
    (?P<ws>\s+)
    | (?P<str>'(?:''|\\.|[^'\\])*')
    | (?P<qident>"(?:""|[^"])*")
    | (?P<num>\d+(?:\.\d+)?)
    | (?P<op2><=|>=|!=|<>|==)
    | (?P<punct>[(),\[\]])
    | (?P<op1>[+\-*/=<>])
    | (?P<ident>[A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)*)
    """,
    re.VERBOSE,
)


def _tokenize_formula(formula: str) -> list[tuple[str, str]] | None:
    tokens: list[tuple[str, str]] = []
    pos = 0
    while pos < len(formula):
        m = _FORMULA_TOKEN_RE.match(formula, pos)
        if not m:
            return None
        pos = m.end()
        kind = m.lastgroup or ""
        val = m.group()
        if kind == "ws":
            continue
        if kind == "str":
            inner = val[1:-1].replace("''", "'")
            inner = re.sub(r"\\(.)", r"\1", inner)
            tokens.append(("str", inner))
        elif kind == "qident":
            tokens.append(("qident", val[1:-1].replace('""', '"')))
        elif kind in ("op2", "op1"):
            tokens.append(("op", val))
        else:
            tokens.append((kind, val))
    return tokens


class _FormulaAstParser:
    def __init__(self, tokens: list[tuple[str, str]]) -> None:
        self.tokens = tokens
        self.pos = 0

    def peek(self, offset: int = 0) -> tuple[str, str] | None:
        idx = self.pos + offset
        return self.tokens[idx] if 0 <= idx < len(self.tokens) else None

    def next_tok(self) -> tuple[str, str] | None:
        tok = self.peek()
        if tok is not None:
            self.pos += 1
        return tok

    def match_kw(self, kw: str, offset: int = 0) -> bool:
        tok = self.peek(offset)
        return bool(tok and tok[0] == "ident" and tok[1].upper() == kw.upper())

    def consume_kw(self, kw: str) -> bool:
        if self.match_kw(kw):
            self.pos += 1
            return True
        return False

    def match_punct(self, p: str) -> bool:
        tok = self.peek()
        return bool(tok and tok[0] == "punct" and tok[1] == p)

    def consume_punct(self, p: str) -> bool:
        if self.match_punct(p):
            self.pos += 1
            return True
        return False

    def parse(self) -> Record | None:
        if not self.tokens:
            return None
        root = self._parse_implication()
        if root is None or self.pos != len(self.tokens):
            return None
        return root

    def _parse_implication(self) -> Record | None:
        nxt = self.peek(1)
        if self.match_kw("IF") and not (nxt and nxt == ("punct", "(")):
            self.pos += 1
            cond = self._parse_or()
            if cond is None or not self.consume_kw("THEN"):
                return None
            then_expr = self._parse_implication()
            if then_expr is None:
                return None
            if self.consume_kw("ELSE"):
                else_expr = self._parse_implication()
                if else_expr is None:
                    return None
                return _build_cases_node([(cond, then_expr)], else_expr)
            return {"kind": "implication", "cond": cond, "body": then_expr}
        return self._parse_or()

    def _parse_or(self) -> Record | None:
        left = self._parse_and()
        if left is None:
            return None
        while self.consume_kw("OR"):
            right = self._parse_and()
            if right is None:
                return None
            left = {"kind": "binary", "op": "or", "left": left, "right": right}
        return left

    def _parse_and(self) -> Record | None:
        left = self._parse_not()
        if left is None:
            return None
        while self.consume_kw("AND"):
            right = self._parse_not()
            if right is None:
                return None
            left = {"kind": "binary", "op": "and", "left": left, "right": right}
        return left

    def _parse_not(self) -> Record | None:
        nxt = self.peek(1)
        if self.match_kw("NOT") and not (nxt and nxt == ("punct", "(")):
            self.pos += 1
            sub = self._parse_not()
            return {"kind": "unary", "op": "not", "expr": sub} if sub else None
        return self._parse_comparison()

    def _parse_comparison(self) -> Record | None:
        left = self._parse_additive()
        if left is None:
            return None
        if self.consume_kw("IS"):
            neg = self.consume_kw("NOT")
            if not self.consume_kw("NULL"):
                return None
            return {
                "kind": "binary",
                "op": "!=" if neg else "=",
                "left": left,
                "right": {"kind": "const", "latex": r"\mathrm{NULL}", "len": 4},
            }
        neg_in = self.match_kw("NOT") and (
            self.match_kw("IN", 1) or self.match_kw("BETWEEN", 1)
        )
        if neg_in:
            self.pos += 1
        if self.consume_kw("IN"):
            if not self.consume_punct("("):
                return None
            vals: list[Record] = []
            if not self.match_punct(")"):
                while True:
                    v = self._parse_or()
                    if v is None:
                        return None
                    vals.append(v)
                    if not self.consume_punct(","):
                        break
            if not self.consume_punct(")") or not vals:
                return None
            return {"kind": "in_list", "expr": left, "values": vals, "negated": neg_in}
        if self.consume_kw("BETWEEN"):
            low = self._parse_additive()
            if low is None or not self.consume_kw("AND"):
                return None
            high = self._parse_additive()
            if high is None:
                return None
            node: Record = {"kind": "between", "expr": left, "low": low, "high": high}
            return {"kind": "unary", "op": "not", "expr": node} if neg_in else node
        tok = self.peek()
        if tok and tok[0] == "op" and tok[1] in ("=", "==", "!=", "<>", "<", "<=", ">", ">="):
            self.pos += 1
            right = self._parse_additive()
            if right is None:
                return None
            op = "=" if tok[1] == "==" else ("!=" if tok[1] == "<>" else tok[1])
            return {"kind": "binary", "op": op, "left": left, "right": right}
        return left

    def _parse_additive(self) -> Record | None:
        left = self._parse_multiplicative()
        if left is None:
            return None
        while True:
            tok = self.peek()
            if tok and tok[0] == "op" and tok[1] in ("+", "-"):
                self.pos += 1
                right = self._parse_multiplicative()
                if right is None:
                    return None
                left = {"kind": "binary", "op": tok[1], "left": left, "right": right}
            else:
                break
        return left

    def _parse_multiplicative(self) -> Record | None:
        left = self._parse_unary()
        if left is None:
            return None
        while True:
            tok = self.peek()
            if tok and tok[0] == "op" and tok[1] in ("*", "/"):
                self.pos += 1
                right = self._parse_unary()
                if right is None:
                    return None
                left = {"kind": "binary", "op": tok[1], "left": left, "right": right}
            else:
                break
        return left

    def _parse_unary(self) -> Record | None:
        tok = self.peek()
        if tok and tok[0] == "op" and tok[1] in ("-", "+"):
            self.pos += 1
            sub = self._parse_unary()
            if sub is None:
                return None
            return {"kind": "unary", "op": "-", "expr": sub} if tok[1] == "-" else sub
        return self._parse_primary()

    def _parse_case(self) -> Record | None:
        self.pos += 1  # CASE
        subject: Record | None = None
        if not self.match_kw("WHEN"):
            subject = self._parse_or()
            if subject is None:
                return None
        branches: list[tuple[Record, Record]] = []
        while self.consume_kw("WHEN"):
            raw_cond = self._parse_or()
            if raw_cond is None or not self.consume_kw("THEN"):
                return None
            val = self._parse_or()
            if val is None:
                return None
            cond = (
                {"kind": "binary", "op": "=", "left": subject, "right": raw_cond}
                if subject is not None
                else raw_cond
            )
            branches.append((cond, val))
        if not branches:
            return None
        else_val: Record | None = None
        if self.consume_kw("ELSE"):
            else_val = self._parse_or()
            if else_val is None:
                return None
        if not self.consume_kw("END"):
            return None
        return _build_cases_node(branches, else_val)

    def _parse_primary(self) -> Record | None:
        if self.match_kw("CASE"):
            return self._parse_case()
        if self.consume_punct("("):
            inner = self._parse_implication()
            if inner is None or not self.consume_punct(")"):
                return None
            return inner
        tok = self.peek()
        if tok is None:
            return None
        tkind, tval = tok
        if tkind == "num":
            self.pos += 1
            return {"kind": "num", "value": tval}
        if tkind == "str":
            self.pos += 1
            return {"kind": "str", "value": tval}
        if tkind in ("ident", "qident"):
            self.pos += 1
            upper = tval.upper()
            if tkind == "ident" and upper in ("TRUE", "FALSE", "NULL"):
                tex = r"\mathrm{NULL}" if upper == "NULL" else rf"\text{{{tval.lower()}}}"
                return {"kind": "const", "latex": tex, "len": len(tval)}
            if self.consume_punct("("):
                distinct = False
                args: list[Record] = []
                if self.peek() == ("op", "*") and self.peek(1) == ("punct", ")"):
                    self.pos += 1
                    args.append({"kind": "const", "latex": "*", "len": 1})
                elif not self.match_punct(")"):
                    if self.consume_kw("DISTINCT"):
                        distinct = True
                    while True:
                        arg = self._parse_implication()
                        if arg is None:
                            return None
                        args.append(arg)
                        if not self.consume_punct(","):
                            break
                if not self.consume_punct(")"):
                    return None
                if upper in ("IF", "IIF") and len(args) in (2, 3):
                    return _build_cases_node(
                        [(args[0], args[1])], args[2] if len(args) == 3 else None
                    )
                if upper == "NOT" and len(args) == 1:
                    return {"kind": "unary", "op": "not", "expr": args[0]}
                where_expr: Record | None = None
                if self.consume_kw("WHERE"):
                    where_expr = self._parse_or()
                    if where_expr is None:
                        return None
                group_by: list[Record] | None = None
                if self.consume_kw("BY"):
                    group_by = []
                    while True:
                        g = self._parse_primary()
                        if g is None:
                            return None
                        group_by.append(g)
                        if not self.consume_punct(","):
                            break
                return {
                    "kind": "call",
                    "name": tval,
                    "args": args,
                    "distinct": distinct,
                    "where": where_expr,
                    "group_by": group_by,
                }
            parts = [tval] if tkind == "qident" else tval.split(".")
            idx_args: list[Record] | None = None
            if self.consume_punct("["):
                idx_args = []
                if not self.match_punct("]"):
                    while True:
                        ix = self._parse_or()
                        if ix is None:
                            return None
                        idx_args.append(ix)
                        if not self.consume_punct(","):
                            break
                if not self.consume_punct("]"):
                    return None
            return {
                "kind": "ident",
                "raw": tval,
                "qualifiers": parts[:-1],
                "name": parts[-1],
                "index_args": idx_args,
            }
        return None


def _build_cases_node(
    branches: list[tuple[Record, Record]], else_val: Record | None
) -> Record:
    flat = list(branches)
    cur = else_val
    while cur is not None and cur.get("kind") == "cases":
        flat.extend(cur["branches"])
        cur = cur.get("else_val")
    return {"kind": "cases", "branches": flat, "else_val": cur}


def _flatten_binary(node: Record, op: str) -> list[Record]:
    if node.get("kind") == "binary" and node.get("op") == op:
        return _flatten_binary(node["left"], op) + _flatten_binary(node["right"], op)
    return [node]


def _normalize_formula_ast(node: Record) -> Record:
    k = node["kind"]
    if k == "unary":
        return {**node, "expr": _normalize_formula_ast(node["expr"])}
    if k == "in_list":
        return {
            **node,
            "expr": _normalize_formula_ast(node["expr"]),
            "values": [_normalize_formula_ast(v) for v in node["values"]],
        }
    if k == "between":
        return {
            "kind": "between",
            "expr": _normalize_formula_ast(node["expr"]),
            "low": _normalize_formula_ast(node["low"]),
            "high": _normalize_formula_ast(node["high"]),
        }
    if k == "call":
        return {
            **node,
            "args": [_normalize_formula_ast(a) for a in node["args"]],
            "where": _normalize_formula_ast(node["where"]) if node.get("where") else None,
            "group_by": [_normalize_formula_ast(g) for g in node["group_by"]]
            if node.get("group_by")
            else None,
        }
    if k == "cases":
        return {
            "kind": "cases",
            "branches": [
                (_normalize_formula_ast(c), _normalize_formula_ast(v))
                for c, v in node["branches"]
            ],
            "else_val": _normalize_formula_ast(node["else_val"])
            if node.get("else_val")
            else None,
        }
    if k == "implication":
        return {
            "kind": "implication",
            "cond": _normalize_formula_ast(node["cond"]),
            "body": _normalize_formula_ast(node["body"]),
        }
    if k == "binary":
        op = node["op"]
        if op in ("or", "and"):
            target_cmp = "=" if op == "or" else "!="
            terms = [_normalize_formula_ast(t) for t in _flatten_binary(node, op)]
            grouped: dict[str, list[Any]] = {}
            for idx, term in enumerate(terms):
                if (
                    term["kind"] == "binary"
                    and term["op"] == target_cmp
                    and term["left"]["kind"] == "ident"
                    and term["right"]["kind"] in ("str", "num", "const")
                ):
                    raw_key = term["left"]["raw"]
                    entry = grouped.get(raw_key)
                    if entry is None:
                        grouped[raw_key] = [idx, term["left"], [term["right"]], {idx}]
                    else:
                        entry[2].append(term["right"])
                        entry[3].add(idx)
            collapsed: list[Record] = []
            for idx, term in enumerate(terms):
                replaced = False
                for first_idx, ident_node, vals, idx_set in grouped.values():
                    if len(vals) >= 2 and idx in idx_set:
                        replaced = True
                        if idx == first_idx:
                            collapsed.append(
                                {
                                    "kind": "in_list",
                                    "expr": ident_node,
                                    "values": vals,
                                    "negated": op == "and",
                                }
                            )
                        break
                if not replaced:
                    collapsed.append(term)
            acc = collapsed[0]
            for right in collapsed[1:]:
                acc = {"kind": "binary", "op": op, "left": acc, "right": right}
            return acc
        return {
            "kind": "binary",
            "op": op,
            "left": _normalize_formula_ast(node["left"]),
            "right": _normalize_formula_ast(node["right"]),
        }
    return node


def _emit_formula_ast_latex(root: Record) -> str:
    sources_by_col: dict[str, set[str]] = defaultdict(set)

    def scan(n: Record) -> None:
        nk = n["kind"]
        if nk == "ident":
            if n["qualifiers"]:
                sources_by_col[n["name"].casefold()].add(
                    ".".join(n["qualifiers"]).casefold()
                )
            for ix in n.get("index_args") or []:
                scan(ix)
        elif nk == "unary":
            scan(n["expr"])
        elif nk == "binary":
            scan(n["left"])
            scan(n["right"])
        elif nk == "in_list":
            scan(n["expr"])
            for v in n["values"]:
                scan(v)
        elif nk == "between":
            scan(n["expr"])
            scan(n["low"])
            scan(n["high"])
        elif nk == "call":
            for a in n["args"]:
                scan(a)
            if n.get("where"):
                scan(n["where"])
            for g in n.get("group_by") or []:
                scan(g)
        elif nk == "cases":
            for c, v in n["branches"]:
                scan(c)
                scan(v)
            if n.get("else_val"):
                scan(n["else_val"])
        elif nk == "implication":
            scan(n["cond"])
            scan(n["body"])

    scan(root)
    ambiguous = {col for col, srcs in sources_by_col.items() if len(srcs) > 1}

    def has_tall(n: Record) -> bool:
        nk = n["kind"]
        if nk == "cases":
            return True
        if nk == "binary":
            return n["op"] == "/" or has_tall(n["left"]) or has_tall(n["right"])
        if nk == "unary":
            return has_tall(n["expr"])
        if nk == "call":
            return any(has_tall(a) for a in n["args"])
        return False

    def plain_len(n: Record) -> int:
        nk = n["kind"]
        if nk == "num":
            return len(n["value"])
        if nk == "str":
            return len(n["value"]) + 2
        if nk == "const":
            return int(n["len"])
        if nk == "ident":
            qual = (
                f"{n['qualifiers'][-1]}."
                if n["name"].casefold() in ambiguous and n["qualifiers"]
                else ""
            )
            return len(qual) + len(n["name"])
        if nk == "unary":
            return 2 + plain_len(n["expr"])
        if nk == "binary":
            return plain_len(n["left"]) + 3 + plain_len(n["right"])
        if nk == "in_list":
            return plain_len(n["expr"]) + 5 + sum(plain_len(v) + 2 for v in n["values"])
        if nk == "between":
            return plain_len(n["low"]) + plain_len(n["expr"]) + plain_len(n["high"]) + 6
        if nk == "call":
            base = len(n["name"]) + 2 + sum(plain_len(a) + 2 for a in n["args"])
            return base + (7 + plain_len(n["where"]) if n.get("where") else 0)
        if nk == "cases":
            total = sum(plain_len(c) + plain_len(v) + 8 for c, v in n["branches"])
            return total + (plain_len(n["else_val"]) + 10 if n.get("else_val") else 0)
        if nk == "implication":
            return plain_len(n["cond"]) + 4 + plain_len(n["body"])
        return 0

    def prec(n: Record) -> int:
        nk = n["kind"]
        if nk == "implication":
            return 0
        if nk == "binary":
            bop = n["op"]
            if bop == "or":
                return 1
            if bop == "and":
                return 2
            if bop in ("=", "!=", "<", "<=", ">", ">="):
                return 3
            if bop in ("+", "-"):
                return 4
            if bop == "*":
                return 5
            if bop == "/":
                return 7
            return 3
        if nk in ("in_list", "between"):
            return 3
        if nk == "unary":
            return 6
        return 7

    op_map = {
        "or": r"\lor",
        "and": r"\land",
        "=": "=",
        "!=": r"\ne",
        "<": "<",
        "<=": r"\le",
        ">": ">",
        ">=": r"\ge",
        "+": "+",
        "-": "-",
        "*": r"\cdot",
        "/": "/",
    }

    def wrap(tex: str, inner: Record) -> str:
        return rf"\left({tex}\right)" if has_tall(inner) else f"({tex})"

    def render_child(child: Record, parent_prec: int, right_of_sub: bool = False) -> str:
        cp = prec(child)
        tex = render(child, False)
        if cp < parent_prec:
            return wrap(tex, child)
        if right_of_sub and cp == parent_prec and child["kind"] == "binary":
            return wrap(tex, child)
        return tex

    def flatten_additive(n: Record) -> list[tuple[str, Record]]:
        if n["kind"] == "binary" and n["op"] in ("+", "-"):
            return flatten_additive(n["left"]) + [(n["op"], n["right"])]
        return [("", n)]

    def render(n: Record, top: bool) -> str:
        nk = n["kind"]
        if nk == "num":
            return str(n["value"])
        if nk == "str":
            return rf"\text{{‘{_escape_latex_text(n['value'])}’}}"
        if nk == "const":
            return str(n["latex"])
        if nk == "ident":
            qual = (
                f"{n['qualifiers'][-1]}."
                if n["name"].casefold() in ambiguous and n["qualifiers"]
                else ""
            )
            tex = rf"\mathrm{{{_escape_math_ident(qual + n['name'])}}}"
            if n.get("index_args"):
                ix_tex = ", ".join(render(a, False) for a in n["index_args"])
                tex += rf"\left[{ix_tex}\right]"
            return tex
        if nk == "unary":
            inner = render_child(n["expr"], 6)
            return rf"\neg {inner}" if n["op"] == "not" else f"-{inner}"
        if nk == "in_list":
            lhs = render_child(n["expr"], 3)
            sym = r"\notin" if n.get("negated") else r"\in"
            vals = r",\, ".join(render(v, False) for v in n["values"])
            return rf"{lhs} {sym} \left\{{{vals}\right\}}"
        if nk == "between":
            return (
                f"{render_child(n['low'], 3)} \\le "
                f"{render_child(n['expr'], 3)} \\le "
                f"{render_child(n['high'], 3)}"
            )
        if nk == "call":
            fn = rf"\operatorname{{{_escape_math_ident(n['name'].upper())}}}"
            prefix = r"\mathrm{DISTINCT}\; " if n.get("distinct") else ""
            args_tex = ", ".join(render(a, False) for a in n["args"])
            core = (
                rf"{fn}\!\left({prefix}{args_tex}\right)"
                if any(has_tall(a) for a in n["args"])
                else f"{fn}({prefix}{args_tex})"
            )
            if n.get("where"):
                core += rf" \;\text{{where}}\; {render(n['where'], False)}"
            if n.get("group_by"):
                gb = ", ".join(render(g, False) for g in n["group_by"])
                core += rf" \;\text{{by}}\; {gb}"
            return core
        if nk == "cases":
            rows = [
                rf"{render(v, False)}, & \text{{if }} {render(c, False)}"
                for c, v in n["branches"]
            ]
            if n.get("else_val") is not None:
                rows.append(rf"{render(n['else_val'], False)}, & \text{{otherwise}}")
            body_rows = " \\\\\n".join(rows)
            return f"\\begin{{cases}}\n{body_rows}\n\\end{{cases}}"
        if nk == "implication":
            c_tex = render(n["cond"], False)
            b_tex = render(n["body"], False)
            if top and plain_len(n) > 52:
                return (
                    f"\\begin{{aligned}}\n"
                    f"&\\text{{if }} {c_tex} \\\\\n"
                    f"&\\implies\\; {b_tex}\n"
                    f"\\end{{aligned}}"
                )
            return rf"{c_tex} \implies {b_tex}"
        if nk == "binary":
            op = n["op"]
            if top and op in ("or", "and"):
                chain = _flatten_binary(n, op)
                if len(chain) >= 2 and (plain_len(n) > 46 or len(chain) >= 3):
                    p = prec(n)
                    sym = op_map[op]
                    lines = [
                        f"&{render_child(t, p)}"
                        if i == 0
                        else f"{sym}\\; &{render_child(t, p)}"
                        for i, t in enumerate(chain)
                    ]
                    joined = " \\\\\n".join(lines)
                    return f"\\begin{{aligned}}\n{joined}\n\\end{{aligned}}"
            if top and op in ("+", "-"):
                terms = flatten_additive(n)
                if len(terms) >= 2 and plain_len(n) > 70:
                    lines = [
                        f"&{render_child(t, 4)}"
                        if i == 0
                        else f"{sgn}\\; &{render_child(t, 4, right_of_sub=(sgn == '-'))}"
                        for i, (sgn, t) in enumerate(terms)
                    ]
                    joined = " \\\\\n".join(lines)
                    return f"\\begin{{aligned}}\n{joined}\n\\end{{aligned}}"
            if op == "/":
                return rf"\frac{{{render(n['left'], False)}}}{{{render(n['right'], False)}}}"
            p = prec(n)
            lhs = render_child(n["left"], p)
            rhs = render_child(n["right"], p, right_of_sub=(op == "-"))
            return f"{lhs} {op_map.get(op, op)} {rhs}"
        return ""

    return render(root, True)


def _formula_to_latex(formula: str) -> str:
    """Produce precedence-aware KaTeX with piecewise cases and aligned predicates."""
    if not formula or not formula.strip():
        return ""
    tokens = _tokenize_formula(formula.strip())
    if tokens:
        ast = _FormulaAstParser(tokens).parse()
        if ast is not None:
            return _emit_formula_ast_latex(_normalize_formula_ast(ast))
    tex = re.sub(
        r"(?<!\\)\b([A-Za-z_][A-Za-z0-9_.]*)\b(?!\s*\()",
        lambda m: r"\mathrm{" + m.group(1).replace("_", r"\_") + "}",
        formula,
    )
    tex = tex.replace("==", "=").replace("!=", r"\ne ")
    tex = tex.replace("<=", r"\le ").replace(">=", r"\ge ")
    return tex


def _match_alias_key(
    raw: Any,
    alias_keys: set[str],
    meta_by_alias: dict[str, Record] | None = None,
) -> str | None:
    if not raw:
        return None
    s_raw = str(raw).strip().removesuffix(".csv")
    if s_raw in alias_keys:
        return s_raw
    low = s_raw.casefold()
    norm = re.sub(r"[^a-z0-9]+", "_", low).strip("_")
    for cand in alias_keys:
        if (
            cand.casefold() == low
            or re.sub(r"[^a-z0-9]+", "_", cand.casefold()).strip("_") == norm
        ):
            return cand
    if meta_by_alias:
        for cand, m in meta_by_alias.items():
            sc = str(m.get("schema_name") or "").strip()
            tn = str(m.get("table_name") or "").strip()
            variants = {
                f"{sc}_{tn}".casefold(),
                f"{sc}.{tn}".casefold(),
                f"{sc}__{tn}".casefold(),
            }
            if low in variants:
                return cand
        bare_matches = [
            cand
            for cand, m in meta_by_alias.items()
            if str(m.get("table_name") or "").casefold() == low
        ]
        if len(bare_matches) == 1:
            return bare_matches[0]
    else:
        suffix_matches = [
            cand
            for cand in alias_keys
            if cand.casefold().endswith(f"__{low}")
            or cand.casefold().endswith(f"_{low}")
        ]
        if len(suffix_matches) == 1:
            return suffix_matches[0]
    return None


def extract_calculations(
    result: Record,
    alias_to_table_id: dict[str, str],
    known_columns: dict[str, set[str]],
    meta_by_alias: dict[str, Record] | None = None,
) -> list[Record]:
    """Normalize /v1 calculations, measures, and rules into semantic_calculation rows."""
    known_deps: dict[str, list[Record]] = defaultdict(list)
    for alias, cols in known_columns.items():
        for col in cols:
            known_deps[col].append({"entity": alias, "name": col, "kind": "column"})

    alias_keys = set(alias_to_table_id)

    def resolve_alias(raw: Any) -> str | None:
        return _match_alias_key(raw, alias_keys, meta_by_alias)

    raw_entries: list[tuple[str | None, str, Record]] = []
    for tbl in result.get("tables") or []:
        t_alias = resolve_alias(tbl.get("name"))
        for key, kind in (
            ("calculated_columns", "calculated_column"),
            ("measures", "metric"),
        ):
            for item in tbl.get(key) or []:
                actual_kind = "constraint" if item.get("isValidationMeasure") else kind
                raw_entries.append((t_alias, actual_kind, item))
    for item in result.get("calculations") or []:
        raw_entries.append(
            (
                resolve_alias(item.get("table") or item.get("entity")),
                str(item.get("kind") or "constraint"),
                item,
            )
        )

    deduped: dict[tuple[str | None, str, str], Record] = {}
    for idx, (entity, kind, item) in enumerate(raw_entries):
        meta = item.get("metadata") or {}
        name = str(
            item.get("name")
            or item.get("target")
            or item.get("displayName")
            or item.get("ruleId")
            or meta.get("rule_id")
            or f"Rule {idx + 1}"
        )
        if entity:
            known_deps[name].append({"entity": entity, "name": name, "kind": kind})
        key = (entity, kind, name)
        existing = deduped.get(key)
        if existing is None:
            deduped[key] = dict(item)
        else:
            for k, v in item.items():
                if v not in (None, "", [], {}):
                    existing[k] = v

    output: list[Record] = []
    for (entity, kind, name), item in deduped.items():
        meta = item.get("metadata") or {}
        refs: list[tuple[str | None, str]] = []
        expr = item.get("expression")
        rendered = _render_ir(item.get("expr_ir") or expr, refs)
        if item.get("condition"):
            rendered = "IF " + _render_ir(item["condition"], refs) + " THEN " + rendered
        formula = str(
            item.get("formula")
            or (expr if isinstance(expr, str) else "")
            or item.get("dax")
            or item.get("sqlExpression")
            or item.get("sql_expression")
            or rendered
            or ""
        )
        for ref in item.get("dependencies") or []:
            if isinstance(ref, dict):
                refs.append(
                    (
                        ref.get("entity") or ref.get("table"),
                        str(ref.get("column") or ref.get("name") or ""),
                    )
                )
            elif isinstance(ref, str):
                refs.append((None, ref))
        if not refs and formula:
            cleaned = re.sub(r"""'[^']*'|"[^"]*" """, "", formula)
            for src_match, col_match in re.findall(
                r"(?:(\w+)\.)?\b(\w+)\b(?!\s*\()", cleaned
            ):
                refs.append((src_match or None, col_match))

        deps: list[Record] = []
        for src_raw, field_name in refs:
            if not field_name:
                continue
            if "." in field_name and not src_raw:
                src_raw, field_name = field_name.rsplit(".", 1)
            target = resolve_alias(src_raw)
            options = [
                d
                for d in known_deps.get(field_name, [])
                if (d["entity"], d["kind"], d["name"]) != (entity, kind, name)
            ]
            scoped = [d for d in options if d["entity"] == (target or entity)]
            if target or scoped:
                options = scoped
            if len(options) == 1 and options[0] not in deps:
                deps.append(options[0])

        structured_latex = _formula_to_latex(formula) if formula else ""
        latex = str(
            structured_latex
            or item.get("latex")
            or (
                _render_ir(item.get("expr_ir") or expr, [], math_mode=True)
                if rendered and not item.get("condition")
                else ""
            )
        )
        output.append(
            {
                "table_id": alias_to_table_id.get(entity) if entity else None,
                "name": name,
                "kind": kind
                if kind in ("metric", "calculated_column", "constraint")
                else "constraint",
                "formula": formula,
                "latex": latex,
                "description": str(
                    item.get("description")
                    or meta.get("rule_description")
                    or meta.get("description")
                    or ""
                ),
                "scope": str(item.get("scope") or meta.get("constraint_scope") or ""),
                "grain": str(
                    item.get("grain")
                    or ", ".join(item.get("groupBy") or meta.get("group_by") or [])
                ),
                "data_type": str(item.get("dataType") or item.get("data_type") or ""),
                "format": str(item.get("format") or item.get("formatString") or ""),
                "dependencies": deps,
                "certified": False,
            }
        )
    return output


def _pretty_label(raw: str) -> str:
    return re.sub(r"[_\s]+", " ", raw).strip().title() or raw


def _dataset_slug(database_name: str) -> str:
    slug = re.sub(r"[^A-Za-z0-9_-]+", "-", database_name.strip()).strip("-")
    return f"og-{slug or 'dataset'}"[:64]


def _find_connector(database_name: str) -> Any:
    from auto_ontology.connectors import get_connectors

    for conn in get_connectors():
        if getattr(conn, "database_name", "").casefold() == database_name.casefold():
            return conn
    raise ValueError(f"No active SQL connector found for database {database_name!r}")


def export_database_csvs(
    database_name: str,
    emit: Callable[[str], None] | None = None,
) -> tuple[dict[str, Record], list[Record]]:
    """Export all ingested tables of *database_name* as base64 CSV payloads for /v1/bi/datasets."""
    tables = fetch_table_column_names(database_name)
    if not tables:
        raise ValueError(f"Database {database_name!r} has no ingested catalog tables")
    connector = _find_connector(database_name)
    aliases = table_aliases(tables)
    meta_by_alias: dict[str, Record] = {}
    files_payload: list[Record] = []

    for tbl in sorted(tables, key=lambda r: aliases[str(r["id"])]):
        tid = str(tbl["id"])
        alias = aliases[tid]
        schema_name = tbl.get("schema_name")
        table_name = tbl["name"]
        context = fetch_table_context(tid)
        col_rows = context.get("columns") or []
        col_names = [str(c["name"]) for c in col_rows]
        if not col_names:
            continue
        if emit:
            emit(
                f"Exporting rows from {schema_name + '.' if schema_name else ''}{table_name}"
            )
        q_cols = ", ".join(
            qualified_name(c, dialect=connector.dialect) for c in col_names
        )
        q_table = qualified_name(schema_name, table_name, dialect=connector.dialect)
        df = connector.execute(f"SELECT {q_cols} FROM {q_table}")
        buf = io.StringIO()
        writer = csv.writer(buf, lineterminator="\n")
        writer.writerow(col_names)
        for row in df.itertuples(index=False, name=None):
            writer.writerow(
                [
                    "" if v is None or (isinstance(v, float) and math.isnan(v)) else v
                    for v in row
                ]
            )
        raw_bytes = buf.getvalue().encode("utf-8")
        files_payload.append(
            {
                "name": f"{alias}.csv",
                "content_base64": base64.b64encode(raw_bytes).decode("ascii"),
                "content_type": "text/csv",
            }
        )
        col_id_map = {str(c["name"]): str(c["id"]) for c in col_rows if c.get("id")}
        col_type_map = {
            str(c["name"]): str(c.get("data_type") or "text") for c in col_rows
        }
        meta_by_alias[alias] = {
            "table_id": tid,
            "schema_name": schema_name,
            "table_name": table_name,
            "columns": set(col_names),
            "column_ids": col_id_map,
            "column_types": col_type_map,
        }
    return meta_by_alias, files_payload


def _catalog_table_meta(database_name: str) -> dict[str, Record]:
    """Build alias -> catalog metadata map without reading warehouse rows (for registered datasets)."""
    tables = fetch_table_column_names(database_name)
    if not tables:
        raise ValueError(f"Database {database_name!r} has no ingested catalog tables")
    aliases = table_aliases(tables)
    col_rows = store().query_read(
        select(
            s.catalog_column.c.id,
            s.catalog_column.c.table_id,
            s.catalog_column.c.name,
            s.catalog_column.c.data_type,
        ).where(s.catalog_column.c.table_id.in_([str(t["id"]) for t in tables]))
    )
    by_table: dict[str, list[Record]] = defaultdict(list)
    for c in col_rows:
        by_table[str(c["table_id"])].append(dict(c))

    meta_by_alias: dict[str, Record] = {}
    for tbl in tables:
        tid = str(tbl["id"])
        alias = aliases[tid]
        t_cols = by_table[tid]
        meta_by_alias[alias] = {
            "table_id": tid,
            "schema_name": tbl.get("schema_name"),
            "table_name": tbl["name"],
            "columns": {str(c["name"]) for c in t_cols},
            "column_ids": {str(c["name"]): str(c["id"]) for c in t_cols},
            "column_types": {
                str(c["name"]): str(c.get("data_type") or "text") for c in t_cols
            },
        }
    return meta_by_alias


def apply_bytegenie_model_to_catalog(
    database_id: str,
    database_name: str,
    meta_by_alias: dict[str, Record],
    discovered: Record,
    *,
    emit: Callable[[str], None] | None = None,
) -> Record:
    """Populate *database_name*'s ontology tables from a /v1 ByteGenie semantic model."""
    alias_keys = set(meta_by_alias)

    def resolve_alias(raw: str) -> str | None:
        return _match_alias_key(raw, alias_keys, meta_by_alias)

    try:
        multi_db = len(fetch_all_database_semantic_configs()) > 1
    except Exception:
        multi_db = False

    embedder = build_semantic_embedder(database_name)
    terms_written = 0
    fks_written = 0

    for tbl in discovered.get("tables") or []:
        alias = resolve_alias(str(tbl.get("name") or ""))
        if not alias:
            continue
        t_meta = meta_by_alias[alias]
        tid = str(t_meta["table_id"])
        pk = [
            str(col)
            for col in (
                tbl.get("primary_key")
                or (tbl.get("key_resolution") or {}).get("primary_key")
                or []
            )
            if str(col) in t_meta["columns"]
        ]
        if pk:
            store().query_write(
                update(s.catalog_table).where(s.catalog_table.c.id == tid).values(pk=pk)
            )
        grain = str((tbl.get("key_resolution") or {}).get("grain") or "")
        desc = str(
            tbl.get("description") or grain or f"Entity for {t_meta['table_name']}"
        )
        base_label = _pretty_label(alias)
        term_name = f"{base_label} ({database_name})" if multi_db else base_label
        upserted = upsert_table_term(name=term_name, description=desc, table_id=tid)
        if not upserted:
            continue
        term_id, persisted_term_name = upserted
        terms_written += 1

        for col in tbl.get("columns") or []:
            cname = str(col.get("name") or "")
            if cname not in t_meta["columns"]:
                continue
            cdesc = str(col.get("description") or "").strip() or None
            dtype = str(
                t_meta["column_types"].get(cname) or col.get("dataType") or "text"
            )
            merge_column_attribute(
                term_name=persisted_term_name,
                table_id=tid,
                source_column=cname,
                attr_name=_pretty_label(cname),
                datatype=dtype,
                description=cdesc,
            )

        if embedder is not None:
            try:
                term_row, attr_rows = fetch_term_and_column_attributes_for_embedding(
                    term_id
                )
                if term_row:
                    embedder.embed_term(term_row, attr_rows)
            except Exception:
                logger.warning("Embedding skipped for table %s", tid, exc_info=True)

    # Map relationship decisions for rich rationale/containment evidence
    decisions_by_edge: dict[tuple[str, str, str, str], Record] = {}
    for tbl in discovered.get("tables") or []:
        for dec in (tbl.get("key_resolution") or {}).get(
            "relationship_decisions"
        ) or []:
            fa = resolve_alias(str(dec.get("from_table") or ""))
            ta = resolve_alias(str(dec.get("to_table") or ""))
            fc = str(dec.get("from_column") or "")
            tc = str(dec.get("to_column") or "")
            if fa and ta and fc and tc:
                decisions_by_edge[(fa, fc, ta, tc)] = dec

    for rel in discovered.get("relationships") or []:
        if rel.get("isActive") is False:
            continue
        left_alias = resolve_alias(str(rel.get("fromTable") or ""))
        right_alias = resolve_alias(str(rel.get("toTable") or ""))
        left_col = str(rel.get("fromColumn") or "")
        right_col = str(rel.get("toColumn") or "")
        if not (left_alias and right_alias and left_col and right_col):
            continue
        src_col_id = meta_by_alias[left_alias]["column_ids"].get(left_col)
        tgt_col_id = meta_by_alias[right_alias]["column_ids"].get(right_col)
        if not (src_col_id and tgt_col_id):
            continue
        tgt_attr_id = find_column_attribute_by_column_id(tgt_col_id)
        if not tgt_attr_id:
            continue
        dec = decisions_by_edge.get((left_alias, left_col, right_alias, right_col), {})
        matched = dec.get("matched_distinct_values")
        total = dec.get("source_distinct_values")
        containment = (
            float(matched) / float(total)
            if isinstance(matched, (int, float))
            and isinstance(total, (int, float))
            and total > 0
            else None
        )
        rationale = str(
            dec.get("reason") or rel.get("cardinality") or "ByteGenie /v1 relationship"
        )
        if merge_semantic_fk(
            src_col_id,
            tgt_attr_id,
            SemanticFkEvidence(
                method="bytegenie",
                containment=containment,
                join_verified=True,
                rationale=rationale,
            ),
        ):
            fks_written += 1

    alias_to_tid = {alias: str(m["table_id"]) for alias, m in meta_by_alias.items()}
    known_cols = {alias: set(m["columns"]) for alias, m in meta_by_alias.items()}
    calcs = extract_calculations(discovered, alias_to_tid, known_cols, meta_by_alias)
    saved_calcs = replace_database_calculations(database_id, calcs)
    if emit:
        emit(
            f"Saved {terms_written} terms, {fks_written} semantic joins, and {len(saved_calcs)} formal calculations"
        )
    return {
        "terms_written": terms_written,
        "relationships_written": fks_written,
        "calculations_written": len(saved_calcs),
        "source": SQL_ATTR_SOURCE_BYTEGENIE,
    }


def discover_database(
    database_name: str,
    *,
    business_rules: str | None = None,
    registered_dataset_id: str | None = None,
    registered_version: int | None = None,
    existing_model_id: str | None = None,
    publish: bool = True,
    actor: str = "system",
    job_id: str | None = None,
) -> Record:
    """Run full-dataset ByteGenie /v1 discovery (or import *existing_model_id*) into *database_name*."""
    cfg = fetch_database_semantic_config(database_name)
    if not cfg:
        raise ValueError(f"Unknown catalog database: {database_name!r}")
    database_id = str(cfg["id"])
    rules_text = (
        business_rules
        if business_rules is not None
        else str(cfg.get("business_rules") or "")
    ).strip()

    job = (
        {"id": job_id}
        if job_id
        else create_semantic_job(database_id, actor=actor, engine="bytegenie")
    )
    jid = str(job["id"])

    def emit(msg: str) -> None:
        append_semantic_job_event(jid, msg)

    try:
        if existing_model_id:
            meta_by_alias = _catalog_table_meta(database_name)
            clean_mid = existing_model_id.strip()
            emit(f"Fetching ByteGenie /v1/semantic-models/{clean_mid}")
            discovered = call(f"semantic-models/{quote(clean_mid, safe='')}")
            model_id = str(discovered.get("model_id") or clean_mid)
            ds_id: str | None = (
                str(
                    discovered.get("dataset_id")
                    or registered_dataset_id
                    or cfg.get("bytegenie_dataset_id")
                    or ""
                )
                or None
            )
            ds_ver: int | None = (
                int(discovered["version"])
                if discovered.get("version") is not None
                else registered_version
            )
        elif registered_dataset_id is not None:
            meta_by_alias = _catalog_table_meta(database_name)
            ds_id = registered_dataset_id
            avail = {d["dataset_id"]: d["versions"] for d in list_datasets()}
            if ds_id not in avail:
                raise ValueError(f"Registered ByteGenie dataset {ds_id!r} not found")
            ds_ver = (
                registered_version
                if registered_version is not None
                else avail[ds_id][0]
            )
            if ds_ver not in avail[ds_id]:
                raise ValueError(
                    f"Version {ds_ver} not available for ByteGenie dataset {ds_id!r}"
                )
        else:
            meta_by_alias, csv_files = export_database_csvs(database_name, emit=emit)
            emit(f"Uploading {len(csv_files)} tables to ByteGenie /v1/bi/datasets")
            uploaded = call(
                "bi/datasets?async=true",
                {
                    "dataset_id": _dataset_slug(database_name),
                    "context": str(cfg.get("description") or ""),
                    "files": csv_files,
                },
                emit=emit,
            )
            ds_id = str(uploaded["dataset_id"])
            ds_ver = int(uploaded["version"])

        if not existing_model_id:
            emit("Running ByteGenie /v1/semantic-models/discover")
            discovered = call(
                "semantic-models/discover?async=true",
                {
                    "name": database_name,
                    "dataset_id": ds_id,
                    "version": ds_ver,
                    "rules": rules_text,
                    "publish": publish,
                },
                emit=emit,
            )
            model_id = str(discovered["model_id"])
        _fetch_bytegenie_model_cached.cache_clear()
        preserve_native = database_has_native_ontology(
            database_id, cfg.get("bytegenie_model_id")
        )
        if preserve_native:
            alias_to_tid = {
                alias: str(m["table_id"]) for alias, m in meta_by_alias.items()
            }
            known_cols = {
                alias: set(m["columns"]) for alias, m in meta_by_alias.items()
            }
            calcs = extract_calculations(
                discovered, alias_to_tid, known_cols, meta_by_alias
            )
            saved_calcs = replace_database_calculations(database_id, calcs)
            emit(
                f"Saved {len(saved_calcs)} ByteGenie formal calculations (preserved existing Native ontology)"
            )
            summary = {
                "terms_written": len(discovered.get("tables") or []),
                "relationships_written": len(discovered.get("relationships") or []),
                "calculations_written": len(saved_calcs),
                "source": SQL_ATTR_SOURCE_BYTEGENIE,
            }
        else:
            summary = apply_bytegenie_model_to_catalog(
                database_id,
                database_name,
                meta_by_alias,
                discovered,
                emit=emit,
            )
        updated_cfg = update_database_semantic_config(
            database_name,
            discovery_engine="bytegenie",
            business_rules=rules_text,
            bytegenie_model_id=model_id,
            bytegenie_dataset_id=ds_id,
            bytegenie_dataset_version=ds_ver,
            mark_synced=publish,
        )
        outcome = {
            "job_id": jid,
            "database": database_name,
            "bytegenie_model_id": model_id,
            "bytegenie_dataset_id": ds_id,
            "bytegenie_dataset_version": ds_ver,
            "graph_stored": bool(discovered.get("graph_stored", publish)),
            **summary,
            "config": updated_cfg,
        }
        finish_semantic_job(jid, status="completed", result=outcome)
        return outcome
    except Exception as exc:
        logger.warning(
            "ByteGenie discovery failed for %s", database_name, exc_info=True
        )
        finish_semantic_job(jid, status="failed", error=str(exc))
        raise


def publish_database(database_name: str) -> Record:
    """Publish a database's ByteGenie semantic model via POST /v1/semantic-models/{id}/publish."""
    cfg = fetch_database_semantic_config(database_name)
    if not cfg or not cfg.get("bytegenie_model_id"):
        raise ValueError(
            f"Database {database_name!r} has no ByteGenie model to publish"
        )
    model_id = str(cfg["bytegenie_model_id"])
    payload: Record = {"name": database_name}
    if cfg.get("bytegenie_dataset_id"):
        payload["dataset_id"] = str(cfg["bytegenie_dataset_id"])
    if cfg.get("bytegenie_dataset_version") is not None:
        payload["version"] = int(cfg["bytegenie_dataset_version"])
    published = call(
        f"semantic-models/{quote(model_id, safe='')}/publish?async=true",
        payload,
    )
    updated = update_database_semantic_config(database_name, mark_synced=True)
    return {
        "database": database_name,
        "bytegenie_model_id": model_id,
        "graph_stored": bool(published.get("graph_stored", True)),
        "config": updated,
    }


def verify_rule(database_name: str, rule_text: str) -> Record:
    """Verify a natural-language rule against *database_name*'s ByteGenie model via /v1."""
    if not rule_text.strip():
        raise ValueError("Enter a business rule to verify")
    resolved = resolve_bytegenie_target(database_name)
    if not resolved:
        raise ValueError(f"Database {database_name!r} has no ByteGenie model")
    _, model_id = resolved
    verified = call(
        f"semantic-models/{quote(model_id, safe='')}/verify?async=true",
        {"rules": rule_text.strip()},
    )
    return {
        "database": database_name,
        "bytegenie_model_id": model_id,
        "result": verified,
    }


def database_overview(database_name: str) -> Record:
    """Return ByteGenie metadata and formal calculations for *database_name*."""
    cfg = fetch_database_semantic_config(database_name)
    if not cfg:
        raise ValueError(f"Unknown catalog database: {database_name!r}")
    return {
        "config": cfg,
        "calculations": fetch_database_calculations(str(cfg["id"])),
    }


def ensure_starter_demo_model(
    database_name: str = "dynamics_zoho_hrstop",
    starter_model_id: str = STARTER_DEMO_MODEL_ID,
) -> bool:
    """Idempotently hydrate the bundled starter semantic model after initial table ingestion."""
    if not configured():
        return False
    cfg = fetch_database_semantic_config(database_name)
    if not cfg or cfg.get("bytegenie_model_id"):
        return False
    try:
        discover_database(
            database_name,
            existing_model_id=starter_model_id,
            publish=False,
            actor="starter-seed",
        )
        logger.info(
            "Hydrated starter ByteGenie semantic model %r into %r",
            starter_model_id,
            database_name,
        )
        return True
    except Exception:
        logger.warning(
            "Could not auto-hydrate starter ByteGenie model %r for %r",
            starter_model_id,
            database_name,
            exc_info=True,
        )
        return False
