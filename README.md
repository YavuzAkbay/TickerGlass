<div align="center">

<img src="apps/web/public/favicon.svg" alt="TickerGlass logo" width="88" height="88">

# TickerGlass

**Pro-grade stock charting, screening and portfolio tracking that runs on your own machine.**

No subscription, no ads, no telemetry. Your watchlists, drawings, alerts and trades stay in your own database.

[![License: AGPL-3.0](https://img.shields.io/badge/license-AGPL--3.0-7b8cff)](LICENSE)
[![Latest release](https://img.shields.io/github/v/release/YavuzAkbay/TickerGlass?color=34c38f&label=release)](https://github.com/YavuzAkbay/TickerGlass/releases/latest)
[![macOS](https://img.shields.io/badge/macOS-Apple%20Silicon-000000?logo=apple&logoColor=white)](#macos)
[![Windows](https://img.shields.io/badge/Windows-10%20%7C%2011-0078D4?logo=windows&logoColor=white)](#windows)
[![Linux](https://img.shields.io/badge/Linux-AppImage-FCC624?logo=linux&logoColor=black)](#linux)
[![Docker](https://img.shields.io/badge/docker-amd64%20%7C%20arm64-2496ED?logo=docker&logoColor=white)](#docker)
[![PWA](https://img.shields.io/badge/PWA-installable-5a0fc8)](#install-as-an-app)

**[Download](#quick-start)** · [Features](#features) · [Screenshots](#a-closer-look) · [Self-hosting guide](docs/self-hosting.md) · [Docs](#documentation)

<br>

<img src="docs/images/chart.webp" alt="Daily AAPL chart with two moving averages, support and resistance levels, volume and RSI, beside a watchlist grouped by sector" width="100%">

</div>

---

## Why TickerGlass?

Serious charting tools usually put the useful parts behind a monthly plan: more than one chart per
layout, alerts that keep running after you close the tab, screeners, backtesting, intraday replay.
They also keep your watchlists, drawings and trading history on their servers.

TickerGlass gives you those features as free, open-source software that you run yourself.

- 🔒 **Your data stays with you.** Everything you create lives in a SQLite (or PostgreSQL) database
  on your own computer, NAS or server. No account with us, no telemetry, no analytics.
- 💸 **No paid tiers.** Every feature is in the box. There are no limits on layouts, charts,
  indicators or alerts beyond what your hardware can handle.
- 🔌 **Bring your own data.** Yahoo Finance works without an API key. You can also switch to
  Twelve Data, Alpaca, Tiingo, Massive (Polygon.io), Stooq or public crypto exchange data, or to a
  fully offline demo feed.
- 🖥️ **A native desktop app for macOS, Windows and Linux.** Download, open, click **Start**. No
  Docker, no server, no terminal. Alerts keep running from the menu bar or system tray.
- 🐳 **One command to self-host.** Docker Compose on Linux, macOS or Windows, with ready-made
  templates for Unraid, TrueNAS, CasaOS, Umbrel and Kubernetes (Helm).

### Features that are usually paid add-ons

| Capability                                                                            | Typical hosted charting platform | TickerGlass |
| ------------------------------------------------------------------------------------- | :------------------------------: | :---------: |
| Several charts per layout (up to 16, synced)                                          |            Paid tiers            |     ✅      |
| Server-side alerts that fire with the browser closed                                  |       Limited count / paid       |     ✅      |
| Alert delivery to Telegram, email, ntfy, Gotify, Apprise, Slack, Mattermost, webhooks |           Some or none           |     ✅      |
| Market screener with heatmap, saved screens and screen alerts                         |            Often paid            |     ✅      |
| No-code strategy tester with a full performance report                                |            Often paid            |     ✅      |
| Intraday bar-by-bar market replay with paper trading                                  |            Often paid            |     ✅      |
| Portfolio tracker with broker CSV import and a trade journal                          |     Separate product / paid      |     ✅      |
| Portfolio analysis: allocation, dividend income, rebalancing, realized gains, risk    |            Often paid            |     ✅      |
| Market breadth, sector rotation graph and a scheduled daily digest                    |            Often paid            |     ✅      |
| Options strategy builder with payoff diagram                                          |            Often paid            |     ✅      |
| Custom indicators in JavaScript                                                       |   Proprietary script language    |     ✅      |
| AI analyst for charts and fundamentals, local (Ollama) or your own API key            |         Cloud AI or none         |     ✅      |
| Unlimited indicators per chart                                                        |       Capped on free plans       |     ✅      |
| Unlimited drawings, saved layouts, watchlists and symbols per watchlist               |       Capped on free plans       |     ✅      |
| Data stored on hardware you control, full backup download                             |                ❌                |     ✅      |
| No ads, no tracking                                                                   |          Varies by plan          |     ✅      |

<sub>The comparison describes common patterns in hosted charting services in general, not any specific product.</sub>

## Features

<table>
<tr>
<td width="50%" valign="top">

**📈 Charting**

- Candles, hollow candles, bars, line, area, baseline, columns, Heikin Ashi, Renko, Kagi, Line Break, Point & Figure and more
- 85+ built-in indicators: moving averages, Bollinger, Ichimoku, Supertrend, VWAP and anchored VWAP, volume and market (TPO) profiles, chart-pattern detection
- 70+ drawing tools: trend lines, 10 Fibonacci tools, Gann boxes, fans and squares, chart patterns, measuring and text tools
- [Order flow](docs/order-flow.md): order book, recent trades, depth on chart, volume delta, CVD and footprint. Free for crypto, totalled across six exchanges; stocks through a paid data account you connect
- [Compare symbols and chart formulas](docs/compare.md) like `AAPL/MSFT` or `(A+B)/2`
- Earnings, dividend and split markers on the chart
- [Multi-chart layouts](docs/multi-chart.md) with up to 16 charts, and synced symbol, interval, crosshair and time
- [Market replay](docs/replay.md), bar by bar or tick by tick, with paper trading
- [Your own indicators in JavaScript](docs/user-scripts.md), run in a sandbox
- Templates, saved layouts, a command palette (<kbd>⌘K</kbd> / <kbd>Ctrl</kbd>+<kbd>K</kbd>) and keyboard shortcuts

</td>
<td width="50%" valign="top">

**🔎 Research and trading tools**

- [Screener](docs/screener.md) for stocks, ETFs, commodities and crypto, with a rule builder, columns from your own scripts, saved screens, hotlists and a sector heatmap
- [Market overview](docs/overview.md): indexes, [breadth](docs/breadth.md), sectors, movers, heatmap and a relative rotation graph on one screen
- [Economic data](docs/statistics.md): inflation, GDP growth, unemployment, confidence, public debt, bond yields and more for 42 countries, straight from Eurostat, the US Bureau of Labor Statistics, Statistics Canada, the ONS and the ECB
- [Daily digest](docs/digest.md) of the market and your symbols, in the app or sent to your notification channels
- [SEC filings](docs/sec.md): insider trades, new-filing alerts and institutional (13F) holders, straight from EDGAR
- [Calendar](docs/calendar.md) of earnings, dividends and US economic releases
- [Options](docs/options.md): option chains, a **strategy builder** with payoff diagrams, IV smile, put/call ratio, and an **expected move cone** indicator that draws the options-implied 1σ range for every listed expiry right on the chart
- [Watchlists](docs/watchlists.md) with sections, sparklines, flags and plain-text import and export
- [Alerts](docs/alerts.md) on price, indicators, drawings or scripts, evaluated on the server around the clock
- [Strategy tester](docs/backtest.md) for entry and exit rules, with stops and targets, commission, slippage and an equity curve
- [Portfolio tracker](docs/portfolio.md) with holdings, time-weighted performance against a benchmark, risk metrics, allocation, dividend income, rebalancing, realized gains and a trade journal with statistics
- [Position size calculator and trade plans](docs/position-sizing.md): from a drawing on the chart to a journal entry
- [Ask AI about the chart](#ask-ai-about-your-charts): technical and fundamental analysis by a local model (Ollama) or a cloud model; finds levels and divergences, draws Fibonacci and more on the chart
- [AI reviews](docs/ai.md#one-click-reviews) of your trade journal, a watchlist or the latest earnings report
- Broker CSV import for IBKR, Schwab, DEGIRO, Trading 212 and generic files, and optional read-only [broker sync](docs/portfolio.md#broker-sync-optional) for Alpaca and IBKR
- [Bring your own bars](docs/local-data.md): import OHLCV from CSV for symbols no provider covers, and chart, backtest and set alerts on them as `LOCAL:` symbols

**🖥️ Desktop app**

- Native app for macOS (Apple Silicon), Windows 10/11 and Linux, with the whole stack bundled
- Menu-bar or tray icon and native notifications, so alerts fire with the window closed
- Updates itself, and backs up your database before every update
- Runs everything on your own computer, or acts as a window onto your own server

**🏠 Self-hosting**

- Prebuilt multi-arch images (amd64 and arm64) that also run on a Raspberry Pi or NAS
- Optional password, [single sign-on (OIDC)](docs/self-hosting.md#single-sign-on-oidc) or [auth proxy](docs/self-hosting.md#behind-an-auth-proxy) sign-in
- [Multiple users](docs/self-hosting.md#users), each with their own data
- Backups from the UI, SQLite or PostgreSQL, and [Prometheus metrics](docs/metrics.md)
- Optional [history archive](docs/caching.md#6-history-archive) that keeps fetched bars past the provider's intraday window
- Installable PWA for desktop and mobile, with a [phone layout](docs/phone.md)

</td>
</tr>
</table>

## A closer look

<sub>Click any picture to open it at full resolution. The portfolio shown is sample data.</sub>

### The whole market on one screen

Indexes, a sector heatmap, movers, breadth and relative rotation, for the S&P 500, the Nasdaq 100 or all stocks.

<img src="docs/images/market.webp" alt="Market overview with index tiles, a year-to-date heatmap by sector, sector ranking, movers, breadth and a rotation graph" width="100%">

### Portfolio reporting against a benchmark

Holdings, cash, realized and unrealized gains, and sector weights. The dashed line is the same money put into SPY.

<img src="docs/images/portfolio.webp" alt="Portfolio with total value, gains, value over time against SPY, holdings and sector weights" width="100%">

<table>
<tr>
<td width="50%" valign="top"><img src="docs/images/portfolio-performance.webp" alt="Portfolio return against SPY with risk figures"><br><sub><b>Performance and risk</b>: time-weighted return, drawdown, volatility, beta, Sharpe and Sortino ratios.</sub></td>
<td width="50%" valign="top"><img src="docs/images/strategy-tester.webp" alt="Strategy tester showing the equity curve of a momentum rule against holding SPY"><br><sub><b>Strategy tester</b>: test a rule without code, and see plainly whether it did better than simply holding.</sub></td>
</tr>
</table>

### Company research

Where the money goes, yearly and quarterly statements, and valuation against the company's own past and its closest peers.

<img src="docs/images/fundamentals.webp" alt="Microsoft fundamentals with an income flow diagram, financial statements, valuation history and peer comparison" width="100%">

<table>
<tr>
<td width="50%" valign="top"><img src="docs/images/screener.webp" alt="Screener with filters set on histograms and a results table"><br><sub><b>Screener</b>: filter roughly 800 stocks, ETFs, commodities and crypto, save the screen and get notified about new matches.</sub></td>
<td width="50%" valign="top"><img src="docs/images/options.webp" alt="SPY option chain beside an iron condor payoff diagram"><br><sub><b>Options</b>: the full chain, and a strategy builder with payoff, breakevens, chance of profit and Greeks.</sub></td>
</tr>
</table>

### Live order flow

Order book, depth on the chart, volume delta and CVD. Free for crypto, totalled across six exchanges.

<img src="docs/images/order-flow.webp" alt="Five-minute Bitcoin chart with depth, volume delta and CVD beside a live order book from six exchanges" width="100%">

### An AI analyst that can stay on your hardware

Ask about the chart. The model marks the levels it found and explains why. This answer came from a local model running in Ollama.

<img src="docs/images/ai-chart.webp" alt="Ask AI panel explaining the support and resistance levels it drew on a Microsoft chart" width="100%">

<table>
<tr>
<td width="50%" valign="top"><img src="docs/images/multi-chart.webp" alt="Four charts in a 2x2 layout, each with its own indicators"><br><sub><b>Multi-chart layouts</b>: up to 16 charts in one layout, with synced symbol, interval, crosshair and time.</sub></td>
<td width="50%" valign="top"><img src="docs/images/light-theme.webp" alt="Light theme with Bollinger Bands and MACD"><br><sub><b>Light and dark themes</b>: both designed for long sessions.</sub></td>
</tr>
</table>

<div align="center">

<img src="docs/images/mobile.webp" alt="TickerGlass on a phone" width="30%">

<sub><b>Installable PWA</b> for phones, tablets and desktops.</sub>

</div>

## Quick start

Pick the way you want to run it:

| Platform                        | Get it                                                                                            | Notes                                            |
| ------------------------------- | ------------------------------------------------------------------------------------------------- | ------------------------------------------------ |
| 🍎 **macOS** 12+, Apple Silicon | `brew install --cask yavuzakbay/tap/tickerglass` or the `.dmg`                                    | Signed and notarized by Apple                    |
| 🪟 **Windows** 10/11, x64       | `TickerGlass_<version>_x64-setup.exe`                                                             | Not code-signed yet, [see below](#windows)       |
| 🐧 **Linux** x64                | `TickerGlass_<version>_amd64.AppImage`                                                            | glibc 2.35+ (Ubuntu 22.04, Debian 12, Fedora 36) |
| 🐳 **Server / NAS**             | [Docker Compose](#docker), [Unraid, TrueNAS, CasaOS, Umbrel, Helm](#app-stores-and-nas-platforms) | amd64 and arm64, runs on a Raspberry Pi          |

All desktop downloads are on the [latest release](https://github.com/YavuzAkbay/TickerGlass/releases/latest) page.

### Desktop app

The desktop app runs the whole stack (API, alerts service and web app) on your computer, with your
data in a local database. Open it and click **Start**; that's all the setup there is. If you
already host TickerGlass, choose **Connect to my server** instead and the app becomes a window onto
it.

On every platform the app:

- updates itself, and copies your database to a backup before each update;
- keeps a menu-bar (macOS) or tray (Windows, Linux) icon, so alerts keep firing with the window closed;
- shows alerts as native notifications;
- never listens on your network: the local server binds to `127.0.0.1` only.

It is about 100 MB to download and 250 MB installed, because it bundles its own Python and Node.js
runtimes. Data locations, shortcuts, uninstalling and troubleshooting: [Desktop app guide](docs/desktop.md).

#### macOS

Install with [Homebrew](https://brew.sh):

```sh
brew install --cask yavuzakbay/tap/tickerglass
```

Or download `TickerGlass_<version>_aarch64.dmg`, open it and drag TickerGlass to Applications.
Requires macOS 12 (Monterey) or newer on **Apple Silicon** (M1 or later); there is no Intel build.

#### Windows

Download `TickerGlass_<version>_x64-setup.exe` and run it. It installs for your user only, into
`%LOCALAPPDATA%\TickerGlass`, so no administrator rights are needed. On Windows 10 without the
WebView2 runtime, setup downloads it for you.

> [!NOTE]
> **"Windows protected your PC."** The first time you run the installer, Microsoft Defender
> SmartScreen will probably show this warning. Click **More info**, then **Run anyway**.
>
> The warning does not mean a virus was found. It means the installer has no paid code-signing
> certificate yet, so Windows can't tie it to a verified publisher and hasn't seen it downloaded
> often enough to trust it. Download it only from the official
> [release page](https://github.com/YavuzAkbay/TickerGlass/releases/latest), and if in doubt, read
> the source and [build it yourself](apps/desktop/RELEASING.md). The app's own updates are
> cryptographically signed and verified before they are installed.

<details>
<summary>Why does Windows warn about unsigned apps?</summary>

<br>

Windows checks two things before it runs a downloaded program:

1. **A code-signing signature (Authenticode).** Publishers buy a certificate from a certificate
   authority, which verifies who they are, and sign their files with it. Windows then shows the
   publisher's name and knows the file hasn't been changed since it was signed. Unsigned files
   show "Unknown publisher".
2. **Reputation (SmartScreen).** Microsoft tracks how often a file or a signing certificate is
   downloaded and whether it has caused problems. New or rarely seen files, especially unsigned
   ones, get the "Windows protected your PC" screen until they build up enough reputation.

Code-signing certificates cost a few hundred dollars a year, and since 2023 they must be stored on
a hardware token or in a cloud signing service. For a free, volunteer-built project that is a real
cost, so the Windows build is unsigned for now. The release pipeline already supports signing, and
it will be switched on once a certificate is in place.

Some antivirus tools also flag the bundled `tgapi.exe` (a frozen Python program), a common false
positive for this kind of file. See [troubleshooting](docs/desktop.md#troubleshooting).

</details>

#### Linux

Download `TickerGlass_<version>_amd64.AppImage`, make it executable and run it:

```sh
chmod +x TickerGlass_*_amd64.AppImage
./TickerGlass_*_amd64.AppImage
```

Keep the AppImage where you put it, since start-at-login and the updater use that file. The tray
icon needs an AppIndicator host: KDE, Xfce, Cinnamon and most desktops have one; on GNOME, install
the "AppIndicator and KStatusNotifierItem Support" extension.

### Docker

Requirements: Docker Engine and the Docker Compose plugin.

#### Prebuilt images (recommended)

You don't need to clone or build anything. Multi-arch images (amd64 and arm64) are published with every release:

```sh
mkdir tickerglass && cd tickerglass
curl -O https://raw.githubusercontent.com/YavuzAkbay/TickerGlass/main/docker-compose.yml
curl -O https://raw.githubusercontent.com/YavuzAkbay/TickerGlass/main/.env.example
mv .env.example .env
docker compose pull
docker compose up -d
```

Open <http://localhost:8080>. That's it.

To update later, run `docker compose pull && docker compose up -d`. To pin a version, set `TICKERGLASS_TAG` in `.env`. See the [self-hosting guide](docs/self-hosting.md) for details.

#### Build from source

```sh
git clone https://github.com/YavuzAkbay/TickerGlass.git
cd TickerGlass
cp .env.example .env
docker compose up -d --build
```

The web UI is at <http://localhost:8080>, and the API health endpoint is at <http://localhost:8000/api/health>.

#### App stores and NAS platforms

Templates for **Unraid, TrueNAS, CasaOS, Umbrel** and a **Helm chart** for Kubernetes are in [`deploy/`](deploy). A single-container all-in-one image (`ghcr.io/yavuzakbay/tickerglass`, port 8080) backs the Unraid and CasaOS templates. See [Option C in the self-hosting guide](docs/self-hosting.md#option-c-app-stores).

### Remote access and security

The web and API ports bind to localhost by default. To use TickerGlass from another device:

1. Set up sign-in first: `AUTH_PASSWORD` in `.env`, [single sign-on](docs/self-hosting.md#single-sign-on-oidc) or an [auth proxy](docs/self-hosting.md#behind-an-auth-proxy). See [password protection](docs/self-hosting.md#password-protection).
2. Then expose it through a reverse proxy or Tailscale, with HTTPS.

Don't expose the API port publicly.

### Data and backups

SQLite data is stored in the persistent `api-data` Docker volume. Back that volume up regularly, or use **Settings → Server → Download backup**. To use PostgreSQL, follow the commented configuration in `.env.example` and start the optional database profile:

```sh
docker compose --profile postgres up -d --build
```

`docker compose down` stops the services and keeps your data. `docker compose down -v` also **deletes** the database volume.

## Install as an app

**macOS, Windows, Linux.** Use the native [desktop app](#desktop-app).

**Browser (PWA).** The web app is a PWA. In Chrome or Edge on the desktop, and in Android browsers, use the install icon in the address bar ("Install TickerGlass" or "Add to home screen"). On iOS, use Share → Add to Home Screen. The installed app opens without the browser UI, and the charts you have open keep working while the server is briefly unreachable.

## Market data and offline use

TickerGlass recommends Yahoo Finance through `yfinance` as its default provider. The API requests data from the provider for your instance; TickerGlass does not package, own, or redistribute Yahoo Finance market data. You can implement or configure another provider; see [provider configuration](docs/providers.md). Each provider has its own availability, terms, and data rights, which are outside this project's control. Review the applicable terms and laws for your location and use case before accessing, displaying, storing, or sharing provider data.

| Provider    | `MARKET_PROVIDER` | Key needed                              | Notes                                                       |
| ----------- | ----------------- | --------------------------------------- | ----------------------------------------------------------- |
| Yahoo       | `yahoo` (default) | no                                      | via `yfinance`                                              |
| Twelve Data | `twelvedata`      | `TWELVEDATA_API_KEY`, `TWELVEDATA_PLAN` | requests are paced to your plan's credits                   |
| Alpaca      | `alpaca`          | `ALPACA_KEY_ID`, `ALPACA_SECRET_KEY`    | US stocks and crypto, free IEX feed, live trades            |
| Tiingo      | `tiingo`          | `TIINGO_API_KEY`                        |                                                             |
| Massive     | `massive`         | `MASSIVE_API_KEY`                       | formerly Polygon.io                                         |
| Stooq       | `stooq`           | `STOOQ_API_KEY`                         | unofficial daily data; key comes from a captcha page        |
| Crypto      | `crypto`          | no                                      | Kraken, Coinbase or Binance public data (`CRYPTO_EXCHANGE`) |
| Demo        | `demo`            | no                                      | generated prices, **no network requests at all**            |

Switching provider clears the cached market data but not your own data. Plan limits and caveats for each provider are in [provider configuration](docs/providers.md).

For a fully offline setup, set this in `.env` and restart:

```dotenv
MARKET_PROVIDER=demo
```

Demo prices are synthetic and are not real quotes.

### Economic data and agency terms

[Economic data](docs/statistics.md) is off until you turn on a country. Your own TickerGlass server then downloads the series directly from the statistics agency; this project does not host, ship, or redistribute the values. You are therefore the one using the agency's service, and its terms apply to you.

**United States (Bureau of Labor Statistics).** By using the BLS API you accept its [terms of service](https://www.bls.gov/developers/termsOfService.htm). They include an indemnification clause: API users agree to cover claims and expenses, including attorney's fees, that BLS faces because of their use of the API. Because each TickerGlass installation connects to BLS itself, this applies to whoever runs it. If you do not accept those terms, leave the United States turned off, and TickerGlass will not request data from the BLS API.

BLS.gov cannot vouch for the data or analyses derived from these data after the data have been retrieved from BLS.gov.

The [sources and notices](docs/statistics.md#sources) of all agencies are listed in the guide. This section is a summary, not legal advice; read the terms themselves, and ask a lawyer if you are unsure what they mean for you.

## Ask AI about your charts

Ask a language model about the chart you are looking at, or about a range you drag across, and
let it work on the chart for you. It handles **technical analysis** (trend, levels, indicators,
divergences, patterns), **fundamental analysis** (revenue, earnings, margins, debt, P/E, P/S,
cheap or expensive against its own history) and general questions ("how do traders use a
Fibonacci retracement?").

- _"Find bullish and bearish RSI divergences and draw them"_ adds RSI, finds the divergences,
  draws them on price and on RSI, and explains them with dates and values.
- _"Analyze this stock fundamentally. Is it cheap or expensive?"_ reads the company's statements,
  computes growth, margins, balance sheet and valuation, and compares today's multiples with the
  stock's own history.
- _"Draw a Fibonacci retracement of the last big move"_ anchors it on the real swing high and low.

Run it **locally with [Ollama](https://ollama.com)** (charts and questions stay on your hardware)
or connect a **cloud or OpenAI-compatible API** (OpenAI, OpenRouter, Z.ai GLM, DeepSeek,
OpenCode Zen, Groq, Mistral, LM Studio). Both can be connected at once; users pick the model in
the Ask AI panel.

- **Connect in the app:** as an admin open **Settings → AI**. It finds a local Ollama by itself,
  lists the installed models, and lets you choose which ones users can pick. Cloud providers are
  added under **Cloud and other connections** with an API key. No `.env` editing.
- **What the model gets:** a compact brief of the bars, statistics computed exactly (trend, swings,
  ATR, volume, levels), indicator values and your drawings, plus a picture of the chart for models
  that read images. Levels, swings, divergences and fundamentals are **computed by TickerGlass**,
  not guessed by the model, and it is told to quote only that data.
- **It only changes the chart when you ask** (draw, add, mark, remove…). Each answer's changes are
  one undo step, and **Undo AI changes** reverts them. Turn **Draw** off in the panel to keep it to
  words; it still reads data.

### What each model can do: tiers

Small models follow a strict script and a short tool list well, and get lost with more. Big and
cloud models do better with freedom and every tool. So each model gets a **tier**, picked from its
size. Admins can change it per model in Settings → AI.

| Tier         | Picked for                                              | Answers                                                            | Tools                                                                                                                                                                                                                               |
| ------------ | ------------------------------------------------------- | ------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Basic**    | Local models under 14B                                  | Strict analyst script: summary, then evidence                      | Fundamentals of the chart symbol, support/resistance, swings, divergences, 11 common indicators + 18 financial ones, trend and horizontal lines                                                                                     |
| **Standard** | 14B–60B, or size unknown                                | Freer: follows your format, answers general and teaching questions | Basic + **every indicator in the app** (search by name or idea) + **drawings from anchor points**: Fibonacci retracement, extension and time zones, rectangles, parallel channels, rays, text, callouts                             |
| **Full**     | 60B and larger (mixtures: total), **every cloud model** | Free                                                               | Standard + every drawing type, editing and removing your drawings and indicators, **switching symbol, interval, range and chart type**, **other symbols'** prices and fundamentals, **earnings surprises, dividends, splits, news** |

The rules are the same in every tier: no buy or sell advice, no entries, stops or targets, no
invented numbers.

### Which model and context window?

The **context window** is the model's working memory: the chart brief, the conversation, tool
results and, for reasoning models, their thinking all have to fit. The brief shrinks to fit, so a
small window still works, but it sees fewer bars and long answers get cut off.

| What you ask                                                                    | Model                                        | Context window |
| ------------------------------------------------------------------------------- | -------------------------------------------- | -------------- |
| Quick read of the visible chart: trend, levels, what an indicator says          | Any tools model, 9B+ (Basic)                 | 16K            |
| Full technical analysis with drawings: divergences, Fibonacci, channels         | 27B class (Standard)                         | 32K            |
| Fundamental analysis, cheap or expensive                                        | 27B class (Standard); 9B works for a summary | 32K            |
| Reasoning models (Qwen 3.x, Gemma 4, DeepSeek R-series, GLM) on any of these    | Add 16K for their thinking                   | 32K–64K        |
| Compare symbols, earnings and news, multi-year or intraday history, "do it all" | Cloud model or a local 60B+ model (Full)     | 64K–128K       |

- Local window: Settings → AI sets the default (16K), and each user can raise it up to 128K in the
  Ask AI panel. A bigger window needs more memory on the Ollama machine.
- Cloud window: set per connection (128K by default); the provider decides the real limit.
- Ask about a **selected range** rather than years of bars when you want detail: the brief then
  spends its room on the bars that matter.

### Local models (Ollama)

Two things matter: **size** (7B or more, 9B and up is better; smaller models misread numbers and
ignore the tools) and **tool calling** (Settings → AI tags such models **chart tools**, and **reads
images** for vision). Recommended as of November 2026, all with tool calling, vision and reasoning.
Ollama downloads are 4-bit, the Unsloth rows show their quant in the tag; allow 1–3 GB more for the
context window. On Apple Silicon the unified memory counts.

| Free memory (RAM or VRAM) | Model                                                                       | Download | Tier     | Notes                                                                    |
| ------------------------- | --------------------------------------------------------------------------- | -------- | -------- | ------------------------------------------------------------------------ |
| 8 GB                      | `qwen3.5:9b`                                                                | 6.6 GB   | Basic    | Smallest model we recommend. Tools, vision, reasoning.                   |
| 8 GB                      | Unsloth Qwen3.8 27B, `hf.co/unsloth/Qwen3.8-27B-GGUF:UD-IQ2_XXS`            | 7.2 GB   | Standard | A 27B model at 2-bit: more knowledge, but 2-bit costs some precision.    |
| 12–16 GB                  | `gemma4:12b`                                                                | 7.7 GB   | Basic    | Google Gemma 4. Tools and vision, leaves room for a 16K context.         |
| 12–16 GB                  | Unsloth Gemma 4 26B-A4B, `hf.co/unsloth/gemma-4-26B-A4B-it-GGUF:UD-IQ3_XXS` | 11.4 GB  | Standard | Mixture of experts: 26B of knowledge, only 4B active per token, so fast. |
| 16–24 GB                  | Unsloth Qwen3.8 27B, `hf.co/unsloth/Qwen3.8-27B-GGUF:UD-Q3_K_XL`            | 13.1 GB  | Standard | The same 27B at 3-bit, in about 13 GB.                                   |
| 24 GB +                   | `qwen3.8:27b`                                                               | 18 GB    | Standard | Best all-round local pick: analysis, tools, chart pictures, reasoning.   |
| 24 GB +                   | `gemma4:26b`                                                                | 16 GB    | Standard | Faster alternative (mixture of experts).                                 |
| 32 GB +                   | `qwen3.6:35b`                                                               | 23 GB    | Standard | Larger mixture-of-experts model when you have the memory.                |

A strong 27B–35B model often handles the Full tier well: try it by setting the tier to Full in
Settings → AI, and go back to Standard if it starts misusing tools.

Pull a model on the Ollama machine, then press **Reload** in Settings → AI:

```sh
ollama pull qwen3.5:9b
# Unsloth Dynamic quants straight from Hugging Face:
ollama pull hf.co/unsloth/Qwen3.8-27B-GGUF:UD-Q3_K_XL
```

[Unsloth](https://unsloth.ai) Dynamic quants keep the important layers at higher precision, so a
big model still works well on a small machine; that is the way to run a 27B model on 8–16 GB.

### Cloud and OpenAI-compatible models

**Settings → AI → Cloud and other connections → Add connection:** pick a preset (OpenAI,
OpenRouter, Z.ai GLM, Z.ai Coding Plan, DeepSeek, OpenCode Zen, Groq, Mistral, LM Studio) or any
OpenAI-compatible URL, paste the API key, **Load models**, and tick the models users may pick
(say for each whether it reads images and uses tools).

- **Pick models with tool calling.** Any current flagship or mid-size model from these providers
  works; through OpenRouter you also reach Claude, Gemini and others with one key.
- **API keys, not chat subscriptions.** A ChatGPT or Claude subscription cannot be used; providers
  bill API use per token. The admin's key is shared by every user, and each user is limited to 30
  cloud requests a minute (`AI_CLOUD_RATE_PER_MIN`). Set a spending limit at the provider.
- **Privacy:** with a cloud model, questions, chart data and chart pictures go to that provider, and
  so do journal statistics, watchlist tables, earnings numbers and digest text if you use those AI
  features.
  Saving a cloud connection asks you to confirm that. Keys stay on the server (shown only as their
  last four characters) and are part of database backups, so enable backup encryption.

Everything else, from Docker networking to every setting, is in the
[Ask AI guide](docs/ai.md).

> **Ask AI answers are not financial advice.** They are generated by a language model, can be
> wrong, and are for information and education only. See the [disclaimer](#disclaimer).

## Alert notifications

Alerts are evaluated by the `alerts` service and keep running while the browser is closed. In-app, sound and browser notifications need no external service. Telegram, email, ntfy, Gotify, Apprise, Slack, Mattermost and webhooks are optional: set them up in **Settings -> Channels**. You can also use `.env` variables, which win; keep that file private and don't commit secrets. Setup details are in [the alerts guide](docs/alerts.md#41-configuration).

## Configuration

Copy `.env.example` to `.env`. Common settings:

| Variable          | Purpose                                                                                                                                                                                                                          |
| ----------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `WEB_PORT`        | Local web UI port (default `8080`)                                                                                                                                                                                               |
| `API_PORT`        | Local API port (default `8000`)                                                                                                                                                                                                  |
| `MARKET_PROVIDER` | `yahoo` (default), `twelvedata`, `alpaca`, `tiingo`, `massive`, `stooq` (each needs its key), `crypto` (no key) or generated `demo` data                                                                                         |
| `DATABASE_URL`    | Optional database connection; SQLite is the default                                                                                                                                                                              |
| `TICKERGLASS_TAG` | Published image tag to run (`latest` default, or `vX.Y.Z`); used by `docker compose pull`                                                                                                                                        |
| `AUTH_PASSWORD`   | Optional sign-in password; unset keeps the app open (localhost-first). OIDC and proxy-header sign-in: see `.env.example`. Several people can share one server, each with their own data: see [users](docs/self-hosting.md#users) |
| `METRICS_ENABLED` | `true` serves Prometheus metrics at `/metrics` (default off); see [metrics](docs/metrics.md)                                                                                                                                     |
| `METRICS_TOKEN`   | Bearer token (16+ characters) Prometheus must send; required with sign-in unless `METRICS_PUBLIC=true`                                                                                                                           |
| `METRICS_PUBLIC`  | `true` allows `/metrics` without a token (only if the port is not exposed to untrusted networks)                                                                                                                                 |
| `MCP_ENABLED`     | `true` lets AI clients such as Claude Code read your data at `/api/mcp` with per-user access tokens (default off); see [MCP server](docs/mcp.md)                                                                                 |

The example file documents the database, auth and alert settings. Don't share `.env`, because it may contain passwords, tokens and webhook secrets.

## Documentation

| Topic                                      | Topic                                                      |
| ------------------------------------------ | ---------------------------------------------------------- |
| [Self-hosting](docs/self-hosting.md)       | [Market data providers](docs/providers.md)                 |
| [Indicators](docs/indicators.md)           | [User scripts](docs/user-scripts.md)                       |
| [Drawings](docs/drawings.md)               | [Compare and symbol math](docs/compare.md)                 |
| [Multi-chart layouts](docs/multi-chart.md) | [Market replay](docs/replay.md)                            |
| [Alerts](docs/alerts.md)                   | [Screener](docs/screener.md)                               |
| [Watchlists](docs/watchlists.md)           | [Strategy tester](docs/backtest.md)                        |
| [Portfolio](docs/portfolio.md)             | [Caching](docs/caching.md)                                 |
| [Metrics](docs/metrics.md)                 | [Ask AI (local LLM)](docs/ai.md)                           |
| [MCP server (AI clients)](docs/mcp.md)     | [Calendar](docs/calendar.md)                               |
| [Fundamentals](docs/fundamentals.md)       | [Options](docs/options.md)                                 |
| [Known limitations](docs/LIMITATIONS.md)   | [Imported data (CSV)](docs/local-data.md)                  |
| [Desktop app](docs/desktop.md)             | [SEC EDGAR data](docs/sec.md)                              |
| [Market overview](docs/overview.md)        | [Market breadth](docs/breadth.md)                          |
| [Daily digest](docs/digest.md)             | [Position sizing and trade plans](docs/position-sizing.md) |
| [On a phone](docs/phone.md)                | [Economic data](docs/statistics.md)                        |
| [Order flow (Level 2)](docs/order-flow.md) |                                                            |

## Development

Requirements: Node.js 24+, [pnpm](https://pnpm.io/) and [uv](https://docs.astral.sh/uv/).

```sh
pnpm install
cd api && uv sync && cd ..
```

Run the API in one terminal and the web app in another:

```sh
cd api && uv run uvicorn tickerglass_api.app:app --reload
```

```sh
pnpm dev
```

The web development server runs on port 5173 and proxies API and WebSocket requests to port 8000.

### Project layout

| Path                  | Contents                                               |
| --------------------- | ------------------------------------------------------ |
| `apps/web`            | React application and chart interface                  |
| `apps/desktop`        | Tauri desktop app for macOS, Windows and Linux         |
| `packages/engine`     | Framework-independent Canvas 2D chart engine           |
| `packages/indicators` | Indicators shared by the web app and the alert service |
| `packages/backtest`   | Strategy tester rules, simulation and statistics       |
| `services/alerts`     | Server-side alert evaluation                           |
| `api`                 | FastAPI market data API, caching and storage           |
| `deploy`              | Unraid, TrueNAS, CasaOS, Umbrel and Helm templates     |

## Contributing

Contributions are welcome. Read [CONTRIBUTING.md](CONTRIBUTING.md) and the [Code of Conduct](CODE_OF_CONDUCT.md) first. For anything bigger than a small fix, please open an issue before starting. [Known limitations](docs/LIMITATIONS.md) is a good place to find open work.

If TickerGlass is useful to you, a ⭐ on GitHub helps other people find it.

## Privacy

Self-hosting lets you control where the application server and database run. TickerGlass includes no analytics or telemetry. The desktop app asks GitHub whether a new version is out when it starts and twice a day; you can turn that off in Settings > Desktop. Browser preferences and some chart data are also kept in that browser's local storage. With the default Yahoo provider, your server contacts Yahoo Finance for market data. If you configure notification integrations, alert messages are sent to the services you select. The economic calendar fetches public release dates from bea.gov, census.gov and federalreserve.gov once a day (`MACRO_CALENDAR=false` turns it off). Economic data is requested from the statistics agencies only for countries an admin turns on. SEC filing data is requested from sec.gov only after an admin enters a contact address, which SEC then receives. Broker sync contacts Alpaca or Interactive Brokers only for connections you add. AI features send chart data, questions and, when you use them, journal statistics, watchlist tables, earnings numbers and digest text only to the AI servers an admin connects: a local Ollama, or a cloud provider when one is set up in Settings → AI. The desktop app checks GitHub Releases for updates. Review the code and configuration for your deployment before making privacy claims about a particular setup.

## Disclaimer

TickerGlass is provided for informational and educational purposes. It is not investment, financial, tax, or legal advice, and it does not recommend buying or selling any security. Market data may be delayed, incomplete, inaccurate, or unavailable. You are responsible for your decisions and for checking data before relying on it.

**Nothing in this project is financial advice, and that includes every answer, analysis, level or drawing produced by the Ask AI feature.** AI answers are generated automatically by a language model that you choose and run yourself or reach with your own API key; they can be wrong, incomplete or made up, and they are not reviewed by anyone. The authors and contributors are not licensed financial advisers, brokers or analysts, do not provide investment advice or consultation, and accept no liability for decisions made using this software or its AI output. Consult a licensed professional before making investment decisions.

TickerGlass is independent and is not affiliated with or endorsed by Yahoo or any other data provider. Product names and trademarks belong to their respective owners. This project does not grant rights to third-party data or trademarks. Check each provider's terms before accessing, storing, displaying, or sharing its data.

## License

TickerGlass is licensed under the [GNU Affero General Public License, version 3](LICENSE). You may use, modify, and share the software under that license. If you modify it and let people interact with your modified version over a network, AGPL-3.0 requires you to offer those users the corresponding source code under the license terms. See the license text for the complete terms.

Third-party dependencies and data providers may have separate terms. This README is project information, not legal advice. No README wording can guarantee that a project or its users will never face a legal claim; review dependency, data-provider, and trademark obligations for your intended use.
