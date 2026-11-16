import path from 'node:path';

function sendJson(res, status, body) {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(payload),
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(payload);
}

async function readJsonBody(req, limitBytes = 64 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > limitBytes) {
        reject(Object.assign(new Error('body_too_large'), { status: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (chunks.length === 0) return resolve({});
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch {
        reject(Object.assign(new Error('invalid_json'), { status: 400 }));
      }
    });
    req.on('error', reject);
  });
}

export function createApiRouter(context) {
  const { config, db, repos, power, scheduler, healthMonitor, logger, version, startedAt } = context;
  let lastRefreshAt = null;

  function status() {
    const p = power.snapshot();
    const latestHealth = repos.health.latest();
    const dbInfo = db.pragma('page_count', { simple: true }) * db.pragma('page_size', { simple: true });
    return {
      app: {
        name: 'HOUSEFLY',
        version,
        mode: p.mode,
        region: config.app.region,
        timezone: config.app.timezone,
        ui: config.app.ui,
      },
      server: {
        pid: process.pid,
        node: process.version,
        host: context.bound?.address ?? config.app.host,
        port: context.bound?.port ?? config.app.port,
        startedAt,
        uptimeSec: Math.round((Date.now() - startedAt) / 1000),
      },
      power: p,
      risk: {
        ok: config.riskStatus.ok,
        actualHash: config.riskStatus.actualHash,
        expectedHash: config.riskStatus.expectedHash,
        approvedAt: config.riskStatus.approved?.approved_at ?? null,
        approvedBy: config.riskStatus.approved?.approved_by ?? null,
        profile: config.riskStatus.approved?.profile ?? config.riskLimits.profile,
        limits: {
          maxDailyLossPct: config.riskLimits.max_daily_loss_pct,
          maxDrawdownPct: config.riskLimits.max_drawdown_pct,
          riskPerTradePct: config.riskLimits.risk_per_trade_pct,
          maxLeverage: config.riskLimits.max_leverage,
          maxConcurrentPositions: config.riskLimits.max_concurrent_positions,
          maxCapitalAllocationPct: config.riskLimits.max_capital_allocation_pct,
        },
      },
      data: {
        dbFile: path.basename(config.paths.dbFile),
        dbSizeBytes: Number(dbInfo),
        journalMode: db.pragma('journal_mode', { simple: true }),
        migrations: db.prepare('SELECT COUNT(*) AS n FROM schema_migrations').get().n,
        healthRows: repos.health.count(),
        auditRows: db.prepare('SELECT COUNT(*) AS n FROM audit_log').get().n,
        lastHealthAt: latestHealth?.ts ?? null,
      },
      env: config.envSummary,
      refresh: { lastRefreshAt },
      logFile: logger.file() ?? null,
    };
  }

  return async function handleApi(req, res, url) {
    try {
      if (req.method === 'GET' && url.pathname === '/api/status') {
        return sendJson(res, 200, { ok: true, status: status() });
      }

      if (req.method === 'GET' && url.pathname === '/api/audit') {
        const limit = Number(url.searchParams.get('limit') || 50);
        return sendJson(res, 200, { ok: true, rows: repos.audit.list(Number.isFinite(limit) ? limit : 50) });
      }

      if (req.method === 'GET' && url.pathname === '/api/health') {
        const limit = Number(url.searchParams.get('limit') || 120);
        return sendJson(res, 200, {
          ok: true,
          samples: repos.health.list(Number.isFinite(limit) ? limit : 120),
        });
      }

      if (req.method === 'POST' && url.pathname === '/api/power') {
        const body = await readJsonBody(req);
        const action = body.action;
        if (action === 'on') {
          const snapshot = power.on({ actor: 'user' });
          return sendJson(res, 200, { ok: true, power: snapshot });
        }
        if (action === 'off') {
          const snapshot = power.off({
            actor: 'user',
            acknowledgeProtectiveOrders: body.acknowledgeProtectiveOrders === true,
          });
          return sendJson(res, 200, { ok: true, power: snapshot });
        }
        return sendJson(res, 400, { ok: false, error: 'invalid_action' });
      }

      if (req.method === 'POST' && url.pathname === '/api/refresh') {
        const sample = healthMonitor.sample('manual');
        lastRefreshAt = sample.ts;
        return sendJson(res, 200, {
          ok: true,
          refreshedAt: sample.ts,
          status: status(),
          health: sample.data,
        });
      }

      return sendJson(res, 404, { ok: false, error: 'not_found' });
    } catch (err) {
      if (err && typeof err.status === 'number' && err.status < 500) {
        return sendJson(res, err.status, {
          ok: false,
          error: err.code || err.message,
          message: err.message,
          details: err.details || null,
        });
      }
      logger.error('api error', { path: url.pathname, error: err?.message });
      return sendJson(res, 500, { ok: false, error: 'internal_error' });
    }
  };
}
