# HOUSEFLY

**Status: v0.1.0 — M1–M11 complete plus funding-aware backtests, universe profitability and
full data visibility. Paper operation accepted; live locked with the read-only key.**

HOUSEFLY is a local, single-process crypto trading application for **Delta Exchange India**.
It trades **crypto perpetual futures and INR spot pairs**, runs at `http://127.0.0.1:5001`,
is started/stopped by **PowerStation**, and is paper-first with hard risk limits and a
read-only-key-safe live gate.

Current build: complete M1–M11 architecture including Delta REST/WebSocket clients,
market data cache, 15 rule-based strategies, 5 market regimes, Edge Score ranker,
hash-verified risk limits with SAFE MODE, cost- and funding-aware backtests, paper broker,
gated live broker, structured logs, SQLite migrations, and audit chain.

---

## The one-paragraph design

A Node.js 22 server owns the dashboard, SQLite database, Delta REST/WebSocket clients,
market-data cache, 15 rule-based strategies, 5 mathematical market regimes, an Edge Score
ranker, a risk engine, a paper broker, a gated live broker, and a learning loop.
PowerStation starts/stops the server process and owns OS-level lifecycle; within the running process, the
in-app Power engine controls background tasks (schedulers, polling, WebSockets) while the dashboard continues serving. Starting the process starts background data/strategy work (unless `powerOffByDefault` is configured); stopping it
stops everything. The **AutoTrader** button starts/stops only new-entry trading. **Take Break** stops new
entries, requires a disposition for every open position, and then continues managing
only what the user approved. All promotion, demotion, allocation, reconciliation,
backtesting, backup and notification work is automated, audited and visible.

**Process control is exclusive to PowerStation.** launchd is configured with
`RunAtLoad=false` and `KeepAlive=false`: only PowerStation bootstraps or boots out the
job. No in-app action, script or watchdog can start, stop or restart the process.

---

## Planning documents

| # | Document | Contents |
|---|----------|----------|
| 01 | [Master Plan](docs/01-MASTER-PLAN.md) | Objectives, verified facts, architecture, technology choices, folder tree, process/state model, milestones |
| 02 | [Delta API](docs/02-DELTA-API.md) | Verified endpoint inventory, auth, permissions, rate limits, WebSockets, data limits, gaps |
| 03 | [Strategies, Regimes & Edge](docs/03-STRATEGIES-REGIMES-EDGE.md) | 15 strategy catalogue, 5 regimes, Edge Score mathematics, promotion/demotion, allocation, idle-capital regime |
| 04 | [Backtest, Risk & Execution](docs/04-BACKTEST-RISK-EXECUTION.md) | Cost-realistic backtests, walk-forward, diagnostics, risk limits, order lifecycle, recovery, Break/Power semantics |
| 05 | [Database & Dashboard](docs/05-DATABASE-DASHBOARD.md) | SQLite schema, retention, tab-by-tab dashboard, charts, tables, notifications, status bar |
| 06 | [Security, Backup & Operations](docs/06-SECURITY-BACKUP-OPS.md) | Key handling, country/endpoint selection, trueIP/proxy, GitHub, TradingBackups, setup, recovery |
| 07 | [Testing, Milestones & Feature Register](docs/07-TESTING-MILESTONES.md) | Test plan, acceptance criteria, staged milestones, completion register rules |
| 08 | [Decisions, Assumptions & Automation](docs/08-OPEN-QUESTIONS-AUTOMATION.md) | Recorded decisions, technical verifications, assumptions, limitations, every automated action and its guardrails |
| 09 | [Implementation Log](docs/09-IMPLEMENTATION-LOG.md) | What was built, evidence, commands and deviations per milestone |

---

## Hard rules carried into implementation

1. **Capital preservation before profit.** No trade is forced. Idle is a valid state. The
   user explicitly accepted the Aggressive risk profile; the app still enforces every hard
   limit and shows the conflict warning.
2. **No single trade can promote or demote a strategy.** Rolling, statistically meaningful windows only.
3. **The learning engine cannot edit source code, risk-limit files, or hard limits.**
4. **Live mode is off by default.** A read-only Delta key can never send an order because
   live ordering additionally requires an explicit environment flag, a UI arming step, and a
   trading-permission key. Paper mode is always available.
5. **Never assume an order succeeded.** Every order is verified by exchange state; every
   restart reconciles orders, positions, fills and balances.
6. **Every automated action and every ranking change is logged with a reason.**
7. **No placeholder data or mock production features.** Simulations are labelled `PAPER`/`SHADOW`.
8. **A requirement is not complete because its UI exists.** It is complete only when tested and verified.

---

## Decision status

All planning questions are answered and recorded:

- Delta India only; **crypto perps + 4 INR spot pairs** (spot long-only)
- **Multi-asset paper wallet:** 10,000 USD perps + ₹100,000 spot + coin holdings
- **Aggressive risk profile, explicitly accepted:** 10% daily loss, 30% max DD, 2% risk/trade,
  10× perps leverage, 12 positions, 90% allocation, 80 trades/day
- Breaches **halt/suspend, never auto-flatten**
- trueIP **HTTP proxy**; credentials only in `.env`
- Read-only first key; live requires trading key + flag + manual arming
- 1 year of 15m + 1h for top 30 perps + all spot pairs
- Manual control during Break is **close-only**
- Open positions survive a PowerStation restart and are recovered; **nothing auto-flattens**
- Delta first-party `FUNDING:`/`MARK:`/`OI:` history; L2/spread modelled
- Spot TDS **not modelled**; warning shown

**Implementation is complete for paper operation (M1–M11 plus the visibility, process-control,
funding and universe-profitability follow-ups).** Live ordering remains locked pending a
trading-permission key and explicit arming. The full decision record is in
[Decisions](docs/08-OPEN-QUESTIONS-AUTOMATION.md); the build record is in the
[implementation log](docs/09-IMPLEMENTATION-LOG.md).
