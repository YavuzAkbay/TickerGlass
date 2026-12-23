# Ask AI about the chart

Ask a language model questions about the chart you are looking at: "What happened here?", "Where
are support and resistance?", "What do the indicators say?", "Is this stock cheap?". By default the
model runs on your own hardware through [Ollama](https://ollama.com), and your charts and questions
go to that Ollama server only. An admin can also connect cloud models (OpenAI, OpenRouter, Z.ai GLM,
DeepSeek, OpenCode Zen…) with an API key; see [Cloud and other connections](#cloud-and-other-connections).

The design notes are in [design/local-ai.md](design/local-ai.md).

## How it works

1. You open **Ask AI** in the right-hand navigator (the sparkle icon) and type a question.
2. The browser condenses the chart into a short text brief:
   - the symbol, interval and timezone;
   - statistics worked out in code: change, high and low with dates, biggest moves, volatility,
     ATR, trend slope, volume against the bars before, swing highs and lows, what came before and
     after;
   - the bars as a small table, with a column for every indicator on the chart;
   - your drawings near that part of the chart.
3. If the model can read images, a picture of the chart goes along too.
4. TickerGlass sends this to Ollama with instructions to use only the given data, to quote dates
   and prices from it, and not to give buy or sell advice. The answer streams back as it is
   written.

A chart question does not include your watchlists, portfolio or account. Four other features send
their own data, only when you use them:

| Feature                     | What the model gets                                                           |
| --------------------------- | ----------------------------------------------------------------------------- |
| Journal coach               | portfolio name, journal statistics (with P&L), setups, tags, best/worst trade |
| Watchlist review            | the list's name, symbols, sections, flags and market data                     |
| Earnings recap              | the numbers of that report                                                    |
| Daily digest **AI summary** | the digest text, including moves of what you hold if that section is on       |

The digest summary is off by default; once on, it runs on schedule with the server's default model.
In Ask AI, click the context line above any of your questions to see exactly what was sent.

## Set it up

### 1. Run Ollama and pull a model

Install Ollama on a machine with enough memory (a GPU or Apple Silicon helps a lot, but is not
required), then pull a model.

Two rules:

1. **7 billion parameters or more; 9B and up is better.** Smaller models misread numbers and
   usually ignore the chart tools.
2. **Tool calling** (Ollama's _tools_ capability) is needed for the AI to add indicators and draw.
   Settings → AI marks such models **chart tools**, and vision models **reads images**.

Recommended as of November 2026 (all with tool calling, vision and reasoning; Ollama downloads are 4-bit, the Unsloth rows
show their quant in the tag; allow 1–3 GB more for the context window; on Apple Silicon unified memory counts):

| Free memory (RAM or VRAM) | Model                                                                       | Download | Notes                                                                    |
| ------------------------- | --------------------------------------------------------------------------- | -------- | ------------------------------------------------------------------------ |
| 8 GB                      | `qwen3.5:9b`                                                                | 6.6 GB   | Smallest model we recommend. Tools, vision, reasoning.                   |
| 8 GB                      | Unsloth Qwen3.8 27B, `hf.co/unsloth/Qwen3.8-27B-GGUF:UD-IQ2_XXS`            | 7.2 GB   | A 27B model at 2-bit: more knowledge, but 2-bit costs some precision.    |
| 12–16 GB                  | `gemma4:12b`                                                                | 7.7 GB   | Google Gemma 4. Tools and vision, leaves room for a 16K context.         |
| 12–16 GB                  | Unsloth Gemma 4 26B-A4B, `hf.co/unsloth/gemma-4-26B-A4B-it-GGUF:UD-IQ3_XXS` | 11.4 GB  | Mixture of experts: 26B of knowledge, only 4B active per token, so fast. |
| 16–24 GB                  | Unsloth Qwen3.8 27B, `hf.co/unsloth/Qwen3.8-27B-GGUF:UD-Q3_K_XL`            | 13.1 GB  | The same 27B at 3-bit, in about 13 GB.                                   |
| 24 GB +                   | `qwen3.8:27b`                                                               | 18 GB    | Best all-round pick: analysis, tool calling, chart pictures, reasoning.  |
| 24 GB +                   | `gemma4:26b`                                                                | 16 GB    | Faster alternative (mixture of experts).                                 |
| 32 GB +                   | `qwen3.6:35b`                                                               | 23 GB    | Larger mixture-of-experts model when you have the memory.                |

```sh
ollama pull qwen3.5:9b
# Unsloth Dynamic quants straight from Hugging Face:
ollama pull hf.co/unsloth/Qwen3.8-27B-GGUF:UD-Q3_K_XL
```

[Unsloth](https://unsloth.ai) Dynamic quants keep the important layers at higher precision, which
is how a 27B model runs on 8–16 GB. After pulling one from Hugging Face, check it shows the **chart
tools** tag in Settings → AI (Ollama reads the capability from the model's chat template).

### 2. Connect it in the app

As an admin, open **Settings → AI** (or click **Ask AI** in the right-hand navigator and then
**Connect Ollama…**):

1. The tab looks for Ollama by itself (this machine, the Docker host, an `ollama` container). If it
   is somewhere else, type its address, e.g. `http://192.168.1.10:11434`, and press **Test**.
2. The installed chat models are listed with their size and whether they read images. Leave
   **Users can pick any installed model** ticked, or untick it and choose which ones.
3. Pick a **Default model** and press **Connect**.

No restart is needed. Models you `ollama pull` later appear in this list and in everyone's model
picker straight away. **Turn off** disconnects.

#### Or with an environment variable

Set `OLLAMA_URL` for the API (in `.env`, the `api` container or the all-in-one image) and restart.
This wins over the in-app settings, which then show it read-only:

| Where Ollama runs                          | `OLLAMA_URL`                        |
| ------------------------------------------ | ----------------------------------- |
| Same machine, API run without Docker       | `http://localhost:11434`            |
| Same machine, TickerGlass in Docker        | `http://host.docker.internal:11434` |
| Another machine on your network            | `http://192.168.1.10:11434`         |
| The bundled container (`--profile ollama`) | `http://ollama:11434`               |

Ollama listens only on `127.0.0.1` by default. When TickerGlass runs in Docker or on another
machine, start Ollama with `OLLAMA_HOST=0.0.0.0` (on Linux: `systemctl edit ollama` and add
`Environment="OLLAMA_HOST=0.0.0.0"`). Do not expose port 11434 to the internet: Ollama has no
sign-in of its own.

The bundled `docker-compose.yml` already maps `host.docker.internal` to the host on Linux. To run
Ollama in the same stack instead:

```sh
docker compose --profile ollama up -d
docker compose exec ollama ollama pull qwen3.5:9b
# .env: OLLAMA_URL=http://ollama:11434
```

To try the interface without any model, set `AI_PROVIDER=demo`: answers are canned and only echo
what was received.

**Context window.** The model holds the chart data, the conversation, its reasoning and its answer
in one context window; there is no separate limit on reasoning or answer length. Settings → AI sets
the default (16K); each user can pick their own in the Ask AI panel (**Context window**, 8K–128K,
saved with their settings). Reasoning models (Qwen 3.x, Gemma 4) and chart tools work best with
32K or more. A larger window needs more memory on the Ollama machine. When it fills up, the answer
says so instead of stopping silently.

### 3. Optional settings

| Variable           | Default   | Meaning                                                                              |
| ------------------ | --------- | ------------------------------------------------------------------------------------ |
| `OLLAMA_URL`       | unset     | Ollama base URL; wins over Settings → AI. Unset: the in-app setting decides.         |
| `AI_PROVIDER`      | unset     | `ollama` or `demo`. Unset: `ollama` when `OLLAMA_URL` is set.                        |
| `AI_MODELS`        | all       | Comma list of the models users may pick, e.g. `qwen3.5:9b,qwen3.8:27b`.              |
| `AI_DEFAULT_MODEL` | first one | Preselected model.                                                                   |
| `AI_NUM_CTX`       | `16384`   | Context window sent to Ollama. The chart brief is sized to fit it.                   |
| `AI_TIMEOUT_S`     | `600`     | Seconds to wait for the answer to start (loading a model counts) and between chunks. |
| `AI_KEEP_ALIVE`    | Ollama's  | How long Ollama keeps the model loaded after a question: `5m`, `1h`, `-1` (forever). |
| `AI_MAX_IMAGE_MB`  | `4`       | Largest chart picture accepted.                                                      |
| `AI_MAX_CHARS`     | `400000`  | Largest conversation accepted, in characters.                                        |

A larger `AI_NUM_CTX` lets more bars through at full detail but uses more memory on the Ollama
machine. Ollama's own default is much smaller and would silently cut the data, so TickerGlass always
sends this value.

## Use it

- **The visible range.** With nothing selected, questions are about the part of the chart on
  screen. Scroll or zoom first to frame what you mean.
- **A range you pick.** Click **Select range** in the panel, press <kbd>Alt</kbd>+<kbd>Q</kbd>, or
  right-click the chart and choose **Ask AI about a range…**, then drag across the bars. A shaded
  band marks them and the panel shows a chip such as `3 Aug – 10 Sep · 29 bars`. Clear it with
  **×**, <kbd>Esc</kbd> on the chart, or by changing symbol or interval.
- **Follow-up questions** keep the conversation. The chart data is sent again only when the
  symbol, interval or range changes; older chart data in the conversation is then replaced by a
  short marker to save space.
- **Chart picture.** With a model that reads images, tick **Send a picture of the chart too**. For
  a selection the picture is cropped to the selected bars plus some on each side, with the band
  visible.
- **Stop** ends an answer; Ollama stops generating straight away. **New chat** starts a new
  conversation. Conversations are saved in your TickerGlass database (at most 300, without the
  pictures) and listed under **History**, where you can delete them; turn off **Save** in the panel
  to keep new ones in memory only. They are in database backups, not in **Settings → Export**.
- The chosen model and the picture setting are saved with your settings and follow you to other
  devices.

## Let the AI work on the chart

Models with tool support (Settings → AI and the model picker mark them **chart tools**; e.g.
`qwen3.5`, `qwen3.8`, `gemma4`) can change the chart while they answer. Ask for example:

- "Find bullish and bearish RSI divergences and draw them."
- "Add a 20-day Bollinger Band and tell me if price is stretched."
- "Mark the main support and resistance levels."
- "Analyze this stock fundamentally. Does it look cheap or expensive?"
- "Plot revenue and P/E under the chart."

The model only changes the chart when you ask it to (draw, mark, show, add, remove…); a question
like "summarize the chart" is answered in words. With **Draw** off it still uses the read-only
tools (fundamentals, levels, swings, divergences) but cannot change the chart. Its tools:

| Tool                   | What it does                                                                                     |
| ---------------------- | ------------------------------------------------------------------------------------------------ |
| `list_indicators`      | Reads the indicators on the chart and their latest values. Read-only.                            |
| `get_fundamentals`     | Reads the symbol's financial statements and valuation (see below). Read-only.                    |
| `find_levels`          | Finds support and resistance: prices where swings turned at least twice. Read-only.              |
| `find_swings`          | Lists swing highs and lows of price or an indicator, including one still forming. Read-only.     |
| `find_divergences`     | Finds regular and hidden, bullish and bearish divergences against RSI, MACD, … Read-only.        |
| `draw_level`           | Draws a found level as a line from where it formed (green support, red resistance).              |
| `draw_divergence`      | Draws a found divergence on price and on the oscillator (adds the oscillator if it is missing).  |
| `add_indicator`        | Adds RSI, MACD, … Volume, or a financial indicator (revenue, EPS, P/E, P/S, P/B, ROE, margins…). |
| `remove_indicator`     | Removes an indicator.                                                                            |
| `draw_trend_line`      | Draws a line between two points on price or an indicator pane.                                   |
| `draw_horizontal_line` | Draws a level at a given price.                                                                  |
| `clear_ai_drawings`    | Removes the lines it drew earlier in the conversation.                                           |

Levels, swings, divergences and fundamentals are **computed by TickerGlass**, not guessed by the
model:

- **Fundamentals:** from the provider's quarterly and annual statements (the same rows, trailing
  twelve months and split handling as the Financials indicators): TTM revenue, net income, EPS,
  cash flow, margins, year-over-year growth, ROE, cash, debt, debt to equity, current ratio; P/E,
  P/S, P/B, PEG, earnings and free cash flow yield at the latest price, and P/E and P/S at each past
  period (at the close of the day its figures became public, so load a long daily range for more
  history); the last 8 quarters and 4 fiscal years. Needs a provider with financial statements (Yahoo); there is
  no peer, sector or estimate data, so valuation is judged against the stock's own history.

- **Levels:** swing highs and lows (3 bars on each side, plus a swing still forming at the end)
  within 4% of each other form a level; at least two touches; ranked by touches, use as both
  support and resistance, recency and distance from the price, over the price range of the last
  250 bars. A level is drawn from its first touch.
- **Divergences:** the latest swing (even one still forming) is compared with the earliest swing
  5–60 bars before it that still makes a clean line to it, against RSI 14 or the MACD histogram
  (the MACD line on request) computed directly; the indicator is added only when a divergence is
  drawn. Two swings count only if they belong to one move (no lows on either side of a whole
  rally), and each swing starts at most one divergence. Most recent first.

The model decides what to look for, draws what was found and explains it. Each action shows as a
line under your question ("Added RSI 14 · Found 3 divergences"), and everything one answer changed
is a single undo step; **Undo AI changes** under the answer removes it too. Untick **Let AI add
indicators and draw on the chart** in the panel to keep the model to words only.

Small models usually ignore the tools and only talk: in our tests `qwen2.5:0.5b` wrote Python code
instead of calling them, while a 26B model added RSI, found and drew the divergences and explained
them. Use 7B or larger, ideally 9B+.

## One-click reviews

Three places outside the chat have their own AI card. TickerGlass computes the numbers and the model
explains them; it gets no tools and cannot change anything.

| Card                 | Where                                                                                                                       | What you get                                                                                  |
| -------------------- | --------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| **Journal coach**    | Portfolio → Journal → **Stats** → **Coach me**                                                                              | Patterns in your [journal statistics](portfolio.md#stats) and one or two things to try        |
| **Earnings recap**   | Symbol details → **Earnings** section → **Recap with AI**                                                                   | The latest report: EPS against the estimate, price reaction against SPY, quarterly trend      |
| **Watchlist review** | A list's menu → **Review with AI**, or select symbols on the Watchlists screen → **Actions…** → **Review selected with AI** | The list's overall picture, its standouts and a few symbols worth a closer look, with numbers |

- Ask follow-ups below the answer, up to 10 questions per thread. These threads are not saved and do
  not appear under **History**.
- A note tells you when the numbers changed since the answer; **Ask again** starts over.
- With a cloud model, the card names the connection your data is sent to.
- The Earnings section shows its figures without AI as well. It is hidden for symbols without a reported
  EPS, such as crypto and most ETFs, and assumes US trading hours.
- A watchlist review sends at most 60 symbols in full; further ones are only summarized. **Show data**
  shows the table that is sent.

## Find stocks with a sentence (screens)

Standard and Full models can screen the market for you. Ask something like _"profitable tech
stocks with RSI under 30 and price above the 200-day average"_ or _"ETFs up more than 5% this
week, sorted by volume"_. The model reads the screener's field list (`screener_fields`), builds
the rules and runs them (`screener_scan`) on the screener's nightly snapshot, then explains the
screen in words and says how many symbols matched.

- **It changes nothing.** The screen is not saved and the app does not leave the chart. Under the
  answer an **Open in screener** button loads the same rules into the screener page, where you
  can edit, sort, save and attach alerts as usual.
- **Same rules as the rule builder.** The model's rules are checked with the screener's own
  validation (known fields, allowed operators, values that fit, at most 50 rules, one nested
  level, 10 formulas), and the server checks them again. A problem is sent back to the model so
  it can fix the rules and try again.
- **Universe.** Stocks, ETFs, commodities or crypto, an index list, one of your watchlists by
  name, or a list of tickers (up to 1000).
- **Needs the snapshot.** If the screener is off, the provider is not supported, or the first
  nightly run has not finished, the model says so instead of guessing.
- **A list of matches, not advice.** Same rules as everywhere else: no entries, targets or
  recommendations.

Basic models do not get these tools: the field list is too long for them.

## Alerts from a sentence

Standard and Full models can propose alerts. Ask _"tell me when AAPL crosses above its 50-day
average on the daily"_, _"alert me if RSI falls below 30 on the 1-hour chart"_ or **Suggest a few
alerts for this chart**. The model calls `propose_alert`; each proposal shows under the answer as
**Review alert**.

- **Nothing is created for you.** The button opens the normal alert dialog with the proposal
  filled in. You check it, choose delivery channels and expiry, and press save, exactly as for an
  alert you made yourself.
- **Same checks as the dialog.** A proposal is validated the way the server validates a saved
  alert; a problem is sent back to the model so it can fix it and try again.
- **What it can express.** Price crossing a level or an indicator, an indicator crossing a level
  or another indicator, moves of N or N% over some bars, and entering or leaving a price channel.
  Indicators need not be on the chart, but they work on the chart's own symbol only (other symbols
  get price alerts). Repainting indicators and your scripts are not offered. Alerts on drawings
  are made in the alert dialog.
- **Numbers come from you.** The model uses your levels, or levels it found (support/resistance)
  or indicators you named; it does not choose targets or entries. An alert only notifies you; it
  is not a recommendation.

Basic models do not get this tool.

## Model tiers

Small models follow a strict script and a few tools well, and get lost with more. Large and cloud
models do better with freedom and every tool. Each model gets a **tier**:

| Tier     | Picked automatically for                          | What the model gets                                                                                                                                                                                                                                     |
| -------- | ------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Basic    | under 14B parameters                              | A strict analyst script. Core tools: fundamentals, levels, swings, divergences, a short indicator list, lines.                                                                                                                                          |
| Standard | 14B–60B, or size unknown                          | A freer brief: answers general questions, follows your format. Every indicator in the app (`search_indicators`), `draw` for Fibonacci retracement/extension/time zones, rectangles, channels, rays, text, callouts, and market screens from a sentence. |
| Full     | 60B and larger (mixtures: total), any cloud model | Everything in Standard, every anchor-based drawing type, editing and removing your drawings and indicators, switching symbol/interval/range/chart type, other symbols' bars and fundamentals, earnings/dividends/splits, news headlines.                |

Admins can override the tier per model in **Settings → AI** (the select next to each model). The
server enforces the tier: a request with tools above it is refused. Every tier keeps the same
rules: no buy/sell advice, no invented numbers, and no chart changes unless you ask.

With **Draw** off in the panel a model of any tier still uses its read-only tools but changes
nothing. Full-tier edits of your own drawings and indicators are undone by **Undo AI changes**
too; locked drawings are never touched. Switching the chart (`set_chart`) is not undone.

## Cloud and other connections

**Settings → AI → Cloud and other connections → Add connection** connects any server speaking the
OpenAI Chat Completions API. Presets fill in the base URL:

| Preset           | Base URL                                                     |
| ---------------- | ------------------------------------------------------------ |
| OpenAI           | `https://api.openai.com/v1`                                  |
| OpenRouter       | `https://openrouter.ai/api/v1`                               |
| Z.ai (GLM)       | `https://api.z.ai/api/paas/v4`                               |
| Z.ai Coding Plan | `https://api.z.ai/api/coding/paas/v4`                        |
| DeepSeek         | `https://api.deepseek.com`                                   |
| OpenCode Zen     | `https://opencode.ai/zen/v1` (check your OpenCode dashboard) |
| Groq             | `https://api.groq.com/openai/v1`                             |
| Mistral          | `https://api.mistral.ai/v1`                                  |
| LM Studio        | `http://localhost:1234/v1`                                   |

Enter the API key, **Load models**, tick the models users may pick and say whether each reads
images and uses tools, then **Save**. Cloud models appear in the panel's model picker marked
`cloud`.

- **API keys, not subscriptions.** A ChatGPT Plus/Pro or Claude Pro/Max chat subscription cannot be
  used here; providers bill API usage per token to the key. One admin key is shared by every user
  of the server; `AI_CLOUD_RATE_PER_MIN` (default 30 requests per user per minute, each tool round
  counts) caps runaway use. Set a spending limit at the provider too.
- **Privacy.** With a cloud connection, users' questions, the chart data and chart pictures go to
  that provider, and so does the data of the features listed under [How it works](#how-it-works). Saving a cloud connection requires ticking that you understand this. Addresses on
  this machine or the private network (LM Studio, vLLM) count as local.
- **Keys** are stored in the server database (`app_meta`), are never sent back to the browser
  (only the last four characters), and are part of database backups: enable backup encryption.
- Cloud models default to the **Full** tier and a 128K context window (change it per connection).

## Not financial advice

Ask AI describes what a chart shows. **Nothing it says or draws is financial advice, an investment
recommendation or consultation.** Answers are generated automatically by a language model, can be
wrong or invented, and nobody reviews them. The model is instructed never to recommend buying,
selling or holding, and never to suggest entries, exits, stops, position sizes or targets; when
asked, it says that it is not financial advice and only describes the chart. The project's authors
are not licensed advisers and accept no liability for decisions made with it; see the
[disclaimer in the README](../README.md#disclaimer).

## Good to know

- The model can be wrong, especially small ones. The statistics in the brief are computed exactly;
  compare the answer with them (click the context line) when a number matters. Nothing here is
  financial advice.
- The model only knows the brief and what its tools return. Basic and Standard models read the
  chart symbol's fundamentals; only Full models read other symbols, events and news.
- On Heikin Ashi, Renko and other transformed chart types the brief says the bars are not traded
  prices.
- Each user can have one answer being written at a time. Several users share the Ollama machine;
  Ollama queues their questions.
- When Ollama is down, the panel says so and offers **Retry**.
