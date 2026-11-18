# 07 — Testing, Milestones, Acceptance and Feature Register

**Status:** PLAN ONLY. Nothing in this document has been executed.

---

## 1. Test philosophy

- Tests use **fixtures** for deterministic unit/integration cases. Fixtures are clearly
  labelled and never appear in production features.
- Integration tests may call **public, read-only** Delta endpoints to verify contracts.
- No test places a live order. Live-order lifecycle tests use a mock exchange that
  implements the documented states/errors; the real live path is tested only with a
  trading-enabled key and explicit user approval, at minimum size.
- A feature is not “complete” because its UI exists. Completion requires the tests below
  and a manual verification note in the feature register.

---

## 2. Test layers

### 2.1 Unit tests (`node:test`)

| Area | Cases |
|------|-------|
| Signature | Known HMAC vector from Delta docs; query-string ordering; body bytes; timestamp freshness; secret redaction |
| Decimal math | Tick rounding, contract sizing, fees, funding, P&L, ROI, liquidation buffer; no float drift |
| Indicators | EMA/ATR/ADX/RSI/BB/Keltner/Donchian/VWAP against hand-computed fixtures; warm-up gaps |
| Regimes | Each of 5 states at boundaries; confidence monotonicity; priority rules; no lookahead |
| Edge Score | Worked example = 52.3; zero/negative edge; small N; zero losses; DD=limit; gate failures |
| Promotion | 2 evaluations do not promote; 3 do; one trade cannot; demotion hysteresis; rank ties |
| Allocation | Sum ≤ cap; per-strategy/instrument caps; zero eligible → idle; correlation cluster |
| Risk | Every pre-trade check independently; daily loss; drawdown; leverage; concurrency; spread/funding |
| Costs | Fee/funding/spread/slippage math; partial fills; liquidation; stress multipliers; spot 0.1% fee and zero-buy-commission; TDS shown but not deducted |
| Order state machine | Every transition; illegal transitions rejected; idempotency key uniqueness |
| Paper broker | Perps fill at bid/ask, latency, partial fills, wallet ledger, insufficient margin; spot fractional fill, INR/coin ledger, long-only rejection |
| Multi-asset wallet | USD/INR/coin balances, deposit/withdraw, no cross-wallet borrowing, combined equity only with FX |
| Proxy | HTTP CONNECT for REST, WS upgrade through proxy, egress IP mismatch, proxy down |
| Funding history | `FUNDING:` candles, percent unit conversion, stress, timestamp alignment |
| Break | Cannot enter until every position has an action; each action's effect; Manual is close-only; exit failure |
| Time | IST day boundary, UTC funding boundary, duration calculation, DST-free IST |
| Redaction | Key/secret never appears in logs, errors, API responses to browser |

### 2.2 Integration tests

- SQLite migrations from empty → current → idempotent re-run; foreign keys; WAL.
- Repositories: insert/query/update trades, orders, fills, edges, audit.
- Delta REST client against a local mock server: 200, 400, 401, 403, 404, 429, 500,
  timeout, malformed JSON, `success:false`, signature expired, IP whitelist error.
- Rate limiter: weights, 80% cap, reset handling, emergency reservation.
- Public WS against a mock: subscribe, snapshot, update, error, disconnect, reconnect,
  heartbeat, 150-connection guard.
- Private WS: key-auth success/failure, order/position/fill events, reconnect fallback.
- Candle backfill: 4,000-row pagination, ascending sort, duplicate dedupe, gap recording;
  `FUNDING:`/`MARK:`/`OI:` symbol prefixes.
- Universe: filters and reasons, xStock exclusion, perps + 4 spot pairs, long-only spot.
- API Explorer: all 50 operations present; GET fetch/display; mutating endpoints have no
  execute path; auth error display.
- Proxy: REST through `undici` ProxyAgent; WS through `https-proxy-agent`; egress IP check.
- Spot order sizing: fractional base quantity, min/max size, precision; live sizing marked
  VERIFY until a trading key exists.
- Notifications: in-app persistence, macOS command construction (mock), webhook retry,
  dedupe, critical repeat.
- Backup: snapshot, integrity, manifest hash, retention, restore to temp DB.
- Risk hash: approved vs tampered file → SAFE MODE.

### 2.3 Contract tests (public, read-only)

Run manually or in a gated CI-like script:

- `GET /v2/products`, `/v2/tickers`, `/v2/history/candles` return `success:true` and the
  expected fields.
- Candle cap and ordering.
- WS public subscription and message shape.
- No authenticated calls unless a key is present; if present, only GETs.

These tests verify the API has not drifted; failures create a planning/blocker alert, not
a silent workaround.

### 2.4 End-to-end UI tests (Playwright, system Chrome, dev only)

- Dashboard loads with the engine following the process lifecycle (PowerStation-only
  control; no in-app Power button).
- PowerStation stop → workers stop; start → data appears; the dashboard remains served
  while the process runs.
- AutoTrader Start/Stop changes only the entry loop.
- Paper trade lifecycle: signal → order → fill → position → MFE/MAE → close → history →
  edge update, for both perps and spot.
- Multi-asset wallet: USD perps, INR spot, coin holdings; deposit/withdraw; TDS warning;
  combined equity only with FX.
- Break modal: cannot enter until all positions have actions; Exit/Continue/Manual
  (close-only); each action works; exit failure stays pending.
- Refresh button; date filters; trade drawer; CSV export.
- Strategies/Regimes tab, Edge Scorecard, Paper Wallet deposit/withdraw, API Explorer GET,
  Logs filters, Settings risk editor (typed confirmation), notifications.
- No console errors; no layout overflow at 1280px and 390px widths.

**Status (2026-11-18):** a repeatable smoke suite now lives in
`test/e2e/dashboard.test.js` and runs with `npm test` (or `npm run test:e2e`) against
system Chrome through the dev-only `playwright-core` dependency; no browser download is
needed, and the test skips cleanly when Chrome is absent. It covers the shell, engine ON
with no in-app Power button, all nine tabs, the AutoTrader toggle, Break
open/cancel/start/resume, Refresh, the API Explorer inventory, a console-error-free CSP
(including dialog forms), and no horizontal overflow for every tab at 1280px and 390px.
The deeper paper-lifecycle, wallet/TDS and typed-confirmation flows remain manual until
scripted.

### 2.5 Recovery and chaos tests

| Scenario | Expected |
|----------|----------|
| Kill server with open paper positions | Restart restores positions; no duplicate orders; break/power state persisted |
| Kill server with open live orders (mock) | Reconciliation adopts/ marks unknown; entries blocked until clean |
| Public WS drop | Stale data → no entries; reconnect; resume after fresh |
| Private WS drop | REST fallback; reconcile; no entries until clean |
| trueIP proxy down | No new entries; alert; dashboard up; reconcile after recovery |
| Spot fractional size rejected | Block live spot for that pair; paper continues; alert |
| REST 500/429 | Backoff; circuit; halt entries; protective orders intact |
| Partial fill | Filled qty protected; remainder handled; no over-position |
| Protection order rejected | Reduce-only close; critical alert; instrument halted |
| Duplicate submit | Unique client ID; second submit rejected; no duplicate position |
| Clock skew >3s | Signed requests stop; alert; no live orders |
| Daily loss breach | Entries halt; protective orders remain; no re-entry that day |
| Max DD breach | Suspend; alert; flatten only if configured |
| DB write failure | Trading stops; exchange stops remain; alert |
| Disk full | Trading stops; alert; last backup preserved |
| Backup failure | Critical notification; last good backup not deleted |
| Tampered risk file | SAFE MODE; Power OFF; audit |
| Google Drive unavailable | App still writes local backup; warns about sync (cannot verify Drive) |
| PowerStation stop | Graceful shutdown; no new entries; DB flush |

### 2.6 Performance/resource tests

- Power OFF idle: no WS, no intervals, CPU <1%, RSS target <120 MB.
- Power ON idle: CPU <4%, one public WS, timers at documented intervals.
- 30 perps + 4 spot pairs × 1 year of 15m/1h + funding/mark/OI backfill within rate budget.
- Dashboard first paint <2s local; tab switch <200ms with cached data.
- Backtest worker does not block HTTP (measure event-loop lag <50ms).
- 10,000 trades / 100,000 signals query <200ms with indices.
- DB size and WAL growth within budget.

### 2.7 Security tests

- `.env` permissions; no secret in logs/browser/DB.
- Bind only 127.0.0.1; no CORS; CSRF token; optional UI token.
- Explorer cannot execute POST/PUT/DELETE.
- Live mode refuses with read-only key/flag false.
- Risk limits cannot be written by learning modules (static import test + runtime guard).
- Backup/GitHub exclude `.env` and data.

---

## 3. Milestones and exit criteria

### M0 — Plan approval

- Deliverables: this package.
- Exit: user approves architecture, defaults and open questions.

### M1 — Foundation

- Repo, package.json, config loader, logger, SQLite migrations, HTTP server, static shell,
  logo/favicon, launchd plist, PowerStation entry.

**Status: COMPLETE (2026-11-16).** Evidence in
[09-IMPLEMENTATION-LOG.md](09-IMPLEMENTATION-LOG.md):
server + dashboard verified on 5001, Power ON/OFF verified through the UI, PowerStation
start/stop verified, 21/21 automated tests passing, audit hash chain verified, SAFE MODE
verified with a tampered risk file.

- Tests: starts on 5001, binds 127.0.0.1, migrations idempotent, Power OFF has no timers,
  risk hash verification, secret redaction.
- Exit: dashboard loads; status bar shows real process/DB health; PowerStation can start/stop.

### M2 — Delta connectivity and API Explorer

- Signed REST client, rate limiter, retries, error mapping, clock skew, public WS, endpoint
  inventory, Explorer GET display, region/proxy/egress checks.

**Status: COMPLETE (2026-11-16).** Evidence in
[09-IMPLEMENTATION-LOG.md](09-IMPLEMENTATION-LOG.md):
signed and public REST verified through trueIP; public WS `ticker` and private WS
`orders/positions/user_trades/margins` open; clock ≈ 0–1.4 s; rate ledger seeded from Delta
quota; egress pinned and matched; Explorer lists all 50 operations and executes GETs only.
40 automated tests pass.

- Tests: signature vector, 429/500/timeout, WS reconnect, all 50 operations listed, GET
  responses real, mutations non-executable, **permission probe**, proxy REST/WS egress.
- Exit: public data and API Explorer verified against live Delta; no key leakage.

### M3 — Market data, perps + spot universe, regimes

- Products/tickers/candles sync, dynamic universe (perps + 4 spot pairs), indicators,
  5-regime classifier, `FUNDING:`/`MARK:`/`OI:` history.

**Status: COMPLETE (2026-11-16).** Evidence in
[09-IMPLEMENTATION-LOG.md](09-IMPLEMENTATION-LOG.md):
1,492 products stored; 200 crypto perps + 4 spot tradeable; 46 xStock excluded; 34-symbol
90-day backfill = 540,309 candles; 204 universe rows with reasons; later widened to a
27-perp + 4-spot eligible universe (plus 13 watch-only) after lowering liquidity gates to
real Delta India books, backfilling the top 100 perps and adding a quality floor;
regimes stored per closed 1h bar; Market tab renders live data. Spot correctly stays gated
(thin INR books). Funding units were later proven and funding is now included in backtests (see the M11 follow-up).

- Tests: candle pagination, history prefixes, no lookahead, regime boundaries, universe
  reasons, xStock exclusion, spot long-only, stale data handling, **funding-unit
  regression check (FUNDING candle vs ticker `funding_rate` vs `annualized_funding`)**, `oi × mark ≈ oi_value` sanity check.
- Exit: Market tab shows live data, spot/perp split and regime history; universe updates
  with reasons; funding unit documented and regression-tested, or funding-dependent cells
  remain unscored.

### M4 — Strategy framework and 15 strategies

- Common interface, registry, 15 implementations, parameter schemas, shadow evaluation,
  decision logging.

**Status: COMPLETE (2026-11-16).** Evidence in
[09-IMPLEMENTATION-LOG.md](09-IMPLEMENTATION-LOG.md):
510 evaluations per run (34 symbols × 15), 9 shadow signals, 12 explained rejections,
2 conflicts, 0 errors; duplicate prevention verified on the next run; Strategies tab live.

- Tests: deterministic outputs on fixtures, no future data, regime applicability, conflict
  rules, no-trade reasons.
- Exit: all 15 evaluate in shadow; Strategies tab shows signals and reasons.

### M5 — Backtest, walk-forward, optimization, diagnostics

- Event-driven engine, cost model, liquidation, WF windows, optimizer, reports, worker;
  perps + spot; `FUNDING:`/`MARK:`/`OI:` history; 1-year 15m/1h dataset.

**Status: COMPLETE (2026-11-16).** Evidence in
[09-IMPLEMENTATION-LOG.md](09-IMPLEMENTATION-LOG.md):
365-day run, 16 symbols, 15 strategies, 63,485 trades, 119 cells, 0 live-eligible; all cells
fail the 3× friction gate; optimizer found only overfit candidates; worker kept the
dashboard responsive; reports stored as Markdown + JSON. Funding was subsequently proven and
included in the engine (M11 follow-up); the original run's 0.00 funding total was replaced
by interval-based accrual and new runs report it explicitly.

- Tests: toy strategy P&L, fee/funding math, partial fills, stop-first, liquidation, purge/
  embargo, OOS isolation, reproducibility, multiple-testing penalty, report sections,
  spot fee/TDS warning, funding unit conversion.
- Exit: a full validation run for all 15 strategies on perps + spot with stored reports;
  at least one cell qualifies for paper or the report explains why none do.

### M6 — Paper broker, multi-asset wallet, positions, Break/Power

- Paper broker for perps and spot, multi-asset wallet, order lifecycle, MFE/MAE, position
  manager, Break modal, Power state machine.

**Status: COMPLETE (2026-11-16).** Evidence in
[09-IMPLEMENTATION-LOG.md](09-IMPLEMENTATION-LOG.md):
perp and spot paper cycles completed in the UI; wallet ledger updated; Break Exit/Manual
flows verified; Resume blocked while a manual position is open; restart recovery and Power
OFF guards verified; 94 automated tests pass.

- Tests: E2E paper trade on both markets, restart recovery, no duplicates, Break
  dispositions, close-only Manual, no entries in Break, multi-asset deposit/withdraw,
  duration, TDS warning.
- Exit: a complete paper trade cycle and Break flow verified in the UI for both markets.

### M7 — Edge Score, promotion, allocation, idle regime

- Metrics, score, rank, states, allocation, idle activation/exit, audit.

**Status: COMPLETE (2026-11-16).** Evidence in
[09-IMPLEMENTATION-LOG.md](09-IMPLEMENTATION-LOG.md):
119 backtest cells scored and gated; 0 paper cells; 0 promotions; both wallets idle; single
trade cannot promote; caps and 3-day idle exit covered by tests; Edge tab and global banner
live.

- Tests: worked example, single-trade immunity, hysteresis, caps, idle, reasons.
- Exit: Edge Scorecard displays all cells; promotion/demotion history is auditable.

### M8 — Risk engine and gated live execution

- Hard limits, pre-trade checks, live broker, brackets/protection, reconciliation, kill
  switch, live arming.

**Status: COMPLETE (2026-11-16).** Evidence in
[09-IMPLEMENTATION-LOG.md](09-IMPLEMENTATION-LOG.md):
daily-loss halt and drawdown suspension enforced without auto-flatten; manual reset;
pre-trade caps; emergency stop; live gate refuses the read-only key and the disabled env
flag; mock exchange verified submit/fill/protect/close, protection failure and orphan
adoption.

- Tests: every failure matrix row, mock exchange lifecycle, startup reconciliation, risk
  breach (halt, no auto-flatten), tamper, proxy failure, aggressive 10%/30% limits,
  read-only-key refusal, spot live sizing block.
- Exit: paper remains default; live path verified only with mock; real live requires user
  approval and a trading key.

### M9 — Complete dashboard and notifications

- All nine tabs, charts, filters, drawers, status bar, notification centre, SSE, refresh.

**Status: COMPLETE (2026-11-16).** Evidence in
[09-IMPLEMENTATION-LOG.md](09-IMPLEMENTATION-LOG.md):
all nine tabs present; logs/health, trade details, date filters, CSV, market candlesticks,
wallet P&L curve, portfolio card, and in-app + macOS notifications verified live.

- Tests: E2E UI, no placeholders, every feature mapped, responsive, notifications.
- Exit: every tab has verified working functionality; feature register updated.

### M10 — Backups, restore, operations

- Snapshot/integrity/retention/manifest, GitHub code backup, macOS/webhook notifications,
  setup/recovery docs, restore drill.

**Status: COMPLETE (2026-11-16).** Evidence in
[09-IMPLEMENTATION-LOG.md](09-IMPLEMENTATION-LOG.md):
real 233 MB snapshot in `TradingBackups/HouseFly/`, integrity/hash verified, restore
drill passed, retention and failure alerts tested, GitHub status reported, CLI and Settings
actions available.

- Tests: backup/restore to temp DB, failure alert, retention, no secrets in backup.
- Exit: restore drill passes; backup path verified in `TradingBackups/HouseFly/`.

### M11 — Full acceptance

- Full paper trading day, crash/restart, network loss, risk breach, Break, Power OFF/ON,
  backup restore, notification delivery, API Explorer, date filters, exports.

**Status: COMPLETE (2026-11-16).** Evidence in
[09-IMPLEMENTATION-LOG.md](09-IMPLEMENTATION-LOG.md):
acceptance test covers paper day, breach, Break, backup/drill and crash recovery; real
`kill -9` left the process stopped (no auto-restart), PowerStation start recovered a position and resumed background work with AutoTrader OFF; stale quotes rejected;
placeholder audit clean; feature register has no Planned or Implemented rows (F64 was later
upgraded to Verified once the funding unit was proven).

- Exit: acceptance checklist below signed; final delivery package complete.

---

## 4. Acceptance checklist

- Ticked at M11 acceptance (2026-11-16) and re-checked after the funding/universe follow-up. Documented caveats: live orders are unavailable with the read-only key and were verified only against a mock exchange; spot TDS is not modelled; Google Drive sync is external. Funding is now included (percent per interval).

- [x] App starts via PowerStation at `http://127.0.0.1:5001`; stop removes all processes.
- [x] Starting the process starts data/strategy workers; AutoTrader only controls new entries.
- [x] No in-app Engine/Power button exists; only PowerStation starts or stops the app.
- [x] AutoTrader ON/OFF is explicit in the header badge, action button, Trades chip,
      Overview and status bar.
- [x] Trades tab shows running positions and closed history simultaneously, with working
      date-range filtering and CSV export.
- [x] When no trade exists, the Running table states the specific reason (Engine, Break,
      AutoTrader, last evaluation and latest rejection).
- [x] A prominent Today / All-time / Open-now P&L strip covers every closed trade book
      (strategy + manual) in USD perps and INR spot, with no FX conversion.
- [x] Break blocks new entries and requires an action for every open position.
- [x] Continue Managing keeps SL/TP/exit rules active; Exit Now verifies close; Manual is
      close-only and clearly labelled.
- [x] Paper mode fully functional with a read-only key; live mode refused by default.
- [x] Live arming requires flag + trading key + typed confirmation; live spot is blocked
      until fractional sizing is verified.
- [x] All 15 strategies evaluate; every decision has a regime, confidence and reason.
- [x] Perps and spot are both supported; spot is long-only and labelled.
- [x] Multi-asset paper wallet tracks USD perps, INR spot and coin balances; no hidden FX.
- [x] Aggressive hard limits are enforced (10% daily, 30% max DD, 2% risk/trade, 10x);
      breaches halt and suspend but never auto-flatten.
- [x] Edge Score uses net P&L, win rate, PF, avg win/loss, expectancy, DD, consistency, N.
- [x] Single trade cannot promote/demote; 3 consecutive evaluations required.
- [x] Edge cells are keyed by strategy × regime × market type; perp and spot never share
      a score, gate result or allocation.
- [x] Allocation respects all caps; idle regime activates per wallet when no cell qualifies;
      caps, ramp and reason are rendered, and idle-regime history is visible.
- [x] Universe scoring includes measured per-symbol backtest profitability in addition to
      liquidity, volume, spread, fees, volatility, funding and history.
- [x] Optimizer scans a 72-combination grid per strategy: execution overlay plus declared
      entry parameters; selection is IS-only, validation is reported, and nothing auto-promotes.
- [x] Only PowerStation can start or stop the app process (`RunAtLoad=false`,
      `KeepAlive=false`); nothing restarts it automatically, and the in-app Engine only
      starts/stops background work.
- [x] Backtest includes fees, funding, spread, slippage, delay, partial fills, leverage,
      liquidation; OOS and walk-forward separated; diagnostics stored; FUNDING/MARK/OI
      history used; TDS warning shown.
- [x] No strategy is live without the minimum evidence gates.
- [x] Order lifecycle handles ack/reject/partial/cancel/timeout/unknown; reconciliation
      prevents duplicates; restart recovery verified.
- [x] Risk limits are hard, hash-verified, and cannot be changed by the engine.
- [x] Dashboard has all nine tabs; every feature is visible; no hidden functionality.
- [x] Running/closed tables show market type, MFE/MAE, ROI, invested, duration, fees,
      funding (perps), TDS warning (spot), net P&L.
- [x] Edge Scorecard shows trades/wins/losses/win%/PF/expectancy/DD etc., with perp/spot filter.
- [x] Paper wallet deposit/withdraw works for each asset and is labelled simulation.
- [x] API Explorer lists all 50 operations; GETs fetch/display; mutations display only;
      FUNDING/MARK/OI history variants are available.
- [x] trueIP proxy is used for REST/WS; egress IP is shown; failure halts entries.
- [x] Logs/errors/health/status bar are live and accurate.
- [x] Notifications deliver for all required events; failures are recorded.
- [x] Date filters and duration work for current and past orders.
- [x] Backups run, verify, retain, and restore; code is on the private GitHub repo.
- [x] No placeholder data, mock production feature, or unapproved simplification.
- [x] Feature register has no “Planned”/“Implemented” item left unverified without a
      documented Blocked reason.

---

## 5. Feature completion register rules

Statuses:

- **Planned** — designed, not built.
- **Implemented** — code exists, not proven.
- **Tested** — automated tests pass.
- **Verified working** — tested + manually exercised end-to-end.
- **Blocked** — exact technical/credential reason documented; alternative proposed.

Rules:

- A UI-only feature is at most **Implemented**.
- A feature that depends on a permission/key not yet provided is **Blocked** with the exact
  error and what is needed.
- A feature cannot move to **Verified** without an entry in the test log (date, command,
  result, evidence path).
- No feature is deleted from the register; it is marked Blocked or Retired with a reason.
- The register is updated at the end of every milestone, not at the end of the project.

---

## 6. Initial feature register

All rows started **Planned**. Statuses are updated only with evidence (test output, manual
verification) at each milestone; M1 is reflected below.

| ID | Feature | Module | UI | Status | Notes |
|----|---------|--------|----|--------|-------|
| F01 | Local server on 5001, 127.0.0.1 only | server | shell | Verified | M1 |
| F02 | PowerStation launchd integration | launchd/scripts | Settings | Verified | M1: start/stop tested |
| F03 | Engine follows process lifecycle (no in-app button) | engine/power | — | Verified | PowerStation-only on/off |
| F04 | AutoTrader start/stop | engine/autotrader | header | Verified | M6 paper entries |
| F05 | Paper/Live toggle + live arming | execution | header/Settings | Verified | M8; live refused |
| F06 | Take Break + dispositions | engine/break | modal | Verified | M6 exit/manual |
| F07 | Emergency stop | risk/kill-switch | header | Verified | M8 STOP/FLATTEN |
| F08 | Delta REST signed client | delta/rest | — | Verified | M2 openssl vector |
| F09 | Rate limiter/429/retry/circuit | delta/rest | health | Verified | M2 quota seed + reserve |
| F10 | Clock skew check | delta/clock | health | Verified | M2 best-of-5 |
| F11 | Public WS + reconnect | delta/ws-public | health | Verified | M2 ticker stream |
| F12 | Private WS + fallback | delta/ws-private | health | Verified | M2 key-auth + 4 channels |
| F13 | Full 50-operation API inventory | delta/endpoints | Explorer | Verified | M2 swagger generated |
| F14 | API Explorer GET fetch/display | api/explorer | Explorer | Verified | M2 live signed GET |
| F15 | Mutating endpoint display-only | api/explorer | Explorer | Verified | M2 server refuses non-GET |
| F16 | Products/tickers/candles sync | market | Market | Verified | M3: 540k candles |
| F17 | Dynamic universe | market/universe | Market | Verified | M3: reasons per gate |
| F18 | Indicators | market/indicators | — | Verified | M3 unit tests |
| F19 | 5-regime classifier + confidence | engine/regime | Strategies | Verified | M3 per closed 1h bar |
| F20 | 15 strategy implementations | strategies | Strategies | Verified | M4 |
| F21 | Signal/decision log incl. no-trade | engine/decision | Strategies | Verified | M4 reasons+conflicts |
| F22 | Backtest engine + cost model | backtest | Backtest report | Verified | M5 63k trades |
| F23 | Walk-forward + OOS | backtest/walkforward | Backtest report | Verified | M5 folds+purge |
| F24 | Optimizer + overfitting penalties | backtest/optimizer | Backtest report | Verified | 72-combo grid incl. entry params, adj p |
| F25 | Diagnostics report | backtest/diagnostics | Reports | Verified | M5 MD+JSON |
| F26 | Strategy version preservation | learning/versions | Strategies | Verified | M5 cells store version+params |
| F27 | Paper broker + wallet | execution/paper | Wallet/Trades | Verified | M6 perps+spot |
| F28 | Paper deposit/withdraw | paper wallet | Wallet | Verified | M6 ledger |
| F29 | Order lifecycle + idempotency | execution/order-manager | Trades drawer | Verified | M6 paper + M8 mock live |
| F30 | Protective brackets/stops | execution/protective | Trades drawer | Verified | M6 paper + M8 mock bracket |
| F31 | Reconciliation + restart recovery | execution/reconciler | Health | Verified | M6 paper restart; live M8 |
| F32 | Live broker gate | execution/live | Settings | Verified | M8 mock lifecycle |
| F33 | Risk-limit file + hash/SAFE MODE | risk/limits | Settings | Verified | M1 hash, M8 enforcement |
| F34 | Pre-trade checks + sizing | risk | Trades drawer | Verified | M8 caps+halt |
| F35 | Daily loss/drawdown enforcement | risk | Overview | Verified | M8 no auto-flatten |
| F36 | Edge Score formula | learning/edge | Edge | Verified | M7 worked example |
| F37 | Promotion/demotion/rank | learning/ranker | Edge/Strategies | Verified | M7 streaks+rank |
| F38 | Capital allocation | learning/allocator | Edge | Verified | M7 caps+idle |
| F39 | Idle Capital Regime | learning/idle | Overview/Edge | Verified | M7 active both wallets |
| F40 | MFE/MAE/ROI/invested/duration | learning/journal | Trades | Verified | M6/M9 drawer |
| F41 | Overview cards/charts | web | Overview | Verified | M9 portfolio card |
| F42 | Running Trades table/drawer | web | Running | Verified | M9 details drawer |
| F43 | Trade History filters/export | web | History | Verified | M9 date+CSV |
| F44 | Strategies & Regimes tab | web | Strategies | Verified | M4-M7 complete |
| F45 | Edge Scorecard tab | web | Edge | Verified | M7 |
| F46 | Paper Wallet tab | web | Wallet | Verified | M6 |
| F47 | Market & API Explorer tab | web | Market/API | Verified | M9 chart |
| F48 | Logs & System Health tab | web | Logs | Verified | M9 |
| F49 | Settings & Risk tab | web | Settings | Verified | M8/M10 |
| F50 | Status bar + refresh | web | global | Verified | M1 |
| F51 | Notifications (in-app/macOS/webhook) | notify | global | Verified | M9 macOS+in-app |
| F52 | Structured logs + error reporting | logger | Logs | Verified | M1 redaction/rotation |
| F53 | DB schema/retention/vacuum | db | Health | Verified | M11 vacuum task |
| F54 | SQLite backups + manifest + retention | backup | Settings | Verified | M10 233MB snapshot |
| F55 | GitHub code backup | backup/github | Settings | Verified | M10 status + pushed repo |
| F56 | Restore drill | scripts/backup | Settings | Verified | M10 passed |
| F57 | Logo/favicon/apple icon | web/assets | global | Verified | M1 |
| F58 | Setup/ops/recovery docs | docs | — | Verified | docs/06 updated |
| F59 | E2E acceptance suite | test | — | Verified | M11 acceptance test |
| F60 | No placeholder/mock production audit | all | — | Verified | npm run audit |
| F61 | Spot trading (long-only, INR) | execution/market | Market/Trades | Verified | M6 paper cycle |
| F62 | Multi-asset paper wallet | execution/paper | Wallet | Verified | M6 USD/INR/coins |
| F63 | trueIP HTTP proxy for REST/WS | delta/proxy | Health/Settings | Verified | M2 WS upgrade + egress match |
| F64 | Funding-aware backtests | backtest/execution | Backtest report/Trades | Verified | unit proven (percent/interval); charged in backtests and paper |
| F65 | Spot TDS warning (not modelled) | web/reports | Wallet/Diagnostics | Verified | M6 wallet warning |
| F66 | Aggressive risk profile + no auto-flatten | risk | Settings/Overview | Verified | M8 enforcement |
| F67 | Manual paper order (close-only, audited) | execution/paper | Trades | Verified | M6; excluded from Edge Score |
| F68 | Universe profitability component | market/universe | Market | Verified | latest backtest expectancy per symbol |
| F69 | PowerStation-only process control | launchd/scripts | — | Verified | KeepAlive=false: `kill -9` stays stopped; only PowerStation starts it |
| F70 | Engine vs process control split | web/api | global | Verified | Engine controls background work only |
| F71 | Entry-parameter optimizer | backtest/optimizer | Backtest report | Verified | 72-combo grid; ctx.params; OOS validation |
| F72 | Running + history trades visible together | web/trades | Trades | Verified | two tables, date range, CSV |
| F73 | Explicit AutoTrader ON/OFF status | web/header | global | Verified | badge + action button + chips |
| F74 | Today / all-time P&L strip | execution/web | global | Verified | realized + open, perps USD, spot INR |
| F75 | Specific no-trade explanation | web/trades | Trades | Verified | Engine/Break/AutoTrader/last decision |
| F76 | Wider liquid universe | market/universe | Market | Verified | 27 perps + 4 spot eligible, 13 watch |
| F77 | Configurable backfill breadth | market/sync | Market | Verified | top 30/60/100/150 perps |
| F78 | Universe qualification audit | scripts/audit-universe | Market | Verified | gates, watch tier, rank, freshness |
| F79 | AutoTrader universe eligibility | engine/autotrader | Trades | Verified | gated/watch signals cannot enter |
| F80 | Live dashboard refresh | web | global | Verified | active view every 5s, input-safe |
| F81 | AutoTrader user-intent persistence | engine/autotrader | global | Verified | survives boot/Break/power/risk |
