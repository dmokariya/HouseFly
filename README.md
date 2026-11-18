# HouseFly — a paper-first Delta Exchange India crypto trading engine

> A local, single-process trading application for Delta Exchange India that refuses to place an order until the evidence and the risk limits both allow it.

**Status:** Active — paper operation accepted; live ordering stays locked behind a trading-permission key and explicit arming.

## What it is

HouseFly is a self-hosted Node.js application at `http://127.0.0.1:5001` for crypto perpetual futures and four INR spot pairs on Delta Exchange India. It keeps its own market-data cache, runs 15 rule-based strategies across five market regimes, ranks them with an Edge Score, sizes positions with a fixed-fractional risk engine, and executes into a paper broker with a multi-asset wallet. A hash-verified risk file, a hard kill switch and a gated live path sit between the strategies and any real order. PowerStation owns the process lifecycle; the app owns everything that happens inside it.

## Why I built it

Retail crypto strategies usually die on costs, funding and spread, not on signal quality. I wanted a system that models those explicitly, backtests with friction and a reserved holdout, and then keeps learning from its own forward paper results instead of from a chart I liked. Delta India was the venue because it offers perps and INR spot in one account, which makes the cost and settlement assumptions concrete rather than hypothetical.

The design constraint was capital preservation: no forced trades, idle is a valid state, breaches halt or suspend but never auto-flatten, and live mode is off by default. A read-only API key can never send an order, because live ordering needs three independent things: an environment flag, an authenticated key and a typed arming confirmation in the UI.

The build was AI-assisted under my direction. Architecture, strategy definitions, risk rules, review and every merge decision are mine, and the implementation log records what was verified against the live exchange.

## How it works

```text
src/server.js  (127.0.0.1:5001, loopback + Host/Origin + CSP guards)
   │
   ├── src/delta/        signed REST, public/private WebSockets, trueIP proxy,
   │                     clock skew and rate-limit guards
   ├── src/market/       candles, gap top-up, universe, indicators
   ├── src/strategies/   15 strategies → signals
   ├── src/engine/       regime, decision, autotrader, eligibility, break, power, scheduler
   ├── src/risk/         pre-trade caps, daily loss / drawdown halts, live gate
   ├── src/execution/    paper broker, gated live broker, quotes
   ├── src/backtest/     event-driven engine, walk-forward, optimizer, holdout, worker
   └── src/db/           better-sqlite3, numbered migrations, repositories, hash-chained audit
```

`src/bootstrap.js` is the boot sequence: config validation, logger, SQLite and migrations, integrity check, risk-limit hash verification, repositories, scheduler, then background work. A mismatch between `config/risk-limits.json` and its approved sha256 in `config/risk-limits.approved.json` forces SAFE MODE: background work stops and Power ON is rejected.

The dashboard in `web/` is nine tabs — Overview, Market, Strategies, Edge, Trades, Wallet, Settings, Logs, API Explorer — and reads only stored data. There is no in-app power button; stopping the process stops the work, and AutoTrader is a separate persisted user intent that decides whether new entries are allowed.

## Engineering log

**2026-11-16 → 2026-11-16** — **M1–M4: foundation through strategies**

- Built the loopback server, boot pipeline, SQLite migrations, append-only audit chain, JSON logging with secret redaction, health sampling and the launchd agent; SAFE MODE proven by flipping one byte in the risk file.
- Added the signed REST client through the trueIP proxy, public and private WebSockets, clock/rate guards, an egress check and a 50-operation API Explorer.
- Added market data, dynamic universe, indicators and five regimes, then the strategy framework and 15 shadow strategies.

**2026-11-16 → 2026-11-16** — **M5–M8: backtest, paper broker, edge and risk**

- Built the event-driven backtest with a cost model, walk-forward folds, an optimizer and diagnostics; the wider entry grid produced no promotable cell, which was recorded as negative evidence rather than tuned away.
- Added the paper broker, multi-asset wallet, manual and strategy trades, running/history views and Break mode with a required disposition per open position.
- Added Edge Score gating, rank and allocation, then the risk engine with pre-trade caps, daily-loss and drawdown halts, a typed emergency stop and a gated live path.

**2026-11-16 → 2026-11-17** — **M9–M11 and the reality pass**

- Completed the dashboard, logs, health, notifications, database backups with manifests, a restore drill and an end-to-end acceptance run covering a paper day and crash recovery.
- Made PowerStation the only process control, widened the universe to Delta India's real books, enforced universe eligibility inside AutoTrader, and added the universe audit plus a watch tier.
- Made backtests funding-aware, added the honest P&L strip and the no-trade explanation, and deepened the optimizer to tune entry parameters for all 15 strategies.

**2026-11-18 → 2026-11-18** — **Start time, browser tests and evidence gates**

- Moved the HTTP bind ahead of the boot backup so a start takes about 3 seconds instead of about 30, and added a real-Chrome E2E suite that immediately found a CSP violation and mobile overflow on the tab bar.
- Replaced the live order probe with a signed read, and made paper entries require the exact `(strategy, regime, market type)` backtest cell to pass `LCB > 0`, `PF ≥ 1.2` and friction ≥ 3×, with a documented tri-state bypass.
- Corrected the backtest report to state its true denominator, and fixed time-stop persistence, the once-only holdout cutoff and closed-candle handling.

**2026-11-18 → 2026-11-18** — **Audit fixes and backup staging**

- Closed audit findings across execution, risk limits, scheduling and security; added a scheduled gap-only candle top-up and aligned the paper-gate tests with the tri-state override.
- Moved backups outside the synced folder, added a wrapper and docs, and repointed every path to `Documents/Apps`.

## Hard problems and how I solved them

- **Proving a key is read-only without placing an order.** The first live probe sent a micro order, which would have been a real trade if accepted. I replaced it with one signed `GET /v2/wallet/balances`, changed error handling to match exact Delta rejection codes instead of substrings like `invalid`, and ignored the legacy `key_permission` value entirely. Result: arming proves authentication and nothing else; the exchange remains the final authority, and a read-only key cannot be mistaken for a trading one.
- **Paper entries needed evidence, not enthusiasm.** A completed backtest run was being treated as a green light even when the cell had too few trades or no cost model. I added `src/engine/eligibility.js`, which reads the latest completed run and gates the exact strategy/regime/market cell on a positive lower confidence bound, profit factor and friction multiple. Missing evidence fails closed; the report now names the regime-eligible denominator instead of inflating the sample.
- **Risk limits had to be tamper-evident.** Limits live in a JSON file, so an accidental edit could silently widen them. Approval writes a sha256 into a separate approved file, boot verifies it, and a mismatch drops the app into SAFE MODE with Power ON refused. Breaches halt or suspend entries and keep positions for a human decision; nothing auto-flattens, and the kill switch needs a manual reset.
- **A restart must not invent state.** Orders, positions, fills and balances are reconciled against the exchange on every start, open positions survive a process restart, and AutoTrader restores the user's last intent rather than resuming silently. Every automated action and ranking change lands in the hash-chained audit log, and `verifyChain()` detects a broken record.

## What I would do next

- Finish the live-arming preconditions already encoded in the risk file: 28 paper days and 100 trades per cell, with out-of-sample evidence for the exact cells that would trade.
- Model L2 depth and spread more precisely than the current quote snapshot, especially for the INR spot pairs where spreads dominate the edge.
- Add an offsite, encrypted copy of the SQLite backups and run the restore drill on a schedule rather than on demand.
- Decide whether spot TDS should be modelled; it is currently excluded and surfaced as a warning instead of a hidden assumption.

## Stack

- Node.js 22, ES modules, single process
- `better-sqlite3` with numbered SQL migrations, WAL and a hash-chained audit log
- `ws` for Delta public/private sockets, `undici` for REST, `https-proxy-agent` for the trueIP proxy
- `lightweight-charts` for the dashboard charts
- `node:test` for unit, integration and acceptance suites; `playwright-core` with system Chrome for browser E2E
- macOS `launchd` for the process, driven exclusively by PowerStation

## Running it

```bash
cp .env.example .env     # then fill in the values; never commit .env

npm start                # http://127.0.0.1:5001
npm test                 # unit + integration + browser E2E
npm run verify-delta     # signed connectivity and egress check
npm run audit-universe   # re-check every universe gate
npm run backtest-now
bash scripts/backup.sh   # zip + checksum published to TradingBackups/HouseFly
```

Configuration is split between `config/app.json` (ports, boot defaults, retention) and `config/risk-limits.json` (hash-approved limits). Secrets come from `.env` only:

| Variable | Purpose |
| --- | --- |
| `DELTA_API_KEY`, `DELTA_API_SECRET` | Delta credentials; a read-only key is enough for paper |
| `DELTA_PROXY_URL` | trueIP HTTP proxy used for all Delta traffic |
| `DELTA_LIVE_TRADING_ENABLED` | Must be `true` before arming is even possible |
| `DELTA_EXPECTED_EGRESS_IP` | Optional whitelisted egress check |
| `HOUSEFLY_ALLOW_GATED_PAPER` | Tri-state override for the paper backtest gate |
| `HOUSEFLY_PORT`, `HOUSEFLY_DATA_DIR`, `HOUSEFLY_LOG_LEVEL` | Optional local overrides |

Paper mode needs no API key at all. Live mode additionally requires a trading-permission key and a typed `ARM LIVE` confirmation in Settings.

Built with AI-assisted development under my direction.
