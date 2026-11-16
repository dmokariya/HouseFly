import { request } from 'undici';
import { createClockGuard } from '../delta/clock.js';
import { createRateLimiter } from '../delta/rate-limiter.js';
import { createDeltaClient } from '../delta/rest.js';
import { createPublicSocket } from '../delta/ws-public.js';
import { createPrivateSocket } from '../delta/ws-private.js';
import { createProxyDispatcher } from '../delta/proxy.js';

/**
 * Owns the Delta connections for the app. Started on Power ON, stopped on Power OFF.
 * Power OFF must leave no sockets, timers or polling behind.
 */
export function createDeltaConnections({ config, credentials, logger }) {
  const clock = createClockGuard({ maxSkewMs: 3000 });
  const limiter = createRateLimiter({ logger });
  const client = createDeltaClient({
    apiKey: credentials.apiKey,
    apiSecret: credentials.apiSecret,
    proxyUrl: credentials.proxyUrl,
    logger,
    clock,
    limiter,
  });

  const disabled = config.runtime?.disableNetwork === true;
  let started = false;
  let publicSocket = null;
  let privateSocket = null;
  let clockProbe = null;
  let egress = null;

  async function checkEgress() {
    if (disabled) return null;
    if (!credentials.proxyUrl) {
      egress = { ok: false, error: 'proxy_not_configured', at: Date.now() };
      return egress;
    }
    try {
      const res = await request('https://api64.ipify.org?format=json', {
        dispatcher: createProxyDispatcher(credentials.proxyUrl),
        headersTimeout: 15_000,
        bodyTimeout: 15_000,
        headers: { accept: 'application/json' },
      });
      const body = await res.body.json();
      const expected = credentials.expectedEgressIp || null;
      egress = {
        ok: true,
        ip: body.ip,
        expected,
        match: expected ? expected === body.ip : null,
        at: Date.now(),
      };
    } catch (err) {
      egress = { ok: false, error: err.code || err.message, at: Date.now() };
      logger.warn('egress check failed', { error: err.code || err.message });
    }
    return egress;
  }

  async function start() {
    if (started) return;
    started = true;
    if (disabled) {
      clockProbe = { ok: false, error: 'network_disabled', at: Date.now() };
      return;
    }

    try {
      const res = await client.get('/v2/rate_limits/quota');
      clockProbe = { ok: true, latencyMs: res.latencyMs, at: Date.now(), skewMs: clock.snapshot().skewMs };
      if (credentials.expectedEgressIp) clockProbe.expectedEgressIp = credentials.expectedEgressIp;
      const quota = res.data?.result;
      if (quota && Number.isFinite(Number(quota.current_quota))) {
        limiter.seed(Number(quota.current_quota), Number(quota.remaining_time_in_milliseconds));
      }
    } catch (err) {
      clockProbe = { ok: false, error: err.code || err.message, at: Date.now() };
      logger.warn('clock/connectivity probe failed', { error: err.code || err.message });
    }

    publicSocket = createPublicSocket({
      proxyUrl: credentials.proxyUrl,
      logger,
      channels: [{ name: 'ticker', symbols: ['BTCUSD', 'ETHUSD'] }],
    });
    publicSocket.connect();
    checkEgress().catch(() => {});

    privateSocket = createPrivateSocket({
      apiKey: credentials.apiKey,
      apiSecret: credentials.apiSecret,
      proxyUrl: credentials.proxyUrl,
      logger,
    });
    privateSocket.connect();
  }

  function stop() {
    started = false;
    publicSocket?.close();
    privateSocket?.close();
    publicSocket = null;
    privateSocket = null;
  }

  function snapshot() {
    return {
      started,
      networkDisabled: disabled,
      clock: clock.snapshot(),
      rate: limiter.snapshot(),
      clockProbe,
      egress,
      lastRequestAt: client.getLastRequestAt(),
      publicSocket: publicSocket?.snapshot() ?? { name: 'public', state: 'stopped' },
      privateSocket: privateSocket?.snapshot() ?? { name: 'private', state: 'stopped' },
    };
  }

  return {
    start,
    stop,
    snapshot,
    checkEgress,
    client,
    clock,
    limiter,
    getTicker: (symbol) => publicSocket?.getTicker(symbol) || null,
    subscribeTickers: (symbols) => publicSocket?.subscribeTickers(symbols) || [],
  };
}
