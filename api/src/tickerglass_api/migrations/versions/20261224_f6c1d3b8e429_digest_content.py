"""Structured digest content: digests.content

Revision ID: f6c1d3b8e429
Revises: e5b9a2d7c318
Create Date: 2026-12-24 10:00:00.000000

"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

# revision identifiers, used by Alembic.
revision: str = "f6c1d3b8e429"
down_revision: str | Sequence[str] | None = "e5b9a2d7c318"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    """Upgrade schema."""
    with op.batch_alter_table("digests", schema=None) as batch_op:
        batch_op.add_column(sa.Column("content", sa.JSON(), nullable=True))


def downgrade() -> None:
    """Downgrade schema."""
    with op.batch_alter_table("digests", schema=None) as batch_op:
        batch_op.drop_column("content")
