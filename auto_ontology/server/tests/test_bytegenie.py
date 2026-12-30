# SPDX-License-Identifier: Apache-2.0
import os
import unittest
from unittest.mock import Mock, patch

import httpx

from auto_ontology import bytegenie as bg


@patch.dict(
    os.environ,
    {
        "POSTGRES_USER": "test",
        "POSTGRES_PASSWORD": "test",
        "BYTEGENIE_API_KEY": "bg_test_key",
        "BYTEGENIE_BASE_URL": "https://api.example.org",
    },
    clear=True,
)
class ByteGenieV1Tests(unittest.TestCase):
    def test_forbids_internal_endpoints(self) -> None:
        with self.assertRaises(ValueError):
            bg.call("internal/discovery/model/relationships", {})
        with patch.dict(
            os.environ, {"BYTEGENIE_BASE_URL": "https://api.example.org/internal"}
        ):
            with self.assertRaises(ValueError):
                bg.call("bi/datasets")

    def test_poll_v1_tasks_and_stream_logs(self) -> None:
        logs: list[str] = []

        def send(req: httpx.Request) -> httpx.Response:
            self.assertEqual(req.headers["X-API-Key"], "bg_test_key")
            self.assertEqual(req.headers["Authorization"], "Bearer bg_test_key")
            self.assertTrue(req.url.path.startswith("/v1/"))
            if req.method == "POST":
                self.assertEqual(req.url.path, "/v1/semantic-models/discover")
                return httpx.Response(
                    202, json={"status": "accepted", "task_id": "t-42"}
                )
            self.assertEqual(req.url.path, "/v1/tasks/t-42")
            return httpx.Response(
                200,
                json={
                    "status": "completed",
                    "logs": [
                        {"sequence": 1, "message": "Profiling keys"},
                        {"sequence": 2, "message": "Synthesizing joins"},
                    ],
                    "result": {"model_id": "mdl-1", "tables": []},
                },
            )

        client = httpx.Client(
            transport=httpx.MockTransport(send),
            base_url="https://api.example.org/v1/",
            headers={"Authorization": "Bearer bg_test_key", "X-API-Key": "bg_test_key"},
        )
        with (
            patch.object(bg.httpx, "Client", return_value=client),
            patch.object(bg.time, "sleep"),
        ):
            out = bg.call("semantic-models/discover?async=true", {}, emit=logs.append)
            self.assertEqual(out["model_id"], "mdl-1")
            self.assertEqual(logs, ["Profiling keys", "Synthesizing joins"])

    def test_native_chat_does_not_call_bytegenie(self) -> None:
        with patch.object(bg, "call") as remote:
            self.assertEqual(
                list(bg.chat_events("native", "hi", lambda: iter([{"type": "step"}]))),
                [{"type": "step"}],
            )
            remote.assert_not_called()

    def test_ask_via_v1_bi_ask(self) -> None:
        native = Mock()
        configs = [
            {
                "id": "db-1",
                "name": "dzh_bytegenie",
                "bytegenie_model_id": "mdl-dzh",
            }
        ]

        def fake_call(path: str, payload=None, *, emit=None, **_kw):
            if emit:
                emit("Loading the semantic model.")
                emit("Interpreting the question.")
            return {
                "status": "solved",
                "interpretation": "Count active employees.",
                "assumptions": ["Active status only"],
                "natural_language_explanation": {
                    "summary": "Total active headcount is 42."
                },
                "answers": [{"kind": "table", "rows": [{"headcount": 42}]}],
                "sql": {
                    "statement": {
                        "query": "SELECT 42 AS headcount",
                        "dialect": "postgresql",
                    }
                },
            }

        with (
            patch.object(
                bg, "fetch_all_database_semantic_configs", return_value=configs
            ),
            patch.object(bg, "call", side_effect=fake_call) as remote,
        ):
            events = list(
                bg.chat_events(
                    "bytegenie", "how many?", native, target_db="dzh_bytegenie"
                )
            )
            native.assert_not_called()
            step_labels = [e["label"] for e in events if e["type"] == "step"]
            self.assertEqual(
                step_labels,
                [
                    "Submitting question to ByteGenie semantic engine.",
                    "Loading the semantic model.",
                    "Interpreting the question.",
                ],
            )
            result = events[-1]
            self.assertEqual(remote.call_args.args[0], "bi/ask?async=true")
            self.assertEqual(remote.call_args.args[1]["model_id"], "mdl-dzh")
            self.assertTrue(remote.call_args.args[1]["allow_assumptions"])
            self.assertEqual(result["answer"]["sql_code"], "SELECT 42 AS headcount")
            self.assertIn("Count active employees.", result["answer"]["response"])
            self.assertIn("Total active headcount is 42.", result["answer"]["response"])
            self.assertIn("- Active status only", result["answer"]["response"])
            self.assertIn("Interpreting the question.", result["answer"]["thoughts"])
            self.assertIn("sql_response_from_db", result["answer"])

    def test_clarification_response(self) -> None:
        with patch.object(
            bg,
            "call",
            return_value={
                "status": "needs_clarification",
                "questions": ["Which fiscal year?"],
            },
        ) as remote:
            out = bg.query("revenue?", model_id="mdl-1")
            self.assertEqual(out["response"], "Which fiscal year?")
            self.assertEqual(remote.call_count, 1)

    def test_compare_cross_database(self) -> None:
        configs = [
            {"id": "db-n", "name": "dzh_native", "bytegenie_model_id": None},
            {"id": "db-b", "name": "dzh_bytegenie", "bytegenie_model_id": "mdl-dzh"},
        ]
        with (
            patch.object(
                bg, "fetch_all_database_semantic_configs", return_value=configs
            ),
            patch.object(
                bg,
                "query",
                return_value={"response": "BG says 42", "sql_code": "SELECT 42"},
            ) as bg_query,
        ):
            events = list(
                bg.chat_events(
                    "compare",
                    "headcount?",
                    lambda: iter(
                        [
                            {
                                "type": "result",
                                "answer": {
                                    "response": "Native says 42",
                                    "sql_code": "SELECT count(*) FROM employees",
                                },
                                "target_db": "dzh_native",
                            }
                        ]
                    ),
                    target_db="dzh_native",
                    bytegenie_db="dzh_bytegenie",
                )
            )
            self.assertEqual(bg_query.call_args.args, ("headcount?",))
            self.assertEqual(bg_query.call_args.kwargs["model_id"], "mdl-dzh")
            self.assertEqual(bg_query.call_args.kwargs["target_db"], "dzh_bytegenie")
            self.assertTrue(callable(bg_query.call_args.kwargs["emit"]))
            text = events[-1]["answer"]["response"]
            self.assertIn("**Native · ", text)
            self.assertIn("**ByteGenie · ", text)
            self.assertIn("Native says 42", text)
            self.assertIn("BG says 42", text)

    def test_compare_preserves_native_on_bytegenie_failure(self) -> None:
        configs = [{"id": "db-b", "name": "dzh_bytegenie", "bytegenie_model_id": "m"}]
        with (
            patch.object(
                bg, "fetch_all_database_semantic_configs", return_value=configs
            ),
            patch.object(bg, "query", side_effect=RuntimeError("private")),
        ):
            result = list(
                bg.chat_events(
                    "compare",
                    "q",
                    lambda: iter([{"type": "result", "answer": {"response": "hello"}}]),
                    target_db="dzh_bytegenie",
                )
            )
            self.assertEqual(len(result), 1)
            text = result[0]["answer"]["response"]
            self.assertIn("hello", text)
            self.assertIn("ByteGenie query failed", text)
            self.assertNotIn("private", text)

    def test_extract_calculations_builds_katex_and_dependencies(self) -> None:
        discovered = {
            "tables": [
                {
                    "name": "dynamics__invoices",
                    "calculated_columns": [
                        {
                            "name": "aging_bucket",
                            "dataType": "text",
                            "description": "Invoice overdue aging tier",
                        }
                    ],
                    "measures": [
                        {
                            "name": "net_revenue",
                            "description": "Invoice amount minus tax",
                            "expr_ir": {
                                "kind": "binary",
                                "operator": "/",
                                "left": {"kind": "field_ref", "field": "total_amount"},
                                "right": {"kind": "literal", "value": 100},
                            },
                        }
                    ],
                }
            ],
            "calculations": [
                {
                    "table": "dynamics__invoices",
                    "kind": "calculated_column",
                    "name": "aging_bucket",
                    "formula": "total_amount / 30",
                    "latex": r"\frac{\mathrm{total\_amount}}{30}",
                    "dependencies": [{"table": "dynamics__invoices", "name": "total_amount"}],
                },
                {
                    "table": "dynamics__invoices",
                    "kind": "constraint",
                    "name": "positive_invoice_rule",
                    "formula": "total_amount >= 0",
                    "scope": "row",
                },
            ],
        }
        calcs = bg.extract_calculations(
            discovered,
            {"dynamics__invoices": "tbl-1"},
            {"dynamics__invoices": {"total_amount", "invoice_id"}},
        )
        by_name = {c["name"]: c for c in calcs}
        self.assertEqual(by_name["aging_bucket"]["formula"], "total_amount / 30")
        self.assertIn(r"\frac", by_name["aging_bucket"]["latex"])
        self.assertEqual(by_name["aging_bucket"]["data_type"], "text")
        self.assertEqual(by_name["net_revenue"]["kind"], "metric")
        self.assertIn(r"\frac", by_name["net_revenue"]["latex"])
        self.assertEqual(
            by_name["net_revenue"]["dependencies"],
            [
                {
                    "entity": "dynamics__invoices",
                    "name": "total_amount",
                    "kind": "column",
                }
            ],
        )
        self.assertEqual(by_name["positive_invoice_rule"]["kind"], "constraint")
        self.assertIn(r"\ge", by_name["positive_invoice_rule"]["latex"])

    def test_formula_to_latex_piecewise_aligned_and_precedence(self) -> None:
        aging = (
            "IF((outstanding_dynamics_invoices.di.days_overdue <= 0), 'Current', "
            "IF((outstanding_dynamics_invoices.di.days_overdue <= 30), '1-30 Days', '31+ Days'))"
        )
        aging_tex = bg._formula_to_latex(aging)
        self.assertIn(r"\begin{cases}", aging_tex)
        self.assertIn(r"\text{‘Current’}, & \text{if } \mathrm{days\_overdue} \le 0", aging_tex)
        self.assertIn(r"\text{‘31+ Days’}, & \text{otherwise}", aging_tex)
        self.assertNotIn("outstanding_dynamics_invoices", aging_tex)

        stockout = (
            "(((dynamics_inventory_spares.quantity_on_hand - dynamics_inventory_spares.quantity_reserved) "
            "<= dynamics_inventory_spares.reorder_point) or "
            "((dynamics_inventory_spares.quantity_on_hand - dynamics_inventory_spares.quantity_reserved) "
            "<= dynamics_inventory_spares.safety_stock))"
        )
        stockout_tex = bg._formula_to_latex(stockout)
        self.assertIn(r"\begin{aligned}", stockout_tex)
        self.assertIn(
            r"&\mathrm{quantity\_on\_hand} - \mathrm{quantity\_reserved} \le \mathrm{reorder\_point}",
            stockout_tex,
        )
        self.assertIn(
            r"\lor\; &\mathrm{quantity\_on\_hand} - \mathrm{quantity\_reserved} \le \mathrm{safety\_stock}",
            stockout_tex,
        )

        sla = (
            "((((active_service_tickets.zt.status == 'Open') or "
            "(active_service_tickets.zt.status == 'In Progress')) and "
            "(active_service_tickets.zt.age_hours >= (0.8 * active_service_tickets.zt.sla_target_hours))))"
        )
        sla_tex = bg._formula_to_latex(sla)
        self.assertIn(r"\in \left\{\text{‘Open’},\, \text{‘In Progress’}\right\}", sla_tex)
        self.assertIn(r"0.8 \cdot \mathrm{sla\_target\_hours}", sla_tex)

    def test_discover_publish_and_verify_database(self) -> None:
        cfg = {
            "id": "db-1",
            "name": "dzh_bytegenie",
            "description": "Cross-system ERP/CRM/HR",
            "discovery_engine": "bytegenie",
            "business_rules": "Invoices link to customers.",
            "bytegenie_model_id": "mdl-99",
            "bytegenie_dataset_id": "ao-dzh-bytegenie",
            "bytegenie_dataset_version": 1,
        }
        meta = {
            "dynamics__invoices": {
                "table_id": "tbl-1",
                "schema_name": "dynamics",
                "table_name": "invoices",
                "columns": {"invoice_id", "amount"},
                "column_ids": {"invoice_id": "col-1", "amount": "col-2"},
                "column_types": {"invoice_id": "varchar", "amount": "numeric"},
            }
        }
        with (
            patch.object(bg, "database_has_native_ontology", return_value=False),
            patch.object(bg, "fetch_database_semantic_config", return_value=cfg),
            patch.object(bg, "fetch_all_database_semantic_configs", return_value=[cfg]),
            patch.object(bg, "create_semantic_job", return_value={"id": "job-1"}),
            patch.object(bg, "append_semantic_job_event"),
            patch.object(bg, "finish_semantic_job") as finish_job,
            patch.object(
                bg,
                "export_database_csvs",
                return_value=(
                    meta,
                    [{"name": "dynamics__invoices.csv", "content_base64": "aWQK"}],
                ),
            ),
            patch.object(
                bg,
                "apply_bytegenie_model_to_catalog",
                return_value={
                    "terms_written": 1,
                    "relationships_written": 0,
                    "calculations_written": 2,
                    "source": "bytegenie",
                },
            ),
            patch.object(bg, "update_database_semantic_config", return_value=cfg),
            patch.object(
                bg,
                "call",
                side_effect=[
                    {"dataset_id": "ao-dzh-bytegenie", "version": 1},
                    {"model_id": "mdl-99", "graph_stored": True, "tables": []},
                    {"graph_stored": True},
                    {"status": "verified", "universal_program_guarantee": True},
                ],
            ) as remote,
        ):
            outcome = bg.discover_database("dzh_bytegenie")
            self.assertEqual(outcome["bytegenie_model_id"], "mdl-99")
            self.assertEqual(outcome["calculations_written"], 2)
            finish_job.assert_called_once()

            pub = bg.publish_database("dzh_bytegenie")
            self.assertTrue(pub["graph_stored"])

            ver = bg.verify_rule("dzh_bytegenie", "amount >= 0")
            self.assertTrue(ver["result"]["universal_program_guarantee"])
            paths = [c.args[0] for c in remote.call_args_list]
            self.assertEqual(
                paths,
                [
                    "bi/datasets?async=true",
                    "semantic-models/discover?async=true",
                    "semantic-models/mdl-99/publish?async=true",
                    "semantic-models/mdl-99/verify?async=true",
                ],
            )

    def test_table_aliases_and_arithmetic(self) -> None:
        tables = [
            dict(id=str(i), schema_name="sales", name=n)
            for i, n in enumerate(["orders", "orders", "a.b", "a b"])
        ]
        aliases = bg.table_aliases(tables)
        self.assertEqual(len(set(aliases.values())), 4)
        self.assertEqual(aliases["0"], "sales__orders")
        self.assertEqual(aliases, bg.table_aliases(tables[::-1]))

        expr = {
            "kind": "binary",
            "operator": "*",
            "left": {"kind": "field_ref", "field": "qty"},
            "right": {"kind": "literal", "value": 5},
        }
        self.assertEqual(bg.arithmetic(expr, {"qty"}), '("qty" * 5)')
        with self.assertRaises(ValueError):
            bg.arithmetic(expr, {"amount"})

    def test_query_override_keeps_request_identity(self) -> None:
        from auto_ontology.server.chat.worker import _ASK_ENGINES, PrewarmedWorker

        for engine in ("native", "native_bytegenie", "bytegenie", "compare"):
            worker = Mock(_startup_error=None)
            PrewarmedWorker.submit(
                worker,
                "question",
                engine=engine,
                target_db="dzh_native",
                bytegenie_db="dzh_bytegenie",
                user_id="user-1",
            )
            tag, payload = worker._in_q.put.call_args.args[0]
            self.assertEqual(_ASK_ENGINES[tag], engine)
            self.assertEqual(len(payload), 8)
            self.assertEqual(payload[2], "dzh_native")
            self.assertEqual(payload[3], "dzh_bytegenie")
            self.assertEqual(payload[-1], "user-1")

    def test_workspace_preferences_route(self) -> None:
        from auto_ontology.server.semantic_compilation import engines

        with (
            patch("psycopg.connect") as db,
            patch.object(
                bg,
                "preferences",
                return_value={"query": "bytegenie", "verification": True},
            ),
            patch.object(
                engines,
                "fetch_all_database_semantic_configs",
                return_value=[
                    {"id": "1", "name": "dzh_bytegenie", "bytegenie_model_id": "mdl-1"}
                ],
            ),
        ):
            result = engines.save(
                engines.WorkspacePreferences(query="bytegenie", verification=True)
            )
            self.assertEqual(result["query"], "bytegenie")
            self.assertTrue(result["model"])
            db.return_value.__enter__.return_value.execute.assert_called_once()

    def test_native_bytegenie_prompt_context_and_chat_events(self) -> None:
        cfg = {
            "id": "db-1",
            "name": "dynamics_zoho_hrstop",
            "business_rules": "Account numbers link Dynamics and Zoho.",
            "bytegenie_model_id": "mdl-bg",
        }
        meta = {
            "dynamics_accounts": {
                "table_id": "tbl-1",
                "schema_name": "dynamics",
                "table_name": "dynamics_accounts",
                "columns": {"accountid", "accountnumber"},
                "column_ids": {"accountid": "c1", "accountnumber": "c2"},
                "column_types": {"accountid": "text", "accountnumber": "text"},
            },
            "zoho_accounts": {
                "table_id": "tbl-2",
                "schema_name": "zoho",
                "table_name": "zoho_accounts",
                "columns": {"id", "Account_Number"},
                "column_ids": {"id": "c3", "Account_Number": "c4"},
                "column_types": {"id": "text", "Account_Number": "text"},
            },
        }
        discovered = {
            "tables": [
                {"name": "dynamics_accounts", "primary_key": ["accountid"]},
                {"name": "zoho_accounts", "primary_key": ["id"]},
            ],
            "relationships": [
                {
                    "fromTable": "dynamics_accounts",
                    "fromColumn": "accountnumber",
                    "toTable": "zoho_accounts",
                    "toColumn": "Account_Number",
                    "cardinality": "one_to_one",
                }
            ],
        }
        calcs = [
            {
                "table_id": "tbl-1",
                "name": "net_revenue",
                "kind": "metric",
                "formula": "SUM(amount)",
                "description": "Recognized net revenue",
                "grain": "accountid",
            }
        ]
        bg._fetch_bytegenie_model_cached.cache_clear()
        with (
            patch.dict("os.environ", {"BYTEGENIE_API_KEY": "bg-key"}, clear=False),
            patch.object(bg, "fetch_all_database_semantic_configs", return_value=[cfg]),
            patch.object(bg, "fetch_database_semantic_config", return_value=cfg),
            patch.object(bg, "_catalog_table_meta", return_value=meta),
            patch.object(bg, "call", return_value=discovered),
            patch.object(bg, "fetch_database_calculations", return_value=calcs),
        ):
            ctx = bg.build_bytegenie_prompt_context("dynamics_zoho_hrstop")
            self.assertIn("dynamics.dynamics_accounts", ctx)
            self.assertIn(
                'dynamics.dynamics_accounts."accountnumber" = zoho.zoho_accounts."Account_Number"',
                ctx,
            )
            self.assertIn(
                "[metric] dynamics.dynamics_accounts.net_revenue = SUM(amount)", ctx
            )
            self.assertIn("Account numbers link Dynamics and Zoho.", ctx)
            events = list(
                bg.chat_events(
                    "native_bytegenie",
                    "q",
                    lambda: iter([{"type": "result", "answer": {"response": "ok"}}]),
                    target_db="dynamics_zoho_hrstop",
                )
            )
            self.assertEqual(events[0]["answer"]["response"], "ok")

    def test_public_demo_key_uses_bi_plan_and_local_sql_execution(self) -> None:
        import pandas as pd

        configs = [
            {
                "id": "db-demo",
                "name": "dynamics_zoho_hrstop",
                "bytegenie_model_id": "dynamics-zoho-hrstop",
            }
        ]
        fake_connector = Mock()
        fake_connector.execute.return_value = pd.DataFrame(
            [{"industry": "Manufacturing", "acv": 125000.0}]
        )
        with (
            patch.dict(
                os.environ,
                {"BYTEGENIE_API_KEY": bg.PUBLIC_DEMO_API_KEY},
                clear=False,
            ),
            patch.object(
                bg, "fetch_all_database_semantic_configs", return_value=configs
            ),
            patch.object(bg, "_find_connector", return_value=fake_connector),
            patch.object(
                bg,
                "call",
                return_value={
                    "status": "ready",
                    "interpretation": "Sum active ACV by industry.",
                    "assumptions": ["Active contracts only"],
                    "sql": "SELECT industry, SUM(annual_contract_value) AS acv FROM dynamics_contracts GROUP BY industry",
                    "chart_specs": [{"kind": "bar", "x": "industry", "y": ["acv"]}],
                },
            ) as remote,
        ):
            out = bg.query("ACV by industry?", target_db="dynamics_zoho_hrstop")
            self.assertEqual(remote.call_args.args[0], "bi/plan?async=true")
            self.assertEqual(remote.call_args.args[1]["sql_target"], "superset")
            fake_connector.execute.assert_called_once()
            self.assertIn("sql_response_from_db", out)
            self.assertIn("Manufacturing", out["sql_response_from_db"][0])
            self.assertEqual(out["chart_specs"][0]["kind"], "bar")

    def test_ensure_starter_demo_model_is_idempotent(self) -> None:
        with (
            patch.object(
                bg,
                "fetch_database_semantic_config",
                return_value={"id": "db-1", "name": "dynamics_zoho_hrstop", "bytegenie_model_id": None},
            ),
            patch.object(bg, "discover_database") as disc,
        ):
            self.assertTrue(bg.ensure_starter_demo_model("dynamics_zoho_hrstop"))
            disc.assert_called_once_with(
                "dynamics_zoho_hrstop",
                existing_model_id="dynamics-zoho-hrstop",
                publish=False,
                actor="starter-seed",
            )
        with (
            patch.object(
                bg,
                "fetch_database_semantic_config",
                return_value={"id": "db-1", "name": "dynamics_zoho_hrstop", "bytegenie_model_id": "mdl-existing"},
            ),
            patch.object(bg, "discover_database") as disc2,
        ):
            self.assertFalse(bg.ensure_starter_demo_model("dynamics_zoho_hrstop"))
            disc2.assert_not_called()
