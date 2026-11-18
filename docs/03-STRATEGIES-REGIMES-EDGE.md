# 03 — Strategies, Market Regimes, Edge Score, Promotion and Allocation

**Status:** PLAN ONLY. The 15 strategies below are a catalogue of hypotheses to test, not
a promise that all will trade. Strategies that fail validation remain in shadow/paper and
consume no capital. No strategy is forced to trade.

---

## 1. Design rules for every strategy

1. **Pure and deterministic.** `evaluate(ctx)` reads only closed candles, current
   ticker/order-book, funding and regime state; it returns a signal or `NONE`. It never
   places orders, writes files or mutates global state.
2. **No future data.** Signals are computed on closed bars. Execution happens on the next
   bar/open or with a documented latency.
3. **One position per (strategy, instrument).** Opposite positions on the same instrument
   by different strategies are blocked by the portfolio conflict rule.
4. **Every decision is logged**, including `NONE` with a reason (`no_signal`, `regime_mismatch`,
   `spread_too_wide`, `insufficient_history`, `risk_blocked`, etc.).
5. **Every strategy trades only in its applicable regimes.** It still evaluates in all
   regimes for shadow data; out-of-regime signals are recorded but cannot become live.
6. **Parameter ranges come from `config/strategies.json`**; defaults are versioned in the
   strategy source. Values change only through an optimizer run with OOS validation.
7. **No random if/else.** Conditions are explicit inequalities over named indicators and
   thresholds. Thresholds are configurable and documented.

### 1.1 Common interface

```js
// returns:
{
  signal: "LONG" | "SHORT" | "NONE",
  confidence: 0.0..1.0,
  entry: { type: "market" | "limit", price?: number },
  stop: { type: "price" | "atr", value: number },
  target: { type: "price" | "r_multiple" | "trail_atr", value: number },
  maxHoldMinutes: number,
  features: { ...named indicator values used... },
  reason: "human-readable rule that fired"
}
```

The framework rejects a signal if required features are missing or stale.

### 1.2 Common indicators

EMA(n), SMA(n), ATR(14), ADX(14) with +DI/−DI, RSI(2/14), Bollinger(20,2), Keltner(20,2×ATR),
Donchian(20/55), VWAP (session, UTC), z-score, realized volatility (30-bar log-return
standard deviation), volatility percentile (90-day), volume median(20), swing high/low,
prior-day high/low.

---

## 2. The 15 strategies

Timeframes are primary/context. “Regimes” are the cells in which the strategy may trade
live; it still shadows everywhere.

| ID | Name | Primary / context | Applicable regimes | Core hypothesis |
|----|------|-------------------|--------------------|-----------------|
| S01 | EMA Trend Continuation | 1h / 4h | BULL, BEAR | Trend persists; buy pullbacks to fast EMA in an established trend. |
| S02 | Donchian Breakout | 1h / 4h | BULL, BEAR, HIGH_VOL | New 20-bar extremes with volume continuation. |
| S03 | HTF Pullback Continuation | 15m / 4h | BULL, BEAR | 4h trend + 15m pullback resumes. |
| S04 | Keltner Continuation | 1h / 4h | BULL, BEAR, HIGH_VOL | Close outside ATR channel signals expansion continuation. |
| S05 | Volatility Squeeze Expansion | 1h / 4h | LOW_VOL, SIDEWAYS, HIGH_VOL | Compression precedes expansion; trade the first expansion. |
| S06 | Opening Range Breakout | 15m / 1h | HIGH_VOL, BULL, BEAR | Break of the first 30 minutes sets the session direction. |
| S07 | Failed Breakout Reversal | 1h / 4h | SIDEWAYS, HIGH_VOL | A break that closes back inside traps breakout traders. |
| S08 | Liquidity Sweep Reversal | 15m / 1h | SIDEWAYS, HIGH_VOL | Wick through a swing then close back inside = stop run. |
| S09 | RSI-2 Mean Reversion | 15m / 1h | SIDEWAYS, BULL, BEAR | Short-term extreme reverts to mean. |
| S10 | Bollinger Mean Reversion | 15m / 1h | SIDEWAYS, LOW_VOL | 2σ excursion without trend reverts. |
| S11 | VWAP Z-Score Reversion | 5m / 15m | SIDEWAYS, LOW_VOL | Intraday price stretched from VWAP reverts. |
| S12 | Cross-Sectional Momentum | 4h / 1d | BULL, BEAR | Relative strength persists across the universe. |
| S13 | Cross-Sectional Short-Term Reversal | 1h / 1d | SIDEWAYS, LOW_VOL | Recent relative losers rebound. |
| S14 | Funding Rate Extreme Fade | 1h / 4h | HIGH_VOL, BULL, BEAR | Crowded funding extremes mean-revert. |
| S15 | Prior-Day Range Fade | 1h / 1d | SIDEWAYS, LOW_VOL | Prior-day extremes reject in a range. |

The implementation labels the trend regimes `BULLISH` and `BEARISH`; this table uses the
short forms `BULL` and `BEAR`. They mean the same cells.

### 2.1 Spot applicability

HouseFly now trades **crypto perps + spot**. Spot is **long-only** and INR-quoted; it has no
funding, leverage or liquidation, and currently only `BTC_INR`, `ETH_INR`, `SOL_INR` and
`XRP_INR` are live.

- **Spot-eligible (long signals only):** S01–S11 and S15. A short signal on spot is logged
  as `SKIPPED_SPOT_LONG_ONLY`, never converted into a perp trade.
- **Perps-only:** S12 and S13 (cross-sectional strategies need short legs) and S14 (funding
  fade). They may use spot only if a future version explicitly defines a long-only variant;
  the default is perps.
- Spot fees are ~0.1% maker/taker, with `zero_commission_on_buy` on some pairs. This makes
  the 3× friction gate harder; many spot cells will remain shadow. That is the intended
  outcome, not a bug.
- Spot TDS is not modelled (user decision); the Edge Scorecard and diagnostics mark spot
  cells as **pre-TDS** and show a warning.
- Spot position sizing uses fractional base-asset quantities and the product's
  `min_order_size` / `max_order_size` / precision. It does not use leverage or liquidation.

### S01 — EMA Trend Continuation

- Long when `close > EMA200`, `EMA20 > EMA50 > EMA200`, `ADX14 ≥ 22`, `+DI > −DI`, and
  price pulls back to within `0.5 × ATR` of EMA20 then closes back above EMA20.
- Short is the mirror.
- Stop: swing low/high ± `1.5 × ATR`. Target: `2R` initial, then trail by `2 × ATR`.
- Time stop: 48 hours. Max one entry per pullback leg.
- Parameters: `ema_fast=20`, `ema_slow=50`, `ema_trend=200`, `adx_min=22`,
  `pullback_atr=0.5`, `stop_atr=1.5`, `rr=2.0`, `trail_atr=2.0`.
- Distinctness: the only strategy requiring a pullback **and** a full EMA stack **and**
  ADX trend confirmation.

### S02 — Donchian Breakout

- Long when `close > max(high[1..20])` and `close > EMA200` and
  `volume > 1.5 × median(volume,20)`; short when the mirror conditions hold.
- Stop: `2 × ATR`; target: `3R`; trail `2 × ATR`. Time stop: 72 hours.
- Parameters: `entry_lookback=20`, `trend_ema=200`, `volume_mult=1.5`,
  `stop_atr=2.0`, `rr=3.0`.
- Distinctness: pure price-channel breakout with volume confirmation; no pullback.

### S03 — HTF Pullback Continuation

- 4h trend filter: `EMA50 > EMA200` (bull) or reverse (bear).
- 15m pullback: price touches EMA20 or the 38.2% retracement of the last 4h impulse;
  entry when a 15m close reclaims the prior 15m high (long) or low (short).
- Stop: below the pullback swing ± `1.0 × ATR(15m)`. Target: `2R`.
- Time stop: 24 hours.
- Parameters: `htf_fast=50`, `htf_slow=200`, `pullback_zone_atr=0.5`, `stop_atr=1.0`, `rr=2.0`.
- Distinctness: multi-timeframe alignment; different trigger from S01 (15m reclaim vs
  1h EMA pullback).

### S04 — Keltner Continuation

- Long when `close` crosses above `EMA20 + 2×ATR20`, `EMA50 > EMA200`, and `ADX ≥ 18`.
- Short is the mirror. Stop: `1.5 × ATR` or mid-band, whichever is tighter but not closer
  than `0.75 × ATR`. Target: trail `2 × ATR`; initial `2.5R`.
- Time stop: 48 hours.
- Parameters: `kc_ema=20`, `kc_atr_mult=2.0`, `adx_min=18`, `stop_atr=1.5`, `trail_atr=2.0`.
- Distinctness: volatility-channel breakout with trend filter, not a fixed price channel.

### S05 — Volatility Squeeze Expansion

- Squeeze: Bollinger width `(upper−lower)/mid` percentile ≤ 20 over 100 bars.
- Expansion trigger: close outside the Bollinger band with `volume > 1.5 × median(20)` and
  `ATR14 > ATR14[1]`.
- Stop: `1.5 × ATR`; target `3R`; time stop 48 hours.
- Parameters: `bb_len=20`, `bb_mult=2.0`, `squeeze_pct=20`, `volume_mult=1.5`,
  `stop_atr=1.5`, `rr=3.0`.
- Distinctness: requires a prior compression regime; S02/S04 do not.

### S06 — Opening Range Breakout

- Define the opening range from the first 30 minutes of the UTC day (crypto trades 24/7;
  UTC is the documented session anchor). For instruments with exchange sessions, use the
  product's session open instead and label it.
- Long when close > OR high + `0.25 × ATR`, with volume confirmation; short mirror.
- Stop: opposite OR boundary. Target: `2R`. Time stop: end of UTC day.
- Parameters: `or_minutes=30`, `buffer_atr=0.25`, `rr=2.0`, `volume_mult=1.2`.
- Distinctness: time-defined range; no other strategy uses session open.

### S07 — Failed Breakout Reversal

- Long setup: intrabar high breaks the prior 20-bar high, but the bar closes back below
  that high by at least `0.1 × ATR`; next bar closes above the failed bar's midpoint.
  Short is the mirror.
- Stop: beyond the failed bar's wick ± `0.5 × ATR`. Target: mid-range or `2R`.
- Time stop: 24 hours.
- Parameters: `lookback=20`, `close_back_atr=0.1`, `stop_atr=0.5`, `rr=2.0`.
- Distinctness: trades the **failure** of a breakout; S02 trades the success.

### S08 — Liquidity Sweep Reversal

- Long setup: 15m low < prior swing low by at least `0.25 × ATR`, but close returns above
  the prior swing low, with `volume > 1.2 × median(20)` and a lower wick ≥ 50% of range.
  Short is the mirror.
- Entry next bar. Stop: beyond the sweep wick + `0.5 × ATR`. Target: `2R`.
- Time stop: 12 hours.
- Parameters: `swing_lookback=20`, `sweep_atr=0.25`, `volume_mult=1.2`,
  `wick_ratio=0.5`, `stop_atr=0.5`, `rr=2.0`.
- Distinctness: requires a **wick beyond a swing** and a close back inside; S07 requires
  a close back inside a **broken channel**. If their trade correlation exceeds 0.80 in
  validation, the allocator treats them as one risk cluster (not merged, but capped
  together).

### S09 — RSI-2 Mean Reversion

- Long when `RSI2 < 10` and `close > EMA200` (trend pullback) or `ADX < 20` (range);
  short when `RSI2 > 90` and the mirror conditions hold.
- Entry next bar. Stop: `2 × ATR`. Target: EMA20 or `1R`, whichever comes first.
- Time stop: 24 hours.
- Parameters: `rsi_len=2`, `rsi_low=10`, `rsi_high=90`, `stop_atr=2.0`, `target=ema20`.
- Distinctness: 2-period RSI extreme, not a band touch.

### S10 — Bollinger Mean Reversion

- Long when close < lower Bollinger band (20,2), `RSI14 < 30`, `ADX < 20`; entry on the
  first close back inside the band. Short is the mirror.
- Stop: `2 × ATR` beyond the extreme. Target: middle band.
- Time stop: 24 hours.
- Parameters: `bb_len=20`, `bb_mult=2.0`, `rsi_max=30`, `adx_max=20`, `stop_atr=2.0`.
- Distinctness: requires a band excursion **and** a close back inside **and** no trend.

### S11 — VWAP Z-Score Reversion

- Session VWAP from UTC 00:00. `z = (close − VWAP) / stdev(close − VWAP, 20)`.
- Long when `z ≤ −2`, `ADX < 20`; short when `z ≥ 2`. Exit at `z=0`.
- Stop: `2 × ATR`; time stop 4 hours (intraday).
- Parameters: `z_entry=2.0`, `z_exit=0.0`, `adx_max=20`, `stop_atr=2.0`.
- Distinctness: anchored to VWAP, not a moving average or band.

### S12 — Cross-Sectional Momentum

- Universe rank: 30-day return divided by 30-day realized volatility.
- Long the top decile (max 5), short the bottom decile (max 5), equal risk per position.
- Rebalance weekly (Monday 00:00 UTC). Stop: `3 × ATR` or 10% trailing, whichever first.
- Parameters: `lookback_days=30`, `rebalance_days=7`, `decile=0.1`, `max_positions=5`,
  `stop_atr=3.0`, `trail_pct=10`.
- Requires at least 10 eligible instruments; otherwise `NONE`.
- Distinctness: relative, market-neutral-ish ranking; no single-instrument trigger.

### S13 — Cross-Sectional Short-Term Reversal

- Rank by 5-day return. Long bottom decile, short top decile; hold 2–3 days.
- Stop: `2 × ATR`. Target: cross-sectional median return.
- Parameters: `lookback_days=5`, `hold_days=3`, `decile=0.1`, `stop_atr=2.0`,
  `min_universe=10`.
- Distinctness: short-horizon reversal of relative performance; S12 is 30-day momentum.

### S14 — Funding Rate Extreme Fade

- Compute funding z-score over the last 30 observations.
- Short when `z ≥ 2` and price is above EMA20 by `≥1 × ATR`; long when `z ≤ −2` and price
  is below EMA20 by `≥1 × ATR`.
- Stop: `2 × ATR`. Target: funding z returns to 0 or `1.5R`. Max hold: 3 funding intervals.
- Parameters: `z_entry=2.0`, `z_exit=0.0`, `extension_atr=1.0`, `stop_atr=2.0`, `rr=1.5`,
  `max_funding_periods=3`.
- **Not delta-neutral.** It is a directional fade of crowded funding, not an arbitrage.
  This is stated in the UI and diagnostics.
- Distinctness: positioning/funding signal; no other strategy uses funding.

### S15 — Prior-Day Range Fade

- Prior-day high/low from UTC daily candles.
- In `SIDEWAYS`/`LOW_VOL`, short a touch of prior-day high with a rejection wick
  (upper wick ≥ 50% of bar range and close back below the level); long the mirror.
- Stop: beyond the level + `0.5 × ATR`. Target: mid-range.
- Time stop: 24 hours.
- Parameters: `wick_ratio=0.5`, `stop_atr=0.5`, `target=mid_range`.
- Distinctness: daily reference levels; S10/S11 use statistical bands/VWAP.

### 2.1 Duplication control

S07/S08 are related but mechanically distinct (channel failure vs swing sweep). S01/S03/S04
are all trend continuations but use different triggers and timeframes. The validation
report computes pairwise trade correlation; pairs above 0.80 are treated as one risk
cluster for exposure and allocation. If a strategy adds no incremental OOS edge over its
cluster, it remains shadow and receives zero capital. This prevents “15 strategies” from
becoming 15 copies of the same trade.

### 2.2 Testing results

The catalogue defines version **1.0.0** logic and parameter ranges. The first full M5
validation (2026-11-16) ran 365 days over 16 symbols (12 perps + 4 INR spot) and produced
**63,485 trades across 119 cells**. No cell cleared the gates: every cell failed the 3×
friction multiple, 117 also failed the LCB, and several failed sample/consistency/stability.
The execution-parameter optimizer found only overfit candidates (S02: +6.52 IS expectancy,
−5.19 validation, adjusted p = 1.0), so nothing was promoted.

Stored reports: `data/reports/backtest-2.md` and `.json` (run #1 preserved). Every cell row
records the strategy version and parameter snapshot. Results are updated only by new runs;
old reports are never overwritten.

**Correction, 2026-11-18:** the original headline counted all 119 cells, but 61 can never
be eligible because the strategy is not allowed in that regime. The honest denominator for
that run was **58 regime-eligible cells**. A read-only review also found validation defects
(p-value calibration, no once-only holdout, incomplete trial count, sign-agnostic
stability, one-day purge, gap-through-stop fills, forming higher-timeframe bars). Those are
fixed in the engine.

**Corrected run #8 (365 days):** 86,239 trades, **129 cells, 62 regime-eligible, 0
live-eligible**. One cell, **S13/SIDEWAYS/perp**, now clears every gate except stability:
324 trades, net **3,982.84**, PF **1.77**, friction **5.65× / 4.38× / 3.58×** at 1×/2×/3×,
LCB **7.12**, DD **4.15%**, consistency **0.75**, stability **0.21** (one fold has negative
OOS expectancy). Its portfolio-constrained net is **−155.45**, so the standalone edge does
not survive the concurrency/allocation pass. It is a research candidate, not a promotion.
The optimizer adjusted p-value is **1.0** for all three scanned strategies; their
in-sample and validation signs still flip.

- data range and cost model;
- in-sample, validation, OOS and forward-paper trades, net P&L, PF, expectancy, DD,
  consistency, friction multiple, walk-forward efficiency;
- parameter stability and multiple-testing-adjusted p-value;
- pairwise trade correlation with the other 14 strategies;
- the verdict: `SHADOW`, `PAPER`, `LIVE_CANDIDATE`, `LIVE`, `SUSPENDED`;
- the exact gate(s) that failed.

No strategy is described as “profitable” until those results exist. A negative result is
kept and displayed, not deleted.

---

## 3. Market regime classification

### 3.1 Five regimes

| Regime | Definition (evaluated on closed 1h candles, 90-day lookback) |
|--------|----------------------------------------------------------------|
| `HIGH_VOL` | Realized-volatility percentile ≥ 80 **or** ATR% z-score ≥ 2 |
| `LOW_VOL` | Realized-volatility percentile ≤ 20 **and** ADX14 < 20 |
| `BULL` | `EMA50 > EMA200`, `close > EMA50`, `ADX14 ≥ 20`, `+DI > −DI`, and not HIGH_VOL |
| `BEAR` | `EMA50 < EMA200`, `close < EMA50`, `ADX14 ≥ 20`, `−DI > +DI`, and not HIGH_VOL |
| `SIDEWAYS` | Everything else (ADX < 20 or price between EMAs), not HIGH/LOW_VOL |

Priority is deterministic: extreme volatility overrides trend labels; low-volatility
range overrides sideways; trend requires ADX and DI agreement; otherwise sideways.

### 3.2 Confidence

For the chosen regime, confidence is a logistic function of the distance of the deciding
inputs from their thresholds:

- Trend: `0.5 + 0.5 × sigmoid( (ADX−20)/10 + |EMA50−EMA200|/ATR − 1 )`, clipped [0.5, 0.95].
- High vol: `0.5 + 0.5 × sigmoid( (vol_percentile−80)/10 )`, clipped [0.5, 0.99].
- Low vol: `0.5 + 0.5 × sigmoid( (20−vol_percentile)/10 )`, clipped [0.5, 0.99].
- Sideways: `0.5 + 0.5 × sigmoid( (20−ADX)/10 )`, clipped [0.5, 0.95].

The exact formula is implemented once in `src/engine/regime.js` and unit-tested. Every
decision stores `regime`, `confidence`, `trend_substate`, `vol_substate`, and the raw
inputs used.

### 3.3 Market vs instrument regime

- Single-instrument strategies use the **instrument** regime.
- Cross-sectional strategies (S12/S13) and portfolio risk use the **market** regime:
  BTC regime + ETH regime + breadth (% of eligible instruments above EMA50), combined by
  majority/confidence.
- Both are recorded. A strategy-regime Edge Score uses the regime that triggered the
  decision.

---

## 4. Edge Score (per strategy × regime × market-type cell)

A **cell** is `(strategy_id, regime, market_type)` where `market_type` is `perp` or
`spot`. Each cell has its own rolling performance, score, state and allocation. A cell
never inherits another cell's numbers.

Why market type is part of the key: perps and spot have fundamentally different economics
(perps: 5 bps fees, long/short, funding, leverage, liquidation; spot: ~0.1% fees,
long-only, no funding, INR-quoted). Pooling them would let strong perp numbers mask weak
spot numbers (or the reverse) and distort promotion and allocation. Spot cells apply the
same gates with their own friction, and many will legitimately remain in shadow after the
3× friction gate.

### 4.1 Rolling window

- Use the last **120 closed trades** or **90 days**, whichever is longer, with a minimum
  of **30 trades** for a preliminary score.
- Live eligibility requires ≥100 OOS/paper trades for that cell.
- Only closed trades with verified P&L count. Open trades are marked-to-market for risk,
  not for Edge Score.

### 4.2 Metrics (all net of costs)

For each closed trade: `net = gross − fees_entry − fees_exit − funding − spread_cost − slippage_cost`.

| Symbol | Definition |
|--------|------------|
| `N` | number of closed trades |
| `p` | win rate = wins / N |
| `PF` | profit factor = sum(positive net) / |sum(negative net)| |
| `avg_win` | mean positive net |
| `avg_loss` | mean absolute negative net |
| `payoff` | avg_win / avg_loss |
| `E` | mean net P&L per trade |
| `σ` | standard deviation of net P&L |
| `SE` | σ / √N |
| `LCB` | one-sided 90% lower confidence bound: `E − t(0.90, N−1) × SE` |
| `G` | mean **gross** P&L before all trading costs |
| `F` | mean total round-trip friction (fees + spread + slippage + funding; **spot excludes TDS**, which is not modelled) |
| `M` | friction multiple = `G / F` (require ≥ 3.0 by default) |
| `DD` | max peak-to-trough of the cell's cumulative net P&L, as % of its allocated capital |
| `K` | consistency = fraction of the last 8 weeks (with ≥3 trades) that had positive net P&L |
| `stability` | 1 − |E_in_sample − E_out_of_sample| / (|E_in_sample| + |E_out_of_sample| + ε), from walk-forward |

If `N < 30`, the cell is **unscored** and cannot leave shadow.

### 4.3 Formula

```
s_edge    = sigmoid(LCB / max(F, ε))           // reliability of net edge vs friction
s_pf      = clamp((PF − 1) / 1.0, 0, 1)
s_payoff  = clamp((payoff − 1) / 1.0, 0, 1)
s_win     = clamp((p − 0.40) / 0.20, 0, 1)
s_dd      = clamp(1 − DD / DD_limit, 0, 1)     // DD_limit from risk limits
s_cons    = clamp(K, 0, 1)
Q         = s_pf^0.25 × s_payoff^0.20 × s_win^0.10 × s_dd^0.20 × s_cons^0.25
C_n       = N / (N + 30)                       // sample-size confidence
EdgeScore = 100 × C_n × (0.60 × s_edge + 0.40 × Q)
```

Why this shape:

- The **lower confidence bound**, not the raw average, drives most of the score; a lucky
  small sample cannot score high.
- Friction is the denominator; an edge that is small relative to costs cannot score high.
- The geometric mean `Q` penalises any weak dimension (profit factor, payoff, win rate,
  drawdown, consistency) instead of letting a strong one hide a fatal one.
- `C_n` prevents 10-trade “edges” from ranking near 100-trade evidence.
- Drawdown uses the hard risk limit, so the score automatically becomes conservative if
  the user tightens risk.

### 4.4 Hard eligibility gates (separate from score)

A cell cannot be live unless **all** are true:

- `N ≥ 100` closed paper/OOS trades.
- `E > 0` and `LCB > 0`.
- `G / F ≥ 3.0` (configurable; the 3× threshold is in `config/edge.json` and documented
  in Settings).
- `PF ≥ 1.2`.
- `DD ≤ 20%` of allocated capital for live promotion; the hard suspension is at **30%**
  (Aggressive profile). This is a deliberate safety buffer inside the accepted profile.
- `K ≥ 0.5`.
- `stability ≥ 0.5`.
- Walk-forward pass and parameter-stability pass (see backtest doc).
- No unresolved critical execution or reconciliation incident in the last 14 days.

Failing a gate does not delete the strategy. It stays shadow/paper and keeps collecting
evidence. A single winning or losing trade never changes state because every gate is
computed on the rolling window and every transition requires multiple consecutive
evaluations.

### 4.5 Worked example

Cell S02/BULL/perp, N=120, `E=$36`, `σ=$180`, `SE=$16.4`, `LCB=$15.0`, `F=$12`, `G=$48`
(`M=4.0`), `PF=1.45`, `p=0.48`, `avg_win=$95`, `avg_loss=$62` (`payoff=1.53`), `DD=6.2%`,
`DD_limit=20%` (promotion gate), `K=0.62`.

```
s_edge=0.777, s_pf=0.45, s_payoff=0.53, s_win=0.40, s_dd=0.69, s_cons=0.62
Q=0.54, C_n=0.80
EdgeScore=100×0.80×(0.60×0.777+0.40×0.54)=54.6
```

Result: gates pass on friction and net edge, but the score is just below the live threshold
(55). The cell remains **PAPER** and keeps collecting. This is the intended behaviour:
profitable but not yet strong enough for real capital.

---

## 5. Promotion, demotion and suspension

### 5.1 States

| State | Capital | Entries | Evidence |
|-------|---------|---------|----------|
| `SHADOW` | 0 | Simulated only, no wallet impact | Backtest + shadow signals |
| `PAPER` | 0 live; paper wallet only | Paper orders | Walk-forward pass; forward paper |
| `LIVE_CANDIDATE` | 0 | Paper only | Paper gates passed; awaiting arming |
| `LIVE` | Allocated within caps | Real orders only if live armed | All gates + 3 daily evaluations |
| `SUSPENDED` | 0 new | Existing managed only | Risk breach or repeated failure |
| `RETIRED` | 0 | None | Replaced by a better version; preserved for audit |

New strategies always start in `SHADOW`.

### 5.2 Transitions

| From → To | Conditions | Timing |
|-----------|------------|--------|
| SHADOW → PAPER | Backtest + walk-forward gates pass for this cell | After validation run |
| PAPER → LIVE_CANDIDATE | ≥28 days and ≥100 paper trades in the cell; all hard gates; execution quality within model +20%; no critical incidents in 14 days | Daily evaluation |
| LIVE_CANDIDATE → LIVE | EdgeScore ≥55; `LCB>0`; rank in top 50% of eligible cells; 3 consecutive daily evaluations; master live armed; RW key verified; reconciliation clean | Daily evaluation + human arm |
| LIVE → PAPER (demote) | EdgeScore <40 for 3 consecutive daily evaluations, **or** `LCB<0` with N≥50 | Daily evaluation |
| Any → SUSPENDED | DD > limit, daily loss breach, risk breach, repeated execution failures | Immediate |
| SUSPENDED → PAPER | Cause resolved; recovery evidence ≥30 trades and positive net; manual reset for risk breaches | Daily + human reset |

**Rank** is the percentile of the cell's EdgeScore among all scored cells in the same
state **and the same market type** (perps rank against perps, spot against spot; which is
also the same wallet). It is a lightweight mathematical rank, not a hand-written rule.
Ties break by higher `LCB`, then lower `DD`, then larger `N`.

Every transition writes to `strategy_promotions` and `audit_log` with: timestamp, cell,
old/new state, score, rank, every metric, gate results, and a reason string. The Strategies
tab shows the full history. The user can see exactly why something moved.

### 5.3 Why a single trade cannot trigger a change

- Score uses a rolling window with a minimum N.
- LCB requires statistical confidence.
- Promotion/demotion requires **3 consecutive daily evaluations**.
- Risk breaches are the only immediate suspension, and they are caused by account-level
  loss/drawdown limits, not by one trade's P&L.
- A single trade can be inspected in the journal, but it cannot move a state by itself.

---

## 6. Capital allocation

### 6.1 Allocation vs risk

- **Allocation** is the maximum margin/notional budget for a cell.
- **Risk per trade** is the maximum loss if the stop is hit; it is capped by
  `risk_per_trade_pct` (Aggressive profile: **2.0% of the relevant wallet equity**) and is
  independent of allocation.
- Risk is measured **per wallet** (USD perps, INR spot). A combined-currency risk limit is
  optional and requires a documented FX rate; it is not the default.
- A cell may have a large allocation but take a small position because the stop is wide.
  It never forces the full allocation to be used.

### 6.2 Formula

For live cells only:

```
raw_i     = max(0, EdgeScore_i − 40) × regime_confidence_i × liquidity_factor_i
budget_i  = min(strategy_max, total_alloc × raw_i / Σ raw)
```

Constraints, all enforced after rounding to contract size:

- `Σ budget_i ≤ max_capital_allocation_pct × wallet equity` (Aggressive profile: **90%**).
- Per strategy ≤20% of wallet equity; per instrument ≤20%; per position notional ≤20%.
- Cash buffer ≥10% of each wallet at all times.
- Perps and spot have separate budgets; no cross-wallet borrowing or hidden FX conversion.
- Correlation clusters (pairwise trade correlation >0.80) share one exposure cap.
- Recompute daily and after every Edge Score update. Existing positions are not force-closed
  by a reduction; no new entries are allowed above the new cap.
- If no cell qualifies, allocation is zero and the Idle Capital Regime activates.

### 6.3 Position sizing

```
# Perps
risk_amount   = usd_wallet_equity × risk_per_trade_pct
stop_distance = |entry − stop|
qty_contracts = floor(risk_amount / (stop_distance × contract_value))
qty_contracts = min(qty_contracts, allocation_remaining / (entry × contract_value))
qty_contracts = min(qty_contracts, product.position_size_limit, liquidity_cap)

# Spot (long-only, no leverage)
risk_amount   = inr_wallet_equity × risk_per_trade_pct
qty_base      = risk_amount / stop_distance
qty_base      = min(qty_base, allocation_remaining / entry)
qty_base      = floor_to_precision(qty_base, underlying_precision)
qty_base      = min(qty_base, max_order_size, liquidity_cap)
```


Reject if `qty_contracts < 1`, if estimated liquidation distance is not at least
`liquidation_buffer_multiple × stop_distance`, or if the resulting notional exceeds any
hard cap. The calculation is shown in the trade detail so the user can audit it.

---

## 7. Idle Capital / Cash Preservation Regime

Activation:

- Evaluate all live-eligible cells daily and after each Edge Score update, **per wallet**
  (USD perps, INR spot).
- If a wallet has **no** cell with positive net expectancy after costs with `LCB>0` and the
  hard gates, that wallet enters **IDLE_CAPITAL** (0% new live allocation for that wallet).
- If both wallets are idle, the global banner says **IDLE CAPITAL — all live entries off**.
- In IDLE_CAPITAL: no new live entries for the affected wallet; every strategy continues
  evaluating in shadow/paper with zero capital; existing positions continue under their
  predefined risk/exit rules.
- The dashboard shows a persistent banner with the reason and the last evaluation metrics.

Exit:

- At least one cell in that wallet passes the live gates for **3 consecutive daily
  evaluations**.
- Then allocation resumes gradually for that wallet (start at the minimum allocation, not
  the full formula, for the first 3 days).
- Every activation/exit is recorded with the cells that failed and why.

This regime prevents the “trade to stay active” failure mode. Doing nothing is a valid,
automated decision.

---

## 8. Learning engine boundaries

The learning engine may:

- Compute metrics, Edge Scores, ranks, allocations, consistency, drawdown, MFE/MAE.
- Write score/rank/allocation history and diagnostic reports.
- Propose new strategy parameter versions through the controlled optimizer, which runs
  in the backtest worker and stores a new version in `SHADOW`.
- Compare active and inactive strategies continuously.

The learning engine may **not**:

- Modify source code, config files, risk limits, or the strategy interface.
- Override a hard risk limit or increase leverage/concurrency.
- Promote a cell without the gates above.
- Delete losing strategies or hide their results.
- Change historical trades, scores, or reports.
- Use future data or the OOS/forward period for parameter selection.

These boundaries are enforced by module boundaries and tests: `learning/*` has no write
access to `config/*`, and a test asserts that no learning module imports the config writer.

---

## 9. Strategy versioning

- Every strategy has `strategy_id` + `version` + `params_hash` + `code_hash`.
- A new parameter set creates a new version; old versions and their trades/reports remain.
- The Strategies tab can compare versions side by side (same cell, same period, same costs).
- A version that is not live still evaluates in shadow and is visible.
- “Improvement” is only accepted if it beats the previous version on **unseen** OOS data
  with the multiple-testing penalty applied. A better in-sample curve is not enough.
