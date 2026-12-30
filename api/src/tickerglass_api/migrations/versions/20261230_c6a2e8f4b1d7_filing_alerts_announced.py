"""filing_alerts.announced

Revision ID: c6a2e8f4b1d7
Revises: b3f7a1d9c5e2
Create Date: 2026-12-30 10:01:00.000000

"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

# revision identifiers, used by Alembic.
revision: str = "c6a2e8f4b1d7"
down_revision: str | Sequence[str] | None = "b3f7a1d9c5e2"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    """Upgrade schema."""
    with op.batch_alter_table("filing_alerts", schema=None) as batch_op:
        batch_op.add_column(sa.Column("announced", sa.JSON(), nullable=True))


def downgrade() -> None:
    """Downgrade schema."""
    with op.batch_alter_table("filing_alerts", schema=None) as batch_op:
        batch_op.drop_column("announced")
