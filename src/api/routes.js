import path from 'node:path';
import fs from 'node:fs';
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
        mode: repos.appState.get('mode', 'paper'),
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
      autoTrader: context.autoTrader.isOn() ? 'on' : 'off',
      break: Boolean(context.breakEngine.active()),
      wallet: context.execution.walletSummary(),
      pnl: context.execution.pnlSummary(),
      lastStrategyRun: repos.strategies.getSyncState('strategies:last_run'),
      lastDecision: repos.strategies.listDecisions(1)[0] ?? null,
      openPositions: repos.positions.openCount(),
      idle: repos.edge.latestIdle(),
      riskState: repos.risk.allStates().map((row) => ({
        wallet: row.wallet,
        halted: Boolean(row.halted),
        suspended: Boolean(row.suspended),
        reason: row.reason,
      })),
      live: context.liveGate.status(),
      unreadNotifications: repos.notifications.unreadCount(),
      backup: (() => {
        const latest = repos.backups.latest();
        return latest
          ? { ts: latest.ts, file: latest.file, integrityOk: latest.integrity_ok, sizeBytes: latest.size_bytes }
          : null;
      })(),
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
          perpLimit: Math.min(30, Math.max(1, Number(body.perpLimit) || 20)),
        };
        if (Array.isArray(body.strategies) && body.strategies.length) {
          options.strategies = body.strategies.filter((id) => /^S\d{2}$/.test(id));
        }
        if (Array.isArray(body.optimizeStrategies) && body.optimizeStrategies.length) {
          options.optimizeStrategies = body.optimizeStrategies.filter((id) => /^S\d{2}$/.test(id));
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

      if (req.method === 'GET' && url.pathname === '/api/backtest/trades') {
        const runId = Number(url.searchParams.get('runId'));
        const strategyId = url.searchParams.get('strategy');
        const regime = url.searchParams.get('regime');
        const marketType = url.searchParams.get('market');
        const limit = Math.min(1000, Math.max(1, Number(url.searchParams.get('limit') || 300)));
        if (!runId || !strategyId || !regime || !marketType) {
          return sendJson(res, 400, { ok: false, error: 'cell_required' });
        }
        return sendJson(res, 200, {
          ok: true,
          trades: repos.backtest.tradesForCell(runId, strategyId, regime, marketType, limit),
        });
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

      if (req.method === 'GET' && url.pathname === '/api/wallet') {
        return sendJson(res, 200, {
          ok: true,
          wallet: context.execution.walletSummary(),
          ledger: repos.wallet.ledgerRows(100),
        });
      }

      if (req.method === 'POST' && url.pathname === '/api/wallet/deposit') {
        const body = await readJsonBody(req);
        const asset = String(body.asset || '').toUpperCase();
        const amount = Number(body.amount);
        if (!/^[A-Z0-9]{2,10}$/.test(asset)) {
          return sendJson(res, 400, { ok: false, error: 'invalid_asset' });
        }
        if (!(amount > 0) || amount > 1e9) {
          return sendJson(res, 400, { ok: false, error: 'invalid_amount' });
        }
        repos.wallet.credit(asset, amount, { type: 'deposit', note: body.note || 'paper deposit' });
        repos.audit.append({
          actor: 'user',
          action: 'paper_deposit',
          subject: asset,
          detail: { amount, note: body.note || null },
        });
        return sendJson(res, 200, { ok: true, wallet: context.execution.walletSummary() });
      }

      if (req.method === 'POST' && url.pathname === '/api/wallet/withdraw') {
        const body = await readJsonBody(req);
        const asset = String(body.asset || '').toUpperCase();
        const amount = Number(body.amount);
        if (!/^[A-Z0-9]{2,10}$/.test(asset)) {
          return sendJson(res, 400, { ok: false, error: 'invalid_asset' });
        }
        if (!(amount > 0) || amount > 1e9) {
          return sendJson(res, 400, { ok: false, error: 'invalid_amount' });
        }
        const remaining = repos.wallet.debit(asset, amount, {
          type: 'withdraw',
          note: body.note || 'paper withdrawal',
        });
        if (remaining === null) {
          return sendJson(res, 409, { ok: false, error: 'insufficient_balance' });
        }
        repos.audit.append({
          actor: 'user',
          action: 'paper_withdraw',
          subject: asset,
          detail: { amount, note: body.note || null },
        });
        return sendJson(res, 200, { ok: true, wallet: context.execution.walletSummary() });
      }

      if (req.method === 'POST' && url.pathname === '/api/paper/order') {
        const body = await readJsonBody(req);
        const symbol = String(body.symbol || '').toUpperCase();
        const side = body.side === 'short' ? 'short' : 'long';
        const product = repos.market.getProduct(symbol);
        if (!product) return sendJson(res, 404, { ok: false, error: 'unknown_product' });
        if (product.market_type === 'spot' && side === 'short') {
          return sendJson(res, 409, { ok: false, error: 'spot_long_only' });
        }
        if (repos.positions.openCount() >= config.riskLimits.max_concurrent_positions) {
          return sendJson(res, 409, { ok: false, error: 'max_positions' });
        }
        const quote = context.quoteProvider.getQuote(symbol);
        if (!quote) return sendJson(res, 409, { ok: false, error: 'quote_unavailable' });
        const contractValue = product.market_type === 'perp' ? Number(product.contract_value) || 1 : 1;
        const equity =
          product.market_type === 'perp'
            ? (repos.wallet.get('USD')?.available || 0) + (repos.wallet.get('USD')?.reserved || 0)
            : repos.wallet.get('INR')?.available || 0;
        const maxNotional = equity * (config.riskLimits.max_position_notional_pct / 100);
        let notional = Number(body.notional);
        if (!(notional > 0)) {
          const qty = Number(body.qty);
          if (!(qty > 0)) return sendJson(res, 400, { ok: false, error: 'notional_required' });
          notional = qty * quote.mid * contractValue;
        }
        if (notional > maxNotional + 1e-9) {
          return sendJson(res, 409, {
            ok: false,
            error: 'notional_cap',
            message: `Maximum manual notional is ${maxNotional.toFixed(2)}`,
          });
        }
        const qty = notional / (quote.mid * contractValue);
        const wallet = product.market_type === 'spot' ? 'spot' : 'perp';
        const verdict = context.risk.preTrade({
          wallet,
          marketType: product.market_type,
          symbol,
          notional,
          strategyId: null,
          quote,
          mode: 'paper',
        });
        if (!verdict.ok) {
          return sendJson(res, 409, {
            ok: false,
            error: verdict.reason,
            message: 'Manual paper order blocked by risk limits',
          });
        }
        try {
          const result = context.paperBroker.open({
            symbol,
            side,
            qty,
            strategyId: null,
            signalId: null,
            stop: body.stop ? Number(body.stop) : null,
            target: body.target ? Number(body.target) : null,
            regime: 'MANUAL',
            timeStopHours: null,
          });
          context.repos.positions.setManual(result.position.id, true);
          repos.audit.append({
            actor: 'user',
            action: 'paper_manual_order',
            subject: symbol,
            detail: { side, qty, notional, positionId: result.position.id },
          });
          return sendJson(res, 200, {
            ok: true,
            position: context.repos.positions.get(result.position.id),
            order: result.order,
          });
        } catch (err) {
          return sendJson(res, err.status || 409, {
            ok: false,
            error: err.code || 'order_failed',
            message: err.message,
            details: err.details || null,
          });
        }
      }

      if (req.method === 'GET' && url.pathname === '/api/pnl') {
        return sendJson(res, 200, { ok: true, pnl: context.execution.pnlSummary() });
      }

      if (req.method === 'GET' && url.pathname === '/api/positions') {        const status = url.searchParams.get('status') || 'open';
        if (status === 'closed') {
          const from = Number(url.searchParams.get('from') || 0);
          const to = Number(url.searchParams.get('to') || Date.now());
          return sendJson(res, 200, {
            ok: true,
            positions: repos.positions.closedRange(from, to, 2000),
          });
        }
        return sendJson(res, 200, { ok: true, positions: context.execution.openPositionsView() });
      }

      const closePositionRoute = url.pathname.match(/^\/api\/positions\/(\d+)\/close$/);
      if (req.method === 'POST' && closePositionRoute) {
        const positionId = Number(closePositionRoute[1]);
        const position = context.execution.closePosition(positionId, 'manual', 'user');
        repos.audit.append({
          actor: 'user',
          action: 'position_closed_manual',
          subject: `position/${positionId}`,
          detail: { netPnl: position.net_pnl },
        });
        return sendJson(res, 200, { ok: true, position });
      }

      if (req.method === 'GET' && url.pathname === '/api/orders') {
        const limit = Math.min(500, Math.max(1, Number(url.searchParams.get('limit') || 100)));
        return sendJson(res, 200, { ok: true, orders: repos.orders.list(limit) });
      }

      if (req.method === 'GET' && url.pathname === '/api/autotrader') {
        return sendJson(res, 200, {
          ok: true,
          autoTrader: context.autoTrader.isOn() ? 'on' : 'off',
          break: Boolean(context.breakEngine.active()),
        });
      }

      if (req.method === 'POST' && url.pathname === '/api/autotrader') {
        const body = await readJsonBody(req);
        if (body.action === 'start') {
          context.autoTrader.start({ actor: 'user' });
        } else if (body.action === 'stop') {
          context.autoTrader.stop({ actor: 'user' });
        } else {
          return sendJson(res, 400, { ok: false, error: 'invalid_action' });
        }
        return sendJson(res, 200, {
          ok: true,
          autoTrader: context.autoTrader.isOn() ? 'on' : 'off',
        });
      }

      if (req.method === 'GET' && url.pathname === '/api/break') {
        return sendJson(res, 200, { ok: true, break: context.breakEngine.status() });
      }

      if (req.method === 'GET' && url.pathname === '/api/break/history') {
        return sendJson(res, 200, { ok: true, sessions: repos.break.history(20) });
      }

      if (req.method === 'POST' && url.pathname === '/api/break/start') {
        const body = await readJsonBody(req);
        const status = context.breakEngine.start({
          dispositions: Array.isArray(body.dispositions) ? body.dispositions : [],
          actor: 'user',
        });
        return sendJson(res, 200, { ok: true, break: status });
      }

      if (req.method === 'POST' && url.pathname === '/api/break/resume') {
        const status = context.breakEngine.resume({ actor: 'user' });
        return sendJson(res, 200, { ok: true, break: status });
      }

      if (req.method === 'GET' && url.pathname === '/api/edge') {
        return sendJson(res, 200, { ok: true, ...context.edgeService.view() });
      }

      if (req.method === 'POST' && url.pathname === '/api/edge/evaluate') {
        const summary = context.edgeService.run();
        return sendJson(res, 200, { ok: true, summary, ...context.edgeService.view() });
      }

      if (req.method === 'GET' && url.pathname === '/api/edge/history') {
        const strategyId = url.searchParams.get('strategy');
        const regime = url.searchParams.get('regime');
        const marketType = url.searchParams.get('marketType');
        const source = url.searchParams.get('source') || 'paper';
        if (!strategyId || !regime || !marketType) {
          return sendJson(res, 400, { ok: false, error: 'cell_required' });
        }
        return sendJson(res, 200, {
          ok: true,
          history: repos.edge.history(strategyId, regime, marketType, source, 120),
        });
      }

      if (req.method === 'GET' && url.pathname === '/api/risk') {
        return sendJson(res, 200, {
          ok: true,
          risk: context.risk.status(),
          live: context.liveGate.status(),
          breaches: repos.risk.breaches(50),
          resets: repos.risk.resets(30),
        });
      }

      if (req.method === 'POST' && url.pathname === '/api/risk/reset') {
        const body = await readJsonBody(req);
        const wallet = body.wallet === 'spot' ? 'spot' : 'perp';
        const risk = context.risk.reset({
          wallet,
          typed: body.typed,
          actor: 'user',
          reason: body.reason || 'manual reset',
        });
        return sendJson(res, 200, { ok: true, risk });
      }

      if (req.method === 'POST' && url.pathname === '/api/risk/stop') {
        const body = await readJsonBody(req);
        const flatten = body.flatten === true;
        context.risk.emergencyStop({ typed: body.typed, flatten, actor: 'user' });
        if (body.typed === 'STOP' || body.typed === 'FLATTEN') {
          context.autoTrader.stop({ actor: 'emergency_stop' });
        }
        return sendJson(res, 200, { ok: true, risk: context.risk.status() });
      }

      if (req.method === 'GET' && url.pathname === '/api/live/status') {
        return sendJson(res, 200, { ok: true, live: context.liveGate.status(), mode: repos.appState.get('mode', 'paper') });
      }

      if (req.method === 'POST' && url.pathname === '/api/live/arm') {
        const body = await readJsonBody(req);
        const live = await context.liveGate.arm({ typed: body.typed, actor: 'user' });
        return sendJson(res, 200, { ok: true, live });
      }

      if (req.method === 'POST' && url.pathname === '/api/live/disarm') {
        const live = context.liveGate.disarm({ actor: 'user' });
        return sendJson(res, 200, { ok: true, live });
      }

      if (req.method === 'POST' && url.pathname === '/api/live/reconcile') {
        const report = await context.liveBroker.reconcile();
        repos.audit.append({ actor: 'user', action: 'live_reconcile', detail: report });
        return sendJson(res, 200, { ok: true, report });
      }

      if (req.method === 'GET' && url.pathname === '/api/mode') {
        return sendJson(res, 200, {
          ok: true,
          mode: repos.appState.get('mode', 'paper'),
          live: context.liveGate.status(),
        });
      }

      if (req.method === 'POST' && url.pathname === '/api/mode') {
        const body = await readJsonBody(req);
        if (body.mode === 'live') {
          const gate = context.liveGate.status();
          if (!gate.canTrade) {
            return sendJson(res, 409, {
              ok: false,
              error: 'LIVE_NOT_ARMED',
              details: { blockers: gate.blockers },
            });
          }
          if (repos.positions.openCount() > 0) {
            return sendJson(res, 409, { ok: false, error: 'POSITIONS_OPEN' });
          }
          repos.appState.set('mode', 'live');
          repos.audit.append({ actor: 'user', action: 'mode_live' });
        } else {
          const liveOpen = repos.positions.open().some((position) => position.mode === 'live');
          if (liveOpen) return sendJson(res, 409, { ok: false, error: 'LIVE_POSITIONS_OPEN' });
          repos.appState.set('mode', 'paper');
          repos.audit.append({ actor: 'user', action: 'mode_paper' });
        }
        return sendJson(res, 200, {
          ok: true,
          mode: repos.appState.get('mode', 'paper'),
          live: context.liveGate.status(),
        });
      }

      if (req.method === 'GET' && url.pathname === '/api/notifications') {
        const unreadOnly = url.searchParams.get('unread') === '1';
        const limit = Math.min(500, Math.max(1, Number(url.searchParams.get('limit') || 100)));
        return sendJson(res, 200, {
          ok: true,
          notifications: unreadOnly ? repos.notifications.unread(limit) : repos.notifications.list(limit),
          unread: repos.notifications.unreadCount(),
        });
      }

      if (req.method === 'POST' && url.pathname === '/api/notifications/read') {
        const body = await readJsonBody(req);
        if (body.all === true) repos.notifications.markAllRead();
        else if (body.id) repos.notifications.markRead(Number(body.id));
        return sendJson(res, 200, { ok: true, unread: repos.notifications.unreadCount() });
      }

      if (req.method === 'POST' && url.pathname === '/api/notifications/test') {
        const result = await context.notifier.test();
        return sendJson(res, 200, { ok: true, result, unread: repos.notifications.unreadCount() });
      }

      if (req.method === 'GET' && url.pathname === '/api/notifications/settings') {
        const webhook = repos.appState.get('notify_webhook', '');
        let host = null;
        try {
          host = webhook ? new URL(webhook).host : null;
        } catch {
          host = null;
        }
        return sendJson(res, 200, { ok: true, webhookConfigured: Boolean(webhook), webhookHost: host });
      }

      if (req.method === 'POST' && url.pathname === '/api/notifications/settings') {
        const body = await readJsonBody(req);
        const webhook = String(body.webhook || '').trim();
        if (webhook && !/^https?:\/\//i.test(webhook)) {
          return sendJson(res, 400, { ok: false, error: 'invalid_webhook' });
        }
        repos.appState.set('notify_webhook', webhook);
        repos.audit.append({ actor: 'user', action: 'notify_webhook_updated', detail: { configured: Boolean(webhook) } });
        return sendJson(res, 200, { ok: true, webhookConfigured: Boolean(webhook) });
      }

      if (req.method === 'GET' && url.pathname === '/api/logs') {
        const limit = Math.min(1000, Math.max(1, Number(url.searchParams.get('limit') || 200)));
        const minLevel = url.searchParams.get('level') || 'debug';
        const query = (url.searchParams.get('q') || '').toLowerCase();
        const rank = { debug: 10, info: 20, warn: 30, error: 40 };
        const threshold = rank[minLevel] || 10;
        let lines = [];
        try {
          const dir = config.paths.logDir;
          const files = fs
            .readdirSync(dir)
            .filter((name) => /^app-.*\.log$/.test(name))
            .sort()
            .reverse()
            .slice(0, 2);
          for (const file of files) {
            const text = fs.readFileSync(path.join(dir, file), 'utf8');
            const entries = text
              .split('\n')
              .filter(Boolean)
              .slice(-limit * 3)
              .map((line) => {
                try {
                  return JSON.parse(line);
                } catch {
                  return null;
                }
              })
              .filter(Boolean)
              .filter((entry) => (rank[entry.level] || 0) >= threshold)
              .filter((entry) => !query || JSON.stringify(entry).toLowerCase().includes(query));
            lines.push(...entries);
          }
        } catch {
          lines = [];
        }
        lines = lines.slice(-limit).reverse();
        return sendJson(res, 200, { ok: true, lines, file: context.logger.file() });
      }

      if (req.method === 'GET' && url.pathname === '/api/logs/files') {
        let files = [];
        try {
          files = fs
            .readdirSync(config.paths.logDir)
            .filter((name) => /^app-.*\.log$/.test(name))
            .sort()
            .reverse();
        } catch {
          files = [];
        }
        return sendJson(res, 200, { ok: true, files });
      }

      const positionDetails = url.pathname.match(/^\/api\/positions\/(\d+)$/);
      if (req.method === 'GET' && positionDetails) {
        const position = repos.positions.get(Number(positionDetails[1]));
        if (!position) return sendJson(res, 404, { ok: false, error: 'not_found' });
        const orders = repos.orders.byPosition(position.id).map((order) => ({
          ...order,
          fills: repos.orders.fills(order.id),
        }));
        const signal = position.signal_id ? repos.strategies.getSignal(position.signal_id) : null;
        return sendJson(res, 200, { ok: true, position, orders, signal });
      }

      if (req.method === 'GET' && url.pathname === '/api/trades.csv') {
        const from = Number(url.searchParams.get('from') || 0);
        const to = Number(url.searchParams.get('to') || Date.now());
        const rows = repos.positions.closedRange(from, to, 5000);
        const header = [
          'id','symbol','market_type','strategy_id','side','qty','entry_price','exit_price',
          'opened_at','closed_at','duration_sec','gross_pnl','fees','funding','net_pnl',
          'roi_pct','exit_reason','mode',
        ];
        const csv = [header.join(',')];
        for (const row of rows) {
          const fees = (row.fees_entry || 0) + (row.fees_exit || 0);
          const duration = row.closed_at ? Math.round((row.closed_at - row.opened_at) / 1000) : '';
          const roi = row.margin ? (row.net_pnl / row.margin) * 100 : '';
          csv.push(
            [
              row.id, row.symbol, row.market_type, row.strategy_id || '', row.side, row.qty,
              row.entry_price, row.exit_price, row.opened_at, row.closed_at, duration,
              row.gross_pnl, fees, row.funding_paid || 0, row.net_pnl,
              Number.isFinite(roi) ? roi.toFixed(2) : '', row.exit_reason || '', row.mode,
            ]
              .map((value) => (typeof value === 'string' && value.includes(',') ? `"${value}"` : value))
              .join(','),
          );
        }
        const payload = csv.join('\n');
        res.writeHead(200, {
          'Content-Type': 'text/csv; charset=utf-8',
          'Content-Disposition': `attachment; filename="housefly-trades-${Date.now()}.csv"`,
          'Content-Length': Buffer.byteLength(payload),
        });
        return res.end(payload);
      }

      if (req.method === 'GET' && url.pathname === '/api/backups') {
        return sendJson(res, 200, {
          ok: true,
          backups: context.backups.status(),
          github: context.githubStatus(),
        });
      }

      if (req.method === 'POST' && url.pathname === '/api/backups/run') {
        const result = await context.backups.runBackup({ trigger: 'manual' });
        return sendJson(res, result.ok ? 200 : 500, {
          ok: result.ok,
          result,
          backups: context.backups.status(),
        });
      }

      if (req.method === 'POST' && url.pathname === '/api/backups/verify') {
        const body = await readJsonBody(req);
        try {
          const report = context.backups.verify(body.file);
          return sendJson(res, 200, { ok: report.ok, report });
        } catch (err) {
          return sendJson(res, 400, { ok: false, error: err.message });
        }
      }

      if (req.method === 'POST' && url.pathname === '/api/backups/drill') {
        try {
          const report = context.backups.drill();
          return sendJson(res, 200, { ok: report.ok, report });
        } catch (err) {
          return sendJson(res, 400, { ok: false, error: err.message });
        }
      }

      if (req.method === 'GET' && url.pathname === '/api/backups/github') {
        return sendJson(res, 200, { ok: true, github: context.githubStatus() });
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
            candles: repos.market.getSyncState('candles:last_topup'),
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
        const maxPerps = Math.min(150, Math.max(4, Number(body.maxPerps) || 60));
        const result = context.market.startBackfill({ days, maxPerps });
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
