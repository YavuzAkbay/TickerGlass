"""Daily market breadth counts

Revision ID: e7a31c5b9d42
Revises: d4e9b1a7c630
Create Date: 2026-12-16 10:00:00.000000

"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

# revision identifiers, used by Alembic.
revision: str = "e7a31c5b9d42"
down_revision: str | Sequence[str] | None = "d4e9b1a7c630"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    """Upgrade schema."""
    op.create_table(
        "breadth_daily",
        sa.Column("universe", sa.String(length=32), nullable=False),
        sa.Column("day", sa.Date(), nullable=False),
        sa.Column("members", sa.Integer(), nullable=False),
        sa.Column("adv", sa.Integer(), nullable=False),
        sa.Column("dec", sa.Integer(), nullable=False),
        sa.Column("unch", sa.Integer(), nullable=False),
        sa.Column("above20", sa.Integer(), nullable=False),
        sa.Column("above50", sa.Integer(), nullable=False),
        sa.Column("above200", sa.Integer(), nullable=False),
        sa.Column("n20", sa.Integer(), nullable=False),
        sa.Column("n50", sa.Integer(), nullable=False),
        sa.Column("n200", sa.Integer(), nullable=False),
        sa.Column("highs", sa.Integer(), nullable=False),
        sa.Column("lows", sa.Integer(), nullable=False),
        sa.Column("n52", sa.Integer(), nullable=False),
        sa.Column("computed_at", sa.DateTime(timezone=True), nullable=False),
        sa.PrimaryKeyConstraint("universe", "day"),
    )


def downgrade() -> None:
    """Downgrade schema."""
    op.drop_table("breadth_daily")
