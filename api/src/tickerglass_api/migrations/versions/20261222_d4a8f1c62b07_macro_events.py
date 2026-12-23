"""Economic calendar: macro_events

Revision ID: d4a8f1c62b07
Revises: c1e5f7a39d42
Create Date: 2026-12-22 10:00:00.000000

"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

# revision identifiers, used by Alembic.
revision: str = "d4a8f1c62b07"
down_revision: str | Sequence[str] | None = "c1e5f7a39d42"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    """Upgrade schema."""
    op.create_table(
        "macro_events",
        sa.Column("source", sa.String(length=16), nullable=False),
        sa.Column("slug", sa.String(length=40), nullable=False),
        sa.Column("t", sa.BigInteger(), nullable=False),
        sa.Column("title", sa.String(length=120), nullable=False),
        sa.Column("period", sa.String(length=80), nullable=True),
        sa.Column("impact", sa.String(length=8), nullable=False),
        sa.PrimaryKeyConstraint("source", "slug", "t"),
    )
    with op.batch_alter_table("macro_events", schema=None) as batch_op:
        batch_op.create_index(batch_op.f("ix_macro_events_t"), ["t"], unique=False)


def downgrade() -> None:
    """Downgrade schema."""
    with op.batch_alter_table("macro_events", schema=None) as batch_op:
        batch_op.drop_index(batch_op.f("ix_macro_events_t"))
    op.drop_table("macro_events")
