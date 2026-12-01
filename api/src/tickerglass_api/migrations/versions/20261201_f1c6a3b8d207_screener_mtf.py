"""Screener: weekly and monthly snapshot columns

Revision ID: f1c6a3b8d207
Revises: e7b2c9d4a156
Create Date: 2026-12-01 14:00:00.000000

"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

# revision identifiers, used by Alembic.
revision: str = "f1c6a3b8d207"
down_revision: str | Sequence[str] | None = "e7b2c9d4a156"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

COLUMNS = (
    "rsi14_w",
    "prev_rsi14_w",
    "sma10_w",
    "sma20_w",
    "sma50_w",
    "pct_vs_sma20_w",
    "pct_vs_sma50_w",
    "rsi14_m",
    "prev_rsi14_m",
    "sma6_m",
    "sma12_m",
    "pct_vs_sma12_m",
)


def upgrade() -> None:
    """Upgrade schema."""
    with op.batch_alter_table("screener_snapshots") as batch:
        for name in COLUMNS:
            batch.add_column(sa.Column(name, sa.Float(), nullable=True))


def downgrade() -> None:
    """Downgrade schema."""
    with op.batch_alter_table("screener_snapshots") as batch:
        for name in COLUMNS:
            batch.drop_column(name)
