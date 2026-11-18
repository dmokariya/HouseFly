# HouseFly — a crypto trading engine that spends nothing until the edge survives costs

> A local, single-process trading application for Delta Exchange India that refuses to place an order until the evidence and the risk limits both allow it.

**Status:** Active — paper operation accepted; live ordering stays locked behind a trading-permission key, an environment flag and typed arming.

## The problem

Retail crypto strategies usually die on costs, funding and spread rather than on signal quality. Most backtests treat those as noise, so a strategy that looks strong on a chart is already negative once it pays for its own entries. The second exposure is operational: a process that can send an order at three in the morning, restart itself and carry a position through a drawdown is a liability whatever its win rate says.

Who pays is the person whose capital is on the venue. The obvious substitute — a broker screen and a gut feel about funding — cannot tell you whether the setup survived friction, and it never keeps a record of the setups that did not.

## What it is

HouseFly is a self-hosted Node.js application on `http://127.0.0.1:5001` for crypto perpetual futures and four INR spot pairs on Delta Exchange India. It keeps its own market-data cache, runs 15 rule-based strategies across five market regimes, ranks them with an Edge Score, sizes positions with a fixed-fractional risk engine, and executes into a paper broker with a multi-asset wallet. A hash-verified risk file, a hard kill switch and a gated live path sit between the strategies and any real order.

The number that matters came from the corrected full-year run: 86,239 trades across 129 cells, 62 of them regime-eligible, and **0 live-eligible**. One cell, `S13/SIDEWAYS/perp`, cleared every gate except stability and then went to a net **−155.45** once concurrency and allocation were applied. That is the engine working, not failing.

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
   └── src/db/           better-sqlite3, numbered migrations, hash-chained audit
```

`src/bootstrap.js` is the whole boot sequence: config validation, logger, SQLite and migrations, integrity check, risk-limit hash verification, repositories, scheduler, then background work. A mismatch between `config/risk-limits.json` and its approved sha256 in `config/risk-limits.approved.json` forces SAFE MODE — background work stops and Power ON is refused.

The dashboard in `web/` is nine tabs — Overview, Market, Strategies, Edge, Trades, Wallet, Settings, Logs, API Explorer — and reads only stored data. There is no in-app power button: stopping the process stops the work, and AutoTrader is a separate persisted intent that decides whether new entries are allowed.

## Engineering log

**2026-11-16 → 2026-11-16** — **M1–M4: foundation through strategies**

- Built the loopback server, boot pipeline, SQLite migrations, append-only audit chain, redacted JSON logging, health sampling and the launchd agent; proved SAFE MODE by flipping one byte in the risk file.
- Added the signed REST client through the trueIP proxy, public and private sockets, clock and rate guards, an egress check and a 50-operation API Explorer.
- Added market data, a dynamic universe, indicators and five regimes, then the strategy framework and 15 shadow strategies.

**2026-11-16 → 2026-11-16** — **M5–M8: backtest, paper broker, edge and risk**

- Built the event-driven backtest with a cost model, walk-forward folds, an optimizer and diagnostics. The first full-year grid produced no promotable cell, recorded as negative evidence instead of being tuned away.
- Added the paper broker, multi-asset wallet, manual and strategy trades, and Break mode with a required disposition per open position.
- Added Edge Score gating, rank and allocation, then the risk engine with pre-trade caps, loss and drawdown halts, a typed emergency stop and a gated live path.

**2026-11-16 → 2026-11-17** — **M9–M11 and the reality pass**

- Completed the dashboard, logs, health, notifications, database backups with manifests, a restore drill and an acceptance run covering a paper day and crash recovery.
- Made PowerStation the only process control, widened the universe to Delta India's real books, enforced universe eligibility inside AutoTrader and added the universe audit plus a watch tier.
- Made backtests funding-aware, added the P&L strip and the no-trade explanation, and deepened the optimizer to tune entry parameters for all 15 strategies.

**2026-11-18 → 2026-11-18** — **Start time, browser tests and evidence gates**

- Moved the HTTP bind ahead of the boot backup so a start takes about three seconds instead of about thirty, then added a real-Chrome E2E suite that immediately found a CSP violation and a mobile overflow.
- Replaced the live order probe with a signed read, and made paper entries require the exact `(strategy, regime, market type)` cell to pass `LCB > 0`, `PF ≥ 1.2` and friction ≥ 3×, with a documented tri-state bypass.
- Corrected the backtest report to state its true denominator, and fixed time-stop persistence, the once-only holdout cutoff and closed-candle handling.

**2026-11-18 → 2026-11-18** — **Audit fixes and backup staging**

- Closed audit findings across execution, risk limits, scheduling and security; added a scheduled gap-only candle top-up and aligned the paper-gate tests with the tri-state override.
- Moved backups outside the synced folder, added a wrapper and docs, and repointed every path to `Documents/Apps`.

## Hard problems and how I solved them

- **Proving a key is read-only without placing an order.** The first live probe sent a micro order, which would have been a real trade if accepted. I replaced it with one signed `GET /v2/wallet/balances`, matched exact Delta rejection codes instead of substrings like `invalid`, and ignored the legacy `key_permission` value. Arming now proves authentication and nothing else; the exchange stays the final authority.
- **Paper entries needed evidence, not enthusiasm.** A completed backtest was being treated as a green light even when the cell had too few trades or no cost model. `src/engine/eligibility.js` reads the latest completed run and gates the exact strategy/regime/market cell on a positive lower confidence bound, a profit factor and a friction multiple. Missing evidence fails closed.
- **Risk limits had to be tamper-evident.** Limits live in a JSON file, so an accidental edit could widen them silently. Approval writes a sha256 into a separate file, boot verifies it, and a mismatch drops the app into SAFE MODE. Breaches halt or suspend entries and leave the position for a human; nothing auto-flattens, and the kill switch needs a manual reset.
- **A restart must not invent state.** Orders, positions, fills and balances reconcile against the exchange on every start, open positions survive a restart, and AutoTrader restores the last intent rather than resuming silently. Every automated action lands in a hash-chained audit log, and `verifyChain()` detects a broken record.

## What it cost and what it returned

**Cash:** not recorded in the repo. The inputs are a Delta Exchange India account, a read-only key and a proxy; no data subscription and no paid signal service.

**Time:** 37 commits across 16–18 November 2026, in eleven milestones plus the follow-up passes on universe, funding and evidence.

**Revenue:** none, by design. No live order has been sent, so there is no P&L to report. The paper wallet is 10,000 USD on perps and ₹100,000 on spot — simulated money, labelled as such everywhere.

**Return:** a negative result with a number attached, which is the deliverable: 129 cells tested, 62 regime-eligible, none live-eligible. The one candidate that cleared every gate but stability carried PF 1.77 and a 4.15% drawdown, and still lost money once portfolio constraints were applied. The optimizer's adjusted p-value was 1.0 for all three scanned strategies, with in-sample and validation signs flipping on every one. Fifteen strategies and none currently pays for its own spread. No live edge is claimed, and the arming thresholds — 28 paper days and 100 trades per cell with out-of-sample evidence — have not been met.

## What I would do differently

- My first test of a read-only key placed an order. The probe should never have been able to trade, and the fact that it was caught by review rather than by the design is the part I would change.
- I built fifteen strategies before running a cost model that could have told me the answer in an afternoon. The cost model should have come with the first strategy, not after eleven milestones.
- I treated a completed backtest as permission. The eligibility gate now fails closed, but it was added after a positive-looking run was already on screen.
- Live ordering is encoded, tested and unreachable, so the live path has never run against the venue. I would rather have set a date, met the arming thresholds on paper and either armed it or deleted it.

## Stack

- Node.js 22, ES modules, single process
- `better-sqlite3` with numbered SQL migrations, WAL and a hash-chained audit log
- `ws` for Delta public and private sockets, `undici` for REST, `https-proxy-agent` for the trueIP proxy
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

Configuration is split between `config/app.json` (ports, boot defaults, retention) and `config/risk-limits.json` (hash-approved limits). Secrets come from `.env` only, by name: `DELTA_API_KEY`, `DELTA_API_SECRET`, `DELTA_PROXY_URL`, `DELTA_LIVE_TRADING_ENABLED`, `DELTA_EXPECTED_EGRESS_IP`, `HOUSEFLY_ALLOW_GATED_PAPER`, `HOUSEFLY_PORT`, `HOUSEFLY_DATA_DIR`, `HOUSEFLY_LOG_LEVEL`.

Paper mode needs no API key at all. Live mode additionally requires a trading-permission key and a typed `ARM LIVE` confirmation in Settings.

Built with AI-assisted development under my direction.
