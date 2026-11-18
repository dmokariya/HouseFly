import test from 'node:test';
import assert from 'node:assert/strict';
import { bootstrap } from '../../src/bootstrap.js';
import { makeTempRoot, removeTempRoot } from '../helpers/temp-root.js';
import { createLiveGate } from '../../src/risk/live-gate.js';
import { createLiveBroker } from '../../src/execution/live-broker.js';
import { normalizeProduct, normalizeTicker } from '../../src/market/products.js';

function fakeAppState() {
  const map = new Map();
  return { get: (key, fallback = null) => (map.has(key) ? map.get(key) : fallback), set: (key, value) => map.set(key, value) };
}

const audit = { append: () => {} };
const logger = { warn: () => {}, info: () => {}, error: () => {} };

function probeClient({ throws = null } = {}) {
  const calls = [];
  return {
    calls,
    get: async (path, options) => {
      calls.push({ method: 'GET', path, options });
      if (throws) {
        const err = new Error(throws);
        err.code = throws;
        throw err;
      }
      return { status: 200, data: { success: true, result: [] } };
    },
    post: async (path) => {
      calls.push({ method: 'POST', path });
      throw new Error('a live order must never be sent as a permission probe');
    },
  };
}

test('live gate verifies authentication with a read-only GET, never an order probe', async () => {
  const closedClient = probeClient();
  const closed = createLiveGate({
    client: closedClient,
    config: { envSummary: { liveTradingFlag: false } },
    appState: fakeAppState(),
    audit,
    logger,
  });
  await assert.rejects(closed.arm({ typed: 'ARM LIVE' }), (err) => err.code === 'ENV_FLAG_OFF');
  assert.equal(closedClient.calls.length, 0);

  const client = probeClient();
  const appState = fakeAppState();
  const gate = createLiveGate({
    client,
    config: { envSummary: { liveTradingFlag: true } },
    appState,
    audit,
    logger,
  });
  const armed = await gate.arm({ typed: 'ARM LIVE' });
  assert.equal(armed.canTrade, true);
  assert.equal(armed.keyPermission, 'authenticated');
  assert.equal(armed.spotVerified, false);
  assert.deepEqual(client.calls, [
    { method: 'GET', path: '/v2/wallet/balances', options: { auth: true } },
  ]);
  assert.equal(appState.get('live_armed'), 'on');
  assert.equal(gate.disarm().canTrade, false);
});

test('rejected and non-auth error codes never open the live gate', async () => {
  const codes = [
    'unauthorized_api_access',
    'invalid_api_key',
    'invalid_signature',
    'signature_expired',
    'invalid_timestamp',
    'ip_not_whitelisted_for_api_key',
    'credentials_missing',
    'http_401',
    'http_403',
    // The old substring heuristic treated any of these as proof of trading access.
    'less_than_order_min_size',
    'invalid_ip',
    'invalid',
  ];
  for (const code of codes) {
    const client = probeClient({ throws: code });
    const appState = fakeAppState();
    const gate = createLiveGate({
      client,
      config: { envSummary: { liveTradingFlag: true } },
      appState,
      audit,
      logger,
    });
    await assert.rejects(
      gate.arm({ typed: 'ARM LIVE' }),
      (err) => err.code === 'KEY_NOT_VERIFIED',
      `code ${code} must not authenticate a key`,
    );
    assert.equal(appState.get('live_armed', 'off'), 'off');
    assert.equal(gate.status().canTrade, false);
    assert.ok(gate.status().blockers.includes('key_not_verified'));
    assert.equal(client.calls.filter((call) => call.method === 'POST').length, 0);
  }
});

function boot(t) {
  const root = makeTempRoot();
  const ctx = bootstrap({ rootDir: root, env: { NODE_ENV: 'test', HOUSEFLY_DISABLE_NETWORK: '1' } });
  t.after(async () => {
    await ctx.close();
    removeTempRoot(root);
  });
  ctx.repos.market.upsertProducts([
    normalizeProduct({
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
    }),
  ]);
  ctx.repos.market.upsertTickers([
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
  return ctx;
}

function mockClient() {
  const orders = new Map();
  const posts = [];
  let failStop = false;
  let exchangePositions = [];
  const client = {
    async post(path, { body }) {
      posts.push(body);
      if (path !== '/v2/orders') throw new Error('unexpected post');
      if (body.stop_order_type === 'stop_loss_order' && failStop) {
        const err = new Error('stop rejected');
        err.code = 'stop_rejected';
        throw err;
      }
      orders.set(body.client_order_id, {
        state: 'closed',
        average_fill_price: body.reduce_only ? '101' : '100',
        paid_commission: '0.05',
      });
      return { data: { result: { id: body.client_order_id } } };
    },
    async get(path) {
      if (path.includes('/v2/positions/margined')) {
        return { data: { result: exchangePositions } };
      }
      const id = decodeURIComponent(path.split('/').pop());
      return { data: { result: orders.get(id) || null } };
    },
  };
  return {
    client,
    posts,
    orders,
    failStop: (value) => {
      failStop = value;
    },
    setPositions: (value) => {
      exchangePositions = value;
    },
  };
}

const gate = {
  assertCanTrade: (marketType) => {
    if (marketType === 'spot') {
      const err = new Error('spot live unverified');
      err.code = 'SPOT_LIVE_UNVERIFIED';
      throw err;
    }
  },
  status: () => ({ canTrade: true, spotVerified: false }),
};

test('live broker submits, fills, protects and closes via mock exchange', async (t) => {
  const ctx = boot(t);
  const mock = mockClient();
  const broker = createLiveBroker({ client: mock.client, repos: ctx.repos, gate, config: ctx.config, logger });

  const opened = await broker.open({
    symbol: 'BTCUSD',
    side: 'long',
    qty: 2,
    strategyId: 'S01',
    signalId: 100,
    stop: 95,
    target: 110,
  });
  assert.equal(opened.position.mode, 'live');
  assert.equal(opened.position.status, 'open');
  assert.ok(mock.posts.some((post) => post.stop_order_type === 'stop_loss_order' && post.reduce_only === true));

  const closed = await broker.close(opened.position.id, { reason: 'manual' });
  assert.equal(closed.status, 'closed');
  assert.ok(Number.isFinite(closed.net_pnl));
});

test('live broker closes the position when protection fails', async (t) => {
  const ctx = boot(t);
  const mock = mockClient();
  mock.failStop(true);
  const broker = createLiveBroker({ client: mock.client, repos: ctx.repos, gate, config: ctx.config, logger });
  await assert.rejects(
    broker.open({ symbol: 'BTCUSD', side: 'long', qty: 2, stop: 95 }),
    (err) => err.code === 'protection_failed',
  );
  const live = ctx.repos.positions.open().filter((position) => position.mode === 'live');
  assert.equal(live.length, 0);
});

test('live reconciliation adopts orphan exchange positions', async (t) => {
  const ctx = boot(t);
  const mock = mockClient();
  mock.setPositions([
    {
      product_symbol: 'ETHUSD',
      size: '3',
      entry_price: '50',
      margin: '5',
      created_at: new Date().toISOString(),
    },
  ]);
  const broker = createLiveBroker({ client: mock.client, repos: ctx.repos, gate, config: ctx.config, logger });
  const report = await broker.reconcile();
  assert.equal(report.adopted.length, 1);
  const adopted = ctx.repos.positions.get(report.adopted[0]);
  assert.equal(adopted.symbol, 'ETHUSD');
  assert.equal(adopted.mode, 'live');
});
