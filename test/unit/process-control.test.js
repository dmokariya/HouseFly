import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const plist = fs.readFileSync(path.join(root, 'launchd', 'com.housefly.server.plist'), 'utf8');
const installScript = fs.readFileSync(path.join(root, 'scripts', 'install-launchd.sh'), 'utf8');

test('launchd never starts or restarts HouseFly by itself', () => {
  assert.match(plist, /<key>RunAtLoad<\/key>\s*<false\/>/, 'RunAtLoad must be false');
  assert.match(plist, /<key>KeepAlive<\/key>\s*<false\/>/, 'KeepAlive must be false');
  assert.doesNotMatch(plist, /<key>KeepAlive<\/key>\s*<true\/>/);
});

test('the install script documents PowerStation-only process control', () => {
  assert.match(installScript, /KeepAlive=false/);
  assert.doesNotMatch(installScript, /KeepAlive=true/);
  assert.match(installScript, /only on\/off supervisor|only supervisor/);
});
