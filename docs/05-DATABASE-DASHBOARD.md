# 05 — Database, Dashboard and Notifications

**Status:** PLAN ONLY. No schema has been created yet.

---

## 1. SQLite design

- One file: `data/housefly.db`.
- Driver: `better-sqlite3` (synchronous, WAL).
- Pragmas: `journal_mode=WAL`, `synchronous=NORMAL`, `foreign_keys=ON`,
  `busy_timeout=5000`, `temp_store=MEMORY`, `mmap_size=134217728`.
- One process, one writer. Dashboard reads use the same connection or a read-only
  connection; trading writes go through the single writer/command queue.
- Money and prices stored as **TEXT decimals** from Delta plus integer minor units where
  exact arithmetic is needed. Never use binary floats for balances or P&L.
- Every table has `created_at`; mutable tables have `updated_at`.
- Migrations are numbered SQL files; the app refuses to start if a migration fails.
- Monthly `PRAGMA optimize` and `VACUUM`; weekly `PRAGMA integrity_check` on the backup.

### 1.1 Tables

| Table | Purpose | Key columns | Retention |
|-------|---------|-------------|-----------|
| `schema_migrations` | Applied migrations | version, applied_at | forever |
| `app_state` | Power, autotrader, break, mode, idle, emergency | key, value_json, updated_at | forever |
| `settings` | Non-secret UI preferences | key, value_json | forever |
| `audit_log` | Immutable human/system actions | ts, actor, action, entity, before_json, after_json, reason, correlation_id | forever |
| `events` | Important structured events | ts, level, category, type, message, data_json, correlation_id | 1 year |
| `api_requests` | Every Delta request | ts, method, path, status, latency_ms, weight, error_code, request_id | 30 days |
| `api_snapshots` | Latest Explorer response per endpoint | endpoint_key, fetched_at, status, response_json, latency_ms, error | 7 days |
| `assets` | Delta asset catalogue | asset_id, symbol, precision, statuses, raw_json | current |
| `indices` | Delta index catalogue | index_id, symbol, raw_json | current |
| `products` | Delta product catalogue + current fees | product_id, symbol, contract_type, state, tags, taker_fee, maker_fee, annualized_funding, raw_json, updated_at | current + history |
| `product_history` | Product snapshots when fees/status change | product_id, ts, raw_json | 2 years |
| `tickers` | Ticker time series | symbol, ts, ltp, mark, bid, ask, bid_size, ask_size, volume, turnover_usd, oi_usd, funding_rate | 30 days raw; 1m aggregates 1 year |
| `candles` | OHLCV | symbol, resolution, ts, open, high, low, close, volume | 1m 90d; 5m 2y; 15m/1h/4h/1d 5y |
| `funding_rates` | Funding observations | symbol, ts, rate, next_funding_ts, interval_sec | 2 years |
| `orderbook_snapshots` | L2 snapshots for selected symbols | symbol, ts, bids_json, asks_json | 7 days |
| `universe_members` | Dynamic instrument screening | symbol, evaluated_at, score, turnover, spread_bps, fee_bps, funding_bps, volatility, eligible, reason_json | 2 years |
| `strategies` | Strategy identity | strategy_id, name, category, version_count, current_version_id | forever |
| `strategy_versions` | Immutable parameter/code versions | version_id, strategy_id, version, params_json, params_hash, code_hash, parent_version_id, created_at, notes | forever |
| `strategy_regime_edges` | Latest Edge Score per cell | strategy_id, regime, market_type, as_of, metrics_json, edge_score, rank, state | latest + history |
| `edge_score_history` | Append-only score snapshots | id, strategy_id, regime, market_type, as_of, edge_score, metrics_json, gate_results_json, reasons_json | forever |
| `strategy_promotions` | State transitions | id, ts, strategy_id, regime, market_type, from_state, to_state, score, rank, reasons_json, actor | forever |
| `allocations` | Capital allocation history | id, ts, strategy_id, regime, market_type, equity, budget, weight, edge_score, caps_json, reason | forever |
| `signals` | Every evaluation, including no-trade | id, ts, strategy_id, version_id, symbol, regime, regime_confidence, side, features_json, decision, reason, mode | 2 years |
| `trades` | Trade journal | id, trade_uid, strategy_id, version_id, symbol, product_id, market_type (perp/spot), direction, mode, status, entry_ts, exit_ts, duration_sec, qty_contracts, qty_base, entry_price, exit_price, notional, margin_invested, leverage, stop_price, take_profit_price, liquidation_price, fees_entry, fees_exit, funding_paid, spread_cost, slippage_cost, tds_estimate, gross_pnl, net_pnl, roi_pct, mfe_price, mae_price, mfe_pct, mae_pct, mfe_r, mae_r, exit_reason, regime_at_entry, regime_confidence, signal_id, notes_json | forever |
| `trade_events` | Lifecycle events per trade | id, trade_id, ts, type, data_json | forever |
| `orders` | Local order mirror | id, client_order_id UNIQUE, exchange_order_id, trade_id, product_id, side, type, qty, filled_qty, remaining_qty, limit_price, stop_price, avg_fill_price, state, reduce_only, bracket, created_ts, updated_ts, ack_ts, reject_reason, raw_json | forever |
| `fills` | Every fill | id, fill_uid, order_id, trade_id, product_id, side, price, qty, notional, commission, role, fill_type, ts, raw_json | forever |
| `positions` | Local position mirror | id, trade_id, product_id, symbol, size, entry_price, mark_price, liquidation_price, margin, unrealized_pnl, realized_pnl, funding, mode, status, last_synced_ts | current + closed history |
| `paper_wallet_balances` | Simulated multi-asset wallet | asset, available, reserved, total, updated_at | current |
| `fx_rates` | Display-only USD/INR rate | ts, pair, rate, source, manual | 1 year |
| `wallet_ledger` | Paper and live ledger mirror | id, ts, mode, asset, type, amount, balance_after, trade_id, note | forever |
| `risk_state` | Daily equity/drawdown snapshot | id, ts, equity, day_start_equity, daily_pnl, peak_equity, drawdown_pct, breaches_json, halted, reason | forever |
| `risk_limit_versions` | Approved hard-limit versions | id, ts, limits_json, hash, approved_by, approval_note, active | forever |
| `reconciliation_runs` | Reconciliation results | id, ts, mode, orders_checked, positions_checked, mismatches_json, resolved, status | 1 year |
| `backtests` | Backtest runs | id, run_uid, created_at, strategy_id, version_id, symbol_scope, timeframe, start_ts, end_ts, params_json, cost_model_json, metrics_json, status, error | forever |
| `backtest_trades` | Simulated trades | id, backtest_id, symbol, side, entry_ts, exit_ts, entry_price, exit_price, qty, fees, funding, slippage, spread, gross_pnl, net_pnl, mfe, mae, exit_reason, regime | forever |
| `walkforwards` | Window results | id, backtest_id, window_index, train_start, train_end, validate_start, validate_end, test_start, test_end, selected_params, metrics_json, pass | forever |
| `diagnostic_reports` | Auto-generated reports | id, ts, scope, backtest_id, summary, report_json, version | forever |
| `break_sessions` | Break mode history | id, started_ts, ended_ts, status, reason | forever |
| `break_dispositions` | Per-position decisions | id, break_id, trade_id, action, decided_ts, result, error | forever |
| `notifications` | In-app notification centre | id, ts, severity, category, title, body, data_json, read, delivered_json | 1 year |
| `backups` | Backup results | id, ts, path, size_bytes, sha256, integrity_ok, github_commit, status, error | forever |
| `system_health` | Health snapshots | id, ts, api_latency_ms, ws_public, ws_private, clock_skew_ms, rate_quota, db_size, engine_state, autotrader_state, break_state, power_state, mode, idle_regime, errors_5m | 30 days |

### 1.2 Indices

- `trades(strategy_id, regime_at_entry, entry_ts)`, `trades(status, mode)`,
  `trades(symbol, entry_ts)`.
- `signals(strategy_id, ts)`, `signals(symbol, ts)`.
- `orders(state)`, `orders(client_order_id)` unique.
- `fills(order_id)`, `fills(trade_id)`.
- `candles(symbol, resolution, ts)` primary key.
- `tickers(symbol, ts)`.
- `edge_score_history(strategy_id, regime, market_type, as_of)`.
- `api_requests(ts)`, `events(ts)`.

### 1.3 Data retention and size

- Target DB < 2 GB. A warning is emitted once per day when the file crosses 2 GB.
- Never prune trades, orders, fills, audit, edge history, backtests or reports.
- `universe_scores` keeps 7 days (`retention.universeDays`); older snapshots are pruned hourly.
- `system_health` keeps 30 days; `events` keep 90 days.
- Logs: `data/logs/` JSON lines, rotate daily/20 MB, keep 90 days compressed.
- `data/reports/` Markdown/JSON diagnostics; keep forever.
- Backups: see [06-SECURITY-BACKUP-OPS.md](06-SECURITY-BACKUP-OPS.md).

---

## 2. Dashboard shell

```
┌──────────────────────────────────────────────────────────────────────────────┐
│  [fly logo] HOUSEFLY     Overview  Trades  History  Strategies  Edge  Wallet │
│                          Market/API  Logs/Health  Settings                   │
│  [POWER ●] [AutoTrader ▶] [Paper|LIVE] [Take Break] [Refresh] [🔔 3]         │
├──────────────────────────────────────────────────────────────────────────────┤
│  status bar: API ● 42ms | WS public ● | WS private ○ | Clock ● | Quota 82%   │
│  App ● 2h14m | DB 48MB | Backup 02:00 ✓ | Idle Capital: OFF | Mode: PAPER    │
├──────────────────────────────────────────────────────────────────────────────┤
│                                                                              │
│                              TAB CONTENT                                     │
│                                                                              │
└──────────────────────────────────────────────────────────────────────────────┘
```

- Fixed status bar at the bottom or top (both visible on all tabs).
- Power button has four visual states: OFF (grey), ON/IDLE (blue), AUTOTRADER (green),
  BREAK (amber), EMERGENCY (red).
- Every tab has a last-updated timestamp and a global Refresh button.
- All destructive actions require a confirmation; live actions require a typed
  confirmation.
- No hidden functionality: every backend feature is reachable from a tab or a detail drawer.

### 2.1 Branding

- **Name:** HOUSEFLY.
- **Mark:** a geometric housefly — two candlestick-shaped wings, a compact body, and a
  negative-space roof line that reads as a house. It must work at 16 px.
- **Palette:** charcoal `#0B0F14`, panel `#121821`, lime `#B6F36B` (healthy/on), cyan
  `#5BE7E0` (data), amber `#FFC857` (break/warning), red `#FF5C5C` (live/emergency),
  muted `#8A97A8`. High contrast, no reliance on colour alone.
- **Files:** `web/assets/logo.svg` (full mark + wordmark), `favicon.svg` (mark only),
  `favicon.ico` (32×32 fallback), `apple-touch-icon.png` (180×180). All local; no CDN,
  no external fonts. The favicon has no text and remains legible on light and dark tabs.
- **Tone:** dense, calm, financial; monospace for numbers; no decorative animation except
  the live status pulse.

### 2.2 Compact tab wireframes

```
OVERVIEW                    RUNNING TRADES             TRADE HISTORY
┌───────────────────────┐   ┌───────────────────────┐   ┌───────────────────────┐
│ equity | pnl | risk   │   │ filters / summary     │   │ date range | filters  │
│ cards (today/all)     │   │ table: pos + MFE/MAE  │   │ summary strip         │
│ equity curve          │   │ row → drawer          │   │ table + duration      │
│ exposure | regimes    │   │ break banner          │   │ row → timeline        │
│ alerts | actions      │   │                       │   │ export CSV            │
└───────────────────────┘   └───────────────────────┘   └───────────────────────┘

STRATEGIES & REGIMES        EDGE SCORECARD             PAPER WALLET
┌───────────────────────┐   ┌───────────────────────┐   ┌───────────────────────┐
│ regime now + inputs   │   │ cell table + gates    │   │ SIMULATION banner     │
│ 15 strategy catalogue │   │ score/rank/alloc      │   │ balance | equity      │
│ cell matrix 15×5 × type │   │ charts + history      │   │ deposit/withdraw      │
│ decision + promo feed │   │ cell drawer           │   │ ledger + curve        │
└───────────────────────┘   └───────────────────────┘   └───────────────────────┘

MARKET & API EXPLORER       LOGS & SYSTEM HEALTH       SETTINGS & RISK
┌───────────────────────┐   ┌───────────────────────┐   ┌───────────────────────┐
│ universe table        │   │ health cards          │   │ risk limits + hash    │
│ chart | book | trades │   │ API/WS/clock/DB       │   │ mode | live arming    │
│ 50 endpoint inventory │   │ log tail + filters    │   │ region | trueIP       │
│ GET response viewer   │   │ errors + audit        │   │ universe | notify     │
│ mutation schema only  │   │ diagnostic bundle     │   │ backup | about        │
└───────────────────────┘   └───────────────────────┘   └───────────────────────┘
```

---

## 3. Tabs

### 3.1 Overview

Cards (today and all-time, paper and live separated):

- Equity, cash, allocated capital, unrealized P&L, realized P&L today/all-time, **per wallet
  (USD perps / INR spot) and combined only with a configured FX rate**.
- Trades: running, won, lost, win rate, net P&L, average hold, profit factor.
- Daily loss limit usage, drawdown from peak, idle-capital status, open risk.
- API health, WS health, clock skew, quota, engine loop lag.
- Strategy states: live / paper / shadow / suspended counts; top/bottom 5 cells by EdgeScore.

Charts:

- Equity curve (paper/live toggle), daily P&L bars, drawdown curve.
- Open exposure by instrument and strategy (stacked bar).
- Regime distribution (last 24h), signal counts, no-trade reasons (top 10).
- Cost waterfall for the last 30 days (fees/funding/spread/slippage).

Tables:

- Open positions summary (link to Running Trades).
- Recent closed trades (last 10).
- Recent alerts/notifications.
- Automated actions feed (promotions, allocations, idle regime, backups).

### 3.2 Running Trades

Full table, one row per open position:

`symbol | type (perp/spot) | strategy | regime (confidence) | side | qty | entry | mark | invested margin | leverage | notional | unrealized P&L | ROI % | MFE % | MAE % | MFE R | MAE R | stop | target | liquidation (perps) | age | mode | actions`

- Sort/filter by symbol, strategy, regime, side, mode, P&L.
- Row click opens a drawer: entry reason, signal features, sizing calculation, fees,
  funding accrued, MFE/MAE chart, order/fill timeline, protection status, manual actions.
- Actions: Close, Edit Stop/Target (not available in Break Manual), Transfer to Manual
  (close-only during Break), Pause management.
- Clearly shows `PAPER` or `LIVE`; live liquidation price from Delta; paper liquidation
  estimated.
- Break Pending banner appears here and in the global shell.

```
┌─ TAKE BREAK — resolve every position before entering Break ──────────────────┐
│ BTCUSD  LONG  S02  +$128.40  ROI +1.8%  age 3h12m   [Exit Now] [Continue] [Manual*] │
│ ETHUSD  SHORT S09  −$41.20   ROI −0.9%  age 1h05m   [Exit Now] [Continue] [Manual*] │
│ ...                                                                          │
│ *Manual = automated exits stop; only closing the position is allowed.        │
│ [Enter Break] (disabled until every row has an action)   [Cancel]            │
└──────────────────────────────────────────────────────────────────────────────┘
```

Each row expands to show entry, mark, invested margin, leverage, stop/target, liquidation,
MFE/MAE, fees/funding accrued, and the exact consequence of each action. Exit failures stay
in Break Pending with the Delta error.

### 3.3 Trade History

Filters: date range (IST), preset Today/7d/30d/90d/All, symbol, strategy, regime, side,
mode, outcome (win/loss), exit reason, search.

Columns:

`entry date/time | exit date/time | duration (min/h) | symbol | type | strategy | version |
regime | side | qty | entry | exit | invested | leverage | gross P&L | fees | funding
(perps) | TDS warning (spot) | spread | slippage | net P&L | ROI % | MFE % | MAE % |
exit reason | mode`

- CSV export of the filtered set.
- Summary strip above the table: trades, wins, losses, win rate, net P&L, avg win/loss,
  profit factor, expectancy, total costs.
- Trade drawer: full timeline, order/fill details, signal features, regime inputs, MFE/MAE
  path, version comparison.
- Duration is computed and stored, not guessed; live trades show both elapsed and final.

### 3.4 Strategies & Regimes

- **Strategy catalogue:** all 15, with description, version, state, applicable regimes,
  parameters, last test results, shadow/paper/live P&L, and “why no trade” reasons.
- **Regime panel:** current market and per-instrument regimes, confidence, inputs, history
  timeline, distribution.
- **Cell matrix:** rows = strategies, columns = 5 regimes, with a **market-type toggle
  (perp / spot)** showing a separate matrix per type; each cell shows state, EdgeScore,
  trades, win rate, net P&L, DD, friction multiple. Click opens the cell detail.
- **Decision feed:** every signal/no-trade with timestamp, strategy, symbol, regime,
  confidence, decision, reason, risk checks.
- **Promotion/demotion history:** old/new state, score, rank, gate results, reasons.
- **Version comparison:** same cell/period/costs side by side.
- Shadow rows are visibly greyed but complete; no strategy is hidden because it is losing.

### 3.5 Edge Scorecard

- Table one row per `(strategy, regime, market_type)` cell:
  `strategy | regime | type (perp/spot) | state | rank | EdgeScore | N | wins | losses |
  win% | PF | avg win | avg loss | payoff | expectancy | LCB | gross expectancy |
  friction | friction× | max DD | consistency | stability | last eval | allocation`.
- Filters: state, regime, strategy, market type (perp/spot), min N, mode (paper/live).
- Sort by EdgeScore/rank; highlight gates passed/failed. Spot rows carry a **pre-TDS** badge.
- Charts: EdgeScore distribution, rank history per cell, allocation vs score, friction
  multiple vs net expectancy.
- Gate detail drawer: every threshold with actual value and pass/fail; exact reason for
  the current state.
- “What would change the state” panel: the next gate(s) and required evidence.
- All numbers computed from stored trades; no hand-entered values.

### 3.6 Paper Wallet

- Prominent banner: **SIMULATION — multi-asset paper wallet, not the real Delta wallet.**
- Three cards: **USD perps margin**, **INR spot cash**, **spot coin holdings** (BTC/ETH/
  SOL/XRP quantities and INR value). Perps P&L is USD; spot P&L is INR.
- A combined equity card appears only when a USD/INR display rate is configured. It shows
  the rate, its source/time, and a “display only” label. No hidden conversion.
- Deposit and Withdraw buttons (simulated) with asset selection (USD perps, INR spot, or a
  coin), amount validation, reason, ledger entry.
- Spot buys reduce INR and increase the coin balance; sells do the reverse. A **TDS not
  modelled** warning appears on spot sells; an estimate may be shown but is not deducted.
- Ledger table: time, asset, type, amount, balance after, trade/note.
- Equity curve (per wallet; combined only with FX), daily P&L, cost breakdown.
- Reset paper wallet with typed confirmation and audit; historical trades remain.
- Separate read-only “Live Delta wallet” cards per asset when a key is configured; never
  mixed with paper numbers.

### 3.7 Market & API Explorer

**Market:**

- Universe table: symbol, **type (perp/spot)**, price, 24h volume, turnover (USD or INR),
  spread bps, taker/maker fee, funding (perps), OI (perps), volatility percentile, regime,
  score, eligible/ineligible reason.
- Candlestick chart with timeframe selector, regime markers, funding/OI markers for perps.
- Order book (L2) for selected symbol; recent trades.
- Spot pairs show a **long-only** badge and a TDS warning.
- Search and watchlist (view-only).

**API Explorer:**

- All 50 operations grouped by domain, each with method, path, auth, weight, tier,
  last status, latency.
- GET: **Fetch** button, response JSON viewer (searchable, copy, download), last fetched,
  error code/explanation, copy-as-curl.
- Market history variants are exposed in the Explorer as `FUNDING:<symbol>`,
  `MARK:<symbol>` and `OI:<symbol>` requests to `/v2/history/candles`, with a symbol selector.
- Mutating: schema, required fields, example body, documented error codes, and a clear
  “Not executed by Explorer” label. No execute button.
- Heavy GETs (order book, trades, option chain, wallet transactions, CSV) are manual or
  daily, never on the refresh loop.
- Auth failures show the exact Delta error (`UnauthorizedApiAccess`, `ip_not_whitelisted...`)
  with a link to the relevant Settings section.
- No mock responses. If an endpoint fails, the failure is displayed.

### 3.8 Logs & System Health

**Health cards:**

- API provider: reachable, latency, last success, error rate, quota, reset.
- WebSockets: public/private state, last message age, reconnect count.
- Clock: skew estimate, NTP warning.
- App: uptime, CPU, RSS, event-loop lag, worker state.
- DB: size, WAL size, integrity, last backup, last vacuum.
- Engine: power, autotrader, break, idle regime, last scan, last reconciliation.
- Backup: last success/failure, path, size, GitHub push status.
- Connectivity: internet, egress IP (trueIP), Delta reachable, DNS.

**Logs:**

- Live tail with level/category/search filters, pause/follow, download.
- Structured fields expandable; secrets redacted.
- Error grouping with count and first/last seen.
- Audit log tab with filters by actor/action/entity.
- “Report error” button copies a redacted diagnostic bundle (no keys).

### 3.9 Settings & Risk

- **Risk limits:** current values, approved version/hash, last change, editor requiring
  typed confirmation + reason + re-auth; shows which limits are hard. The Aggressive
  profile is labelled with its capital-preservation warning.
- **Mode:** Paper/Live toggle, live arming, key status, venue, permissions matrix.
- **Power/AutoTrader/Break defaults:** start with Power OFF; autotrader OFF; paper.
- **Region/endpoints:** India/testnet, REST/WS hosts, probe results, trueIP/proxy config
  (secret values masked).
- **Universe filters:** liquidity, spread, fee, funding, history, max instruments; preview
  effect before saving.
- **Notifications:** in-app, macOS, optional webhook; per-event toggles; test button.
- **Backup:** schedule, path, retention, “Backup now,” “Verify latest,” restore instructions.
- **Strategy policy:** Edge Score weights/gates (read-only display; changes require approval).
- **Data:** export trades/signals/audit, DB size, prune preview.
- **About:** version, build hash, docs links, disclaimers, “simulation is not real money.”

---

## 4. Status bar

Always visible, one line (wrap on narrow screens):

`API ● 42ms | REST quota 82% | Proxy ● 12ms | WS pub ● 0.4s | WS priv ● | Clock ● 120ms |
DB ● 48MB | Backup ✓ 02:00 | Engine ● 1.2% | AutoTrader ▶ | Break ○ | Mode PAPER |
Idle OFF | Errors 0`

The status bar's `AutoTrader` pill is a **clickable start/stop control** (not just a status
label), mirroring the header button so the requirement is met literally. It shows the same
confirmation/guardrails as the header control. `Break`, `Mode`, `Idle`, `API`, `WS`,
`Clock`, `DB`, `Backup`, `Engine` and `Errors` pills open their detail views.

Each pill is clickable and opens the relevant health/log detail. States: green healthy,
amber degraded, red failed/blocked, grey off/not configured. Tooltips explain the exact
meaning and last check time. The bar updates via SSE; fallback polling every 10s if SSE
fails.

---

## 5. Notifications

Channels: in-app centre (always), macOS Notification Center (default on), optional webhook
(Telegram/Slack/generic JSON). Each event has severity, dedupe key, throttle and a link to
the relevant tab.

| Event | Severity | Default |
|-------|----------|---------|
| Trade entered / exited | info | on |
| Partial fill / protection failure | warning/critical | on |
| Daily P&L limit hit | critical | on |
| Max drawdown / risk breach | critical | on |
| Strategy promoted / demoted / suspended | info/warning | on |
| Idle Capital Regime on/off | warning | on |
| API failure / auth / IP whitelist | critical | on |
| trueIP proxy failure / egress IP mismatch | critical | on |
| WebSocket disconnect / stale data | warning | on |
| Clock skew | critical | on |
| Reconciliation mismatch / orphan position | critical | on |
| Emergency stop / manual reset | critical | on |
| Backup success (daily summary) / failure | info/critical | failure on |
| Disk/DB/worker failure | critical | on |
| Break pending / Break entered | warning | on |
| Live mode armed / disarmed | critical | on |
| Risk-limit change | critical | on |

Notifications are stored even if the channel fails; delivery status is recorded. Critical
notifications repeat until acknowledged or throttled (max 3). The notification centre has
read/unread, filters, and “mark all read.” A test button verifies macOS/webhook delivery.

---

## 6. Global Refresh

- Refreshes dashboard data from the local cache and triggers T1 fetches (tickers,
  positions/orders/balances when live, quota).
- Does not run heavy backfills, option chains, wallet history or CSV downloads.
- Shows progress and last refresh time per data source.
- Cannot violate rate limits; if quota is low, it fetches essentials only and says so.
- Refresh never changes Power/AutoTrader/Break/mode state.

---

## 7. Feature-to-tab map

| Feature | Tab |
|---------|-----|
| Power, AutoTrader, Break, mode, emergency | Global shell + Settings |
| Running/winning/lost/P&L today/all-time | Overview |
| Open positions, MFE/MAE, ROI, invested, duration | Running Trades |
| Closed trades, date filter, duration, costs | Trade History |
| 15 strategies, regimes, decisions, promotions | Strategies & Regimes |
| Edge Scorecard, gates, ranks, allocations | Edge Scorecard |
| Paper wallet, deposits/withdrawals, multi-asset ledger | Paper Wallet |
| Universe (perps + spot), charts, order book, all API endpoints | Market & API Explorer |
| Logs, errors, API/WS/proxy/clock/DB/backup health | Logs & System Health |
| Risk limits, region, trueIP proxy, notifications, backup | Settings & Risk |
| Break disposition modal | Global modal + Running Trades |
| Idle Capital banner | Global + Overview + Edge Scorecard |
| Live arming | Settings + global mode toggle |
