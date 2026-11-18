# 02 — Verified Delta Exchange India API Reference

**Status:** Research complete for planning. Items marked **VERIFY** require a real key or
a test order before they can be marked implemented.

Sources read on 2026-11-16:

- `https://docs.delta.exchange/` (official documentation)
- `https://docs.delta.exchange/api/swagger_v2.json` (official OpenAPI/Swagger spec)
- Live public probes from this machine (`/v2/products`, `/v2/tickers`, `/v2/history/candles`)

---

## 1. Venue, country and endpoint selection

Delta runs separate venues:

| Venue | REST | Public WS | Private WS |
|-------|------|-----------|------------|
| **India (production)** | `https://api.india.delta.exchange` | `wss://public-socket.india.delta.exchange` | `wss://socket.india.delta.exchange` |
| India demo/testnet | `https://cdn-ind.testnet.deltaex.org` | `wss://socket-ind-pub.testnet.deltaex.org` | `wss://socket-ind.testnet.deltaex.org` |
| Global (not used) | `https://api.delta.exchange` | — | — |

**Decision:** default to `region=india`, configured in `config/app.json` and
`DELTA_REGION`. On startup, probe `GET /v2/products` and record the venue in the health
log. Keys are venue-bound: an India key must never be sent to Global or testnet.

**No geo-IP guessing.** Country is determined by explicit configuration, because a wrong
geo-IP guess would send a key to the wrong venue and fail (or worse, mix environments).
The Settings tab shows: configured region, resolved REST host, resolved WS hosts, probe
result, and a warning if they disagree.

`VERIFY`: whether the user's key is an India production key or an India demo/testnet key.
The app must refuse to start live trading if the key's venue does not match the configured
region.

---

## 2. Authentication

Every authenticated request sends:

| Header | Value |
|--------|-------|
| `api-key` | API key string |
| `signature` | hex HMAC-SHA256 |
| `timestamp` | Unix seconds, as a string |
| `User-Agent` | e.g. `housefly/0.1 node-22` (required; missing User-Agent can cause CDN 403) |
| `Content-Type` | `application/json` for bodies |

Signature prehash:

```
method + timestamp + requestPath + queryString + body
```

Example from the docs: `GET` + `1542110948` + `/v2/orders` + `?product_id=1&state=open` + ``.
The signature must reach Delta within **5 seconds**. The local clock must be NTP-synced.

Implementation requirements:

- Generate a fresh timestamp immediately before each request; never reuse.
- Sign the exact query string sent (stable ordering).
- Sign the exact body bytes sent (no whitespace changes after signing).
- Use constant-time comparison only where relevant; never log the secret or signature.
- On `SignatureExpired`, re-sync clock estimate and retry **once** with a fresh signature.
- On `Signature Mismatch`, do not retry blindly; log the request shape (redacted) and halt
  new signed operations until diagnosed.
- On `ip_not_whitelisted_for_api_key`, surface the returned IP, show it in Settings, and
  block live trading until the user updates the Delta whitelist.
- On `invalid_api_key`, disable authenticated features, keep public data working.

### 2.1 Permissions — **VERIFY**

The docs contain two statements:

- Troubleshooting: “Market data: requires Read Data permissions only. Orders, Positions,
  Wallets: requires Trading permission.”
- MCP section: “Account data: Required Read permission — read open positions, balances,
  the wallet ledger, active and past orders, own fills, leverage and preferences.”

These conflict. With a read-only key, positions/balances may or may not be readable.
The app must:

1. Attempt authenticated GETs at startup.
2. Show a permission matrix: `public market data`, `account read`, `order placement`.
3. If account read fails with `UnauthorizedApiAccess`, mark it **Blocked by key
   permissions**, keep paper trading and public data working, and explain that a key with
   the required permission is needed for live reconciliation.
4. Never infer “trade permission exists” from a successful read. There is no documented
   permission-introspection endpoint.

`VERIFY`: actual permission behaviour of the user's key (the first authenticated call
will answer this).

---

## 3. Rate limits, weights and retry policy

- Default quota: **20,000 weight per 5 minutes**, reset to full every 5 minutes.
- 429 response includes `X-RATE-LIMIT-RESET` (ms until next request).
- Product-level limit: **500 operations/second per product**. A batch of 50 orders counts
  as 50 operations.

| Weight | Endpoints |
|--------|-----------|
| 3 | Get products, tickers, order book, open orders, open positions, balances, OHLC candles |
| 5 | Place / edit / delete order, add position margin |
| 10 | Order history, fills, transaction logs |
| 25 | Batch order APIs |
| 1 | Most other endpoints |

HouseFly policy:

- A token-bucket limiter reserves weight **before** sending. It never exceeds 80% of the
  5-minute budget, leaving headroom for reconciliation and emergency actions.
- On 429: wait for `X-RATE-LIMIT-RESET` + jitter; do not hammer. Escalate if repeated.
- Public market data comes primarily from WebSocket; REST is for backfill and snapshots.
- Emergency order actions (cancel/protect) have reserved weight.
- Every request records method, path, status, latency, weight and error code in
  `api_requests` (retention 30 days).

Backfill budget example: 30 instruments × 1 year of 15m data = 30 × 9 requests
(4,000-row cap) = 270 requests × weight 3 = 810 weight — safe. Adding 4 spot pairs and
1h history is still well under the 20,000/5-minute budget. Fetching all 250 instruments ×
5 resolutions would be unnecessary and is not done.

---

## 4. Complete operation inventory (50 operations)

Source: official Swagger, plus the docs' option-chain and settlement notes. `Auth` = API
key required. `Tier` is the default HouseFly refresh tier. The API Explorer displays every
operation; only `GET` operations are invoked, and only on demand/daily. Mutating
operations are displayed with their schema and examples but **not executed** by Explorer.

### 4.1 Public market data

| # | Method | Path | Auth | Purpose | Tier |
|---|--------|------|------|---------|------|
| 1 | GET | `/v2/assets` | — | Asset list and deposit/withdraw status | T3 daily |
| 2 | GET | `/v2/indices` | — | Spot indices and constituents | T3 daily |
| 3 | GET | `/v2/products` | — | Product catalogue, fees, leverage, margins | T2 60s |
| 4 | GET | `/v2/products/{symbol}` | — | Single product details | on demand |
| 5 | GET | `/v2/products/?states=expired` | — | Expired products, including settlement prices | T3 daily |
| 6 | GET | `/v2/tickers` | — | All tickers: LTP, mark, bid/ask, volume, OI, funding snapshot | T1 30s |
| 7 | GET | `/v2/tickers/{symbol}` | — | Single ticker | on demand |
| 8 | GET | `/v2/tickers?contract_types=call_options,put_options&underlying_asset_symbols=...&expiry_date=...` | — | Option chain (docs variant of tickers) | T3 daily |
| 9 | GET | `/v2/l2orderbook/{symbol}` | — | Current L2 order book | T1 for selected symbols |
| 10 | GET | `/v2/trades/{symbol}` | — | Recent public trades | T1 for selected symbols |
| 11 | GET | `/v2/history/candles` | — | OHLC candles (max 4,000 rows/request); also `FUNDING:`/`MARK:`/`OI:` history | T2 backfill |
| 12 | GET | `/v2/history/sparklines` | — | Product history sparklines | T3 daily |
| 13 | GET | `/v2/stats` | — | Volume statistics | T3 daily |
| 14 | GET | `/v2/rate_limits/quota` | — | Current quota and reset time | T1 60s |

### 4.2 Orders

| # | Method | Path | Auth | Purpose | Explorer |
|---|--------|------|------|---------|----------|
| 15 | POST | `/v2/orders` | yes | Place order (limit/market/stop/bracket fields) | display only |
| 16 | DELETE | `/v2/orders` | yes | Cancel one order | display only |
| 17 | PUT | `/v2/orders` | yes | Edit price/size/stop | display only |
| 18 | GET | `/v2/orders` | yes | Active orders | T1 15–30s when live |
| 19 | DELETE | `/v2/orders/all` | yes | Cancel all open orders | display only |
| 20 | POST | `/v2/orders/batch` | yes | Batch create (up to 50) | display only |
| 21 | PUT | `/v2/orders/batch` | yes | Batch edit | display only |
| 22 | DELETE | `/v2/orders/batch` | yes | Batch delete | display only |
| 23 | POST | `/v2/orders/bracket` | yes | Place bracket order (SL/TP) | display only |
| 24 | PUT | `/v2/orders/bracket` | yes | Edit bracket order | display only |
| 25 | GET | `/v2/orders/{order_id}` | yes | Order by exchange id | on demand / verification |
| 26 | GET | `/v2/orders/client_order_id/{client_oid}` | yes | Order by client id | **idempotency check** |
| 27 | GET | `/v2/orders/history` | yes | Closed/cancelled orders | T2 when live |
| 28 | POST | `/v2/products/{product_id}/orders/leverage` | yes | Change leverage | display only |
| 29 | GET | `/v2/products/{product_id}/orders/leverage` | yes | Get leverage | T2 when live |

### 4.3 Positions

| # | Method | Path | Auth | Purpose | Explorer |
|---|--------|------|------|---------|----------|
| 30 | GET | `/v2/positions` | yes | Position for one product (`product_id` required) | T1 |
| 31 | GET | `/v2/positions/margined` | yes | All margined positions | T1 15–30s |
| 32 | PUT | `/v2/positions/auto_topup` | yes | Auto top-up setting | display only |
| 33 | POST | `/v2/positions/change_margin` | yes | Add/remove margin | display only |
| 34 | POST | `/v2/positions/close_all` | yes | Close all positions | display only (emergency only in execution engine) |

### 4.4 Trades, fills and wallet

| # | Method | Path | Auth | Purpose | Tier |
|---|--------|------|------|---------|------|
| 35 | GET | `/v2/fills` | yes | User fills by filters | T2 when live |
| 36 | GET | `/v2/fills/history/download/csv` | yes | Download fills CSV | T3 manual |
| 37 | GET | `/v2/wallet/balances` | yes | Wallet balances | T1 30–60s |
| 38 | GET | `/v2/wallet/transactions` | yes | Wallet ledger (funding, fees, transfers) | T3 daily |
| 39 | GET | `/v2/wallet/transactions/download` | yes | Download ledger | T3 manual |
| 40 | POST | `/v2/wallets/sub_account_balance_transfer` | yes | Sub-account transfer | display only |
| 41 | GET | `/v2/wallets/sub_accounts_transfer_history` | yes | Transfer history | T3 daily |

### 4.5 Account, heartbeats, sub-accounts

| # | Method | Path | Auth | Purpose | Tier |
|---|--------|------|------|---------|------|
| 42 | GET | `/v2/users/trading_preferences` | yes | Account trading preferences | T2 |
| 43 | PUT | `/v2/users/trading_preferences` | yes | Update preferences | display only |
| 44 | GET | `/v2/sub_accounts` | yes | Sub-accounts | T3 daily |
| 45 | PUT | `/v2/users/margin_mode` | yes | Change margin mode | display only |
| 46 | PUT | `/v2/users/update_mmp` | yes | Update MMP config | display only |
| 47 | PUT | `/v2/users/reset_mmp` | yes | Reset MMP | display only |
| 48 | POST | `/v2/heartbeat/create` | yes | Create deadman heartbeat | display only |
| 49 | POST | `/v2/heartbeat` | yes | Send heartbeat acknowledgement | engine only (if enabled) |
| 50 | GET | `/v2/heartbeat` | yes | List heartbeats | T2 |

**Note on settlement prices:** the docs' “Get product settlement prices” uses
`GET /v2/products/?states=expired`; there is no separate `/settlement_prices` path in the
Swagger spec. The Explorer will use the documented path.

**Note on option chain:** it is a query variant of `/v2/tickers`, not a separate path.
It is displayed for completeness; options are out of scope for trading.

---

## 5. WebSocket feed

### 5.1 URLs and limits

- Public: `wss://public-socket.india.delta.exchange`
- Private: `wss://socket.india.delta.exchange`
- 150 connections per 5 minutes per IP; exceeding gives HTTP 429. On 429, wait 5–10
  minutes before reconnecting.
- Connection is closed if there is no activity within 60 seconds. Send ping/heartbeat.
- Server heartbeat is 30 seconds when enabled.

HouseFly uses **one public connection** and **at most one private connection**, with
subscription multiplexing. Reconnect uses exponential backoff with jitter and a cap;
it never opens a new connection per symbol.

### 5.2 Subscribe / unsubscribe

```json
{
  "type": "subscribe",
  "payload": {
    "channels": [
      { "name": "v2/ticker", "symbols": ["BTCUSD", "ETHUSD"] },
      { "name": "l2_orderbook", "symbols": ["BTCUSD"] },
      { "name": "funding_rate", "symbols": ["all"] }
    ]
  }
}
```

The server replies with a `subscriptions` message listing accepted channels. Errors are
reported per channel. `["all"]` receives updates but no initial snapshot; HouseFly always
subscribes explicit symbols for channels that need a snapshot.

Public channels documented: `v2/ticker`, `ob_l1`, `ob_l2`, `ob_updates`, `trades`,
`mark_price`, `candlesticks`, `spot_price`, `spot_30mtwap_price`, `funding_rate`,
`product_updates`, `system_status`.

Private channels documented: `margins`, `positions`, `orders`, `user_trades`,
`v2/user_trades`, `portfolio_margins`, `mmp_trigger`.

The docs' sample also uses channel names `ticker` and `candlestick_1m`; the formal channel
list uses `v2/ticker` and `candlesticks`. HouseFly will support the documented formal
names and log a clear error if a subscription is rejected. **VERIFY** on first connection.

### 5.3 Private authentication

Send:

```json
{
  "type": "key-auth",
  "payload": {
    "api-key": "...",
    "timestamp": 1710000000,
    "signature": "HMAC_SHA256(secret, 'GET' + timestamp + '/live')"
  }
}
```

A successful response is `{"type":"key-auth","success":true,"status_code":200,...}`.
Authenticate before subscribing to private channels. If auth fails, fall back to REST
polling for account data and show the exact error.

### 5.4 Data freshness rules

- Public ticker/orderbook older than 5 seconds → no new entries.
- Private order/position feed disconnected → no new entries; existing positions rely on
  exchange-side protective orders; reconcile via REST.
- Funding rate older than 15 minutes → no new entries for funding-sensitive strategies.
- Clock skew > 3 seconds → no new signed requests; alert.

---

## 6. Key schemas used by HouseFly

### 6.1 Product (selected fields)

`id`, `symbol`, `description`, `contract_type`, `state`, `trading_status`,
`underlying_asset`, `quoting_asset`, `settling_asset`, `tick_size`, `contract_value`,
`contract_unit_currency`, `initial_margin`, `maintenance_margin`, `default_leverage`,
`max_leverage_notional`, `taker_commission_rate`, `maker_commission_rate`,
`annualized_funding`, `funding_method`, `product_specs` (includes
`rate_exchange_interval`, `funding_clamp_value`, `tags`, `top_tag`), `position_size_limit`,
`is_quanto`, `notional_type`.

For **spot** products, also read `product_specs.min_order_size`,
`product_specs.max_order_size`, `product_specs.underlying_precision`,
`product_specs.quoting_precision`, `product_specs.zero_commission_on_buy` and
`product_specs.deduct_tds_on_sell`. Spot examples observed:

| Pair | Quote | maker/taker | min size | max size | notes |
|------|-------|-------------|----------|----------|-------|
| `BTC_INR` | INR | 0.1% / 0.1% | 0.000001 BTC | 0.25 BTC | `zero_commission_on_buy=true`, `deduct_tds_on_sell=true` |
| `ETH_INR` | INR | 0.1% / 0.1% | product record | product record | verify |
| `SOL_INR` | INR | 0.1% / 0.1% | product record | product record | verify |
| `XRP_INR` | INR | 0.1% / 0.1% | product record | product record | verify |

Fee rates are decimal fractions (`0.0005` = 5 bps). Contract PnL for vanilla USD-margined
perps: `(exit - entry) × size × contract_value`, before fees/funding. Spot PnL is in INR:
`(exit - entry) × base_qty − fees` (before TDS, which is not modelled).

### 6.2 Ticker (selected fields)

`symbol`, `product_id`, `mark_price`, `close`, `open`, `high`, `low`, `volume`,
`turnover`, `turnover_usd`, `oi`, `oi_value_usd`, `quotes.best_bid`, `quotes.best_ask`,
`quotes.bid_size`, `quotes.ask_size`, `spot_price`, `timestamp`, `price_band`.

Used for liquidity/spread/funding filters and mark-to-market.

Spot tickers return `quotes: {}` and a display string `turnover_inr` (for example `"₹2.78L"`).
HouseFly derives INR turnover as `volume × close` and fetches L1 spread/depth from
`GET /v2/l2orderbook/{symbol}`. Spot tickers also have `mark_price: null`; `close` is the
traded price.

`VERIFY`: a live probe on 2026-11-16 returned `oi == oi_value` (both `612.328`) for
BTCUSD, which looks wrong — `oi_value` should be USD notional (`oi × mark_price`). M3 must
cross-check `oi × mark_price ≈ oi_value` across several products. If it fails, use `oi`
only, label `oi_value` unreliable, and never use it in the universe liquidity score.

### 6.3 Order

`id`, `client_order_id`, `product_id`, `product_symbol`, `size`, `unfilled_size`, `side`,
`order_type`, `limit_price`, `stop_order_type`, `stop_price`, `average_fill_price`,
`state` (`open`/`pending`/`closed`/`cancelled`), `reduce_only`, `time_in_force`,
`paid_commission`, `commission`, `created_at`, `updated_at`, `cancellation_reason`,
bracket fields.

`client_order_id` is unique across the user's open orders and max 32 characters. This is
the idempotency key.

### 6.4 Position

`product_id`, `product_symbol`, `size` (negative = short), `entry_price`, `margin`,
`liquidation_price`, `bankruptcy_price`, `realized_pnl`, `realized_funding`,
`realized_cashflow`, `unrealized_pnl`, `mark_price`, `margin_mode`, `auto_topup`,
`created_at`, `updated_at`, plus nested `product`. This endpoint covers **margined perps**;
spot holdings are wallet balances, not positions.

### 6.5 Fill

`id`, `order_id`, `product_id`, `product_symbol`, `size`, `price`, `notional`, `side`,
`role` (`taker`/`maker`), `commission`, `fill_type`, `created_at`, `settling_asset_symbol`.

### 6.6 Wallet balance

`asset_symbol`, `balance`, `available_balance`, `blocked_margin`, `order_margin`,
`position_margin`, `commission`, `cross_*`, `portfolio_margin`, `interest_credit`.

The response is an **array of assets** (INR, USD, coins). HouseFly mirrors this as a
multi-asset wallet; it never assumes one currency.

### 6.7 OHLC candle and history prefixes

`time` (seconds), `open`, `high`, `low`, `close`, `volume`. Maximum 4,000 rows per request;
newest-first; must be sorted ascending by HouseFly.

Delta’s official MCP server documents and we verified live that
`GET /v2/history/candles` also accepts symbol prefixes:

| Prefix | Meaning | Example |
|--------|---------|---------|
| `FUNDING:` | Historical funding-rate candles (perps) | `FUNDING:BTCUSD` |
| `MARK:` | Historical mark-price candles | `MARK:BTCUSD` |
| `OI:` | Historical open-interest candles | `OI:BTCUSD` |

These are first-party Delta data. Funding values appear to be **percent per interval**;
the unit must be confirmed against a live funding transaction before P&L use. Spot has no
funding or OI.

### 6.8 Spot products

Only four INR spot pairs are live: `BTC_INR`, `ETH_INR`, `SOL_INR`, `XRP_INR`. Spot is
long-only, has no funding, no leverage and no liquidation, and uses the same order endpoints
as perps. `settling_asset` is null; the quote asset is INR. Spot order `size` needs
verification because the documented field is an integer while `min_order_size` is `1e-06`.

---

## 7. Costs and funding

- **Fees:** `taker_commission_rate` and `maker_commission_rate` per product. Observed
  crypto perps: 5 bps taker / 2 bps maker typically; tokenized-equity perps: 2 bps/2 bps;
  spot pairs: 0.1% maker/taker, with `zero_commission_on_buy` on some pairs. Use the
  product values; never hardcode.
- **Funding:** `annualized_funding` is a current snapshot; `product_specs.rate_exchange_interval`
  is 28,800 seconds (8 hours) for observed perps. The `funding_rate` WS channel provides
  `fr` (rate), `nfr` (next funding realization, microseconds) and `fi` (interval seconds).
- **Historical funding:** use the first-party `FUNDING:<symbol>` candles. Values are
  treated as percent per interval until a live funding transaction confirms the unit; the
  app applies 1×/2×/3× stress in diagnostics. Actual funding is also read from position
  `realized_funding` and wallet transactions.
- **Historical mark/OI:** use `MARK:<symbol>` and `OI:<symbol>` candles for execution
  checks, regime features and diagnostics.
- **Spread:** no historical L2. Backtests use a per-instrument spread assumption derived
  from current live quotes, with a floor of one tick and a stress multiplier (default 1.5×).
  Forward paper uses live L2 depth and a latency/partial-fill model.
- **Slippage:** modelled from order size versus displayed depth; backtest floor 1 bps plus
  size impact; stress tested at 2×.
- **Liquidation:** use product maintenance margin and the exchange's
  `liquidation_price` for live perps. Spot has no liquidation. Paper perps compute an
  estimated liquidation price and reject trades whose stop is not sufficiently far from it.
- **Spot TDS:** not modelled (user decision). The UI/diagnostics show a warning that live
  spot proceeds will be lower because Delta withholds TDS on sell.

**Income tax is not handled.** The app reports net trading P&L and costs only.


---

## 8. Deadman switch — a deliberate caveat

The deadman switch can run `cancel_orders` after missed heartbeats. If HouseFly's
protective stop-loss orders are open, cancelling **all** orders would remove protection
from open positions. That is worse than doing nothing.

Decision:

- Deadman switch is **disabled by default**.
- Exchange-side protective orders (bracket or reduce-only stop/TP) are the primary
  crash-safety mechanism.
- If the switch is enabled later, it must be configured so it cannot cancel protective
  orders, or it must be paired with an automatic position close. The docs only document
  `cancel_orders` and `spreads`; this needs Delta confirmation.

`VERIFY`: whether Delta can scope deadman cancellation to entry orders only.

---

## 9. Documented gaps and limitations

| Gap | Consequence | Handling |
|-----|-------------|----------|
| Funding candles are not in the main REST documentation | Endpoint support is official via MCP but not obvious | Contract test; symbol prefix `FUNDING:`; verify units against a live funding transaction |
| No historical L2/spread | Backtest spread/slippage is modelled | Current spread snapshot + tick floor + stress; label as model |
| Candle API caps at 4,000 rows | Long histories need windowed requests | Windowed backfill with rate limiter |
| Current product list is current, not historical | Survivorship bias in universe tests | Conservative gates; note in diagnostics; retain all tested instruments |
| Key permission text conflicts | Read-only key may not read positions/balances | Authenticated read probe; paper works regardless; live blocked if reconciliation impossible |
| No permission-introspection endpoint | Cannot prove a key has order permission without trying an order | Never probe with an order. Arming verifies authentication with `GET /v2/wallet/balances` and requires `DELTA_LIVE_TRADING_ENABLED=true` plus typed UI arming; the exchange remains the final authority and rejects orders the key cannot place |
| Spot `size` integer vs `min_order_size=1e-06` | Live fractional spot orders may fail | Paper uses fractional quantities; verify with a tiny live order only after a trading key exists |
| Spot TDS not modelled | Paper spot P&L is optimistic vs live | Warning + sensitivity line; no tax filing |
| Spot is long-only | Short signals cannot execute on spot | Skip/log; perps remain long/short |
| HTTP proxy is a hard dependency | Proxy down → no Delta data/orders | Health check; halt entries; alert |
| Deadman `cancel_orders` can remove stops | Unsafe default | Disabled; exchange-side protective orders |
| `annualized_funding` is a snapshot | Funding can change materially | Use first-party funding history + live WS; stress |
| WebSocket channel naming inconsistency (`ticker` vs `v2/ticker`) | Subscription may be rejected | Support documented names, log rejection, verify on first connect |
| Testnet is a separate venue with separate keys | Cannot reuse India production keys | Region config; no mixing |
| No documented server-time endpoint | Clock skew check is indirect | Use HTTP `Date` header + tolerance; block signed requests if > 3s |

All gaps are recorded in [08-OPEN-QUESTIONS-AUTOMATION.md](08-OPEN-QUESTIONS-AUTOMATION.md)
with the decision required.
