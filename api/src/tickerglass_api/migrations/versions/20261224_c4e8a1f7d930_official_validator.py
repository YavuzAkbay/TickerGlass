"""Ask agencies only for newer data: official_series.validator

Revision ID: c4e8a1f7d930
Revises: a7d2c9e4b518
Create Date: 2026-12-24 20:00:00.000000

"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

# revision identifiers, used by Alembic.
revision: str = "c4e8a1f7d930"
down_revision: str | Sequence[str] | None = "a7d2c9e4b518"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    """Upgrade schema."""
    with op.batch_alter_table("official_series", schema=None) as batch_op:
        batch_op.add_column(sa.Column("validator", sa.String(length=250), nullable=True))


def downgrade() -> None:
    """Downgrade schema."""
    with op.batch_alter_table("official_series", schema=None) as batch_op:
        batch_op.drop_column("validator")
