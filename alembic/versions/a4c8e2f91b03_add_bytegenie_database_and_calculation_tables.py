# SPDX-License-Identifier: Apache-2.0

"""add bytegenie database metadata and semantic calculation tables

Revision ID: a4c8e2f91b03
Revises: 9551aa9edbb4
Create Date: 2026-12-26 11:00:00.000000

"""

from collections.abc import Sequence

from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql


# revision identifiers, used by Alembic.
revision: str = "a4c8e2f91b03"
down_revision: str | Sequence[str] | None = "9551aa9edbb4"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    """Upgrade schema."""
    op.add_column(
        "catalog_database",
        sa.Column(
            "discovery_engine",
            sa.Text(),
            server_default=sa.text("'native'"),
            nullable=False,
        ),
    )
    op.add_column(
        "catalog_database",
        sa.Column("business_rules", sa.Text(), nullable=True),
    )
    op.add_column(
        "catalog_database",
        sa.Column("bytegenie_model_id", sa.Text(), nullable=True),
    )
    op.add_column(
        "catalog_database",
        sa.Column("bytegenie_dataset_id", sa.Text(), nullable=True),
    )
    op.add_column(
        "catalog_database",
        sa.Column("bytegenie_dataset_version", sa.Integer(), nullable=True),
    )
    op.add_column(
        "catalog_database",
        sa.Column("bytegenie_synced_at", sa.DateTime(timezone=True), nullable=True),
    )
    op.create_check_constraint(
        op.f("ck_catalog_database_discovery_engine_value"),
        "catalog_database",
        "discovery_engine IN ('native', 'bytegenie')",
    )

    op.drop_constraint(
        op.f("ck_column__semantic_fk_method_value"),
        "column__semantic_fk",
        type_="check",
    )
    op.create_check_constraint(
        op.f("ck_column__semantic_fk_method_value"),
        "column__semantic_fk",
        "method IS NULL OR method IN "
        "('declared', 'llm_pick', 'value_confirmed', 'value_match', "
        "'meaning_judged', 'extension_key', 'bytegenie')",
    )

    op.drop_constraint(
        op.f("ck_sql_attribute_source_value"),
        "sql_attribute",
        type_="check",
    )
    op.create_check_constraint(
        op.f("ck_sql_attribute_source_value"),
        "sql_attribute",
        "source IS NULL OR source IN "
        "('manual', 'sql', 'table', 'bridgeTable', 'bytegenie')",
    )

    op.create_table(
        "semantic_calculation",
        sa.Column(
            "id",
            sa.Text(),
            server_default=sa.text("(gen_random_uuid())::text"),
            nullable=False,
        ),
        sa.Column("database_id", sa.Text(), nullable=False),
        sa.Column("table_id", sa.Text(), nullable=True),
        sa.Column("name", sa.Text(), nullable=False),
        sa.Column("kind", sa.Text(), nullable=False),
        sa.Column("formula", sa.Text(), server_default=sa.text("''"), nullable=False),
        sa.Column("latex", sa.Text(), server_default=sa.text("''"), nullable=False),
        sa.Column(
            "description", sa.Text(), server_default=sa.text("''"), nullable=False
        ),
        sa.Column("scope", sa.Text(), server_default=sa.text("''"), nullable=False),
        sa.Column("grain", sa.Text(), server_default=sa.text("''"), nullable=False),
        sa.Column("data_type", sa.Text(), server_default=sa.text("''"), nullable=False),
        sa.Column("format", sa.Text(), server_default=sa.text("''"), nullable=False),
        sa.Column(
            "dependencies",
            postgresql.JSONB(astext_type=sa.Text()),
            server_default=sa.text("'[]'::jsonb"),
            nullable=False,
        ),
        sa.Column(
            "certified",
            sa.Boolean(),
            server_default=sa.text("false"),
            nullable=False,
        ),
        sa.Column(
            "created",
            sa.DateTime(timezone=True),
            server_default=sa.func.now(),
            nullable=False,
        ),
        sa.CheckConstraint(
            "kind IN ('metric', 'calculated_column', 'constraint')",
            name=op.f("ck_semantic_calculation_kind_value"),
        ),
        sa.ForeignKeyConstraint(
            ["database_id"],
            ["catalog_database.id"],
            name=op.f("fk_semantic_calculation_database_id_catalog_database"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["table_id"],
            ["catalog_table.id"],
            name=op.f("fk_semantic_calculation_table_id_catalog_table"),
            ondelete="SET NULL",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_semantic_calculation")),
    )
    op.create_index(
        "ix_semantic_calculation_database_id",
        "semantic_calculation",
        ["database_id"],
        unique=False,
    )

    op.create_table(
        "semantic_job",
        sa.Column(
            "id",
            sa.Text(),
            server_default=sa.text("(gen_random_uuid())::text"),
            nullable=False,
        ),
        sa.Column("database_id", sa.Text(), nullable=False),
        sa.Column(
            "actor", sa.Text(), server_default=sa.text("'system'"), nullable=False
        ),
        sa.Column("engine", sa.Text(), nullable=False),
        sa.Column(
            "status", sa.Text(), server_default=sa.text("'queued'"), nullable=False
        ),
        sa.Column(
            "events",
            postgresql.JSONB(astext_type=sa.Text()),
            server_default=sa.text("'[]'::jsonb"),
            nullable=False,
        ),
        sa.Column("result", postgresql.JSONB(astext_type=sa.Text()), nullable=True),
        sa.Column("error", sa.Text(), nullable=True),
        sa.Column(
            "created",
            sa.DateTime(timezone=True),
            server_default=sa.func.now(),
            nullable=False,
        ),
        sa.CheckConstraint(
            "engine IN ('native', 'bytegenie')",
            name=op.f("ck_semantic_job_engine_value"),
        ),
        sa.ForeignKeyConstraint(
            ["database_id"],
            ["catalog_database.id"],
            name=op.f("fk_semantic_job_database_id_catalog_database"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_semantic_job")),
    )
    op.create_index(
        "ix_semantic_job_database_id",
        "semantic_job",
        ["database_id"],
        unique=False,
    )


def downgrade() -> None:
    """Downgrade schema."""
    op.drop_index("ix_semantic_job_database_id", table_name="semantic_job")
    op.drop_table("semantic_job")
    op.drop_index(
        "ix_semantic_calculation_database_id", table_name="semantic_calculation"
    )
    op.drop_table("semantic_calculation")

    op.drop_constraint(
        op.f("ck_sql_attribute_source_value"),
        "sql_attribute",
        type_="check",
    )
    op.create_check_constraint(
        op.f("ck_sql_attribute_source_value"),
        "sql_attribute",
        "source IS NULL OR source IN ('manual', 'sql', 'table', 'bridgeTable')",
    )

    op.drop_constraint(
        op.f("ck_column__semantic_fk_method_value"),
        "column__semantic_fk",
        type_="check",
    )
    op.create_check_constraint(
        op.f("ck_column__semantic_fk_method_value"),
        "column__semantic_fk",
        "method IS NULL OR method IN "
        "('declared', 'llm_pick', 'value_confirmed', 'value_match', "
        "'meaning_judged', 'extension_key')",
    )

    op.drop_constraint(
        op.f("ck_catalog_database_discovery_engine_value"),
        "catalog_database",
        type_="check",
    )
    op.drop_column("catalog_database", "bytegenie_synced_at")
    op.drop_column("catalog_database", "bytegenie_dataset_version")
    op.drop_column("catalog_database", "bytegenie_dataset_id")
    op.drop_column("catalog_database", "bytegenie_model_id")
    op.drop_column("catalog_database", "business_rules")
    op.drop_column("catalog_database", "discovery_engine")
