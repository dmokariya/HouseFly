import crypto from 'node:crypto';
import { request } from 'undici';
import { createProxyDispatcher } from './proxy.js';
import { weightFor } from './endpoints.js';

export const DELTA_INDIA_BASE = 'https://api.india.delta.exchange';

export class DeltaApiError extends Error {
  constructor(code, status, body, context) {
    super(`${code}${context ? `: ${context}` : ''}`);
    this.name = 'DeltaApiError';
    this.code = code;
    this.status = status;
    this.body = body;
    this.context = context;
  }
}

/**
 * Delta signature: hex HMAC-SHA256(secret, method + timestamp + path + query + body).
 * `timestamp` is seconds; the request must reach Delta within 5 seconds.
 * The exact body bytes that are signed must be the bytes that are sent.
 */
export function signPayload({ secret, method, timestamp, path, query = '', body = '' }) {
  return crypto
    .createHmac('sha256', secret)
    .update(`${method}${timestamp}${path}${query}${body}`)
    .digest('hex');
}

/**
 * Purpose-built Delta India REST client.
 * - GET/HEAD may retry on network errors, 429 and 5xx; writes never auto-retry.
 * - Always signs the exact serialized body.
 * - Reports clock skew from the server Date header.
 */
export function createDeltaClient({
  apiKey = '',
  apiSecret = '',
  proxyUrl = '',
  baseUrl = DELTA_INDIA_BASE,
  userAgent = 'housefly/0.1 (+local)',
  timeoutMs = 15_000,
  logger = null,
  maxRetries = 2,
  clock = null,
  limiter = null,
  onError = null,
} = {}) {
  const dispatcher = createProxyDispatcher(proxyUrl);
  let lastSkewMs = null;
  let lastRequestAt = null;

  function buildQuery(query) {
    if (!query) return '';
    const params = query instanceof URLSearchParams ? query : new URLSearchParams(query);
    const text = params.toString();
    return text ? `?${text}` : '';
  }

  async function once(method, path, { query, body, auth }) {
    const queryString = buildQuery(query);
    const bodyString = body === undefined ? '' : JSON.stringify(body);
    const timestamp = String(Math.floor(Date.now() / 1000));
    const headers = { accept: 'application/json', 'user-agent': userAgent };
    if (body !== undefined) headers['content-type'] = 'application/json';

    if (auth) {
      if (!apiKey || !apiSecret) throw new DeltaApiError('credentials_missing', 0, null);
      clock?.assertFresh();
      headers['api-key'] = apiKey;
      headers.timestamp = timestamp;
      headers.signature = signPayload({
        secret: apiSecret,
        method,
        timestamp,
        path,
        query: queryString,
        body: bodyString,
      });
    }

    const weight = weightFor(method, path);
    if (limiter) await limiter.acquire(weight);

    const url = `${baseUrl}${path}${queryString}`;
    const started = Date.now();
    const res = await request(url, {
      method,
      headers,
      body: body === undefined ? undefined : bodyString,
      dispatcher,
      headersTimeout: timeoutMs,
      bodyTimeout: timeoutMs,
    });
    // Capture the clock immediately after headers arrive: reading the body can take
    // seconds through the proxy and would otherwise look like server clock drift.
    const headersAt = Date.now();
    const dateHeader = res.headers.date;
    if (dateHeader) {
      const serverMs = Date.parse(dateHeader);
      if (Number.isFinite(serverMs)) lastSkewMs = serverMs + 500 - headersAt;
      clock?.observe(dateHeader, headersAt);
    }
    if (res.statusCode === 429 && limiter) {
      limiter.penalize(res.headers['x-ratelimit-reset']);
    }
    const text = await res.body.text();
    lastRequestAt = Date.now();

    let json = null;
    if (text) {
      try {
        json = JSON.parse(text);
      } catch {
        json = null;
      }
    }

    if (res.statusCode >= 400 || (json && json.success === false)) {
      const error = json?.error;
      throw new DeltaApiError(error?.code || `http_${res.statusCode}`, res.statusCode, json, error?.context);
    }

    return {
      status: res.statusCode,
      data: json,
      headers: res.headers,
      latencyMs: Date.now() - started,
      raw: text,
    };
  }

  async function call(method, path, options = {}) {
    const auth = options.auth === true;
    const retryable = method === 'GET' || method === 'HEAD';
    let attempt = 0;
    let lastError = null;
    while (attempt <= (retryable ? maxRetries : 0)) {
      try {
        return await once(method, path, { ...options, auth });
      } catch (err) {
        lastError = err;
        const transient =
          err instanceof DeltaApiError
            ? err.status === 429 || err.status >= 500
            : true; // transport/DNS/proxy/timeout
        if (!retryable || !transient || attempt === maxRetries) break;
        const retryAfter = Number(err?.body?.error?.context?.['retry-after']);
        const waitMs = Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : 250 * 2 ** attempt;
        logger?.warn('delta request retry', { method, path, attempt: attempt + 1, waitMs });
        await new Promise((resolve) => setTimeout(resolve, Math.min(waitMs, 5000)));
        attempt += 1;
      }
    }
    onError?.({ method, path, code: lastError?.code, status: lastError?.status });
    throw lastError;
  }

  return {
    baseUrl,
    hasCredentials: Boolean(apiKey && apiSecret),
    hasProxy: Boolean(proxyUrl),
    get: (path, options) => call('GET', path, options),
    head: (path, options) => call('HEAD', path, options),
    post: (path, options) => call('POST', path, { ...options, auth: true }),
    put: (path, options) => call('PUT', path, { ...options, auth: true }),
    delete: (path, options) => call('DELETE', path, { ...options, auth: true }),
    getClockSkewMs: () => lastSkewMs,
    getLastRequestAt: () => lastRequestAt,
    getClock: () => clock,
    getLimiter: () => limiter,
  };
}
