# A4: MCP server

Roadmap v3 item A4. Lets an AI client (Claude Desktop / Claude Code / Cursor / any MCP client)
read the user's TickerGlass data: quotes, bars, fundamentals, screener scans, watchlists, alerts,
notes. Self-hosted, no request cap (hosted charting products meter this per day).

Status: built 2026-12-01 (API, token UI in Settings → MCP, security audit fixes). Design approved 2026-12-01: **architecture A (in the API), reads only in v1**; B (a Node sidecar
for indicator tools) stays a later option.

## 1. What the research found

- **Auth.** The API has no per-user API token. Session cookies, OIDC, trusted header and the alerts
  service token exist. The alerts token (`X-Alerts-Token`) maps to the SYSTEM principal, which reads
  every user's data: it must never back an MCP credential. `AuthMiddleware._principal` (api
  `auth.py`) is the single place identities are resolved; a `Bearer` branch there yields a normal
  `CurrentUser`, and the existing owner scoping (`get_db`, `get_owned_db`, `ownership.py`) then
  applies for free.
- **No HTTP in the Node side.** `services/alerts` is a pure client of the API (no listener). A new
  Node HTTP service would need compose, both Dockerfiles (explicit `package.json` copies and the
  lockfile), the all-in-one entrypoint, nginx, Helm and the release matrix.
- **Indicator math is TypeScript.** `IndicatorRuntime` (`packages/indicators/src/runtime.ts`) is
  pure and synchronous and could be reused in Node. There is no Python equivalent.
- **Everything under `/api/` is already routed** by nginx in every deployment (compose, all-in-one
  image, Helm, NAS templates). A route inside the API needs no deployment change.
- **MCP protocol (from the official docs, researched 2026-12-01; verify against the installed SDK
  before building).** HTTP transport is a single endpoint; the newest spec revision reported by the
  docs (2026-07-28) is stateless (no session id, no GET stream), older clients still speak the
  2025-11-25 session flavour. Authorization in the spec is OAuth 2.1; common clients also accept a
  fixed `Authorization: Bearer ...` header (Claude Code `--header`, Claude custom connectors with
  fixed credentials). Servers must validate `Origin`, must not pass tokens through, tool results use
  `structuredContent` plus a text copy, and errors use `isError`. The Python SDK (`mcp`, mounted as
  a Starlette app) and the TypeScript SDK both exist; the Python one needs its session manager run
  in the host app's lifespan when mounted.
- **Installed SDK (checked 2026-12-01, `mcp` 2.3.0 + `mcp-types`).** This is the 2.x line:
  `FastMCP` is gone (`mcp.server.mcpserver.MCPServer` replaces it) and the low-level `Server`
  takes `on_list_tools` / `on_call_tool` handlers. The build uses the low-level `Server` (full
  control of the input schemas and the result shape) behind `StreamableHTTPSessionManager(
stateless=True, json_response=True)`; the SDK's own client negotiates both the 2025
  `initialize` flavour and the stateless 2026-07-28 one against it. Facts that shaped the code:
  the manager's `run()` can be entered once per instance (a fresh one per app startup, in the
  app's lifespan); a stateless GET opens a stream that never ends, so the endpoint answers GET
  and DELETE with 405; DNS-rebinding protection (`TransportSecuritySettings`) is on by default
  for a localhost bind and checks `Host` against a fixed list, which breaks every proxied
  deployment, so it is off and `Origin` plus the bearer token do that job; tool handlers run in
  the request's context, so a `ContextVar` set around `handle_request` carries the user.
  Details are in the docstring of `api/src/tickerglass_api/mcp/server.py`.

## 2. Architecture (decided: A, with B as a later option)

**A. In the API, Python (recommended).** Mount the MCP endpoint inside FastAPI at `/api/mcp`
(streamable HTTP, stateless). Tools call the same Python services the routes use. Works in every
deployment with no new container, nginx or Helm change; ownership scoping reuses the existing
sessions; tokens live in the API's database. Limit: no indicator math in v1 (data tools only:
quotes, bars, fundamentals, news, events, screener, watchlists, alerts, notes, portfolio
transactions).

**B. New Node service `services/mcp`.** Same SDK language as the indicator code, so tools like
"RSI(14) of AAPL on the daily" and "evaluate this alert condition" work. Cost: a new container and
all the wiring listed in section 1, a service-to-API credential that must still be per user
(the service would call `/api` with the user's own token, never the SYSTEM token), and one more
process to supervise in the all-in-one image.

**C. A then B.** Ship A now; add indicator tools later as a small Node sidecar the API proxies
to, if demand shows. Same outcome as B eventually with less risk up front. (Recommended path.)

The rest of this note assumes A, written so nothing in it blocks C.

## 3. Credentials

- New table `api_tokens` (owner-scoped via `owner_id`, registered with the ownership installer):
  `id`, `owner_id`, `name`, `token_hash` (SHA-256 of a 32-byte random token, shown once as
  `tg_mcp_...`), `created_at`, `last_used_at`, `expires_at`
  (optional), `revoked_at`. Only the hash is stored; lookup by hash with constant-time compare.
- `AuthMiddleware`: requests to `/api/mcp` take their own branch (`mcp/gate.py`): an
  `Authorization: Bearer` token resolves to the owner's `CurrentUser` (method `token`); session
  cookies, proxy headers and the alerts token are not looked at there (a cookie would make the
  endpoint reachable cross-site). A disabled user's tokens stop working. Other API routes do not
  accept these tokens (a token is for MCP, not a general API key), so a token cannot manage
  tokens. The token routes are `GET/POST /api/me/mcp-tokens` and `DELETE /api/me/mcp-tokens/{id}`
  next to the other self-service routes (`me_router`).
- Failed attempts count against the existing `LoginLimiter` (per IP) so token guessing is locked
  out; successes are rate limited per token (sliding minute, default 120, `MCP_RATE_PER_MIN`, 0 =
  off), extracted from the AI cloud limiter into a shared helper.
- In open mode (no auth configured) the endpoint is reachable by anyone who can reach the server,
  like the rest of the API; the settings tab says so. Off by default: `MCP_ENABLED=false`.
- UI: Settings → a new "MCP" section (any user, for their own tokens): create (name, optional expiry), copy once, list with last used, revoke. Admin switch is the env
  flag. Docs show `claude mcp add --transport http ... --header "Authorization: Bearer ..."` and
  the JSON for other clients.

## 4. Tools (v1)

All tools carry `readOnlyHint: true` annotations except the write ones, return `structuredContent`
and a JSON text copy, cap result size (rows, bars) with a `truncated` flag, and report problems as
`isError` text the model can act on. Market data goes through the existing upstream guard so MCP
traffic shares the provider budget.

| Tool               | Wraps                       | Notes                                        |
| ------------------ | --------------------------- | -------------------------------------------- |
| `search_symbols`   | `/symbols/search`           |                                              |
| `get_quotes`       | `/quotes`                   | up to 50 symbols                             |
| `get_bars`         | `/bars`                     | interval, count (max 1000), optional from/to |
| `get_fundamentals` | `/fundamentals/{symbol}`    | provider may not support it                  |
| `get_events`       | `/events/{symbol}`          | earnings, dividends, splits                  |
| `get_news`         | `/news/{symbol}`            | when the provider has news                   |
| `screener_fields`  | `/screener/fields`          | same compact listing as the Ask AI tool      |
| `screener_scan`    | `/screener/scan`            | spec in the app's own wire format; 422 text  |
| `list_watchlists`  | `/watchlists`               | the user's own                               |
| `list_alerts`      | `/alerts`, `/alerts/log`    | status filter, recent fires                  |
| `list_notes`       | `/notes`                    | notes and journal                            |
| `list_portfolios`  | `/portfolios`, transactions | transactions only; holdings maths is browser |

**No write tools in v1** (decided). Tokens therefore have no scope column yet; add `scope` with the
first write tool. Alert creation stays out for good: alerts need the dialog's checks (indicator
references, drawings), and the Ask AI proposal flow covers that with a human review.

Prompts and resources: none in v1.

## 5. Security notes

- Token never passes to anything else; tokens are not accepted outside `/api/mcp`.
- `Origin` is validated when present (allow-list from `MCP_ALLOWED_ORIGINS`, default: none needed for
  non-browser clients, browsers are refused); DNS rebinding is handled by the same check plus the
  token requirement.
- Tool inputs are validated with the same models the routes use; sizes and counts are capped.
- The token travels only in the `Authorization` header, which uvicorn's access log does not print
  (`logredact` already masks the `auth_token` query parameter; there is nothing to redact here).
- Descriptions and results contain no secrets; the screener tool's 422 messages are the same text
  the app shows.
- Not financial advice: tool descriptions say data is for information; results are data, not
  recommendations.

## 6. Tests

Token create/hash/revoke/expiry/disabled user; bearer accepted on `/api/mcp` only; per-user isolation (user A's token never sees user B's watchlists); limiter lockout and
per-token rate; each tool against the demo provider with a fake MCP client over the streamable HTTP
transport; size caps; open-mode behaviour; a protocol
conformance smoke with the SDK's own client.

## 7. Open questions

1. ~~A vs B vs C~~ decided: A now, B later if wanted.
2. ~~Writes in v1~~ decided: reads only.
3. SDK package and version: `mcp` 2.3.0 (see section 1). Which spec revisions Claude Code, Claude
   custom connectors, Cursor and VS Code speak today is still unconfirmed: only the SDK's own client
   was run against the demo server (both handshakes). Try each real client when the settings
   screen lands.
