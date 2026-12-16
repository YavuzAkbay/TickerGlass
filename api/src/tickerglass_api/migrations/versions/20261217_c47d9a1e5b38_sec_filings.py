"""SEC filings feed and new-filing alerts

Revision ID: c47d9a1e5b38
Revises: a91c3e5d7b20
Create Date: 2026-12-17 09:00:00.000000

"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

# revision identifiers, used by Alembic.
revision: str = "c47d9a1e5b38"
down_revision: str | Sequence[str] | None = "a91c3e5d7b20"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    """Upgrade schema."""
    op.create_table(
        "sec_filings",
        sa.Column("accession", sa.String(length=24), nullable=False),
        sa.Column("cik", sa.Integer(), nullable=False),
        sa.Column("form", sa.String(length=20), nullable=False),
        sa.Column("filed", sa.Date(), nullable=False),
        sa.Column("accepted_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("report_date", sa.Date(), nullable=True),
        sa.Column("primary_doc", sa.String(length=255), nullable=False),
        sa.Column("description", sa.String(length=200), nullable=True),
        sa.Column("items", sa.String(length=200), nullable=True),
        sa.PrimaryKeyConstraint("accession"),
    )
    with op.batch_alter_table("sec_filings", schema=None) as batch_op:
        batch_op.create_index("ix_sec_filings_cik_filed", ["cik", "filed"], unique=False)

    with op.batch_alter_table("sec_fetch_state", schema=None) as batch_op:
        batch_op.add_column(
            sa.Column("filings_checked_at", sa.DateTime(timezone=True), nullable=True)
        )

    op.create_table(
        "filing_alerts",
        sa.Column("owner_id", sa.String(length=32), nullable=False),
        sa.Column("id", sa.String(length=36), nullable=False),
        sa.Column("symbol", sa.String(length=128), nullable=False),
        sa.Column("cik", sa.Integer(), nullable=False),
        sa.Column("groups", sa.JSON(), nullable=False),
        sa.Column("notify", sa.JSON(), nullable=False),
        sa.Column("active", sa.Boolean(), nullable=False),
        sa.Column("since", sa.DateTime(timezone=True), nullable=False),
        sa.Column("cursor", sa.DateTime(timezone=True), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
        sa.ForeignKeyConstraint(["owner_id"], ["users.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("owner_id", "symbol", name="uq_filing_alerts_symbol"),
    )
    with op.batch_alter_table("filing_alerts", schema=None) as batch_op:
        batch_op.create_index(batch_op.f("ix_filing_alerts_cik"), ["cik"], unique=False)
        batch_op.create_index(batch_op.f("ix_filing_alerts_owner_id"), ["owner_id"], unique=False)


def downgrade() -> None:
    """Downgrade schema."""
    with op.batch_alter_table("filing_alerts", schema=None) as batch_op:
        batch_op.drop_index(batch_op.f("ix_filing_alerts_owner_id"))
        batch_op.drop_index(batch_op.f("ix_filing_alerts_cik"))
    op.drop_table("filing_alerts")
    with op.batch_alter_table("sec_fetch_state", schema=None) as batch_op:
        batch_op.drop_column("filings_checked_at")
    with op.batch_alter_table("sec_filings", schema=None) as batch_op:
        batch_op.drop_index("ix_sec_filings_cik_filed")
    op.drop_table("sec_filings")
