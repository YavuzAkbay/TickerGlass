"""Trade plan fields on journal entries

Revision ID: a8c3f5d17b60
Revises: e5a7c1b94d02
Create Date: 2026-12-19 10:00:00.000000

"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

# revision identifiers, used by Alembic.
revision: str = "a8c3f5d17b60"
down_revision: str | Sequence[str] | None = "e5a7c1b94d02"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    """Upgrade schema."""
    with op.batch_alter_table("journal_entries") as batch:
        batch.add_column(sa.Column("status", sa.String(length=16), nullable=True))
        batch.add_column(sa.Column("side", sa.String(length=8), nullable=True))
        batch.add_column(sa.Column("entry_price", sa.Float(), nullable=True))
        batch.add_column(sa.Column("target", sa.Float(), nullable=True))
        batch.add_column(sa.Column("quantity", sa.Float(), nullable=True))
        batch.create_check_constraint(
            "ck_journal_entries_status", "status IN ('planned', 'filled', 'cancelled')"
        )
        batch.create_check_constraint("ck_journal_entries_side", "side IN ('long', 'short')")


def downgrade() -> None:
    """Downgrade schema."""
    with op.batch_alter_table("journal_entries") as batch:
        batch.drop_constraint("ck_journal_entries_side", type_="check")
        batch.drop_constraint("ck_journal_entries_status", type_="check")
        batch.drop_column("quantity")
        batch.drop_column("target")
        batch.drop_column("entry_price")
        batch.drop_column("side")
        batch.drop_column("status")
