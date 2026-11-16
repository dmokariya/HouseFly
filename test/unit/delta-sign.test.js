import test from 'node:test';
import assert from 'node:assert/strict';
import { signPayload } from '../../src/delta/rest.js';

// Vector produced with: echo -n 'GET1700000000/v2/wallet/balances' | openssl dgst -sha256 -hmac 'test-secret'
const KNOWN = '63f4e0ed83545296429f440440e63e7be52c52ff86b73649249eb6466ab3db00';

test('signature matches Delta concatenation order', () => {
  assert.equal(
    signPayload({
      secret: 'test-secret',
      method: 'GET',
      timestamp: '1700000000',
      path: '/v2/wallet/balances',
    }),
    KNOWN,
  );
});

test('query string and body are part of the signature', () => {
  const base = {
    secret: 'test-secret',
    method: 'GET',
    timestamp: '1700000000',
    path: '/v2/history/candles',
  };
  const withoutQuery = signPayload(base);
  const withQuery = signPayload({ ...base, query: '?symbol=BTCUSD&resolution=1h' });
  const withBody = signPayload({ ...base, method: 'POST', body: '{"size":1}' });
  assert.notEqual(withoutQuery, withQuery);
  assert.notEqual(withoutQuery, withBody);
  assert.match(withQuery, /^[0-9a-f]{64}$/);
});
