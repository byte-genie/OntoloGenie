# SPDX-License-Identifier: Apache-2.0
"""Routes for per-database Native vs ByteGenie /v1 semantic discovery, jobs, verification, and preferences."""

from __future__ import annotations

from typing import Any, Literal

import psycopg
from fastapi import APIRouter, BackgroundTasks, HTTPException
from pydantic import BaseModel, Field

from auto_ontology import bytegenie as bg
from auto_ontology.dal.reset import delete_semantic_layer
from auto_ontology.dal.semantic_calculations import (
    append_semantic_job_event,
    create_semantic_job,
    fetch_all_database_semantic_configs,
    fetch_database_calculations,
    fetch_database_jobs,
    fetch_database_semantic_config,
    fetch_semantic_job,
    finish_semantic_job,
    update_database_semantic_config,
)
from auto_ontology.infra.postgres import FRONTEND_SCHEMA, get_postgres_connection_string
from auto_ontology.semantic.compile import run_semantic_compilation

router = APIRouter()
QueryEngine = Literal["native", "native_bytegenie", "bytegenie", "compare"]
DiscoveryEngine = Literal["native", "bytegenie"]


class WorkspacePreferences(BaseModel):
    query: QueryEngine = "bytegenie"
    verification: bool = False
    presentation_guidance: str = Field(default="", max_length=2000)


class DatabaseEngineConfig(BaseModel):
    discovery_engine: DiscoveryEngine
    business_rules: str = Field(default="", max_length=16384)


class DiscoverRequest(BaseModel):
    database: str = Field(min_length=1)
    engine: DiscoveryEngine = "bytegenie"
    business_rules: str | None = Field(default=None, max_length=16384)
    registered_dataset_id: str | None = None
    registered_version: int | None = Field(default=None, ge=0)
    existing_model_id: str | None = None
    publish: bool = True
    async_mode: bool = True


class VerifyRuleRequest(BaseModel):
    database: str = Field(min_length=1)
    rule: str = Field(min_length=1, max_length=16384)


def _serialize_configs(rows: list[dict[str, Any]]) -> list[dict[str, Any]]:
    out = []
    for r in rows:
        item = dict(r)
        if item.get("bytegenie_synced_at") is not None:
            item["bytegenie_synced_at"] = item["bytegenie_synced_at"].isoformat()
        out.append(item)
    return out


@router.get("/engines")
def options() -> dict[str, Any]:
    """Return workspace ByteGenie availability, default query engine, and per-database model bindings."""
    try:
        dbs = _serialize_configs(fetch_all_database_semantic_configs())
    except Exception:
        dbs = []
    enabled = bg.configured()
    has_model = enabled and any(d.get("bytegenie_model_id") for d in dbs)
    return {
        "enabled": enabled,
        "demo_key": bg.is_public_demo_key(),
        "query": bg.preferences()["query"],
        "model": has_model,
        "databases": dbs,
    }


@router.get("/engines/settings")
def settings() -> dict[str, Any]:
    """Return workspace query preferences and per-database semantic discovery settings."""
    base = options()
    prefs = bg.preferences()
    return {**base, **prefs}


@router.put("/engines/settings")
def save(request: WorkspacePreferences) -> dict[str, Any]:
    """Save workspace-wide default chat query engine, verification toggle, and presentation guidance."""
    if not bg.configured() and (request.query != "native" or request.verification):
        raise HTTPException(422, "Configure BYTEGENIE_API_KEY on the server first.")
    clean_guidance = request.presentation_guidance.strip()[:2000]
    if clean_guidance == bg.DEFAULT_PRESENTATION_GUIDANCE.strip():
        clean_guidance = ""
    stored = WorkspacePreferences(
        query=request.query,
        verification=request.verification,
        presentation_guidance=clean_guidance,
    )
    with psycopg.connect(get_postgres_connection_string()) as conn:
        conn.execute(
            f"INSERT INTO {FRONTEND_SCHEMA}.configurations (key,value,updated_at) "
            "VALUES (%s,%s,now()) ON CONFLICT (key) DO UPDATE SET value=excluded.value,updated_at=now()",
            ("bytegenie_engines", stored.model_dump_json()),
        )
    return settings()


@router.put("/engines/databases/{database_name}")
def update_database_engine(
    database_name: str, request: DatabaseEngineConfig
) -> dict[str, Any]:
    """Configure whether *database_name* compiles its ontology with Native or ByteGenie."""
    if request.discovery_engine == "bytegenie" and not bg.configured():
        raise HTTPException(409, "Configure BYTEGENIE_API_KEY on the server first.")
    cfg = fetch_database_semantic_config(database_name)
    if not cfg:
        raise HTTPException(404, f"Database {database_name!r} not found.")
    updated = update_database_semantic_config(
        database_name,
        discovery_engine=request.discovery_engine,
        business_rules=request.business_rules,
    )
    return _serialize_configs([updated])[0] if updated else {}


@router.get("/engines/bytegenie/datasets")
def bytegenie_datasets() -> list[dict[str, Any]]:
    """List registered ByteGenie datasets and versions via GET /v1/bi/datasets."""
    if not bg.configured():
        raise HTTPException(409, "ByteGenie is not configured.")
    try:
        return bg.list_datasets()
    except Exception as exc:
        raise HTTPException(502, f"Could not list ByteGenie datasets: {exc}") from exc


@router.get("/engines/bytegenie/models")
def bytegenie_models() -> list[dict[str, Any]]:
    """List existing ByteGenie /v1 semantic models."""
    if not bg.configured():
        raise HTTPException(409, "ByteGenie is not configured.")
    try:
        return bg.list_models()
    except Exception as exc:
        raise HTTPException(502, f"Could not list ByteGenie models: {exc}") from exc


def _run_native_job(job_id: str, database_name: str) -> None:
    try:
        append_semantic_job_event(
            job_id, f"Clearing prior semantic layer for {database_name}"
        )
        delete_semantic_layer(database_name, preserve_calculations=True)
        append_semantic_job_event(
            job_id,
            f"Running Native SQL + LLM semantic compilation for {database_name}",
        )
        tables_compiled = run_semantic_compilation(database_name)
        append_semantic_job_event(
            job_id, f"Compiled {tables_compiled} table(s) for {database_name}"
        )
        finish_semantic_job(
            job_id,
            status="completed",
            result={
                "database": database_name,
                "engine": "native",
                "tables_compiled": tables_compiled,
            },
        )
    except Exception as exc:
        finish_semantic_job(job_id, status="failed", error=str(exc))


@router.post("/engines/discover", status_code=202)
def discover(request: DiscoverRequest, background: BackgroundTasks) -> dict[str, Any]:
    """Run ByteGenie (/v1) or Native semantic model discovery on a connected catalog database."""
    cfg = fetch_database_semantic_config(request.database)
    if not cfg:
        raise HTTPException(404, f"Database {request.database!r} not found.")
    if request.engine == "bytegenie" and not bg.configured():
        raise HTTPException(409, "Configure BYTEGENIE_API_KEY on the server first.")

    update_database_semantic_config(
        request.database,
        discovery_engine=request.engine,
        business_rules=request.business_rules,
    )

    if request.engine == "native":
        job = create_semantic_job(str(cfg["id"]), actor="admin", engine="native")
        if request.async_mode:
            background.add_task(_run_native_job, str(job["id"]), request.database)
            return {"job_id": job["id"], "status": "queued", "engine": "native"}
        _run_native_job(str(job["id"]), request.database)
        return fetch_semantic_job(str(job["id"])) or job

    if not request.async_mode:
        try:
            return bg.discover_database(
                request.database,
                business_rules=request.business_rules,
                registered_dataset_id=request.registered_dataset_id,
                registered_version=request.registered_version,
                existing_model_id=request.existing_model_id,
                publish=request.publish,
                actor="admin",
            )
        except Exception as exc:
            raise HTTPException(502, f"ByteGenie discovery failed: {exc}") from exc

    job = create_semantic_job(str(cfg["id"]), actor="admin", engine="bytegenie")
    background.add_task(
        bg.discover_database,
        request.database,
        business_rules=request.business_rules,
        registered_dataset_id=request.registered_dataset_id,
        registered_version=request.registered_version,
        existing_model_id=request.existing_model_id,
        publish=request.publish,
        actor="admin",
        job_id=str(job["id"]),
    )
    return {"job_id": job["id"], "status": "queued", "engine": "bytegenie"}


@router.get("/engines/jobs/{job_id}")
def get_job(job_id: str) -> dict[str, Any]:
    """Return status, streamed progress events, and result for a semantic discovery job."""
    job = fetch_semantic_job(job_id)
    if not job:
        raise HTTPException(404, "Job not found.")
    out = dict(job)
    if out.get("created") is not None:
        out["created"] = out["created"].isoformat()
    return out


@router.get("/engines/databases/{database_name}/jobs")
def list_database_jobs(database_name: str) -> list[dict[str, Any]]:
    """Return recent semantic discovery jobs for *database_name*."""
    cfg = fetch_database_semantic_config(database_name)
    if not cfg:
        raise HTTPException(404, f"Database {database_name!r} not found.")
    jobs = fetch_database_jobs(str(cfg["id"]))
    for j in jobs:
        if j.get("created") is not None:
            j["created"] = j["created"].isoformat()
    return jobs


@router.get("/engines/databases/{database_name}/calculations")
def list_database_calculations(database_name: str) -> list[dict[str, Any]]:
    """Return formal calculations (metrics, calculated columns, constraints) with KaTeX formulas."""
    cfg = fetch_database_semantic_config(database_name)
    if not cfg:
        raise HTTPException(404, f"Database {database_name!r} not found.")
    calcs = fetch_database_calculations(str(cfg["id"]))
    for c in calcs:
        if c.get("created") is not None:
            c["created"] = c["created"].isoformat()
    return calcs


@router.post("/engines/databases/{database_name}/publish")
def publish_database_model(database_name: str) -> dict[str, Any]:
    """Publish *database_name*'s ByteGenie model via POST /v1/semantic-models/{id}/publish."""
    if not bg.configured():
        raise HTTPException(409, "ByteGenie is not configured.")
    try:
        out = bg.publish_database(database_name)
        if out.get("config"):
            out["config"] = _serialize_configs([out["config"]])[0]
        return out
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc
    except Exception as exc:
        raise HTTPException(502, f"ByteGenie publish failed: {exc}") from exc


@router.post("/engines/verify")
def verify_database_rule(request: VerifyRuleRequest) -> dict[str, Any]:
    """Verify a natural-language business rule against a database's ByteGenie model via /v1."""
    if not bg.configured():
        raise HTTPException(409, "ByteGenie is not configured.")
    try:
        return bg.verify_rule(request.database, request.rule)
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc
    except Exception as exc:
        raise HTTPException(502, f"ByteGenie verification failed: {exc}") from exc


@router.post("/engines/databases/{database_name}/validate")
def validate_database_semantics(database_name: str, limit: int = 500) -> dict[str, Any]:
    """Run bounded SQL validation checks (PKs, semantic FKs, join cardinalities, metrics, rules)."""
    from auto_ontology.server.validation import validate_database

    if not 1 <= limit <= 2000:
        raise HTTPException(422, "limit must be between 1 and 2000")
    try:
        return validate_database(database_name, limit=limit)
    except LookupError as exc:
        raise HTTPException(404, str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc
    except Exception as exc:
        raise HTTPException(502, f"Validation failed: {exc}") from exc
