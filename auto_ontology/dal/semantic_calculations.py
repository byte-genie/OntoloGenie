# SPDX-License-Identifier: Apache-2.0

"""DAL reads and writes for formal semantic calculations, discovery jobs, and database ByteGenie metadata."""

from __future__ import annotations

from datetime import datetime, timezone
from typing import Any

from sqlalchemy import delete, or_, select, update

from auto_ontology.dal import schema as s
from auto_ontology.dal.session import store, write_transaction


def database_has_native_ontology(
    database_id: str, bytegenie_model_id: str | None = None
) -> bool:
    """Return True when *database_id* has a Native-compiled local ontology."""
    term_rows = store().query_read(
        select(s.table__term.c.term_id)
        .select_from(
            s.table__term.join(
                s.catalog_table, s.catalog_table.c.id == s.table__term.c.table_id
            ).join(
                s.catalog_schema,
                s.catalog_schema.c.id == s.catalog_table.c.schema_id,
            )
        )
        .where(s.catalog_schema.c.database_id == database_id)
        .limit(1)
    )
    if not term_rows:
        return False
    if not bytegenie_model_id:
        return True
    non_bg_fk = store().query_read(
        select(s.column__semantic_fk.c.column_id)
        .select_from(
            s.column__semantic_fk.join(
                s.catalog_column,
                s.catalog_column.c.id == s.column__semantic_fk.c.column_id,
            )
            .join(
                s.catalog_table,
                s.catalog_table.c.id == s.catalog_column.c.table_id,
            )
            .join(
                s.catalog_schema,
                s.catalog_schema.c.id == s.catalog_table.c.schema_id,
            )
        )
        .where(
            s.catalog_schema.c.database_id == database_id,
            or_(
                s.column__semantic_fk.c.method.is_(None),
                s.column__semantic_fk.c.method != "bytegenie",
            ),
        )
        .limit(1)
    )
    if non_bg_fk:
        return True
    native_jobs = store().query_read(
        select(s.semantic_job.c.id)
        .where(
            s.semantic_job.c.database_id == database_id,
            s.semantic_job.c.engine == "native",
            s.semantic_job.c.status == "completed",
        )
        .limit(1)
    )
    return bool(native_jobs)


def _enrich_config(row: dict[str, Any]) -> dict[str, Any]:
    out = dict(row)
    bg_id = out.get("bytegenie_model_id")
    out["has_bytegenie_model"] = bool(bg_id)
    try:
        out["has_native_model"] = database_has_native_ontology(str(out["id"]), bg_id)
    except Exception:
        out["has_native_model"] = False
    return out


def fetch_database_semantic_config(database_name: str) -> dict[str, Any] | None:
    """Return discovery engine and ByteGenie binding metadata for *database_name*."""
    rows = store().query_read(
        select(
            s.catalog_database.c.id,
            s.catalog_database.c.name,
            s.catalog_database.c.dialect,
            s.catalog_database.c.description,
            s.catalog_database.c.discovery_engine,
            s.catalog_database.c.business_rules,
            s.catalog_database.c.bytegenie_model_id,
            s.catalog_database.c.bytegenie_dataset_id,
            s.catalog_database.c.bytegenie_dataset_version,
            s.catalog_database.c.bytegenie_synced_at,
        ).where(
            or_(
                s.catalog_database.c.name == database_name,
                s.catalog_database.c.id == database_name,
            )
        )
    )
    return _enrich_config(dict(rows[0])) if rows else None


def fetch_all_database_semantic_configs() -> list[dict[str, Any]]:
    """Return discovery engine and ByteGenie binding metadata for every catalog database."""
    rows = store().query_read(
        select(
            s.catalog_database.c.id,
            s.catalog_database.c.name,
            s.catalog_database.c.dialect,
            s.catalog_database.c.description,
            s.catalog_database.c.discovery_engine,
            s.catalog_database.c.business_rules,
            s.catalog_database.c.bytegenie_model_id,
            s.catalog_database.c.bytegenie_dataset_id,
            s.catalog_database.c.bytegenie_dataset_version,
            s.catalog_database.c.bytegenie_synced_at,
        ).order_by(s.catalog_database.c.name)
    )
    return [_enrich_config(dict(r)) for r in rows]


def update_database_semantic_config(
    database_name: str,
    *,
    discovery_engine: str | None = None,
    business_rules: str | None = None,
    bytegenie_model_id: str | None = None,
    bytegenie_dataset_id: str | None = None,
    bytegenie_dataset_version: int | None = None,
    mark_synced: bool = False,
) -> dict[str, Any] | None:
    """Update discovery settings or ByteGenie metadata on *database_name*."""
    values: dict[str, Any] = {}
    if discovery_engine is not None:
        values["discovery_engine"] = discovery_engine
    if business_rules is not None:
        values["business_rules"] = business_rules
    if bytegenie_model_id is not None:
        values["bytegenie_model_id"] = bytegenie_model_id or None
    if bytegenie_dataset_id is not None:
        values["bytegenie_dataset_id"] = bytegenie_dataset_id or None
    if bytegenie_dataset_version is not None:
        values["bytegenie_dataset_version"] = bytegenie_dataset_version
    if mark_synced:
        values["bytegenie_synced_at"] = datetime.now(timezone.utc)
    if values:
        store().query_write(
            update(s.catalog_database)
            .where(s.catalog_database.c.name == database_name)
            .values(**values)
        )
    return fetch_database_semantic_config(database_name)


def replace_database_calculations(
    database_id: str,
    items: list[dict[str, Any]],
) -> list[dict[str, Any]]:
    """Replace all formal calculations belonging to *database_id* atomically."""
    with write_transaction():
        store().query_write(
            delete(s.semantic_calculation).where(
                s.semantic_calculation.c.database_id == database_id
            )
        )
        for item in items:
            store().query_write(
                s.semantic_calculation.insert().values(
                    database_id=database_id,
                    table_id=item.get("table_id"),
                    name=str(item["name"]),
                    kind=str(item["kind"]),
                    formula=str(item.get("formula") or ""),
                    latex=str(item.get("latex") or ""),
                    description=str(item.get("description") or ""),
                    scope=str(item.get("scope") or ""),
                    grain=str(item.get("grain") or ""),
                    data_type=str(item.get("data_type") or ""),
                    format=str(item.get("format") or ""),
                    dependencies=list(item.get("dependencies") or []),
                    certified=bool(item.get("certified", False)),
                )
            )
    return fetch_database_calculations(database_id)


def fetch_database_calculations(database_id: str) -> list[dict[str, Any]]:
    """Return all formal calculations belonging to *database_id*."""
    rows = store().query_read(
        select(
            s.semantic_calculation.c.id,
            s.semantic_calculation.c.database_id,
            s.semantic_calculation.c.table_id,
            s.catalog_table.c.name.label("table_name"),
            s.catalog_schema.c.name.label("schema_name"),
            s.semantic_calculation.c.name,
            s.semantic_calculation.c.kind,
            s.semantic_calculation.c.formula,
            s.semantic_calculation.c.latex,
            s.semantic_calculation.c.description,
            s.semantic_calculation.c.scope,
            s.semantic_calculation.c.grain,
            s.semantic_calculation.c.data_type,
            s.semantic_calculation.c.format,
            s.semantic_calculation.c.dependencies,
            s.semantic_calculation.c.certified,
            s.semantic_calculation.c.created,
        )
        .select_from(
            s.semantic_calculation.outerjoin(
                s.catalog_table,
                s.catalog_table.c.id == s.semantic_calculation.c.table_id,
            ).outerjoin(
                s.catalog_schema,
                s.catalog_schema.c.id == s.catalog_table.c.schema_id,
            )
        )
        .where(s.semantic_calculation.c.database_id == database_id)
        .order_by(s.semantic_calculation.c.kind, s.semantic_calculation.c.name)
    )
    return [dict(r) for r in rows]


def create_semantic_job(
    database_id: str,
    *,
    actor: str,
    engine: str,
) -> dict[str, Any]:
    """Create a queued semantic discovery/publish job."""
    rows = store().query_write(
        s.semantic_job.insert()
        .values(
            database_id=database_id,
            actor=actor,
            engine=engine,
            status="queued",
            events=[],
        )
        .returning(
            s.semantic_job.c.id,
            s.semantic_job.c.database_id,
            s.semantic_job.c.actor,
            s.semantic_job.c.engine,
            s.semantic_job.c.status,
            s.semantic_job.c.events,
            s.semantic_job.c.result,
            s.semantic_job.c.error,
            s.semantic_job.c.created,
        )
    )
    return dict(rows[0])


def append_semantic_job_event(job_id: str, message: str) -> None:
    """Append a progress event message to *job_id*."""
    current = fetch_semantic_job(job_id)
    if not current:
        return
    events = [*list(current.get("events") or []), message]
    store().query_write(
        update(s.semantic_job)
        .where(s.semantic_job.c.id == job_id)
        .values(status="running", events=events)
    )


def finish_semantic_job(
    job_id: str,
    *,
    status: str,
    result: dict[str, Any] | None = None,
    error: str | None = None,
) -> dict[str, Any] | None:
    """Mark *job_id* completed or failed."""
    store().query_write(
        update(s.semantic_job)
        .where(s.semantic_job.c.id == job_id)
        .values(status=status, result=result, error=error)
    )
    return fetch_semantic_job(job_id)


def fetch_semantic_job(job_id: str) -> dict[str, Any] | None:
    """Return *job_id* status, events, and result."""
    rows = store().query_read(
        select(
            s.semantic_job.c.id,
            s.semantic_job.c.database_id,
            s.semantic_job.c.actor,
            s.semantic_job.c.engine,
            s.semantic_job.c.status,
            s.semantic_job.c.events,
            s.semantic_job.c.result,
            s.semantic_job.c.error,
            s.semantic_job.c.created,
        ).where(s.semantic_job.c.id == job_id)
    )
    return dict(rows[0]) if rows else None


def fetch_database_jobs(database_id: str, limit: int = 20) -> list[dict[str, Any]]:
    """Return recent semantic jobs for *database_id*."""
    rows = store().query_read(
        select(
            s.semantic_job.c.id,
            s.semantic_job.c.database_id,
            s.semantic_job.c.actor,
            s.semantic_job.c.engine,
            s.semantic_job.c.status,
            s.semantic_job.c.events,
            s.semantic_job.c.result,
            s.semantic_job.c.error,
            s.semantic_job.c.created,
        )
        .where(s.semantic_job.c.database_id == database_id)
        .order_by(s.semantic_job.c.created.desc())
        .limit(limit)
    )
    return [dict(r) for r in rows]
