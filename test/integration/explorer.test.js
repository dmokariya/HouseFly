import test from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../../src/server.js';
import { makeTempRoot, removeTempRoot } from '../helpers/temp-root.js';
import { normalizeProduct, normalizeTicker } from '../../src/market/products.js';

async function bootFrom(root) {
  const app = createApp({
    rootDir: root,
    env: { NODE_ENV: 'test', HOUSEFLY_DISABLE_NETWORK: '1' },
  });
  const address = await app.listen(0, '127.0.0.1');
  return { app, base: `http://127.0.0.1:${address.port}` };
}

async function json(base, path, init) {
  const res = await fetch(`${base}${path}`, {
    headers: { 'Content-Type': 'application/json' },
    ...init,
  });
  return { res, body: await res.json().catch(() => ({})) };
}

test('explorer lists all operations and refuses unsafe calls', async (t) => {
  const root = makeTempRoot();
  const { app, base } = await bootFrom(root);
  t.after(async () => {
    await app.close();
    removeTempRoot(root);
  });

  const list = await json(base, '/api/explorer');
  assert.equal(list.res.status, 200);
  assert.equal(list.body.meta.count, 50);
  assert.equal(list.body.endpoints.length, 50);
  assert.ok(list.body.endpoints.every((endpoint) => endpoint.path.startsWith('/v2')));
  assert.ok(list.body.endpoints.some((endpoint) => endpoint.method === 'POST' && endpoint.path === '/v2/orders'));

  const mutation = await json(base, '/api/explorer/fetch', {
    method: 'POST',
    body: JSON.stringify({ method: 'POST', path: '/v2/orders' }),
  });
  assert.equal(mutation.res.status, 400);
  assert.equal(mutation.body.error, 'mutation_not_allowed');

  const unknown = await json(base, '/api/explorer/fetch', {
    method: 'POST',
    body: JSON.stringify({ method: 'GET', path: '/v2/not-real' }),
  });
  assert.equal(unknown.res.status, 404);
  assert.equal(unknown.body.error, 'unknown_endpoint');

  const badQuery = await json(base, '/api/explorer/fetch', {
    method: 'POST',
    body: JSON.stringify({ method: 'GET', path: '/v2/products', query: { made_up: '1' } }),
  });
  assert.equal(badQuery.res.status, 400);
  assert.equal(badQuery.body.error, 'unknown_query_param');

  const offline = await json(base, '/api/explorer/fetch', {
    method: 'POST',
    body: JSON.stringify({ method: 'GET', path: '/v2/products' }),
  });
  assert.equal(offline.res.status, 503);
  assert.equal(offline.body.error, 'network_disabled');
});

test('status exposes connection state without network in tests', async (t) => {
  const root = makeTempRoot();
  const { app, base } = await bootFrom(root);
  t.after(async () => {
    await app.close();
    removeTempRoot(root);
  });
  const { body } = await json(base, '/api/status');
  assert.equal(body.status.connections.networkDisabled, true);
  assert.equal(body.status.connections.publicSocket.state, 'stopped');
  assert.equal(body.status.connections.privateSocket.state, 'stopped');
  assert.ok(body.status.connections.rate);
});

test('market endpoints validate input and block network in tests', async (t) => {
  const root = makeTempRoot();
  const { app, base } = await bootFrom(root);
  t.after(async () => {
    await app.close();
    removeTempRoot(root);
  });

  const summary = await json(base, '/api/market/summary');
  assert.equal(summary.res.status, 200);
  assert.ok(Array.isArray(summary.body.summary.products));

  const universe = await json(base, '/api/market/universe');
  assert.equal(universe.res.status, 200);
  assert.ok(Array.isArray(universe.body.rows));

  const noSymbol = await json(base, '/api/market/candles?resolution=1h');
  assert.equal(noSymbol.res.status, 400);
  assert.equal(noSymbol.body.error, 'symbol_required');

  const badResolution = await json(base, '/api/market/candles?symbol=BTCUSD&resolution=7m');
  assert.equal(badResolution.res.status, 400);
  assert.equal(badResolution.body.error, 'unsupported_resolution');

  const candles = await json(base, '/api/market/candles?symbol=BTCUSD&resolution=1h&limit=10');
  assert.equal(candles.res.status, 200);
  assert.deepEqual(candles.body.rows, []);

  const refresh = await json(base, '/api/market/refresh', { method: 'POST', body: '{}' });
  assert.equal(refresh.res.status, 503);
  assert.equal(refresh.body.error, 'network_disabled');

  const backfill = await json(base, '/api/market/backfill', {
    method: 'POST',
    body: JSON.stringify({ days: 30 }),
  });
  assert.equal(backfill.res.status, 503);
});

test('strategy endpoints list 15 strategies and run an evaluation', async (t) => {
  const root = makeTempRoot();
  const { app, base } = await bootFrom(root);
  t.after(async () => {
    await app.close();
    removeTempRoot(root);
  });

  const list = await json(base, '/api/strategies');
  assert.equal(list.res.status, 200);
  assert.equal(list.body.strategies.length, 15);
  assert.ok(list.body.strategies.every((strategy) => strategy.state === 'shadow'));
  assert.ok(list.body.strategies.every((strategy) => Array.isArray(strategy.regimes)));

  const signals = await json(base, '/api/signals');
  assert.equal(signals.res.status, 200);
  assert.deepEqual(signals.body.signals, []);

  const run = await json(base, '/api/strategies/run', { method: 'POST', body: '{}' });
  assert.equal(run.res.status, 200);
  assert.equal(run.body.summary.evaluated, 0);
  assert.equal(run.body.summary.errors, 0);
});

test('backtest service runs in a worker and persists a report', async (t) => {
  const root = makeTempRoot();
  const { app, base } = await bootFrom(root);
  t.after(async () => {
    await app.close();
    removeTempRoot(root);
  });

  const started = await json(base, '/api/backtest/run', {
    method: 'POST',
    body: JSON.stringify({ days: 30, perpLimit: 1 }),
  });
  assert.ok([202, 409].includes(started.res.status));

  let status = null;
  for (let i = 0; i < 100; i += 1) {
    const response = await json(base, '/api/backtest/status');
    status = response.body.status;
    if (!status.running) break;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  assert.equal(status.running, false);
  assert.equal(status.error, null);

  const runs = await json(base, '/api/backtest/runs');
  assert.equal(runs.res.status, 200);
  assert.ok(runs.body.runs.length >= 1);
  const runId = runs.body.runs[0].id;

  const run = await json(base, `/api/backtest/runs/${runId}`);
  assert.equal(run.res.status, 200);
  assert.equal(run.body.run.status, 'complete');
  assert.ok(Array.isArray(run.body.cells));

  const report = await fetch(`${base}/api/backtest/report/${runId}`);
  assert.equal(report.status, 200);
  assert.match(await report.text(), /HOUSEFLY backtest diagnostics/);
});

test('wallet, positions, AutoTrader and Break APIs are wired', async (t) => {
  const root = makeTempRoot();
  const { app, base } = await bootFrom(root);
  t.after(async () => {
    await app.close();
    removeTempRoot(root);
  });

  const wallet = await json(base, '/api/wallet');
  assert.equal(wallet.res.status, 200);
  assert.equal(wallet.body.wallet.usd.available, 10_000);
  assert.equal(wallet.body.wallet.inr.available, 100_000);
  assert.equal(wallet.body.wallet.simulation, true);

  const deposit = await json(base, '/api/wallet/deposit', {
    method: 'POST',
    body: JSON.stringify({ asset: 'USD', amount: 500 }),
  });
  assert.equal(deposit.res.status, 200);
  assert.equal(deposit.body.wallet.usd.available, 10_500);

  const tooMuch = await json(base, '/api/wallet/withdraw', {
    method: 'POST',
    body: JSON.stringify({ asset: 'USD', amount: 1e9 }),
  });
  assert.equal(tooMuch.res.status, 409);
  assert.equal(tooMuch.body.error, 'insufficient_balance');

  const positions = await json(base, '/api/positions');
  assert.deepEqual(positions.body.positions, []);

  const autoOn = await json(base, '/api/autotrader', {
    method: 'POST',
    body: JSON.stringify({ action: 'start' }),
  });
  assert.equal(autoOn.res.status, 200);
  assert.equal(autoOn.body.autoTrader, 'on');
  const autoStop = await json(base, '/api/autotrader', {
    method: 'POST',
    body: JSON.stringify({ action: 'stop' }),
  });
  assert.equal(autoStop.res.status, 200);
  assert.equal(autoStop.body.autoTrader, 'off');

  const breakStart = await json(base, '/api/break/start', {
    method: 'POST',
    body: JSON.stringify({ dispositions: [] }),
  });
  assert.equal(breakStart.res.status, 200);
  assert.equal(breakStart.body.break.active, true);

  const autoDuringBreak = await json(base, '/api/autotrader', {
    method: 'POST',
    body: JSON.stringify({ action: 'start' }),
  });
  assert.equal(autoDuringBreak.res.status, 409);

  const resume = await json(base, '/api/break/resume', { method: 'POST', body: '{}' });
  assert.equal(resume.res.status, 200);
  assert.equal(resume.body.break.active, false);

  const status = await json(base, '/api/status');
  assert.equal(status.body.status.autoTrader, 'off');
  assert.equal(status.body.status.break, false);
  assert.ok(status.body.status.wallet.usd.available > 0);
});

test('notifications, logs, CSV and trade details are wired', async (t) => {
  const root = makeTempRoot();
  const { app, base } = await bootFrom(root);
  t.after(async () => {
    await app.close();
    removeTempRoot(root);
  });

  const testNotify = await json(base, '/api/notifications/test', { method: 'POST', body: '{}' });
  assert.equal(testNotify.res.status, 200);
  const notifications = await json(base, '/api/notifications');
  assert.ok(notifications.body.notifications.length >= 1);
  assert.equal(notifications.body.unread >= 1, true);
  const read = await json(base, '/api/notifications/read', {
    method: 'POST',
    body: JSON.stringify({ all: true }),
  });
  assert.equal(read.body.unread, 0);

  const logs = await json(base, '/api/logs?limit=20');
  assert.equal(logs.res.status, 200);
  assert.ok(Array.isArray(logs.body.lines));

  const files = await json(base, '/api/logs/files');
  assert.equal(files.res.status, 200);
  assert.ok(Array.isArray(files.body.files));

  const { app: application } = { app };
  const product = normalizeProduct({
    id: 27,
    symbol: 'BTCUSD',
    description: 'Bitcoin perpetual',
    contract_type: 'perpetual_futures',
    state: 'live',
    trading_status: 'operational',
    underlying_asset: { symbol: 'BTC' },
    quoting_asset: { symbol: 'USD' },
    tick_size: '0.5',
    contract_value: '0.001',
    contract_unit_currency: 'BTC',
    taker_commission_rate: '0.0005',
    maker_commission_rate: '0.0002',
    product_specs: { tags: [] },
  });
  application.context.repos.market.upsertProducts([product]);
  application.context.repos.market.upsertTickers([
    normalizeTicker({
      symbol: 'BTCUSD',
      mark_price: '100',
      close: '100',
      open: '100',
      high: '101',
      low: '99',
      volume: '1000',
      turnover_usd: '50000000',
      quotes: { best_bid: '99.99', best_ask: '100.01', bid_size: '100000', ask_size: '100000' },
    }),
  ]);
  const opened = application.context.paperBroker.open({
    symbol: 'BTCUSD', side: 'long', qty: 10, strategyId: 'S01', signalId: 1, stop: 95, target: 110,
  });
  const details = await json(base, `/api/positions/${opened.position.id}`);
  assert.equal(details.res.status, 200);
  assert.ok(details.body.orders.length >= 1);
  assert.ok(details.body.orders[0].fills.length >= 1);

  application.context.paperBroker.close(opened.position.id, { reason: 'test' });
  const csv = await fetch(`${base}/api/trades.csv`);
  assert.match(csv.headers.get('content-type'), /text\/csv/);
  const text = await csv.text();
  assert.match(text, /^id,symbol,market_type/);
  assert.match(text, /BTCUSD/);
});
