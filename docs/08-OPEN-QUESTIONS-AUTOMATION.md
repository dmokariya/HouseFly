# 08 — Decisions, Assumptions, Limitations and Automation Register

**Status:** PLAN ONLY. All planning questions have been answered. The decisions below are
recorded for implementation. No code has been written yet.

---

## 1. Decisions recorded (2026-11-16)

| # | Decision | Answer |
|---|----------|--------|
| Q1 | Venue | **Delta Exchange India only.** No Global, no testnet unless explicitly reconfigured. |
| Q2 | Instrument scope | **Crypto perpetual futures + spot.** xStock/equity perps and options are display-only. |
| Q2a/Q2b | Wallet model | **Multi-asset paper wallet:** INR cash + spot coin balances + USD perps margin. Separate P&L; no hidden FX conversion. |
| Q3 | Starting paper balances | **10,000 USD** perps margin + **₹100,000** spot cash. |
| Q4/Q4a | Risk profile | **Aggressive, explicitly accepted:** 10% daily loss, 30% max drawdown, 2% risk per trade, 10× max perps leverage, 12 concurrent positions, 90% capital allocation, 80 trades/day. The capital-preservation conflict is recorded. |
| Q5 | Hard-loss behaviour | **Halt new entries and suspend; never auto-flatten.** Existing positions rely on their stops/targets and the user's decision. |
| Q6 | trueIP | **HTTP proxy required.** All Delta REST and WebSocket traffic egresses through it. Credentials live only in `.env`; never logged or displayed. |
| Q7 | First key | **Read-only, no trading permission.** Account-read permissions will be probed; live remains off. |
| Q8 | Live activation | **Automatic promotion to `LIVE_CANDIDATE`; one-time manual live arming; entries then automated.** |
| Q9 | API Explorer | **All 50 operations displayed; GETs fetched/displayed; POST/PUT/DELETE display-only.** |
| Q10/Q10a | Validation data | **1 year of 15m + 1h** for top 30 crypto perps + all 4 spot pairs; 4h/1d aggregated from 1h. |
| Q11 | Setup changes | **Approved:** private `dmokariya/HouseFly`, PowerStation entry, `com.housefly.server.plist`, backups under `TradingBackups/HouseFly/`. |
| Q12 | Manual control | **Close-only.** Automated exits stop; only closing the position is allowed; no stop/target editing. |
| Q13 | Power OFF with positions | **Blocked until every position is closed or the user types an acknowledgement that exchange-side stops remain.** |
| Q14/Q14a | Historical costs | **Use Delta first-party `FUNDING:`, `MARK:` and `OI:` history.** L2/spread is modelled from live data with 2×–3× stress. |
| Q15 | Notifications | **In-app + macOS + optional webhook.** |
| Q16 | Timezone | **IST display, UTC storage, 00:00 IST daily reset, UTC funding timestamps.** |
| Q17 | Trading hours | **24/7 with per-strategy session filters.** |
| Q18 | Paper fills | **Live L2 + bid/ask + 250–750 ms latency + partial fills + real fees/funding.** |
| Q19 | Spot TDS | **Not modelled.** The UI warns that live spot proceeds will be lower because Delta withholds TDS on sell. |

### 1.1 New findings recorded from the questions

- Delta’s official MCP server documents and we verified live: historical funding, mark price
  and open interest are available through `GET /v2/history/candles` with the symbol prefixes
  `FUNDING:<symbol>`, `MARK:<symbol>` and `OI:<symbol>`. These are first-party Delta data.
- Delta India spot is INR-quoted with only four live pairs: `BTC_INR`, `ETH_INR`, `SOL_INR`,
  `XRP_INR`. Observed spot fees are 0.1% maker/taker; product records also show
  `zero_commission_on_buy` and `deduct_tds_on_sell` for BTC_INR. Spot has no funding,
  leverage or liquidation.
- The real Delta wallet is multi-asset. The paper wallet therefore mirrors asset balances
  instead of forcing one currency.
- Spot order sizing needs verification: `product_specs.min_order_size` is `0.000001` BTC,
  while the documented order `size` is an integer. Paper will use fractional quantities;
  live spot order sizing is **VERIFY/BLOCKED** until a trading key allows a tiny test.

### 1.1a Plan review additions (2026-11-16)

Reviewed against the original brief; three changes adopted:

1. **Edge cell key extended** to `(strategy_id, regime, market_type)` — perps and spot
   have different fees, directionality and funding, so they must not share a score,
   gates, rank or allocation. Rank is percentile within the same state and market type.
   (Affects `docs/03` §4/§5, `docs/05` schema/Scorecard, `docs/07` checklist/F36.)
2. **Authentication probe** replaced the earlier trading-permission order probe (2026-11-18).
   Arming now performs a signed `GET /v2/wallet/balances`; HouseFly never sends an order to
   test permissions. Exact Delta error codes (`invalid_api_key`, `invalid_signature`,
   `unauthorized_api_access`, …) keep the gate closed. Order permission is enforced by the
   exchange at order time. (Affects `docs/04` live gate 3, `docs/02` gaps.)
3. **Funding-unit verification elevated to a hard M3 blocker** — a wrong unit changes
   funding costs 100× and invalidates every friction multiple and Edge Score; funding
   cells stay unscored until the unit is proven three ways. Ticker `oi_value` gets the
   same treatment (`oi × mark ≈ oi_value` cross-check). (Affects `docs/02`, `docs/04`
   §1.1, `docs/07` M3, this table.)

Removed: the redundant `flatten_on_max_drawdown` risk flag — `never_auto_flatten_on_breach`
is the single breach-behaviour flag (Q5).

### 1.2 Unresolved technical verification (not user preferences)

| Item | Why it matters | How it is resolved |
|------|----------------|--------------------|
| Trading-permission proof | No permission-introspection endpoint; a read only proves read access | **Never probe with an order.** Arming verifies authentication with `GET /v2/wallet/balances`; exact auth-error codes keep the gate closed. The exchange rejects orders the key cannot place. See live gate 3 |
| Read-only key account access | **RESOLVED 2026-11-16:** signed `GET /v2/wallet/balances` (200, 7 assets) and `GET /v2/positions/margined` (200, 0 positions) succeeded with the read-only key through the trueIP proxy | No permission matrix needed for reads. Live ordering stays blocked by key permission + env flag + manual arming |
| Spot `size` field for fractional orders | Integer schema conflicts with `min_order_size=1e-06` | Verify with a tiny live spot order only after a trading key is provided; paper uses fractional simulation |
| Funding candle units | Values look like percent per interval, not fractions; a wrong unit changes funding costs 100× and invalidates every friction multiple and Edge Score | **RESOLVED 2026-11-16.** Delta's own product sample proves the unit: ticker `fr=0.01` aligns with `annualized_funding=10.95` (0.01% × 3 funding intervals/day × 365 = 10.95). `FUNDING:` candle values are therefore **percent per funding interval**; the backtest divides by 100 and charges at each product interval. Regression-tested for long/short sign, interval accrual and no-history behaviour. `annualized_funding` is a maximum-allowed field, not the current rate |
| Ticker `oi_value` sanity | Live probe showed `oi == oi_value` for BTCUSD, which looks wrong (`oi_value` should be USD notional) | **M3 confirmed unreliable:** `oi × mark / oi_value ≈ 64,778`. OI is displayed as contracts and notional is computed as `oi × mark`; `oi_value` is never used for size or liquidity |
| WebSocket channel names | Docs use both `ticker`/`v2/ticker` and `candlestick_1m`/`candlesticks` | **Resolved 2026-11-16:** the public endpoint accepts `ticker`; `v2/ticker` returns "subscription forbidden on this invalid channel". Private `orders`, `positions`, `user_trades`, `margins` accepted. Channel names are logged from the subscription response |
| Proxy WebSocket support | `ws` needs an agent for HTTP CONNECT | **Resolved:** `https-proxy-agent` upgrade through trueIP works for both sockets |
| TDS live deduction | Not modelled in paper | Live spot P&L will be lower; show warning and a TDS sensitivity line in diagnostics |

### 1.3 Approved setup

- Private repo `dmokariya/HouseFly` (created only after explicit implementation go-ahead).
- PowerStation `apps.json` entry and `com.housefly.server.plist`.
- Backup path `TradingBackups/HouseFly/` (Google Drive syncs it externally).
- No secrets in the repo, DB, logs, backups or dashboard.

---

## 2. Assumptions

1. The user will provide a Delta India API key/secret in `.env`; the first key is read-only.
2. The trueIP HTTP proxy is available and stable; its credentials are stored only in `.env`.
3. The user's machine clock is NTP-synced; if not, the app blocks signed requests.
4. Port 5001 remains free; PowerStation owns start/stop.
5. The user accepts that paper results are simulations and do not guarantee live results.
6. Google Drive will sync `TradingBackups/` externally; HouseFly cannot verify Drive.
7. The private GitHub repo will be created under the authenticated `dmokariya` account.
8. The user will not run two HouseFly instances against the same DB.
9. Delta's API remains as documented; contract tests will catch drift.
10. Income-tax calculation is out of scope; TDS on spot sells is not modelled.
11. No strategy is guaranteed to pass validation; zero live strategies is a valid outcome.
12. The user explicitly accepted the Aggressive risk profile and its capital-preservation
    conflict; the app will still enforce every hard limit and show the warning in Settings.
13. Spot trading is long-only (you cannot short an INR spot pair). Short signals on spot are
    skipped; perps remain long/short.
14. The four live spot pairs may change; the app reads the product list at runtime.

---

## 3. Technical limitations (documented, not hidden)

| Limitation | Consequence | Mitigation |
|------------|-------------|------------|
| Historical funding is available only via the `FUNDING:` candle prefix (official MCP-documented, not in the main REST page) | Units must be verified before P&L use | Contract test + compare with a live funding transaction; treat values as percent per interval until confirmed |
| No historical L2 | Backtest spread/slippage is modelled | Current quote × stress + tick floor; label model |
| Candle cap 4,000 rows | Windowed backfill | Rate-limited windows |
| Current product list only | Survivorship bias | State the bias in diagnostics; conservative gates |
| Key permission ambiguity | Account reads may fail with read-only key | Permission probe; paper works; live blocked |
| No permission introspection | Cannot prove order access without an order | Env flag + typed arming + authenticated read probe; live off by default |
| Spot `size` field vs `min_order_size=1e-06` | Live fractional spot sizing may fail | Paper uses fractional quantities; verify with a tiny live order only after a trading key is provided |
| Spot TDS not modelled | Paper spot P&L is optimistic vs live | Warning in Paper Wallet/diagnostics; optional TDS sensitivity line; no tax filing |
| Spot is long-only | Short signals cannot be executed on spot | Skip or route to the matching perp only if the strategy explicitly allows it |
| HTTP proxy is a hard dependency | Proxy down → no Delta data/orders | Health check, no new entries, alert, REST/WS both routed through it |
| Deadman cancel_orders can cancel stops | Unsafe | Disabled by default; exchange-side protective orders |
| WS channel name inconsistency | Subscription may be rejected | Support documented names; log/verify |
| No server-time endpoint | Clock skew is estimated | HTTP Date header + 3s block |
| `better-sqlite3` is a native module | A future Node/OS update could break install | Verify at M1; fallback adapter to Node's built-in `node:sqlite` without schema changes |
| macOS notification permission | Notifications may be silent | In-app always; test button; health warning |
| Google Drive sync external | Backup may not leave the machine | Manifest/last-success display; user checks Drive |
| PowerStation can force-stop | Local management stops | Exchange-side protective orders; startup reconcile |
| xStock/options exist | Universe contamination if not filtered | Explicit crypto filter; display-only for others |
| No system can guarantee zero data loss | A crash before the latest backup can lose recent rows | SQLite WAL + frequent snapshots + retention; backup frequency is shown |

---

## 4. Automation register

Every automated action below has a trigger, guardrails, audit row, notification and a
dashboard location. “User-only” actions are listed separately and are never automated.

### 4.1 Startup / lifecycle

| # | Trigger | Automated action | Guardrails | Audit / UI |
|---|---------|------------------|------------|------------|
| A01 | Server start | Bind 127.0.0.1:5001; run migrations; integrity check | Refuse start on migration failure | Logs/Health |
| A02 | Server start | Verify risk-limit hash; SAFE MODE if tampered | Power forced OFF; no trading | Red banner, audit |
| A03 | Server start | Restore state (Power OFF, AutoTrader OFF, mode, break) | Default safe state | Status bar |
| A04 | Server start | Reconcile orders/positions/balances/fills | Block entries until clean | Reconciliation report |
| A05 | Power ON | Start public WS, market sync, universe, regime, shadow evaluation, scheduler | No live entries unless AutoTrader + gates | Status bar |
| A06 | Power OFF | Stop all timers/WS/workers; flush DB | Keep HTTP dashboard | Audit |
| A07 | AutoTrader ON | Enable entry loop | Power ON, not Break, not Emergency, risk OK | Audit |
| A08 | AutoTrader OFF | Disable new entries only | Position management continues | Audit |
| A09 | Take Break | Stop scanning/entries immediately; open disposition modal | Cannot enter Break until all positions have actions | Break audit |
| A10 | Break active | Manage only approved dispositions | No new entries | Break banner |
| A11 | Emergency Stop | Halt entries; cancel non-protective orders; keep stops | Optional flatten after typed confirmation | Critical alert |
| A12 | SIGTERM | Graceful shutdown: stop entries, cancel entry orders, flush DB | Protective orders remain | Shutdown event |

### 4.2 Market data and universe

| # | Trigger | Automated action | Guardrails | Audit / UI |
|---|---------|------------------|------------|------------|
| A13 | Power ON / every 30s | Update tickers via WS/REST | Stale >5s → no entries | Health |
| A14 | Every 5m | Refresh products/tickers; rescore perps + spot universe | Rate limiter; crypto/xStock filter; spot long-only; record reasons | Market tab |
| A15 | Every 15m / on demand | Backfill OHLCV plus `FUNDING:`/`MARK:`/`OI:` candles in 4,000-row windows | Ascending, dedupe, gap record, rate limit | Market/Logs |
| A16 | On funding WS/history sync | Store funding rate, next realization and historical funding candles | Stale >15m → funding strategies blocked | Market |
| A17 | Every regime bar close | Classify 5 regimes + confidence | Closed bars only | Strategies |
| A18 | On product status change | Mark instrument ineligible; block new entries; alert | Existing positions managed | Market/Health |

### 4.3 Strategies and decisions

| # | Trigger | Automated action | Guardrails | Audit / UI |
|---|---------|------------------|------------|------------|
| A19 | Every closed bar per strategy | Evaluate 15 strategies in shadow/paper/live across perps and spot (spot long-only) | Pure function, no future data | Signals log |
| A20 | Signal generated | Apply regime applicability, data freshness, universe filters | Record no-trade reasons | Strategies |
| A21 | Conflicting signals | Block opposing positions; choose by EdgeScore/rank | Portfolio conflict rule | Decision log |
| A22 | Signal passes filters | Risk sizing and pre-trade checks | All hard limits | Trades drawer |
| A23 | No signal | Do nothing; log reason | Never force a trade | Strategies |

### 4.4 Execution and protection

| # | Trigger | Automated action | Guardrails | Audit / UI |
|---|---------|------------------|------------|------------|
| A24 | Entry approved | Write intent; submit order with unique client ID | Idempotency; one in-flight/symbol | Orders |
| A25 | Order timeout/unknown | Query by client ID/history; never blind retry | Verify before resubmit | Orders/Health |
| A26 | Entry fill/partial | Protect filled qty (bracket or reduce-only SL/TP); protect first | Protection failure → close + halt | Critical alert |
| A27 | Every 15s live | Reconcile active orders/positions; every 60s balances/fills | Mismatch → halt entries | Reconciliation |
| A28 | Private WS event | Update local state; verify ambiguous events | Exchange truth for live | Orders/Positions |
| A29 | Restart | Adopt orphans, mark unknown orders, block duplicates | No replay of old signals | Recovery report |
| A30 | Stop/target hit | Close position; compute MFE/MAE, fees, funding, duration | Reduce-only | Trade History |
| A31 | Break disposition Exit Now | Submit close, verify fill | If fail → stay Pending, alert | Break modal |
| A32 | Break disposition Continue | Keep SL/TP/trailing/time/regime exits | No new entries | Break banner |
| A33 | Break disposition Manual | Stop automated exits; **close-only** manual control | Manual label; no stop/target editing; risk warnings | Trades |

### 4.5 Learning, Edge, allocation

| # | Trigger | Automated action | Guardrails | Audit / UI |
|---|---------|------------------|------------|------------|
| A34 | Trade closed | Update MFE/MAE, cell metrics, Edge Score | Verified fills only | Edge/Trades |
| A35 | Daily 00:00 IST | Evaluate cells, ranks, promotions/demotions | 3 consecutive evals; gates; hysteresis | Promotions log |
| A36 | Daily / score change | Recompute allocations per wallet | Caps; 10% cash buffer; correlation clusters | Allocations |
| A37 | No eligible cells in a wallet | Activate Idle Capital for that wallet; 0% live; shadow only | Existing positions managed | Banner |
| A38 | Eligible cells 3 days | Exit Idle Capital gradually for that wallet | Start at minimum allocation | Banner/audit |
| A39 | New strategy version | Run optimizer in worker; store SHADOW version | Ranges only; OOS; multiple-testing penalty | Strategies |
| A40 | Poor/negative result | Generate diagnostic report; preserve prior reports | No deletion/overwrite | Reports/notify |
| A41 | Risk breach | Suspend cells/strategy; halt entries; **never auto-flatten** | Hard limits; manual reset; protective stops remain | Critical alert |

### 4.6 Data, backup, notifications, health

| # | Trigger | Automated action | Guardrails | Audit / UI |
|---|---------|------------------|------------|------------|
| A42 | Every 6 h while Power ON / start / manual | SQLite VACUUM INTO snapshot; integrity; SHA-256; manifest | Never delete last good backup | Backups |
| A43 | Backup | Copy new reports; retain newest 14 snapshots; prune older | Exclude `.env` | Backups |
| A44 | Backup failure | Critical notification; keep prior backup; show overdue | No silent failure | Alert |
| A45 | Manual / status request | Report repository status; never auto-commit or auto-push | No secrets/data | Settings |
| A46 | Any important event | In-app notification; macOS; optional webhook | Dedupe/throttle; delivery status | Notification centre |
| A47 | Every request | Log API method/path/status/latency/weight/error | Redact secrets | API health |
| A48 | Every 30s | Update status bar health | SSE, fallback poll | Status bar |
| A49 | Log rotation | Daily/20MB; keep 90 days | No trade/audit loss | Logs |
| A50 | Weekly | DB integrity check on backup; vacuum monthly | Stop trading on corruption | Health |
| A51 | Every 60s while Power ON | Check trueIP HTTP proxy and egress IP | Proxy failure → no new entries, alert | Health/Settings |
| A52 | On spot fill | Update INR cash and coin balances; no funding/liquidation | Fractional quantities; zero-buy-commission if product says so | Paper Wallet |
| A53 | Initial + daily | Sync `FUNDING:`/`MARK:`/`OI:` history for eligible symbols | Rate limit; unit verification; gap record | Market/Reports |
| A54 | Daily / manual | Refresh USD/INR display rate only if combined equity is enabled | Never used to alter trade P&L; decimal stored | Wallet/Overview |
| A55 | On spot sell | Show a TDS warning/estimate; do not deduct from paper balance | Clearly labelled; no tax filing | Wallet/Diagnostics |

### 4.7 User-only actions (never automated)

- Choosing to start/stop the app via PowerStation.
- In-app Power ON/OFF.
- AutoTrader Start/Stop.
- Take Break and each position disposition (Exit/Continue/Manual).
- Paper/Live mode choice and live arming.
- Approving risk-limit changes.
- Deposit/withdraw in the **paper** wallets (USD perps, INR spot).
- Manual position close when in Manual control (close-only; no stop/target editing).
- Choosing to restore a backup.
- Creating/approving the GitHub repo, PowerStation entry, or key changes.

Everything else in the list above is automated and audited.

---

## 5. Approval status

All planning questions have been answered and recorded in §1. The remaining items are
technical verifications, not user preferences:

- fractional spot order sizing (blocks live spot);
- live TDS behaviour (not modelled; warning only);
- live trading permission (read-only key cannot order).

Resolved: read-only account reads, funding-candle units (percent per interval),
WebSocket channel names through the HTTP proxy.

**Implementation is complete for paper operation** (M1–M11 plus visibility,
PowerStation-only process control, funding-aware backtests and universe profitability).
Live ordering stays locked. The build record is in
[09-IMPLEMENTATION-LOG.md](09-IMPLEMENTATION-LOG.md).

