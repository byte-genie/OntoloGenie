# SPDX-License-Identifier: Apache-2.0
"""Idempotent PostgreSQL startup seeder for the bundled dynamics-zoho-hrstop benchmark dataset."""

from __future__ import annotations

import csv
import gzip
import json
import logging
import os
import secrets
from datetime import date, timedelta
from pathlib import Path
from typing import Any
from urllib.parse import parse_qs, unquote, urlsplit

import psycopg
from psycopg import sql as psql

from auto_ontology.env import load_env
from auto_ontology.infra.postgres import get_postgres_connection_string

logger = logging.getLogger(__name__)

DEMO_DB_NAME = "dynamics_zoho_hrstop"
DEMO_SEARCH_PATH = "dynamics,zoho,hrstop,public"
READER_ROLE = "demo_reader"
DEMO_ROOT = (
    Path(__file__).resolve().parent.parent / "demo_data" / "dynamics_zoho_hrstop"
)

PG_TYPE_MAP = {
    "integer": "BIGINT",
    "real": "DOUBLE PRECISION",
    "boolean": "BOOLEAN",
    "string": "TEXT",
}

DZH_DESCRIPTION = (
    "Cross-system enterprise commercial, support, inventory, and workforce dataset "
    "combining Microsoft Dynamics 365 (accounts, contacts, opportunities, sales orders, "
    "purchase orders, invoices, service contracts, inventory spares), Zoho CRM "
    "(accounts, contacts, deals, quotes, invoices, support service tickets & SLAs), "
    "and HRStop (departments, employees, attendance, leaves, payroll)."
)


def _seed_enabled() -> bool:
    val = os.getenv("SEED_DEMO", "true").strip().lower()
    return val not in {"0", "false", "no", "off"}


def _coerce(raw: str | None, col_type: str, nullable: bool) -> Any:
    if raw is None:
        return None if nullable else ("" if col_type == "string" else None)
    val = raw.strip()
    if val == "":
        if nullable:
            return None
        if col_type == "string":
            return ""
        raise ValueError(f"Empty cell for non-nullable {col_type} column")
    if col_type == "string":
        return raw
    if col_type == "integer":
        return int(val)
    if col_type == "real":
        return float(val)
    if col_type == "boolean":
        low = val.lower()
        if low in {"true", "1"}:
            return True
        if low in {"false", "0"}:
            return False
        raise ValueError(f"Invalid boolean cell: {raw!r}")
    return raw


def _read_rows(
    path: Path, columns: dict[str, Any]
) -> tuple[list[str], list[tuple[Any, ...]]]:
    opener = (
        (lambda p: gzip.open(p, "rt", encoding="utf-8", newline=""))
        if path.suffix == ".gz"
        else (lambda p: p.open("r", encoding="utf-8", newline=""))
    )
    with opener(path) as handle:
        reader = csv.DictReader(handle)
        names = [c for c in (reader.fieldnames or list(columns)) if c in columns]
        rows = [
            tuple(
                _coerce(
                    row.get(c), columns[c]["type"], bool(columns[c].get("nullable"))
                )
                for c in names
            )
            for row in reader
        ]
    return names, rows


def _generate_dim_date_rows(
    start_iso: str = "2025-01-01", end_iso: str = "2027-12-31"
) -> list[tuple[Any, ...]]:
    cur_day = date.fromisoformat(start_iso)
    end_day = date.fromisoformat(end_iso)
    rows: list[tuple[Any, ...]] = []
    while cur_day <= end_day:
        rows.append(
            (
                cur_day.isoformat(),
                cur_day.year,
                (cur_day.month - 1) // 3 + 1,
                cur_day.month,
                cur_day.strftime("%B"),
                cur_day.day,
                cur_day.strftime("%A"),
                cur_day.weekday() >= 5,
            )
        )
        cur_day += timedelta(days=1)
    return rows


def _seed_tables_into_connection(
    dconn: psycopg.Connection,
    folder: Path,
    manifest: dict[str, Any],
    *,
    grant_reader_role: str | None = None,
    grant_db_name: str | None = None,
) -> int:
    schemas = sorted({spec.get("schema", "public") for spec in manifest.values()})
    created_tables = 0
    with dconn.cursor() as cur:
        for schema in schemas:
            if schema != "public":
                cur.execute(
                    psql.SQL("CREATE SCHEMA IF NOT EXISTS {}").format(
                        psql.Identifier(schema)
                    )
                )
        for tname, spec in sorted(manifest.items()):
            schema = spec.get("schema", "public")
            cur.execute("SELECT to_regclass(%s)", (f"{schema}.{tname}",))
            if cur.fetchone()[0] is not None:
                continue
            columns = spec["columns"]
            defs = [
                psql.SQL("{} {} {}").format(
                    psql.Identifier(cname),
                    psql.SQL(PG_TYPE_MAP[cspec["type"]]),
                    psql.SQL("" if cspec.get("nullable") else "NOT NULL"),
                )
                for cname, cspec in columns.items()
            ]
            if pk := spec.get("primary_key"):
                defs.append(
                    psql.SQL("PRIMARY KEY ({})").format(
                        psql.SQL(", ").join(psql.Identifier(c) for c in pk)
                    )
                )
            for uq in spec.get("unique_keys") or []:
                defs.append(
                    psql.SQL("UNIQUE ({})").format(
                        psql.SQL(", ").join(psql.Identifier(c) for c in uq)
                    )
                )
            cur.execute(
                psql.SQL("CREATE TABLE {}.{} ({})").format(
                    psql.Identifier(schema),
                    psql.Identifier(tname),
                    psql.SQL(", ").join(defs),
                )
            )
            names, rows = _read_rows(folder / spec["file"], columns)
            if rows:
                insert_q = psql.SQL("INSERT INTO {}.{} ({}) VALUES ({})").format(
                    psql.Identifier(schema),
                    psql.Identifier(tname),
                    psql.SQL(", ").join(psql.Identifier(c) for c in names),
                    psql.SQL(", ").join(psql.Placeholder() for _ in names),
                )
                cur.executemany(insert_q, rows)
            created_tables += 1

        # Seed auxiliary public.dim_date calendar table for starter queries
        cur.execute("SELECT to_regclass('public.dim_date')")
        if cur.fetchone()[0] is None:
            cur.execute(
                """
                CREATE TABLE public.dim_date (
                    date_key TEXT PRIMARY KEY,
                    year BIGINT NOT NULL,
                    quarter BIGINT NOT NULL,
                    month_number BIGINT NOT NULL,
                    month_name TEXT NOT NULL,
                    day_of_month BIGINT NOT NULL,
                    day_name TEXT NOT NULL,
                    is_weekend BOOLEAN NOT NULL
                )
                """
            )
            cur.executemany(
                """
                INSERT INTO public.dim_date
                    (date_key, year, quarter, month_number, month_name, day_of_month, day_name, is_weekend)
                VALUES (%s, %s, %s, %s, %s, %s, %s, %s)
                """,
                _generate_dim_date_rows(),
            )

        for tname, spec in sorted(manifest.items()):
            schema = spec.get("schema", "public")
            for fk in spec.get("foreign_keys") or []:
                cname = f"fk_{tname}_{'_'.join(fk['columns'])}"[:63]
                cur.execute(
                    """
                    SELECT 1 FROM pg_constraint c
                    JOIN pg_namespace n ON n.oid = c.connamespace
                    WHERE n.nspname = %s AND c.conname = %s
                    """,
                    (schema, cname),
                )
                if cur.fetchone():
                    continue
                cur.execute(
                    psql.SQL(
                        "ALTER TABLE {}.{} ADD CONSTRAINT {} FOREIGN KEY ({}) REFERENCES {}.{} ({})"
                    ).format(
                        psql.Identifier(schema),
                        psql.Identifier(tname),
                        psql.Identifier(cname),
                        psql.SQL(", ").join(psql.Identifier(c) for c in fk["columns"]),
                        psql.Identifier(schema),
                        psql.Identifier(fk["ref_table"]),
                        psql.SQL(", ").join(
                            psql.Identifier(c) for c in fk["ref_columns"]
                        ),
                    )
                )

        if grant_reader_role and grant_db_name:
            for schema in {"public", *schemas}:
                cur.execute(
                    psql.SQL("REVOKE CREATE ON SCHEMA {} FROM PUBLIC").format(
                        psql.Identifier(schema)
                    )
                )
            cur.execute(
                psql.SQL("GRANT CONNECT ON DATABASE {} TO {}").format(
                    psql.Identifier(grant_db_name), psql.Identifier(grant_reader_role)
                )
            )
            for schema in {"public", *schemas}:
                cur.execute(
                    psql.SQL("GRANT USAGE ON SCHEMA {} TO {}").format(
                        psql.Identifier(schema), psql.Identifier(grant_reader_role)
                    )
                )
                cur.execute(
                    psql.SQL("GRANT SELECT ON ALL TABLES IN SCHEMA {} TO {}").format(
                        psql.Identifier(schema), psql.Identifier(grant_reader_role)
                    )
                )
    dconn.commit()
    return created_tables


def seed_postgres_warehouse(
    *,
    host: str,
    port: str,
    admin_user: str,
    admin_password: str,
    admin_db: str,
    reader_password: str,
    folder: Path = DEMO_ROOT,
) -> int:
    """Create and populate the read-only ``dynamics_zoho_hrstop`` PostgreSQL database."""
    manifest = json.loads((folder / "tables.json").read_text(encoding="utf-8"))
    with (
        psycopg.connect(
            host=host,
            port=int(port),
            user=admin_user,
            password=admin_password,
            dbname=admin_db,
            autocommit=True,
        ) as conn,
        conn.cursor() as cur,
    ):
        cur.execute("SELECT 1 FROM pg_database WHERE datname = %s", (DEMO_DB_NAME,))
        if not cur.fetchone():
            cur.execute(
                psql.SQL("CREATE DATABASE {}").format(psql.Identifier(DEMO_DB_NAME))
            )
        cur.execute("SELECT 1 FROM pg_roles WHERE rolname = %s", (READER_ROLE,))
        if not cur.fetchone():
            cur.execute(
                psql.SQL(
                    "CREATE ROLE {} LOGIN PASSWORD {} NOSUPERUSER NOCREATEDB NOCREATEROLE"
                ).format(psql.Identifier(READER_ROLE), psql.Literal(reader_password))
            )
        else:
            cur.execute(
                psql.SQL("ALTER ROLE {} WITH LOGIN PASSWORD {}").format(
                    psql.Identifier(READER_ROLE), psql.Literal(reader_password)
                )
            )

    with psycopg.connect(
        host=host,
        port=int(port),
        user=admin_user,
        password=admin_password,
        dbname=DEMO_DB_NAME,
    ) as dconn:
        return _seed_tables_into_connection(
            dconn,
            folder,
            manifest,
            grant_reader_role=READER_ROLE,
            grant_db_name=DEMO_DB_NAME,
        )


def seed_managed_demo_url(demo_url: str, folder: Path = DEMO_ROOT) -> tuple[int, dict[str, Any]]:
    """Seed schemas and tables directly into a pre-provisioned managed Postgres URL."""
    norm_url = (
        "postgresql://" + demo_url[len("postgres://") :]
        if demo_url.startswith("postgres://")
        else demo_url
    )
    manifest = json.loads((folder / "tables.json").read_text(encoding="utf-8"))
    with psycopg.connect(norm_url) as dconn:
        created = _seed_tables_into_connection(dconn, folder, manifest)
    parsed = urlsplit(norm_url)
    qs = parse_qs(parsed.query)
    sslmode = (qs.get("sslmode") or [""])[0].strip()
    conn_payload: dict[str, Any] = {
        "type": "postgresql",
        "host": parsed.hostname or "localhost",
        "port": str(parsed.port or 5432),
        "user": unquote(parsed.username or ""),
        "password": unquote(parsed.password or ""),
        "database": DEMO_DB_NAME,
        "physical_database": parsed.path.lstrip("/") or DEMO_DB_NAME,
        "schemas": ["dynamics", "zoho", "hrstop"],
        "search_path": DEMO_SEARCH_PATH,
    }
    if sslmode:
        conn_payload["sslmode"] = sslmode
    return created, conn_payload


def register_demo_connection_payload(
    catalog_dsn: str,
    connection_payload: dict[str, Any],
    folder: Path = DEMO_ROOT,
) -> list[str]:
    """Idempotently upsert ``dynamics_zoho_hrstop`` in ``catalog_database``."""
    rules_path = folder / "business-rules.md"
    business_rules = (
        rules_path.read_text(encoding="utf-8").strip() if rules_path.is_file() else ""
    )
    with psycopg.connect(catalog_dsn) as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                INSERT INTO public.catalog_database
                    (name, description, connection, discovery_engine, business_rules)
                VALUES (%s, %s, %s::jsonb, %s, %s)
                ON CONFLICT (name) DO UPDATE SET
                    connection = EXCLUDED.connection,
                    description = COALESCE(NULLIF(public.catalog_database.description, ''), EXCLUDED.description),
                    business_rules = CASE
                        WHEN COALESCE(public.catalog_database.business_rules, '') = ''
                        THEN EXCLUDED.business_rules
                        ELSE public.catalog_database.business_rules
                    END
                """,
                (
                    DEMO_DB_NAME,
                    DZH_DESCRIPTION,
                    json.dumps(connection_payload),
                    "bytegenie",
                    business_rules,
                ),
            )
        conn.commit()
    return [DEMO_DB_NAME]


def register_demo_connections(
    *,
    catalog_host: str,
    catalog_port: str,
    admin_user: str,
    admin_password: str,
    catalog_db: str,
    warehouse_host: str,
    warehouse_port: str,
    reader_password: str,
    folder: Path = DEMO_ROOT,
) -> list[str]:
    """Idempotently register ``dynamics_zoho_hrstop`` in ``catalog_database``."""
    catalog_dsn = (
        f"postgresql://{admin_user}:{admin_password}@{catalog_host}:{catalog_port}/{catalog_db}"
    )
    connection_payload = {
        "type": "postgresql",
        "host": warehouse_host,
        "port": str(warehouse_port),
        "user": READER_ROLE,
        "password": reader_password,
        "database": DEMO_DB_NAME,
        "physical_database": DEMO_DB_NAME,
        "schemas": ["dynamics", "zoho", "hrstop"],
        "search_path": DEMO_SEARCH_PATH,
    }
    return register_demo_connection_payload(catalog_dsn, connection_payload, folder=folder)


def _existing_reader_password(catalog_dsn: str) -> str | None:
    try:
        with psycopg.connect(catalog_dsn) as conn, conn.cursor() as cur:
            cur.execute(
                "SELECT connection FROM public.catalog_database WHERE name IN (%s, %s) ORDER BY name LIMIT 1",
                (DEMO_DB_NAME, "dzh_bytegenie"),
            )
            row = cur.fetchone()
            if row and row[0]:
                data = json.loads(row[0]) if isinstance(row[0], str) else row[0]
                pw = str(data.get("password") or "").strip()
                if pw:
                    return pw
    except Exception:
        pass
    return None


def main() -> None:
    logging.basicConfig(
        level=logging.INFO,
        format="%(asctime)s %(levelname)s %(name)s: %(message)s",
    )
    load_env()
    if not _seed_enabled():
        logger.info("SEED_DEMO is disabled; skipping dynamics-zoho-hrstop seeding")
        return
    if not (DEMO_ROOT / "tables.json").is_file():
        logger.warning("Demo dataset folder %s not found; skipping", DEMO_ROOT)
        return

    catalog_dsn = get_postgres_connection_string()
    direct_demo_url = os.environ.get("DEMO_DATABASE_URL", "").strip()
    if direct_demo_url:
        created, conn_payload = seed_managed_demo_url(direct_demo_url)
        registered = register_demo_connection_payload(catalog_dsn, conn_payload)
        logger.info(
            "Managed demo seed complete: %d new table(s) loaded; catalog connections ready: %s",
            created,
            ", ".join(registered),
        )
        return

    parsed = urlsplit(catalog_dsn)
    host = os.environ.get("POSTGRES_HOST") or parsed.hostname or "localhost"
    port = os.environ.get("POSTGRES_PORT") or str(parsed.port or 5432)
    user = os.environ.get("POSTGRES_USER") or unquote(parsed.username or "postgres")
    password = os.environ.get("POSTGRES_PASSWORD") or unquote(parsed.password or "")
    catalog_db = (
        os.environ.get("POSTGRES_DATABASE") or parsed.path.lstrip("/") or "postgres"
    )
    warehouse_host = os.environ.get("DEMO_WAREHOUSE_HOST", host)
    warehouse_port = os.environ.get("DEMO_WAREHOUSE_PORT", port)

    reader_pw = _existing_reader_password(catalog_dsn) or secrets.token_urlsafe(24)

    created = seed_postgres_warehouse(
        host=host,
        port=port,
        admin_user=user,
        admin_password=password,
        admin_db=catalog_db,
        reader_password=reader_pw,
    )
    registered = register_demo_connections(
        catalog_host=host,
        catalog_port=port,
        admin_user=user,
        admin_password=password,
        catalog_db=catalog_db,
        warehouse_host=warehouse_host,
        warehouse_port=warehouse_port,
        reader_password=reader_pw,
    )
    logger.info(
        "Demo seed complete: %d new table(s) loaded in %s; catalog connections ready: %s",
        created,
        DEMO_DB_NAME,
        ", ".join(registered),
    )


if __name__ == "__main__":
    main()
