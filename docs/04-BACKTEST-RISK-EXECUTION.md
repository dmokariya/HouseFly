# 04 — Backtesting, Risk, Execution and Recovery

**Status:** PLAN ONLY. No order-placing code exists. All live actions below are described
as gated designs, not as implemented behaviour.

---

## 1. Backtesting and walk-forward validation

### 1.1 Data used

- **Instruments:** the dynamic crypto-perpetual universe (see §2), capped at the top 30 by
  a composite liquidity score for the initial validation, **plus all currently live INR
  spot pairs** (`BTC_INR`, `ETH_INR`, `SOL_INR`, `XRP_INR`). All eligible instruments continue
  to be evaluated in shadow; the cap is a compute budget, not a permanent whitelist.
- **Primary timeframe:** 15m for intraday strategies; 1h for context. 4h and 1d are
  aggregated from 1h to avoid extra API load.
- **History:** **1 year of 15m and 1h**. If a product lacks enough history, it is excluded
  from that strategy's validation and labelled “insufficient history.”
- **Candles:** windowed requests of ≤4,000 rows; ascending order stored; no gaps silently
  filled. Missing candles are recorded; strategies that need continuous bars skip the gap.
- **Funding:** use Delta's first-party `FUNDING:<symbol>` candles (official MCP-documented,
  verified live) for perps. **Unit proven 2026-11-16:** ticker `fr=0.01` with
  `annualized_funding=10.95` proves the value is percent per funding interval
  (0.01% × 3 × 365 = 10.95). Backtests and paper charge `notional × rate / 100` at each
  product funding interval (long pays positive funding, short receives), with a
  regression test for both signs. `annualized_funding` is a maximum-allowed field, not the
  current rate. Spot has no funding.
- **Mark/OI:** use `MARK:<symbol>` and `OI:<symbol>` candles for execution/fair-value
  checks, regime features and diagnostics. Spot has no OI/funding; mark history is optional.
- **Spread:** no historical L2. Use the current median spread snapshot per instrument,
  floor at one tick. Report friction at **1×, 2× and 3×** spread/slippage stress. Spot
  pairs use their own INR spread; the 0.1% spot fee dominates most spot setups. No
  market-impact model is claimed without depth history.
- **Spot TDS:** not modelled (user decision). The diagnostics must show a “pre-TDS” warning
  and a TDS sensitivity line, because live spot proceeds will be lower.
- **Survivorship:** the product list is current. Delisted instruments are not in the
  dataset. Diagnostics must state this; gates are conservative to compensate.

### 1.2 Simulation model

Event-driven, bar-close decisions, conservative intrabar fills:

1. Signal on a **closed** bar; execution at the next bar's open plus configured latency.
2. Entry price = open ± half-spread ± slippage. Taker fees by default; maker only if the
   order is explicitly post-only and would have rested (paper/live verification required).
3. Stop and target:
   - If both are touched in the same bar, assume **stop first** (worst case).
   - A stop inside the bar fills at the stop level; a **gap through the stop fills at the
     bar open**, not the theoretical level. Liquidation gaps fill at the open too.
   - Targets fill at the target level (conservative when the bar gaps in favour).
4. Partial fills: if order size > displayed top-of-book depth, fill only the available
   portion. Backtests use the current depth snapshot; historical depth is not available,
   so this is a conservative approximation, not a claim of intraday liquidity.
5. Slippage: flat bps per side (perp 1 bps, spot 5 bps by default) with a configurable
   stress multiplier. No size-dependent impact model is claimed without L2 history.
6. Funding (perps only): charged at the historical funding timestamps from the
   `FUNDING:` series; convert percent to fraction after unit verification; record as a
   separate cost line. Spot has no funding.
7. Leverage (perps only): cap at `max_leverage` (default **10×** for the approved
   Aggressive profile) and product maximum. Margin required from product `initial_margin`;
   reject if unavailable. Spot uses no leverage and no margin.
8. Liquidation (perps only): estimate from maintenance margin, fees and liquidation
   penalty. Reject a trade if `|entry − liquidation| < liquidation_buffer_multiple × |
   entry − stop|` (default 2×). If price crosses liquidation in simulation, close at
   liquidation and record the penalty. Spot cannot be liquidated.
9. Fees are per fill, not per trade; partial fills accumulate commission. Use the product's
   actual maker/taker rates. Spot currently shows 0.1% maker/taker and
   `zero_commission_on_buy` for some pairs; apply the product record, not a hardcoded rate.
10. Spot is **long-only** and uses fractional base-asset quantities (`min_order_size` from
    the product record). A short signal on spot is skipped, not converted into a perp trade.
11. Spot TDS is **not** deducted. Record the pre-TDS P&L and show a warning; live proceeds
    will be lower.
12. No look-ahead: a signal at bar `t` uses only bars that closed by `t + resolution`;
    fills use `t+1`; higher-timeframe context excludes the forming bar; funding uses the
    timestamp in the data, never future rates.

### 1.3 Walk-forward windows

Rolling, non-overlapping test windows:

```
IS 120d → purge 7d → validation 30d → purge 7d → OOS 30d → step 60d
```

- The 7-day purge is at least the longest time stop (168h), so a position opened near a
  boundary cannot have its outcome counted in the next segment.
- Parameters are selected only on IS + validation.
- The OOS window is not used for parameter selection.
- A **once-only holdout** starts at a persisted cutoff (first run: 30 days before the
  first backtest). Selection data never crosses it; the holdout is not re-consumed by
  later runs.
- A strategy/regime cell must have ≥100 OOS trades across windows to be eligible for paper.
- Stability = `1 − |E_IS − E_OOS| / (|E_IS| + |E_OOS| + ε)`, and is **0 unless both
  segments have positive expectancy**. A consistently losing cell cannot score 1.0.
- Report every window, not just the average. A single lucky window cannot carry the result.

### 1.4 Parameter optimisation and overfitting control

- Parameter ranges are predefined in `config/strategies.json`. No free-form search.
- Maximum **80 combinations per strategy** in the coarse grid; a larger grid is rejected
  loudly rather than silently truncated. Vary at most 3 parameters at a time.
- Complexity penalty: subtract `λ × parameter_count` from the selection score; prefer the
  simpler parameter set when results are within the noise band.
- Multiple-testing penalty: a two-sided normal p-value from the in-sample Sharpe is
  multiplied by the **run-level family trial count** (currently the sum of grids for the
  optimized strategies, e.g. 216), not just one strategy's grid. Report the adjusted
  p-value; require < 0.10. Strategies without a parameter scan carry no optimizer
  selection bias, but cell selection across the run still exists.
- Parameter stability: the top 20% of parameter sets must all have positive validation
  expectancy and similar behaviour. A single sharp peak is rejected.
- Every run stores: strategy version, params hash, code hash, data range, cost model,
  random seed, and full metrics. Old versions are never deleted.
- The optimizer may create a new `SHADOW` version; it may not promote directly to live.

### 1.5 Forward paper trading

- After backtest/WF pass, the cell enters `PAPER` and trades the live market with simulated
  fills, real fees, real funding, real spread/L2 and a latency/partial-fill model.
- Minimum **28 days and 100 trades** per cell before `LIVE_CANDIDATE`.
- Paper execution quality must be within +20% of modelled slippage; otherwise the cell is
  not eligible until the model or execution is fixed.
- All strategies, including non-promoted ones, keep evaluating in paper/shadow with zero
  live capital.

### 1.6 Minimum evidence before live

Defaults (configurable only with approval):

| Gate | Default |
|------|---------|
| OOS trades per cell | ≥100 |
| Forward paper days per cell | ≥28 |
| Forward paper trades per cell | ≥100 |
| Net expectancy after all costs | > 0 |
| Lower confidence bound (90%) | > 0 |
| Gross expectancy / friction | ≥3.0× |
| Profit factor | ≥1.2 |
| Max drawdown | ≤20% of allocated capital for promotion; hard suspension at 30% |
| Consistency | ≥0.5 |
| Walk-forward efficiency | ≥0.5 |
| Parameter stability | top-20% cluster positive |
| Multiple-testing adjusted p-value | <0.10 |
| Critical execution incidents (14 days) | 0 |

### 1.7 Automated Backtest Diagnostics Report

Generated automatically when any of these occur: negative net result, DD > limit, WF fail,
OOS degradation >50% vs in-sample, parameter instability, or live underperformance vs paper.

The report contains:

1. **Executive summary** — cell, version, period, verdict, top three causes.
2. **Cost waterfall** — gross P&L → entry fee → exit fee → funding → spread → slippage →
   net. Each as dollars, bps and % of gross.
3. **Behaviour diagnostics** — trade frequency, average hold, false-breakout rate for
   breakout strategies, R:R distribution, stop-hit rate, average slippage beyond stop,
   time-to-stop, regime mismatch (performance in intended vs unintended regimes),
   long/short asymmetry, instrument concentration.
4. **Sample-size and power** — N, standard error, confidence interval, minimum detectable
   edge; a warning if the sample cannot support the claimed edge.
5. **Parameter stability** — neighbourhood table, heat map data, sharp-peak warning.
6. **Breakdowns** — strategy, regime, instrument, direction, month, in-sample, OOS,
   forward paper. Clearly separated; no mixing.
7. **Improvement candidates** — reduce frequency, widen/tighten stops, add a regime filter,
   change timeframe, exclude an instrument, reduce size. Each candidate is a hypothesis to
   test on unseen data, not an automatic change.
8. **Version comparison** — previous versions and reports, same period/costs, so
   “improvement” is objective.

Reports are stored in `diagnostic_reports` and as JSON/Markdown files under `data/reports/`.
They are never overwritten; a new run creates a new report.

---

## 2. Dynamic instrument universe

Every 5 minutes while Power is ON (and once at Power ON):

1. Fetch `/v2/products` and `/v2/tickers` (public, weight 3 each).
2. **Perps:** keep `contract_type=perpetual_futures`, `state=live`,
   `trading_status=operational`; exclude `product_specs.tags` containing `xStock` and
   `top_tag=tradfi`. Options remain viewable in Market/API Explorer but are not traded.
3. **Spot:** keep `contract_type=spot`, `state=live`, `trading_status=operational`, and
   INR-quoted pairs only (`*_INR`). Spot is long-only. Currently four pairs are live.
4. **Perp filters:** 24h `turnover_usd ≥ 200,000`, spread ≤15 bps, top-of-book depth
   ≥500 USD, taker fee ≤10 bps round trip, |funding| ≤15 bps per 8h, ≥14 days hard / ≥30 days for eligibility.
5. **Spot filters:** 24h INR turnover ≥200,000, spread ≤75 bps, top-of-book depth
   ≥₹100,000, fee ≤0.1% per side (actual product), ≥14 days hard / ≥30 days for eligibility. No funding/OI.
6. Compute a composite score per market type: liquidity 30%, spread 18%, fee 12%,
   volatility suitability 14%, funding 8% (perps only), history 5%, measured backtest
   profitability 13% (weights in `config/universe.json`).
7. Rank; the top 60 perps form the **watch universe**; up to 40 perps are eligible for
   new positions (compute cap). Hard-gate passers below the quality floor (turnover
   <$500k or spread >10 bps) stay **watch-only** and cannot receive new positions. All
   eligible spot pairs are included. Strategies may
   require additional filters (e.g., cross-sectional needs ≥10 instruments).
8. Record every inclusion/exclusion with the metric that caused it. Instruments can return
   when conditions improve; no permanent hand-picked list.

The Market tab shows the full screened universe with type (perp/spot), scores, reasons,
fees, spread, funding/OI (perps), volume and history depth.

---

## 3. Hard risk limits

### 3.1 Dedicated file

`config/risk-limits.json` (**Aggressive profile approved 2026-11-16; the capital-preservation
conflict is recorded**):

```json
{
  "version": 1,
  "profile": "aggressive",
  "approved": "2026-11-16",
  "max_daily_loss_pct": 10.0,
  "max_drawdown_pct": 30.0,
  "risk_per_trade_pct": 2.0,
  "max_leverage": 10,
  "max_concurrent_positions": 12,
  "max_capital_allocation_pct": 90,
  "max_strategy_allocation_pct": 20,
  "max_instrument_exposure_pct": 20,
  "max_position_notional_pct": 20,
  "max_daily_trades": 80,
  "max_spread_bps": 10,
  "spot_max_spread_bps": 25,
  "min_turnover_usd_24h": 1000000,
  "min_spot_turnover_inr_24h": 5000000,
  "max_funding_bps_per_8h": 10,
  "liquidation_buffer_multiple": 2.0,
  "friction_multiple_min": 3.0,
  "live_min_paper_days": 28,
  "live_min_paper_trades_per_cell": 100,
  "min_oos_trades_per_cell": 100,
  "max_dd_for_live_pct": 20.0,
  "edge_min_live": 55,
  "edge_demote": 40,
  "demote_consecutive_evaluations": 3,
  "halt_on_daily_loss": true,
  "never_auto_flatten_on_breach": true,
  "spot_long_only": true,
  "spot_tds_modelled": false,
  "kill_switch_requires_manual_reset": true
}
```

`never_auto_flatten_on_breach` is the single flag governing breach behaviour (Q5: halt
and suspend, **never** auto-flatten). There is deliberately no second flatten flag; the
Emergency Stop flattens only after a typed confirmation.

**Per-wallet risk:** because the paper/real wallets are multi-asset and HouseFly does not
hide FX conversion, the daily-loss and drawdown limits apply **per wallet** (USD perps,
INR spot) using that wallet's own equity. A combined-currency risk limit is optional and
requires a documented USD/INR rate; it is not the default. `max_concurrent_positions` and
`max_daily_trades` apply across both wallets.

**Safety buffer:** the hard suspension is at 30% drawdown, but a cell is not eligible for
live promotion if its OOS/paper drawdown exceeds **20%**. This is intentionally stricter
than the hard limit.

### 3.2 Immutability and approval

- The engine modules have **no write path** to this file.
- On startup, the file's SHA-256 is compared with `config/risk-limits.approved.json`.
- If it differs and there is no matching approval record, the app starts in **SAFE MODE**
  (Power OFF, red banner, audit entry, no trading).
- Changing a limit requires: Settings → Risk, type `CHANGE RISK LIMITS`, enter a reason,
  confirm the old/new values, and re-authenticate the local user. A new version and hash
  are written to `risk_limit_versions`; the old version is retained.
- Risk-limit changes pause new entries and are announced in notifications.
- The learning engine cannot call the approval endpoint.

### 3.3 Enforcement points

Every entry must pass, in order:

1. Power ON, AutoTrader ON, not Break, not Emergency Stop.
2. Mode gate: paper or live; live armed; key permissions/reconciliation OK.
3. Data freshness: public WS/ticker/orderbook <5s; private feed or REST <15s; clock skew <3s.
4. API health: no open circuit breaker; rate quota headroom.
5. Account risk: daily loss not breached; drawdown not breached; equity > 0.
6. Portfolio: concurrent positions, total allocation, strategy cap, instrument cap,
   correlation cluster cap, no opposing position on the same instrument.
7. Cell: state LIVE, EdgeScore ≥ gate, regime confidence ≥ minimum, regime applicable.
8. Instrument: universe eligible, spread ≤ limit, funding ≤ limit, liquidity ≥ limit.
9. Sizing: positive contracts, notional cap, liquidation buffer, margin available.
10. Execution: broker ready, protective-order capability verified, no duplicate intent.

A rejection is logged with every failed check and the exact values. The dashboard shows
“why no trade” for each signal.

### 3.4 Loss and drawdown behaviour

- **Daily loss limit:** measured **per wallet** from 00:00 IST equity snapshot, including
  unrealized P&L. On breach of that wallet's 10% limit: halt new entries for that wallet,
  cancel non-protective orders, keep protective stops, alert. Existing positions are managed
  by their rules. No automatic re-entry that wallet that day.
- **Max drawdown:** measured from each wallet's live equity high-water mark. On breach:
  suspend all strategies in that wallet, halt entries, alert, keep protective stops, and
  **never auto-flatten** (`never_auto_flatten_on_breach=true`). The user decides whether to
  close. Manual reset required.
- **No automatic flattening:** neither the daily-loss nor max-drawdown breach closes
  positions. Existing positions rely on their predefined stops/targets. The Emergency Stop
  button can flatten only after a typed confirmation.
- **Spot wallet:** no leverage, no liquidation. Risk is the full notional; the same 2% risk
  per trade and 10%/30% wallet limits apply. Spot is long-only.
- **Emergency Stop:** immediate halt entries, cancel entry orders, keep protective orders,
  optionally flatten after typed confirmation. Distinct from Break and Power OFF.

---

## 4. Order lifecycle and execution reliability

### 4.1 Broker interface

Both paper and live implement:

```
submit(intent) -> order
cancel(clientOrderId | exchangeOrderId) -> order
verify(clientOrderId | exchangeOrderId) -> order
positions() -> positions
balances() -> balances
fills(since) -> fills
```

The rest of the app cannot tell which broker is active except through an explicit `mode`
field shown everywhere.

### 4.2 Idempotency

- Every order intent gets a deterministic `client_order_id`, ≤32 chars:
  `HF-{tradeShortId}-{leg}-{attempt}` (e.g., `HF-7f3a2b-E-1`).
- The DB has a unique constraint on `client_order_id`.
- Write the intent **before** sending. If the request times out, query
  `/v2/orders/client_order_id/{client_oid}` before any retry. Never resend blindly.
- One in-flight entry per symbol; a per-symbol mutex prevents parallel submissions.

### 4.3 State machine

```
INTENT → SUBMITTING → ACKED/OPEN → PARTIALLY_FILLED → FILLED → PROTECTED → CLOSED
                    ↘ REJECTED
                    ↘ CANCELLED
                    ↘ UNKNOWN → VERIFYING → (ACKED | REJECTED | CANCELLED)
```

- `ACKED` is not “filled.” Fill quantity comes from the order/fills, never from the request.
- `PROTECTED` means an exchange-side stop and take-profit are verified open (or the
  bracket order is verified).
- `CLOSED` requires position size zero and all fills accounted for.

### 4.4 Entry and protection

Preferred: place the entry with bracket stop-loss/take-profit fields or `/orders/bracket`,
then verify the bracket. If bracket placement is rejected or unsupported, immediately place
two separate **reduce-only** orders: stop-market (mark-price trigger) and take-profit
limit. Verify both.

If protection cannot be verified within the configured timeout:

1. Cancel the entry remainder.
2. Submit a reduce-only market close for the filled quantity.
3. Halt new entries for that instrument.
4. Alert and write a critical audit event.
5. Do not claim the position is protected.

Partial entry fills: protect the filled quantity first; then either keep the remainder
working (limit GTC) or cancel it, according to the strategy's execution policy. Never leave
filled size unprotected while waiting for the rest.

### 4.5 Reconciliation

- **On startup:** active orders, order history, margined positions, balances, recent fills.
- **Every 15 seconds while live:** active orders + positions; every 60 seconds: balances and
  fills.
- **After every private WS order/position/fill event:** update local state, then verify
  against REST if the event is ambiguous.
- Match by `client_order_id` first, then exchange order id.
- Exchange positions not in the local DB are **orphans**: display prominently, never
  duplicate, require a user decision (adopt/manage/close) before new entries.
- Local orders not found on the exchange are `UNKNOWN` until confirmed by history.
- Position size, entry, liquidation price, margin and unrealized P&L are mirrored from the
  exchange for live perps. Spot holdings are reconciled from `/wallet/balances` and fills,
  not from `/positions`. The exchange is the source of truth for live balances/positions.
- A reconciliation mismatch halts new entries until resolved and records a
  `reconciliation_runs` row.

### 4.6 Duplicate and restart safety

- Persisted intents + unique client IDs + query-before-retry.
- Startup never assumes an order failed because the process died.
- No “replay” of signals after restart; a signal is evaluated fresh, and an existing
  position/order blocks a duplicate entry.
- The engine stores the last processed bar timestamp per strategy/instrument to avoid
  double-firing on the same bar.

### 4.7 Failure handling matrix

| Failure | Automatic action | Existing positions |
|---------|------------------|--------------------|
| REST 5xx / timeout | Retry with backoff (idempotent GET; verify before resubmitting a write); open circuit after 5 failures | Protective exchange orders stay; halt new entries |
| 429 rate limit | Wait `X-RATE-LIMIT-RESET` + jitter; reserve emergency weight | Same |
| trueIP proxy down / egress IP mismatch | Halt new entries; no signed requests; alert; dashboard stays up | Protective exchange orders stay |
| Public WS down | Reconnect with backoff; mark data stale | Halt new entries; manage with last known/exchange stops |
| Private WS down | Reconnect; fall back to REST polling | Halt new entries; reconcile before resume |
| Clock skew >3s | Stop signed requests; alert NTP fix | Same |
| Order rejected | Record code/context; no retry unless the error is transient and explicitly safe | No position change |
| Partial fill | Protect filled qty; handle remainder per policy | Protected |
| Unknown order state | Query by client ID/history; do not resend | Hold; alert |
| Protection failure | Reduce-only close; halt instrument | Flat or explicitly unprotected with critical alert |
| Reconciliation mismatch | Halt entries; require resolution | Exchange truth; alert |
| DB write failure | Stop trading; keep exchange stops; alert | Protected externally; no local management until DB recovers |
| Disk full | Stop trading; alert; preserve last DB state | Same |
| PowerStation stop | Graceful shutdown: stop entries, cancel entry orders, keep protective orders, checkpoint DB | Protected externally |
| Crash | On restart, reconcile; never duplicate | Protected externally if orders survived |

### 4.8 WebSocket heartbeat

- Enable server heartbeat; respond to ping/pong.
- Send an application-level ping every 25 seconds if the library does not.
- Reconnect with exponential backoff (1s → 30s, jitter), one connection at a time.
- On 429 connection limit, wait 5–10 minutes, then retry once; alert if still failing.

---

## 5. Break mode, Power OFF and Emergency Stop

### 5.1 Take Break workflow

1. User clicks **Take Break**.
2. Immediately stop market scanning for new opportunities and block all new entries.
   (Do not wait for the modal.)
3. Load every open position with: symbol, strategy, regime, direction, size, entry, mark,
   invested margin, leverage, unrealized/realized P&L, ROI, MFE/MAE, stops/targets,
   liquidation price, age.
4. Require one action per position:
   - **Exit Now** — submit a reduce-only close, verify fills; if it fails, show the error
     and remain in Break Pending.
   - **Continue Managing Automatically** — keep SL/TP/trailing/time/regime exits active
     during Break; no new entries.
   - **Transfer to Manual Control** — automated exits stop; the user can **only close** the
     position. Stop/target editing is disabled. The app still displays risk warnings and
     never opens new trades. Manual positions are clearly labelled.
5. The **Enter Break** button remains disabled until every position has an action.
6. On entering Break: persist `break_sessions` and `break_dispositions`; show a banner;
   schedule position monitoring for the approved actions.
7. **Resume** is allowed when all positions are closed or explicitly adopted back into
   automatic management. Resuming does not automatically re-enter old trades.

Break never silently changes an action. Changing a disposition is an audited event.

### 5.2 Power OFF

- Stops all timers, WebSockets, workers, market sync and strategy evaluation.
- The dashboard remains available (HTTP server).
- If positions are open:
  - **Power OFF is blocked** until every position is exited or the user types an
    acknowledgement that exchange-side protective orders remain and local management will
    stop.
  - This is the approved behaviour, not a recommendation. PowerStation can still force-stop
    the process externally; the app cannot prevent that, and the next startup reconciles.
- Power OFF is not the same as Break. Break keeps managing approved positions; Power OFF
  stops local processes.

### 5.3 PowerStation stop

PowerStation bootouts the launchd job. HouseFly handles SIGTERM:

1. Stop new entries.
2. Cancel entry orders (not protective orders).
3. Flush DB/WAL; write a shutdown event.
4. Exit within 10 seconds; PowerStation force-stops after that.
5. On next start, reconcile before any trading.

---

## 6. Paper broker

- Simulated exchange with the same interface as live.
- Uses live public market data; fills at bid/ask + slippage; latency 250–750 ms; partial
  fills when size exceeds displayed depth; real fees; funding for perps; leverage and
  liquidation simulated for perps only.
- **Multi-asset wallet:** USD perps margin, INR spot cash, and spot coin quantities. A spot
  buy reduces INR and increases the coin balance; a sell does the reverse. Perps margin is
  separate from spot cash.
- **Spot** is long-only and fractional. Use the product's `min_order_size`,
  `max_order_size`, `underlying_precision` and quoting precision. Apply
  `zero_commission_on_buy` when the product record says so. Do not simulate funding or
  liquidation for spot. Do not deduct TDS; show a warning/estimate instead.
- **Perps** use contract sizing, funding, leverage, maintenance margin and liquidation.
- Paper wallet is a separate ledger. Deposits/withdrawals are simulated and labelled; they
  can target USD perps cash, INR spot cash, or (optionally) a coin balance.
- Every paper order/trade is marked `PAPER`; no paper result is ever displayed as live.
- Paper positions do not exist on Delta. There is no reconciliation with the exchange for
  paper positions; the paper broker is the source of truth.
- A paper session can be reset with an audit entry; historical paper trades can be retained
  or archived with a label.
- Combined equity is shown only when a USD/INR rate is configured; otherwise show the two
  wallet equities separately. The rate never changes trade-level P&L.

---

## 7. Live broker gate

Live ordering requires **all** of:

1. `DELTA_LIVE_TRADING_ENABLED=true` in `.env` (default absent/false).
2. API key and secret configured; key venue matches India production.
3. The key **authenticates** on a safe read-only request (`GET /v2/wallet/balances`).
   HouseFly never probes order permission with an order, not even an intentionally invalid
   one. Delta exposes no permission-introspection endpoint, so order permission cannot be
   proven locally; the exchange remains the final authority and rejects any order the key
   cannot place. Authentication failures (`invalid_api_key`, `invalid_signature`,
   `unauthorized_api_access`, etc.) are matched by exact Delta error code, never by
   substring.
4. User has armed live mode in Settings with a typed confirmation.
5. Risk limits approved and hash-valid.
6. Reconciliation clean; no orphans/unknown orders.
7. Public and private data fresh; clock skew <3s; trueIP proxy healthy.
8. At least one cell is `LIVE` and allocated.
9. Protective-order capability verified for the instrument (perps); spot order-size support
   verified for the pair.
10. The Paper/Live toggle shows **LIVE** in red, with the account balance and open exposure.

With the read-only key the user plans to provide, conditions 1 and 4 remain false and the
app stays in paper mode. This is a hard gate in code, not a UI preference. Live spot also
requires resolving the fractional `size` question; until then, live spot is blocked while
paper spot remains available.

---

## 8. Audit trail

Every one of these writes an immutable audit row: mode changes, live arming, risk-limit
changes, strategy promotions/demotions, allocation changes, break dispositions, manual
position actions, emergency stop/reset, reconciliation mismatches, order submissions and
terminal states, backup results, API/key failures, and configuration changes. Audit rows
include actor (`system`, `user`, `learning`), timestamp, entity, before/after, reason,
correlation id. Audit data is retained indefinitely and is exportable.
