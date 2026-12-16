"""13F institutional holders and the ticker -> CUSIP map

Revision ID: d83f6a2c9e15
Revises: c47d9a1e5b38
Create Date: 2026-12-17 14:00:00.000000

"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

# revision identifiers, used by Alembic.
revision: str = "d83f6a2c9e15"
down_revision: str | Sequence[str] | None = "c47d9a1e5b38"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    """Upgrade schema."""
    op.create_table(
        "f13_filers",
        sa.Column("gen", sa.Integer(), nullable=False),
        sa.Column("cik", sa.Integer(), nullable=False),
        sa.Column("name", sa.String(length=200), nullable=False),
        sa.PrimaryKeyConstraint("gen", "cik"),
    )
    op.create_table(
        "f13_securities",
        sa.Column("gen", sa.Integer(), nullable=False),
        sa.Column("period", sa.Date(), nullable=False),
        sa.Column("cusip", sa.String(length=9), nullable=False),
        sa.Column("issuer", sa.String(length=200), nullable=False),
        sa.Column("title", sa.String(length=100), nullable=False),
        sa.Column("holders", sa.Integer(), nullable=False),
        sa.Column("shares", sa.Float(), nullable=False),
        sa.Column("value", sa.Float(), nullable=False),
        sa.Column("holders_prev", sa.Integer(), nullable=False),
        sa.Column("shares_prev", sa.Float(), nullable=False),
        sa.Column("new", sa.Integer(), nullable=False),
        sa.Column("closed", sa.Integer(), nullable=False),
        sa.Column("increased", sa.Integer(), nullable=False),
        sa.Column("decreased", sa.Integer(), nullable=False),
        sa.PrimaryKeyConstraint("gen", "cusip"),
    )
    op.create_table(
        "f13_holders",
        sa.Column("gen", sa.Integer(), nullable=False),
        sa.Column("period", sa.Date(), nullable=False),
        sa.Column("cusip", sa.String(length=9), nullable=False),
        sa.Column("filer_cik", sa.Integer(), nullable=False),
        sa.Column("shares", sa.Float(), nullable=False),
        sa.Column("value", sa.Float(), nullable=False),
        sa.Column("prev_shares", sa.Float(), nullable=False),
        sa.Column("rank", sa.Integer(), nullable=False),
        sa.PrimaryKeyConstraint("gen", "cusip", "filer_cik"),
    )
    op.create_table(
        "sec_cusips",
        sa.Column("ticker", sa.String(length=16), nullable=False),
        sa.Column("cusip", sa.String(length=9), nullable=True),
        sa.Column("source", sa.String(length=10), nullable=False),
        sa.Column("checked_at", sa.DateTime(timezone=True), nullable=False),
        sa.PrimaryKeyConstraint("ticker"),
    )


def downgrade() -> None:
    """Downgrade schema."""
    op.drop_table("sec_cusips")
    op.drop_table("f13_holders")
    op.drop_table("f13_securities")
    op.drop_table("f13_filers")
