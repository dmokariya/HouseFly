# 09 — Implementation Log

Running record of what was actually built, how it was verified, and any deviation from the
plan. The feature register in [07-TESTING-MILESTONES.md](07-TESTING-MILESTONES.md) is
updated at the same time.

---

## M1 — Foundation (2026-11-16)

**Status:** complete. Dashboard-only; no exchange connection, no strategies, no orders.

### Built

| Area | Files | What it does |
|------|-------|--------------|
| Server | `src/server.js`, `src/api/routes.js`, `src/api/static.js` | HTTP on `127.0.0.1:5001`, loopback/Host/Origin guards, CSP, static assets, JSON API (`/api/status`, `/api/power`, `/api/refresh`, `/api/audit`, `/api/health`) |
| Startup | `src/bootstrap.js` | config → logger → DB → migrations → integrity → risk hash → repositories → scheduler → engine ON (SAFE MODE stays off) |
| Config | `src/config.js`, `config/app.json`, `config/risk-limits.json`, `config/risk-limits.approved.json` | validation, `.env` reader, sha256 approval check |
| Engine | `src/engine/power.js`, `src/engine/scheduler.js` | background-work state machine; follows the process lifecycle (no in-app button). AutoTrader still starts OFF |
| Health | `src/engine/health.js` | real samples: memory, DB size/counts, scheduler, power, risk hash, uptime |
| DB | `src/db/*`, `src/db/migrations/001_init.sql` | better-sqlite3, WAL, numbered migrations with hashes, app_state/settings/audit/system_health/events/positions |
| Audit | `src/db/repositories/audit.js` | append-only hash chain; `verifyChain()` |
| Logs | `src/logger.js` | JSON lines, daily/20 MB rotation, 90-day retention, secret + URL-credential redaction |
| UI | `web/*` | branded shell, real status cards, Power/Refresh, status bar, audit view, positions acknowledgement dialog, IST clock |
| Ops | `launchd/com.housefly.server.plist`, `scripts/install-launchd.sh`, `scripts/approve-risk-limits.js` | launchd agent installed; PowerStation entry `housefly` on 5001; human-only risk approval |
| Tests | `test/unit/*`, `test/integration/*` | 21 tests |

### Verification evidence

- `npm test` → **21 passed, 0 failed**.
- Manual: dashboard renders live values; POWER ON starts the two scheduled tasks and records
  a health sample; POWER OFF stops them; audit shows `power_on` / `power_off`.
- PowerStation: `POST /api/apps/housefly/stop` → port free; `start` → dashboard reachable,
  Power OFF after reboot, risk hash verified, audit history preserved.
- SAFE MODE: appending one byte to `config/risk-limits.json` produces
  `risk_hash_mismatch`, forces Power OFF and rejects Power ON with `SAFE_MODE` (`409`).
- Restart: migrations stay at 1, no duplicate schema; background work resumes and AutoTrader
  restores the user's last choice. Break and risk events no longer flip the toggle.
- Headless screenshot captured at `/tmp/housefly-m1.png` for visual review.

### Decisions taken during implementation

- **Background work follows the process lifecycle.** PowerStation is the only on/off
  control. A restart resumes data/strategy work but never resumes AutoTrader, so no new
  entries occur silently.
- **Allocation means notional exposure** (≤90% of wallet equity), per the approved text;
  the 10× leverage cap remains a per-position ceiling (see the clarification in the chat).
- **`.env` is optional at M1.** Missing keys are reported as `not configured`; paper mode
  needs only public data, which arrives in M2.
- **PowerStation entry added** to `apps.json` (approved). PowerStation was restarted once
  so it could load the new definition; other apps were untouched.
- **`better-sqlite3`** installed cleanly (prebuilt, SQLite 3.53.2).

### Known limits at M1

- "Engine" status is the scheduler/heartbeat, not a trading engine yet.
- Live wallet, market data, AutoTrader, Break and Paper/Live toggle are not implemented;
  their buttons/controls do not exist rather than showing fake values.
- API Explorer, notifications and backups arrive in later milestones.

---

## M2 — connectivity and API Explorer (2026-11-16)

**Status:** complete. All transports verified live; Explorer ships in this milestone.

Credentials were added to `.env` (mode `600`, gitignored) and the app was restarted through
PowerStation. `.env` values are never logged or sent to the browser; `/api/status` exposes
booleans only.

### Verified against live Delta India through trueIP

| Probe | Result |
|-------|--------|
| Proxy egress IP | `2600:3c16:e001:3d::372` (IPv6, Mumbai proxy) |
| `GET /v2/products` (public) | 200, rows returned |
| `GET /v2/tickers/BTCUSD` (public) | 200, mark price returned |
| `GET /v2/wallet/balances` (signed) | **200, 7 assets** |
| `GET /v2/positions/margined` (signed) | **200, 0 positions** |
| Clock skew (from `Date` header) | ≈ −0.7 s (second-precision header; within tolerance) |

This resolves the documented permission ambiguity: the read-only key **can** read wallet
balances and positions. Live ordering remains blocked by permission, `DELTA_LIVE_TRADING_ENABLED=false`
and the arming step.

### Built in this pre-check

- `src/delta/proxy.js` — undici `ProxyAgent` for all Delta traffic.
- `src/delta/rest.js` — purpose-built signed client: HMAC-SHA256 over
  `method + timestamp + path + query + body`, exact-body signing, GET-only retries,
  clock-skew capture, mapped `DeltaApiError`, per-endpoint weights.
- `scripts/verify-delta.js` — read-only connectivity probe; never prints secrets.
- Unit test with an independent openssl vector for the signature concatenation order.

### M2 completion (same day)

| Area | Verified behaviour |
|------|--------------------|
| Public WebSocket | Connects through trueIP; `ticker` channel accepted; `v2/ticker` is rejected on the public endpoint ("subscription forbidden on this invalid channel"). Compact ticker payloads parsed (`d[].s`, `m`, `ohlc`). |
| Private WebSocket | `key-auth` succeeds with the read-only key; `orders`, `positions`, `user_trades`, `margins` all accepted; position/order snapshots arrive. |
| Heartbeat | `enable_heartbeat` sent on open; server heartbeat every 30 s; watchdog reconnects after 40 s of silence. |
| Reconnect | Bounded exponential backoff (1–30 s), no tight loop. |
| Clock | Date headers can be stale on cached responses, so the guard keeps the sample closest to zero over the last five and only blocks after three samples. Live skew ≈ 0–1.4 s. |
| Rate limit | Local ledger seeded from `GET /v2/rate_limits/quota`; weights per endpoint; 429 penalty from `X-RATE-LIMIT-RESET`; reserve for emergency actions. |
| Egress | Every 60 s through the proxy; live IP matches the pinned `DELTA_EXPECTED_EGRESS_IP`. |
| API Explorer | All 50 operations listed; GETs fetch/display through the proxy (signed when required); mutations have no execute path; unknown query params rejected. |

**M2 exit tests:** 40/40 automated tests pass; live signed wallet fetch through Explorer
returns 200 with the read-only key; public and private sockets report `open`; clock and
egress checks pass.

Remaining for later milestones: ticker/candle persistence and the Market tab (M3),
strategies (M4), trading (M6+).

---

## M3 — market data, universe and regimes (2026-11-16)

**Status:** complete for the data layer and Market tab. Spot is correctly gated out; charts
and the full 1-year backfill remain for later milestones.

### Built

| Area | Files | Result |
|------|-------|--------|
| Migration | `002_market.sql`, `003_market_turnover.sql` | products, ticker snapshots, candles, universe scores, regimes, sync state |
| Product sync | `market/products.js`, `market/sync.js` | 1,492 live products stored; 200 crypto perps tradeable; 46 xStock perps excluded; 4 INR spot pairs tradeable |
| Market data | `market/candles.js`, `market/sync.js` | windowed backfill (4,000-row cap), dedupe, gap count; products/tickers every 5 min |
| Spot specifics | `market/sync.js` | spot tickers have empty `quotes`, so L1 comes from `/v2/l2orderbook/{symbol}`; INR turnover = volume × close |
| Universe | `market/universe.js`, `config/universe.json` | weighted score with per-gate reasons, top-30 cap, xStock exclusion, separate spot gates |
| Regimes | `engine/regime.js` | 5 regimes + confidence + recorded inputs, one row per closed 1h bar |
| Indicators | `market/indicators.js` | EMA/SMA/RSI/ATR/ADX/Bollinger/Donchian/VWAP/percentile, unit-tested |
| Market tab | `web/*` | universe filters (all/perp/spot), score/fee/spread/funding/ATR/regime, gated reasons, recent candles, refresh and backfill controls |

### Live verification

- Backfill: **34 symbols × 90 days** → 540,309 candles; funding/mark/OI history stored with
  `FUNDING:`/`MARK:`/`OI:` prefixes.
- Universe: 204 rows (200 perps + 4 spot); initially 11 perps eligible with strict gates,
  later widened to **35 perps + 4 spot** (see the liquidity follow-up).
- Regimes: 11 eligible instruments classified; history written per closed bar.
- Spot: all four INR pairs stay **gated** (turnover ₹0.28–1.24M/day, spread ≈50 bps,
  thin books). This matches the plan: spot is long-only, 0.1% fees, and most spot cells
  should remain in shadow rather than be forced eligible.
- xStock: `AAPLXUSD` and `TSLAXUSD` are stored but `tradeable=0`.

### Verified limitations (recorded, not hidden)

1. **Funding units — resolved 2026-11-16.** The earlier mismatch was a unit error:
   ticker `fr=0.01` with `annualized_funding=10.95` proves the value is **percent per
   funding interval** (0.01% × 3 × 365 = 10.95). `FUNDING:` candles use the same percent
   unit. Funding is now charged in backtests and paper positions; see the M11 follow-up.
2. **`oi_value` is not USD notional.** Live ticker `oi_value` equals `oi`; the M3 check
   `oi × mark / oi_value ≈ 64,778`. OI is stored and displayed as contracts; notional is
   computed as `oi × mark` when needed.
3. **Full 1-year backfill is not run yet.** The on-demand job supports it; run it before M5
   so walk-forward has a full year.
4. **Charts are not built yet.** The Market tab shows live data, candles and regimes; the
   candlestick chart is part of the M9 dashboard completion.

**M3 exit tests:** 61/61 automated tests pass (indicators, regime boundaries, universe
gates/reasons, candle pagination/dedupe, product normalisation, market API validation);
live Market tab renders with real data and resumes after restart.

---

## M4 — strategy framework and 15 strategies (2026-11-16)

**Status:** complete. All 15 strategies evaluate in shadow; no order path exists yet.

### Built

| Area | Files | Result |
|------|-------|--------|
| Contract | `strategies/base.js`, `strategies/lib.js` | pure `evaluate(ctx)`, validated signal levels, timeframe aggregation, wick/VWAP/z-score helpers |
| Registry | `strategies/registry.js` | 15 unique strategies validated at boot; ids S01–S15 |
| Strategies | `strategies/s01…s15` | EMA trend, Donchian, HTF pullback, Keltner, squeeze, ORB, failed breakout, liquidity sweep, RSI-2, Bollinger reversion, VWAP z, cross-sectional momentum/reversal, funding fade, prior-day fade |
| Decision rules | `engine/decision.js` | regime gate, market-type gate, spot long-only skip, invalid levels, duplicate detection, conflict detection |
| Runner | `engine/strategy-runner.js` | builds 15m/1h/4h/1d context, funding series and cross-section; writes signals/decisions; runs every 5 min while Power ON |
| Storage | migration `004_strategies.sql`, `repositories/strategies.js` | strategy registry, shadow signals with unique per-bar index, decisions |
| UI | Strategies tab | shadow status, signal feed, rejection/conflict feed, run button, last-run metrics |

### Live verification

- First run: **34 symbols × 15 strategies = 510 evaluations**, **9 shadow signals**, 12
  rejected setups, 2 conflict signals, 0 errors, 552 ms.
- Second run on the same bar: 9 duplicates ignored, 0 new signals — duplicate prevention works.
- Rejections are explanatory: `regime_not_allowed`, `SKIPPED_SPOT_LONG_ONLY` (ETH_INR),
  `market_type_not_allowed`.
- Conflict example: AAVEUSD had S09 short and S07 long on the same bar; both signals are
  stored as `shadow_conflict` and a conflict decision is logged. No side is silently chosen.
- Eligible flags are stored per signal so M7 can separate watch-universe evidence from
  eligible evidence.

### Notes and limits

- S12/S13 only evaluate inside their rebalance windows (Monday 00:00 UTC / 00:00 UTC), so
  they legitimately produce `not_rebalance_window` most of the time.
- S14 uses the z-score of funding, which is unit-free, so its direction does not depend on
  the unresolved funding unit; **funding cost remains excluded** from all P&L and scoring.
- Signals are shadow-only: no broker, wallet, order or risk-engine write occurs in M4.
- Parameter ranges and version preservation are still M5 concerns; this milestone freezes
  version `1.0.0` logic for each strategy.

**M4 exit tests:** 70/70 automated tests pass (registry, determinism, signal shape,
targeted setups, decision gates, spot long-only, conflicts, runner over seeded candles);
all 15 evaluated live with zero errors.

---

## M5 — backtest, walk-forward, optimizer and diagnostics (2026-11-16)

**Status:** complete. Full-year validation run stored; zero cells qualify, and the report
explains exactly why. No strategy is promoted by a backtest.

### Built

| Area | Files | Result |
|------|-------|--------|
| Costs/fills | `backtest/costs.js` | spread + slippage + fees per fill; liquidation price; funding flagged excluded |
| Engine | `backtest/engine.js` | next-bar entry, stop-first, latency, partial fills, liquidation buffer, trailing exits, MFE/MAE, full cost split |
| Metrics | `backtest/metrics.js` | PF, expectancy, LCB, DD, consistency, friction multiple, Sharpe/Sortino, stop/quick-stop rates, IS/OOS folds with 1-day purge |
| Optimizer | `backtest/optimizer.js`, `config/strategies.json` | 27-combination execution grid, complexity penalty, multiple-testing-adjusted p-value, validation stability |
| Orchestration | `backtest/run.js`, `worker.js`, `service.js` | worker-thread run, progress, persisted cells/trades, Markdown + JSON reports |
| Storage | migrations 005/006, `repositories/backtest.js` | runs, per-cell results (with strategy version + params), trade journal |
| UI | Strategies → Backtests | run controls, progress, run list, cell verdicts, full report viewer |

### Full-year run (run #2)

- 365 days · **16 symbols** (12 perps + 4 INR spot) · 15 strategies
- **63,485 trades**, **119 cells**, **0 live-eligible**
- Gate failures: friction multiple <3 in **all 119 cells**; LCB ≤0 in 117; plus sample,
  consistency and stability failures
- Signal rejections: 40,838 spot shorts (long-only), 21,488 liquidation-buffer, 1,239 gap
  through stop, 0 errors
- Walk-forward: 30-day OOS segments with 1-day purge; stability recorded per cell
- Optimizer: 27-combination grid on BTC/ETH for S01/S02/S14 — **none recommended**.
  S02 looked positive in-sample (+6.52/trade) but validation was −5.19/trade, stability 0,
  adjusted p = 1.0. The overfitting control worked as intended.
- Report files: `data/reports/backtest-2.md` and `.json`; DB rows preserved. Run #1 is kept
  as an earlier version.

### Interpretation

The strategies are pre-registered and not tuned on this data. After fees, spread, slippage
and conservative execution, **no cell clears the 3× friction gate**, so paper promotion is
correctly blocked. This is the expected outcome of an honest cost model, not an error. The
next step is not to loosen gates but to keep collecting paper/forward evidence and improve
strategy selectivity.

### Limits (explicit)

- Funding is included in backtests and paper positions at each product interval
  (percent per interval). `annualized_funding` is a maximum-allowed field, not the rate.
- Spot TDS not modelled; spot cells are pre-TDS.
- Current product list/universe used → survivorship bias; gates are conservative.
- Strategy source/version stays 1.0.0; the optimizer scans the execution overlay plus each
  strategy's declared entry parameters, stores the best set as evidence and never
  auto-promotes.
- Full integrity check moved to the backup path; boot uses `quick_check` (startup ~9 s on a
  218 MB DB).

**M5 exit tests:** 84/84 automated tests pass (fills, liquidation, stop-first, partial fills,
metrics, folds, gates, optimizer penalties, worker-driven report); live run stored with
Markdown and JSON reports.

---

## M6 — paper broker, multi-asset wallet, trades and Break (2026-11-16)

**Status:** complete for paper trading. No live order path exists.

### Built

| Area | Files | Result |
|------|-------|--------|
| Wallet | migration 007, `repositories/wallet.js` | USD perps margin, INR spot cash, coin balances, ledger, deposit/withdraw |
| Broker | `execution/paper-broker.js` | atomic order/fill/position/wallet transactions; fees, spread, slippage, partial depth fills, liquidation price |
| Prices | `execution/quotes.js`, public socket updates | WS ticker cache with DB snapshot fallback; dynamic subscriptions for positions |
| Execution | `execution/service.js` | risk sizing, notional caps, MFE/MAE, stop/target/time exits, manual close-only |
| AutoTrader | `engine/autotrader.js` | entries only; blocked by Power OFF and Break; one position per strategy/symbol; max 3/run, 12 concurrent |
| Break | `engine/break.js` | disposition for every position (Exit Now / Continue / Manual), close-only Manual, resume guard |
| Orders | `repositories/orders.js` | client IDs, fills, unique signal idempotency |
| UI | Trades + Wallet tabs, header controls, Break modal | running/closed trades, wallet cards, ledger, deposit/withdraw, manual paper order, Break actions |

### Live verification

- **Perp cycle:** manual paper long BTCUSD, notional $1,000, margin $333.37 at 3×; closed by
  Break → Exit Now with net −$1.90.
- **Spot cycle:** manual paper long BTC_INR ₹5,000 → 0.000742 BTC; closed manually with net
  −₹44.45 (spread ≈50 bps + 0.1% fees).
- **Wallet:** USD $9,998.10 available; INR ₹99,955.55; coin balance returns to 0 after close.
- **Restart recovery:** both positions survived a process restart; Power booted OFF; Power ON
  resumed management.
- **Power OFF guard:** HTTP 409 `POSITIONS_OPEN` with two open positions; acknowledgement
  path works.
- **Break:** Exit Now closed the perp; Manual left the spot position open but stopped
  automated exits; Resume returned 409 `MANUAL_POSITIONS_OPEN` until it was closed.
- **AutoTrader:** starts only with Power ON and no Break; entry loop and duplicate
  prevention covered by automated tests.

### Manual orders (addition, labelled)

A **manual paper order** control was added for discretionary paper testing and to verify the
full cycle while strategy signals were quiet. Manual positions are **close-only**, audited,
and excluded from strategy Edge Scores. They use the same broker, risk caps and wallet
accounting; they are not live orders.

### Limits

- Paper fills use WS ticker/snapshot mid with configured spread/slippage; full L2 impact is
  approximated by depth caps, not replayed tick by tick.
- Funding is included in backtests and paper positions (percent per interval, unit proven);
  spot TDS is not modelled and is warned in the wallet.
- No exchange-side protective orders exist in paper mode; the local position manager is the
  only exit path while Power is ON.
- Live arming, live broker, daily-loss/drawdown enforcement and exchange reconciliation are
  M8 scope.

**M6 exit tests:** 94/94 automated tests pass; paper trade cycles completed for perps and
spot in the UI; Break dispositions, close-only Manual, wallet ledger, restart recovery and
Power guards verified.

---

## M7 — Edge Score, rank, allocation and Idle Capital (2026-11-16)

**Status:** complete. Scores, gates, streaks, promotion rules, allocation caps and the idle
regime are implemented and shown in the dashboard. No live allocation exists yet.

### Built

| Area | Files | Result |
|------|-------|--------|
| Score | `learning/edge.js` | documented formula: sigmoid(LCB/friction), geometric quality, N/(N+30), score 0–100 |
| Gates | `learning/edge.js` | paper evidence, 100 trades, 28 days, E>0, LCB>0, friction ≥3, PF ≥1.2, DD ≤20%, consistency, stability, regime |
| Streaks | `learning/edge.js`, `repositories/edge.js` | one update per IST day; 3 consecutive passes to promote; 3 failures to demote |
| Rank | `learning/edge-service.js` | percentile within the same market type; top-50% condition for promotion |
| Allocation | `learning/edge.js` | Edge-weighted budgets, 90% total cap, 20% per strategy, idle when nothing qualifies |
| Idle regime | `learning/edge-service.js` | per wallet; 3 eligible daily evaluations to exit; 25/50/75% ramp after idle |
| Persistence | migration 008, `repositories/edge.js` | score history, streaks, promotions, allocations, idle records |
| UI | Edge tab, global banner | scorecard, filters, source badge, gates, allocations, promotions, “Evaluate now”, idle banner |

### Live verification

- **119 backtest cells scored** from run #2; scores range 9.5–39.2.
- Every cell is gated: `source_not_paper` plus friction/LCB/expectancy/sample failures.
  Backtest cells can never promote.
- **0 paper cells**, **0 allocations**, **0 promotions**; both wallets are **IDLE**.
- The global banner and Edge tab show: “IDLE CAPITAL — live allocation is 0% … paper
  evidence continues.”
- A synthetic single paper trade is scored (N=1) but stays `shadow` with
  `insufficient_paper_trades`; no promotion is recorded.
- Unit tests cover the documented worked example (score ≈54.65), gate reasons, daily streak
  behaviour, 3-day promotion, single-trade blocking, and allocation caps.

### Rules now enforced

- A backtest can inform a score but cannot authorise paper/live promotion.
- No single trade can change state: promotion needs 100 paper trades, 28 days, all gates,
  top-50% rank and 3 consecutive daily passes.
- Allocation never exceeds 90% of a wallet or 20% per strategy; no eligible cell means 0%
  and Idle Capital.
- Idle exit needs 3 consecutive eligible daily evaluations and starts at reduced size.
- Manual paper trades (`strategy_id = null`) are excluded from Edge evidence.

### Limits

- Live arming and the live broker are M8; `live_candidate` cannot place real orders yet.
- Paper evidence is currently empty because no strategy signal has fired since AutoTrader
  was enabled; the UI states this rather than inventing numbers.
- Funding cost remains excluded; cells that depend on funding cannot pass until settled.

**M7 exit tests:** 100/100 automated tests pass; scores/gates/rank/allocation/idle verified;
single-trade promotion blocked; caps enforced; idle per wallet active and audited.

---

## M8 — risk engine and gated live execution (2026-11-16)

**Status:** complete for paper enforcement and gated live plumbing. Live remains closed by
the read-only key and `DELTA_LIVE_TRADING_ENABLED=false`.

### Built

| Area | Files | Result |
|------|-------|--------|
| Risk state | migration 009, `repositories/risk.js` | daily baseline (IST), high-water mark, halted/suspended, breach and reset audit |
| Risk engine | `risk/engine.js` | daily-loss halt, max-drawdown suspension, manual reset, pre-trade caps, emergency stop |
| Pre-trade | `execution/service.js` + risk | position notional, total allocation, concurrent positions, daily trades, spread (live), live allocation/eligibility |
| Live gate | `risk/live-gate.js` | env flag + trading-capability probe + typed arming + spot-verification blocker |
| Live broker | `execution/live-broker.js` | client-order IDs, fill polling, protective stop, protection-failure close, orphan reconciliation |
| Mode | routes + Settings | paper default; live switch refused unless armed and no positions |
| UI | Settings tab | risk cards, reset, emergency stop, live gate, arm/disarm, reconcile, mode, breaches |

### Live verification (read-only key)

- Risk status: USD $9,998.10 and INR ₹99,955.55; daily 0.00%, drawdown 0.00%.
- `POST /api/live/arm` → **409 `ENV_FLAG_OFF`** (env flag false; no probe sent).
- `POST /api/mode {live}` → **409 `LIVE_NOT_ARMED`** with blockers.
- Emergency Stop `STOP` → both wallets halted with `emergency_stop`; a manual paper order was
  then blocked with `daily_loss_or_halt`. Reset (`RESET`) restored trading.
- No auto-flatten on daily loss/drawdown; flatten only with `FLATTEN`.

### Mock-exchange verification

- Live broker submitted → filled → placed a reduce-only stop → closed; net P&L computed.
- Protection failure path closed the position and surfaced `protection_failed`.
- Reconciliation adopted an orphan exchange position.
- Trading-capability probe: read-only error → arm refused; validation error → arm allowed;
  spot live remained blocked until explicitly verified.

### Limits

- The real live path has not been exercised against Delta because the configured key is
  read-only. Every live mutation is behind the gate and is mock-tested only.
- Spot live sizing cannot be verified without a trading key; spot live stays blocked.
- Reconciliation is implemented for positions; live balances/fills mirroring and deadman
  handling remain part of the live-readiness checklist.
- Funding cost remains excluded; S14 live is blocked with `funding_cost_unverified`.
  (Later resolved: the unit was proven and both the exclusion and the S14 block were
  removed — see the M11 follow-up.)

**M8 exit tests:** 108/108 automated tests pass; daily loss/DD halts, reset, caps, emergency
stop, live gate refusal, mock order lifecycle, protection failure and orphan adoption
verified.

---

## M9 — dashboard completion and notifications (2026-11-16)

**Status:** complete. All nine planned tabs now exist (Overview, Running Trades, Trade
History, Strategies, Edge, Paper Wallet, Market/Explorer, Logs/Health, Settings/Risk),
plus notifications and charts.

### Built

| Area | Files | Result |
|------|-------|--------|
| Notifications | migration 010, `notify/notifier.js`, routes | in-app centre, macOS Notification Center, optional webhook; delivery status recorded; test button |
| Events | execution, risk, break, edge, live gate, connections | trade entry/exit, risk breaches, emergency stop, Break, promotions, live arm/disarm, API/WS connectivity |
| Logs & Health | `/api/logs`, `/api/logs/files`, Logs tab | level/search filters, health cards, socket/clock/quota/DB/engine state, health sample table |
| Trade details | `/api/positions/:id`, Trades drawer | position facts, linked orders/fills, signal features, MFE/MAE, duration |
| History | `/api/positions` date filters, `/api/trades.csv` | IST date range, CSV export |
| Charts | vendored `lightweight-charts` | market candlesticks with 15m/1h/4h/1d, paper P&L curve (USD perps + INR spot, separate scales, IST labels) |
| Overview | Portfolio card | per-wallet equity, open positions, unrealized P&L, idle state |
| Webhook | Settings | optional URL, masked status, delivery recorded per notification |

### Live verification

- Test notification delivered **in-app and via macOS Notification Center**; unread counter
  appears in the header (2 unread at verification).
- `/api/logs` returned real structured entries; `/api/logs/files` lists the log files.
- `/api/trades.csv` returned the two verified paper trades with header/rows.
- Trade details returned the linked entry order and fills.
- Charts rendered for the Market detail and the Wallet P&L curve; IST labels after
  localization.
- Notifications now fire on paper entries/exits, risk events, Break, promotions, live
  arming and API/WebSocket connectivity problems.

### Limits

- Webhook is optional and was not configured during verification; delivery code is wired
  and reported per notification.
- macOS notifications depend on system permission; failures are recorded, never thrown.
- Logs endpoint reads the two most recent daily files (bounded); full history remains on
  disk with 90-day retention.
- Charts refresh on navigation/action, not via a streaming tick chart.

**M9 exit tests:** 109/109 automated tests pass; notifications, logs, CSV, details, charts
and all tabs verified in the running app.

---

## M10 — backups, restore drill and operations (2026-11-16)

**Status:** complete. Snapshots, manifests, retention, failure alerts and restore drills are
verified against the real database and the approved backup folder.

### Built

| Area | Files | Result |
|------|-------|--------|
| Backup service | `backup/service.js`, migration 011, `repositories/backups.js` | `VACUUM INTO` snapshot, `quick_check`, sha256, manifest, backups row, retention |
| Scheduling | bootstrap | immediate on Power ON, then every 6 hours while Power ON |
| Restore drill | service + API + Settings | copies latest snapshot to a temp file, verifies integrity/counts, deletes it, audits |
| Failure alerts | notifier | backup failure → critical notification; success → informational |
| GitHub status | `backup/github.js` | branch, remote, clean/dirty, last commit, ahead/behind; no auto-push |
| CLI | `scripts/backup-now.js` | `npm run backup-now` |
| UI | Settings | backup path, run/verify/drill buttons, history table, GitHub status, status-bar backup chip |
| Docs | `docs/06` | implemented backup/restore behaviour and retention |

### Live verification

- Backup written to `/Users/dinesh/Documents/TradingBackups/HouseFly/`:
  `housefly-2026-11-16T09-51-17-256Z.db` — **233 MB**, sha256 recorded, integrity **ok**.
- Verify: integrity ok, hash match, **11 migrations**, counts included (positions 2, orders 4,
  signals 16, backtest trades 126,970).
- Restore drill: passed; temporary restored DB had integrity ok and the same position count,
  then was deleted.
- GitHub status: `main`, private remote `dmokariya/HouseFly`, last commit shown, ahead/behind
  reported. No auto-push and no secrets.
- Failure path tested: unwritable target records a failed backup and sends a critical
  notification.
- Retention tested: only the configured number of snapshots remain.

### Limits

- Backups run only while the app is on (Power ON or dashboard process with the scheduler
  running); no separate daemon.
- Google Drive sync is external; HouseFly cannot verify that files left the machine.
- Automatic full restore is deliberately not exposed; recovery is a manual runbook step.
- Each snapshot is ~233 MB; retention 14 uses roughly 3.3 GB.

**M10 exit tests:** 113/113 automated tests pass; real backup/verify/drill succeeded in the
approved folder; retention and failure alerts verified.

---

## M11 — end-to-end acceptance (2026-11-16)

**Status:** complete. v0.1.0 is accepted for paper operation with the documented caveats
below. Power is OFF, mode is PAPER, no positions are open, and the dashboard is available.

### Acceptance coverage

| Scenario | Result |
|----------|--------|
| Full paper day | perp + spot entries, wallet ledger, Break Exit/Manual, close, resume |
| Risk breach | forced daily-loss breach halted entries; manual reset restored trading; no auto-flatten |
| Break | every position dispositioned before entry; Manual blocked Resume until closed |
| Backup / verify / drill | snapshot, hash, integrity, restore drill all passed |
| Crash / restart | DB closed without graceful shutdown; restart recovered the open position, booted Power OFF, no duplicates |
| Stale data | quotes older than the freshness window are rejected (`stale_quote`) |
| Paper with read-only key | fully functional; live remains blocked |
| No placeholders | `npm run audit` finds no TODO/dummy/placeholder markers in `src/` or `web/` |

### Live crash test

- Opened manual paper position #3 (BTCUSD long, $100 notional).
- Killed the process with `kill -9`.
- The process **stayed stopped**; launchd did not restart it (KeepAlive disabled). Only
  PowerStation can start it.
- Started via PowerStation; dashboard returned and booted **Power OFF**.
- **1 open position recovered** with the same side/manual flag; closed after recovery:
  net −$0.12; open positions 0; Engine OFF.
- Notifications unread after the cycle: 4; latest backup present.

### Feature register audit

- No `Planned` rows remain.
- **F64** was upgraded to `Verified` after the funding unit was proven (ticker `fr=0.01`
  with `annualized_funding=10.95` = 0.01% × 3 × 365). Funding is now charged in backtests
  and paper positions. No `Planned` or `Implemented` rows remain.
- Live execution (F32) is `Verified` against a **mock exchange** only; real live orders are
  impossible with the read-only key and `DELTA_LIVE_TRADING_ENABLED=false`.
- Acceptance checklist in `docs/07` is ticked with the caveats recorded there.

### Final state and known limitations

- Paper mode, Power OFF, AutoTrader OFF, both wallets idle; no open positions.
- Funding unit resolved (percent per interval) and included in backtests and paper; the
  S14 live block was removed. See the M11 follow-up.
- Spot TDS not modelled; wallet warning shown.
- Real live broker untested against Delta (read-only key); mock lifecycle passes.
- Historical L2 unavailable; spread/slippage modelled and stressed.
- Google Drive sync external; backups verified locally only.
- Current product list used for backtests (survivorship bias noted).

**M11 exit tests:** 115/115 automated tests pass; real crash/restart and backup/drill
verified; placeholder audit clean; feature register audited; app left idle in paper mode.

---

## M11 follow-up — process control and visibility pass (2026-11-16)

### Only PowerStation controls the process

- launchd agent changed to `RunAtLoad=false` **and `KeepAlive=false`**.
- No in-app action, endpoint, script or automatic restart starts or stops the process.
- The header control was renamed from **Power** to **Engine**; it only starts/stops
  background work (timers, sockets, market sync, strategy evaluation). The app process
  remains untouched.
- Live test: `kill -9` left the process **stopped** (no auto-restart). PowerStation start
  brought it back, booted Engine OFF, recovered the open paper position, and it was closed
  normally.

### Stored-but-unrendered closure

Rendered now (previously stored only):

- market: OI, volume, spot price, bid/ask + depth, maker fee, tick/contract, initial and
  maintenance margin, universe depth and volatility suitability;
- strategies: version, parameter snapshot, signal eligibility/version/features;
- regime inputs (ADX, ATR%, volatility percentile, EMA20/50) and click-through regime history;
- Edge: average win/loss, payoff, consistency, score components, gate results, score history;
- backtest cells: version, parameters, per-symbol counts, walk-forward folds, gate state and
  recent stored trades;
- trades: fills, client order IDs, order type, gross P&L, funding, spread, slippage, TDS
  estimate, leverage, regime, signal ID, time stop, break session, updated time;
- risk: day-start equity, all breaches (resolved/unresolved) and reset history;
- Break: session + disposition history;
- notifications: per-channel delivery result and data payload (tooltip);
- backups: trigger, error, manifest (tooltip);
- audit: detail, hash and previous hash (tooltip).

Still not rendered by design: raw provider JSON (`products.raw_json`, `ticker.raw_json`),
internal hash-chain internals beyond tooltips, migration table, unused `settings`/`events`
tables, and allocation/score component JSON (available via tooltips/dialogs where useful).
No trading, risk, wallet, order, fill, signal, regime, Edge, backtest, notification or
backup record is invisible.

**Verification:** 115/115 tests pass; placeholder audit clean; UI checked for Strategies,
Edge, Settings, Logs, Trades, Wallet and market metadata.

---

## M11 follow-up — funding-aware backtests and universe profitability (2026-11-16)

### Funding unit resolved and implemented

Delta’s own product sample resolves the unit: ticker `fr=0.01` aligns with
`annualized_funding=10.95` because `0.01% × 3 intervals/day × 365 = 10.95`.
`FUNDING:` candle values are therefore **percent per funding interval**.

- Migration `012_funding.sql` adds `products.funding_interval_seconds`,
  `products.funding_clamp_value` and `positions.last_funding_ts`.
- Products store Delta’s funding interval (default 28800s) and clamp value.
- Backtest engine charges `notional × rate / 100` at every funding boundary from first-party
  `FUNDING:` candles; long pays positive rates, short receives. Funding is part of net P&L,
  friction multiple and Edge evidence. Perps without funding history are skipped and listed
  in `fundingMissing`.
- Paper positions accrue funding at interval boundaries (including missed boundaries after a
  restart), debit/credit the USD wallet and store `funding_paid`; net P&L subtracts it.
- Backtest reports print the funding total; cost model config declares
  `"funding_unit": "percent_per_interval"`.
- The S14 `funding_cost_unverified` block was removed from the risk engine.

Tests added: long pays / short receives funding sign, net-P&L reconciliation, no-history
zero accrual, and paper wallet settlement at a boundary.

Long runs can also execute outside the app process with
`npm run backtest-now -- [days] [perpLimit]`; this survives PowerStation/app restarts.
Runs left `running` by a shutdown or crash are marked `failed` at the next start or before
the script begins, so the UI never shows a phantom active run.

### Universe profitability

- Universe weights now include `profitability: 0.13` (weights still sum to 1.0).
- Each universe row receives per-symbol expectancy from the latest completed backtest
  (`backtest_trades` grouped by symbol), normalised to percent of allocated capital and
  mapped through a logistic score. Symbols with no backtest history get the neutral 0.5.
- The Market table shows `BT exp%` and the detail drawer shows expectancy, trade count and
  profitability score. The universe summary records `profitabilityRunId` and
  `profitabilitySymbols`.

### Remaining visibility residuals closed

- Idle-regime history is stored and rendered with eligible count, day count, ramp factor and
  reason.
- Allocation rows render their capital/strategy caps and ramp factor plus the allocation
  reason (previously tooltip-only).
- Promotion/demotion reasons remain available per row.
- Backtest dialogs no longer label funding as excluded.

**Verification:** 124/124 tests pass; placeholder audit clean; market refresh reports
`profitabilityRunId = 7` with 16 symbols; backtest run 7 reports funding 7,267.40 across
63,485 trades.

---

## Process-control correction (2026-11-16)

A later change had set `KeepAlive=true` for crash recovery. That contradicted the user's
hard requirement that **only PowerStation may switch the app on or off**, because launchd
would restart a crashed process by itself. It has been reverted:

- `launchd/com.housefly.server.plist` uses `RunAtLoad=false` **and `KeepAlive=false`**.
- `scripts/install-launchd.sh`, `README.md`, `docs/01` and `docs/07` state the same.
- A regression test parses the plist and asserts both flags are false.
- Verified: `kill -9` leaves the process stopped; PowerStation start brings it back, booted
  Power OFF with positions recovered. No in-app action, script or launchd rule starts,
  stops or restarts the process.

---

## Deepen pass — entry-parameter optimization (2026-11-16)

- Every strategy now reads its declared parameters from `ctx.params` (merged over the
  versioned defaults). The backtest engine and the live/shadow strategy runner both supply
  them; paper/shadow behaviour is unchanged when no override is present.
- `config/strategies.json` now defines a **72-combination** grid per strategy: the execution
  overlay (stop ATR, R:R, time stop) plus two entry parameters with three values each.
- `generateGrid` supports nested `strategy` ranges; the complexity penalty counts nested
  leaves. The optimizer still selects on the first 120 days, validates on the next 30, and
  never auto-promotes. The backtest API accepts `optimizeStrategies` so any subset can be
  scanned.
- Run 7 evidence (365 days, 63,485 trades, funding 7,267.40): all three scanned strategies
  failed validation and were not recommended — S01 best IS +8.64 / validation −10.79;
  S02 +3.81 / −9.01; S14 −1.76 / +3.13 with 40% fold stability, adjusted p = 1.0.
  This is useful negative evidence: the wider grid did not produce a promotable edge.
- No strategy version, risk limit or promotion state was changed by the optimizer.

---

## Trades and status clarity (2026-11-16)

- **Removed the in-app Engine button.** PowerStation is the only on/off control. Starting
  the process starts background data/strategy work; stopping it stops everything. The
  overview still shows a read-only Engine status, and SAFE MODE keeps work stopped.
- **AutoTrader is explicit:** a green `AUTOTRADER ON` / neutral `AUTOTRADER OFF` badge in
  the header, a `Start AutoTrader` / `Stop AutoTrader` action button, a Trades-tab chip, the
  Overview row and the bottom status bar all read from the same state.
- **Trades tab shows both sets at once:** a Running trades table and a Trade history table.
  Running rows expose mark price, unrealized P&L, ROI, MFE/MAE, stop/target/liquidation,
  age and a Close button. History rows expose entry/exit, duration, fees, net P&L, ROI,
  exit reason and mode.
- **History date filters now work server-side** (`/api/positions?status=closed&from&to`);
  previously the route ignored the range and returned the latest 200 closes.
- Tests updated for process-lifecycle boot and the new views. **125/125 pass.**

## P&L and no-trade diagnosis (2026-11-16)

- Added a persistent P&L strip under the tabs: **TODAY**, **ALL TIME** and **OPEN NOW**,
  split into USD perps and INR spot. Today uses the IST day boundary; all-time =
  realized from every closed trade (strategy + manual) plus open unrealized. No FX
  conversion is performed.
- `/api/pnl` and `/api/status.pnl` expose the same figures; `pnlByMarket` aggregates all
  closed positions in SQL rather than truncating at the latest 200.
- The Running-trades empty state now explains the actual cause: Engine stopped/SAFE MODE,
  Break active, AutoTrader OFF, or AutoTrader ON with the last evaluation time, signal /
  rejection / duplicate counts and the latest decision reason.
- Verified counts: 3 perp + 1 spot closed trades, today perps −2.14 USD / spot −44.45 INR.

---

## Wider liquid universe (2026-11-16)

The app was never BTC-only: all 200 tradeable perps and 4 INR spot pairs are scored. The
narrow result came from institutional-style gates applied to Delta India’s actual books.

- Perp gates widened to real liquidity: turnover ≥ **$200,000**, spread ≤ **15 bps**,
  L1 depth ≥ **$500**, funding ≤ **15 bps/8h**, history ≥14 days hard (≥30 days for
  eligibility), top **40** eligible.
- Spot gates widened to the INR books: turnover ≥ **₹200,000**, spread ≤ **75 bps**,
  depth ≥ **₹100,000**, fee ≤10 bps/side, history ≥14 days hard (≥30 days for eligibility).
- Backfill coverage increased from top 30 to **top 100 perps** (plus all spot); the Market
  tab exposes 30/60/100/150. The top-100 90-day run completed all 104 symbols.
- Backtests now pick **eligible** perps first and default to a 20-perp panel (UI offers
  8/12/20/30).
- Result: **31 eligible instruments — 27 perps + 4 spot** (from 10 perps + 0 spot), plus 13
  watch-only perps. Eligible perps require ≥$500k turnover, ≤10 bps spread and ≥30 days of
  history; watch-only names remain scored and visible but cannot receive new positions.
- All 4 INR spot pairs are eligible, but their ~50 bps spreads keep their scores and
  allocations lower than the deepest perps.
- `npm run audit-universe` re-checks every gate, the rank cap and the watch tier; the
  current snapshot passes 12/12 checks.

### Universe audit — 2026-11-17

`npm run audit-universe` checks the latest snapshot against every configured gate.

- Snapshot: 204 rows (200 perps + 4 spot); **31 eligible (27 perps + 4 spot)**, **13
  watch-only**, 0 rank-capped.
- Gate failures (per symbol): turnover 153, history 143, spread 63, depth 3, funding 2.
  143 symbols fail more than one gate; the dominant blocker is missing 60-day history.
- **All 12 hard checks pass**: weights sum to 1, no duplicate rows, every eligible row
  passes every gate, every ineligible row has a reason, scores are finite, watch rows
  passed the hard gates, and backfill covers 100 symbols with ≥60 days.
- History is tiered: 14-day hard gate, 30-day eligible floor. Delta has ~90 days for the
  top-100 perps; genuinely new listings (e.g. JCT ~24 days) remain watch-only until they
  age. External OHLCV providers exist but are not Delta-specific, so they are not mixed in.
- Warnings: live spread caps (10/25 bps) are stricter than universe eligibility
  (15/75 bps); this is intentional while live is locked, but must be aligned before live
  arming. Spot fees sit exactly at the 10 bps/side cap. Nine watch-only names are visible
  but blocked from new positions.

### AutoTrader universe-eligibility fix — 2026-11-17

The first AutoTrader run exposed a process bug: it opened a paper position in `IRYSUSD`
even though the signal had `eligible=0` ($24.7k turnover, 20 bps spread). The cause was
that AutoTrader filtered by shadow status and side but not by the signal's universe flag.

- AutoTrader now rejects `eligible !== 1` signals with `not_universe_eligible`; gated and
  watch-only instruments no longer receive new paper entries.
- The invalid IRYSUSD paper position was closed manually (net −$5.90 paper). The four
  remaining positions (MUSD ×2, SOPHUSD, EVAAUSD) are universe-eligible.
- Regression test added. Signal/decision evidence still records gated instruments; only
  entries are blocked.

---

## Dynamic dashboard and AutoTrader persistence (2026-11-17)

- The dashboard now refreshes the active view every 5 seconds in addition to status/P&L.
  Market, Strategies, Edge, Trades, Wallet and Logs update without pressing Refresh.
  Refresh pauses when the tab is hidden, a dialog is open, or an input/select is focused.
- AutoTrader is now a persisted **user intent**:
  - boot restores the last `auto_trader` state (ON stays ON, OFF stays OFF);
  - Break no longer switches it off — it blocks entries while active and resumes after;
  - Power OFF/ON no longer switches it off;
  - risk breaches halt/suspend entries but leave the toggle ON;
  - only the user toggle or the typed emergency stop turns it off.
- Regression tests cover Break not flipping the toggle and restart persistence.
- **131/131 tests pass.**

---

## Browser E2E layer and shutdown-timer fix (2026-11-18)

### Built

- `test/e2e/dashboard.test.js` — real-Chrome smoke suite via `playwright-core` (dev
  dependency, system Chrome, no browser download; skips cleanly if Chrome is absent).
  Boots the app against a sandboxed temp root with networking disabled, then drives the
  dashboard: shell/engine state, no in-app Power button, all nine tabs and hashes,
  AutoTrader toggle reflected in the API, Break open → cancel → start → resume, Refresh,
  the 50-operation API Explorer, clean console/page/request logs, and no horizontal
  overflow for every tab at 1280px and 390px.
- `npm test` now includes the E2E file; `npm run test:e2e` runs it alone.
- `docs/07 §2.4` records what the automated layer covers and what stays manual.

### Found and fixed by the new layer

- **CSP violation:** the Settings live-gate controls used an inline `style="margin-top:
  10px"`, which the static handler's `style-src 'self'` blocks. Replaced with the
  `.bt-controls-top` class; the page now loads with zero console errors.
- **Mobile overflow:** the nine-tab bar did not wrap at 390px, and the single-column
  `.strategies` grid expanded to its widest child's min-content (694px of overflow in
  Trades). The tab bar now wraps, and the stack uses `minmax(0, 1fr)` with `min-width: 0`
  on panels; every tab fits at 390px and 1280px.
- **90-second test hang:** the boot catch-up backup timer was a normal `setTimeout`, so
  every integration test process stayed alive for `BOOT_BACKUP_GRACE_MS` after finishing.
  It is now `unref()`'d; the scheduler cadence is unchanged.

### Verification

- `npm test` → **140/140 pass, 0 fail, 9.4s** (was 131 tests in 182s).
- `npm run test:e2e` → **9/9 subtests pass**; console errors, page errors and failed
  requests are all asserted empty.
- `npm run audit` → clean.

---

## Safe live probe, strict paper eligibility, teardown (2026-11-18)

### Live gate: no order probe, exact error codes

- `probePermission()` no longer sends `POST /v2/orders` with a micro size/price. The audit
  was right that an exchange-accepted probe would be a real live trade.
- Arming now performs one signed read, `GET /v2/wallet/balances`, and opens the gate only
  when it authenticates. The probe never creates an order or a position.
- Delta has no permission-introspection endpoint, so order permission is not inferred from
  a read. `DELTA_LIVE_TRADING_ENABLED=true` plus the typed `ARM LIVE` confirmation remain
  mandatory; the exchange is the final authority and rejects orders a read-only key cannot
  place.
- Error handling matches **exact** Delta codes from a fixed set
  (`unauthorized_api_access`, `invalid_api_key`, `invalid_signature`, `signature_expired`,
  `ip_not_whitelisted_for_api_key`, `credentials_missing`, `http_401/403`, …). The old
  `/size|price|band|invalid|min|max|leverage|margin|order/i` heuristic is gone; a substring
  such as `invalid` can no longer mark a read-only key as trading-capable.
- State uses a new `key_access=authenticated` value. Legacy `key_permission=trading` from
  the old probe is deliberately ignored. Settings shows **Key access: authenticated/
  unverified**.

### Paper execution requires a passing backtest cell

- New `src/engine/eligibility.js` reads the latest completed backtest run and evaluates the
  exact `(strategy, regime, market_type)` cell against `LCB > 0`, `PF >= 1.2` and
  `friction_multiple >= 3` (the minimum comes from the approved risk limits).
- `AutoTrader.run()` rejects with `backtest_gate_not_passed` (including per-gate reasons
  and the run id) when the run/cell is missing or fails. Missing evidence is not eligible
  evidence. The same guard applies to legacy signals already in the database.
- `strategy-runner` computes the gate once per run, stores
  `features.backtestGate = { eligible, reasons, runId }` (plus `universeEligible`) on every
  signal, and writes a `no_trade / backtest_gate_not_passed` decision for gated signals.
  Shadow evidence is still collected; only entries are blocked.
- `HOUSEFLY_ALLOW_GATED_PAPER` is tri-state: `1` forces the bypass on, `0` forces the
  exact backtest gate, and unset follows `trading.paperModeBypassesBacktestGate` in
  `config/app.json` (currently true for paper forward-testing). Bypass runs log a warning
  and are documented in `.env.example`.

### Teardown and hanging tests

- `bootstrap()` now returns an idempotent `close()` that clears the catch-up backup timer,
  stops the scheduler and connections, terminates the backtest worker, closes SQLite and
  the logger. `createApp.close()` delegates to it.
- Every test that boots via `bootstrap()` now calls `await ctx.close()` in `t.after`;
  HTTP tests already call `app.close()`. No test leaves a timer, worker, socket or DB
  handle behind.
- The earlier unref of the 90s boot-backup timer remains; that was the cause of the old
  per-file 90s hang.

### Verification

- `npm run test:unit` → **94/94 pass**.
- `node --test test/integration/paper.test.js` → **15/15 pass**, including no-run,
  failing-gate, passing-cell and debug-override cases.
- `npm test` → **144/144 pass, 0 fail, 6.6s**; the runner exits on its own with no hang.
- `npm run audit` → clean.

---

## Backtest validation hardening and corrected run (2026-11-18)

A read-only review of the backtest found the gates were working but the validation
statistics overstated confidence. The fixes below are backtest/reporting only; no live
trading path, risk limit or strategy rule was changed.

### Fixed

- **p-value calibration:** the normal tail used `erfc(z)` instead of `erfc(z/√2)`.
  `p(1.96)` is now 0.050, not 0.0056; `p(2.58)` is 0.0099, not 0.00026. Added a
  calibration test, not just monotonicity.
- **Once-only holdout:** the cutoff is persisted on the first run and used as the data end
  for every selection run. The reserved window is not re-consumed.
- **Family trial count:** the adjustment uses the run-level count (216 for S01/S02/S14),
  not one strategy's 72-combination grid.
- **Purge and stability:** 7-day purge on both fold boundaries (the longest time stop);
  stability is 0 unless both IS and OOS expectancy are positive. A consistently losing
  cell can no longer score 1.0.
- **Execution realism:** gaps through a stop or liquidation fill at the bar open, not the
  theoretical level; higher-timeframe context excludes forming bars; entries still use the
  next bar open and stop-first remains.
- **Costs:** missing taker fees use a conservative fallback instead of zero; explicit spot
  zero-commission-on-buy is persisted; a funding credit cannot make the friction
  denominator smaller than fees + spread + slippage; the report shows 1×/2×/3× stress and
  the pre-TDS warning.
- **Reporting:** the headline uses the regime-eligible denominator; 1×/2×/3× friction,
  portfolio-constrained net, universe-filter sensitivity, end-of-data count, fee fallback
  and debug-gate flags are explicit. Optimizer grids >80 fail loudly instead of silently
  truncating.
- **Metrics:** LCB uses a Student-t quantile; consistency uses the last 8 weeks with at
  least 3 trades; DD is capped at 100% with a ruin flag; portfolio-constrained metrics
  enforce concurrency, total allocation and per-strategy/per-instrument caps (correlation
  is still not modelled).

### Corrected run #8

- 365 days, 20 perps + 4 INR spot, 15 strategies.
- **86,239 trades, 129 cells, 62 regime-eligible, 0 live-eligible.**
- Only **S13/SIDEWAYS/perp** clears every gate except stability: 324 trades, net
  **3,982.84**, PF **1.77**, friction **5.65× / 4.38× / 3.58×** at 1×/2×/3×, LCB **7.12**,
  DD **4.15%**, consistency **0.75**, stability **0.21**. One fold has negative OOS
  expectancy. Its portfolio-constrained net is **−155.45**.
- Optimizer: S01/S02/S14, family trial count **216**, adjusted p = **1.0**, and the
  in-sample/validation signs still flip (S01 +18.63 → −16.03; S02 +7.19 → −6.63;
  S14 +19.44 → −17.17).
- Holdout: 30 days reserved from `2026-10-19` (persisted cutoff); not evaluated in this
  run.
- Report: `data/reports/backtest-8.md` / `.json`.

### Verification

- `npm test` → **146/146 pass, 0 fail, ~5–6s**.
- `npm run audit` → clean.
- Real 365-day run completed in ~3m38s; 0 live-eligible is now explained by economics
  (zero gross edge), not by a cost-model artifact or a missing gate.
  the project's own review checklist.

---

## Operational hardening and fresh-data top-up (2026-11-18)

A read-only health review was followed by fixes and an operational pass.

### Fixed

- **Time stops were never persisted.** AutoTrader passes repository signal rows to
  execution; the row exposes `time_stop_hours`, but execution read `timeStopHours`, so
  every AutoTrader position stored `NULL` and could only exit on stop, target or
  liquidation. The signal repository now exposes `timeStopHours`, execution also accepts
  the snake_case field, and a regression test asserts an AutoTrader position inherits 48h.
- **Script backtests could move the holdout.** `scripts/backtest-now.js` called
  `runBacktest` without a cutoff, so `run.js` recomputed `now − 30d` on every run and the
  previous holdout re-entered selection data. The cutoff now lives in
  `src/backtest/holdout.js`, is persisted in `sync_state`, and is used by both the worker
  service and the script. Seeded from run 8: `2026-10-19T03:09:42.850Z`.
- **Forming candles were treated as closed.** Delta returns the current partial 1h/15m
  bar. Ingestion now drops bars whose close time has not passed, and the strategy runner,
  regime classifier and universe ATR use closed bars only. This removes intra-bar
  repainting and incomplete 4h/1d aggregates.
- **Backup registry presented missing files as complete.** `backups.list` exposes
  `fileExists`; `latest` returns the newest file that actually exists, so restore drills
  and the backup-due check skip deleted snapshots. The Settings table shows `missing`.
- **Analytics growth.** `universe_scores` retains 7 days (`retention.universeDays`) and a
  2 GB database-size alert is emitted once per day.

### Operated

- Market top-up: 30 days for 100 perps + 4 INR spot (104 symbols), three times around
  the restart (including a final pass after the 04:00 UTC bar close). 104/104 each time,
  no symbol errors; final closed bars are 1h `03:00` and 15m `03:45` UTC. Future bars are
  advanced by the scheduled `candles` task below; the manual pass remains for rebuilds.
- Fresh verified backup: `housefly-2026-11-18T03-46-49-945Z.db`, SHA-256
  `eac23ccf…`, integrity ok, 13 migrations, manifest written.
- Only two of the 32 registered snapshots exist on disk; the rest were removed outside
  the app. The registry now reports this instead of claiming they are restorable.
- The existing MUSD position (opened before the fix) still has `time_stop_hours = NULL`;
  its stop and target remain active. Closing it is an explicit user action.

### Verification

- `npm test` → **154/154 pass, 0 fail**.
- `npm run audit` → clean.
- `npm run audit-universe` → 12/12 checks pass (existing warnings unchanged).
- PowerStation restart → clean boot; Power ON, AutoTrader ON, open position recovered,
  risk hash ok, not SAFE MODE.
- Restore drill → latest snapshot verified, copied, re-inspected and removed; audit entry
  written.
- Post-restart runner at 03:52:36 emitted a 15m signal on the closed 03:30 bar, not the
  forming 03:45 bar; the repository exposes both `time_stop_hours` and `timeStopHours`.
- Audit chain re-verified after the repair and drill entries (201 rows).

## Scheduled incremental candle top-up (2026-11-18)

The manual 30-day backfill now has a scheduled gap-only companion.

- Scheduler task `candles` every 5 minutes (`src/market/topup.js`), covering the same
  candidates as the manual backfill (top 100 perps by turnover + all spot) and the
  `FUNDING:` / `MARK:` / `OI:` 1h series for perps.
- A series is requested only when the bar after the last stored one has closed, so the
  steady-state request rate is one per series per bar period, not 500+ per tick.
- It skips a running manual backfill and never overlaps itself; per-series failures are
  logged and counted without aborting the pass.
- The last summary is stored in `sync_state.candles:last_topup`, exposed at
  `/api/market/summary`, and the task is visible in the `/api/status` scheduler list.
- Verified by 5 unit tests (gap-only fetch, spot vs perp extras, no-history skip, error
  isolation, overlap) plus the scheduler-registration assertion; total **159/159 pass**.
