"""Persist research attachment snapshots and pending proposal drafts."""

import sqlalchemy as sa

from alembic import op

revision = "0015_research_attachments"
down_revision = "0014_comparison_materials"
branch_labels = None
depends_on = None


def upgrade() -> None:
    with op.batch_alter_table("research_run") as batch:
        batch.add_column(
            sa.Column(
                "document_ids", sa.JSON(), nullable=False, server_default=sa.text("'[]'"),
            )
        )
        batch.add_column(
            sa.Column(
                "comparison_ids", sa.JSON(), nullable=False, server_default=sa.text("'[]'"),
            )
        )
        batch.add_column(
            sa.Column(
                "comparison_versions", sa.JSON(), nullable=False,
                server_default=sa.text("'{}'"),
            )
        )
        batch.add_column(
            sa.Column(
                "proposals", sa.JSON(), nullable=False, server_default=sa.text("'[]'"),
            )
        )


def downgrade() -> None:
    with op.batch_alter_table("research_run") as batch:
        batch.drop_column("proposals")
        batch.drop_column("comparison_versions")
        batch.drop_column("comparison_ids")
        batch.drop_column("document_ids")
