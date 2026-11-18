import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createApp } from '../../src/server.js';
import { makeTempRoot, removeTempRoot } from '../helpers/temp-root.js';

async function bootFrom(root) {
  const app = createApp({
    rootDir: root,
    env: { NODE_ENV: 'test', HOUSEFLY_DISABLE_NETWORK: '1' },
  });
  const address = await app.listen(0, '127.0.0.1');
  return { app, base: `http://127.0.0.1:${address.port}`, port: address.port };
}

async function boot(options = {}) {
  const root = makeTempRoot(options);
  const instance = await bootFrom(root);
  return { root, ...instance };
}

async function json(base, path, init) {
  const res = await fetch(`${base}${path}`, {
    headers: { 'Content-Type': 'application/json' },
    ...init,
  });
  const body = await res.json().catch(() => ({}));
  return { res, body };
}

test('cold start: engine starts with the process, WAL is on, dashboard and assets serve', async (t) => {
  const { root, app, base } = await boot();
  t.after(async () => {
    await app.close();
    removeTempRoot(root);
  });

  const { res, body } = await json(base, '/api/status');
  assert.equal(res.status, 200);
  assert.equal(body.ok, true);
  assert.equal(body.status.power.power, 'on');
  assert.equal(body.status.power.safeMode, false);
  assert.equal(body.status.power.scheduler.running, true);
  assert.equal(body.status.autoTrader, 'off');
  assert.equal(body.status.risk.ok, true);
  assert.equal(body.status.data.journalMode, 'wal');
  assert.ok(body.status.data.migrations >= 11);
  assert.equal(body.status.app.mode, 'paper');
  assert.equal(body.status.env.hasApiKey, false);
  assert.equal(body.status.server.host, '127.0.0.1');

  const page = await fetch(`${base}/`);
  assert.equal(page.status, 200);
  assert.match(page.headers.get('content-security-policy'), /default-src 'self'/);
  const html = await page.text();
  assert.match(html, /HOUSEFLY/);
  assert.match(html, /id="autoBadge"/);
  assert.match(html, /id="runningTradesRows"/);
  assert.match(html, /id="historyTradesRows"/);
  assert.doesNotMatch(html, /id="powerBtn"/);
  assert.match(html, /id="checks"/);

  const logo = await fetch(`${base}/assets/logo.svg`);
  assert.equal(logo.status, 200);
  assert.match(logo.headers.get('content-type'), /image\/svg\+xml/);
  await logo.text();

  const traversal = await fetch(`${base}/..%2Fpackage.json`);
  assert.ok([403, 404].includes(traversal.status), `unexpected ${traversal.status}`);

  const missing = await fetch(`${base}/not-there.js`);
  assert.equal(missing.status, 404);

  const evilHost = await new Promise((resolve, reject) => {
    const req = http.request(
      { host: '127.0.0.1', port: app.context.bound.port, path: '/api/status', headers: { Host: 'evil.example' } },
      (res) => {
        res.resume();
        resolve(res.statusCode);
      },
    );
    req.on('error', reject);
    req.end();
  });
  assert.equal(evilHost, 403);
});

test('power lifecycle, refresh and audit chain', async (t) => {
  const { root, app, base } = await boot();
  t.after(async () => {
    await app.close();
    removeTempRoot(root);
  });

  const on = await json(base, '/api/power', { method: 'POST', body: JSON.stringify({ action: 'on' }) });
  assert.equal(on.res.status, 200);
  assert.equal(on.body.power.power, 'on');
  assert.equal(on.body.power.scheduler.running, true);
  assert.ok(on.body.power.scheduler.tasks.length >= 2);
  assert.ok(
    on.body.power.scheduler.tasks.some((task) => task.name === 'candles'),
    'scheduled candle top-up must be registered',
  );

  const refreshed = await json(base, '/api/refresh', { method: 'POST', body: '{}' });
  assert.equal(refreshed.res.status, 200);
  assert.ok(Number.isFinite(refreshed.body.refreshedAt));
  assert.ok(refreshed.body.status.data.healthRows >= 1);

  const off = await json(base, '/api/power', { method: 'POST', body: JSON.stringify({ action: 'off' }) });
  assert.equal(off.res.status, 200);
  assert.equal(off.body.power.power, 'off');
  assert.equal(off.body.power.scheduler.running, false);

  const audit = await json(base, '/api/audit?limit=20');
  const actions = audit.body.rows.map((r) => r.action);
  assert.ok(actions.includes('power_on'));
  assert.ok(actions.includes('power_off'));
  assert.ok(actions.includes('app_boot'));

  const chain = app.context.repos.audit.verifyChain();
  assert.equal(chain.ok, true);
});

test('restart preserves the user AutoTrader choice', async (t) => {
  const root = makeTempRoot();
  const first = await bootFrom(root);
  await json(first.base, '/api/autotrader', { method: 'POST', body: JSON.stringify({ action: 'start' }) });
  await first.app.close();

  const second = await bootFrom(root);
  t.after(async () => {
    await second.app.close();
    removeTempRoot(root);
  });
  const { body } = await json(second.base, '/api/status');
  assert.equal(body.status.power.power, 'on');
  assert.equal(body.status.autoTrader, 'on');
  assert.ok(body.status.data.migrations >= 11);
  const bootRows = second.app.context.db
    .prepare("SELECT COUNT(*) AS n FROM audit_log WHERE action = 'app_boot'")
    .get().n;
  assert.equal(bootRows, 2);
});

test('SAFE MODE blocks Power ON when the risk hash mismatches', async (t) => {
  const { root, app, base } = await boot({ tamperRisk: true });
  t.after(async () => {
    await app.close();
    removeTempRoot(root);
  });

  const { body } = await json(base, '/api/status');
  assert.equal(body.status.risk.ok, false);
  assert.equal(body.status.power.safeMode, true);
  assert.equal(body.status.power.power, 'off');

  const on = await json(base, '/api/power', { method: 'POST', body: JSON.stringify({ action: 'on' }) });
  assert.equal(on.res.status, 409);
  assert.equal(on.body.error, 'SAFE_MODE');

  const audit = await json(base, '/api/audit?limit=10');
  assert.ok(audit.body.rows.some((r) => r.action === 'risk_hash_mismatch'));
});

test('Power OFF is blocked with open positions until acknowledged', async (t) => {
  const { root, app, base } = await boot();
  t.after(async () => {
    await app.close();
    removeTempRoot(root);
  });

  await json(base, '/api/power', { method: 'POST', body: JSON.stringify({ action: 'on' }) });
  app.context.db
    .prepare("INSERT INTO positions (mode, market_type, symbol, status, opened_at) VALUES ('paper','perp','BTCUSD','open',?)")
    .run(Date.now());

  const blocked = await json(base, '/api/power', { method: 'POST', body: JSON.stringify({ action: 'off' }) });
  assert.equal(blocked.res.status, 409);
  assert.equal(blocked.body.error, 'POSITIONS_OPEN');
  assert.equal(blocked.body.details.openPositions, 1);

  const stillOn = await json(base, '/api/status');
  assert.equal(stillOn.body.status.power.power, 'on');

  const forced = await json(base, '/api/power', {
    method: 'POST',
    body: JSON.stringify({ action: 'off', acknowledgeProtectiveOrders: true }),
  });
  assert.equal(forced.res.status, 200);
  assert.equal(forced.body.power.power, 'off');

  const lastPowerOff = app.context.db
    .prepare("SELECT detail_json FROM audit_log WHERE action = 'power_off' ORDER BY id DESC LIMIT 1")
    .get();
  assert.equal(JSON.parse(lastPowerOff.detail_json).acknowledgeProtectiveOrders, true);
});

test('closed trade history honours the date range', async (t) => {
  const { root, app, base } = await boot();
  t.after(async () => {
    await app.close();
    removeTempRoot(root);
  });
  const insert = app.context.db.prepare(`
    INSERT INTO positions (mode, market_type, symbol, status, opened_at, closed_at, net_pnl)
    VALUES ('paper','perp',?,'closed',?,?,?)
  `);
  const day = 86_400_000;
  const start = Date.parse('2026-01-01T00:00:00Z');
  insert.run('OLDUSD', start, start + day, 1);
  insert.run('NEWUSD', start + 10 * day, start + 11 * day, 2);

  const from = start + 5 * day;
  const to = start + 20 * day;
  const { res, body } = await json(
    base,
    `/api/positions?status=closed&from=${from}&to=${to}`,
  );
  assert.equal(res.status, 200);
  assert.equal(body.positions.length, 1);
  assert.equal(body.positions[0].symbol, 'NEWUSD');
});

test('P&L summary reports today and all-time per trade book', async (t) => {
  const { root, app, base } = await boot();
  t.after(async () => {
    await app.close();
    removeTempRoot(root);
  });
  const insert = app.context.db.prepare(`
    INSERT INTO positions (mode, market_type, symbol, status, opened_at, closed_at, net_pnl)
    VALUES ('paper',?,?,'closed',?,?,?)
  `);
  const now = Date.now();
  const twoDaysAgo = now - 2 * 86_400_000;
  insert.run('perp', 'BTCUSD', twoDaysAgo, twoDaysAgo + 3_600_000, -5);
  insert.run('perp', 'ETHUSD', now - 3_600_000, now - 1_800_000, 10);
  insert.run('spot', 'BTC_INR', now - 3_600_000, now - 1_800_000, 100);

  const { res, body } = await json(base, '/api/pnl');
  assert.equal(res.status, 200);
  assert.equal(body.pnl.perp.today, 10);
  assert.equal(body.pnl.perp.allTimeRealized, 5);
  assert.equal(body.pnl.perp.trades, 2);
  assert.equal(body.pnl.spot.today, 100);
  assert.equal(body.pnl.spot.allTime, 100);
  assert.equal(body.pnl.spot.trades, 1);

  const status = await json(base, '/api/status');
  assert.equal(status.body.status.pnl.perp.allTimeRealized, 5);
  assert.equal(status.body.status.pnl.spot.today, 100);
});
