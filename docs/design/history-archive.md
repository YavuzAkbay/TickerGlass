# Design: local history archive (roadmap v3 C2, v2 3.4)

Keep fetched bars permanently, so history does not depend on a provider's lookback window
(Yahoo serves about 30 days of 1m bars) and survives retention, cache clears and provider
switches.

## Decisions

- **Opt-in.** Switched on in Settings → Server (stored in `app_meta`, wins once set); `ARCHIVE_ENABLED` (default
  `false`) is the default until then. Disabled, the archive is neither read nor
  written; stored rows stay.
- **Own table, write-through.** The `bars` cache stays what the app reads. `archive_bars` mirrors
  what is written to it and gives older bars back when a series is backfilled again. The read path
  does not change, so charts, backtests, screener and alerts see archived history without code of
  their own.
- **Per provider.** Rows are keyed by the cache source (provider id plus cache identity, see
  `services/cache_source.py`): providers differ in adjustment and sessions, so one never fills
  gaps of another. Switching back finds the old rows again.
- **Never deletes by itself.** At `ARCHIVE_MAX_ROWS` (default 20 000 000) no new rows are added;
  existing rows are still updated and rescaled. The status says it is full. Only an admin deletes.

## Storage

`archive_bars`: `source`, `symbol`, `interval`, `prepost`, `ts` (composite PK, SQLite
`WITHOUT ROWID`), `open`, `high`, `low`, `close`, `adj_close`, `volume`. Not part of
`clear_market_tables`, the provider-switch wipe or `BarService.prune`; included in backups.

## Writing

- Fetched bars upserted into the cache are also upserted into the archive, in the same
  transaction (and so under the same cache gate). Only closed bars are archived: never the newest
  bar of a response (on a delayed feed an intraday bar can still be forming long after its
  interval), and of intraday bars only those with `ts + interval seconds <= now`. A skipped bar is
  archived by a later fetch that has a newer one.
- A tail refresh mirrors only from the oldest compared cached bar on (the previous response's
  newest bar, revisions in the overlap, new bars), not the whole refetch window, which would be
  rewritten under the write lock every time. After a rescale the whole window is mirrored.
- When the cache rescales a series (split or re-adjustment), the archived series is scaled by the
  same ratio. A ratio is only an adjustment when it differs from 1 by more than the ratio
  tolerance (1e-4) and every compared bar moved; otherwise the bars count as revised, so that
  slight revisions never rescale (and compound over) history.
- Before a backfill or re-backfill is mirrored, the fetched bars are compared with the archived
  ones where they overlap (the 3 oldest closed overlapping bars). This covers adjustments that
  happened while the series was not cached.
  - The oldest of them (at least 2) share a ratio other than 1: the archive is rescaled by it. If
    newer compared bars do not share it (an ex-date or split between them), only the rows up to the
    last bar of that run are scaled.
  - Otherwise, one of the 2 oldest differs by more than 1% (including when only one bar overlaps)
    and the archive has older rows: nothing is restored, the existing archived rows are not
    overwritten (so a later backfill over the same bars refuses again; missing bars are still
    added), and it is logged and counted (`bars.archive_not_restored`).
  - Otherwise (same, or revised slightly): the older rows stay as they are and are restored.
- On startup with the archive enabled, cached series are copied into it (existing rows win), so
  enabling it loses nothing already fetched. The newest cached bar of each series is left out.

## Reading back

After a backfill or re-backfill, archived rows older than the oldest fetched bar are copied into
the cache (unless the overlap cannot be reconciled, see above). When the provider fails or no
longer knows a symbol on a first backfill and the archive has the series, the archived bars are
restored and served, and the backfill is retried:

- after a transient failure, like a failed tail refresh;
- when the symbol is unknown (or the answer empty) or unsupported, after `CACHE_NEGATIVE_TTL_S`,
  stored in `series_meta.next_check_at` so a restart keeps the pause.

A retry of a restored series stops after an empty newest chunk, so it costs one call.

## Limits of what it can know

If nothing overlaps (the series was not read for longer than the provider's window), older rows
cannot be checked for a split in the gap, and there is a hole in the history. A refusal to restore
rests on the archived rows that disagree: once the provider's window has moved past them, later
backfills can no longer see it. An adjustment of less than 1% with only one compared bar before it
looks like a revision.

## Admin

| Method | Path                  |                                                                                                 |
| ------ | --------------------- | ----------------------------------------------------------------------------------------------- |
| GET    | `/api/server/archive` | `{enabled, rows, maxRows, full, series: [{source, symbol, interval, prepost, bars, from, to}]}` |
| DELETE | `/api/server/archive` | `?source=&symbol=&interval=` (any subset); without parameters, everything; returns `{deleted}`  |

Both admin only. The web Server settings tab shows the status and series with a delete button.
