"""Store paper target hints and assessment alongside the evidence snapshot."""

import sqlalchemy as sa

from alembic import op

revision = "0012_comparison_target"
down_revision = "0011_research_comparisons"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("comparison_record", sa.Column("target", sa.JSON(), nullable=True))
    op.add_column("comparison_record", sa.Column("comparability", sa.JSON(), nullable=True))


def downgrade() -> None:
    with op.batch_alter_table("comparison_record") as batch:
        batch.drop_column("comparability")
        batch.drop_column("target")
