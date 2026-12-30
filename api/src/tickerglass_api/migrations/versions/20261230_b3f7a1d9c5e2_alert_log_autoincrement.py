"""alert_log ids are never reused

SQLite only: rebuild `alert_log` with AUTOINCREMENT, so an id freed by clearing the log is not
given to a new entry (the digest's `alert_cursor` compares with ids). The sequence starts above
every id and cursor known. Postgres sequences never reuse ids.

Revision ID: b3f7a1d9c5e2
Revises: c4e8a1f7d930
Create Date: 2026-12-30 10:00:00.000000

"""

from collections.abc import Sequence

from alembic import op

# revision identifiers, used by Alembic.
revision: str = "b3f7a1d9c5e2"
down_revision: str | Sequence[str] | None = "c4e8a1f7d930"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def _rebuild(*, autoincrement: bool) -> None:
    # `alert_deliveries` references the table; migrations run with foreign keys off (SQLite's
    # default), so dropping the old one deletes none of its rows.
    with op.batch_alter_table(
        "alert_log", recreate="always", table_kwargs={"sqlite_autoincrement": autoincrement}
    ):
        pass


def upgrade() -> None:
    """Upgrade schema."""
    if op.get_bind().dialect.name != "sqlite":
        return
    _rebuild(autoincrement=True)
    op.execute("DELETE FROM sqlite_sequence WHERE name = 'alert_log'")
    op.execute(
        "INSERT INTO sqlite_sequence (name, seq) SELECT 'alert_log', max("
        "(SELECT coalesce(max(id), 0) FROM alert_log), "
        "(SELECT coalesce(max(alert_cursor), 0) FROM digests))"
    )


def downgrade() -> None:
    """Downgrade schema."""
    if op.get_bind().dialect.name != "sqlite":
        return
    _rebuild(autoincrement=False)
