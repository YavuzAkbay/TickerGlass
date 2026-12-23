"""Script columns of the screener: screener_script_columns, screener_script_values

Revision ID: e5b9a2d7c318
Revises: d4a8f1c62b07
Create Date: 2026-12-23 10:00:00.000000

"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

# revision identifiers, used by Alembic.
revision: str = "e5b9a2d7c318"
down_revision: str | Sequence[str] | None = "d4a8f1c62b07"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    """Upgrade schema."""
    op.create_table(
        "screener_script_columns",
        sa.Column("owner_id", sa.String(length=32), nullable=False),
        sa.Column("id", sa.String(length=36), nullable=False),
        sa.Column("script_id", sa.String(length=36), nullable=False),
        sa.Column("output", sa.String(length=64), nullable=False),
        sa.Column("inputs", sa.JSON(), nullable=False),
        sa.Column("name", sa.String(length=60), nullable=False),
        sa.Column("done_key", sa.String(length=64), nullable=True),
        sa.Column("computed_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("failed", sa.Integer(), nullable=False),
        sa.Column("claim_key", sa.String(length=64), nullable=True),
        sa.Column("status", sa.String(length=16), nullable=True),
        sa.Column("claimed_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("attempts", sa.Integer(), nullable=False),
        sa.Column("error", sa.String(length=500), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.ForeignKeyConstraint(["owner_id"], ["users.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id"),
    )
    with op.batch_alter_table("screener_script_columns", schema=None) as batch_op:
        batch_op.create_index(
            batch_op.f("ix_screener_script_columns_owner_id"), ["owner_id"], unique=False
        )
    op.create_table(
        "screener_script_values",
        sa.Column("owner_id", sa.String(length=32), nullable=False),
        sa.Column("column_id", sa.String(length=36), nullable=False),
        sa.Column("key", sa.String(length=64), nullable=False),
        sa.Column("symbol", sa.String(length=32), nullable=False),
        sa.Column("value", sa.Float(), nullable=True),
        sa.Column("prev", sa.Float(), nullable=True),
        sa.ForeignKeyConstraint(["owner_id"], ["users.id"], ondelete="CASCADE"),
        sa.ForeignKeyConstraint(["column_id"], ["screener_script_columns.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("owner_id", "column_id", "key", "symbol"),
    )


def downgrade() -> None:
    """Downgrade schema."""
    op.drop_table("screener_script_values")
    with op.batch_alter_table("screener_script_columns", schema=None) as batch_op:
        batch_op.drop_index(batch_op.f("ix_screener_script_columns_owner_id"))
    op.drop_table("screener_script_columns")
