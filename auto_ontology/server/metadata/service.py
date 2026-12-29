# SPDX-FileCopyrightText: Copyright (c) 2026, NVIDIA CORPORATION & AFFILIATES.
# All rights reserved.
# SPDX-License-Identifier: Apache-2.0

"""Orchestration for ``question-entity-coverage``.

``entity_coverage`` runs a fast pipeline that extracts entities, retrieves
semantic candidates, and returns a deterministic coverage grade.

The pipeline shares retriever/connector state and is not safe to run in parallel
(the same constraint that makes chat single-slot), so runs are serialized here.
"""

from __future__ import annotations

import logging
import threading

from auto_ontology.retrieval.entity_coverage.main import get_coverage_response
from auto_ontology.retrieval.entity_coverage.main import (
    llm_client as coverage_llm_client,
)
from auto_ontology.retrieval.entity_coverage.state import (
    DEFAULT_MAX_DISTANCE,
    EntityCoveragePayload,
)
from auto_ontology.server.chat.settings_dal import fetch_acronyms, fetch_custom_prompts
from auto_ontology.connectors.registry import get_connectors
from auto_ontology.utils.retriever import (
    get_data_objects_retriever,
    get_semantic_objects_retriever,
)

logger = logging.getLogger(__name__)

# Retrieval runs share retriever/connector state and a single LLM budget and are
# not safe to run in parallel; serialize like the chat pool's single slot.
_run_lock = threading.Lock()


class PredictionFlowError(RuntimeError):
    """The prediction flow could not produce a result for the question."""


def _build_coverage_payload(
    question: str,
    max_distance: float = DEFAULT_MAX_DISTANCE,
) -> EntityCoveragePayload:
    """Assemble the payload for the entity-coverage pipeline."""
    connectors = get_connectors()
    if not connectors:
        raise PredictionFlowError("No database connection is configured.")
    custom_prompts = fetch_custom_prompts()
    return {
        "question": question,
        "data_retriever": get_data_objects_retriever(),
        "semantic_retriever": get_semantic_objects_retriever(),
        "connectors": connectors,
        "acronyms": fetch_acronyms(),
        "custom_prompts": custom_prompts,
        "max_distance": max_distance,
    }


def _catalog_keyword_coverage(question: str) -> dict:
    """Fallback entity-coverage check over catalog Terms/Columns/Calculations when no LLM key is set."""
    import re
    from sqlalchemy import select
    from auto_ontology.dal import schema as s
    from auto_ontology.dal.session import store

    tokens = [
        tok
        for tok in re.findall(r"[a-zA-Z][a-zA-Z0-9_]{2,}", question.lower())
        if tok
        not in {
            "what",
            "which",
            "where",
            "when",
            "how",
            "many",
            "much",
            "the",
            "and",
            "for",
            "with",
            "from",
            "across",
            "total",
            "average",
            "count",
            "list",
            "show",
            "return",
            "each",
            "all",
            "are",
            "was",
            "were",
            "under",
            "their",
        }
    ]
    if not tokens:
        return {"coverage": 1.0, "candidates": []}

    rows = store().query_read(
        select(
            s.term.c.id.label("term_id"),
            s.term.c.name.label("term_name"),
            s.column_attribute.c.id.label("attr_id"),
            s.column_attribute.c.name.label("attr_name"),
        ).select_from(
            s.term.outerjoin(
                s.column_attribute, s.column_attribute.c.term_id == s.term.c.id
            )
        )
    )
    calc_rows = store().query_read(
        select(
            s.semantic_calculation.c.id.label("calc_id"),
            s.semantic_calculation.c.name.label("calc_name"),
            s.semantic_calculation.c.kind.label("calc_kind"),
        )
    )

    candidates: list[dict] = []
    seen_ids: set[str] = set()
    matched_tokens: set[str] = set()

    for r in rows:
        t_name = str(r.get("term_name") or "")
        a_name = str(r.get("attr_name") or "")
        haystack = f"{t_name} {a_name}".lower().replace("_", " ")
        hits = [tok for tok in tokens if tok in haystack]
        if hits:
            matched_tokens.update(hits)
            cid = str(r.get("attr_id") or r.get("term_id") or "")
            if cid and cid not in seen_ids and len(candidates) < 15:
                seen_ids.add(cid)
                candidates.append(
                    {
                        "label": "ColumnAttribute" if r.get("attr_id") else "Term",
                        "attribute": a_name or None,
                        "term": t_name or None,
                        "id": cid,
                    }
                )

    for c in calc_rows:
        c_name = str(c.get("calc_name") or "")
        haystack = c_name.lower().replace("_", " ")
        hits = [tok for tok in tokens if tok in haystack]
        if hits:
            matched_tokens.update(hits)
            cid = str(c.get("calc_id") or "")
            if cid and cid not in seen_ids and len(candidates) < 15:
                seen_ids.add(cid)
                candidates.append(
                    {
                        "label": "SemanticCalculation",
                        "attribute": c_name,
                        "term": str(c.get("calc_kind") or "metric"),
                        "id": cid,
                    }
                )

    unique_tokens = set(tokens)
    coverage = round(len(matched_tokens) / len(unique_tokens), 4) if unique_tokens else 1.0
    return {"coverage": coverage, "candidates": candidates}


def entity_coverage(
    question: str,
    max_distance: float = DEFAULT_MAX_DISTANCE,
) -> dict:
    """Return ranked semantic candidates and a 0–1 entity coverage grade.

    Raises :class:`PredictionFlowError` when the flow cannot produce a result.
    """
    if coverage_llm_client is None:
        try:
            return _catalog_keyword_coverage(question)
        except Exception as exc:
            raise PredictionFlowError(str(exc)) from exc
    with _run_lock:
        try:
            return get_coverage_response(
                _build_coverage_payload(question, max_distance=max_distance)
            )
        except (ValueError, RuntimeError) as exc:
            raise PredictionFlowError(str(exc)) from exc
