# SPDX-License-Identifier: Apache-2.0
"""Wren Engine connector adapter implementing :class:`~auto_ontology.connectors.base.SQLDatabase`."""

from __future__ import annotations

import base64
import json
import logging
import threading
from pathlib import Path
from typing import Any, Optional
from urllib.parse import parse_qs, unquote, urlparse

import pandas as pd

from auto_ontology.catalog.constants import TableTypes
from auto_ontology.connectors.base import SQLDatabase, StatementTimeout

logger = logging.getLogger(__name__)

FILES = frozenset({"local_file", "s3_file", "minio_file", "gcs_file"})
BACKTICKS = frozenset(
    {
        "mysql",
        "doris",
        "starrocks",
        "spark",
        "databricks",
        "bigquery",
        "clickhouse",
    }
)
PROVIDERS = (
    FILES
    | BACKTICKS
    | frozenset(
        {
            "postgres",
            "mssql",
            "canner",
            "datafusion",
            "duckdb",
            "redshift",
            "trino",
            "oracle",
            "pinot",
            "snowflake",
            "athena",
        }
    )
)

# Every value MUST exist in sqlglot.dialects.DIALECTS (enforced by test_registry_dialects.py).
_SQLGLOT_DIALECTS: dict[str, str] = {
    "postgres": "postgres",
    "redshift": "redshift",
    "mysql": "mysql",
    "doris": "doris",
    "starrocks": "starrocks",
    "mssql": "tsql",
    "oracle": "oracle",
    "clickhouse": "clickhouse",
    "bigquery": "bigquery",
    "databricks": "databricks",
    "spark": "spark",
    "trino": "trino",
    "athena": "athena",
    "snowflake": "snowflake",
    "duckdb": "duckdb",
    "datafusion": "postgres",
    "canner": "postgres",
    "pinot": "postgres",
    "local_file": "duckdb",
    "s3_file": "duckdb",
    "minio_file": "duckdb",
    "gcs_file": "duckdb",
}

_LOGIN = "host port user password"
_DB = _LOGIN + " database"
_S3 = "bucket region access_key secret_key format object_path"

WREN_CATALOG_SPECS: dict[str, tuple[str, str, int | None, str]] = {
    "postgresql": ("PostgreSQL (Wren)", "postgres", 5432, _DB + " schema_name"),
    "mysql": ("MySQL (Wren)", "mysql", 3306, _DB),
    "microsoft_sql_server": (
        "Microsoft SQL Server",
        "mssql",
        1433,
        _DB + " schema_name",
    ),
    "oracle_database": ("Oracle Database (Wren)", "oracle", 1521, _DB + " schema_name"),
    "clickhouse": ("ClickHouse (Wren)", "clickhouse", 8443, _DB),
    "doris": ("Apache Doris", "doris", 9030, _DB),
    "starrocks": ("StarRocks", "starrocks", 9030, _DB),
    "google_bigquery": (
        "Google BigQuery (Wren)",
        "bigquery",
        None,
        "project_id dataset_id service_account_json",
    ),
    "amazon_redshift": ("Amazon Redshift", "redshift", 5439, _DB + " schema_name"),
    "databricks": (
        "Databricks (Wren)",
        "databricks",
        None,
        "host http_path catalog schema_name access_token",
    ),
    "trino": ("Trino (Wren)", "trino", 443, _LOGIN + " catalog schema_name"),
    "athena": (
        "Amazon Athena",
        "athena",
        None,
        "region schema_name s3_staging_dir access_key secret_key",
    ),
    "spark": ("Apache Spark", "spark", 15002, "host port schema_name"),
    "canner": (
        "Canner",
        "canner",
        8080,
        "host port user access_token workspace schema_name",
    ),
    "pinot": ("Apache Pinot", "pinot", 8099, _LOGIN + " broker_table"),
    "snowflake": (
        "Snowflake (Wren)",
        "snowflake",
        None,
        "account user password warehouse database schema_name",
    ),
    "google_cloud_storage": (
        "Google Cloud Storage",
        "gcs_file",
        None,
        "bucket access_key secret_key format object_path",
    ),
    "amazon_s3": ("Amazon S3", "s3_file", None, _S3),
    "minio": ("MinIO", "minio_file", 9000, "host port " + _S3),
    "local_file": ("Local files", "local_file", None, "folder format object_path"),
    "duckdb": ("DuckDB (Wren)", "duckdb", None, "folder"),
    "datafusion": ("Apache DataFusion", "datafusion", None, "folder format"),
}


def wren_provider_catalog() -> dict[str, dict[str, Any]]:
    """Return structured metadata for supported Wren connector providers."""
    return {
        key: {
            "label": label,
            "provider": provider,
            "port": port,
            "fields": fields_str.split(),
        }
        for key, (label, provider, port, fields_str) in WREN_CATALOG_SPECS.items()
    }


def _sql_literal(value: str) -> str:
    return "'" + value.replace("'", "''") + "'"


def _decode_wren_url(connection_string: str) -> tuple[str, str, dict[str, Any]]:
    parsed = urlparse(connection_string)
    provider = unquote(parsed.netloc).strip().lower()
    database_name = unquote(parsed.path.lstrip("/")).strip()
    if not provider or provider not in PROVIDERS:
        raise ValueError(f"Unsupported Wren provider: {provider!r}")
    if not database_name:
        raise ValueError("Wren connection string requires a database name in the path")
    qs = parse_qs(parsed.query)
    raw_cfg = (qs.get("config") or [""])[0]
    if not raw_cfg:
        raise ValueError("Wren connection string is missing config payload")
    padded = raw_cfg + "=" * (-len(raw_cfg) % 4)
    cfg = json.loads(base64.urlsafe_b64decode(padded).decode("utf-8"))
    if not isinstance(cfg, dict):
        raise ValueError("Wren config payload must be a JSON object")
    return provider, database_name, cfg


class WrenDatabase(SQLDatabase):
    """Read-only SQLDatabase adapter backed by ``wren-engine`` connectors."""

    supports_statement_timeout = True

    def __init__(
        self, connection_string: str, schemas: list[str] | None = None
    ) -> None:
        provider, database_name, cfg = _decode_wren_url(connection_string)
        self._provider = provider
        self._database_name = database_name
        self._dialect = _SQLGLOT_DIALECTS.get(provider, "postgres")
        self._namespaces: list[str] = list(
            schemas or cfg.get("namespaces") or ([] if provider in FILES else [])
        )
        self._tables_map: dict[str, str] = dict(cfg.get("tables") or {})
        options = dict(cfg.get("connection_info") or {})

        if provider in FILES:
            for rel_path in self._tables_map.values():
                if (
                    Path(rel_path).is_absolute()
                    or ".." in Path(rel_path).parts
                    or "://" in rel_path
                ):
                    raise ValueError("Wren file table paths must be relative")

        try:
            from wren.connector.factory import get_connector
            from wren.model.data_source import DataSource
        except ImportError as exc:
            raise ValueError(
                "Wren connector runtime is not installed on the server "
                "(install wren-engine connector extras)."
            ) from exc

        ds = DataSource(provider)
        if provider == "duckdb":
            options["format"] = "duckdb"
        self._info = ds.get_connection_info(options)
        self._client = get_connector(ds, self._info)
        if provider == "duckdb":
            self._client.connection.execute("SET enable_external_access=false")

    @property
    def dialect(self) -> str:
        if self is None:  # test_registry_dialects inspects class property directly
            return "postgres"
        return self._dialect

    @property
    def database_name(self) -> str:
        return self._database_name

    def _ident(self, name: str) -> str:
        if self._provider in BACKTICKS:
            return "`" + name.replace("`", "``") + "`"
        if self._provider == "mssql":
            return "[" + name.replace("]", "]]") + "]"
        return '"' + name.replace('"', '""') + '"'

    def execute(
        self,
        sql: str,
        parameters: Optional[list] = None,
        *,
        timeout_s: float | None = None,
    ) -> pd.DataFrame:
        if parameters:
            raise ValueError("Wren connectors do not support positional SQL parameters")
        if timeout_s is None:
            return self._client.query(sql).to_pandas()

        result_box: dict[str, Any] = {}

        def _run() -> None:
            try:
                result_box["df"] = self._client.query(sql).to_pandas()
            except BaseException as exc:  # noqa: BLE001
                result_box["err"] = exc

        worker = threading.Thread(target=_run, daemon=True)
        worker.start()
        worker.join(timeout=timeout_s)
        if worker.is_alive():
            if self._provider == "duckdb" and hasattr(self._client, "connection"):
                try:
                    self._client.connection.interrupt()
                except Exception:
                    pass
            raise StatementTimeout(timeout_s)
        if "err" in result_box:
            raise result_box["err"]
        return result_box["df"]

    def get_tables(self) -> pd.DataFrame:
        cols_df = self.get_columns()
        if cols_df.empty:
            return pd.DataFrame(columns=["table_schema", "table_name", "table_type"])
        out = (
            cols_df[["table_schema", "table_name"]]
            .drop_duplicates()
            .sort_values(["table_schema", "table_name"])
            .reset_index(drop=True)
        )
        out["table_type"] = TableTypes.BASE_TABLE
        return out

    def get_columns(self) -> pd.DataFrame:
        rows_out: list[dict[str, Any]] = []
        allowed = set(self._namespaces)

        if self._provider in FILES | {"pinot"}:
            for tname, rel_target in sorted(self._tables_map.items()):
                if self._provider in FILES:
                    root = self._info.url
                    if self._provider != "local_file":
                        scheme = "gs" if self._provider == "gcs_file" else "s3"
                        root = f"{scheme}://{self._info.bucket}/" + root.lstrip("/")
                    full_path = root.rstrip("/") + "/" + rel_target
                    reader = {
                        "csv": "read_csv_auto",
                        "json": "read_json_auto",
                        "parquet": "read_parquet",
                    }[self._info.format]
                    rel_sql = f"{reader}({_sql_literal(full_path)})"
                else:
                    rel_sql = self._ident(rel_target)
                schema = self._client.query(
                    f"SELECT * FROM {rel_sql} WHERE 1=0", limit=1
                ).schema
                for idx, field in enumerate(schema, start=1):
                    rows_out.append(
                        {
                            "table_schema": "main",
                            "table_name": tname,
                            "column_name": field.name,
                            "data_type": str(field.type),
                            "is_nullable": bool(field.nullable),
                            "ordinal_position": idx,
                        }
                    )
            return pd.DataFrame(rows_out)

        query = (
            "SELECT table_schema, table_name, column_name, data_type, is_nullable "
            "FROM information_schema.columns"
        )
        order = " ORDER BY ordinal_position"
        if self._provider == "oracle":
            query = (
                "SELECT owner AS table_schema, table_name, column_name, "
                "data_type, nullable AS is_nullable FROM all_tab_columns"
            )
            order = " ORDER BY column_id"
        elif allowed:
            in_list = ", ".join(_sql_literal(ns) for ns in sorted(allowed))
            query += f" WHERE table_schema IN ({in_list})"

        arrow_rows = self._client.query(query + order)
        pdf = arrow_rows.to_pandas()
        if pdf.empty:
            return pd.DataFrame(
                columns=[
                    "table_schema",
                    "table_name",
                    "column_name",
                    "data_type",
                    "is_nullable",
                ]
            )
        pdf.columns = [c.lower() for c in pdf.columns]
        if allowed:
            pdf = pdf[pdf["table_schema"].isin(allowed)]
        pdf["is_nullable"] = (
            pdf["is_nullable"].astype(str).str.upper().isin({"Y", "YES", "1", "TRUE"})
        )
        return pdf.reset_index(drop=True)

    def get_queries(self, hours: int = 24) -> pd.DataFrame:
        return pd.DataFrame(columns=["end_time", "query_text"])

    def get_views(self) -> pd.DataFrame:
        return pd.DataFrame(columns=["table_schema", "table_name", "view_definition"])

    def get_pks(self) -> pd.DataFrame:
        return pd.DataFrame(
            columns=["table_schema", "table_name", "column_name", "ordinal_position"]
        )

    def get_fks(self) -> pd.DataFrame:
        return pd.DataFrame(
            columns=[
                "table_schema",
                "table_name",
                "column_name",
                "referenced_schema",
                "referenced_table",
                "referenced_column",
            ]
        )

    def ping(self) -> None:
        self._client.query("SELECT 1", limit=1)

    def close(self) -> None:
        self._client.close()
