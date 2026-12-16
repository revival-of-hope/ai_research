"""Store chart comparison evidence with the comparison snapshot."""

import sqlalchemy as sa

from alembic import op

revision = "0013_comparison_chart"
down_revision = "0012_comparison_target"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("comparison_record", sa.Column("chart", sa.JSON(), nullable=True))


def downgrade() -> None:
    with op.batch_alter_table("comparison_record") as batch:
        batch.drop_column("chart")
