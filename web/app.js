const $ = (id) => document.getElementById(id);

const ui = {
  data: null,
  timer: null,
  refreshMs: 5000,
  toastTimer: null,
  view: 'overview',
  refreshing: false,
};

const explorer = {
  loaded: false,
  meta: null,
  endpoints: [],
  selected: null,
};

const market = {
  loaded: false,
  type: 'all',
  rows: [],
  summary: null,
  selected: null,
  pollTimer: null,
};

const strategies = {
  loaded: false,
  rows: [],
  lastRun: null,
  signals: [],
  decisions: [],
  regimes: [],
};

const backtests = {
  runsLoaded: false,
  runs: [],
  selectedId: null,
  pollTimer: null,
};

const tradesState = { open: [], closed: [], from: null, to: null };
const walletState = { data: null, ledger: [] };
const edgeState = { data: null, type: 'all', source: 'all' };
const settingsState = { risk: null, live: null, mode: 'paper' };
const notificationsState = { list: [], unread: 0 };
const logsState = { level: 'info', query: '' };
const charts = { market: null, equity: null };
const marketState = { resolution: '1h' };

const istClock = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Kolkata',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hour12: false,
});

const istDateTime = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Kolkata',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hour12: false,
});

function chartTimeLabel(time) {
  const formatted = istDateTime.format(new Date(time * 1000));
  const timePart = formatted.split(', ')[1] || '';
  return timePart.slice(0, 5);
}

function bytes(n) {
  if (!Number.isFinite(n)) return '—';
  if (n < 1024) return `${n} B`;
  if (n < 1024 ** 2) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 ** 3) return `${(n / 1024 ** 2).toFixed(2)} MB`;
  return `${(n / 1024 ** 3).toFixed(2)} GB`;
}

function duration(sec) {
  if (!Number.isFinite(sec)) return '—';
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  if (h) return `${h}h ${m}m`;
  if (m) return `${m}m ${s}s`;
  return `${s}s`;
}

function setText(id, value, cls) {
  const el = $(id);
  if (!el) return;
  el.textContent = value;
  if (cls !== undefined) el.className = cls;
}

async function api(path, options = {}) {
  const res = await fetch(path, {
    headers: { 'Content-Type': 'application/json' },
    ...options,
  });
  let body = {};
  try {
    body = await res.json();
  } catch {
    /* empty body */
  }
  if (!res.ok) {
    const err = new Error(body.message || body.error || `HTTP ${res.status}`);
    err.status = res.status;
    err.code = body.error;
    err.details = body.details;
    throw err;
  }
  return body;
}

function toast(message, kind = 'info') {
  const el = $('toast');
  el.textContent = message;
  el.className = `toast${kind === 'error' ? ' error' : ''}`;
  clearTimeout(ui.toastTimer);
  ui.toastTimer = setTimeout(() => el.classList.add('hidden'), 5000);
}

function stateClass(state, good = 'open') {
  if (state === good) return 'ok';
  if (state === 'connecting' || state === 'reconnecting') return 'warn';
  if (state === 'disabled' || state === 'stopped') return '';
  return 'bad';
}

function renderBanner(status) {
  const banner = $('banner');
  const idle = (status.idle || []).filter((row) => row.active);
  if (status.risk.ok && !status.power.safeMode) {
    if (idle.length) {
      banner.classList.remove('hidden');
      banner.classList.add('warn');
      const wallets = idle.map((row) => (row.wallet === 'perp' ? 'perps' : 'spot')).join(' + ');
      banner.textContent =
        `IDLE CAPITAL — live allocation is 0% for ${wallets}. No cell has passed the live ` +
        `gates yet (100 paper trades over 28 days plus all Edge gates). This does not block ` +
        `paper trading, and backtest-only cells cannot qualify. No real capital is deployed.`;
      banner.title =
        'Live allocation requires: paper source, >=100 paper trades, >=28 paper days, ' +
        'positive expectancy and LCB, friction >=3x, PF >=1.2, max DD <=20%, ' +
        'consistency >=0.5, stability >=0.5, allowed regime, top-50% rank, and 3 daily passes.';
      return;
    }
    banner.classList.add('hidden');
    banner.classList.remove('warn');
    banner.textContent = '';
    return;
  }
  banner.classList.remove('hidden');
  banner.classList.remove('warn');
  banner.textContent = status.risk.ok
    ? 'SAFE MODE: database integrity check failed. Power is forced OFF.'
    : `SAFE MODE: risk-limits.json does not match the approved hash. Power is forced OFF. ` +
      `Expected ${String(status.risk.expectedHash).slice(0, 12)}… actual ${String(status.risk.actualHash).slice(0, 12)}…. ` +
      'Run "npm run approve-risk -- --reason ..." only after reviewing the change.';
}

function pnlMoney(currency, value) {
  if (value === null || value === undefined || !Number.isFinite(Number(value))) return '—';
  const amount = Number(value);
  const symbol = currency === 'INR' ? '₹' : '$';
  return `${amount >= 0 ? '+' : '-'}${symbol}${Math.abs(amount).toLocaleString('en-IN', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

function setPnlValue(id, label, currency, value) {
  const el = $(id);
  if (!el) return;
  const amount = Number(value) || 0;
  el.textContent = `${label} ${pnlMoney(currency, amount)}`;
  el.className = `pnl-value${amount > 0 ? ' pos' : amount < 0 ? ' neg' : ''}`;
}

function renderPnl(pnl) {
  if (!pnl) return;
  setPnlValue('pnlTodayPerp', 'Perps', pnl.perp.currency, pnl.perp.today);
  setPnlValue('pnlTodaySpot', 'Spot', pnl.spot.currency, pnl.spot.today);
  setPnlValue('pnlAllPerp', 'Perps', pnl.perp.currency, pnl.perp.allTime);
  setPnlValue('pnlAllSpot', 'Spot', pnl.spot.currency, pnl.spot.allTime);
  setPnlValue('pnlOpenPerp', 'Perps', pnl.perp.currency, pnl.perp.openUnrealized);
  setPnlValue('pnlOpenSpot', 'Spot', pnl.spot.currency, pnl.spot.openUnrealized);
  const note = $('pnlNote');
  if (note) {
    note.textContent =
      `${pnl.perp.trades} perp + ${pnl.spot.trades} spot closed trades. ` +
      `Today: ${pnl.perp.todayTrades} perp / ${pnl.spot.todayTrades} spot closed. ` +
      'All-time includes open unrealized; USD and INR are never converted.';
  }
}

function renderTradeStatus() {
  setText('runningCount', String(tradesState.open.length));
  setText('historyCount', String(tradesState.closed.length));
  const autoOn = ui.data?.autoTrader === 'on';
  setText('tradeAutoState', autoOn ? 'ON' : 'OFF', autoOn ? 'ok' : '');
  const empty = document.querySelector('#runningTradesRows td.hint');
  if (empty && !tradesState.open.length) empty.textContent = noTradeReason();
}

function render(status) {
  ui.data = status;
  renderPnl(status.pnl);
  renderTradeStatus();
  if (status.ui?.refreshMs) ui.refreshMs = status.ui.refreshMs;

  const p = status.power;
  setText('powerState', p.power.toUpperCase(), p.power === 'on' ? 'ok' : '');
  const autoOn = status.autoTrader === 'on';
  setText('autoTraderState', autoOn ? 'ON' : 'OFF', autoOn ? 'ok' : '');
  const autoBadge = $('autoBadge');
  if (autoBadge) {
    autoBadge.textContent = autoOn ? 'AUTOTRADER ON' : 'AUTOTRADER OFF';
    autoBadge.className = `badge ${autoOn ? 'badge-auto-on' : 'badge-auto-off'}`;
  }
  setText('tradeAutoState', autoOn ? 'ON' : 'OFF', autoOn ? 'ok' : '');
  const autoBtn = $('autoBtn');
  if (autoBtn) {
    autoBtn.textContent = autoOn ? 'Stop AutoTrader' : 'Start AutoTrader';
    autoBtn.className = `btn${autoOn ? ' auto-on' : ''}`;
    autoBtn.disabled = p.power !== 'on' && !autoOn;
  }
  const breakBtn = $('breakBtn');
  if (breakBtn) {
    breakBtn.textContent = status.break ? 'Resume Break' : 'Take Break';
    breakBtn.disabled = p.power !== 'on' && !status.break;
  }
  setText('schedulerState', p.scheduler.running ? 'RUNNING' : 'STOPPED', p.scheduler.running ? 'ok' : '');
  setText('taskCount', String(p.scheduler.tasks.length));
  setText('uptime', duration(status.server.uptimeSec));
  setText(
    'powerHint',
    p.power === 'on'
      ? 'Background tasks and both Delta sockets run while Power is ON.'
      : 'Engine OFF: only the HTTP dashboard is running. No timers, no sockets, no strategy evaluation. PowerStation controls the process itself.',
  );

  setText('riskProfile', String(status.risk.profile || '—').toUpperCase());
  setText('riskDaily', `${status.risk.limits.maxDailyLossPct}%`, 'warn');
  setText('riskDrawdown', `${status.risk.limits.maxDrawdownPct}%`, 'warn');
  setText('riskPerTrade', `${status.risk.limits.riskPerTradePct}%`);
  setText('riskLeverage', `${status.risk.limits.maxLeverage}× perps`);
  setText('riskPositions', String(status.risk.limits.maxConcurrentPositions));
  setText(
    'riskHash',
    status.risk.ok
      ? `Approved ${String(status.risk.approvedAt || '').slice(0, 10)} by ${status.risk.approvedBy || '—'} · ${String(status.risk.actualHash).slice(0, 16)}…`
      : 'HASH MISMATCH — safe mode',
    status.risk.ok ? '' : 'bad',
  );

  setText('dbPath', status.data.dbFile, 'mono small');
  setText('dbSize', bytes(status.data.dbSizeBytes));
  setText('dbJournal', status.data.journalMode.toUpperCase(), status.data.journalMode === 'wal' ? 'ok' : 'warn');
  setText('dbMigrations', String(status.data.migrations));
  setText('dbHealth', String(status.data.healthRows));
  setText('dbAudit', String(status.data.auditRows));

  const wallet = status.wallet || {};
  setText('pfUsd', money(wallet.usd?.equity, '$'));
  setText('pfInr', money(wallet.inr?.equity, '₹'));
  setText('pfOpen', String(status.openPositions ?? 0));
  setText('pfPerpPnl', money(wallet.perpUnrealized, '$'), (wallet.perpUnrealized || 0) >= 0 ? 'pos' : 'neg');
  setText('pfSpotPnl', money(wallet.spotUnrealized, '₹'), (wallet.spotUnrealized || 0) >= 0 ? 'pos' : 'neg');
  const idleWallets = (status.idle || []).filter((row) => row.active).map((row) => row.wallet);
  setText('pfIdle', idleWallets.length ? `ON · ${idleWallets.join(' + ')}` : 'off', idleWallets.length ? 'warn' : 'ok');

  const conn = status.connections || {};
  const pub = conn.publicSocket || { state: 'unknown' };
  const priv = conn.privateSocket || { state: 'unknown' };
  const skew = conn.clock?.skewMs;
  setText('envKey', status.env.hasApiKey ? 'configured' : 'not configured', status.env.hasApiKey ? 'ok' : 'warn');
  setText('envProxy', status.env.hasProxy ? 'configured' : 'not configured', status.env.hasProxy ? 'ok' : 'warn');
  setText('wsPublic', pub.state.toUpperCase(), stateClass(pub.state));
  setText('wsPrivate', priv.state.toUpperCase(), stateClass(priv.state, 'open'));
  setText(
    'clockSkew',
    skew === null || skew === undefined ? (conn.networkDisabled ? 'network disabled' : '—') : `${skew} ms`,
    skew === null || skew === undefined ? '' : Math.abs(skew) <= 3000 ? 'ok' : 'bad',
  );
  setText(
    'rateBudget',
    conn.rate ? `${conn.rate.used} / ${conn.rate.limit}` : '—',
    'small',
  );
  setText('envLive', status.env.liveTradingFlag ? 'ENABLED' : 'disabled', status.env.liveTradingFlag ? 'bad' : 'ok');  const egress = conn.egress;
  setText(
    'envIp',
    `${status.env.expectedEgressIp || 'not set'}${egress?.ip ? ` · observed ${egress.ip}` : ''}`,
    `mono small${egress?.match === false ? ' bad' : ''}`,
  );
  setText('srvBind', `${status.server.host}:${status.server.port}`);
  setText('srvNode', `Node ${status.server.node}`);

  const checks = [
    {
      label: 'Dashboard bound to loopback only',
      state: status.server.host === '127.0.0.1' ? 'pass' : 'fail',
      value: `${status.server.host}:${status.server.port}`,
    },
    {
      label: 'SQLite journal mode WAL',
      state: status.data.journalMode === 'wal' ? 'pass' : 'fail',
      value: status.data.journalMode,
    },
    {
      label: 'Risk-limit hash matches approval',
      state: status.risk.ok ? 'pass' : 'fail',
      value: status.risk.ok ? 'match' : 'mismatch',
    },
    {
      label: 'Engine starts OFF on every boot',
      state: status.power.bootedAt ? 'pass' : 'warn',
      value: 'policy',
    },
    {
      label: 'Scheduler follows Engine state',
      state: status.power.scheduler.running === (status.power.power === 'on') ? 'pass' : 'fail',
      value: status.power.scheduler.running ? 'running' : 'stopped',
    },
    {
      label: 'Sockets follow Engine state',
      state:
        status.power.power === 'on'
          ? ['open', 'connecting', 'reconnecting', 'disabled'].includes(pub.state)
            ? 'pass'
            : 'warn'
          : ['stopped', 'closed', 'disabled', 'unknown'].includes(pub.state)
            ? 'pass'
            : 'warn',
      value: pub.state,
    },
    {
      label: 'Clock within 3 s of Delta',
      state: skew === null || skew === undefined ? 'warn' : Math.abs(skew) <= 3000 ? 'pass' : 'fail',
      value: skew === null || skew === undefined ? 'unmeasured' : `${skew} ms`,
    },
    {
      label: 'Egress IP matches expected',
      state:
        egress?.match === true ? 'pass' : egress?.match === false ? 'fail' : egress?.ok ? 'warn' : 'warn',
      value: egress?.ip || (egress?.error ?? 'unmeasured'),
    },
    {
      label: 'Live trading disabled',
      state: status.env.liveTradingFlag ? 'warn' : 'pass',
      value: status.env.liveTradingFlag ? 'flag set' : 'off',
    },
    {
      label: 'Secrets sent to browser',
      state: 'pass',
      value: 'none',
    },
  ];
  const list = $('checks');
  list.textContent = '';
  for (const check of checks) {
    const li = document.createElement('li');
    li.className = check.state;
    const dot = document.createElement('span');
    dot.className = 'dot';
    const label = document.createElement('span');
    label.textContent = check.label;
    const value = document.createElement('span');
    value.textContent = check.value;
    li.append(dot, label, value);
    list.appendChild(li);
  }

  renderBanner(status);

  setText('modeBadge', status.app.mode.toUpperCase());
  $('modeBadge').className = `badge badge-${status.app.mode === 'live' ? 'live' : 'paper'}`;

  const health = status.data.lastHealthAt
    ? `Health ${istDateTime.format(new Date(status.data.lastHealthAt))} IST`
    : 'Health —';
  setText('sbHealth', health);
  setText('sbApi', 'API ●', 'ok');
  setText('sbDb', `DB ${bytes(status.data.dbSizeBytes)}`, 'ok');
  setText('sbEngine', `Engine ${status.power.power === 'on' ? '●' : '○'}`, status.power.power === 'on' ? 'ok' : '');
  setText('sbWs', `WS pub ${pub.state}${priv.state && priv.state !== 'stopped' ? ` · priv ${priv.state}` : ''}`, stateClass(pub.state));
  setText('sbClock', `Clock ${skew === null || skew === undefined ? '—' : `${skew}ms`}`, Math.abs(skew || 0) <= 3000 ? 'ok' : 'bad');
  setText('sbQuota', `Quota ${conn.rate ? `${conn.rate.used}/${conn.rate.limit}` : '—'}`, '');
  setText(
    'sbBackup',
    status.backup
      ? `Backup ${status.backup.integrityOk ? '✓' : '✕'} ${istClock.format(new Date(status.backup.ts))}`
      : 'Backup —',
    status.backup ? (status.backup.integrityOk ? 'ok' : 'bad') : '',
  );
  setText('sbMode', `Mode ${status.app.mode.toUpperCase()} · Auto ${autoOn ? 'ON' : 'OFF'} · Break ${status.break ? 'ON' : 'OFF'}${(status.idle || []).some((row) => row.active) ? ' · Idle ON' : ''}`);
  setText('sbRisk', `Risk ${status.risk.ok ? '●' : '✕'} ${String(status.risk.actualHash).slice(0, 8)}`, status.risk.ok ? 'ok' : 'bad');
  setText('sbVersion', `v${status.app.version}`);
  setText('bellCount', String(status.unreadNotifications ?? 0));
}

async function load({ quiet = false } = {}) {
  try {
    const { status } = await api('/api/status');
    render(status);
    await loadAudit();
  } catch (err) {
    setText('sbApi', 'API ✕', 'bad');
    if (!quiet) toast(`Cannot reach the local server: ${err.message}`, 'error');
  }
}

async function loadAudit() {
  try {
    const { rows } = await api('/api/audit?limit=8');
    const list = $('audit');
    list.textContent = '';
    for (const row of rows) {
      const li = document.createElement('li');
      const time = document.createElement('span');
      time.className = 'a-time';
      time.textContent = istDateTime.format(new Date(row.ts));
      const action = document.createElement('span');
      action.className = 'a-action';
      action.textContent = row.action + (row.subject ? ` · ${row.subject}` : '');
      const actor = document.createElement('span');
      actor.className = 'a-actor';
      actor.textContent = row.actor;
      li.append(time, action, actor);
      li.title = JSON.stringify({ detail: row.detail, hash: row.hash, prevHash: row.prev_hash });
      list.appendChild(li);
    }
    if (!rows.length) {
      const li = document.createElement('li');
      li.textContent = 'No audit rows yet.';
      list.appendChild(li);
    }
  } catch {
    /* supplementary */
  }
}

/* ---------- views ---------- */
async function refreshActiveView() {
  if (document.visibilityState !== 'visible') return;
  if (document.querySelector('dialog[open]')) return;
  const tag = document.activeElement?.tagName;
  if (['INPUT', 'SELECT', 'TEXTAREA'].includes(tag)) return;
  try {
    if (ui.view === 'market' && market.loaded) await reloadMarket();
    else if (ui.view === 'strategies' && strategies.loaded) await reloadStrategies();
    else if (ui.view === 'edge') await loadEdge();
    else if (ui.view === 'trades') await loadTrades();
    else if (ui.view === 'wallet') await loadWallet();
    else if (ui.view === 'logs') await loadLogs();
  } catch {
    /* the next cycle retries; keep the dashboard alive */
  }
}

async function refreshTick() {
  if (ui.refreshing) return;
  ui.refreshing = true;
  try {
    await load({ quiet: true });
    await refreshActiveView();
  } finally {
    ui.refreshing = false;
  }
}

function switchView(name) {
  const target = ['explorer', 'market', 'strategies', 'trades', 'wallet', 'edge', 'settings', 'logs'].includes(name)
    ? name
    : 'overview';
  ui.view = target;
  for (const button of document.querySelectorAll('.tab')) {
    button.classList.toggle('is-active', button.dataset.view === target);
  }
  $('view-overview').classList.toggle('hidden', target !== 'overview');
  $('view-market').classList.toggle('hidden', target !== 'market');
  $('view-strategies').classList.toggle('hidden', target !== 'strategies');
  $('view-edge').classList.toggle('hidden', target !== 'edge');
  $('view-trades').classList.toggle('hidden', target !== 'trades');
  $('view-wallet').classList.toggle('hidden', target !== 'wallet');
  $('view-settings').classList.toggle('hidden', target !== 'settings');
  $('view-logs').classList.toggle('hidden', target !== 'logs');
  $('view-explorer').classList.toggle('hidden', target !== 'explorer');
  if (target === 'explorer') ensureExplorer().catch((err) => toast(err.message, 'error'));
  if (target === 'market') ensureMarket().catch((err) => toast(err.message, 'error'));
  if (target === 'strategies') ensureStrategies().catch((err) => toast(err.message, 'error'));
  if (target === 'edge') loadEdge().catch((err) => toast(err.message, 'error'));
  if (target === 'trades') loadTrades().catch((err) => toast(err.message, 'error'));
  if (target === 'wallet') loadWallet().catch((err) => toast(err.message, 'error'));
  if (target === 'settings') loadSettings().catch((err) => toast(err.message, 'error'));
  if (target === 'logs') loadLogs().catch((err) => toast(err.message, 'error'));
  if (location.hash !== `#${target}`) history.replaceState(null, '', `#${target}`);
}

/* ---------- Market ---------- */
const compactNumber = (value) => {
  if (value === null || value === undefined || !Number.isFinite(Number(value))) return '—';
  const n = Number(value);
  if (Math.abs(n) >= 1e9) return `${(n / 1e9).toFixed(2)}B`;
  if (Math.abs(n) >= 1e6) return `${(n / 1e6).toFixed(2)}M`;
  if (Math.abs(n) >= 1e3) return `${(n / 1e3).toFixed(1)}K`;
  return n.toFixed(2);
};
const fixed = (value, digits = 2) =>
  value === null || value === undefined || !Number.isFinite(Number(value))
    ? '—'
    : Number(value).toFixed(digits);

async function ensureMarket() {
  if (market.loaded) return;
  const [summary, universe] = await Promise.all([
    api('/api/market/summary'),
    api('/api/market/universe'),
  ]);
  market.summary = summary.summary;
  market.rows = universe.rows;
  market.loaded = true;
  renderMarket();
}

function universeStatus(row) {
  if (row.eligible) return { label: 'eligible', className: 'pill-yes' };
  const watch = (row.reasons || []).some((reason) => reason.gate === 'watch_only');
  return watch ? { label: 'watch', className: 'pill-watch' } : { label: 'gated', className: 'pill-no' };
}

function renderMarket() {
  const summary = market.summary || {};
  const rows = market.rows;
  setText('mktPerps', String(rows.filter((row) => row.market_type === 'perp').length));
  setText('mktSpot', String(rows.filter((row) => row.market_type === 'spot').length));
  setText('mktEligible', String(rows.filter((row) => row.eligible).length));
  const watchCount = rows.filter(
    (row) => !row.eligible && (row.reasons || []).some((reason) => reason.gate === 'watch_only'),
  ).length;
  setText('mktWatch', String(watchCount));
  setText('mktGated', String(rows.filter((row) => !row.eligible).length - watchCount));
  setText('mktCandles', compactNumber(summary.candleRows));
  setText('mktRegimes', String(rows.filter((row) => row.regime).length));
  setText(
    'mktUpdated',
    summary.lastRefresh?.at ? `Updated ${istDateTime.format(new Date(summary.lastRefresh.at))} IST` : 'Not refreshed yet',
    'hint',
  );
  renderBackfillState(summary.backfill);

  const tbody = $('marketRows');
  tbody.textContent = '';
  const filtered = rows.filter((row) => market.type === 'all' || row.market_type === market.type);
  for (const row of filtered) {
    const tr = document.createElement('tr');
    if (!row.eligible) tr.className = 'not-eligible';
    if (market.selected?.symbol === row.symbol) tr.classList.add('is-selected');
    const change = row.ticker?.change24hPct;
    const cells = [
      row.symbol,
      row.market_type,
      fixed(row.ticker?.price, row.market_type === 'spot' ? 2 : 2),
      change === null || change === undefined ? '—' : `${change >= 0 ? '+' : ''}${fixed(change, 2)}%`,
      compactNumber(row.metrics?.turnoverUsd ?? row.metrics?.turnoverInr),
      fixed(row.metrics?.spreadBps, 1),
      fixed(row.metrics?.roundTripFeeBps ?? row.metrics?.feeBps, 1),
      row.market_type === 'perp' ? fixed(row.metrics?.fundingBpsPer8h, 2) : '—',
      compactNumber(row.ticker?.oi),
      fixed(row.metrics?.atrPct, 2),
      row.metrics?.expectancyPct === null || row.metrics?.expectancyPct === undefined
        ? '—'
        : `${row.metrics.expectancyPct >= 0 ? '+' : ''}${fixed(row.metrics.expectancyPct, 3)}`,
      row.regime ? `${row.regime.regime} ${(row.regime.confidence * 100).toFixed(0)}%` : '—',
      fixed(row.score, 1),
      row.eligible ? 'YES' : 'no',
    ];
    cells.forEach((value, index) => {
      const td = document.createElement('td');
      td.textContent = String(value);
      if (index === 3 && change !== null && change !== undefined) {
        td.className = change >= 0 ? 'pos' : 'neg';
      }
      if (index === 10 && row.metrics?.expectancyPct !== null && row.metrics?.expectancyPct !== undefined) {
        td.className = row.metrics.expectancyPct >= 0 ? 'pos' : 'neg';
      }
      if (index === 13) {
        const status = universeStatus(row);
        td.innerHTML = `<span class="pill ${status.className}">${status.label}</span>`;
      }
      tr.appendChild(td);
    });
    tr.addEventListener('click', () => {
      market.selected = row;
      renderMarket();
      renderMarketDetail(row);
    });
    tbody.appendChild(tr);
  }
  if (!filtered.length) {
    const tr = document.createElement('tr');
    const td = document.createElement('td');
    td.colSpan = 14;
    td.className = 'hint';
    td.textContent = 'No universe rows yet. Turn the Engine ON and press Refresh market, or run a backfill.';
    tr.appendChild(td);
    tbody.appendChild(tr);
  }
}

async function renderMarketDetail(row) {
  const detail = $('marketDetail');
  detail.classList.remove('hidden');
  detail.textContent = '';

  const head = document.createElement('div');
  head.className = 'detail-head';
  const title = document.createElement('h2');
  title.textContent = row.symbol;
  const type = document.createElement('span');
  type.className = 'chip';
  type.textContent = row.market_type;
  const eligible = document.createElement('span');
  const status = universeStatus(row);
  eligible.className = `pill ${status.className}`;
  eligible.textContent = status.label;
  head.append(title, type, eligible);
  detail.appendChild(head);

  const grid = document.createElement('div');
  grid.className = 'detail-grid';
  const facts = [
    ['Price', fixed(row.ticker?.price)],
    ['24h', row.ticker?.change24hPct === null ? '—' : `${fixed(row.ticker?.change24hPct)}%`],
    ['Turnover', compactNumber(row.metrics?.turnoverUsd ?? row.metrics?.turnoverInr)],
    ['Volume', compactNumber(row.ticker?.volume)],
    ['OI (contracts)', row.market_type === 'perp' ? compactNumber(row.ticker?.oi) : 'none'],
    ['Spot price', row.ticker?.spotPrice === null || row.ticker?.spotPrice === undefined ? '—' : fixed(row.ticker?.spotPrice)],
    ['Bid / ask', `${fixed(row.ticker?.bestBid)} / ${fixed(row.ticker?.bestAsk)}`],
    ['Depth bid / ask', `${compactNumber(row.ticker?.bidSize)} / ${compactNumber(row.ticker?.askSize)}`],
    ['Spread bps', fixed(row.metrics?.spreadBps, 2)],
    ['Taker fee', `${fixed(row.metrics?.roundTripFeeBps ?? row.metrics?.feeBps, 2)} bps`],
    ['Maker fee', row.product?.makerFee === undefined ? '—' : `${fixed(Number(row.product.makerFee) * 10_000, 2)} bps`],
    ['Funding / 8h', row.market_type === 'perp' ? `${fixed(row.metrics?.fundingBpsPer8h, 2)} bps` : 'none'],
    ['ATR %', fixed(row.metrics?.atrPct, 2)],
    ['History', `${row.metrics?.historyDays ?? 0} days`],
    ['Depth (universe)', compactNumber(row.metrics?.depthUsd ?? row.metrics?.depthInr)],
    ['Vol suitability', row.metrics?.volSuitability === undefined ? '—' : fixed(row.metrics.volSuitability, 3)],
    [
      'Backtest expectancy',
      row.metrics?.expectancyPct === null || row.metrics?.expectancyPct === undefined
        ? 'no backtest trades'
        : `${row.metrics.expectancyPct >= 0 ? '+' : ''}${fixed(row.metrics.expectancyPct, 3)}% / trade over ${row.metrics.profitTrades} trades`,
    ],
    ['Profitability score', row.metrics?.profitabilityScore === undefined ? '—' : fixed(row.metrics.profitabilityScore, 3)],
    ['Tick / contract', `${row.product?.tickSize ?? '—'} / ${row.product?.contractValue ?? '—'}`],
    ['Initial / maint. margin', `${row.product?.initialMargin ?? '—'} / ${row.product?.maintenanceMargin ?? '—'}`],
    ['Score', fixed(row.score, 1)],
    ['Regime', row.regime ? `${row.regime.regime} (${(row.regime.confidence * 100).toFixed(0)}%)` : '—'],
  ];
  for (const [label, value] of facts) {
    const item = document.createElement('div');
    const key = document.createElement('span');
    key.textContent = label;
    const val = document.createElement('span');
    val.textContent = value;
    item.append(key, val);
    grid.appendChild(item);
  }
  detail.appendChild(grid);

  if (row.reasons?.length) {
    const list = document.createElement('ul');
    list.className = 'reasons';
    for (const reason of row.reasons) {
      const li = document.createElement('li');
      li.textContent = `${reason.gate}: ${reason.value ?? 'n/a'} (needs ${reason.threshold})`;
      list.appendChild(li);
    }
    detail.appendChild(list);
  }

  const resolutions = document.createElement('div');
  resolutions.className = 'bt-controls';
  for (const resolution of ['15m', '1h', '4h', '1d']) {
    const button = document.createElement('button');
    button.className = `chip filter${marketState.resolution === resolution ? ' is-active' : ''}`;
    button.type = 'button';
    button.textContent = resolution;
    button.addEventListener('click', () => {
      marketState.resolution = resolution;
      renderMarketDetail(row);
    });
    resolutions.appendChild(button);
  }
  detail.appendChild(resolutions);

  const note = document.createElement('p');
  note.className = 'hint';
  note.textContent = 'Loading candles…';
  detail.appendChild(note);
  try {
    const data = await api(
      `/api/market/candles?symbol=${encodeURIComponent(row.symbol)}&resolution=${marketState.resolution}&limit=300`,
    );
    note.remove();
    if (!data.rows.length) {
      const empty = document.createElement('p');
      empty.className = 'hint';
      empty.textContent = 'No candles stored. Run a backfill to populate history.';
      detail.appendChild(empty);
      return;
    }
    const chartDiv = document.createElement('div');
    chartDiv.className = 'chart';
    detail.appendChild(chartDiv);
    if (window.LightweightCharts) {
      charts.market?.remove();
      const chart = window.LightweightCharts.createChart(chartDiv, {
        height: 300,
        layout: { background: { color: 'transparent' }, textColor: '#93a0b8' },
        grid: { vertLines: { color: 'rgba(36,48,73,0.4)' }, horzLines: { color: 'rgba(36,48,73,0.4)' } },
        localization: {
          timeFormatter: (time) => istDateTime.format(new Date(time * 1000)),
        },
        rightPriceScale: { borderColor: '#243049' },
        timeScale: {
          borderColor: '#243049',
          timeVisible: true,
          tickMarkFormatter: (time) => chartTimeLabel(time),
        },
      });
      const series = chart.addSeries(window.LightweightCharts.CandlestickSeries, {
        upColor: '#39c07a',
        downColor: '#ef5a6a',
        borderVisible: false,
        wickUpColor: '#39c07a',
        wickDownColor: '#ef5a6a',
      });
      series.setData(
        data.rows.map((candle) => ({
          time: Math.floor(candle.ts / 1000),
          open: candle.open,
          high: candle.high,
          low: candle.low,
          close: candle.close,
        })),
      );
      chart.timeScale().fitContent();
      charts.market = chart;
    }

    const table = document.createElement('table');
    table.className = 'candle-table';
    table.innerHTML =
      '<thead><tr><th>Time (IST)</th><th>Open</th><th>High</th><th>Low</th><th>Close</th><th>Volume</th></tr></thead>';
    const body = document.createElement('tbody');
    for (const candle of data.rows.slice(-12)) {
      const tr = document.createElement('tr');
      for (const value of [
        istDateTime.format(new Date(candle.ts)),
        fixed(candle.open),
        fixed(candle.high),
        fixed(candle.low),
        fixed(candle.close),
        compactNumber(candle.volume),
      ]) {
        const td = document.createElement('td');
        td.textContent = value;
        tr.appendChild(td);
      }
      body.appendChild(tr);
    }
    table.appendChild(body);
    detail.appendChild(table);
  } catch (err) {
    note.textContent = `Could not load candles: ${err.message}`;
  }
}

function renderBackfillState(job) {
  const el = $('mktBackfillState');
  if (!job) {
    el.textContent = 'No backfill yet';
    return;
  }
  if (job.running) {
    el.textContent = `Backfill ${job.done}/${job.total} · ${job.current || ''}`;
    return;
  }
  if (job.error) {
    el.textContent = `Backfill failed: ${job.error}`;
    return;
  }
  el.textContent = job.finishedAt
    ? `Backfill done · ${job.done ?? 0} symbols · ${istDateTime.format(new Date(job.finishedAt))} IST`
    : 'No backfill yet';
}

async function refreshMarket() {
  const btn = $('mktRefresh');
  btn.disabled = true;
  try {
    await api('/api/market/refresh', { method: 'POST', body: '{}' });
    await reloadMarket();
    toast('Market data refreshed.');
  } catch (err) {
    toast(err.message, 'error');
  } finally {
    btn.disabled = false;
  }
}

async function reloadMarket() {
  const [summary, universe] = await Promise.all([
    api('/api/market/summary'),
    api('/api/market/universe'),
  ]);
  market.summary = summary.summary;
  market.rows = universe.rows;
  market.loaded = true;
  renderMarket();
}

async function startBackfill() {
  const btn = $('mktBackfill');
  const days = Number($('mktBackfillDays').value);
  const maxPerps = Number($('mktBackfillSymbols').value);
  btn.disabled = true;
  try {
    const result = await api('/api/market/backfill', {
      method: 'POST',
      body: JSON.stringify({ days, maxPerps }),
    });
    toast(
      result.started
        ? `Backfill started: ${days} days · top ${maxPerps} perps + all spot.`
        : 'A backfill is already running.',
    );
    if (market.pollTimer) clearInterval(market.pollTimer);
    market.pollTimer = setInterval(async () => {
      try {
        const status = await api('/api/market/backfill');
        renderBackfillState(status.job);
        if (!status.job?.running) {
          clearInterval(market.pollTimer);
          market.pollTimer = null;
          await reloadMarket();
          toast('Backfill finished.');
        }
      } catch {
        clearInterval(market.pollTimer);
        market.pollTimer = null;
      }
    }, 2000);
  } catch (err) {
    toast(err.message, 'error');
  } finally {
    btn.disabled = false;
  }
}

/* ---------- Strategies ---------- */
async function ensureStrategies() {
  if (strategies.loaded) return;
  await reloadStrategies();
  await loadBacktests();
  try {
    const { status } = await api('/api/backtest/status');
    if (status.running) startBacktestPolling();
    else if (status.runId) {
      setText('btStatus', `Latest run #${status.runId} · ${status.summary?.trades ?? 0} trades`, 'hint');
    } else if (backtests.runs.length) {
      const latest = backtests.runs[0];
      setText('btStatus', `Latest stored run #${latest.id} · ${latest.summary?.trades ?? 0} trades`, 'hint');
    } else {
      setText('btStatus', 'No backtest yet', 'hint');
    }
  } catch {
    /* status is supplementary */
  }
}

async function reloadStrategies() {
  const [list, signalList, decisionList, regimeList] = await Promise.all([
    api('/api/strategies'),
    api('/api/signals?limit=40'),
    api('/api/decisions?limit=40'),
    api('/api/market/regimes'),
  ]);
  strategies.rows = list.strategies;
  strategies.lastRun = list.lastRun;
  strategies.signals = signalList.signals;
  strategies.decisions = decisionList.decisions;
  strategies.regimes = regimeList.regimes;
  strategies.loaded = true;
  renderStrategies();
}

function renderStrategies() {
  const run = strategies.lastRun || {};
  setText('stCount', String(strategies.rows.length));
  setText('stEvaluated', run.evaluated === undefined ? '—' : String(run.evaluated));
  setText('stSignals', run.signals === undefined ? '—' : String(run.signals));
  setText('stRejected', run.rejected === undefined ? '—' : String(run.rejected));
  setText('stConflicts', run.conflicts === undefined ? '—' : String(run.conflicts));
  setText(
    'stLastRun',
    run.at ? `Last run ${istDateTime.format(new Date(run.at))} IST · ${run.durationMs} ms · ${run.symbols} symbols` : 'Not run yet',
    'hint',
  );

  const rows = $('stRows');
  rows.textContent = '';
  for (const strategy of strategies.rows) {
    const tr = document.createElement('tr');
    const cells = [
      strategy.id,
      strategy.name,
      strategy.version,
      strategy.regimes.join(', '),
      strategy.marketTypes.join(', '),
      strategy.state,
      Object.entries(strategy.params || {})
        .slice(0, 4)
        .map(([key, value]) => `${key}=${value}`)
        .join(', '),
      `${strategy.counts.accepted}/${strategy.counts.total}`,
    ];
    cells.forEach((value, index) => {
      const td = document.createElement('td');
      td.textContent = value;
      if (index === 5) td.className = strategy.state === 'live' ? 'state-live' : 'state-shadow';
      if (index === 6) td.title = JSON.stringify(strategy.params || {});
      tr.appendChild(td);
    });
    rows.appendChild(tr);
  }

  const signalRows = $('stSignalRows');
  signalRows.textContent = '';
  for (const signal of strategies.signals) {
    const tr = document.createElement('tr');
    const cells = [      istDateTime.format(new Date(signal.ts)),
      signal.strategy_id,
      signal.symbol,
      signal.side,
      fixed(signal.entry),
      fixed(signal.stop),
      signal.target === null ? 'trail' : fixed(signal.target),
      signal.rr === null ? '—' : String(signal.rr),
      signal.regime ? `${signal.regime} ${(signal.regime_confidence * 100).toFixed(0)}%` : '—',
      signal.eligible ? 'yes' : 'no',
      signal.version,
      JSON.stringify(signal.features || {}).slice(0, 60),
      signal.status,
    ];
    cells.forEach((value, index) => {
      const td = document.createElement('td');
      td.textContent = value;
      if (index === 3) td.className = signal.side === 'long' ? 'pos' : 'neg';
      if (index === 11) td.title = JSON.stringify({ features: signal.features || {}, reasons: signal.reasons || [] });
      tr.appendChild(td);
    });
    signalRows.appendChild(tr);
  }
  if (!strategies.signals.length) {
    const tr = document.createElement('tr');
    const td = document.createElement('td');
    td.colSpan = 13;
    td.className = 'hint';
    td.textContent = 'No shadow signals yet. Run an evaluation.';
    tr.appendChild(td);
    signalRows.appendChild(tr);
  }

  const regimeRows = $('regimeRows');
  regimeRows.textContent = '';
  for (const regime of strategies.regimes || []) {
    const tr = document.createElement('tr');
    const inputs = regime.inputs || {};
    for (const value of [
      regime.symbol,
      regime.regime,
      `${(Number(regime.confidence) * 100).toFixed(0)}%`,
      fixed(inputs.adx, 1),
      fixed(inputs.atrPct, 2),
      fixed(inputs.volPercentile, 1),
      fixed(inputs.ema20, 2),
      fixed(inputs.ema50, 2),
    ]) {
      const td = document.createElement('td');
      td.textContent = value;
      tr.appendChild(td);
    }
    tr.addEventListener('click', () => openRegimeHistory(regime.symbol));
    regimeRows.appendChild(tr);
  }
  if (!(strategies.regimes || []).length) {
    const tr = document.createElement('tr');
    const td = document.createElement('td');
    td.colSpan = 8;
    td.className = 'hint';
    td.textContent = 'No instrument regimes yet. Run an evaluation or wait for the next bar.';
    tr.appendChild(td);
    regimeRows.appendChild(tr);
  }

  const feed = $('stDecisions');
  feed.textContent = '';
  for (const decision of strategies.decisions) {
    const li = document.createElement('li');
    const time = document.createElement('span');
    time.className = 'a-time';
    time.textContent = istDateTime.format(new Date(decision.ts));
    const text = document.createElement('span');
    text.className = 'a-action';
    text.textContent = `${decision.action}${decision.strategy_id ? ` · ${decision.strategy_id}` : ''}${decision.symbol ? ` · ${decision.symbol}` : ''}${decision.reason ? ` — ${decision.reason}` : ''}`;
    if (decision.detail) text.title = JSON.stringify(decision.detail);
    const actor = document.createElement('span');
    actor.className = 'a-actor';
    actor.textContent = decision.action;
    li.append(time, text, actor);
    feed.appendChild(li);
  }
  if (!strategies.decisions.length) {
    const li = document.createElement('li');
    li.textContent = 'No decisions yet.';
    feed.appendChild(li);
  }
}

async function openRegimeHistory(symbol) {
  try {
    const data = await api(`/api/market/regime-history?symbol=${encodeURIComponent(symbol)}&limit=40`);
    setText('tradeDialogTitle', `${symbol} · regime history`);
    const body = $('tradeDialogBody');
    body.textContent = '';
    const table = document.createElement('table');
    table.innerHTML = '<thead><tr><th>Time (IST)</th><th>Regime</th><th>Confidence</th></tr></thead>';
    const tbody = document.createElement('tbody');
    for (const row of data.history) {
      const tr = document.createElement('tr');
      for (const value of [
        istDateTime.format(new Date(row.ts)),
        row.regime,
        `${(Number(row.confidence) * 100).toFixed(0)}%`,
      ]) {
        const td = document.createElement('td');
        td.textContent = value;
        tr.appendChild(td);
      }
      tbody.appendChild(tr);
    }
    table.appendChild(tbody);
    body.appendChild(table);
    $('tradeDialog').showModal();
  } catch (err) {
    toast(err.message, 'error');
  }
}

async function runStrategies() {  const button = $('stRun');
  button.disabled = true;
  try {
    const result = await api('/api/strategies/run', { method: 'POST', body: '{}' });
    const summary = result.summary;
    toast(
      `Evaluated ${summary.evaluated} candidates · ${summary.signals} signals · ${summary.rejected} rejected · ${summary.conflicts} conflicts.`,
    );
    await reloadStrategies();
  } catch (err) {
    toast(err.message, 'error');
  } finally {
    button.disabled = false;
  }
}

/* ---------- Backtests ---------- */
async function loadBacktests() {
  const data = await api('/api/backtest/runs?limit=20');
  backtests.runs = data.runs;
  backtests.runsLoaded = true;
  renderBacktestRuns();
  if (!backtests.selectedId && backtests.runs.length) {
    selectBacktestRun(backtests.runs[0].id).catch(() => {});
  }
}

function renderBacktestRuns() {
  const container = $('btRuns');
  container.textContent = '';
  for (const run of backtests.runs) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = `bt-run${backtests.selectedId === run.id ? ' is-selected' : ''}`;
    const title = document.createElement('span');
    title.textContent = `#${run.id} · ${run.status}`;
    const meta = document.createElement('small');
    const summary = run.summary || {};
    const funding = summary.fundingIncluded
      ? `funding included${summary.fundingMissing?.length ? ` · ${summary.fundingMissing.length} skipped` : ''}`
      : 'funding excluded';
    meta.textContent = `${summary.trades ?? '—'} trades · ${summary.liveEligible ?? '—'} eligible · ${funding}`;
    button.append(title, meta);
    button.title = JSON.stringify(run.options || {});
    button.addEventListener('click', () => selectBacktestRun(run.id));
    container.appendChild(button);
  }
  if (!backtests.runs.length) {
    const span = document.createElement('span');
    span.className = 'hint';
    span.textContent = 'No backtest runs yet.';
    container.appendChild(span);
  }
}

async function selectBacktestRun(runId) {
  backtests.selectedId = runId;
  renderBacktestRuns();
  try {
    const data = await api(`/api/backtest/runs/${runId}`);
    renderBacktestCells(data.cells);
    const report = await fetch(`/api/backtest/report/${runId}`).then((res) => res.text());
    const reportEl = $('btReport');
    reportEl.classList.remove('hidden');
    reportEl.textContent = report;
  } catch (err) {
    toast(err.message, 'error');
  }
}

function renderBacktestCells(cells) {
  const wrap = $('btCellsWrap');
  wrap.classList.remove('hidden');
  const tbody = $('btCells');
  tbody.textContent = '';
  for (const cell of cells) {
    const tr = document.createElement('tr');
    if (cell.gated) tr.className = 'not-eligible';
    const verdict = cell.gated ? 'gated' : 'eligible';
    const values = [
      cell.strategy_id,
      cell.market_type,
      cell.regime,
      String(cell.trades),
      cell.win_rate === null ? '—' : (cell.win_rate * 100).toFixed(1),
      cell.profit_factor === null ? '—' : Number(cell.profit_factor).toFixed(2),
      cell.net_pnl === null ? '—' : Number(cell.net_pnl).toFixed(2),
      cell.expectancy === null ? '—' : Number(cell.expectancy).toFixed(2),
      cell.max_dd_pct === null ? '—' : Number(cell.max_dd_pct).toFixed(1),
      cell.friction_multiple === null ? '—' : Number(cell.friction_multiple).toFixed(2),
      cell.stability === null ? '—' : Number(cell.stability).toFixed(2),
      verdict,
    ];
    values.forEach((value, index) => {
      const td = document.createElement('td');
      td.textContent = value;
      if (index === 11) td.title = cell.gated ? cell.gateReasons.join(', ') : 'passes all gates';
      tr.appendChild(td);
    });
    tr.addEventListener('click', () => openBacktestCellDetails(cell));
    tbody.appendChild(tr);
  }
  if (!cells.length) {
    const tr = document.createElement('tr');
    const td = document.createElement('td');
    td.colSpan = 12;
    td.className = 'hint';
    td.textContent = 'This run produced no cells.';
    tr.appendChild(td);
    tbody.appendChild(tr);
  }
}

async function openBacktestCellDetails(cell) {
  if (!backtests.selectedId) return;
  try {
    setText(
      'tradeDialogTitle',
      `${cell.strategy_id} · ${cell.regime}/${cell.market_type} · backtest cell`,
    );
    const body = $('tradeDialogBody');
    body.textContent = '';
    const facts = document.createElement('div');
    facts.className = 'detail-grid';
    const rows = [
      ['Run', backtests.selectedId],
      ['Version', cell.version || '—'],
      ['Trades', cell.trades],
      ['Wins / losses', `${cell.wins} / ${cell.losses}`],
      ['Win rate', cell.win_rate === null ? '—' : `${(cell.win_rate * 100).toFixed(1)}%`],
      ['Gross P&L', money(cell.gross_pnl, cell.market_type === 'spot' ? '₹' : '$')],
      ['Fees', money(cell.fees, '$')],
      ['Spread', money(cell.spread_cost, '$')],
      ['Slippage', money(cell.slippage_cost, '$')],
      ['Funding', money(cell.funding_cost, '$')],
      ['Net P&L', money(cell.net_pnl, cell.market_type === 'spot' ? '₹' : '$')],
      ['Profit factor', fixed(cell.profit_factor, 2)],
      ['Expectancy', fixed(cell.expectancy, 2)],
      ['Avg win / loss', `${fixed(cell.avg_win, 2)} / ${fixed(cell.avg_loss, 2)}`],
      ['Payoff', fixed(cell.payoff, 2)],
      ['Max DD', cell.max_dd_pct === null ? '—' : `${fixed(cell.max_dd_pct, 1)}%`],
      ['Consistency', fixed(cell.consistency, 2)],
      ['Friction ×', fixed(cell.friction_multiple, 2)],
      ['Sharpe', fixed(cell.sharpe, 3)],
      ['LCB', fixed(cell.lcb, 2)],
      ['Stability', fixed(cell.stability, 2)],
      ['State', cell.gated ? 'gated' : 'paper-eligible'],
    ];
    for (const [label, value] of rows) {
      const item = document.createElement('div');
      const key = document.createElement('span');
      key.textContent = label;
      const val = document.createElement('span');
      val.textContent = String(value ?? '—');
      item.append(key, val);
      facts.appendChild(item);
    }
    body.appendChild(facts);

    if (cell.params && Object.keys(cell.params).length) {
      const paramsTitle = document.createElement('h3');
      paramsTitle.textContent = 'Parameter snapshot';
      body.appendChild(paramsTitle);
      const pre = document.createElement('pre');
      pre.className = 'response';
      pre.textContent = JSON.stringify(cell.params, null, 2);
      body.appendChild(pre);
    }
    if (cell.symbols && Object.keys(cell.symbols).length) {
      const symbolsTitle = document.createElement('h3');
      symbolsTitle.textContent = 'Trades by symbol';
      body.appendChild(symbolsTitle);
      const pre = document.createElement('pre');
      pre.className = 'response';
      pre.textContent = JSON.stringify(cell.symbols, null, 2);
      body.appendChild(pre);
    }
    if (cell.wf?.folds?.length) {
      const wfTitle = document.createElement('h3');
      wfTitle.textContent = 'Walk-forward folds';
      body.appendChild(wfTitle);
      const table = document.createElement('table');
      table.innerHTML =
        '<thead><tr><th>IS N</th><th>IS exp</th><th>Val N</th><th>Val exp</th><th>OOS N</th><th>OOS exp</th><th>Stability</th></tr></thead>';
      const tbody = document.createElement('tbody');
      for (const fold of cell.wf.folds) {
        const tr = document.createElement('tr');
        for (const value of [
          fold.is.trades,
          fixed(fold.is.expectancy, 2),
          fold.validation.trades,
          fixed(fold.validation.expectancy, 2),
          fold.oos.trades,
          fixed(fold.oos.expectancy, 2),
          fold.stability === null ? '—' : fixed(fold.stability, 2),
        ]) {
          const td = document.createElement('td');
          td.textContent = String(value);
          tr.appendChild(td);
        }
        tbody.appendChild(tr);
      }
      table.appendChild(tbody);
      body.appendChild(table);
    }

    const data = await api(
      `/api/backtest/trades?runId=${backtests.selectedId}&strategy=${encodeURIComponent(cell.strategy_id)}&regime=${encodeURIComponent(cell.regime)}&market=${encodeURIComponent(cell.market_type)}&limit=200`,
    );
    const tradesTitle = document.createElement('h3');
    tradesTitle.textContent = `Recent trades (${data.trades.length})`;
    body.appendChild(tradesTitle);
    if (data.trades.length) {
      const table = document.createElement('table');
      table.innerHTML =
        '<thead><tr><th>Entry</th><th>Exit</th><th>Symbol</th><th>Side</th><th>Net</th><th>Reason</th><th>MFE%</th><th>MAE%</th></tr></thead>';
      const tbody = document.createElement('tbody');
      for (const trade of data.trades) {
        const tr = document.createElement('tr');
        for (const value of [
          istDateTime.format(new Date(trade.entry_ts)),
          istDateTime.format(new Date(trade.exit_ts)),
          trade.symbol,
          trade.side,
          fixed(trade.net_pnl, 2),
          trade.exit_reason,
          fixed(trade.mfe_pct, 2),
          fixed(trade.mae_pct, 2),
        ]) {
          const td = document.createElement('td');
          td.textContent = String(value);
          tr.appendChild(td);
        }
        tbody.appendChild(tr);
      }
      table.appendChild(tbody);
      body.appendChild(table);
    } else {
      const hint = document.createElement('p');
      hint.className = 'hint';
      hint.textContent = 'No trades stored for this cell.';
      body.appendChild(hint);
    }
    $('tradeDialog').showModal();
  } catch (err) {
    toast(err.message, 'error');
  }
}

async function runBacktest() {  const button = $('btRun');
  button.disabled = true;
  try {
    const days = Number($('btDays').value);
    const perpLimit = Number($('btPerps').value);
    const result = await api('/api/backtest/run', {
      method: 'POST',
      body: JSON.stringify({ days, perpLimit }),
    });
    if (!result.started) {
      toast('A backtest is already running.');
    } else {
      toast(`Backtest #${result.runId} started (${days} days, ${perpLimit} perps).`);
      startBacktestPolling();
    }
  } catch (err) {
    toast(err.message, 'error');
  } finally {
    button.disabled = false;
  }
}

function startBacktestPolling() {
  if (backtests.pollTimer) clearInterval(backtests.pollTimer);
  const tick = async () => {
    try {
      const { status } = await api('/api/backtest/status');
      if (status.running) {
        const progress = status.progress || {};
        setText(
          'btStatus',
          `Run #${status.runId} · ${progress.processed ?? 0}/${progress.total ?? 0} · ${progress.symbol || ''} ${progress.strategy || ''}`,
          'hint',
        );
        return;
      }
      clearInterval(backtests.pollTimer);
      backtests.pollTimer = null;
      if (status.error) {
        setText('btStatus', `Failed: ${status.error}`, 'hint bad');
        toast(`Backtest failed: ${status.error}`, 'error');
      } else if (status.runId) {
        setText('btStatus', `Run #${status.runId} complete · ${status.summary?.trades ?? 0} trades`, 'hint');
        await loadBacktests();
        await selectBacktestRun(status.runId);
        toast('Backtest complete.');
      }
    } catch (err) {
      clearInterval(backtests.pollTimer);
      backtests.pollTimer = null;
      toast(err.message, 'error');
    }
  };
  tick();
  backtests.pollTimer = setInterval(tick, 2000);
}

/* ---------- Edge Scorecard ---------- */
async function loadEdge() {
  const data = await api('/api/edge');
  edgeState.data = data;
  renderEdge();
}

function renderEdge() {
  const data = edgeState.data;
  if (!data) return;
  const cells = data.cells || [];
  const liveEligible = cells.filter(
    (cell) => !cell.gated && ['live', 'live_candidate'].includes(cell.state),
  ).length;
  const idle = (data.idle || []).filter((row) => row.active);
  setText('edCells', String(cells.length));
  setText('edPaper', String(cells.filter((cell) => cell.source === 'paper').length));
  setText('edEligible', String(liveEligible));
  setText('edIdle', idle.length ? idle.map((row) => row.wallet).join(' + ') : 'off');
  setText(
    'edLastRun',
    data.lastRun?.ts
      ? `Last evaluation ${istDateTime.format(new Date(data.lastRun.ts))} IST · ${data.lastRun.cells} cells`
      : 'Not evaluated yet',
    'hint',
  );

  const idleBanner = $('idleBanner');
  if (idle.length) {
    idleBanner.classList.remove('hidden');
    idleBanner.textContent = `IDLE CAPITAL — live allocation is 0% for ${idle
      .map((row) => {
        const wallet = row.wallet === 'perp' ? 'perps' : 'spot';
        const detail = row.details || {};
        return `${wallet} (${row.reason || 'no eligible cells'}, day ${detail.daysEligible ?? 0}${detail.rampRemaining ? `, ramp ${detail.rampRemaining}` : ''})`;
      })
      .join(' + ')}. Paper evidence continues; this only affects live allocation, not paper entries.`;
    idleBanner.title =
      'A cell needs 100 paper trades over 28 days and every Edge gate before live allocation ' +
      'starts. Backtest cells are evidence only and never qualify.';
  } else {
    idleBanner.classList.add('hidden');
  }

  const rows = cells.filter(
    (cell) =>
      (edgeState.type === 'all' || cell.market_type === edgeState.type) &&
      (edgeState.source === 'all' || cell.source === edgeState.source),
  );
  const tbody = $('edRows');
  tbody.textContent = '';
  for (const cell of rows) {
    const tr = document.createElement('tr');
    const gates = cell.gateReasons?.length ? cell.gateReasons.slice(0, 2).join(', ') : 'pass';
    const values = [
      cell.strategy_id,
      cell.market_type,
      cell.regime,
      cell.source,
      String(cell.trades),
      cell.win_rate === null ? '—' : (cell.win_rate * 100).toFixed(1),
      cell.profit_factor === null ? '—' : Number(cell.profit_factor).toFixed(2),
      cell.expectancy === null ? '—' : Number(cell.expectancy).toFixed(2),
      cell.lcb === null ? '—' : Number(cell.lcb).toFixed(2),
      cell.max_dd_pct === null ? '—' : Number(cell.max_dd_pct).toFixed(1),
      cell.friction_multiple === null ? '—' : Number(cell.friction_multiple).toFixed(2),
      cell.stability === null ? '—' : Number(cell.stability).toFixed(2),
      cell.avg_win === null ? '—' : Number(cell.avg_win).toFixed(2),
      cell.avg_loss === null ? '—' : Number(cell.avg_loss).toFixed(2),
      cell.payoff === null ? '—' : Number(cell.payoff).toFixed(2),
      cell.consistency === null ? '—' : Number(cell.consistency).toFixed(2),
      cell.score === null ? '—' : Number(cell.score).toFixed(1),
      cell.rank_pct === null ? '—' : Number(cell.rank_pct).toFixed(0),
      cell.state,
      gates,
    ];
    values.forEach((value, index) => {
      const td = document.createElement('td');
      td.textContent = value;
      if (index === 19) td.title = cell.gateReasons?.join(', ') || 'all gates pass';
      if (index === 18) {
        td.className = ['live', 'live_candidate'].includes(cell.state) ? 'pos' : '';
      }
      tr.appendChild(td);
    });
    tr.addEventListener('click', () => openEdgeDetails(cell));
    tbody.appendChild(tr);
  }
  if (!rows.length) {
    const tr = document.createElement('tr');
    const td = document.createElement('td');
    td.colSpan = 20;
    td.className = 'hint';
    td.textContent = 'No scored cells yet. Evaluate after a backtest or paper trades.';
    tr.appendChild(td);
    tbody.appendChild(tr);
  }

  const allocations = $('allocationRows');
  allocations.textContent = '';
  for (const row of data.allocations || []) {
    const tr = document.createElement('tr');
    let caps = row.caps_json;
    if (typeof caps === 'string') {
      try {
        caps = JSON.parse(caps);
      } catch {
        caps = null;
      }
    }
    const capsText = caps
      ? `cap ${(Number(caps.max_capital_allocation_pct) * 100).toFixed(0)}% · strat ${(Number(caps.max_strategy_allocation_pct) * 100).toFixed(0)}% · ramp ${Number(caps.ramp_factor).toFixed(2)}`
      : '—';
    for (const value of [
      row.strategy_id,
      row.regime,
      row.market_type,
      row.wallet,
      money(row.budget, row.wallet === 'spot' ? '₹' : '$'),
      `${(Number(row.weight) * 100).toFixed(1)}%`,
      Number(row.edge_score).toFixed(1),
      capsText,
      row.reason || '—',
    ]) {
      const td = document.createElement('td');
      td.textContent = value;
      tr.appendChild(td);
    }
    allocations.appendChild(tr);
  }
  if (!(data.allocations || []).length) {
    const tr = document.createElement('tr');
    const td = document.createElement('td');
    td.colSpan = 9;
    td.className = 'hint';
    td.textContent = 'No live allocation: Idle Capital.';
    tr.appendChild(td);
    allocations.appendChild(tr);
  }

  const idleHistory = $('idleHistory');
  if (idleHistory) {
    idleHistory.textContent = '';
    for (const row of data.idleHistory || []) {
      const li = document.createElement('li');
      const time = document.createElement('span');
      time.className = 'a-time';
      time.textContent = istDateTime.format(new Date(row.ts));
      const text = document.createElement('span');
      text.className = 'a-action';
      const detail = row.details || {};
      text.textContent = `${row.wallet} · ${row.active ? 'IDLE' : 'active'} · ${row.reason || '—'} · eligible ${detail.eligible ?? 0}/${detail.total ?? 0} · days ${detail.daysEligible ?? 0}${detail.rampRemaining ? ` · ramp ${detail.rampRemaining}` : ''}`;
      const actor = document.createElement('span');
      actor.className = 'a-actor';
      actor.textContent = detail.rampFactor === undefined ? '' : `ramp ×${Number(detail.rampFactor).toFixed(2)}`;
      li.append(time, text, actor);
      idleHistory.appendChild(li);
    }
    if (!(data.idleHistory || []).length) {
      const li = document.createElement('li');
      li.textContent = 'No idle-regime history yet.';
      idleHistory.appendChild(li);
    }
  }

  const promotions = $('promotionRows');
  promotions.textContent = '';
  for (const row of data.promotions || []) {
    const li = document.createElement('li');
    const time = document.createElement('span');
    time.className = 'a-time';
    time.textContent = istDateTime.format(new Date(row.ts));
    const text = document.createElement('span');
    text.className = 'a-action';
    text.textContent = `${row.strategy_id} ${row.regime}/${row.market_type}: ${row.from_state} → ${row.to_state} · score ${row.score === null ? '—' : Number(row.score).toFixed(1)}`;
    text.title = row.reasons_json || '';
    const actor = document.createElement('span');
    actor.className = 'a-actor';
    actor.textContent = row.actor || 'system';
    li.append(time, text, actor);
    promotions.appendChild(li);
  }
  if (!(data.promotions || []).length) {
    const li = document.createElement('li');
    li.textContent = 'No promotions or demotions yet.';
    promotions.appendChild(li);
  }
}

async function openEdgeDetails(cell) {
  try {
    setText('tradeDialogTitle', `${cell.strategy_id} · ${cell.regime}/${cell.market_type} · ${cell.source}`);
    const body = $('tradeDialogBody');
    body.textContent = '';
    const facts = document.createElement('div');
    facts.className = 'detail-grid';
    const rows = [
      ['Trades', cell.trades],
      ['Wins / losses', `${cell.wins} / ${cell.losses}`],
      ['Win rate', cell.win_rate === null ? '—' : `${(cell.win_rate * 100).toFixed(1)}%`],
      ['Gross P&L', money(cell.gross_pnl, cell.market_type === 'spot' ? '₹' : '$')],
      ['Fees', money(cell.fees, '$')],
      ['Funding', money(cell.funding_cost, '$')],
      ['Spread', money(cell.spread_cost, '$')],
      ['Slippage', money(cell.slippage_cost, '$')],
      ['Net P&L', money(cell.net_pnl, cell.market_type === 'spot' ? '₹' : '$')],
      ['Profit factor', fixed(cell.profit_factor, 2)],
      ['Expectancy', fixed(cell.expectancy, 2)],
      ['Avg win / loss', `${fixed(cell.avg_win, 2)} / ${fixed(cell.avg_loss, 2)}`],
      ['Payoff', fixed(cell.payoff, 2)],
      ['LCB', fixed(cell.lcb, 2)],
      ['Max DD', cell.max_dd_pct === null ? '—' : `${fixed(cell.max_dd_pct, 1)}%`],
      ['Consistency', fixed(cell.consistency, 2)],
      ['Friction ×', fixed(cell.friction_multiple, 2)],
      ['Stability', fixed(cell.stability, 2)],
      ['Score / rank', `${fixed(cell.score, 1)} / ${fixed(cell.rank_pct, 0)}`],
      ['State', cell.state],
      ['Source', cell.source],
      [
        'Paper evidence',
        cell.source === 'paper'
          ? `${cell.trades} trades · ${fixed(cell.metrics?.paperDays, 1)} days`
          : 'not paper — backtest evidence only',
      ],
    ];
    for (const [label, value] of rows) {
      const item = document.createElement('div');
      const key = document.createElement('span');
      key.textContent = label;
      const val = document.createElement('span');
      val.textContent = String(value ?? '—');
      item.append(key, val);
      facts.appendChild(item);
    }
    body.appendChild(facts);
    if (cell.metrics?.edge) {
      const componentsTitle = document.createElement('h3');
      componentsTitle.textContent = 'Score components';
      body.appendChild(componentsTitle);
      const pre = document.createElement('pre');
      pre.className = 'response';
      pre.textContent = JSON.stringify(cell.metrics.edge, null, 2);
      body.appendChild(pre);
    }
    const gateTitle = document.createElement('h3');
    gateTitle.textContent = 'Gate results';
    body.appendChild(gateTitle);
    const gates = document.createElement('p');
    gates.className = 'hint';
    gates.textContent = (cell.gateReasons || []).join(', ') || 'All gates pass.';
    body.appendChild(gates);

    const data = await api(
      `/api/edge/history?strategy=${encodeURIComponent(cell.strategy_id)}&regime=${encodeURIComponent(cell.regime)}&marketType=${encodeURIComponent(cell.market_type)}&source=${encodeURIComponent(cell.source)}`,
    );
    const historyTitle = document.createElement('h3');
    historyTitle.textContent = 'Score history';
    body.appendChild(historyTitle);
    if (data.history.length) {
      const table = document.createElement('table');
      table.innerHTML = '<thead><tr><th>Time (IST)</th><th>Score</th><th>State</th><th>Trades</th></tr></thead>';
      const tbody = document.createElement('tbody');
      for (const row of data.history) {
        const tr = document.createElement('tr');
        for (const value of [
          istDateTime.format(new Date(row.ts)),
          fixed(row.score, 1),
          row.state,
          String(row.trades),
        ]) {
          const td = document.createElement('td');
          td.textContent = value;
          tr.appendChild(td);
        }
        tbody.appendChild(tr);
      }
      table.appendChild(tbody);
      body.appendChild(table);
    } else {
      const hint = document.createElement('p');
      hint.className = 'hint';
      hint.textContent = 'No prior history for this cell.';
      body.appendChild(hint);
    }
    $('tradeDialog').showModal();
  } catch (err) {
    toast(err.message, 'error');
  }
}

async function evaluateEdge() {  const button = $('edEvaluate');
  button.disabled = true;
  try {
    const result = await api('/api/edge/evaluate', { method: 'POST', body: '{}' });
    toast(`Evaluated ${result.summary.cells} cells · ${result.summary.paperCells} paper · ${result.summary.backtestCells} backtest.`);
    edgeState.data = result;
    renderEdge();
    await load({ quiet: true });
  } catch (err) {
    toast(err.message, 'error');
  } finally {
    button.disabled = false;
  }
}

/* ---------- Settings and risk ---------- */
async function loadSettings() {
  const [risk, live, mode, notificationSettings, backupData, breakHistory] = await Promise.all([
    api('/api/risk'),
    api('/api/live/status'),
    api('/api/mode'),
    api('/api/notifications/settings'),
    api('/api/backups'),
    api('/api/break/history'),
  ]);
  settingsState.risk = risk.risk;
  settingsState.breaches = risk.breaches || [];
  settingsState.resets = risk.resets || [];
  settingsState.breakHistory = breakHistory.sessions || [];
  settingsState.live = live.live;
  settingsState.mode = mode.mode;
  settingsState.backups = backupData;
  renderSettings();
  renderBackups();
  renderBreakHistory();
  setText(
    'webhookStatus',
    notificationSettings.webhookConfigured
      ? `configured (${notificationSettings.webhookHost || 'host hidden'})`
      : 'not configured',
    'hint',
  );
}

function renderBackups() {
  const data = settingsState.backups;
  if (!data) return;
  const backups = data.backups;
  setText('backupPath', `Backup folder: ${backups.dir}`);
  const last = backups.lastRun;
  setText(
    'backupStatus',
    last
      ? `${last.status}${last.file ? ` · ${last.file}` : ''}${last.error ? ` · ${last.error}` : ''}`
      : backups.latest
        ? `latest ${backups.latest.file}`
        : 'no backup yet',
    'hint',
  );
  const rows = $('backupRows');
  rows.textContent = '';
  for (const backup of backups.list || []) {
    const tr = document.createElement('tr');
    for (const value of [
      istDateTime.format(new Date(backup.ts)),
      backup.file || '—',
      backup.size_bytes === null ? '—' : bytes(backup.size_bytes),
      backup.integrity_ok ? 'ok' : backup.status === 'failed' ? '—' : 'failed',
      backup.fileExists === false ? 'missing' : backup.status,
      backup.trigger || '—',
      backup.sha256 ? `${backup.sha256.slice(0, 12)}…` : '—',
    ]) {
      const td = document.createElement('td');
      td.textContent = value;
      if (backup.error) td.title = backup.error;
      if (backup.manifest) td.title = JSON.stringify(backup.manifest);
      tr.appendChild(td);
    }
    rows.appendChild(tr);
  }
  if (!(backups.list || []).length) {
    const tr = document.createElement('tr');
    const td = document.createElement('td');
    td.colSpan = 7;
    td.className = 'hint';
    td.textContent = 'No backups yet.';
    tr.appendChild(td);
    rows.appendChild(tr);
  }
  const github = data.github;
  setText(
    'githubStatus',
    github.ok
      ? `GitHub: ${github.branch} · ${github.clean ? 'clean' : `${github.changedFiles} uncommitted`} · ${github.lastCommit}${github.ahead === null ? '' : ` · ahead ${github.ahead}/behind ${github.behind}`}`
      : `GitHub: ${github.error}`,
    'hint',
  );
}

function renderBreakHistory() {
  const list = $('breakHistory');
  if (!list) return;
  list.textContent = '';
  for (const session of settingsState.breakHistory || []) {
    const li = document.createElement('li');
    const time = document.createElement('span');
    time.className = 'a-time';
    time.textContent = istDateTime.format(new Date(session.started_at));
    const text = document.createElement('span');
    text.className = 'a-action';
    const actions = (session.dispositions || [])
      .map((row) => `#${row.position_id}:${row.action}`)
      .join(' ');
    text.textContent = `Break ${session.status}${session.ended_at ? ` · ended ${istDateTime.format(new Date(session.ended_at))}` : ''} · ${actions || 'no positions'}`;
    const actor = document.createElement('span');
    actor.className = 'a-actor';
    actor.textContent = session.note || '';
    li.append(time, text, actor);
    list.appendChild(li);
  }
  if (!(settingsState.breakHistory || []).length) {
    const li = document.createElement('li');
    li.textContent = 'No Break sessions recorded.';
    list.appendChild(li);
  }
}

async function runBackupNow() {  try {
    const result = await api('/api/backups/run', { method: 'POST', body: '{}' });
    toast(result.ok ? 'Database backup complete.' : `Backup failed: ${result.result?.error}`, result.ok ? 'info' : 'error');
    await loadSettings();
    await load({ quiet: true });
  } catch (err) {
    toast(err.message, 'error');
  }
}

async function verifyBackup() {
  try {
    const result = await api('/api/backups/verify', { method: 'POST', body: '{}' });
    toast(
      result.ok
        ? `Backup verified · integrity ${result.report.integrityOk ? 'ok' : 'failed'} · hash ${result.report.hashMatches === false ? 'mismatch' : 'match'}`
        : `Verification failed: ${result.error}`,
      result.ok ? 'info' : 'error',
    );
    await loadSettings();
  } catch (err) {
    toast(err.message, 'error');
  }
}

async function runRestoreDrill() {
  try {
    const result = await api('/api/backups/drill', { method: 'POST', body: '{}' });
    toast(
      result.ok
        ? `Restore drill passed · ${result.report.restored.counts?.positions ?? 0} positions · integrity ok`
        : 'Restore drill failed',
      result.ok ? 'info' : 'error',
    );
    await loadSettings();
  } catch (err) {
    toast(err.message, 'error');
  }
}

async function saveWebhook() {
  const webhook = $('webhookInput').value.trim();
  try {
    await api('/api/notifications/settings', {
      method: 'POST',
      body: JSON.stringify({ webhook }),
    });
    $('webhookInput').value = '';
    toast(webhook ? 'Webhook saved.' : 'Webhook cleared.');
    await loadSettings();
  } catch (err) {
    toast(err.message, 'error');
  }
}

function renderSettings() {
  const risk = settingsState.risk;
  const live = settingsState.live;
  if (!risk) return;
  const limits = risk.wallets?.[0]?.limits || {};
  setText('setProfile', String(ui.data?.risk?.profile || 'AGGRESSIVE').toUpperCase());
  setText('setDaily', `${limits.max_daily_loss_pct ?? '—'}%`);
  setText('setDd', `${limits.max_drawdown_pct ?? '—'}%`);
  setText('setRisk', `${limits.risk_per_trade_pct ?? '—'}%`);
  setText('setLev', `${limits.max_leverage ?? '—'}×`);
  setText('setMode', `Mode ${settingsState.mode.toUpperCase()}`, `chip${settingsState.mode === 'live' ? ' mode-active' : ''}`);

  const cards = $('riskCards');
  cards.textContent = '';
  for (const wallet of risk.wallets || []) {
    const card = document.createElement('article');
    card.className = 'card risk-card';
    const title = document.createElement('h2');
    title.textContent = wallet.wallet === 'perp' ? 'Perps (USD)' : 'Spot (INR)';
    card.appendChild(title);
    const dl = document.createElement('dl');
    for (const [label, value] of [
      ['Equity', money(wallet.equity, wallet.wallet === 'perp' ? '$' : '₹')],
      ['Day start', money(wallet.dayStart, wallet.wallet === 'perp' ? '$' : '₹')],
      ['Day P&L', wallet.dailyPct === null ? '—' : `${Number(wallet.dailyPct).toFixed(2)}%`],
      ['Drawdown', wallet.drawdownPct === null ? '—' : `${Number(wallet.drawdownPct).toFixed(2)}%`],
      ['High-water mark', money(wallet.hwm, wallet.wallet === 'perp' ? '$' : '₹')],
    ]) {
      const row = document.createElement('div');
      const dt = document.createElement('dt');
      dt.textContent = label;
      const dd = document.createElement('dd');
      dd.textContent = value;
      row.append(dt, dd);
      dl.appendChild(row);
    }
    card.appendChild(dl);
    const status = document.createElement('p');
    status.className = `risk-status ${wallet.halted || wallet.suspended ? 'bad' : ''}`;
    status.textContent = wallet.halted
      ? `HALTED — ${wallet.reason || 'risk breach'} (new entries blocked; positions kept)`
      : wallet.suspended
        ? `SUSPENDED — ${wallet.reason || 'max drawdown'}`
        : 'Trading within limits';
    card.appendChild(status);
    const reset = document.createElement('div');
    reset.className = 'risk-reset';
    const input = document.createElement('input');
    input.className = 'bt-input';
    input.type = 'text';
    input.placeholder = 'Type RESET';
    const button = document.createElement('button');
    button.className = 'btn';
    button.type = 'button';
    button.textContent = 'Reset';
    button.addEventListener('click', () => {
      resetRisk(wallet.wallet, input.value.trim());
    });
    reset.append(input, button);
    card.appendChild(reset);
    cards.appendChild(card);
  }

  const liveChips = $('liveChips');
  liveChips.textContent = '';
  for (const [label, value, ok] of [
    ['Env flag', live.envFlag ? 'on' : 'off', live.envFlag],
    ['Armed', live.armed ? 'yes' : 'no', live.armed],
    ['Key access', live.keyVerified ? 'authenticated' : 'unverified', live.keyVerified],
    ['Spot verified', live.spotVerified ? 'yes' : 'no', live.spotVerified],
  ]) {
    const chip = document.createElement('span');
    chip.className = 'chip';
    chip.innerHTML = `${label} <strong>${value}</strong>`;
    if (!ok) chip.classList.add('mode-active');
    liveChips.appendChild(chip);
  }
  setText(
    'liveBlockers',
    live.canTrade
      ? 'Live gate open. Real orders would be possible after mode switch.'
      : `Blockers: ${live.blockers.join(', ')}`,
    'hint',
  );
  $('modePaper').classList.toggle('mode-active', settingsState.mode === 'paper');
  $('modeLive').classList.toggle('mode-active', settingsState.mode === 'live');

  const breaches = $('breachRows');
  breaches.textContent = '';
  for (const breach of settingsState.breaches || []) {
    const li = document.createElement('li');
    const time = document.createElement('span');
    time.className = 'a-time';
    time.textContent = istDateTime.format(new Date(breach.ts));
    const text = document.createElement('span');
    text.className = 'a-action';
    text.textContent = `${breach.wallet} · ${breach.kind} · ${Number(breach.value).toFixed(2)} (limit ${breach.limit_value})`;
    if (breach.details) text.title = JSON.stringify(breach.details);
    const actor = document.createElement('span');
    actor.className = 'a-actor';
    actor.textContent = breach.resolved_at
      ? `resolved ${istDateTime.format(new Date(breach.resolved_at))} by ${breach.resolved_by || '—'}`
      : 'unresolved';
    li.append(time, text, actor);
    breaches.appendChild(li);
  }
  for (const reset of settingsState.resets || []) {
    const li = document.createElement('li');
    const time = document.createElement('span');
    time.className = 'a-time';
    time.textContent = istDateTime.format(new Date(reset.ts));
    const text = document.createElement('span');
    text.className = 'a-action';
    text.textContent = `${reset.wallet} · risk reset · ${reset.reason || ''}`;
    const actor = document.createElement('span');
    actor.className = 'a-actor';
    actor.textContent = reset.actor || 'user';
    li.append(time, text, actor);
    breaches.appendChild(li);
  }
  if (!(settingsState.breaches || []).length && !(settingsState.resets || []).length) {
    const li = document.createElement('li');
    li.textContent = 'No breaches or resets recorded.';
    breaches.appendChild(li);
  }
}

async function resetRisk(wallet, typed) {
  try {
    await api('/api/risk/reset', {
      method: 'POST',
      body: JSON.stringify({ wallet, typed, reason: 'UI manual reset' }),
    });
    toast(`${wallet} risk reset.`);
    await loadSettings();
    await load({ quiet: true });
  } catch (err) {
    toast(err.message, 'error');
  }
}

async function emergencyStop(flatten) {
  const typed = $('stopTyped').value.trim();
  try {
    await api('/api/risk/stop', {
      method: 'POST',
      body: JSON.stringify({ typed, flatten }),
    });
    $('stopTyped').value = '';
    toast(flatten ? 'Emergency stop: entries halted, positions flattened.' : 'Emergency stop: entries halted.');
    await loadSettings();
    await load({ quiet: true });
  } catch (err) {
    toast(err.message, 'error');
  }
}

async function armLive() {
  try {
    await api('/api/live/arm', {
      method: 'POST',
      body: JSON.stringify({ typed: $('armTyped').value.trim() }),
    });
    toast('Live armed. Mode remains paper until you switch it.');
    $('armTyped').value = '';
    await loadSettings();
    await load({ quiet: true });
  } catch (err) {
    toast(err.message, 'error');
  }
}

async function disarmLive() {
  try {
    await api('/api/live/disarm', { method: 'POST', body: '{}' });
    toast('Live disarmed.');
    await loadSettings();
    await load({ quiet: true });
  } catch (err) {
    toast(err.message, 'error');
  }
}

async function reconcileLive() {
  try {
    const result = await api('/api/live/reconcile', { method: 'POST', body: '{}' });
    toast(`Reconciled: ${result.report.adopted.length} orphan(s) adopted.`);
    await loadSettings();
  } catch (err) {
    toast(err.message, 'error');
  }
}

async function switchMode(mode) {
  try {
    await api('/api/mode', { method: 'POST', body: JSON.stringify({ mode }) });
    toast(`Mode set to ${mode.toUpperCase()}.`);
    await loadSettings();
    await load({ quiet: true });
  } catch (err) {
    toast(err.message, 'error');
  }
}

/* ---------- Notifications ---------- */
async function loadNotifications() {
  const data = await api('/api/notifications?limit=100');
  notificationsState.list = data.notifications;
  notificationsState.unread = data.unread;
  setText('bellCount', String(data.unread));
  return data;
}

function renderNotificationList() {
  const list = $('notifyList');
  list.textContent = '';
  for (const notification of notificationsState.list) {
    const li = document.createElement('li');
    const head = document.createElement('div');
    head.className = 'n-head';
    const title = document.createElement('span');
    title.className = `n-title${notification.read ? '' : ' unread'}`;
    title.textContent = `${notification.severity.toUpperCase()} · ${notification.title}`;
    const meta = document.createElement('span');
    meta.className = 'n-meta';
    meta.textContent = `${notification.category} · ${istDateTime.format(new Date(notification.ts))}`;
    head.append(title, meta);
    li.appendChild(head);
    if (notification.body) {
      const body = document.createElement('div');
      body.className = 'n-body';
      body.textContent = notification.body;
      li.appendChild(body);
    }
    const delivered = notification.delivered || {};
    const channels = [
      `in-app ${delivered.inApp ? '✓' : '·'}`,
      delivered.macos ? `macOS ${delivered.macos.ok ? '✓' : `✕ ${delivered.macos.error || ''}`}` : null,
      delivered.webhook ? `webhook ${delivered.webhook.ok ? '✓' : `✕ ${delivered.webhook.error || delivered.webhook.status || ''}`}` : null,
    ].filter(Boolean);
    const delivery = document.createElement('div');
    delivery.className = 'n-meta';
    delivery.textContent = channels.join(' · ');
    li.appendChild(delivery);
    if (notification.data && Object.keys(notification.data).length) {
      li.title = JSON.stringify(notification.data);
    }
    list.appendChild(li);
  }
  if (!notificationsState.list.length) {
    const li = document.createElement('li');
    li.textContent = 'No notifications yet.';
    list.appendChild(li);
  }
  setText('notifyUnread', `${notificationsState.unread} unread`);
}

async function openNotifications() {
  await loadNotifications();
  renderNotificationList();
  $('notifyDialog').showModal();
}

async function markAllNotificationsRead() {
  await api('/api/notifications/read', { method: 'POST', body: JSON.stringify({ all: true }) });
  await loadNotifications();
  renderNotificationList();
}

async function sendTestNotification() {
  const result = await api('/api/notifications/test', { method: 'POST', body: '{}' });
  toast(result.result?.delivered?.macos?.ok ? 'Test sent (macOS + in-app).' : 'Test added in-app; macOS may be silent.');
  await loadNotifications();
  renderNotificationList();
}

/* ---------- Logs and health ---------- */
async function loadLogs() {
  const [statusResponse, healthResponse, logsResponse] = await Promise.all([
    api('/api/status'),
    api('/api/health?limit=60'),
    api(
      `/api/logs?limit=300&level=${encodeURIComponent(logsState.level)}&q=${encodeURIComponent(logsState.query)}`,
    ),
  ]);
  renderHealth(statusResponse.status, healthResponse.samples);
  const view = $('logView');
  view.textContent = logsResponse.lines.length
    ? logsResponse.lines
        .map((line) => {
          const extra = Object.entries(line)
            .filter(([key]) => !['ts', 'level', 'msg'].includes(key))
            .map(([key, value]) => `${key}=${typeof value === 'object' ? JSON.stringify(value) : value}`)
            .join(' ');
          return `${line.ts} ${String(line.level).toUpperCase().padEnd(5)} ${line.msg}${extra ? ` ${extra}` : ''}`;
        })
        .join('\n')
    : 'No matching log entries.';
}

function renderHealth(status, samples) {
  const conn = status.connections || {};
  const pub = conn.publicSocket || { state: 'unknown' };
  const priv = conn.privateSocket || { state: 'unknown' };
  const skew = conn.clock?.skewMs;
  const chips = $('healthChips');
  chips.textContent = '';
  for (const [label, value, ok] of [
    ['API', 'local', true],
    ['WS public', pub.state, pub.state === 'open'],
    ['WS private', priv.state, priv.state === 'open'],
    ['Clock', skew === null || skew === undefined ? '—' : `${skew}ms`, Math.abs(skew || 0) <= 3000],
    ['DB', bytes(status.data.dbSizeBytes), status.data.journalMode === 'wal'],
    ['Engine', status.power.scheduler.running ? 'running' : 'stopped', status.power.scheduler.running],
    ['Risk', (status.riskState || []).some((row) => row.halted) ? 'halted' : 'ok', !(status.riskState || []).some((row) => row.halted)],
    ['Live', status.live?.canTrade ? 'armed' : 'closed', false],
  ]) {
    const chip = document.createElement('span');
    chip.className = 'chip';
    chip.innerHTML = `${label} <strong>${value}</strong>`;
    if (!ok) chip.classList.add('mode-active');
    chips.appendChild(chip);
  }

  const cards = $('healthCards');
  cards.textContent = '';
  const items = [
    ['API', `local · ${status.server.host}:${status.server.port}`, 'HTTP server'],
    ['WebSockets', `public ${pub.state} · private ${priv.state}`, `${pub.tickerCount ?? 0} tickers cached`],
    ['Clock / quota', `${skew === null || skew === undefined ? '—' : `${skew} ms`} · ${conn.rate?.used ?? '—'}/${conn.rate?.limit ?? '—'}`, '5-minute rate window'],
    ['Database', `${bytes(status.data.dbSizeBytes)} · ${status.data.journalMode}`, `${status.data.healthRows} health samples`],
    ['Engine', `${status.power.scheduler.running ? 'running' : 'stopped'} · ${status.power.scheduler.tasks.length} tasks`, `uptime ${duration(status.server.uptimeSec)}`],
    ['Risk / mode', `${(status.riskState || []).some((row) => row.halted) ? 'halted' : 'within limits'} · ${status.app.mode.toUpperCase()}`, status.break ? 'Break active' : 'Break off'],
  ];
  for (const [title, value, sub] of items) {
    const card = document.createElement('article');
    card.className = 'card';
    const heading = document.createElement('h2');
    heading.textContent = title;
    const strong = document.createElement('p');
    strong.className = 'mono';
    strong.style.fontSize = '13px';
    strong.textContent = value;
    const hint = document.createElement('p');
    hint.className = 'hint';
    hint.textContent = sub;
    card.append(heading, strong, hint);
    cards.appendChild(card);
  }

  const rows = $('healthRows');
  rows.textContent = '';
  for (const sample of samples || []) {
    const data = sample.data || {};
    const tr = document.createElement('tr');
    const connections = data.connections || {};
    for (const value of [
      istDateTime.format(new Date(sample.ts)),
      data.rssMb === undefined ? '—' : String(data.rssMb),
      data.dbSizeBytes === undefined ? '—' : bytes(data.dbSizeBytes),
      data.power || '—',
      data.autoTrader || '—',
      connections.publicSocket?.state || '—',
      connections.clock?.skewMs === undefined || connections.clock?.skewMs === null ? '—' : `${connections.clock.skewMs}ms`,
      connections.rate ? `${connections.rate.used}/${connections.rate.limit}` : '—',
    ]) {
      const td = document.createElement('td');
      td.textContent = value;
      tr.appendChild(td);
    }
    rows.appendChild(tr);
  }
  if (!(samples || []).length) {
    const tr = document.createElement('tr');
    const td = document.createElement('td');
    td.colSpan = 8;
    td.className = 'hint';
    td.textContent = 'No health samples yet.';
    tr.appendChild(td);
    rows.appendChild(tr);
  }
}

/* ---------- Trades ---------- */
function money(value, symbol = '$') {
  if (value === null || value === undefined || !Number.isFinite(Number(value))) return '—';
  return `${symbol}${Number(value).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

async function loadTrades() {
  const closedParams = new URLSearchParams({ status: 'closed' });
  if (tradesState.from) closedParams.set('from', String(tradesState.from));
  if (tradesState.to) closedParams.set('to', String(tradesState.to));
  const [openData, closedData] = await Promise.all([
    api('/api/positions?status=open'),
    api(`/api/positions?${closedParams.toString()}`),
  ]);
  tradesState.open = openData.positions;
  tradesState.closed = closedData.positions;
  renderTrades();
  setText('runningCount', String(tradesState.open.length));
  setText('historyCount', String(tradesState.closed.length));
  const autoOn = ui.data?.autoTrader === 'on';
  setText('tradeAutoState', autoOn ? 'ON' : 'OFF', autoOn ? 'ok' : '');
  setText(
    'tradesUpdated',
    `Running ${tradesState.open.length} · History ${tradesState.closed.length} · ${istDateTime.format(new Date())} IST`,
    'hint',
  );
}

function applyTradeFilters() {
  const parse = (value, endOfDay = false) => {
    if (!value) return null;
    const suffix = endOfDay ? 'T23:59:59+05:30' : 'T00:00:00+05:30';
    return Date.parse(`${value}${suffix}`);
  };
  tradesState.from = parse($('tradeFrom').value, false);
  tradesState.to = parse($('tradeTo').value, true);
  loadTrades().catch((err) => toast(err.message, 'error'));
}

function exportTradesCsv() {
  const params = new URLSearchParams();
  if (tradesState.from) params.set('from', String(tradesState.from));
  if (tradesState.to) params.set('to', String(tradesState.to));
  window.location.href = `/api/trades.csv?${params.toString()}`;
}

async function openTradeDetails(positionId) {
  try {
    const data = await api(`/api/positions/${positionId}`);
    const position = data.position;
    const body = $('tradeDialogBody');
    body.textContent = '';
    setText(
      'tradeDialogTitle',
      `${position.symbol} · ${position.side} · ${position.status.toUpperCase()}`,
    );

    const facts = document.createElement('div');
    facts.className = 'detail-grid';
    const entries = [
      ['Type', position.market_type],
      ['Strategy', position.strategy_id || 'manual'],
      ['Signal id', position.signal_id ?? '—'],
      ['Regime', position.regime || '—'],
      ['Side', position.side],
      ['Qty', fixed(position.qty, 6)],
      ['Entry', fixed(position.entry_price)],
      ['Exit', position.exit_price === null ? '—' : fixed(position.exit_price)],
      ['Leverage', position.leverage === null ? '—' : `${fixed(position.leverage, 2)}×`],
      ['Invested', money(position.margin, position.market_type === 'spot' ? '₹' : '$')],
      ['Notional', money(position.notional, position.market_type === 'spot' ? '₹' : '$')],
      ['Gross P&L', position.gross_pnl === null ? '—' : money(position.gross_pnl, position.market_type === 'spot' ? '₹' : '$')],
      ['Fees', money((position.fees_entry || 0) + (position.fees_exit || 0), '$')],
      ['Funding', money(position.funding_paid, '$')],
      ['Spread / slippage', `${money(position.spread_cost, '$')} / ${money(position.slippage_cost, '$')}`],
      ['TDS estimate', money(position.tds_estimate, '₹')],
      ['Net P&L', position.net_pnl === null ? '—' : money(position.net_pnl, position.market_type === 'spot' ? '₹' : '$')],
      ['Duration', position.closed_at ? duration(Math.round((position.closed_at - position.opened_at) / 1000)) : duration(Math.round((Date.now() - position.opened_at) / 1000))],
      ['Time stop', position.time_stop_hours === null ? '—' : `${fixed(position.time_stop_hours, 1)} h`],
      ['Break session', position.break_session_id || '—'],
      ['Exit reason', position.exit_reason || '—'],
      ['MFE / MAE', `${fixed(position.mfe_pct, 2)}% / ${fixed(position.mae_pct, 2)}%`],
      ['Updated', position.updated_at ? istDateTime.format(new Date(position.updated_at)) : '—'],
    ];
    for (const [label, value] of entries) {
      const item = document.createElement('div');
      const key = document.createElement('span');
      key.textContent = label;
      const val = document.createElement('span');
      val.textContent = value;
      item.append(key, val);
      facts.appendChild(item);
    }
    body.appendChild(facts);

    const orderTitle = document.createElement('h3');
    orderTitle.textContent = 'Orders and fills';
    body.appendChild(orderTitle);
    if (data.orders.length) {
      const table = document.createElement('table');
      table.innerHTML =
        '<thead><tr><th>Time</th><th>Client ID</th><th>Type</th><th>Side</th><th>Qty</th><th>Price</th><th>Fee</th><th>State</th><th>Reason</th></tr></thead>';
      const tbody = document.createElement('tbody');
      for (const order of data.orders) {
        const tr = document.createElement('tr');
        for (const value of [
          istDateTime.format(new Date(order.ts)),
          order.client_order_id,
          order.order_type,
          order.side,
          fixed(order.filled_qty, 4),
          fixed(order.avg_fill_price),
          fixed(order.fee, 4),
          order.state,
          order.reason || '—',
        ]) {
          const td = document.createElement('td');
          td.textContent = value;
          if (order.intent_json) td.title = order.intent_json;
          tr.appendChild(td);
        }
        tbody.appendChild(tr);
      }
      table.appendChild(tbody);
      body.appendChild(table);
    } else {
      const hint = document.createElement('p');
      hint.className = 'hint';
      hint.textContent = 'No linked orders for this position.';
      body.appendChild(hint);
    }

    const fills = (data.orders || []).flatMap((order) =>
      (order.fills || []).map((fill) => ({ ...fill, side: order.side, clientOrderId: order.client_order_id })),
    );
    if (fills.length) {
      const fillsTitle = document.createElement('h3');
      fillsTitle.textContent = 'Fills';
      body.appendChild(fillsTitle);
      const fillsTable = document.createElement('table');
      fillsTable.innerHTML =
        '<thead><tr><th>Time</th><th>Order</th><th>Side</th><th>Qty</th><th>Price</th><th>Fee</th></tr></thead>';
      const fillsBody = document.createElement('tbody');
      for (const fill of fills) {
        const tr = document.createElement('tr');
        for (const value of [
          istDateTime.format(new Date(fill.ts)),
          fill.clientOrderId,
          fill.side,
          fixed(fill.qty, 6),
          fixed(fill.price),
          fixed(fill.fee, 4),
        ]) {
          const td = document.createElement('td');
          td.textContent = value;
          tr.appendChild(td);
        }
        fillsBody.appendChild(tr);
      }
      fillsTable.appendChild(fillsBody);
      body.appendChild(fillsTable);
    }

    if (data.signal) {
      const signalTitle = document.createElement('h3');
      signalTitle.textContent = 'Signal features';
      body.appendChild(signalTitle);
      const pre = document.createElement('pre');
      pre.className = 'response';
      pre.textContent = JSON.stringify(
        {
          side: data.signal.side,
          version: data.signal.version,
          eligible: Boolean(data.signal.eligible),
          regime: data.signal.regime,
          reasons: data.signal.reasons,
          features: data.signal.features,
        },
        null,
        2,
      );
      body.appendChild(pre);
    }
    $('tradeDialog').showModal();
  } catch (err) {
    toast(err.message, 'error');
  }
}

async function placeManualOrder() {
  const symbol = $('manualSymbol').value.trim().toUpperCase();
  const side = $('manualSide').value;
  const notional = Number($('manualNotional').value);
  if (!symbol || !(notional > 0)) return toast('Symbol and notional are required.', 'error');
  try {
    await api('/api/paper/order', {
      method: 'POST',
      body: JSON.stringify({
        symbol,
        side,
        notional,
        stop: $('manualStop').value || undefined,
        target: $('manualTarget').value || undefined,
      }),
    });
    toast(`Manual paper ${side} opened on ${symbol}.`);
    $('manualNotional').value = '';
    $('manualStop').value = '';
    $('manualTarget').value = '';
    await loadTrades();
    await loadWallet().catch(() => {});
    await load({ quiet: true });
  } catch (err) {
    toast(err.message, 'error');
  }
}

function renderTradeHead(head, columns) {
  head.textContent = '';
  const tr = document.createElement('tr');
  for (const label of columns) {
    const th = document.createElement('th');
    th.textContent = label;
    tr.appendChild(th);
  }
  head.appendChild(tr);
}

function noTradeReason() {
  const status = ui.data;
  if (!status) return 'Status is still loading. No entry will be placed until the status is known.';
  if (status.power.power !== 'on') {
    return 'Engine is stopped (SAFE MODE). No new entries can be placed until the risk hash is approved.';
  }
  if (status.break) {
    return 'Break is active — new entries and scanning are paused. Resume Break before AutoTrader can enter.';
  }
  if (status.autoTrader !== 'on') {
    return 'AutoTrader is OFF, so no strategy entries are being placed. Start AutoTrader, or use the manual paper order above.';
  }
  const run = status.lastStrategyRun;
  const last = status.lastDecision;
  const parts = [];
  if (run?.at) parts.push(`last evaluation ${istDateTime.format(new Date(run.at))} IST`);
  if (run) {
    parts.push(`${run.signals ?? 0} signals`, `${run.rejected ?? 0} rejected`, `${run.duplicates ?? 0} duplicates`);
  }
  if (last?.reason) {
    parts.push(
      `latest decision: ${last.action || '—'}${last.strategy_id ? ` ${last.strategy_id}` : ''}${last.symbol ? ` ${last.symbol}` : ''} · ${last.reason}`,
    );
  }
  return `AutoTrader is ON and waiting for an eligible signal.${parts.length ? ` ${parts.join(' · ')}.` : ''}`;
}

function renderRunningTrades() {
  const head = $('runningTradesHead');
  const body = $('runningTradesRows');
  const columns = ['Symbol', 'Type', 'Strategy', 'Side', 'Qty', 'Entry', 'Mark', 'Invested', 'Notional', 'P&L', 'ROI %', 'MFE %', 'MAE %', 'Stop', 'Target', 'Liq', 'Age', 'Mode', 'Action'];
  renderTradeHead(head, columns);
  body.textContent = '';
  for (const position of tradesState.open) {
    const row = document.createElement('tr');
    const cells = [
      position.symbol,
      position.market_type,
      position.strategy_id || '—',
      position.side,
      fixed(position.qty, 4),
      fixed(position.entry_price),
      fixed(position.mark),
      money(position.margin, '$'),
      money(position.notional, position.market_type === 'spot' ? '₹' : '$'),
      money(position.unrealized_pnl, position.market_type === 'spot' ? '₹' : '$'),
      fixed(position.roi_pct, 2),
      fixed(position.mfe_pct, 2),
      fixed(position.mae_pct, 2),
      fixed(position.stop),
      position.target === null ? '—' : fixed(position.target),
      position.liquidation === null ? '—' : fixed(position.liquidation),
      duration(position.age_seconds),
      position.mode,
    ];
    cells.forEach((value, index) => {
      const td = document.createElement('td');
      td.textContent = value;
      if (index === 9) td.className = Number(position.unrealized_pnl) >= 0 ? 'pos' : 'neg';
      if (index === 3) td.className = position.side === 'long' ? 'pos' : 'neg';
      row.appendChild(td);
    });
    if (position.manual) row.title = 'Manual control: automated exits disabled';
    row.addEventListener('click', (event) => {
      if (event.target.closest('button')) return;
      openTradeDetails(position.id);
    });
    const actionCell = document.createElement('td');
    const close = document.createElement('button');
    close.className = 'btn';
    close.type = 'button';
    close.textContent = 'Close';
    close.addEventListener('click', async (event) => {
      event.stopPropagation();
      close.disabled = true;
      try {
        await api(`/api/positions/${position.id}/close`, { method: 'POST', body: '{}' });
        toast(`Closed ${position.symbol}.`);
        await loadTrades();
        await load({ quiet: true });
      } catch (err) {
        toast(err.message, 'error');
        close.disabled = false;
      }
    });
    actionCell.appendChild(close);
    row.appendChild(actionCell);
    body.appendChild(row);
  }
  if (!tradesState.open.length) {
    const empty = document.createElement('tr');
    const td = document.createElement('td');
    td.colSpan = columns.length;
    td.className = 'hint';
    td.textContent = noTradeReason();
    empty.appendChild(td);
    body.appendChild(empty);
  }
}

function renderHistoryTrades() {
  const head = $('historyTradesHead');
  const body = $('historyTradesRows');
  const columns = ['Entry', 'Exit', 'Duration', 'Symbol', 'Type', 'Strategy', 'Side', 'Qty', 'Entry', 'Exit', 'Fees', 'Net P&L', 'ROI %', 'Reason', 'Mode'];
  renderTradeHead(head, columns);
  body.textContent = '';
  for (const position of tradesState.closed) {
    const row = document.createElement('tr');
    const cells = [
      istDateTime.format(new Date(position.opened_at)),
      position.closed_at ? istDateTime.format(new Date(position.closed_at)) : '—',
      duration(Math.round(((position.closed_at || Date.now()) - position.opened_at) / 1000)),
      position.symbol,
      position.market_type,
      position.strategy_id || '—',
      position.side,
      fixed(position.qty, 4),
      fixed(position.entry_price),
      fixed(position.exit_price),
      money((position.fees_entry || 0) + (position.fees_exit || 0), '$'),
      money(position.net_pnl, position.market_type === 'spot' ? '₹' : '$'),
      position.margin ? fixed((position.net_pnl / position.margin) * 100, 2) : '—',
      position.exit_reason || '—',
      position.mode,
    ];
    cells.forEach((value, index) => {
      const td = document.createElement('td');
      td.textContent = value;
      if (index === 11) td.className = Number(position.net_pnl) >= 0 ? 'pos' : 'neg';
      if (index === 6) td.className = position.side === 'long' ? 'pos' : 'neg';
      row.appendChild(td);
    });
    row.addEventListener('click', () => openTradeDetails(position.id));
    body.appendChild(row);
  }
  if (!tradesState.closed.length) {
    const empty = document.createElement('tr');
    const td = document.createElement('td');
    td.colSpan = columns.length;
    td.className = 'hint';
    td.textContent = 'No closed paper trades in this date range.';
    empty.appendChild(td);
    body.appendChild(empty);
  }
}

function renderTrades() {
  renderRunningTrades();
  renderHistoryTrades();
}

/* ---------- Wallet ---------- */
async function loadWallet() {
  const data = await api('/api/wallet');
  walletState.data = data.wallet;
  walletState.ledger = data.ledger;
  renderWallet();
  await renderEquityChart();
}

async function renderEquityChart() {
  const el = $('equityChart');
  if (!el || !window.LightweightCharts) return;
  try {
    const data = await api('/api/positions?status=closed');
    const trades = [...data.positions].sort((a, b) => a.closed_at - b.closed_at);
    if (!trades.length) {
      el.textContent = 'No closed paper trades yet.';
      return;
    }
    charts.equity?.remove();
    el.textContent = '';
    const chart = window.LightweightCharts.createChart(el, {
      height: 220,
      layout: { background: { color: 'transparent' }, textColor: '#93a0b8' },
      grid: { vertLines: { color: 'rgba(36,48,73,0.4)' }, horzLines: { color: 'rgba(36,48,73,0.4)' } },
      localization: {
        timeFormatter: (time) => istDateTime.format(new Date(time * 1000)),
      },
      rightPriceScale: { borderColor: '#243049' },
      leftPriceScale: { borderColor: '#243049', visible: true },
      timeScale: {
        borderColor: '#243049',
        timeVisible: true,
        tickMarkFormatter: (time) => chartTimeLabel(time),
      },
    });
    const perpSeries = chart.addSeries(window.LightweightCharts.LineSeries, {
      color: '#6cb8e8',
      lineWidth: 2,
      priceScaleId: 'left',
      title: 'Perps USD',
    });
    const spotSeries = chart.addSeries(window.LightweightCharts.LineSeries, {
      color: '#f5b942',
      lineWidth: 2,
      priceScaleId: 'right',
      title: 'Spot INR',
    });
    let perp = 0;
    let spot = 0;
    const perpPoints = [];
    const spotPoints = [];
    for (const trade of trades) {
      if (trade.market_type === 'perp') perp += trade.net_pnl;
      else spot += trade.net_pnl;
      const time = Math.floor(trade.closed_at / 1000);
      if (trade.market_type === 'perp') perpPoints.push({ time, value: perp });
      else spotPoints.push({ time, value: spot });
    }
    perpSeries.setData(perpPoints);
    spotSeries.setData(spotPoints);
    chart.timeScale().fitContent();
    charts.equity = chart;
  } catch {
    el.textContent = 'Equity curve unavailable.';
  }
}

function renderWallet() {
  const wallet = walletState.data;
  if (!wallet) return;
  setText('usdAvailable', money(wallet.usd.available, '$'));
  setText('usdReserved', money(wallet.usd.reserved, '$'));
  setText('usdEquity', money(wallet.usd.equity, '$'));
  setText('inrAvailable', money(wallet.inr.available, '₹'));
  setText('inrEquity', money(wallet.inr.equity, '₹'));
  setText('tdsWarning', wallet.tdsWarning, 'hint');
  const coins = $('coinList');
  coins.textContent = '';
  if (!wallet.coins.length) {
    const li = document.createElement('li');
    li.className = 'muted';
    li.textContent = 'No coin holdings';
    coins.appendChild(li);
  }
  for (const coin of wallet.coins) {
    const li = document.createElement('li');
    const name = document.createElement('span');
    name.textContent = `${coin.asset} ${fixed(coin.qty, 6)}`;
    const value = document.createElement('span');
    value.className = 'muted';
    value.textContent = coin.value_inr === null ? '—' : money(coin.value_inr, '₹');
    li.append(name, value);
    coins.appendChild(li);
  }
  const ledger = $('ledgerRows');
  ledger.textContent = '';
  for (const row of walletState.ledger) {
    const tr = document.createElement('tr');
    for (const value of [
      istDateTime.format(new Date(row.ts)),
      row.asset,
      row.type,
      fixed(row.amount, 6),
      fixed(row.balance_after, 6),
      row.note || '—',
    ]) {
      const td = document.createElement('td');
      td.textContent = value;
      tr.appendChild(td);
    }
    ledger.appendChild(tr);
  }
  if (!walletState.ledger.length) {
    const tr = document.createElement('tr');
    const td = document.createElement('td');
    td.colSpan = 6;
    td.className = 'hint';
    td.textContent = 'No ledger rows yet.';
    tr.appendChild(td);
    ledger.appendChild(tr);
  }
}

async function walletMove(action) {
  const asset = $('walletAsset').value;
  const amount = Number($('walletAmount').value);
  if (!(amount > 0)) return toast('Enter a positive amount.', 'error');
  try {
    await api(`/api/wallet/${action}`, {
      method: 'POST',
      body: JSON.stringify({ asset, amount, note: `UI ${action}` }),
    });
    $('walletAmount').value = '';
    toast(`${action === 'deposit' ? 'Deposited' : 'Withdrew'} ${amount} ${asset} (simulated).`);
    await loadWallet();
    await load({ quiet: true });
  } catch (err) {
    toast(err.message, 'error');
  }
}

/* ---------- AutoTrader and Break ---------- */
async function toggleAutoTrader() {
  const on = ui.data?.autoTrader === 'on';
  try {
    await api('/api/autotrader', {
      method: 'POST',
      body: JSON.stringify({ action: on ? 'stop' : 'start' }),
    });
    toast(on ? 'AutoTrader stopped.' : 'AutoTrader started.');
    await load({ quiet: true });
  } catch (err) {
    toast(err.message, 'error');
  }
}

async function openBreakFlow() {
  if (ui.data?.break) {
    try {
      await api('/api/break/resume', { method: 'POST', body: '{}' });
      toast('Break ended. AutoTrader state is unchanged.');
      await load({ quiet: true });
      if (!$('view-trades').classList.contains('hidden')) await loadTrades();
    } catch (err) {
      toast(err.message, 'error');
    }
    return;
  }
  try {
    const data = await api('/api/break');
    const container = $('breakPositions');
    container.textContent = '';
    const positions = data.break.positions;
    if (!positions.length) {
      const p = document.createElement('p');
      p.className = 'break-empty';
      p.textContent = 'No open positions. Break will stop new entries and scanning.';
      container.appendChild(p);
      $('breakConfirm').disabled = false;
    } else {
      for (const position of positions) {
        const row = document.createElement('div');
        row.className = 'break-row';
        const label = document.createElement('span');
        label.innerHTML = `<strong>${position.symbol}</strong> ${position.side} · P&L ${money(
          position.unrealized_pnl,
          position.market_type === 'spot' ? '₹' : '$',
        )}`;
        const select = document.createElement('select');
        select.className = 'select break-action';
        select.dataset.positionId = String(position.id);
        for (const [value, text] of [
          ['', 'Choose…'],
          ['exit', 'Exit Now'],
          ['continue', 'Continue Managing'],
          ['manual', 'Manual (close-only)'],
        ]) {
          const option = document.createElement('option');
          option.value = value;
          option.textContent = text;
          select.appendChild(option);
        }
        select.addEventListener('change', updateBreakConfirm);
        row.append(label, select);
        container.appendChild(row);
      }
      $('breakConfirm').disabled = true;
    }
    $('breakDialog').showModal();
  } catch (err) {
    toast(err.message, 'error');
  }
}

function updateBreakConfirm() {
  const selects = [...document.querySelectorAll('.break-action')];
  $('breakConfirm').disabled = selects.some((select) => !select.value);
}

async function confirmBreak() {
  const dispositions = [...document.querySelectorAll('.break-action')].map((select) => ({
    positionId: Number(select.dataset.positionId),
    action: select.value,
  }));
  try {
    await api('/api/break/start', {
      method: 'POST',
      body: JSON.stringify({ dispositions }),
    });
    toast('Break active. New entries are stopped.');
    await load({ quiet: true });
    if (!$('view-trades').classList.contains('hidden')) await loadTrades();
  } catch (err) {
    toast(err.message, 'error');
  }
}

/* ---------- API Explorer ---------- */
async function ensureExplorer() {
  if (explorer.loaded) return;
  const data = await api('/api/explorer');
  explorer.meta = data.meta;
  explorer.endpoints = data.endpoints;
  explorer.loaded = true;
  $('apiCount').textContent = `${data.meta.count} operations`;
  renderApiList('');
}

function renderApiList(filter) {
  const list = $('apiList');
  list.textContent = '';
  const needle = String(filter || '').trim().toLowerCase();
  const rows = explorer.endpoints.filter((endpoint) => {
    if (!needle) return true;
    return (
      endpoint.path.toLowerCase().includes(needle) ||
      endpoint.method.toLowerCase().includes(needle) ||
      endpoint.summary.toLowerCase().includes(needle) ||
      endpoint.tag.toLowerCase().includes(needle)
    );
  });
  for (const endpoint of rows) {
    const li = document.createElement('li');
    const button = document.createElement('button');
    button.type = 'button';
    button.className = `api-item${explorer.selected?.path === endpoint.path && explorer.selected?.method === endpoint.method ? ' is-selected' : ''}`;
    const method = document.createElement('span');
    method.className = `method method-${endpoint.method.toLowerCase()}`;
    method.textContent = endpoint.method;
    const text = document.createElement('span');
    const path = document.createElement('span');
    path.className = 'api-path';
    path.textContent = endpoint.path;
    const summary = document.createElement('span');
    summary.className = 'api-summary';
    summary.textContent = endpoint.summary;
    text.append(path, summary);
    button.append(method, text);
    button.addEventListener('click', () => {
      explorer.selected = endpoint;
      renderApiList($('apiSearch').value);
      renderEndpoint(endpoint);
    });
    li.appendChild(button);
    list.appendChild(li);
  }
  if (!rows.length) {
    const li = document.createElement('li');
    li.className = 'hint';
    li.textContent = 'No matching endpoint.';
    list.appendChild(li);
  }
}

function renderEndpoint(endpoint) {
  const detail = $('apiDetail');
  detail.textContent = '';

  const head = document.createElement('div');
  head.className = 'endpoint-head';
  const method = document.createElement('span');
  method.className = `method method-${endpoint.method.toLowerCase()}`;
  method.textContent = endpoint.method;
  const path = document.createElement('span');
  path.className = 'endpoint-path';
  path.textContent = endpoint.path;
  head.append(method, path);
  detail.appendChild(head);

  const summary = document.createElement('p');
  summary.className = 'endpoint-summary';
  summary.textContent = endpoint.summary || '(no summary)';
  detail.appendChild(summary);

  const facts = document.createElement('div');
  facts.className = 'endpoint-facts';
  for (const [label, value] of [
    ['Auth', endpoint.auth ? 'required (signature)' : 'public'],
    ['Weight', String(endpoint.weight)],
    ['Group', endpoint.tag],
    ['Body', endpoint.bodySchema || '—'],
  ]) {
    const item = document.createElement('span');
    item.className = 'fact';
    const key = document.createElement('em');
    key.textContent = label;
    const val = document.createElement('strong');
    val.textContent = value;
    item.append(key, val);
    facts.appendChild(item);
  }
  detail.appendChild(facts);

  const form = document.createElement('div');
  form.className = 'endpoint-form';

  const pathLabel = document.createElement('label');
  pathLabel.className = 'field';
  const pathText = document.createElement('span');
  pathText.textContent = 'Request path';
  const pathInput = document.createElement('input');
  pathInput.id = 'pathInput';
  pathInput.type = 'text';
  pathInput.value = endpoint.path;
  pathInput.spellcheck = false;
  pathLabel.append(pathText, pathInput);
  form.appendChild(pathLabel);

  const queryParams = endpoint.params.filter((param) => param.in === 'query');
  if (queryParams.length) {
    const grid = document.createElement('div');
    grid.className = 'param-grid';
    for (const param of queryParams) {
      const label = document.createElement('label');
      label.className = 'field';
      const name = document.createElement('span');
      name.textContent = `${param.name}${param.required ? ' *' : ''} (${param.type || 'string'})`;
      const input = document.createElement('input');
      input.type = 'text';
      input.dataset.queryParam = param.name;
      input.placeholder = param.required ? 'required' : 'optional';
      input.spellcheck = false;
      label.append(name, input);
      grid.appendChild(label);
    }
    form.appendChild(grid);
  }

  const pathParams = endpoint.params.filter((param) => param.in === 'path');
  if (pathParams.length) {
    const note = document.createElement('p');
    note.className = 'hint';
    note.textContent = `Replace ${pathParams.map((p) => `{${p.name}}`).join(', ')} in the request path before fetching.`;
    form.appendChild(note);
  }

  const actions = document.createElement('div');
  actions.className = 'endpoint-actions';
  const fetchButton = document.createElement('button');
  fetchButton.type = 'button';
  fetchButton.className = 'btn';
  fetchButton.id = 'apiFetch';
  fetchButton.textContent = 'Fetch';
  const mutating = endpoint.method !== 'GET';
  if (mutating) {
    fetchButton.disabled = true;
    fetchButton.textContent = 'Display only';
    const warning = document.createElement('span');
    warning.className = 'hint';
    warning.textContent = 'Mutating endpoints are never executed from Explorer.';
    actions.append(fetchButton, warning);
  } else {
    actions.appendChild(fetchButton);
  }
  form.appendChild(actions);
  detail.appendChild(form);

  const response = document.createElement('div');
  response.id = 'apiResponse';
  response.className = 'response';
  response.textContent = endpoint.auth
    ? 'Signed GET. The request is proxied through trueIP and counted against the rate budget.'
    : 'Public GET.';
  detail.appendChild(response);

  if (!mutating) {
    fetchButton.addEventListener('click', () => fetchEndpoint(endpoint));
  }
}

async function fetchEndpoint(endpoint) {
  const button = $('apiFetch');
  const response = $('apiResponse');
  const requestPath = $('pathInput').value.trim();
  const query = {};
  for (const input of document.querySelectorAll('[data-query-param]')) {
    const value = input.value.trim();
    if (value) query[input.dataset.queryParam] = value;
  }
  button.disabled = true;
  response.textContent = 'Fetching…';
  try {
    const result = await api('/api/explorer/fetch', {
      method: 'POST',
      body: JSON.stringify({ method: endpoint.method, path: requestPath, query }),
    });
    if (!result.ok) {
      response.textContent = `Error ${result.status ?? ''} ${result.error}\n${result.message || ''}\n${result.detail ? JSON.stringify(result.detail, null, 2) : ''}`;
      return;
    }
    const header = `${result.status} · ${result.latencyMs} ms · ${bytes(result.responseBytes)}${result.truncated ? ' · truncated' : ''}\n\n`;
    const bodyText = result.truncated
      ? result.preview
      : JSON.stringify(result.body, null, 2);
    response.textContent = header + bodyText;
  } catch (err) {
    response.textContent = `Request failed: ${err.message}`;
  } finally {
    button.disabled = false;
  }
}

/* ---------- wiring ---------- */
function wire() {
  $('refreshBtn').addEventListener('click', async () => {
    const btn = $('refreshBtn');
    btn.disabled = true;
    try {
      const body = await api('/api/refresh', { method: 'POST', body: '{}' });
      render(body.status);
      toast('Refreshed from local data.');
    } catch (err) {
      toast(err.message, 'error');
    } finally {
      btn.disabled = false;
    }
  });

  $('apiSearch').addEventListener('input', (event) => renderApiList(event.target.value));

  $('mktRefresh').addEventListener('click', refreshMarket);
  $('mktBackfill').addEventListener('click', startBackfill);
  $('stRun').addEventListener('click', runStrategies);
  $('btRun').addEventListener('click', runBacktest);
  for (const button of document.querySelectorAll('.filter[data-market]')) {
    button.addEventListener('click', () => {
      market.type = button.dataset.market;
      for (const peer of document.querySelectorAll('.filter[data-market]')) {
        peer.classList.toggle('is-active', peer === button);
      }
      renderMarket();
    });
  }

  $('autoBtn').addEventListener('click', toggleAutoTrader);
  $('breakBtn').addEventListener('click', openBreakFlow);
  $('bellBtn').addEventListener('click', () => openNotifications().catch((err) => toast(err.message, 'error')));
  $('notifyTestBtn').addEventListener('click', () => sendTestNotification().catch((err) => toast(err.message, 'error')));
  $('notifyMarkRead').addEventListener('click', () => markAllNotificationsRead().catch((err) => toast(err.message, 'error')));
  $('healthRefresh').addEventListener('click', () => loadLogs().catch((err) => toast(err.message, 'error')));
  $('logRefresh').addEventListener('click', () => {
    logsState.level = $('logLevel').value;
    logsState.query = $('logSearch').value.trim();
    loadLogs().catch((err) => toast(err.message, 'error'));
  });
  $('tradeApply').addEventListener('click', applyTradeFilters);
  $('tradeCsv').addEventListener('click', exportTradesCsv);
  $('webhookSave').addEventListener('click', saveWebhook);
  $('backupNow').addEventListener('click', runBackupNow);
  $('backupVerify').addEventListener('click', verifyBackup);
  $('backupDrill').addEventListener('click', runRestoreDrill);
  $('manualSubmit').addEventListener('click', placeManualOrder);
  $('edEvaluate').addEventListener('click', evaluateEdge);
  $('edSource').addEventListener('change', (event) => {
    edgeState.source = event.target.value;
    renderEdge();
  });
  $('refreshRisk').addEventListener('click', () => loadSettings().catch((err) => toast(err.message, 'error')));
  $('stopBtn').addEventListener('click', () => emergencyStop(false));
  $('flattenBtn').addEventListener('click', () => emergencyStop(true));
  $('armBtn').addEventListener('click', armLive);
  $('disarmBtn').addEventListener('click', disarmLive);
  $('reconcileBtn').addEventListener('click', reconcileLive);
  $('modePaper').addEventListener('click', () => switchMode('paper'));
  $('modeLive').addEventListener('click', () => switchMode('live'));
  for (const button of document.querySelectorAll('.filter[data-edge-type]')) {
    button.addEventListener('click', () => {
      edgeState.type = button.dataset.edgeType;
      for (const peer of document.querySelectorAll('.filter[data-edge-type]')) {
        peer.classList.toggle('is-active', peer === button);
      }
      renderEdge();
    });
  }
  $('depositBtn').addEventListener('click', () => walletMove('deposit'));
  $('withdrawBtn').addEventListener('click', () => walletMove('withdraw'));
  $('breakDialog').addEventListener('close', (event) => {
    if (event.target.returnValue === 'confirm') confirmBreak();
  });

  for (const button of document.querySelectorAll('.tab')) {
    button.addEventListener('click', () => switchView(button.dataset.view));
  }

  window.addEventListener('hashchange', () => {
    switchView(location.hash.replace('#', ''));
  });

  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      clearInterval(ui.timer);
      ui.timer = null;
    } else if (!ui.timer) {
      ui.timer = setInterval(refreshTick, ui.refreshMs);
      refreshTick();
    }
  });
}

function tickClock() {
  $('clock').textContent = `${istClock.format(new Date())} IST`;
}

tickClock();
setInterval(tickClock, 1000);
wire();
switchView(location.hash.replace('#', '') || 'overview');
load();
ui.timer = setInterval(refreshTick, ui.refreshMs);
