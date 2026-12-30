# Daily digest

A short market summary, laid out for each channel and sent through the notification channels that alerts use
(docs/alerts.md section 4). Off by default; each user turns on either edition or both in
Settings → Digest.

## Editions

| Edition  | When                                                                      | Reports on                                  |
| -------- | ------------------------------------------------------------------------- | ------------------------------------------- |
| Close    | right after a `done` or `partial` screener snapshot run, on a trading day | that session                                |
| Pre-open | each user's time (default 08:30 in `SCREENER_TZ`), trading days only      | the previous session, plus today's earnings |

Trading days come from `services/holidays.py` (NYSE rules plus `MARKET_EXTRA_HOLIDAYS`). A
pre-open digest is still sent up to three hours after its time (a restart in between), never later.
Wall-clock times are turned into instants per day, so daylight-saving changes need no care.

The close pass is started once, by the end of the snapshot run. When the server stops while it is
building, the schedule loop finishes it after the restart (`close_tick`): from 5 minutes after the
run, for sessions at most 3 days old, at most 3 attempts per user. Users who saved their digest
preferences after the run are left out, so switching the edition on never sends an old digest.

The pre-open time must be before 12:00 (the API refuses a later one). A scheduled digest with nothing
to report is stored with status `empty` and not sent; "Send now" always sends. A close digest built
from a `partial` screener run is replaced by a later complete run of the same day as long as none of
its deliveries has been sent; otherwise it stays.

Every digest is stored once per user, edition and day (`digests`, unique on
`owner_id, edition, day`): a restart, a re-run or a second worker never sends it twice. The job
holds the `job_leases` row `digest` while it builds.

"Send now" and Preview for the close edition use the latest session with a finished screener
snapshot run: between the close and the end of the nightly run (`SCREENER_RUN_AT`) that is still the
previous session. The scheduled digest of the day then follows as usual. While a snapshot run is
replacing prices both answer 409 with its progress: each symbol keeps only its newest snapshot, so a
digest made in the middle of a run would have holes.

## Content

Sections without content are skipped. The digest is stored as structured `content` (sections of
groups of rows, see `build.py`) and each channel lays it out itself; `body` is the plain-text
version, capped at 3500 characters. Where a limit applies, the longest lists lose rows first (the
smallest moves among movers) and end in "… N more".

- **Headline**: one sentence from the S&P 500 (SPY) move and breadth, also in the email subject.
  It never uses watchlists or holdings, because subjects show on lock screens and shared channels.
  Left out when the market section is off or has no data.
- **Names and prices** come from `screener_symbols` and the snapshots. Prices have no currency
  sign: snapshots do not store the currency, and some futures are quoted in cents.

- **Market**: S&P 500 breadth (percent above the 50-day and 200-day average, advancers and
  decliners, new highs and lows, McClellan oscillator) from `breadth_daily` (docs/breadth.md), and
  the day change of SPY, QQQ and IWM when the screener tracks them.
- **Watchlist movers**: by 1-day change over the chosen watchlists (all by default), grouped into
  stocks and ETFs (top 5 up and down), crypto and commodities (top 3 up and down each). Pre-open adds the largest gaps (at least 1 percent) of the last session.
- **52-week highs and lows**: new highs and lows among watched symbols (and held ones when the holdings
  section is on: holdings are private and feed nothing else unless it is).
- **Earnings**: watched symbols (and held ones, with holdings on) reporting today (pre-open) or on the next trading day
  (close), from the screener's stored fundamentals. The provider does not say whether a date is
  confirmed, so a note says "Dates may be estimates".
- **Economic events**: medium and high impact US releases today (pre-open), or from the next day to
  the next trading day (close, so releases on an exchange holiday are included), with their New York
  times and, over several dates, their dates (docs/calendar.md). Past the end of the BLS table the
  section says that BLS dates are not available yet. Left out when `MACRO_CALENDAR=false`.
- **Alerts**: count and up to 10 lines of the alerts fired since the previous digest (the digest
  stores the newest `alert_log` id it covered; the first digest looks back 24 hours). The cursor
  only advances for a digest that was queued with the alerts section on; `nochannel` and `empty`
  digests leave it, and a digest being replaced starts from the one before it. Log ids are never
  reused, so alerts fired after the log was cleared are still counted.
- **Holdings** (off by default): per-symbol day move of symbols with a positive net quantity
  (buys minus sells) in any portfolio. Position sizes are not used. Portfolio profit and loss in
  money needs server-side position and currency math: a follow-up.
- **AI summary** (optional): 3 to 5 sentences on top, written to be read aloud (names instead of
  tickers, few and rounded figures; `content.summary` in the webhook is ready for text to speech), from the server's AI backend (docs/ai.md),
  up to `AI_TIMEOUT_S` (a local reasoning model can think for minutes), cloud rate limit (`AI_CLOUD_RATE_PER_MIN`) respected. Any failure gives the
  digest without it. Previews skip the AI call (the tab says the summary is added when sent).

Crypto days end at midnight UTC, after the nightly run, so the newest finished crypto day is usually
the one before the session: it is shown with its own date.

Other snapshots count only when they are of the session the edition reports on; anything staler is left
out rather than presented as news.

## Delivery

Channels are set up in **Settings -> Channels** (environment variables are optional and win; see
[alerts.md](alerts.md#41-configuration)).

The user picks among the instance channels the server has configured (webhook, Telegram, email,
ntfy, Gotify, Apprise, Slack, Mattermost; the same ones alerts use), plus an optional personal
webhook URL. Settings lists the unconfigured ones too, disabled. Deliveries are `alert_deliveries` rows with `digest_id` set (and no `log_id`), so they
use the alert outbox: the same transports, retry schedule (attempts at 0 s, 10 s, 60 s, 5 min,
30 min) and metrics. Email subject: `Market close · Mon 21 Dec: S&P 500 +0.56%, …`; push title:
`Market close · Mon 21 Dec 2026`.
Choosing the instance "webhook" channel and also entering a personal webhook sends to both (the
operator's global URL and the user's own). Webhooks receive JSON `{digest: {edition, day}, subject, message, createdAt, headline, content}`.

| Channel       | Layout                                                                                                                               |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| Email         | HTML (light, dark through `prefers-color-scheme`, nothing remote) with a plain-text part; a link to the app when `PUBLIC_URL` is set |
| Telegram      | HTML parse mode, columns at most 32 characters wide; sent again as plain text if Telegram refuses the markup                         |
| Slack         | Block Kit with a text fallback                                                                                                       |
| Mattermost    | markdown tables                                                                                                                      |
| Gotify        | markdown lists                                                                                                                       |
| ntfy, Apprise | plain text, one entry per line; ntfy turns messages over 4096 bytes into attachments, so it stays under that                         |

Chat marks moves with 🟢 and 🔴, and names crypto and commodities instead of showing their ticker.
Digests stored before `content` existed (it is null) are sent and shown as their plain text.

The personal webhook goes through the same SSRF guard as a per-alert webhook: public hosts only
unless the operator set `ALERTS_WEBHOOK_ALLOW_PRIVATE`, checked on save, when queued and again
(pinned) when sent. Instance channels are shared by every user of the server, so the holdings
section is off by default and the settings say so.

## API

All under `/api/digest`, for the signed-in user.

| Route                                  |                                                                                                                                                                                                              |
| -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `GET`, `PUT /prefs`                    | preferences (stored as the settings key `digest`)                                                                                                                                                            |
| `GET /history?limit=`                  | own stored digests, newest first, with delivery states                                                                                                                                                       |
| `GET /schedule`                        | when each edition is sent next: `{timeZone, preopenAt, closeAfter, closeRunning}`; `closeAfter` is the next nightly run's start, null when none is scheduled                                                 |
| `POST /preview?edition=close\|preopen` | build now from the saved preferences, without the AI summary; nothing is sent or stored; 6 per minute per user (429)                                                                                         |
| `GET /send-now`                        | the newest send that waits for its AI summary: `{edition, day, status: writing\|sent\|failed, summary}`, or null                                                                                             |
| `POST /send-now?edition=`              | build, store (replacing that day's earlier one) and send; 1 per minute per user (429), 400 without a channel; with the AI summary on it answers 202 and goes on in the background (409 while one is running) |

## Digest panel

Navigator → Digest (`digest/DigestPanel.tsx`), next to Alerts. **Read** shows the newest digest, steps
through the older ones and opens a symbol on the chart; **Schedule** switches the editions and picks the
time and channels. It shares `useDigest` with Settings → Digest, which also has Preview, Send now, the
sections, watchlists and AI summary. A dot on the rail marks a digest this browser has not shown yet
(checked on start, when the page is shown again and every 5 minutes).

## Preferences

```json
{
  "close": true,
  "preopen": false,
  "preopenTime": "08:30",
  "channels": ["ntfy"],
  "webhookUrl": null,
  "lists": [],
  "sections": {
    "market": true,
    "movers": true,
    "highs": true,
    "earnings": true,
    "macro": true,
    "alerts": true,
    "holdings": false
  },
  "ai": false
}
```

## Code

`api/src/tickerglass_api/services/digest/`: `build.py` (pure builder), `render/` (one layout per channel), `gather.py` (reads),
`schedule.py` (when), `job.py` (`DigestJob`, started in the app lifespan; the screener job calls
`on_snapshot` after a snapshot run), `deliver.py` (store and queue), `summary.py` (AI),
`prefs.py`. Web: `apps/web/src/digest/`.
