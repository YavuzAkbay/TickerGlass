# A1: AI screener (natural language → screen)

Roadmap v3 item A1. Ask AI turns a sentence ("profitable tech stocks with RSI under 30 and price
above the 200-day average") into a screener filter, runs it, and offers to open it in the screener.

## Decisions

- **One read-only tool, `screener_scan`.** The model sends a `ScreenSpec`-shaped object; the browser
  validates it, runs it against `POST /screener/scan` and returns a summary. It changes nothing
  by itself, so it is offered even when "Draw" (allow chart changes) is off.
- **The user opens the result.** The tool result carries the validated spec; the panel shows an
  "Open in screener" button under the answer. The click calls
  `useScreenerPrefs.getState().applySpec(spec, null)` and `openScreen('screener')`. The AI never
  navigates away from the chart on its own, and the screener page reads its draft from the prefs
  at mount, so no live-state sync is needed (the AI panel and the screener are never mounted
  together).
- **Tiers: Standard and Full.** The field catalogue is too large for Basic models, which stay on
  the short script (same reason as `search_indicators`). Mirrored in `api/.../ai/tiers.py`
  (`STANDARD_TOOLS`) and `MIN_TIER` in `apps/web/src/ai/tools.ts`. The server enforces the list.
- **No SQL, no new endpoint.** The model only produces the existing wire contract
  (`apps/web/src/screener/server/types.ts`, `schemaVersion: 1`): `universe`, `filter` (rules,
  formula rules, nested groups), `sort`, `limit`. Formula rules reuse the safe parser, so
  `last / sma200 - 1 > 0.1` needs nothing new.
- **Validation is layered and strict.** (1) `parseSpec` / `parseFilter` drop malformed nodes;
  anything it drops is reported back as an error rather than silently ignored (compare the input
  with the parsed output). (2) Field ids and ops are checked against `GET /screener/fields`
  (`FieldDef.ops`, `available`, `enumValues`); unknown fields come back with the closest
  matches. (3) The server's 422 (`unknown_field`, `bad_op`, `bad_value`, `bad_formula`,
  `too_complex`) is returned to the model verbatim so it can retry within the normal tool-round
  cap. Limits: at most 10 formula rules, 50 rules, depth 2, result `limit` clamped to 25 for the
  model's copy (the user's screener page keeps the normal page size).
- **Field catalogue in the tool, not the prompt.** A second read-only tool, `screener_fields`,
  returns the fields grouped by category (id, type, unit, ops, enum values, `available` only);
  `screener_scan`'s description lists only the category names and tells the model to call
  `screener_fields` first. This keeps the base prompt short for every conversation that never
  touches the screener. Output is compact (one line per field) and capped.
- **Universe.** Model picks `{kind:'class', cls}` (stocks, etfs, commodities, crypto), a
  list id from `getLists`, or one of the user's watchlists by name (resolved in the browser to
  `{kind:'watchlist', id}`); explicit symbols are allowed up to the 1000 cap.
- **Read-back for the explanation.** The result the model reads: total matches, coverage,
  snapshot `asOf`, and the top rows (symbol, name, the fields used in the filter plus `last`,
  `chg1d`, `mcap`), plain numbers, no nulls (`prune`). The prompt tells it to explain the filter
  in words, quote only returned figures, and say so when the snapshot is old or the field is
  unavailable for the provider.
- **No snapshot / screener off.** If `GET /screener/status` says disabled, unsupported or first
  run, the tool fails with that reason instead of guessing; the model then says the screener
  needs the nightly snapshot.
- **Not financial advice.** The existing prompt rules (no entries, stops, sizing, targets, "not
  financial advice" line) apply; a screen result is a list of matches, never a recommendation.

## Code map

| Piece                       | Where                                                                                          |
| --------------------------- | ---------------------------------------------------------------------------------------------- |
| Tool schemas and runners    | `apps/web/src/ai/screenerTools.ts` (new, like `fullTools.ts`)                                  |
| Dispatch + tier + read-only | `apps/web/src/ai/tools.ts` (`TOOL_SCHEMAS`, `MIN_TIER`, `READ_ONLY_TOOLS`, `runToolUnchecked`) |
| Server tool allow-list      | `api/src/tickerglass_api/ai/tiers.py` (`STANDARD_TOOLS`)                                       |
| Prompt paragraph            | `api/src/tickerglass_api/ai/prompt.py` (`RELAXED_TOOLS_PROMPT`)                                |
| "Open in screener" button   | `apps/web/src/ai/AiPanel.tsx` + message field set in `chat.ts`                                 |
| Tests                       | `apps/web/src/ai/screenerTools.test.ts`, `api/tests/test_ai.py` (tier list), demo AI scenario  |

`screener_scan` does not use the chart (`actsOnLiveChart` returns false for it).

## Tests

- Spec validation: valid spec passes; unknown field, wrong op for a field, `available: false`,
  bad value, depth 3, 51 rules, 11 formula rules, malformed nodes (reported, not dropped).
- Server 422 passed back to the model; status disabled / first run fails with a reason.
- Universe resolution: class, list, watchlist by name (missing name → error), symbols cap.
- Result shaping: limit clamp, nulls pruned, size under `MAX_RESULT_CHARS`.
- Tier lists: Basic does not get the tools; Standard and Full do; server list matches client.
- Demo AI provider scenario for the smoke test (`AI_PROVIDER=demo`).

## Later

Save the screen from the answer (name + alert), AI-suggested columns, follow-up refinement
("only those above $10 billion") reusing the previous spec held in the conversation.
