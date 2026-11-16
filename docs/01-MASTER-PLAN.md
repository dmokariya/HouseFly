# 01 — Master Plan: Architecture, Technology, Structure, Delivery

**Status:** PLAN ONLY. No code, dependencies, account connections or trades.
**Prepared:** 2026-11-16, after reading the official Delta Exchange API documentation and
checking the local machine (Node, SQLite, GitHub CLI, port 5001, PowerStation, launchd).

---

## 1. Objective and ranking of priorities

In strict order:

1. **Capital preservation** — no trade is forced; hard limits cannot be overridden.
2. **Execution reliability** — verified orders, reconciliation, crash-safe recovery.
3. **Measurable net profitability** — after fees, funding, spread, slippage and liquidation risk.
4. **Low resource consumption** — one local process, no idle polling when Power is OFF.
5. **Code simplicity** — the smallest architecture that can do the above honestly.
6. **Feature quantity** — never traded against the priorities above.

The user explicitly accepted the Aggressive risk profile, which raises the loss/liquidation
risk. The ranking above still governs engineering decisions; the app enforces the approved
hard limits and displays the conflict rather than silently reinterpreting the risk appetite.

The application is not a demo. Every displayed number must come from stored, verified
data or a clearly labelled simulation. Every automated action has a reason and an audit
record.

### 1.1 Confirmed decisions (2026-11-16)

- Delta Exchange **India only**.
- Trade **crypto perpetual futures + the four INR spot pairs**; spot is long-only.
- **Multi-asset paper wallet:** 10,000 USD perps margin + ₹100,000 spot cash + coin
  holdings; no hidden FX conversion.
- **Aggressive risk profile, explicitly accepted:** 10% daily loss, 30% max drawdown, 2%
  risk per trade, 10× max perps leverage, 12 concurrent positions, 90% allocation, 80
  trades/day. Breaches **halt and suspend; never auto-flatten**.
- **trueIP is an HTTP proxy** for all Delta REST/WS traffic; credentials only in `.env`.
- First key is **read-only**; live requires a trading key + environment flag + manual
  arming.
- Validation: **1 year of 15m + 1h** for top 30 perps + all 4 spot pairs.
- Manual control during Break is **close-only**.
- Power OFF with open positions is **blocked until closed or acknowledged**.
- **Delta first-party** `FUNDING:`/`MARK:`/`OI:` history; L2/spread modelled.
- Spot TDS is **not modelled**; warning shown.

The full decision record is in [08-OPEN-QUESTIONS-AUTOMATION.md](08-OPEN-QUESTIONS-AUTOMATION.md).

---

## 2. Verified facts used by this plan

### 2.1 Delta Exchange India (verified from official docs, 2026-11-16)

- Production REST base: `https://api.india.delta.exchange` (API v2 under `/v2`).
- Production public WebSocket: `wss://public-socket.india.delta.exchange`.
- Production private WebSocket: `wss://socket.india.delta.exchange`.
- Testnet/demo REST: `https://cdn-ind.testnet.deltaex.org`.
- `https://api.delta.exchange` is **Delta Global**, not Delta India. It must not be used with India keys.
- Data centre: AWS Tokyo.
- Auth: headers `api-key`, `signature`, `timestamp`, `User-Agent`; signature is
  `HMAC_SHA256(secret, method + timestamp + path + query_string + body)` hex.
  Signature must reach Delta within **5 seconds**.
- Rate limit: default **20,000 weight per 5 minutes**. Endpoint weights: market data 3,
  orders 5, history/fills 10, batch 25, default 1. 429 includes `X-RATE-LIMIT-RESET`.
  Product-level limit: 500 operations/second per product.
- WebSocket: 150 connections per 5 minutes per IP; disconnect after 60 seconds without
  activity; server heartbeat is 30 seconds.
- Candles: `GET /v2/history/candles`, resolutions 1m/3m/5m/15m/30m/1h/2h/4h/6h/1d/1w,
  required `symbol`, `start`, `end`; **maximum 4,000 rows per request** (verified by
  live public request). Results are returned newest-first and must be sorted ascending.
- Products: 250 live perpetual futures observed on 2026-11-16, including 46 tokenized
  equity `xStock` contracts; crypto contracts excluded from the trading universe. Four live
  INR spot pairs: `BTC_INR`, `ETH_INR`, `SOL_INR`, `XRP_INR` (long-only, 0.1% fees, no
  funding/leverage/liquidation; some pairs have `zero_commission_on_buy` and
  `deduct_tds_on_sell`).
- Delta’s official MCP server documents first-party history through
  `GET /v2/history/candles` with symbol prefixes `FUNDING:<symbol>`, `MARK:<symbol>` and
  `OI:<symbol>`. We verified live responses. Funding values appear to be percent per
  interval; the unit must be confirmed against a live funding transaction.
- There is **no documented historical L2 order-book endpoint**; only the live channel and
  a current `/l2orderbook/{symbol}` snapshot. Historical spread must therefore be modelled
  conservatively, not replayed exactly.
- The real Delta wallet is **multi-asset** (`/v2/wallet/balances` returns an array); the
  paper wallet mirrors USD perps margin, INR spot cash and coin quantities.
- API-key permission text is **inconsistent**: one section says Orders/Positions/Wallets
  require Trading permission; the MCP section says account read needs only Read permission.
  **Resolved 2026-11-16:** the supplied read-only key successfully reads
  `/v2/wallet/balances` and `/v2/positions/margined` through the proxy. It still cannot
  place orders, which matches the live gate.
- The user confirmed an **HTTP proxy** is required for trueIP; credentials live only in
  `.env` and are never logged or displayed.
- Spot order sizing needs verification: `min_order_size` is `1e-06` while the documented
  `size` is an integer. Paper uses fractional quantities; live spot is blocked until
  verified with a tiny order.

Full inventory and caveats: [02-DELTA-API.md](02-DELTA-API.md).

### 2.2 Local machine (verified)

- macOS 27.2.1, Apple silicon (`arm64`).
- Node.js `v22.23.2`, npm `10.9.8`.
- SQLite CLI `3.54.0`.
- Port `5001` is free.
- GitHub CLI authenticated as `dmokariya` with `repo` scope.
- PowerStation installed at `/Users/dinesh/Documents/GitHub/PowerStation`; it starts/stops
  apps through launchd agents and checks ports only when its dashboard asks.
- Backup root `/Users/dinesh/Documents/GitHub/tradingbackups` exists and already contains
  a `lantern` app folder. Google Drive syncs this folder externally.
- trueIP is an **HTTP proxy** (confirmed by the user). Delta REST/WS traffic must egress
  through it; the proxy credentials are secrets stored only in `.env`. The proxy password
  shared during planning should be rotated after setup.

---

## 3. Technology choices and reasons

| Layer | Choice | Reason |
|-------|--------|--------|
| Runtime | **Node.js 22** (installed) | Provider publishes an official Node REST client and Node examples; same language for server and dashboard; one process; good WebSocket support; low memory. |
| HTTP server | Node built-in `http` + small router | No framework overhead; full control over SSE, static files and local-only binding. |
| Dashboard | **Vanilla HTML/CSS/ES modules** | No build step, no framework runtime, instantly reloadable, matches the low-resource goal and PowerStation's own style. |
| Charts | **lightweight-charts** (vendored locally) | Financial candlesticks/equity curves; no CDN; small; no React. |
| Database | **SQLite (better-sqlite3)** with WAL | Single-file, ACID, synchronous API, excellent for a local single-writer app; survives restart; easy backup via `VACUUM INTO`. |
| Migrations | Plain numbered SQL files + migration runner | Transparent, testable, no ORM magic. |
| Delta REST | **Purpose-built signed client** using `fetch` + `node:crypto` | The official `delta-rest-client` npm package is v1.0.0 from 2022 and predates current endpoints. CCXT is authorised but hides Delta-specific order/bracket/heartbeat/rate-limit semantics needed here. A small explicit client is safer and testable. |
| Delta WS | `ws` package | Mature, small, supports ping/pong, reconnect and subscription management. |
| trueIP proxy | `undici` ProxyAgent (REST) + `https-proxy-agent` (WS) | Required HTTP proxy for REST and WebSocket egress; explicit and testable. |
| CPU-heavy work | `worker_threads` (one worker) | Backtests/optimisation do not block the dashboard or trading loop; worker sleeps when idle. |
| Notifications | In-app notification centre + macOS Notification Center (`osascript`) + optional webhook | No external service required; webhook optional for phone alerts. |
| Scheduler | In-process timers driven by Power state | No cron daemon; when Power is OFF there are no timers. |
| Process supervisor | **PowerStation + launchd** | User requirement. `KeepAlive=true`, `RunAtLoad=false`; **only PowerStation** bootstraps (start) or boots out (stop) the job, and launchd restarts it only after a crash. Nothing in the app can start/stop/restart it. |
| Tests | `node:test` + integration fixtures + Playwright (dev only, system Chrome) | No production test runner; UI E2E without downloading a browser. |

### Rejected alternatives

- **Python/FastAPI**: viable, but splits dashboard/server languages and adds a second
  runtime; Node is already the provider's documented client language.
- **React/Vite/Next**: build complexity, dependency churn, larger memory, no benefit for
  nine local tabs.
- **PostgreSQL/Docker/cloud**: operational complexity and failure modes that violate the
  local, low-resource requirement.
- **CCXT**: good general abstraction, but the app needs exact Delta order states, bracket
  semantics, deadman/heartbeat endpoints, rate-limit weights and error codes. CCXT would
  still require raw calls for those.
- **`delta-rest-client` npm**: stale; not used.
- **MCP server**: useful for AI agents, not for a deterministic trading daemon.

---

## 4. Process and control model

There are four distinct controls. They must never be confused in the UI or code.

**Naming:** the in-app control historically called “Power” is the **background Engine**. It
starts/stops timers, sockets, market sync and strategy evaluation. It never starts or stops
the OS process. **Only PowerStation** starts/stops the app process (`RunAtLoad=false`,
`KeepAlive=true`; PowerStation bootstrap/bootout, crash restarts by launchd).

| Control | What it starts/stops | What still runs |
|---------|----------------------|-----------------|
| **PowerStation** | The HouseFly server process (port 5001) | Nothing. Dashboard is unavailable. |
| **In-app Power** | All background workers: WebSockets, market sync, regime loop, strategy evaluation, universe refresh, learning metrics, backtests | HTTP server and dashboard only. No timers, no WS, no data fetching. |
| **AutoTrader** | New-entry decision/execution loop | Data feeds, regime classification, shadow/paper evaluation, position management. |
| **Take Break** | New entries and market scanning for opportunities | Position management according to each position's approved disposition. |

Additional independent controls:

- **Paper/Live toggle** — paper is default; live requires a read-write key, an explicit
  `DELTA_LIVE_TRADING_ENABLED=true` environment flag, and a UI arming confirmation.
- **Emergency Stop** — immediate halt of new entries and cancellation of non-protective
  orders; protective stops remain; optional flatten with confirmation.
- **Refresh** — pulls latest data without changing any control state.

### 4.1 State machine

```
POWER_OFF ──Power ON──▶ POWER_ON
POWER_ON  ──Power OFF─▶ POWER_OFF            (blocked if live positions need disposition)
POWER_ON + AUTOTRADER_OFF ──Start──▶ AUTOTRADER_ON
AUTOTRADER_ON ──Stop──▶ AUTOTRADER_OFF
AUTOTRADER_ON ──Take Break──▶ BREAK_PENDING
BREAK_PENDING ──all positions have an action──▶ BREAK_ACTIVE
BREAK_ACTIVE ──Resume──▶ AUTOTRADER_ON        (only after positions closed or explicitly adopted)
```

`BREAK_PENDING` is not Break mode: no new entries, but the engine is waiting for a
disposition for every open position. The user cannot enter Break mode until every row has
one of: **Exit Now**, **Continue Managing Automatically**, **Transfer to Manual Control**.

`POWER_OFF` with open positions is a destructive action. The approved behaviour (Q13):
the UI blocks Power OFF until (a) every position is resolved, or (b) an explicit typed
acknowledgement that exchange-side protective orders remain and local management will
stop.

### 4.2 Startup and recovery

On every server start:

1. Bind only `127.0.0.1:5001`.
2. Run database migrations; verify integrity.
3. Verify risk-limit file hash against the approved version. If tampered and not approved,
   start in **SAFE MODE**: dashboard available, Power forced OFF, red banner, audit entry.
4. Restore `app_state`. Default is Power OFF, AutoTrader OFF, current mode Paper.
5. Reconcile with Delta if a key is configured:
   - active orders, order history, positions, balances, fills;
   - match local orders by `client_order_id` and exchange order id;
   - adopt exchange positions not present locally as **orphans**, alert, never duplicate;
   - mark unknown local orders `UNKNOWN`, query until resolved;
   - if reconciliation is incomplete, block new entries.
6. Start the HTTP server and dashboard.
7. Do **not** start WebSockets, market sync or strategy loops until Power is turned ON.

If the process is killed by PowerStation or a crash, the next start repeats this sequence.

---

## 5. Data flow

```
Delta public REST/WS ──▶ market cache ──▶ indicators ──▶ regime classifier
                                                           │
Delta private WS/REST ──▶ order/position/fill reconciler   │
                                                           ▼
                                     15 strategies evaluate (always, even shadow)
                                                           │
                                                           ▼
                                     decision log (signal or no-trade reason)
                                                           │
                                      risk engine (hard limits, exposure, sizing)
                                                           │
                                     mode gate (shadow / paper / live)
                                                           │
                               ┌───────────────────────────┴──────────────────┐
                               ▼                                              ▼
                        paper broker                                  live broker (gated)
                               │                                              │
                               └──────────────▶ trades / fills / positions ◀──┘
                                                           │
                                     learning: MFE/MAE, Edge Score, rank, allocation
                                                           │
                                     dashboard, notifications, audit, backups
```

**Single-writer rule:** only the engine/order-manager writes trading state. Dashboard
requests never mutate positions directly; they enqueue commands processed by the same
single writer. SQLite is opened by one process; WAL allows reads from the same process.

---

## 6. Folder and file structure (planned)

```
HouseFly/
├── README.md                         plan index / approval status
├── package.json                      scripts + production deps only
├── package-lock.json
├── .env.example                      names only, no secrets
├── .gitignore                        .env, data/, backups, logs
├── config/
│   ├── app.json                      port, region, timezone, feature flags
│   ├── risk-limits.json              HARD limits, human-approved versions
│   ├── risk-limits.approved.json      approved hash + approval metadata
│   ├── strategies.json               15 strategy definitions + parameter ranges
│   ├── regimes.json                  5-regime thresholds and confidence weights
│   ├── edge.json                     Edge Score weights, gates, promotion rules
│   ├── universe.json                 liquidity/spread/fee/funding filters
│   ├── costs.json                    slippage/spread/funding stress assumptions
│   └── README.md                     explains every field and who may change it
├── src/
│   ├── server.js                     HTTP, SSE, static, lifecycle
│   ├── bootstrap.js                  startup checks, migrations, recovery
│   ├── config.js                     load/validate env + configs + hashes
│   ├── logger.js                     structured logs, rotation, redaction
│   ├── events.js                     internal event bus
│   ├── db/
│   │   ├── index.js                  SQLite open, WAL, pragmas
│   │   ├── migrate.js                numbered migration runner
│   │   ├── migrations/               *.sql
│   │   └── repositories/             typed query modules
│   ├── delta/
│   │   ├── rest.js                   signing, rate limiter, retries, 429
│   │   ├── ws-public.js              subscriptions, heartbeat, reconnect
│   │   ├── ws-private.js             auth, orders/positions/fills
│   │   ├── proxy.js                  trueIP HTTP proxy agents + egress check
│   │   ├── endpoints.js              verified 50-operation inventory
│   │   ├── errors.js                 mapped Delta error codes
│   │   └── clock.js                  server-time skew probe
│   ├── market/
│   │   ├── universe.js               dynamic instrument selection
│   │   ├── candles.js                windowed backfill + cache
│   │   ├── orderbook.js              L1/L2 snapshots
│   │   ├── funding.js                funding rates + next realization
│   │   ├── history.js                FUNDING/MARK/OI candle sync
│   │   ├── fx.js                     optional display-only USD/INR rate
│   │   ├── tickers.js                ticker cache
│   │   └── indicators.js             EMA/ATR/ADX/RSI/BB/VWAP/Donchian/etc.
│   ├── engine/
│   │   ├── power.js                  Power ON/OFF lifecycle
│   │   ├── autotrader.js             entry scan/loop
│   │   ├── break.js                  Break pending/active + dispositions
│   │   ├── scheduler.js              all timers (none when Power OFF)
│   │   ├── regime.js                 5-regime classifier
│   │   ├── decision.js               aggregation, conflicts, no-trade reasons
│   │   └── position-manager.js       SL/TP/trailing/time/regime exits
│   ├── strategies/
│   │   ├── base.js                   pure evaluate(ctx) -> signal
│   │   ├── registry.js
│   │   ├── s01-ema-trend.js … s15-prior-day-range-fade.js
│   ├── risk/
│   │   ├── limits.js                 load, verify, enforce
│   │   ├── sizing.js                 risk-based position size
│   │   ├── portfolio.js              exposure/conflict/concurrency checks
│   │   └── kill-switch.js            emergency stop
│   ├── execution/
│   │   ├── broker.js                 common broker interface
│   │   ├── paper-broker.js           simulated perps + spot fills, wallet, latency
│   │   ├── paper-wallet.js           multi-asset USD/INR/coin ledger
│   │   ├── live-broker.js            Delta orders/positions (gated)
│   │   ├── order-manager.js          lifecycle + idempotency
│   │   ├── reconciler.js             startup + periodic reconciliation
│   │   └── protective-orders.js      brackets / reduce-only stops
│   ├── backtest/
│   │   ├── engine.js                 event-driven simulator
│   │   ├── costs.js                  fee/funding/spread/slippage/liquidation
│   │   ├── walkforward.js            IS/validation/OOS windows
│   │   ├── optimizer.js              controlled grids, overfitting penalties
│   │   ├── diagnostics.js            cost/behaviour report
│   │   └── worker.js                 worker_threads entry
│   ├── learning/
│   │   ├── trade-journal.js          MFE/MAE, outcomes, durations
│   │   ├── edge-score.js             formula
│   │   ├── ranker.js                 promotion/demotion + reasons
│   │   ├── allocator.js              capital allocation
│   │   └── idle-regime.js            cash preservation
│   ├── api/
│   │   ├── routes.js                 JSON endpoints
│   │   ├── sse.js                    live dashboard stream
│   │   └── explorer.js               GET fetch/display, mutation metadata
│   ├── notify/
│   │   ├── notifier.js               event → channels
│   │   ├── macos.js                  osascript notification
│   │   └── webhook.js                optional
│   ├── backup/
│   │   ├── backup.js                 SQLite snapshot + integrity + retention
│   │   └── github.js                 code backup status/push
│   └── util/
│       ├── math.js                   decimal-safe helpers
│       ├── time.js                   IST + UTC
│       ├── money.js                  string decimals, rounding to tick
│       └── mutex.js                  per-symbol/command locks
├── web/
│   ├── index.html
│   ├── app.js                        router + shell
│   ├── router.js
│   ├── styles.css
│   ├── components/                   tabs, tables, modals, status bar
│   ├── charts.js
│   ├── assets/
│   │   ├── logo.svg
│   │   ├── favicon.svg
│   │   ├── favicon.ico
│   │   └── apple-touch-icon.png
│   └── vendor/lightweight-charts.standalone.production.js
├── scripts/
│   ├── install-launchd.sh
│   ├── verify-delta.js
│   ├── run-backtest.js
│   ├── backup-now.js
│   ├── healthcheck.js
│   └── restore-db.js
├── launchd/com.housefly.server.plist
├── test/
│   ├── unit/
│   ├── integration/
│   ├── e2e/
│   └── fixtures/                     clearly labelled test data only
├── data/                             gitignored
│   ├── housefly.db
│   ├── logs/
│   ├── reports/
│   └── tmp/
└── docs/                             this planning package
```

---

## 7. Runtime resource budget

| State | Expected CPU | Network | Timers |
|-------|--------------|---------|--------|
| Server up, Power OFF | < 1% idle, ~60–100 MB RSS | none | HTTP keep-alive only |
| Power ON, AutoTrader OFF | 1–4% | 1 public WS + periodic REST | 30s/60s/5m/15m jobs |
| Power ON, AutoTrader ON (paper) | 2–6% | public WS + paper simulation | trading loop on bar close / 15s |
| Power ON, live | 2–8% | public + private WS + reconciliation | 15s reconcile, 30s heartbeat |
| Backtest running | 1 worker, capped | REST backfill only | worker; UI stays responsive |

Rules:

- No `setInterval` runs when Power is OFF.
- Backtests run in one worker; concurrency 1; can be paused/cancelled.
- Market data is cached; the dashboard reads cache, not Delta, on every page view.
- The API Explorer's heavy GETs are manual/daily, never on the dashboard refresh loop.
- Logs rotate at 20 MB/day or 100 MB total; DB vacuum monthly.

---

## 8. Configuration files and ownership

| File | Owner | Engine may modify? | Notes |
|------|-------|--------------------|-------|
| `config/risk-limits.json` | User (approved) | **No** | Hard limits. Hash-verified. |
| `config/risk-limits.approved.json` | Approval flow | No | Stores hash, approver, timestamp, reason. |
| `config/edge.json` | User (approved) | No | Edge weights/gates; changing is a strategy-policy change. |
| `config/strategies.json` | Developer + approved versions | No at runtime | Parameter ranges; versions preserved. |
| `config/regimes.json` | Developer | No at runtime | Regime thresholds. |
| `config/universe.json` | Developer | No at runtime | Liquidity/spread/fee filters. |
| `config/costs.json` | Developer | No at runtime | Conservative cost assumptions. |
| `config/app.json` | User | No | Port, region, timezone, feature flags. |
| `.env` | User | No | Secrets; never logged or committed. |
| DB `settings` | User via UI | Only through audited command path | Non-secret UI preferences. |

The learning engine can write **data** (scores, ranks, allocations, reports) but never
source code, config files, risk limits, or strategy parameters.

---

## 9. PowerStation integration

HouseFly will provide:

- `launchd/com.housefly.server.plist` with:
  - `Label` = `com.housefly.server`
  - `ProgramArguments` = `/opt/homebrew/bin/node /Users/dinesh/Documents/GitHub/HouseFly/src/server.js`
  - `WorkingDirectory` = HouseFly
  - `RunAtLoad=false`, `KeepAlive=true`, `ProcessType=Background`, `ThrottleInterval=10` (only PowerStation starts/stops the app; launchd only restarts after a crash)
  - logs under `~/Library/Logs/housefly.log`
- `scripts/install-launchd.sh` to copy the plist and print the exact `apps.json` entry.
- PowerStation `apps.json` entry (one-time, with user approval):

```json
{
  "id": "housefly",
  "name": "HouseFly",
  "desc": "Delta India crypto trading (paper-first)",
  "dir": "/Users/dinesh/Documents/GitHub/HouseFly",
  "start": "node src/server.js",
  "port": 5001,
  "links": [{ "label": "App", "url": "http://localhost:5001" }],
  "agents": ["com.housefly.server"],
  "stop": [],
  "locks": []
}
```

PowerStation remains the only process supervisor. HouseFly will not install a watchdog
that restarts itself after PowerStation stops it.

---

## 10. Delivery stages (summary)

Detailed tests and exit criteria: [07-TESTING-MILESTONES.md](07-TESTING-MILESTONES.md).

| Stage | Deliverable | Exit test |
|-------|-------------|-----------|
| M0 | Approved plan | Written approval |
| M1 | Server, config, logs, DB, branding, PowerStation entry | Starts on 5001; Power OFF means no timers/WS; migrations idempotent |
| M2 | Delta REST/WS, trueIP proxy, clock, rate limiter, API Explorer | Signed request vector; 429 handling; proxy REST/WS; WS reconnect; all GETs display real responses/errors |
| M3 | Market data, perps + spot universe, indicators, regimes | Candle pagination; `FUNDING:`/`MARK:`/`OI:`; no lookahead; dynamic universe reasons |
| M4 | Strategy framework + 15 strategies | Deterministic unit tests; shadow signals and no-trade reasons logged; spot long-only |
| M5 | Backtest, walk-forward, optimisation, diagnostics | Cost/liquidation tests; OOS isolation; reproducible reports; spot/TDS warning |
| M6 | Paper broker, multi-asset wallet, order lifecycle, Break/Power | E2E paper trade on perps + spot; restart recovery; Break requires all dispositions |
| M7 | Edge Score, ranks, allocation, idle regime | Single trade cannot promote; caps; idle per wallet; audit |
| M8 | Risk engine + gated live execution | Mock-exchange lifecycle tests; protection failure; aggressive breach halts, never flattens |
| M9 | Complete dashboard and notifications | Every tab verified; no placeholders; SSE live |
| M10 | Backups, restore, ops docs | Restore drill; integrity; backup-failure alert |
| M11 | End-to-end acceptance | Full paper day + crash + network loss + risk breach + restore |

No stage starts before the previous stage's exit tests pass.

---

## 11. Architecture freeze

After approval:

- Database schema changes require a numbered migration and a written reason.
- Strategy interface (`evaluate(ctx) -> signal`) is frozen.
- Broker interface (`submit/cancel/verify/reconcile`) is frozen.
- Risk-limit schema is frozen; only human-approved versions may change.
- Dashboard tab set is frozen; adding a tab requires approval.
- Any requirement that cannot be met is documented as **Blocked** with the exact reason;
  it is not silently omitted or replaced.

---

## 12. What this plan deliberately does not do

- It does not promise profit. It builds measurement and capital preservation; the market
  decides whether an edge exists.
- It does not use Delta's deadman switch to cancel protective stops (that would remove
  protection). The switch is optional and disabled by default.
- It does not replay historical L2/spread (that data does not exist); it uses Delta
  first-party funding/mark/OI history plus conservative spread/slippage models.
- It does not model spot TDS; paper spot P&L is explicitly pre-TDS and warned.
- It does not enable live trading with a read-only key. Paper trading is fully functional;
  live is gated by a flag, a trading-permission key and explicit arming.
