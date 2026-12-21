"""Add supplemental comparison materials, task conditions, and revisions."""

import sqlalchemy as sa

from alembic import op

revision = "0014_comparison_materials"
down_revision = "0013_comparison_chart"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "comparison_record",
        sa.Column("revision", sa.Integer(), nullable=False, server_default=sa.text("1")),
    )
    op.add_column(
        "comparison_record",
        sa.Column(
            "materials", sa.JSON(), nullable=False, server_default=sa.text("'[]'"),
        ),
    )
    op.add_column(
        "comparison_record",
        sa.Column(
            "extra_conditions", sa.JSON(), nullable=False, server_default=sa.text("'[]'"),
        ),
    )


def downgrade() -> None:
    with op.batch_alter_table("comparison_record") as batch:
        batch.drop_column("extra_conditions")
        batch.drop_column("materials")
        batch.drop_column("revision")
