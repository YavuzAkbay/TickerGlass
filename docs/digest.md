# Daily digest

A short plain-text market summary, sent through the notification channels that alerts use
(docs/alerts.md section 4). Off by default; each user turns on either edition or both in
Settings → Digest.

## Editions

| Edition | When | Reports on |
| --- | --- | --- |
| Close | right after a `done` or `partial` screener snapshot run, on a trading day | that session |
| Pre-open | each user's time (default 08:30 in `SCREENER_TZ`), trading days only | the previous session, plus today's earnings |

Trading days come from `services/holidays.py` (NYSE rules plus `MARKET_EXTRA_HOLIDAYS`). A
pre-open digest is still sent up to three hours after its time (a restart in between), never later.
Wall-clock times are turned into instants per day, so daylight-saving changes need no care.

The pre-open time must be before 12:00 (the API refuses a later one). A scheduled digest with nothing
to report is stored with status `empty` and not sent; "Send now" always sends. A close digest built
from a `partial` screener run is replaced by a later complete run of the same day as long as none of
its deliveries has been sent; otherwise it stays.

Every digest is stored once per user, edition and day (`digests`, unique on
`owner_id, edition, day`): a restart, a re-run or a second worker never sends it twice. The job
holds the `job_leases` row `digest` while it builds.

## Content

Sections without content are skipped. The text is capped at 3500 characters (Telegram allows
4096): the longest lists lose entries first and end in "… N more".

- **Market**: S&P 500 breadth (percent above the 50-day and 200-day average, advancers and
  decliners, new highs and lows, McClellan oscillator) from `breadth_daily` (docs/breadth.md), and
  the day change of SPY, QQQ and IWM when the screener tracks them.
- **Watchlist movers**: top 5 up and down by 1-day change over the chosen watchlists (all by
  default). Pre-open adds the largest gaps (at least 1 percent) of the last session.
- **52-week extremes**: new highs and lows among watched symbols (and held ones when the holdings
  section is on: holdings are private and feed nothing else unless it is).
- **Earnings**: watched symbols (and held ones, with holdings on) reporting today (pre-open) or on the next trading day
  (close), from the screener's stored fundamentals. The provider does not say whether a date is
  confirmed, so the heading says "dates may be estimates".
- **Alerts**: count and up to 10 lines of the alerts fired since the previous digest (the digest
  stores the newest `alert_log` id it covered; the first digest looks back 24 hours). The cursor
  only advances for a digest that was queued with the alerts section on; `nochannel` and `empty`
  digests leave it, and a digest being replaced starts from the one before it.
- **Holdings** (off by default): per-symbol day move of symbols with a positive net quantity
  (buys minus sells) in any portfolio. Position sizes are not used. Portfolio profit and loss in
  money needs server-side position and currency math: a follow-up.
- **AI summary** (optional): 2 to 4 sentences on top, from the server's AI backend (docs/ai.md),
  60 second timeout, cloud rate limit (`AI_CLOUD_RATE_PER_MIN`) respected. Any failure gives the
  digest without it. Previews skip the AI call (the tab says the summary is added when sent).

Snapshots count only when they are of the session the edition reports on; anything staler is left
out rather than presented as news.

## Delivery

The user picks among the instance channels the server has configured, plus an optional personal
webhook URL. Deliveries are `alert_deliveries` rows with `digest_id` set (and no `log_id`), so they
use the alert outbox: the same transports, retry schedule (attempts at 0 s, 10 s, 60 s, 5 min,
30 min) and metrics. Email subject and push title: `TickerGlass pre-open digest · 2026-12-17`.
Choosing the instance "webhook" channel and also entering a personal webhook sends to both (the
operator's global URL and the user's own). Webhooks receive JSON `{digest: {edition, day}, subject, message, createdAt}`.

The personal webhook goes through the same SSRF guard as a per-alert webhook: public hosts only
unless the operator set `ALERTS_WEBHOOK_ALLOW_PRIVATE`, checked on save, when queued and again
(pinned) when sent. Instance channels are shared by every user of the server, so the holdings
section is off by default and the settings say so.

## API

All under `/api/digest`, for the signed-in user.

| Route | |
| --- | --- |
| `GET`, `PUT /prefs` | preferences (stored as the settings key `digest`) |
| `GET /history?limit=` | own stored digests, newest first, with delivery states |
| `POST /preview?edition=close\|preopen` | build now from the saved preferences, without the AI summary; nothing is sent or stored; 6 per minute per user (429) |
| `POST /send-now?edition=` | build, store (replacing that day's earlier one) and send; 1 per minute per user (429), 400 without a channel |

## Preferences

```json
{
  "close": true, "preopen": false, "preopenTime": "08:30",
  "channels": ["ntfy"], "webhookUrl": null,
  "lists": [],
  "sections": {"market": true, "movers": true, "highs": true, "earnings": true,
               "alerts": true, "holdings": false},
  "ai": false
}
```

## Code

`api/src/tickerglass_api/services/digest/`: `build.py` (pure builder), `gather.py` (reads),
`schedule.py` (when), `job.py` (`DigestJob`, started in the app lifespan; the screener job calls
`on_snapshot` after a snapshot run), `deliver.py` (store and queue), `summary.py` (AI),
`prefs.py`. Web: `apps/web/src/digest/`.
