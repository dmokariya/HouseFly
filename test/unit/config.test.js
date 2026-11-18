import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { loadConfig } from '../../src/config.js';
import { makeTempRoot, removeTempRoot } from '../helpers/temp-root.js';

test('loads the approved aggressive risk profile', (t) => {
  const root = makeTempRoot();
  t.after(() => removeTempRoot(root));
  const config = loadConfig({ rootDir: root, env: {} });
  assert.equal(config.app.port, 5001);
  assert.equal(config.app.host, '127.0.0.1');
  assert.equal(config.app.region, 'india');
  assert.equal(config.riskStatus.ok, true);
  assert.equal(config.riskLimits.profile, 'aggressive');
  assert.equal(config.riskLimits.max_daily_loss_pct, 10);
  assert.equal(config.riskLimits.max_drawdown_pct, 30);
  assert.equal(config.riskLimits.risk_per_trade_pct, 2);
  assert.equal(config.riskLimits.max_leverage, 10);
  assert.equal(config.riskLimits.max_concurrent_positions, 12);
  assert.equal(config.riskLimits.never_auto_flatten_on_breach, true);
});

test('detects a tampered risk-limit file', (t) => {
  const root = makeTempRoot({ tamperRisk: true });
  t.after(() => removeTempRoot(root));
  const config = loadConfig({ rootDir: root, env: {} });
  assert.equal(config.riskStatus.ok, false);
  assert.notEqual(config.riskStatus.actualHash, config.riskStatus.expectedHash);
  assert.equal(config.riskStatus.error, null);
});

test('reports a missing approval file instead of crashing', (t) => {
  const root = makeTempRoot();
  t.after(() => removeTempRoot(root));
  fs.unlinkSync(path.join(root, 'config', 'risk-limits.approved.json'));
  const config = loadConfig({ rootDir: root, env: {} });
  assert.equal(config.riskStatus.ok, false);
  assert.match(config.riskStatus.error, /missing or unreadable/);
});

test('env overrides port and keeps secrets out of the summary', (t) => {
  const root = makeTempRoot();
  t.after(() => removeTempRoot(root));
  const config = loadConfig({
    rootDir: root,
    env: {
      HOUSEFLY_PORT: '6123',
      DELTA_API_KEY: 'key-should-not-leak',
      DELTA_PROXY_URL: 'http://user:pass@proxy:1',
    },
  });
  assert.equal(config.app.port, 6123);
  assert.equal(config.envSummary.hasApiKey, true);
  assert.equal(config.envSummary.hasProxy, true);
  assert.equal(JSON.stringify(config).includes('key-should-not-leak'), false);
  assert.equal(JSON.stringify(config).includes('user:pass'), false);
});

test('rejects a non-India region', (t) => {
  const root = makeTempRoot({ appOverrides: { region: 'global' } });
  t.after(() => removeTempRoot(root));
  assert.throws(() => loadConfig({ rootDir: root, env: {} }), /India only/);
});

test('reads .env values without overriding process env', (t) => {
  const root = makeTempRoot();
  t.after(() => removeTempRoot(root));
  fs.writeFileSync(path.join(root, '.env'), 'HOUSEFLY_PORT=7001\nDELTA_API_KEY=from-file\nHOUSEFLY_UI_TOKEN=secret-ui-pass\n');
  const fromFile = loadConfig({ rootDir: root, env: {} });
  assert.equal(fromFile.app.port, 7001);
  assert.equal(fromFile.envSummary.hasApiKey, true);
  assert.equal(fromFile.uiToken, 'secret-ui-pass');
  assert.equal(fromFile.runtime.allowGatedPaper, true);
  const overridden = loadConfig({ rootDir: root, env: { HOUSEFLY_PORT: '7002' } });
  assert.equal(overridden.app.port, 7002);
});

test('paper gate bypass is tri-state: app default, env 1 on, env 0 off', (t) => {
  const root = makeTempRoot();
  t.after(() => removeTempRoot(root));
  assert.equal(loadConfig({ rootDir: root, env: {} }).runtime.allowGatedPaper, true);
  assert.equal(
    loadConfig({ rootDir: root, env: { HOUSEFLY_ALLOW_GATED_PAPER: '1' } }).runtime.allowGatedPaper,
    true,
  );
  assert.equal(
    loadConfig({ rootDir: root, env: { HOUSEFLY_ALLOW_GATED_PAPER: '0' } }).runtime.allowGatedPaper,
    false,
  );
});
