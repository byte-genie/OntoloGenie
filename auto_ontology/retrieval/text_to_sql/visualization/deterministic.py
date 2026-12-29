# SPDX-FileCopyrightText: Copyright (c) 2026, ByteGenie.
# SPDX-License-Identifier: Apache-2.0

"""Deterministic zero-LLM chart and KPI spec inference for SQL query results."""

from __future__ import annotations

import logging
import re
from typing import Any

import pandas as pd

from auto_ontology.retrieval.text_to_sql.visualization.chart_specs import (
    CHART_COLORS,
    MAX_ROWS,
    MAX_SERIES,
    _build_kpi_spec,
    _is_constant,
    _to_cell,
    _truncate_rows,
    build_chart_spec,
)
from auto_ontology.retrieval.text_to_sql.visualization.helpers import (
    map_column,
    parse_sql_response_to_dataframe,
)
from auto_ontology.retrieval.text_to_sql.visualization.prompts import (
    PlotRecommendation,
    ValueFormat,
)

logger = logging.getLogger(__name__)

_ID_COL_RE = re.compile(
    r"(?:^|_)(?:id|uuid|guid|pk|fk|code|sku|zip|postal|phone|number|num|email|url)$",
    re.IGNORECASE,
)
_NON_CURRENCY_MEASURE_RE = re.compile(
    r"(?:^|_)(?:count|cnt|qty|quantity|units|headcount|days|hours|minutes|age|tickets|orders|deals|contracts|customers|accounts|employees|rows|items|skus)(?:$|_)",
    re.IGNORECASE,
)
_GENERIC_COL_RE = re.compile(
    r"^(?:value|val|result|metric|measure|agg|sum|avg|total)$",
    re.IGNORECASE,
)
_TEMPORAL_COL_RE = re.compile(
    r"(?:^|_)(?:date|month|quarter|week|year|period|day|time|timestamp|created|updated|due|eta)(?:$|_)",
    re.IGNORECASE,
)
_TEMPORAL_VAL_RE = re.compile(
    r"^(?:\d{4}[-/]\d{1,2}(?:[-/]\d{1,2})?|\d{4}-?Q[1-4]|Q[1-4]\s*\d{4}|(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\s+\d{4})$",
    re.IGNORECASE,
)
_CURRENCY_RE = re.compile(
    r"(?:^|_|\b)(?:revenue|amount|ar|acv|arr|mrr|cost|cogs|margin_amount|gross_billed|billed|paid|outstanding|price|payroll|salary|pipeline|bookings|spend|valuation|budget|forecast|usd|dollar)(?:$|_|\b)",
    re.IGNORECASE,
)
_PERCENT_RE = re.compile(
    r"(?:%|(?:^|_|\b)(?:pct|percent|percentage|rate|ratio|utilization|probability|share)(?:$|_|\b))",
    re.IGNORECASE,
)
_LISTING_QUESTION_RE = re.compile(
    r"^\s*(?:which|list|show\s+all|find\s+all|give\s+me\s+the\s+list)\b",
    re.IGNORECASE,
)


def _clean_title(question: str, fallback: str = "Query Results") -> str:
    text = re.sub(r"\s+", " ", (question or "").strip()).rstrip("?.! ")
    if not text:
        return fallback
    text = re.sub(
        r"^(?:what\s+(?:is|are)\s+(?:our|the)?|show\s+(?:me\s+)?(?:our|the)?|give\s+me\s+(?:our|the)?|how\s+much\s+(?:is|are)\s*|can\s+you\s+show\s*)\s*",
        "",
        text,
        flags=re.IGNORECASE,
    ).strip()
    if not text:
        return fallback
    title = text[0].upper() + text[1:]
    return (title[:69].rstrip() + "…") if len(title) > 70 else title


def _pretty_col(col: str) -> str:
    cleaned = re.sub(r"[_-]+", " ", str(col)).strip()
    return cleaned.title() if cleaned.islower() else (cleaned or str(col))


def _infer_value_format(col_names: list[str], question: str, max_abs: float) -> ValueFormat:
    joined = " ".join(col_names)
    if _PERCENT_RE.search(joined) and not _CURRENCY_RE.search(joined):
        return "percent"
    if all(_NON_CURRENCY_MEASURE_RE.search(c) and not _CURRENCY_RE.search(c) for c in col_names):
        return "compact" if max_abs >= 10_000 else "number"
    if _CURRENCY_RE.search(joined):
        return "currency"
    if (
        len(col_names) == 1
        and _GENERIC_COL_RE.match(col_names[0].strip())
        and _CURRENCY_RE.search(question or "")
    ):
        return "currency"
    if max_abs >= 10_000:
        return "compact"
    return "number"


def _format_summary_number(val: float, fmt: ValueFormat) -> str:
    if fmt == "currency":
        abs_v = abs(val)
        sign = "-" if val < 0 else ""
        if abs_v >= 1_000_000:
            return f"{sign}${abs_v / 1_000_000:,.2f}M"
        if abs_v >= 10_000:
            return f"{sign}${abs_v / 1_000:,.1f}K"
        return f"{sign}${abs_v:,.2f}" if abs_v != int(abs_v) else f"{sign}${int(abs_v):,}"
    if fmt == "percent":
        return f"{val:,.1f}%"
    if abs(val) >= 1_000_000:
        return f"{val / 1_000_000:,.2f}M"
    if val == int(val):
        return f"{int(val):,}"
    return f"{val:,.2f}"


def _is_numeric_measure(df: pd.DataFrame, col: str) -> bool:
    series = df[col].dropna()
    if series.empty:
        return False
    if pd.api.types.is_bool_dtype(df[col]):
        return False
    coerced = pd.to_numeric(series, errors="coerce")
    if not bool(coerced.notna().all()):
        return False
    if _NON_CURRENCY_MEASURE_RE.search(col) or re.search(r"(?:^|_)(?:total|num_of)(?:$|_)", col, re.I):
        return True
    if _ID_COL_RE.search(col) or _TEMPORAL_COL_RE.search(col):
        return False
    # Exclude 4-digit calendar year integers like 2024, 2025, 2026
    vals = coerced.tolist()
    if all(isinstance(v, (int, float)) and float(v).is_integer() and 1990 <= int(v) <= 2100 for v in vals):
        if "year" in col.lower() or "yr" in col.lower():
            return False
    return True


def _is_temporal_column(df: pd.DataFrame, col: str) -> bool:
    if _TEMPORAL_COL_RE.search(col):
        return True
    sample = [str(v).strip() for v in df[col].dropna().head(8).tolist() if str(v).strip()]
    return bool(sample) and all(bool(_TEMPORAL_VAL_RE.match(v)) for v in sample)


def _summary_kpis_for_measures(
    df: pd.DataFrame,
    measure_cols: list[str],
    question: str,
) -> list[dict[str, str]]:
    kpis: list[dict[str, str]] = []
    for col in measure_cols[:3]:
        nums = pd.to_numeric(df[col], errors="coerce").dropna()
        if nums.empty:
            continue
        fmt = _infer_value_format([col], question, float(nums.abs().max()))
        is_rate = fmt == "percent" or any(
            tok in col.lower() for tok in ("avg", "average", "rate", "ratio", "pct", "percent", "age")
        )
        agg_val = float(nums.mean()) if is_rate else float(nums.sum())
        prefix = "Avg " if is_rate else "Total "
        label = _pretty_col(col)
        if not label.lower().startswith(("total ", "avg ", "average ")):
            label = prefix + label
        kpis.append({"label": label, "value": _format_summary_number(agg_val, fmt)})
    return kpis


def _build_multi_measure_spec(
    df: pd.DataFrame,
    x_col: str,
    measure_cols: list[str],
    title: str,
    question: str,
    ordered: bool,
) -> dict[str, Any] | None:
    work = df[[x_col, *measure_cols]].dropna(subset=[x_col]).copy()
    if work.empty:
        return None
    for m in measure_cols:
        work[m] = pd.to_numeric(work[m], errors="coerce").fillna(0.0)

    grouped = work.groupby(x_col, dropna=False, sort=ordered)[measure_cols].sum()
    if len(grouped) < 2:
        return None

    rows: list[dict[str, Any]] = []
    max_abs = 0.0
    for idx, row in grouped.iterrows():
        item: dict[str, Any] = {x_col: _to_cell(idx)}
        for m in measure_cols:
            v = float(row[m])
            max_abs = max(max_abs, abs(v))
            item[m] = int(v) if v == int(v) else round(v, 4)
        rows.append(item)

    plot_type = "line" if ordered and len(rows) >= 3 else "grouped-bar"
    data = _truncate_rows(rows, measure_cols, plot_type)
    y_fmt = _infer_value_format(measure_cols, question, max_abs)
    series = [
        {
            "key": m,
            "label": _pretty_col(m),
            "color": CHART_COLORS[i % len(CHART_COLORS)],
        }
        for i, m in enumerate(measure_cols[:MAX_SERIES])
    ]
    spec: dict[str, Any] = {
        "type": plot_type,
        "title": title,
        "x": {"key": x_col, "label": _pretty_col(x_col)},
        "y": {"label": _pretty_col(measure_cols[0]), "format": y_fmt},
        "series": series,
        "data": data[:MAX_ROWS],
    }
    if len(data) < len(rows):
        kept = "Last" if ordered else "Top"
        spec["subtitle"] = f"{kept} {len(data)} of {len(rows)} rows"
    kpis = _summary_kpis_for_measures(df, measure_cols, question)
    if kpis:
        spec["kpis"] = kpis
    return spec


def compile_bytegenie_chart_specs(
    chart_specs: Any,
    sql_response_from_db: Any,
    question: str = "",
) -> tuple[bool, list[dict[str, Any]] | None]:
    """Compile ByteGenie /v1/bi/ask ``chart_specs`` into ResultChart specs.

    Returns ``(handled, specs)``:
    - ``(True, None)`` when ``chart_specs`` explicitly specifies ``table_only``
      (so callers preserve the table without running fallback heuristics).
    - ``(True, specs)`` when one or more specs compiled cleanly.
    - ``(False, None)`` when ``chart_specs`` was absent or could not map onto
      the returned columns, allowing ``infer_deterministic_charts`` to run.
    """
    if not isinstance(chart_specs, list) or not chart_specs:
        return False, None
    valid_items = [s for s in chart_specs if isinstance(s, dict)]
    if not valid_items:
        return False, None

    if all(
        str(s.get("chart_type") or "").strip().lower() == "table_only"
        for s in valid_items
    ):
        return True, None

    df = parse_sql_response_to_dataframe(sql_response_from_db)
    if df is None or df.empty:
        return False, None

    columns = list(df.columns)
    measure_cols = [c for c in columns if _is_numeric_measure(df, c)]
    dim_cols = [c for c in columns if c not in measure_cols]
    fallback_title = _clean_title(question)

    # Single-row KPI card handling
    if len(df) == 1:
        first_title = str(valid_items[0].get("title") or fallback_title).strip()
        single_specs = infer_deterministic_charts(
            first_title or question, "", df
        )
        if single_specs:
            single_specs[0]["title"] = first_title or single_specs[0].get("title") or fallback_title
            return True, single_specs
        return False, None

    compiled: list[dict[str, Any]] = []
    attached_kpis = False

    for raw_spec in valid_items[:2]:
        raw_type = str(raw_spec.get("chart_type") or "").strip().lower()
        if not raw_type or raw_type == "table_only":
            continue

        spec_title = str(raw_spec.get("title") or fallback_title).strip() or fallback_title
        x_col = map_column(
            str(raw_spec.get("x") or "") if raw_spec.get("x") else None, columns
        )
        if not x_col and dim_cols:
            x_col = dim_cols[0]

        raw_y = raw_spec.get("y")
        y_list_raw = (
            raw_y
            if isinstance(raw_y, list)
            else ([raw_y] if isinstance(raw_y, str) and raw_y.strip() else [])
        )
        y_cols = [
            mc
            for mc in (map_column(str(y), columns) for y in y_list_raw)
            if mc and mc in measure_cols
        ]
        if not y_cols and measure_cols:
            y_cols = [measure_cols[0]]

        hue_col = map_column(
            str(raw_spec.get("color_by") or "") if raw_spec.get("color_by") else None,
            columns,
        )
        if hue_col == x_col:
            hue_col = None

        if not x_col or not y_cols:
            continue

        ordered = _is_temporal_column(df, x_col) or raw_type in ("line", "area")
        work_df = df
        top_n = raw_spec.get("top_n")
        if isinstance(top_n, int) and 1 <= top_n < len(work_df) and not ordered:
            sort_desc = raw_spec.get("sort_desc") is not False
            primary_num = pd.to_numeric(work_df[y_cols[0]], errors="coerce").fillna(0.0)
            order_idx = primary_num.sort_values(ascending=not sort_desc).index[:top_n]
            work_df = work_df.loc[order_idx].copy()

        # Multi-measure Y list (without hue)
        if len(y_cols) >= 2 and not hue_col:
            cand_y = y_cols[:4]
            col_maxes = [
                float(pd.to_numeric(work_df[m], errors="coerce").abs().max() or 0.0)
                for m in cand_y
            ]
            col_formats = [
                _infer_value_format([m], question, mx)
                for m, mx in zip(cand_y, col_maxes)
            ]
            fmt_groups = {
                "currency" if f == "currency" else ("percent" if f == "percent" else "numeric")
                for f in col_formats
            }
            non_zero = [mx for mx in col_maxes if mx > 0]
            ratio = (max(non_zero) / min(non_zero)) if len(non_zero) >= 2 else 1.0
            if len(fmt_groups) == 1 and ratio <= 25.0:
                mm_spec = _build_multi_measure_spec(
                    work_df, x_col, cand_y, spec_title, question, ordered
                )
                if mm_spec:
                    compiled.append(mm_spec)
                    attached_kpis = True
                    continue
            # Incompatible units/scales: emit separate properly-scaled charts
            for idx_m, (m_col, m_fmt) in enumerate(zip(cand_y[:2], col_formats[:2])):
                if len(compiled) >= 2:
                    break
                n_cats = int(work_df[x_col].nunique(dropna=True))
                sub_type: str = (
                    "line"
                    if ordered
                    else ("hbar" if raw_type in ("horizontal_bar", "hbar", "funnel") or n_cats > 7 else "bar")
                )
                sub = build_chart_spec(
                    work_df,
                    PlotRecommendation(
                        plot_type=sub_type,  # type: ignore[arg-type]
                        title=f"{_pretty_col(m_col)} by {_pretty_col(x_col)}",
                        x=x_col,
                        y=m_col,
                        y_format=m_fmt,
                    ),
                )
                if sub:
                    sub["x"]["label"] = _pretty_col(x_col)
                    if "y" in sub and isinstance(sub["y"], dict):
                        sub["y"]["label"] = _pretty_col(m_col)
                    if len(sub.get("series") or []) == 1:
                        sub["series"][0]["label"] = _pretty_col(m_col)
                        sub["series"][0]["color"] = CHART_COLORS[idx_m % len(CHART_COLORS)]
                    if not attached_kpis:
                        kpis = _summary_kpis_for_measures(df, cand_y[:3], question)
                        if kpis:
                            sub["kpis"] = kpis
                        attached_kpis = True
                    compiled.append(sub)
            continue

        # Single measure (with optional hue)
        y_col = y_cols[0]
        y_nums = pd.to_numeric(work_df[y_col], errors="coerce").dropna()
        if y_nums.empty:
            continue
        y_fmt = _infer_value_format([y_col], question, float(y_nums.abs().max()))
        n_cats = int(work_df[x_col].nunique(dropna=True))

        if raw_type in ("line",):
            mapped_type = "line"
        elif raw_type in ("area",):
            mapped_type = "area"
        elif raw_type in ("waterfall", "delta"):
            mapped_type = "delta"
        elif raw_type in ("grouped_bar", "stacked_bar", "grouped-bar") or hue_col:
            mapped_type = "grouped-bar" if hue_col else ("hbar" if n_cats > 7 else "bar")
        elif raw_type in ("horizontal_bar", "hbar", "funnel"):
            mapped_type = "hbar"
        else:
            mapped_type = "hbar" if n_cats > 7 else "bar"

        built = build_chart_spec(
            work_df,
            PlotRecommendation(
                plot_type=mapped_type,  # type: ignore[arg-type]
                title=spec_title,
                x=x_col,
                y=y_col,
                hue=hue_col,
                y_format=y_fmt,
            ),
        )
        if built:
            built["x"]["label"] = _pretty_col(x_col)
            if "y" in built and isinstance(built["y"], dict):
                built["y"]["label"] = _pretty_col(y_col)
            if len(built.get("series") or []) == 1:
                built["series"][0]["label"] = _pretty_col(y_col)
            if not attached_kpis and len(built.get("series") or []) == 1:
                kpis = _summary_kpis_for_measures(df, measure_cols[:2], question)
                if kpis:
                    built["kpis"] = kpis
                attached_kpis = True
            compiled.append(built)

    if compiled:
        return True, compiled[:2]
    return False, None


def infer_deterministic_charts(
    question: str,
    sql: str,
    sql_response_from_db: Any,
) -> list[dict[str, Any]] | None:
    """Deterministically infer a ResultChart / KPI spec without any LLM call."""
    try:
        df = parse_sql_response_to_dataframe(sql_response_from_db)
        if df is None or df.empty:
            return None

        columns = list(df.columns)
        title = _clean_title(question)
        measure_cols = [c for c in columns if _is_numeric_measure(df, c)]
        dim_cols = [c for c in columns if c not in measure_cols]

        # 1. Single-row scalar / KPI summary -> KPI headline tiles
        if len(df) == 1:
            if measure_cols:
                row = df.iloc[0]
                kpis = []
                for col in measure_cols[:4]:
                    num = pd.to_numeric(pd.Series([row[col]]), errors="coerce").iloc[0]
                    if pd.notna(num):
                        fmt = _infer_value_format([col], question, abs(float(num)))
                        kpis.append(
                            {
                                "label": _pretty_col(col),
                                "value": _format_summary_number(float(num), fmt),
                            }
                        )
                context = " · ".join(
                    f"{_pretty_col(c)}: {_to_cell(row[c])}"
                    for c in dim_cols
                    if _to_cell(row[c]) is not None
                )
                if kpis:
                    spec: dict[str, Any] = {"title": title, "kpis": kpis}
                    if context:
                        spec["subtitle"] = context
                    return [spec]
            kpi_spec = _build_kpi_spec(
                df, PlotRecommendation(plot_type="kpi", title=title)
            )
            return [kpi_spec] if kpi_spec else None

        # 2. Pure detail record listings (no numeric measures, or wide detail table
        #    explicitly asking "which / list ... with ...") keep the full table.
        if not measure_cols:
            return None
        if len(dim_cols) >= 4 and _LISTING_QUESTION_RE.match(question or ""):
            first_dim_unique = df[dim_cols[0]].nunique(dropna=True) == len(df)
            if first_dim_unique:
                return None

        # 3. Pick primary X-axis (prefer temporal column first, otherwise primary dimension)
        temporal_dims = [c for c in dim_cols if _is_temporal_column(df, c)]
        if temporal_dims:
            x_col = temporal_dims[0]
            ordered = True
        elif dim_cols:
            # Prefer a human label column over a bare ID column if both exist
            non_id_dims = [c for c in dim_cols if not _ID_COL_RE.search(c)]
            x_col = non_id_dims[0] if non_id_dims else dim_cols[0]
            ordered = False
        else:
            # Only numeric columns returned: synthesize row index if temporal-like, else skip
            return None

        remaining_dims = [
            c for c in dim_cols if c != x_col and not _ID_COL_RE.search(c)
        ]

        # 4. Multi-measure comparison on a single category/time axis:
        #    Group together ONLY when units AND magnitude scales (<= 25x) are compatible;
        #    otherwise emit separate properly-scaled charts (up to 2) so smaller-unit series
        #    are never dwarfed on a shared Y-axis.
        if len(measure_cols) >= 2 and not remaining_dims:
            cand_measures = measure_cols[:4]
            col_maxes = [
                float(pd.to_numeric(df[m], errors="coerce").abs().max() or 0.0)
                for m in cand_measures
            ]
            col_formats = [
                _infer_value_format([m], question, mx)
                for m, mx in zip(cand_measures, col_maxes)
            ]
            fmt_groups = {
                "currency" if f == "currency" else ("percent" if f == "percent" else "numeric")
                for f in col_formats
            }
            non_zero_maxes = [mx for mx in col_maxes if mx > 0]
            scale_ratio = (
                (max(non_zero_maxes) / min(non_zero_maxes))
                if len(non_zero_maxes) >= 2
                else 1.0
            )
            if len(fmt_groups) == 1 and scale_ratio <= 25.0:
                multi = _build_multi_measure_spec(
                    df, x_col, cand_measures, title, question, ordered
                )
                if multi:
                    return [multi]
            else:
                split_specs: list[dict[str, Any]] = []
                n_cats_split = int(df[x_col].nunique(dropna=True))
                avg_len_split = (
                    sum(len(str(v)) for v in df[x_col].dropna().unique()[:20])
                    / max(1, min(n_cats_split, 20))
                )
                base_type = (
                    "line"
                    if ordered
                    else ("hbar" if n_cats_split > 7 or avg_len_split > 14 else "bar")
                )
                for idx_m, (m_col, m_fmt) in enumerate(
                    zip(cand_measures[:2], col_formats[:2])
                ):
                    sub_spec = build_chart_spec(
                        df,
                        PlotRecommendation(
                            plot_type=base_type,
                            title=f"{_pretty_col(m_col)} by {_pretty_col(x_col)}",
                            x=x_col,
                            y=m_col,
                            y_format=m_fmt,
                        ),
                    )
                    if sub_spec:
                        sub_spec["x"]["label"] = _pretty_col(x_col)
                        if "y" in sub_spec and isinstance(sub_spec["y"], dict):
                            sub_spec["y"]["label"] = _pretty_col(m_col)
                        if len(sub_spec.get("series") or []) == 1:
                            sub_spec["series"][0]["label"] = _pretty_col(m_col)
                            sub_spec["series"][0]["color"] = CHART_COLORS[
                                idx_m % len(CHART_COLORS)
                            ]
                        if idx_m == 0:
                            kpis = _summary_kpis_for_measures(
                                df, cand_measures[:3], question
                            )
                            if kpis:
                                sub_spec["kpis"] = kpis
                        split_specs.append(sub_spec)
                if split_specs:
                    return split_specs

        # 5. Single primary measure (optionally split by a low-cardinality hue dimension)
        y_col = measure_cols[0]
        y_nums = pd.to_numeric(df[y_col], errors="coerce").dropna()
        if y_nums.empty:
            return None
        max_abs = float(y_nums.abs().max())
        y_fmt = _infer_value_format([y_col], question, max_abs)

        hue_col: str | None = None
        for cand in remaining_dims:
            n_uniq = int(df[cand].nunique(dropna=True))
            if 2 <= n_uniq <= MAX_SERIES:
                hue_col = cand
                break

        n_cats = int(df[x_col].nunique(dropna=True))
        if n_cats < 2:
            return None

        avg_label_len = (
            sum(len(str(v)) for v in df[x_col].dropna().unique()[:20])
            / max(1, min(n_cats, 20))
        )
        has_neg_and_pos = bool((y_nums < 0).any() and (y_nums > 0).any())

        if ordered:
            plot_type = "grouped-bar" if hue_col else "line"
        elif hue_col:
            plot_type = "grouped-bar"
        elif has_neg_and_pos:
            plot_type = "delta"
        elif n_cats > 7 or avg_label_len > 14:
            plot_type = "hbar"
        else:
            plot_type = "bar"

        spec_single = build_chart_spec(
            df,
            PlotRecommendation(
                plot_type=plot_type,
                title=title,
                x=x_col,
                y=y_col,
                hue=hue_col,
                y_format=y_fmt,
            ),
        )
        if not spec_single:
            return None

        # Prettify axis & series labels and attach headline KPIs
        spec_single["x"]["label"] = _pretty_col(x_col)
        if "y" in spec_single and isinstance(spec_single["y"], dict):
            spec_single["y"]["label"] = _pretty_col(y_col)
        if len(spec_single.get("series") or []) == 1:
            spec_single["series"][0]["label"] = _pretty_col(y_col)
            if not _is_constant(spec_single["data"], str(spec_single["series"][0]["key"])):
                kpis = _summary_kpis_for_measures(df, measure_cols[:2], question)
                if kpis:
                    spec_single["kpis"] = kpis
        return [spec_single]
    except Exception as exc:  # noqa: BLE001
        logger.warning("infer_deterministic_charts failed: %s", exc)
        return None
