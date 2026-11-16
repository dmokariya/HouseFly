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
| Startup | `src/bootstrap.js` | config → logger → DB → migrations → integrity → risk hash → repositories → scheduler (stopped) → Power OFF |
| Config | `src/config.js`, `config/app.json`, `config/risk-limits.json`, `config/risk-limits.approved.json` | validation, `.env` reader, sha256 approval check |
| Power | `src/engine/power.js`, `src/engine/scheduler.js` | Power ON/OFF state machine; timers exist only while ON; Power OFF blocked with open positions unless typed acknowledgement; always boots OFF |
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
- Restart: migrations stay at 1, no duplicate schema, Power never auto-resumes.
- Headless screenshot captured at `/tmp/housefly-m1.png` for visual review.

### Decisions taken during implementation

- **Power always boots OFF**, even though `app_state` is persisted. This is stricter than a
  literal reading of "restore app_state" and prevents a crash/restart from resuming
  trading; the UI shows the boot policy as a passing check.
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

## M2 — connectivity pre-check (2026-11-16)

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

