import test from 'node:test';
import assert from 'node:assert/strict';
import { ENDPOINTS, ENDPOINTS_META, findEndpoint, weightFor } from '../../src/delta/endpoints.js';

test('inventory contains all 50 documented operations under /v2', () => {
  assert.equal(ENDPOINTS.length, 50);
  assert.equal(ENDPOINTS_META.count, 50);
  assert.ok(ENDPOINTS.every((endpoint) => endpoint.path.startsWith('/v2')));
  const methods = new Set(ENDPOINTS.map((endpoint) => endpoint.method));
  for (const method of ['GET', 'POST', 'PUT', 'DELETE']) assert.ok(methods.has(method), method);
});

test('matches concrete paths to templates', () => {
  const ticker = findEndpoint('GET', '/v2/tickers/BTCUSD');
  assert.equal(ticker.endpoint.path, '/v2/tickers/{symbol}');
  assert.equal(ticker.params.symbol, 'BTCUSD');

  const candles = findEndpoint('GET', '/v2/history/candles');
  assert.equal(candles.endpoint.path, '/v2/history/candles');
  assert.deepEqual(candles.params, {});

  assert.equal(findEndpoint('GET', '/v2/not-a-real-endpoint'), null);
  assert.equal(findEndpoint('DELETE', '/v2/tickers/BTCUSD'), null);
});

test('applies documented weights and defaults', () => {
  assert.equal(weightFor('GET', '/v2/products'), 3);
  assert.equal(weightFor('GET', '/v2/tickers/BTCUSD'), 3);
  assert.equal(weightFor('GET', '/v2/orders/history'), 10);
  assert.equal(weightFor('POST', '/v2/orders'), 5);
  assert.equal(weightFor('POST', '/v2/orders/batch'), 25);
  assert.equal(weightFor('GET', '/v2/indices'), 1);
  assert.equal(weightFor('GET', '/v2/unknown'), 1);
});

test('mutating endpoints are present but marked for display only', () => {
  const mutations = ENDPOINTS.filter((endpoint) => endpoint.method !== 'GET');
  assert.ok(mutations.length > 0);
  assert.ok(mutations.every((endpoint) => endpoint.auth === true));
});
