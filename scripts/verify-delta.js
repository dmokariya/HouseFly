#!/usr/bin/env node
/**
 * Read-only connectivity check for Delta Exchange India through the trueIP proxy.
 * Never prints secrets, balances or the proxy URL.
 *
 *   npm run verify-delta
 */
import path from 'node:path';
import { request } from 'undici';
import { DEFAULT_ROOT, readEnvFile } from '../src/config.js';
import { createDeltaClient } from '../src/delta/rest.js';
import { createProxyDispatcher } from '../src/delta/proxy.js';

const env = { ...readEnvFile(path.join(DEFAULT_ROOT, '.env')), ...process.env };

const sanitize = (text) =>
  String(text ?? '').replace(/(\w+:\/\/)[^/@\s]+:[^/@\s]+@/g, '$1[redacted]@');

const client = createDeltaClient({
  apiKey: env.DELTA_API_KEY || '',
  apiSecret: env.DELTA_API_SECRET || '',
  proxyUrl: env.DELTA_PROXY_URL || '',
});

const results = {};

async function probe(name, fn) {
  try {
    results[name] = { ok: true, value: await fn() };
  } catch (err) {
    results[name] = { ok: false, code: err.code || err.name || 'error', message: sanitize(err.message) };
  }
}

await probe('egressIp', async () => {
  if (!env.DELTA_PROXY_URL) return 'no proxy configured';
  const res = await request('https://api64.ipify.org?format=json', {
    dispatcher: createProxyDispatcher(env.DELTA_PROXY_URL),
    headersTimeout: 15_000,
    bodyTimeout: 15_000,
    headers: { accept: 'application/json' },
  });
  const body = await res.body.json();
  return { ip: body.ip, expected: env.DELTA_EXPECTED_EGRESS_IP || null };
});

await probe('publicProducts', async () => {
  const res = await client.get('/v2/products', {
    query: { contract_types: 'perpetual_futures', states: 'live', page_size: '2' },
  });
  return { status: res.status, rows: res.data?.result?.length ?? 0, latencyMs: res.latencyMs };
});

await probe('publicTicker', async () => {
  const res = await client.get('/v2/tickers/BTCUSD');
  const t = res.data?.result;
  return { status: res.status, symbol: t?.symbol, mark: t?.mark_price, latencyMs: res.latencyMs };
});

await probe('signedWallet', async () => {
  const res = await client.get('/v2/wallet/balances', { auth: true });
  const assets = res.data?.result;
  return {
    status: res.status,
    assets: Array.isArray(assets) ? assets.length : null,
    latencyMs: res.latencyMs,
  };
});

await probe('signedPositions', async () => {
  const res = await client.get('/v2/positions/margined', { auth: true });
  const rows = res.data?.result;
  return { status: res.status, positions: Array.isArray(rows) ? rows.length : null };
});

console.log(JSON.stringify({ results, clockSkewMs: client.getClockSkewMs() }, null, 2));
const signedOk = results.signedWallet?.ok && results.signedPositions?.ok;
process.exitCode = signedOk ? 0 : 1;
