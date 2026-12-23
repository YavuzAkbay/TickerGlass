# MCP server (AI clients)

TickerGlass can act as an [MCP](https://modelcontextprotocol.io) server, so an AI client such as
Claude Code, Claude Desktop or Cursor can read your market data and your saved data: quotes, price
bars, fundamentals, events, news, the screener, watchlists, alerts, notes and portfolio
transactions. It is **read-only**: nothing can be created, changed or deleted through it. It is off
by default, and has no daily quota, only the per-token rate limit below.

The design notes are in [design/mcp-server.md](design/mcp-server.md).

## Turn it on

An admin turns it on under **Settings → MCP → Let AI clients connect**; it works at once, without a
restart. The choice is kept and wins over `MCP_ENABLED`, which is only the default until then. The
desktop app serves it too, to clients on the same computer, and always asks for a token.

Optional settings in `.env` (or the environment of the `api` container, or the all-in-one image):

| Variable              | Default | Meaning                                                                                                                                                   |
| --------------------- | ------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `MCP_ENABLED`         | `false` | Default of the switch above. While off, `/api/mcp` answers 404 (creating tokens still works).                                                             |
| `MCP_RATE_PER_MIN`    | `120`   | Requests per user per minute (all of a user's tokens share it); over it the endpoint answers 429 with `Retry-After`. `0` turns the limit off.             |
| `MCP_ALLOWED_ORIGINS` | empty   | Browser origins (`https://app.example.com`, comma-separated) allowed to call it. Clients that are not web pages send no `Origin` header and need nothing. |

## Create a token

Every user has their own tokens. A token is `tg_mcp_` followed by 43 random characters, shown **once**
when it is created (TickerGlass stores only a hash). A user can have 20 active tokens; they can set an
expiry (1 to 365 days) and revoke a token at any time.

Open **Settings → MCP** in the app. Give the token a name and an expiry (never, 30, 90 or 365
days), press **Create token**, and copy it from the box that appears: it is shown once, with a
ready-to-paste `claude mcp add` command and a JSON config. The same screen lists your tokens (last
used, expiry, status) and revokes them. The switch at the top shows whether MCP is on.

The same thing through the API, signed in as yourself (skip the first command when no sign-in is
configured):

```sh
curl -c jar.txt -H 'content-type: application/json' \
  -d '{"username":"alice","password":"..."}' https://HOST/api/auth/login
curl -b jar.txt -H 'content-type: application/json' \
  -d '{"name":"Claude Code","expiresInDays":90}' https://HOST/api/me/mcp-tokens
```

The answer holds the `token`. List with `GET /api/me/mcp-tokens` (name, created, last used, expiry,
revoked; never the token) and revoke with `DELETE /api/me/mcp-tokens/{id}`. With only `AUTH_PASSWORD`
set, sign in as `admin` (or leave `username` out).

A token works on `/api/mcp` and nowhere else: it cannot read your data through the rest of the API
and it cannot create or revoke tokens.

## Connect a client

Claude Code:

```sh
claude mcp add --transport http tickerglass https://HOST/api/mcp \
  --header "Authorization: Bearer tg_mcp_..."
```

Clients with a JSON configuration for remote (HTTP) servers take the same two things, the URL and
the `Authorization` header; the exact keys differ a little between clients, for example:

```json
{
  "mcpServers": {
    "tickerglass": {
      "type": "http",
      "url": "https://HOST/api/mcp",
      "headers": { "Authorization": "Bearer tg_mcp_..." }
    }
  }
}
```

A client that can only start local (stdio) servers can go through a bridge such as
[`mcp-remote`](https://www.npmjs.com/package/mcp-remote), passing the URL and the same header.
Clients that only support OAuth sign-in to remote servers cannot connect: TickerGlass uses fixed
bearer tokens.

The endpoint speaks the MCP streamable HTTP transport in its stateless form: one POST per message,
JSON answers, no sessions. A `GET` or `DELETE` answers 405.

## Tools

All tools are read-only and say so in their annotations. Market data comes through the same upstream
budget as the app, so a busy client shares the provider's rate limit with your charts (the app's
requests win).

| Tool                        | What it returns                                                                                                                                    |
| --------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| `search_symbols`            | Tickers matching a company name or fragment                                                                                                        |
| `get_quotes`                | Latest quotes for up to 50 tickers                                                                                                                 |
| `get_bars`                  | OHLCV candles of one ticker: `interval`, `count` (max 1000), optional `from` / `to` (ISO 8601 or unix seconds)                                     |
| `get_fundamentals`          | Valuation and financial statements, when the data provider has them                                                                                |
| `get_events`                | Earnings, dividends and splits (the 40 most recent of each)                                                                                        |
| `get_insider_trades`        | Insider transactions (SEC Form 4) of a US ticker with a 90-day summary, when SEC contact details are configured                                    |
| `get_sec_filings`           | Recent SEC filings (10-K, 10-Q, 8-K with items, ...) of a US ticker with links, optionally one group, when SEC contact details are configured      |
| `get_institutional_holders` | Largest institutional holders (SEC 13F) of a US ticker with the change since the previous quarter, when the server has 13F data enabled and loaded |
| `get_news`                  | Recent headlines, when the data provider has news                                                                                                  |
| `screener_fields`           | The screener's fields, one line each (`id (type, unit) ops ...; values ...`), grouped by category                                                  |
| `screener_scan`             | A screener scan in the app's own format: `universe`, `filter`, `sort`, `limit` (max 50); returns `total` and rows                                  |
| `list_watchlists`           | Your watchlists with their symbols                                                                                                                 |
| `list_alerts`               | Your alerts (condition, status) and the most recent times they fired. Delivery settings and webhook addresses are never included                   |
| `list_notes`                | Your notes or trade-journal notes, newest first                                                                                                    |
| `list_portfolios`           | Your portfolios with their recorded transactions. Holdings and profit are not computed here                                                        |

Results come as structured content plus the same JSON as text. Long results are cut at fixed sizes
(bars, rows, notes, transactions) and carry `truncated: true` when something was left out. A problem
the model can act on (an unknown field, a provider that has no news, a rate limit) comes back as an
error result with a plain-language message, not as a protocol failure. The tool descriptions tell the
model the data is for information and not financial advice.

## Security notes

- **A token reads everything its user can see** through these tools: watchlists, alerts, notes and
  transactions as well as market data. Treat it like a password: keep it out of shared configs and
  repositories, give each client its own token, set an expiry, and revoke it when you stop using the
  client. Someone with access to the machine that runs the client has the token.
- **What a tool returns goes to the AI model behind the client**, which may be a cloud service. Only
  connect clients whose model you are happy to show that data to.
- **Use HTTPS** whenever the server is reachable beyond localhost; a token sent over plain HTTP can be
  read on the way. See [self-hosting](self-hosting.md#exposing-it-safely).
- **Without a sign-in method (open mode) the endpoint is open** to anyone who can reach the server,
  like the rest of the app: a request with no `Authorization` header is served as the owner. Set
  `AUTH_PASSWORD` (or single sign-on) before turning MCP on for a server that others can reach. A
  request that does carry an invalid token is refused in any mode.
- Session cookies and the alerts service token are **not** accepted on `/api/mcp`, so a web page cannot
  ride your browser session into it. Browser requests carry an `Origin` header and are refused unless
  you list the origin in `MCP_ALLOWED_ORIGINS`.
- Wrong tokens count against the client's address: five misses lock that address out of the endpoint
  for a minute (429). A valid token still works from a locked address, so someone sharing your
  address cannot shut you out by guessing.
- **When a token stops.** Disabling a user, or deleting them, stops their tokens at once. Changing
  a password (your own, or an admin's reset) **revokes all of that user's tokens**: create new ones
  afterwards. Removing someone from an OIDC or trusted-proxy allow-list does **not** revoke their
  tokens (TickerGlass does not see that change): disable their account, or revoke their tokens
  under **Settings**, as well. Changing the server's `AUTH_PASSWORD` does not revoke the owner's
  tokens either; revoke them if the old password was exposed.
- Tokens are stored as SHA-256 hashes; the database (and so a backup) cannot be used to recover one.
  Restoring a backup restores the token table as it was then, so a token revoked after that backup
  works again until you revoke it once more: after a restore, revoke any token that leaked.
- Logs never contain the token (it travels in a header). Do not paste it into the URL.

## Troubleshooting

| Answer | Meaning                                                                                              |
| ------ | ---------------------------------------------------------------------------------------------------- |
| 404    | MCP is off (or the path is wrong: it is `/api/mcp`)                                                  |
| 401    | Missing, wrong, expired or revoked token, or the user is disabled. Create a new token                |
| 403    | The request has an `Origin` header that is not in `MCP_ALLOWED_ORIGINS`                              |
| 405    | Only `POST` is served                                                                                |
| 429    | Too many wrong tokens from this address, or the user's `MCP_RATE_PER_MIN` is used up (`Retry-After`) |

Behind a reverse proxy, forward `/api/` to the API as usual; nothing else is needed (the bundled nginx
already does). If every client appears to share one address, set `TRUSTED_PROXIES` so the lockout counts
real client addresses, see [self-hosting](self-hosting.md#client-addresses-and-https-behind-a-proxy).
