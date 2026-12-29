# SPDX-License-Identifier: Apache-2.0
from __future__ import annotations

import io
import json
import zipfile
from xml.etree import ElementTree as ET

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from auto_ontology.server.model_interchange import bi_exporters
from auto_ontology.server.model_interchange import router as model_router
from auto_ontology.server.model_interchange.schemas import (
    AutoOntologyModelDocument,
    ExportRequest,
    ModelColumn,
    ModelColumnAttribute,
    ModelDatabase,
    ModelDataLayer,
    ModelFormat,
    ModelSchema,
    ModelSemanticFk,
    ModelSemanticLayer,
    ModelTable,
    ModelTerm,
)
from auto_ontology.server.validation import run_validation_checks


def _sample_triangle_document() -> AutoOntologyModelDocument:
    return AutoOntologyModelDocument(
        data_layer=ModelDataLayer(
            databases=[
                ModelDatabase(
                    id="db-1",
                    dialect="postgres",
                    schemas=[
                        ModelSchema(
                            id="sc-1",
                            name="dynamics",
                            database_name="dzh_bytegenie",
                            tables=[
                                ModelTable(
                                    id="t-acc",
                                    name="accounts",
                                    pk=["account_id"],
                                    columns=[
                                        ModelColumn(
                                            id="c-acc-id",
                                            name="account_id",
                                            type="varchar",
                                            is_nullable=False,
                                        ),
                                        ModelColumn(
                                            id="c-acc-name",
                                            name="account_name",
                                            type="varchar",
                                        ),
                                    ],
                                ),
                                ModelTable(
                                    id="t-ord",
                                    name="salesorders",
                                    pk=["order_id"],
                                    columns=[
                                        ModelColumn(
                                            id="c-ord-id",
                                            name="order_id",
                                            type="varchar",
                                            is_nullable=False,
                                        ),
                                        ModelColumn(
                                            id="c-ord-acc",
                                            name="account_id",
                                            type="varchar",
                                        ),
                                        ModelColumn(
                                            id="c-ord-date",
                                            name="order_date",
                                            type="date",
                                        ),
                                        ModelColumn(
                                            id="c-ord-amt",
                                            name="total_amount",
                                            type="numeric",
                                        ),
                                    ],
                                ),
                                ModelTable(
                                    id="t-inv",
                                    name="invoices",
                                    pk=["invoice_id"],
                                    columns=[
                                        ModelColumn(
                                            id="c-inv-id",
                                            name="invoice_id",
                                            type="varchar",
                                            is_nullable=False,
                                        ),
                                        ModelColumn(
                                            id="c-inv-ord",
                                            name="order_id",
                                            type="varchar",
                                        ),
                                        ModelColumn(
                                            id="c-inv-acc",
                                            name="account_id",
                                            type="varchar",
                                        ),
                                    ],
                                ),
                            ],
                        )
                    ],
                )
            ]
        ),
        semantic_layer=ModelSemanticLayer(
            terms=[
                ModelTerm(
                    id="tm-acc",
                    name="Account",
                    represents=["t-acc"],
                    columns_attributes=[
                        ModelColumnAttribute(
                            id="ca-acc-id", name="Account ID", column_id="c-acc-id"
                        )
                    ],
                ),
                ModelTerm(
                    id="tm-ord",
                    name="Sales Order",
                    represents=["t-ord"],
                    columns_attributes=[
                        ModelColumnAttribute(
                            id="ca-ord-id", name="Order ID", column_id="c-ord-id"
                        )
                    ],
                ),
                ModelTerm(
                    id="tm-inv",
                    name="Invoice",
                    represents=["t-inv"],
                    columns_attributes=[
                        ModelColumnAttribute(
                            id="ca-inv-id", name="Invoice ID", column_id="c-inv-id"
                        )
                    ],
                ),
            ],
            semantic_fks=[
                ModelSemanticFk(column_id="c-ord-acc", column_attribute_id="ca-acc-id"),
                ModelSemanticFk(column_id="c-inv-ord", column_attribute_id="ca-ord-id"),
                # Closes triangle (invoices -> salesorders -> accounts AND invoices -> accounts)
                ModelSemanticFk(column_id="c-inv-acc", column_attribute_id="ca-acc-id"),
            ],
        ),
    )


def _sample_calculations() -> list[dict]:
    return [
        {
            "table_id": "t-ord",
            "name": "Gross Order Revenue",
            "kind": "metric",
            "formula": "SUM(total_amount)",
            "latex": r"\sum \mathrm{total\_amount}",
            "description": "Sum of order total_amount",
            "format": "$#,0.00",
        },
        {
            "table_id": "t-ord",
            "name": "non_negative_order_rule",
            "kind": "constraint",
            "formula": "total_amount >= 0",
            "latex": r"\mathrm{total\_amount} \ge 0",
            "scope": "row",
        },
    ]


def test_powerbi_export_deactivates_cyclic_edge_and_builds_dax() -> None:
    doc = _sample_triangle_document()
    files, warnings = bi_exporters.package_bi_export(
        doc,
        ExportRequest(format=ModelFormat.POWERBI),
        _sample_calculations(),
    )
    assert "Ontolo.SemanticModel/model.bim" in files
    assert "views.sql" in files
    bim = json.loads(files["Ontolo.SemanticModel/model.bim"])
    rels = bim["model"]["relationships"]
    assert len(rels) == 3
    active_flags = [r["isActive"] for r in rels]
    assert active_flags.count(True) == 2
    assert active_flags.count(False) == 1
    assert any("isActive=false" in w for w in warnings)

    ord_tbl = next(t for t in bim["model"]["tables"] if t["name"] == "salesorders")
    assert ord_tbl["measures"][0]["expression"] == "SUM('salesorders'[total_amount])"


def test_tableau_dbt_sql_and_json_exports() -> None:
    doc = _sample_triangle_document()
    calcs = _sample_calculations()

    # JSON
    json_files, _ = bi_exporters.package_bi_export(
        doc, ExportRequest(format=ModelFormat.JSON), calcs
    )
    portable = json.loads(json_files["model.json"])
    assert len(portable["entities"]) == 3
    assert len(portable["calculations"]) == 2
    assert portable["calculations"][1]["latex"] == r"\mathrm{total\_amount} \ge 0"

    # Tableau
    tab_files, _ = bi_exporters.package_bi_export(
        doc, ExportRequest(format=ModelFormat.TABLEAU), calcs
    )
    tds_xml = tab_files["ao_salesorders.tds"]
    parsed_xml = ET.fromstring(tds_xml)
    assert parsed_xml.tag == "datasource"
    assert "SUM([total_amount])" in tds_xml

    # dbt
    dbt_files, _ = bi_exporters.package_bi_export(
        doc, ExportRequest(format=ModelFormat.DBT), calcs
    )
    schema_yml = json.loads(dbt_files["models/schema.yml"])
    ord_model = next(m for m in schema_yml["models"] if m["name"] == "ao_salesorders")
    assert ord_model["semantic_model"] == {"enabled": True}
    assert ord_model["agg_time_dimension"] == "order_date"
    assert len(ord_model["metrics"]) == 1

    # Jinja injection guard on dbt
    bad_doc = _sample_triangle_document()
    bad_doc.semantic_layer.terms[0].description = "{{ env_var('SECRET') }}"
    with pytest.raises(ValueError, match="Jinja"):
        bi_exporters.package_bi_export(bad_doc, ExportRequest(format=ModelFormat.DBT))

    # SQL
    sql_files, _ = bi_exporters.package_bi_export(
        doc, ExportRequest(format=ModelFormat.SQL), calcs
    )
    assert 'CREATE VIEW "public"."ao_salesorders"' in sql_files["views.sql"]


def test_export_router_serves_json_and_bi_zip(monkeypatch: pytest.MonkeyPatch) -> None:
    app = FastAPI()
    app.include_router(model_router.router, prefix="/api")
    client = TestClient(app)

    monkeypatch.setattr(
        model_router.service,
        "_export_document",
        lambda _req: _sample_triangle_document(),
    )
    monkeypatch.setattr(
        model_router.service,
        "_scoped_calculations",
        lambda _doc: _sample_calculations(),
    )

    res_json = client.post("/api/model/export", json={"format": "json"})
    assert res_json.status_code == 200
    assert res_json.headers["content-type"].startswith("application/json")
    assert len(res_json.json()["entities"]) == 3

    res_zip = client.post("/api/model/export", json={"format": "powerbi"})
    assert res_zip.status_code == 200
    assert res_zip.headers["content-type"] == "application/zip"
    with zipfile.ZipFile(io.BytesIO(res_zip.content)) as zf:
        assert "Ontolo.SemanticModel/model.bim" in zf.namelist()
        assert "compatibility.txt" in zf.namelist()


def test_sql_validation_engine_checks_keys_joins_metrics_and_rules() -> None:
    entities = [
        {
            "alias": "accounts",
            "pk": ["id"],
            "columns": [{"name": "id", "type": "integer"}],
        },
        {
            "alias": "orders",
            "pk": ["order_id"],
            "columns": [
                {"name": "order_id", "type": "integer"},
                {"name": "account_id", "type": "integer"},
                {"name": "amount", "type": "decimal"},
            ],
        },
    ]
    relationships = [
        {
            "left": "orders",
            "right": "accounts",
            "columns": ["account_id"],
            "references": ["id"],
            "cardinality": "many_to_one",
            "active": True,
        }
    ]
    metrics = [
        {
            "name": "Total Sales",
            "entity": "orders",
            "aggregation": "sum",
            "column": "amount",
        }
    ]
    rules = [
        {
            "name": "positive_amount",
            "description": "Order amount must be non-negative",
            "entity": "orders",
            "column": "amount",
            "operator": ">=",
            "value": "0",
        }
    ]

    clean_report = run_validation_checks(
        entities=entities,
        relationships=relationships,
        metrics=metrics,
        rules=rules,
        rows_by_entity={
            "accounts": [{"id": 1}, {"id": 2}],
            "orders": [
                {"order_id": 10, "account_id": 1, "amount": "150.25"},
                {"order_id": 11, "account_id": 2, "amount": "49.75"},
            ],
        },
        limit=500,
    )
    assert clean_report["passed"] is True
    assert clean_report["metrics"][0]["value"] == "200.00"

    failing_report = run_validation_checks(
        entities=entities,
        relationships=relationships,
        metrics=metrics,
        rules=rules,
        rows_by_entity={
            "accounts": [{"id": 1}, {"id": 1}],  # duplicate PK + cardinality violation
            "orders": [
                {
                    "order_id": 10,
                    "account_id": 99,
                    "amount": "-5.00",
                },  # rule violation + orphan FK
            ],
        },
        limit=500,
    )
    assert failing_report["passed"] is False
    msgs = [i["message"] for i in failing_report["issues"]]
    assert any("Primary key contains nulls or duplicates" in m for m in msgs)
    assert any("Cardinality violation" in m for m in msgs)
    assert any("violations among" in m for m in msgs)
    assert any("unmatched keys" in m for m in msgs)
