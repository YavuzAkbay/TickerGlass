"""Daily digests and their deliveries

Revision ID: f2b84d6e1a73
Revises: e7a31c5b9d42
Create Date: 2026-12-16 15:00:00.000000

"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

# revision identifiers, used by Alembic.
revision: str = "f2b84d6e1a73"
down_revision: str | Sequence[str] | None = "e7a31c5b9d42"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    """Upgrade schema."""
    op.create_table(
        "digests",
        sa.Column("owner_id", sa.String(length=32), nullable=False),
        sa.Column("id", sa.Integer(), autoincrement=True, nullable=False),
        sa.Column("edition", sa.String(length=8), nullable=False),
        sa.Column("day", sa.Date(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("subject", sa.String(length=200), nullable=False),
        sa.Column("body", sa.Text(), nullable=False),
        sa.Column("sections", sa.JSON(), nullable=False),
        sa.Column("status", sa.String(length=10), nullable=False),
        sa.Column("partial", sa.Boolean(), server_default=sa.false(), nullable=False),
        sa.Column("alert_cursor", sa.Integer(), server_default="0", nullable=False),
        sa.ForeignKeyConstraint(["owner_id"], ["users.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("owner_id", "edition", "day", name="uq_digests_edition"),
    )
    with op.batch_alter_table("digests", schema=None) as batch_op:
        batch_op.create_index(batch_op.f("ix_digests_created_at"), ["created_at"], unique=False)
        batch_op.create_index(batch_op.f("ix_digests_owner_id"), ["owner_id"], unique=False)

    # A digest delivery has no alert-log row: `log_id` becomes optional, `digest_id` is new.
    with op.batch_alter_table("alert_deliveries", schema=None) as batch_op:
        batch_op.add_column(sa.Column("digest_id", sa.Integer(), nullable=True))
        batch_op.alter_column("log_id", existing_type=sa.Integer(), nullable=True)
        batch_op.create_foreign_key(
            "fk_alert_deliveries_digest_id", "digests", ["digest_id"], ["id"], ondelete="CASCADE"
        )
        batch_op.create_index(batch_op.f("ix_alert_deliveries_digest_id"), ["digest_id"])


def downgrade() -> None:
    """Downgrade schema."""
    with op.batch_alter_table("alert_deliveries", schema=None) as batch_op:
        batch_op.drop_index(batch_op.f("ix_alert_deliveries_digest_id"))
        batch_op.drop_constraint("fk_alert_deliveries_digest_id", type_="foreignkey")
        batch_op.drop_column("digest_id")
    op.execute("DELETE FROM alert_deliveries WHERE log_id IS NULL")
    with op.batch_alter_table("alert_deliveries", schema=None) as batch_op:
        batch_op.alter_column("log_id", existing_type=sa.Integer(), nullable=False)
    op.drop_table("digests")
