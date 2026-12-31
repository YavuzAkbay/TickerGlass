"""flow_minutes: saved order flow

Revision ID: d7b3a9f5c2e8
Revises: c6a2e8f4b1d7
Create Date: 2026-12-31 00:00:00.000000

"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

# revision identifiers, used by Alembic.
revision: str = "d7b3a9f5c2e8"
down_revision: str | Sequence[str] | None = "c6a2e8f4b1d7"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    """Upgrade schema."""
    op.create_table(
        "flow_minutes",
        sa.Column("source", sa.String(length=16), nullable=False),
        sa.Column("symbol", sa.String(length=32), nullable=False),
        sa.Column("venue", sa.String(length=16), nullable=False),
        sa.Column("minute", sa.BigInteger(), nullable=False),
        sa.Column("buy", sa.Float(), nullable=False),
        sa.Column("sell", sa.Float(), nullable=False),
        sa.Column("trades", sa.Integer(), nullable=False),
        sa.Column("step", sa.Float(), nullable=False),
        sa.Column("levels", sa.LargeBinary(), nullable=False),
        sa.Column("rate", sa.Float(), nullable=True),
        sa.Column("complete", sa.Boolean(), nullable=False),
        sa.Column("size", sa.Integer(), nullable=False),
        sa.PrimaryKeyConstraint("source", "symbol", "venue", "minute"),
        sqlite_with_rowid=False,
    )
    op.create_index("ix_flow_minutes_minute", "flow_minutes", ["minute"])
    if op.get_bind().dialect.name == "postgresql":
        # Rows are pruned all day: reclaim their space early, so the storage limit holds.
        op.execute(
            "ALTER TABLE flow_minutes SET (autovacuum_vacuum_scale_factor = 0.02, "
            "toast.autovacuum_vacuum_scale_factor = 0.02)"
        )


def downgrade() -> None:
    """Downgrade schema."""
    op.drop_index("ix_flow_minutes_minute", table_name="flow_minutes")
    op.drop_table("flow_minutes")
