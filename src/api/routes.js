import path from 'node:path';
import { ENDPOINTS_META, findEndpoint, listEndpoints } from '../delta/endpoints.js';
import { RESOLUTION_SECONDS } from '../market/candles.js';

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
      connections: context.connections?.snapshot?.() ?? null,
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

      if (req.method === 'GET' && url.pathname === '/api/explorer') {
        return sendJson(res, 200, {
          ok: true,
          meta: ENDPOINTS_META,
          endpoints: listEndpoints(),
        });
      }

      if (req.method === 'GET' && url.pathname === '/api/strategies') {
        const counts = repos.strategies.signalCounts();
        return sendJson(res, 200, {
          ok: true,
          strategies: repos.strategies.listStrategies().map((strategy) => ({
            ...strategy,
            counts: counts.get(strategy.id) || { total: 0, accepted: 0, rejected: 0 },
          })),
          lastRun: repos.strategies.getSyncState('strategies:last_run'),
        });
      }

      if (req.method === 'GET' && url.pathname === '/api/signals') {
        const limit = Math.min(500, Math.max(1, Number(url.searchParams.get('limit') || 100)));
        return sendJson(res, 200, {
          ok: true,
          signals: repos.strategies.listSignals({
            limit,
            strategy: url.searchParams.get('strategy'),
            symbol: url.searchParams.get('symbol'),
          }),
        });
      }

      if (req.method === 'GET' && url.pathname === '/api/decisions') {
        const limit = Math.min(500, Math.max(1, Number(url.searchParams.get('limit') || 100)));
        return sendJson(res, 200, { ok: true, decisions: repos.strategies.listDecisions(limit) });
      }

      if (req.method === 'POST' && url.pathname === '/api/strategies/run') {
        const summary = context.runner.runNow();
        return sendJson(res, 200, { ok: true, summary });
      }

      if (req.method === 'GET' && url.pathname === '/api/backtest/status') {
        return sendJson(res, 200, { ok: true, status: context.backtests.status() });
      }

      if (req.method === 'POST' && url.pathname === '/api/backtest/run') {
        const body = await readJsonBody(req);
        const options = {
          days: Math.min(730, Math.max(30, Number(body.days) || 365)),
          perpLimit: Math.min(30, Math.max(1, Number(body.perpLimit) || 12)),
        };
        if (Array.isArray(body.strategies) && body.strategies.length) {
          options.strategies = body.strategies.filter((id) => /^S\d{2}$/.test(id));
        }
        const result = context.backtests.start(options);
        return sendJson(res, result.started ? 202 : 409, { ok: result.started, ...result });
      }

      if (req.method === 'GET' && url.pathname === '/api/backtest/runs') {
        const limit = Math.min(100, Math.max(1, Number(url.searchParams.get('limit') || 20)));
        return sendJson(res, 200, { ok: true, runs: repos.backtest.listRuns(limit) });
      }

      const backtestRun = url.pathname.match(/^\/api\/backtest\/runs\/(\d+)$/);
      if (req.method === 'GET' && backtestRun) {
        const runId = Number(backtestRun[1]);
        const run = repos.backtest.getRun(runId);
        if (!run) return sendJson(res, 404, { ok: false, error: 'not_found' });
        return sendJson(res, 200, {
          ok: true,
          run: { ...run, report_md: undefined },
          cells: repos.backtest.listCells(runId),
        });
      }

      const backtestReport = url.pathname.match(/^\/api\/backtest\/report\/(\d+)$/);
      if (req.method === 'GET' && backtestReport) {
        const runId = Number(backtestReport[1]);
        const run = repos.backtest.getRun(runId);
        if (!run || !run.report_md) {
          return sendJson(res, 404, { ok: false, error: 'report_not_found' });
        }
        const payload = run.report_md;
        res.writeHead(200, {
          'Content-Type': 'text/markdown; charset=utf-8',
          'Content-Length': Buffer.byteLength(payload),
          'Cache-Control': 'no-store',
        });
        return res.end(payload);
      }

      if (req.method === 'GET' && url.pathname === '/api/backtest/cells') {
        const runId = Number(url.searchParams.get('runId'));
        if (!runId) return sendJson(res, 400, { ok: false, error: 'runId_required' });
        return sendJson(res, 200, { ok: true, cells: repos.backtest.listCells(runId) });
      }

      if (req.method === 'GET' && url.pathname === '/api/backtest/trades') {
        const runId = Number(url.searchParams.get('runId'));
        if (!runId) return sendJson(res, 400, { ok: false, error: 'runId_required' });
        const limit = Math.min(5000, Math.max(1, Number(url.searchParams.get('limit') || 1000)));
        return sendJson(res, 200, { ok: true, trades: repos.backtest.listTrades(runId, limit) });
      }

      if (req.method === 'GET' && url.pathname === '/api/market/summary') {
        const universe = repos.market.latestUniverse();
        const productCounts = db
          .prepare(
            'SELECT market_type, COUNT(*) AS total, SUM(tradeable) AS tradeable FROM products GROUP BY market_type',
          )
          .all();
        return sendJson(res, 200, {
          ok: true,
          summary: {
            products: productCounts,
            universe: {
              ts: universe.ts,
              total: universe.rows.length,
              eligible: universe.rows.filter((row) => row.eligible).length,
            },
            lastRefresh: repos.market.getSyncState('market:last_refresh'),
            backfill: context.market.backfillStatus(),
            candleRows: db.prepare('SELECT COUNT(*) AS n FROM candles').get().n,
            tickers: db.prepare('SELECT COUNT(*) AS n FROM ticker_snapshots').get().n,
          },
        });
      }

      if (req.method === 'GET' && url.pathname === '/api/market/universe') {
        const type = url.searchParams.get('type');
        const marketType = type === 'perp' || type === 'spot' ? type : null;
        return sendJson(res, 200, { ok: true, ...context.market.marketView(marketType) });
      }

      if (req.method === 'GET' && url.pathname === '/api/market/regimes') {
        return sendJson(res, 200, {
          ok: true,
          regimes: repos.market.latestRegimes().map((row) => ({
            symbol: row.symbol,
            regime: row.regime,
            confidence: row.confidence,
            ts: row.ts,
            inputs: row.inputs,
          })),
        });
      }

      if (req.method === 'GET' && url.pathname === '/api/market/regime-history') {
        const symbol = url.searchParams.get('symbol');
        if (!symbol) return sendJson(res, 400, { ok: false, error: 'symbol_required' });
        const limit = Math.min(500, Math.max(1, Number(url.searchParams.get('limit') || 96)));
        return sendJson(res, 200, {
          ok: true,
          symbol,
          history: repos.market.regimeHistory(symbol, limit),
        });
      }

      if (req.method === 'GET' && url.pathname === '/api/market/candles') {
        const symbol = url.searchParams.get('symbol');
        const resolution = url.searchParams.get('resolution') || '1h';
        if (!symbol) return sendJson(res, 400, { ok: false, error: 'symbol_required' });
        if (!RESOLUTION_SECONDS[resolution]) {
          return sendJson(res, 400, { ok: false, error: 'unsupported_resolution' });
        }
        const limit = Math.min(3000, Math.max(1, Number(url.searchParams.get('limit') || 300)));
        const rows = repos.market.getCandles(symbol, resolution, limit);
        return sendJson(res, 200, { ok: true, symbol, resolution, rows });
      }

      if (req.method === 'POST' && url.pathname === '/api/market/refresh') {
        if (config.runtime.disableNetwork) {
          return sendJson(res, 503, { ok: false, error: 'network_disabled' });
        }
        const summary = await context.market.refreshAll();
        return sendJson(res, 200, { ok: true, summary });
      }

      if (req.method === 'GET' && url.pathname === '/api/market/backfill') {
        return sendJson(res, 200, { ok: true, job: context.market.backfillStatus() });
      }

      if (req.method === 'POST' && url.pathname === '/api/market/backfill') {
        if (config.runtime.disableNetwork) {
          return sendJson(res, 503, { ok: false, error: 'network_disabled' });
        }
        const body = await readJsonBody(req);
        const days = Math.min(730, Math.max(30, Number(body.days) || 365));
        const result = context.market.startBackfill({ days });
        return sendJson(res, 202, { ok: true, started: result.started, job: result.job });
      }

      if (req.method === 'POST' && url.pathname === '/api/explorer/fetch') {
        const body = await readJsonBody(req);
        const method = String(body.method || 'GET').toUpperCase();
        if (method !== 'GET') {
          return sendJson(res, 400, {
            ok: false,
            error: 'mutation_not_allowed',
            message: 'Explorer can only execute GET requests. Mutating endpoints are display-only.',
          });
        }
        const found = findEndpoint('GET', body.path);
        if (!found) {
          return sendJson(res, 404, { ok: false, error: 'unknown_endpoint' });
        }
        const allowedQuery = new Set(
          found.endpoint.params.filter((p) => p.in === 'query').map((p) => p.name),
        );
        const query = {};
        for (const [key, value] of Object.entries(body.query || {})) {
          if (!allowedQuery.has(key)) {
            return sendJson(res, 400, {
              ok: false,
              error: 'unknown_query_param',
              message: `Query parameter "${key}" is not documented for this endpoint.`,
            });
          }
          if (value !== undefined && value !== null && String(value) !== '') query[key] = String(value);
        }
        if (config.runtime?.disableNetwork) {
          return sendJson(res, 503, { ok: false, error: 'network_disabled' });
        }
        try {
          const result = await context.connections.client.get(body.path, {
            query: Object.keys(query).length ? query : undefined,
            auth: found.endpoint.auth,
          });
          const raw = result.raw || '';
          const limit = 512 * 1024;
          const truncated = raw.length > limit;
          return sendJson(res, 200, {
            ok: true,
            endpoint: { method: 'GET', path: found.endpoint.path, auth: found.endpoint.auth },
            status: result.status,
            latencyMs: result.latencyMs,
            truncated,
            body: truncated ? null : result.data,
            preview: truncated ? raw.slice(0, limit) : null,
            responseBytes: raw.length,
          });
        } catch (err) {
          return sendJson(res, 200, {
            ok: false,
            error: err.code || 'request_failed',
            message: err.message,
            status: err.status ?? null,
            detail: err.body?.error ?? null,
          });
        }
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
