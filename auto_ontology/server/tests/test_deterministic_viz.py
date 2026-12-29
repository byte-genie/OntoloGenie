# SPDX-FileCopyrightText: Copyright (c) 2026, ByteGenie.
# SPDX-License-Identifier: Apache-2.0

"""Unit tests for deterministic zero-LLM ResultChart / KPI inference."""

from __future__ import annotations

import json
import unittest

from auto_ontology.retrieval.text_to_sql.visualization.deterministic import (
    compile_bytegenie_chart_specs,
    infer_deterministic_charts,
)


class DeterministicVisualizationTests(unittest.TestCase):
    def test_single_row_returns_kpi_tiles_with_currency_format(self) -> None:
        rows = [{"gross_revenue": 1250000.5, "outstanding_ar": 84200, "active_accounts": 14}]
        specs = infer_deterministic_charts(
            "What is our gross revenue and outstanding AR across active accounts?",
            "SELECT ...",
            [json.dumps(rows)],
        )
        self.assertIsNotNone(specs)
        assert specs is not None
        self.assertEqual(len(specs), 1)
        kpis = specs[0]["kpis"]
        self.assertEqual(len(kpis), 3)
        self.assertTrue(kpis[0]["value"].startswith("$"))

    def test_temporal_series_returns_line_chart(self) -> None:
        rows = [
            {"invoice_month": "2026-01", "recognized_revenue": 120000},
            {"invoice_month": "2026-02", "recognized_revenue": 145000},
            {"invoice_month": "2026-03", "recognized_revenue": 162000},
        ]
        specs = infer_deterministic_charts(
            "Show monthly recognized revenue trend",
            "SELECT ...",
            rows,
        )
        self.assertIsNotNone(specs)
        assert specs is not None
        self.assertEqual(specs[0]["type"], "line")
        self.assertEqual(specs[0]["y"]["format"], "currency")
        self.assertTrue(len(specs[0].get("kpis") or []) >= 1)

    def test_multi_measure_category_returns_grouped_bar(self) -> None:
        rows = [
            {"customer": "Acme Corp", "gross_billed": 95000, "outstanding_ar": 22000},
            {"customer": "Globex", "gross_billed": 74000, "outstanding_ar": 11000},
            {"customer": "Initech", "gross_billed": 61000, "outstanding_ar": 0},
        ]
        specs = infer_deterministic_charts(
            "What has been invoiced vs outstanding AR by customer?",
            "SELECT ...",
            rows,
        )
        self.assertIsNotNone(specs)
        assert specs is not None
        self.assertEqual(specs[0]["type"], "grouped-bar")
        self.assertEqual(len(specs[0]["series"]), 2)

    def test_wide_detail_listing_falls_back_to_table(self) -> None:
        rows = [
            {
                "po_number": "PO-101",
                "vendor": "Bosch",
                "sku": "SKU-1",
                "promised_eta": "2026-05-01",
                "status": "Delayed",
                "outstanding_qty": 25,
            },
            {
                "po_number": "PO-102",
                "vendor": "Siemens",
                "sku": "SKU-2",
                "promised_eta": "2026-05-04",
                "status": "Open",
                "outstanding_qty": 10,
            },
        ]
        specs = infer_deterministic_charts(
            "Which purchase orders have an outstanding quantity > 0 with PO number, vendor, SKU, promised ETA, and status?",
            "SELECT ...",
            rows,
        )
        self.assertIsNone(specs)

    def test_incompatible_currency_and_quantity_measures_split_cleanly(self) -> None:
        rows = [
            {"category": "Turbines", "inventory_valuation": 31000000, "available_quantity": 12400},
            {"category": "Sensors", "inventory_valuation": 18500000, "available_quantity": 24800},
            {"category": "Valves", "inventory_valuation": 9060000, "available_quantity": 10000},
        ]
        specs = infer_deterministic_charts(
            "What is our spare parts inventory valuation and available quantity by category?",
            "SELECT ...",
            rows,
        )
        self.assertIsNotNone(specs)
        assert specs is not None
        self.assertEqual(len(specs), 2)
        self.assertEqual(specs[0]["y"]["format"], "currency")
        self.assertIn(specs[1]["y"]["format"], ("compact", "number"))
        kpis = specs[0]["kpis"]
        self.assertTrue(kpis[0]["value"].startswith("$"))
        self.assertFalse(kpis[1]["value"].startswith("$"))

    def test_compile_bytegenie_chart_specs_respects_table_only_and_titles(self) -> None:
        rows = [
            {"stage": "Qualification", "weighted_pipeline": 180000},
            {"stage": "Proposal", "weighted_pipeline": 340000},
            {"stage": "Negotiation", "weighted_pipeline": 510000},
        ]
        handled_tbl, tbl_specs = compile_bytegenie_chart_specs(
            [{"chart_type": "table_only"}],
            rows,
            question="Show pipeline by stage as a table only",
        )
        self.assertTrue(handled_tbl)
        self.assertIsNone(tbl_specs)

        handled_chart, chart_specs = compile_bytegenie_chart_specs(
            [
                {
                    "chart_type": "funnel",
                    "title": "Weighted Pipeline by Sales Stage",
                    "x": "stage",
                    "y": ["weighted_pipeline"],
                }
            ],
            rows,
            question="What is our weighted sales pipeline by stage?",
        )
        self.assertTrue(handled_chart)
        self.assertIsNotNone(chart_specs)
        assert chart_specs is not None
        self.assertEqual(chart_specs[0]["type"], "hbar")
        self.assertEqual(chart_specs[0]["title"], "Weighted Pipeline by Sales Stage")
        self.assertEqual(chart_specs[0]["y"]["format"], "currency")


if __name__ == "__main__":
    unittest.main()
