"""Portfolio rebalancing targets

Revision ID: d4e9b1a7c630
Revises: c9f2a7e4d815
Create Date: 2026-12-15 10:00:00.000000

"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

# revision identifiers, used by Alembic.
revision: str = "d4e9b1a7c630"
down_revision: str | Sequence[str] | None = "c9f2a7e4d815"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    """Upgrade schema."""
    with op.batch_alter_table("portfolios", schema=None) as batch_op:
        batch_op.add_column(sa.Column("targets", sa.JSON(), nullable=True))


def downgrade() -> None:
    """Downgrade schema."""
    with op.batch_alter_table("portfolios", schema=None) as batch_op:
        batch_op.drop_column("targets")
