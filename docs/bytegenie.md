<!-- SPDX-License-Identifier: Apache-2.0 -->
# ByteGenie engines in Auto Ontology

This optional integration covers one workspace database. Native is selected initially.
The settings are stored in the existing configurations table. Scheduled compilation
continues to build the Native catalog.

## Configure the Python API server

Keep the secret in the server environment. Restart the API and its chat workers
after changing these values. The browser needs no credentials for ByteGenie.

| Variable | Value |
| --- | --- |
| BYTEGENIE_API_KEY | Service credential with access limited to the intended workspace data |
| BYTEGENIE_DATABASE | Exact name of an ingested Auto Ontology database |
| BYTEGENIE_BASE_URL | Optional service origin, defaults to https://api.byte-genie.com |
| BYTEGENIE_MODEL_ID | Existing ByteGenie model for chat and verification |
| BYTEGENIE_INPUT_FILES | JSON map of dataset aliases to files accessible to the ByteGenie service, e.g. `{"sales__orders":"orders.csv"}` |
| BYTEGENIE_DATASET_IDS | Optional JSON array of registered dataset IDs for independent schema profiling |
| BYTEGENIE_USERNAME | Required with BYTEGENIE_DATASET_IDS |

Use the same source snapshot for the registered model, input files, dataset IDs and
Native catalog. This binding is operator-managed. Only enable a shared model if
all chat users may query it. Per-user database authentication, prediction and
explicit evidence require Native. ByteGenie receives the question for each
ByteGenie or Compare turn. Use self-contained questions. Only Native resolves
follow-ups from chat history.

## Use the integration

1. Complete Native ingestion and compilation. Open **Settings → Management → Workspace engines**.
2. Choose the workspace preferences and save. Choose **Review** for semantic or formula discovery.
   Native reads the current catalog. ByteGenie derives semantic entities from column metadata and foreign keys,
   or profiles the registered datasets when configured. Formula discovery runs on the configured files
   and retrieves the resulting computation graph. It may create a model in ByteGenie.
3. **Compare & Merge** shows the two outputs. Review the SQL drafts for supported row arithmetic
   or counts of rows linked by a relationship. Check aliases, SQL dialect and business meaning.
   A catalog editor can add a calculation to a selected term using the existing SQL attribute endpoint.
   The action creates a SQL attribute, leaves existing definitions intact and does not create foreign keys.
   Unsupported expressions require manual SQL. SQL validation does not measure accuracy on held-out data.
4. Enable verification and enter a rule. The configured model is checked against the translated constraint.
   This sends schema metadata and the rule to ByteGenie. Review the reported scope and counterexamples.
   Verification does not certify the catalog or automatically switch to newly discovered models.
5. Choose the workspace query engine or override it in chat. **Compare** runs both engines sequentially,
   showing answers, engine times and available SQL. The times cover the engine calls and exclude Native
   preparation. Both services can incur charges. The adapter adds no LLM routing step.

To disable the integration, reset preferences to Native, turn off verification and remove the API key.
Existing catalog edits and conversation history remain.
