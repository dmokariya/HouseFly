import fs from 'node:fs';
import path from 'node:path';
import { istDayKey, isoUtc } from './lib/time.js';

const LEVELS = { debug: 10, info: 20, warn: 30, error: 40 };
const MAX_FILE_BYTES = 20 * 1024 * 1024;
const SENSITIVE_KEY = /(secret|signature|authorization|password|passwd|token|api[_-]?key|proxy[_-]?url|credential)/i;
const URL_CREDENTIALS = /(\w+:\/\/)[^/@\s]+:[^/@\s]+@/g;

export function redact(value, key = '') {
  if (SENSITIVE_KEY.test(key)) return '[redacted]';
  if (typeof value === 'string') return value.replace(URL_CREDENTIALS, '$1[redacted]@');
  if (Array.isArray(value)) return value.map((v) => redact(v));
  if (value && typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) out[k] = redact(v, k);
    return out;
  }
  return value;
}

function pruneOldLogs(dir, retentionDays) {
  const cutoff = Date.now() - retentionDays * 86_400_000;
  for (const name of fs.readdirSync(dir)) {
    const match = /^app-(\d{4}-\d{2}-\d{2})(?:-\d+)?\.log$/.exec(name);
    if (!match) continue;
    const ts = Date.parse(`${match[1]}T00:00:00.000Z`);
    if (Number.isFinite(ts) && ts < cutoff) {
      try {
        fs.unlinkSync(path.join(dir, name));
      } catch {
        /* retention is best effort */
      }
    }
  }
}

export function createLogger({
  dir,
  level = 'info',
  retentionDays = 90,
  toConsole = true,
} = {}) {
  if (!dir) throw new Error('logger: dir is required');
  fs.mkdirSync(dir, { recursive: true });
  pruneOldLogs(dir, retentionDays);

  const threshold = LEVELS[level] ?? LEVELS.info;
  let stream = null;
  let currentDay = null;
  let currentFile = null;
  let bytes = 0;
  let part = 1;

  function openFile(day, nextPart = 1) {
    if (stream) stream.end();
    currentDay = day;
    part = nextPart;
    const name = part === 1 ? `app-${day}.log` : `app-${day}-${part}.log`;
    currentFile = path.join(dir, name);
    bytes = fs.existsSync(currentFile) ? fs.statSync(currentFile).size : 0;
    stream = fs.createWriteStream(currentFile, { flags: 'a' });
  }

  function ensureFile() {
    const day = istDayKey();
    if (!stream || day !== currentDay) {
      openFile(day, 1);
      return;
    }
    if (bytes > MAX_FILE_BYTES) openFile(day, part + 1);
  }

  function emit(levelName, message, fields = {}) {
    if ((LEVELS[levelName] ?? 99) < threshold) return;
    ensureFile();
    const entry = {
      ts: isoUtc(),
      level: levelName,
      msg: redact(typeof message === 'string' ? message : String(message)),
      ...(fields && typeof fields === 'object' ? redact(fields) : {}),
    };
    let line;
    try {
      line = JSON.stringify(entry);
    } catch {
      line = JSON.stringify({ ...entry, fields: '[unserialisable]' });
    }
    stream.write(`${line}\n`);
    bytes += Buffer.byteLength(line) + 1;
    if (toConsole) {
      const suffix = Object.keys(fields || {}).length ? ` ${line}` : '';
      const out = `[${entry.ts}] ${levelName.toUpperCase()} ${entry.msg}${suffix}`;
      if (levelName === 'error') console.error(out);
      else if (levelName === 'warn') console.warn(out);
      else console.log(out);
    }
  }

  const logger = {
    level,
    dir,
    file: () => currentFile,
    debug: (msg, fields) => emit('debug', msg, fields),
    info: (msg, fields) => emit('info', msg, fields),
    warn: (msg, fields) => emit('warn', msg, fields),
    error: (msg, fields) => emit('error', msg, fields),
    child: (base) => ({
      debug: (msg, fields) => emit('debug', msg, { ...base, ...fields }),
      info: (msg, fields) => emit('info', msg, { ...base, ...fields }),
      warn: (msg, fields) => emit('warn', msg, { ...base, ...fields }),
      error: (msg, fields) => emit('error', msg, { ...base, ...fields }),
    }),
    close: () =>
      new Promise((resolve) => {
        if (!stream) return resolve();
        stream.end(resolve);
      }),
  };
  return logger;
}
