"""Insider summaries for the screener

Revision ID: e5a7c1b94d02
Revises: d83f6a2c9e15
Create Date: 2026-12-18 10:00:00.000000

"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

# revision identifiers, used by Alembic.
revision: str = "e5a7c1b94d02"
down_revision: str | Sequence[str] | None = "d83f6a2c9e15"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    """Upgrade schema."""
    op.create_table(
        "screener_insiders",
        sa.Column("symbol", sa.String(length=32), nullable=False),
        sa.Column("cik", sa.Integer(), nullable=False),
        sa.Column("net_value", sa.Float(), nullable=False),
        sa.Column("net_shares", sa.Float(), nullable=False),
        sa.Column("buyers", sa.Integer(), nullable=False),
        sa.Column("sellers", sa.Integer(), nullable=False),
        sa.Column("buys", sa.Integer(), nullable=False),
        sa.Column("sells", sa.Integer(), nullable=False),
        sa.Column("as_of", sa.Date(), nullable=False),
        sa.Column("computed_at", sa.DateTime(timezone=True), nullable=False),
        sa.PrimaryKeyConstraint("symbol"),
    )


def downgrade() -> None:
    """Downgrade schema."""
    op.drop_table("screener_insiders")
