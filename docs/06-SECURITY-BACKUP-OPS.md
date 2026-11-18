# 06 — Security, Backup, Setup and Operations

**Status:** PLAN ONLY. Nothing has been installed, created remotely, or connected.

---

## 1. API key handling

### 1.1 Storage

- Keys live only in `/Users/dinesh/Documents/GitHub/HouseFly/.env`.
- `.env` is in `.gitignore` and is never copied into backups, logs, reports, the browser,
  or GitHub.
- `.env.example` contains names and comments only.
- File permissions: `chmod 600 .env`; the installer checks and warns if group/world-readable.
- The server loads `.env` at startup; the secret is held in memory only.
- No API key or signature is ever sent to the browser. The dashboard talks only to
  `127.0.0.1:5001`.
- Logs redact `api-key`, `signature`, `timestamp` bodies, and any field named `secret`,
  `token`, `authorization`, `cookie`.
- Error reports include request method/path/status/Delta error code, never headers.

### 1.2 Required variables (names only)

```dotenv
DELTA_REGION=india
DELTA_API_KEY=
DELTA_API_SECRET=
DELTA_LIVE_TRADING_ENABLED=false
DELTA_PROXY_URL=            # REQUIRED HTTP proxy for trueIP; secret, never log
DELTA_EXPECTED_EGRESS_IP=   # whitelisted IP shown in health
HOUSEFLY_PORT=5001
HOUSEFLY_TIMEZONE=Asia/Kolkata
HOUSEFLY_UI_TOKEN=          # optional local access token
HOUSEFLY_WEBHOOK_URL=       # optional notification webhook
```

- `DELTA_LIVE_TRADING_ENABLED=false` is the default. Live orders require this to be `true`,
  a UI arming step, and a key the exchange accepts for order placement. Arming proves only
  authentication (a signed read), never by submitting an order; a read-only key therefore
  cannot place an order because the exchange rejects it.
- The app never writes `.env` from the UI. Key changes are a manual file edit + restart.

### 1.3 Permission model

- Public market data requires no key.
- Account reads may require Read or Trading permission (docs conflict; see 02-DELTA-API.md).
- Order placement, cancellation, leverage and margin changes require Trading permission.
- HouseFly requests the **minimum** permissions. It never calls transfer, withdrawal,
  sub-account transfer, margin-mode, MMP, or close-all endpoints during normal operation.
- The API Explorer does not execute mutating endpoints.

### 1.4 Venue and country

- `DELTA_REGION=india` selects the India REST/WS hosts from 02-DELTA-API.md.
- On startup, a public `GET /v2/products` probe confirms the host is reachable.
- A signed account probe confirms the key works on that venue.
- If the key is a testnet key and the region is production (or vice versa), the app shows
  a blocking error and does not trade live.
- No geo-IP API is used. A wrong guess is worse than an explicit setting. The Settings tab
  shows the configured region and resolved hosts.
- `DELTA_REGION=testnet` is available for demo keys; paper trading still uses the internal
  simulator, not Delta demo accounts.

### 1.5 trueIP HTTP proxy

The user confirmed that trueIP is an **HTTP proxy** that must carry Delta REST and WebSocket
traffic. The proxy URL contains credentials; it is stored **only** in `.env` as
`DELTA_PROXY_URL` and is never logged, displayed, committed or backed up.

Implementation:

- REST: use `undici`'s `ProxyAgent` with the proxy URL. Every request (public and signed)
  goes through it.
- WebSocket: use `https-proxy-agent` with the `ws` client. If the proxy cannot carry the
  WebSocket, fall back to REST polling, show a degraded status, and block new entries until
  resolved.
- Health: every 60 seconds, verify the proxy is reachable and fetch the egress IP from
  `https://api64.ipify.org` (configurable/off). Compare with
  `DELTA_EXPECTED_EGRESS_IP`; show the IP in Health/Settings. Mismatch or proxy failure →
  no new entries, alert; public data may continue if it still works.
- On `ip_not_whitelisted_for_api_key`, display the IP returned by Delta and a link to the
  Delta API management page. Do not retry in a loop.
- The proxy password was shared in chat during planning; rotate it in the trueIP control
  panel after setup, then update `.env` and restart. Do not paste the new password into any
  document or log.
- The proxy is a hard dependency. If it is down, the app cannot reach Delta; the dashboard
  stays up, but trading is halted and the status bar shows red.

`VERIFY` at M2: proxy CONNECT for REST, WebSocket upgrade through the proxy, and the actual
egress IP as seen by Delta.

### 1.6 Local security

- Bind **only** `127.0.0.1:5001`; never `0.0.0.0`.
- No CORS; only same-origin dashboard requests.
- Optional `HOUSEFLY_UI_TOKEN`: if set, the browser must present it once; stored in an
  HttpOnly same-site cookie. Default off for convenience on a single-user Mac.
- State-changing requests require a same-origin header and a per-session CSRF token.
- No remote access, no port forwarding, no cloud tunnel in the default setup.
- PowerStation also binds locally; HouseFly does not expose itself to the LAN.

---

## 2. Code and database backup

### 2.1 Code on GitHub

- Local repo: `/Users/dinesh/Documents/GitHub/HouseFly`.
- Private GitHub repo: `dmokariya/HouseFly` (to be created with approval; `gh` is
  authenticated with `repo` scope).
- `.gitignore` excludes `.env`, `data/`, `node_modules/`, logs, DB, backups, reports with
  account data, and OS files.
- Code backup means: commits + push to the private repo. The app can show the last commit,
  last push, and dirty state. It does **not** auto-commit secrets or data.
- Nightly code backup: if there are committed changes not pushed, push them; if there are
  uncommitted source changes, alert rather than silently committing. A manual “Backup code
  now” button is available.
- No GitHub Actions or cloud CI required. Tests run locally.

### 2.2 Database backup (implemented)

Live DB: `data/housefly.db` (WAL). Never sync the live DB file with Google Drive; WAL +
cloud sync can corrupt it.

Backup destination:
`/Users/dinesh/Documents/TradingBackups/HouseFly/`

Layout (as built):

```
TradingBackups/HouseFly/
├── housefly-2026-11-16T09-51-17-256Z.db          SQLite snapshot (VACUUM INTO)
├── housefly-2026-11-16T09-51-17-256Z.db.manifest.json
│                                                   size, sha256, migrations, row counts,
│                                                   integrity, trigger, app version
└── (older snapshots per retention)
```

Process (in-process, while the app runs):

1. `VACUUM INTO` a snapshot file in the backup folder (WAL-safe, consistent).
2. `PRAGMA quick_check` on the snapshot (full check remains available for drill/manual).
3. SHA-256 and manifest written next to the file.
4. `backups` row recorded (status, size, hash, integrity, trigger).
5. Retention keeps the newest **14** snapshots (`config/app.json`); the newest good backup is
   never deleted.
6. Google Drive syncs the folder externally. HouseFly only creates the files; it cannot
   verify Google Drive.
7. Failures are recorded and sent as a **critical** notification; success is informational.

Schedule: the `backup` task runs immediately on Power ON and every 6 hours while Power is ON
(`backup.intervalMs`). “Backup now” is always available in Settings. If the app is off, no
backup runs until the next Power ON.

Restore drill (tested before completion):

- Settings → **Restore drill**, or `POST /api/backups/drill`.
- Copies the latest verified snapshot to a temporary file, runs `quick_check`, compares
  schema/migration count and row counts, deletes the temporary file, and audits the result.
- It never overwrites the live database.
- Manual restore of production still requires the app stopped, the current DB archived, the
  snapshot copied to `data/housefly.db`, WAL/SHM removed, then startup reconciliation. The app
  never auto-restores without explicit confirmation.

CLI: `npm run backup-now` performs an audited backup using the same service.

### 2.3 What is not backed up

- `.env` / secrets: deliberately excluded. The user must store keys in a password manager.
- Google Drive credentials/sync state: external.
- `node_modules`: reinstall from lockfile.
- Raw logs older than retention.

---

## 3. Setup (planned, after approval)

1. **Prerequisites:** Node 22, npm, git, gh, macOS. Verify `node -v`, `npm -v`, `gh auth status`.
2. **Clone/create repo:** create the private repo, add the remote, commit the plan and code.
3. **Install dependencies:** `npm ci` (production: `ws`, `better-sqlite3`, `undici`,
   `https-proxy-agent`, chart library; dev: Playwright optional). No global installs.
4. **Configure:** copy `.env.example` to `.env`, add the India read-only key, set
   `DELTA_LIVE_TRADING_ENABLED=false`, set the trueIP `DELTA_PROXY_URL` (secret), and
   `chmod 600 .env`. Never paste the proxy password into a ticket, doc or commit.
5. **Risk approval:** review `config/risk-limits.json`; the first run writes an approved
   hash after the user confirms. No trading until approved.
6. **Migrations:** `npm run migrate`; verify `PRAGMA integrity_check`.
7. **Seed/backfill:** run the market backfill (top 30 crypto perps + all 4 spot pairs,
   1 year of 15m/1h plus `FUNDING:`/`MARK:`/`OI:` history) and the initial
   backtest/walk-forward. This is a one-time CPU/network task; progress is visible.
8. **Paper validation:** start Power ON, AutoTrader OFF, review shadow/paper results. Do not
   arm live.
9. **Install launchd:** `scripts/install-launchd.sh`; verify
   `launchctl print gui/$(id -u)/com.housefly.server`.
10. **Add to PowerStation:** add the `apps.json` entry from 01-MASTER-PLAN.md; restart
    PowerStation; start HouseFly; verify `http://127.0.0.1:5001`.
11. **Notifications:** grant macOS notification permission; send a test.
12. **Backup:** run “Backup now,” verify the file and manifest in
    `TradingBackups/HouseFly/`; confirm Google Drive sync externally.
13. **Acceptance:** run the E2E suite and record results in the feature register.

---

## 4. Operational runbook

### 4.1 Daily

- Dashboard Overview: equity, daily P&L, open risk, alerts.
- Logs/Health: API, WS, clock, quota, backup, reconciliation.
- Edge Scorecard: any promotions/demotions and their reasons.
- If Idle Capital is ON: no action required; strategies are shadowing.

### 4.2 Starting/stopping

- **PowerStation** starts/stops the server. When stopped, the dashboard is unavailable and
  no local process runs.
- **In-app Power** starts/stops data/strategy workers while the dashboard stays up.
- **AutoTrader** starts/stops new entries only.
- **Take Break** stops new entries and requires position dispositions.
- **Emergency Stop** halts entries immediately, keeps protective orders, and optionally
  flattens.

### 4.3 Recovery after a crash

1. Start via PowerStation.
2. App runs migrations/integrity check.
3. If risk hash mismatch: SAFE MODE, Power OFF, red banner.
4. Reconcile orders/positions/balances/fills with Delta.
5. Orphan positions/unknown orders are shown; new entries remain blocked until resolved.
6. Check the last backup; restore only if the DB is corrupt, with explicit confirmation.
7. Review the audit/event log for the last actions before the crash.

### 4.4 Key rotation / IP change

- Key rotation: stop AutoTrader and Power, replace `.env`, restart, verify venue and
  permissions, re-arm live if intended.
- IP change: the app shows the new egress IP and the Delta error; update the whitelist;
  retry. Do not disable whitelisting.
- If the key is compromised: revoke it in Delta immediately, stop the app, rotate, audit
  the order/fill history.

### 4.5 Exchange outage / degraded mode

- Public data stale → no new entries; existing positions rely on exchange-side stops.
- Private data stale → no new entries; reconcile before resume.
- Delta `system_status` WS event and maintenance notices are displayed.
- The app never assumes an order was filled during an outage; it verifies after recovery.

### 4.6 Disk/database issues

- Disk <2 GB free: **planned, not implemented** (the 2 GB database-size alert is implemented).
- DB corruption: stop trading, back up the corrupt file, restore the latest verified
  snapshot, run integrity/reconciliation, then resume.
- WAL growth: checkpoint and vacuum; investigate long-running readers.

### 4.7 Uninstall

- Stop and remove the PowerStation entry.
- `launchctl bootout gui/$(id -u)/com.housefly.server`; remove the plist.
- Archive `data/` and `TradingBackups/HouseFly/` if desired.
- Revoke the API key in Delta.
- The app never deletes backups or audit data automatically.

---

## 5. Privacy and data

- No telemetry, analytics, fonts, CDNs or remote assets.
- Market data comes from Delta; egress IP check uses a public IP service (configurable/off).
- Notifications via macOS are local; webhook is optional and sends only the event text/data
  selected by the user.
- Account data stays in the local SQLite DB and local backups.
- Export is user-initiated; no automatic upload except the private GitHub code repo and the
  Google Drive folder the user controls.

---

## 6. Threat model (local, single-user)

| Risk | Mitigation |
|------|------------|
| Another local process reads `.env` | chmod 600, no keys in logs/browser, OS user account |
| Proxy credentials leak | Stored only in `.env`; never logged/displayed; rotate after setup |
| Browser page leaks key | keys never sent to browser; server-side signing only |
| Malicious website hits localhost API | bind 127.0.0.1, same-origin checks, CSRF token, optional UI token |
| Accidental live order | live flag + arming + trading key + red UI; read-only key cannot trade |
| Risk-limit tampering | hash verification, SAFE MODE, audit, no engine write path |
| Duplicate order after crash | client_order_id, query-before-retry, reconciliation |
| Backup corruption | VACUUM INTO + integrity_check + SHA-256 + retention + restore drill |
| Google Drive sync corrupts live DB | never sync live DB; only snapshots |
| GitHub leaks secrets | `.gitignore`, secret scan before commit, no `.env`/data |
| Key/IP change | explicit health errors, no retry loops, live block until fixed |

This is not a multi-user or internet-facing service. If remote access is ever desired, it
requires a separate security review; it is out of scope.
