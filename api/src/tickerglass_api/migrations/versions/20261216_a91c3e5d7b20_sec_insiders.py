"""SEC EDGAR insider trades (Form 4)

Revision ID: a91c3e5d7b20
Revises: f2b84d6e1a73
Create Date: 2026-12-16 18:00:00.000000

"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

# revision identifiers, used by Alembic.
revision: str = "a91c3e5d7b20"
down_revision: str | Sequence[str] | None = "f2b84d6e1a73"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    """Upgrade schema."""
    op.create_table(
        "sec_tickers",
        sa.Column("ticker", sa.String(length=16), nullable=False),
        sa.Column("cik", sa.Integer(), nullable=False),
        sa.Column("name", sa.String(length=200), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
        sa.PrimaryKeyConstraint("ticker"),
    )
    with op.batch_alter_table("sec_tickers", schema=None) as batch_op:
        batch_op.create_index(batch_op.f("ix_sec_tickers_cik"), ["cik"], unique=False)

    op.create_table(
        "insider_trades",
        sa.Column("accession", sa.String(length=24), nullable=False),
        sa.Column("seq", sa.Integer(), nullable=False),
        sa.Column("cik", sa.Integer(), nullable=False),
        sa.Column("filed", sa.Date(), nullable=False),
        sa.Column("trade_date", sa.Date(), nullable=False),
        sa.Column("owner", sa.String(length=400), nullable=False),
        sa.Column("owner_key", sa.String(length=200), server_default="", nullable=False),
        sa.Column("period", sa.Date(), nullable=True),
        sa.Column("amendment", sa.Boolean(), server_default=sa.false(), nullable=False),
        sa.Column("role", sa.String(length=400), nullable=False),
        sa.Column("code", sa.String(length=4), nullable=False),
        sa.Column("acquired", sa.Boolean(), nullable=False),
        sa.Column("shares", sa.Float(), nullable=False),
        sa.Column("price", sa.Float(), nullable=True),
        sa.Column("owned_after", sa.Float(), nullable=True),
        sa.Column("derivative", sa.Boolean(), nullable=False),
        sa.PrimaryKeyConstraint("accession", "seq"),
    )
    with op.batch_alter_table("insider_trades", schema=None) as batch_op:
        batch_op.create_index(
            "ix_insider_trades_cik_trade_date", ["cik", "trade_date"], unique=False
        )

    op.create_table(
        "sec_skipped_filings",
        sa.Column("accession", sa.String(length=24), nullable=False),
        sa.Column("cik", sa.Integer(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.PrimaryKeyConstraint("accession"),
    )
    with op.batch_alter_table("sec_skipped_filings", schema=None) as batch_op:
        batch_op.create_index(batch_op.f("ix_sec_skipped_filings_cik"), ["cik"], unique=False)

    op.create_table(
        "sec_fetch_state",
        sa.Column("cik", sa.Integer(), nullable=False),
        sa.Column("checked_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("last_accession", sa.String(length=24), nullable=True),
        sa.Column("covered_since", sa.Date(), nullable=True),
        sa.Column("last_attempt", sa.DateTime(timezone=True), nullable=True),
        sa.PrimaryKeyConstraint("cik"),
    )


def downgrade() -> None:
    """Downgrade schema."""
    op.drop_table("sec_fetch_state")
    with op.batch_alter_table("sec_skipped_filings", schema=None) as batch_op:
        batch_op.drop_index(batch_op.f("ix_sec_skipped_filings_cik"))
    op.drop_table("sec_skipped_filings")
    with op.batch_alter_table("insider_trades", schema=None) as batch_op:
        batch_op.drop_index("ix_insider_trades_cik_trade_date")
    op.drop_table("insider_trades")
    with op.batch_alter_table("sec_tickers", schema=None) as batch_op:
        batch_op.drop_index(batch_op.f("ix_sec_tickers_cik"))
    op.drop_table("sec_tickers")
