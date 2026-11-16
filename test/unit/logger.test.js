import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createLogger, redact } from '../../src/logger.js';

test('redacts secret fields and URL credentials', () => {
  const value = redact({
    api_key: 'super-secret',
    nested: { DELTA_PROXY_URL: 'http://u:p@proxy:10882' },
    note: 'see http://user:pass@host:1/path',
    symbol: 'BTCUSD',
  });
  const text = JSON.stringify(value);
  assert.equal(value.api_key, '[redacted]');
  assert.equal(value.nested.DELTA_PROXY_URL, '[redacted]');
  assert.equal(text.includes('super-secret'), false);
  assert.equal(text.includes('user:pass'), false);
  assert.equal(value.symbol, 'BTCUSD');
});

test('writes redacted JSON lines and never the raw secret', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'housefly-log-'));
  const logger = createLogger({ dir, toConsole: false, level: 'debug' });
  logger.info('signing request http://user:pass@proxy:10882', {
    api_secret: 'do-not-write',
    path: '/v2/orders',
  });
  logger.debug('debug line');
  logger.error('failure', { reason: 'timeout' });
  await logger.close();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const files = fs.readdirSync(dir);
  assert.equal(files.length, 1);
  assert.match(files[0], /^app-\d{4}-\d{2}-\d{2}\.log$/);
  const text = fs.readFileSync(path.join(dir, files[0]), 'utf8');
  assert.equal(text.includes('do-not-write'), false);
  assert.equal(text.includes('user:pass'), false);
  const lines = text.trim().split('\n').map((line) => JSON.parse(line));
  assert.equal(lines.length, 3);
  assert.equal(lines[0].level, 'info');
  assert.equal(lines[0].path, '/v2/orders');
  assert.equal(lines[2].reason, 'timeout');
});

test('respects the level threshold', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'housefly-log-'));
  const logger = createLogger({ dir, toConsole: false, level: 'warn' });
  logger.info('hidden');
  logger.warn('shown');
  await logger.close();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const text = fs.readFileSync(path.join(dir, fs.readdirSync(dir)[0]), 'utf8');
  assert.equal(text.includes('hidden'), false);
  assert.match(text, /"msg":"shown"/);
});
