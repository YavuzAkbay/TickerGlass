"""Broker sync connections

Revision ID: b9d4e2a6c831
Revises: a8c3f5d17b60
Create Date: 2026-12-20 10:00:00.000000

"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

# revision identifiers, used by Alembic.
revision: str = "b9d4e2a6c831"
down_revision: str | Sequence[str] | None = "a8c3f5d17b60"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    """Upgrade schema."""
    op.create_table(
        "broker_connections",
        sa.Column("owner_id", sa.String(length=32), nullable=False),
        sa.Column("id", sa.String(length=36), nullable=False),
        sa.Column("portfolio_id", sa.String(length=36), nullable=False),
        sa.Column("broker", sa.String(length=16), nullable=False),
        sa.Column("label", sa.String(length=80), nullable=False),
        sa.Column("config", sa.JSON(), nullable=False),
        sa.Column("secret_enc", sa.Text(), nullable=False),
        sa.Column("secret_hint", sa.String(length=8), nullable=True),
        sa.Column("auto_sync", sa.Boolean(), server_default=sa.false(), nullable=False),
        sa.Column("cursor", sa.String(length=40), nullable=True),
        sa.Column("last_sync_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("last_status", sa.String(length=8), nullable=True),
        sa.Column("last_error", sa.String(length=500), nullable=True),
        sa.Column("last_batch", sa.String(length=36), nullable=True),
        sa.Column("last_result", sa.JSON(), nullable=True),
        sa.Column("last_manual_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("last_dry_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
        sa.ForeignKeyConstraint(["owner_id"], ["users.id"], ondelete="CASCADE"),
        sa.ForeignKeyConstraint(["portfolio_id"], ["portfolios.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id"),
    )
    with op.batch_alter_table("broker_connections", schema=None) as batch_op:
        batch_op.create_index(
            batch_op.f("ix_broker_connections_owner_id"), ["owner_id"], unique=False
        )
        batch_op.create_index(
            batch_op.f("ix_broker_connections_portfolio_id"), ["portfolio_id"], unique=False
        )


def downgrade() -> None:
    """Downgrade schema."""
    with op.batch_alter_table("broker_connections", schema=None) as batch_op:
        batch_op.drop_index(batch_op.f("ix_broker_connections_portfolio_id"))
        batch_op.drop_index(batch_op.f("ix_broker_connections_owner_id"))
    op.drop_table("broker_connections")
