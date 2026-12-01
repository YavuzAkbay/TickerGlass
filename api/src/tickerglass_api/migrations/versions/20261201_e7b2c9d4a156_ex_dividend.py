"""Calendars: screener_fundamentals.ex_dividend_ts

Revision ID: e7b2c9d4a156
Revises: d3a8f6b1c492
Create Date: 2026-12-01 13:00:00.000000

"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

# revision identifiers, used by Alembic.
revision: str = "e7b2c9d4a156"
down_revision: str | Sequence[str] | None = "d3a8f6b1c492"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    """Upgrade schema."""
    with op.batch_alter_table("screener_fundamentals") as batch:
        batch.add_column(sa.Column("ex_dividend_ts", sa.BigInteger(), nullable=True))


def downgrade() -> None:
    """Downgrade schema."""
    with op.batch_alter_table("screener_fundamentals") as batch:
        batch.drop_column("ex_dividend_ts")
