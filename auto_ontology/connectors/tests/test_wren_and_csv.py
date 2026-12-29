# SPDX-License-Identifier: Apache-2.0
from __future__ import annotations

import base64
import json
import time
from pathlib import Path
from unittest.mock import MagicMock, patch

import pyarrow as pa
import pytest

from auto_ontology import demo_seed
from auto_ontology.connectors.base import StatementTimeout
from auto_ontology.connectors.connection_string_factory import build_connection_string
from auto_ontology.connectors.duckdb import DuckDBDatabase
from auto_ontology.connectors.postgres import _split_metadata_database
from auto_ontology.connectors.registry import redact_connection_string
from auto_ontology.connectors.wren import WrenDatabase, wren_provider_catalog
from auto_ontology.server.connections.service import materialize_csv_to_duckdb


def test_postgres_physical_and_metadata_database_aliasing() -> None:
    url = build_connection_string(
        {
            "type": "postgresql",
            "host": "postgres",
            "port": "5432",
            "user": "demo_reader",
            "password": "secret",
            "database": "dzh_bytegenie",
            "physical_database": "dynamics_zoho_hrstop",
        }
    )
    assert "/dynamics_zoho_hrstop?metadata_database=dzh_bytegenie" in url
    clean_uri, meta_db = _split_metadata_database(url)
    assert meta_db == "dzh_bytegenie"
    assert "metadata_database" not in clean_uri
    assert clean_uri.endswith("/dynamics_zoho_hrstop")


def test_wren_connection_string_redaction_and_execution() -> None:
    catalog = wren_provider_catalog()
    assert "postgresql" in catalog
    assert "amazon_redshift" in catalog
    assert "google_bigquery" in catalog

    cs = build_connection_string(
        {
            "type": "wren",
            "database": "erp_wren",
            "provider": "redshift",
            "schemas": ["sales"],
            "connection_info": {
                "host": " warehouse.internal ",
                "password": "topsecret",
            },
        }
    )
    redacted = redact_connection_string(cs)
    assert "topsecret" not in redacted
    assert "config=***" in redacted

    fake_ds_cls = MagicMock()
    fake_client = MagicMock()
    cols_arrow = pa.table(
        {
            "table_schema": ["sales", "sales"],
            "table_name": ["orders", "orders"],
            "column_name": ["order_id", "amount"],
            "data_type": ["varchar", "numeric"],
            "is_nullable": ["NO", "YES"],
        }
    )
    fake_client.query.return_value = cols_arrow

    with patch.dict(
        "sys.modules",
        {
            "wren": MagicMock(),
            "wren.connector": MagicMock(),
            "wren.connector.factory": MagicMock(
                get_connector=lambda ds, info: fake_client
            ),
            "wren.model": MagicMock(),
            "wren.model.data_source": MagicMock(DataSource=fake_ds_cls),
        },
    ):
        db = WrenDatabase(cs)
        assert db.database_name == "erp_wren"
        assert db.dialect == "redshift"
        cols = db.get_columns()
        assert list(cols["column_name"]) == ["order_id", "amount"]
        assert list(cols["is_nullable"]) == [False, True]
        tables = db.get_tables()
        assert len(tables) == 1
        assert tables.iloc[0]["table_name"] == "orders"

        fake_client.query.side_effect = lambda _sql: (time.sleep(0.5), cols_arrow)[1]
        with pytest.raises(StatementTimeout):
            db.execute("SELECT 1", timeout_s=0.05)


def test_csv_materialization_preserves_leading_zero_identifiers(tmp_path: Path) -> None:
    csv_raw = b"account_code,amount,active\n001,125.50,true\n002,300.00,false\n"
    db_file = materialize_csv_to_duckdb(
        database_name="uploaded_accounts",
        table_name="accounts",
        csv_bytes=csv_raw,
        target_dir=tmp_path,
    )
    cs = build_connection_string(
        {
            "type": "duckdb",
            "database": "uploaded_accounts",
            "path": str(db_file),
        }
    )
    with DuckDBDatabase(cs) as conn:
        assert conn.database_name == "uploaded_accounts"
        df = conn.execute(
            "SELECT account_code, amount, active FROM main.accounts ORDER BY account_code"
        )
        assert list(df["account_code"]) == ["001", "002"]
        assert list(df["amount"]) == [125.5, 300.0]
        assert list(df["active"]) == [True, False]


def test_csv_materialization_rejects_ragged_or_duplicate_headers(
    tmp_path: Path,
) -> None:
    with pytest.raises(ValueError, match="distinct"):
        materialize_csv_to_duckdb(
            database_name="bad_db",
            table_name="data",
            csv_bytes=b"id,id\n1,2\n",
            target_dir=tmp_path,
        )
    with pytest.raises(ValueError, match="row length"):
        materialize_csv_to_duckdb(
            database_name="bad_db",
            table_name="data",
            csv_bytes=b"id,name\n1,Alice,extra\n",
            target_dir=tmp_path,
        )


def test_demo_seed_bundle_integrity() -> None:
    assert demo_seed.DEMO_ROOT.is_dir()
    manifest = json.loads((demo_seed.DEMO_ROOT / "tables.json").read_text("utf-8"))
    assert len(manifest) == 19
    schemas = {spec["schema"] for spec in manifest.values()}
    assert schemas == {"dynamics", "zoho", "hrstop"}
    rules = (demo_seed.DEMO_ROOT / "business-rules.md").read_text("utf-8")
    assert len(rules) > 500
    # Verify all 19 .csv.gz files exist and parse cleanly through _read_rows
    total_rows = 0
    for tname, spec in manifest.items():
        gz_path = demo_seed.DEMO_ROOT / spec["file"]
        assert gz_path.is_file(), f"Missing {tname}: {gz_path}"
        names, rows = demo_seed._read_rows(gz_path, spec["columns"])
        assert names
        assert len(rows) > 0
        total_rows += len(rows)
    assert total_rows > 1000
    assert base64.b64encode(b"ok") == b"b2s="
