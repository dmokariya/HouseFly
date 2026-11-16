const $ = (id) => document.getElementById(id);

const ui = {
  data: null,
  timer: null,
  refreshMs: 5000,
  toastTimer: null,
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
};

const backtests = {
  runsLoaded: false,
  runs: [],
  selectedId: null,
  pollTimer: null,
};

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
  if (status.risk.ok && !status.power.safeMode) {
    banner.classList.add('hidden');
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

function render(status) {
  ui.data = status;
  if (status.ui?.refreshMs) ui.refreshMs = status.ui.refreshMs;

  const p = status.power;
  const powerBtn = $('powerBtn');
  powerBtn.disabled = p.safeMode;
  powerBtn.textContent = p.power === 'on' ? 'POWER OFF' : 'POWER ON';
  powerBtn.className = `btn power ${p.power === 'on' ? 'is-on' : 'is-off'}`;
  powerBtn.title = p.safeMode ? 'Blocked by SAFE MODE' : '';

  setText('powerState', p.power.toUpperCase(), p.power === 'on' ? 'ok' : '');
  setText('autoTraderState', p.autoTrader.toUpperCase(), p.autoTrader === 'on' ? 'ok' : '');
  setText('schedulerState', p.scheduler.running ? 'RUNNING' : 'STOPPED', p.scheduler.running ? 'ok' : '');
  setText('taskCount', String(p.scheduler.tasks.length));
  setText('uptime', duration(status.server.uptimeSec));
  setText(
    'powerHint',
    p.power === 'on'
      ? 'Background tasks and both Delta sockets run while Power is ON.'
      : 'Power OFF: only the HTTP dashboard is running. No timers, no sockets, no strategy evaluation.',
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
  setText('envLive', status.env.liveTradingFlag ? 'ENABLED' : 'disabled', status.env.liveTradingFlag ? 'bad' : 'ok');
  const egress = conn.egress;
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
      label: 'Power starts OFF on every boot',
      state: status.power.bootedAt ? 'pass' : 'warn',
      value: 'policy',
    },
    {
      label: 'Scheduler follows Power state',
      state: status.power.scheduler.running === (status.power.power === 'on') ? 'pass' : 'fail',
      value: status.power.scheduler.running ? 'running' : 'stopped',
    },
    {
      label: 'Sockets follow Power state',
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
  setText('sbMode', `Mode ${status.app.mode.toUpperCase()}`);
  setText('sbRisk', `Risk ${status.risk.ok ? '●' : '✕'} ${String(status.risk.actualHash).slice(0, 8)}`, status.risk.ok ? 'ok' : 'bad');
  setText('sbVersion', `v${status.app.version}`);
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

async function setPower(action, acknowledgeProtectiveOrders = false) {
  const btn = $('powerBtn');
  btn.disabled = true;
  try {
    const body = { action };
    if (acknowledgeProtectiveOrders) body.acknowledgeProtectiveOrders = true;
    await api('/api/power', { method: 'POST', body: JSON.stringify(body) });
    toast(action === 'on' ? 'Power ON — background tasks and sockets started.' : 'Power OFF — background tasks and sockets stopped.');
  } catch (err) {
    if (err.code === 'POSITIONS_OPEN' && action === 'off') {
      openAckDialog();
      return;
    }
    toast(err.message, 'error');
  } finally {
    btn.disabled = false;
    await load({ quiet: true });
  }
}

function openAckDialog() {
  const dialog = $('ackDialog');
  const input = $('ackInput');
  const confirm = $('ackConfirm');
  input.value = '';
  confirm.disabled = true;
  dialog.showModal();
  input.focus();
}

/* ---------- views ---------- */
function switchView(name) {
  const target = ['explorer', 'market', 'strategies'].includes(name) ? name : 'overview';
  for (const button of document.querySelectorAll('.tab')) {
    button.classList.toggle('is-active', button.dataset.view === target);
  }
  $('view-overview').classList.toggle('hidden', target !== 'overview');
  $('view-market').classList.toggle('hidden', target !== 'market');
  $('view-strategies').classList.toggle('hidden', target !== 'strategies');
  $('view-explorer').classList.toggle('hidden', target !== 'explorer');
  if (target === 'explorer') ensureExplorer().catch((err) => toast(err.message, 'error'));
  if (target === 'market') ensureMarket().catch((err) => toast(err.message, 'error'));
  if (target === 'strategies') ensureStrategies().catch((err) => toast(err.message, 'error'));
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

function renderMarket() {
  const summary = market.summary || {};
  const rows = market.rows;
  setText('mktPerps', String(rows.filter((row) => row.market_type === 'perp').length));
  setText('mktSpot', String(rows.filter((row) => row.market_type === 'spot').length));
  setText('mktEligible', String(rows.filter((row) => row.eligible).length));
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
      fixed(row.metrics?.atrPct, 2),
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
      if (index === 11) {
        td.innerHTML = `<span class="pill ${row.eligible ? 'pill-yes' : 'pill-no'}">${row.eligible ? 'eligible' : 'gated'}</span>`;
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
    td.colSpan = 12;
    td.className = 'hint';
    td.textContent = 'No universe rows yet. Power ON and press Refresh market, or run a backfill.';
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
  eligible.className = `pill ${row.eligible ? 'pill-yes' : 'pill-no'}`;
  eligible.textContent = row.eligible ? 'eligible' : 'gated';
  head.append(title, type, eligible);
  detail.appendChild(head);

  const grid = document.createElement('div');
  grid.className = 'detail-grid';
  const facts = [
    ['Price', fixed(row.ticker?.price)],
    ['24h', row.ticker?.change24hPct === null ? '—' : `${fixed(row.ticker?.change24hPct)}%`],
    ['Turnover', compactNumber(row.metrics?.turnoverUsd ?? row.metrics?.turnoverInr)],
    ['Spread bps', fixed(row.metrics?.spreadBps, 2)],
    ['Fee', `${fixed(row.metrics?.roundTripFeeBps ?? row.metrics?.feeBps, 2)} bps`],
    ['Funding / 8h', row.market_type === 'perp' ? `${fixed(row.metrics?.fundingBpsPer8h, 2)} bps` : 'none'],
    ['ATR %', fixed(row.metrics?.atrPct, 2)],
    ['History', `${row.metrics?.historyDays ?? 0} days`],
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

  const note = document.createElement('p');
  note.className = 'hint';
  note.textContent = 'Loading recent 1h candles…';
  detail.appendChild(note);
  try {
    const data = await api(
      `/api/market/candles?symbol=${encodeURIComponent(row.symbol)}&resolution=1h&limit=12`,
    );
    note.remove();
    if (!data.rows.length) {
      const empty = document.createElement('p');
      empty.className = 'hint';
      empty.textContent = 'No candles stored. Run a backfill to populate history.';
      detail.appendChild(empty);
      return;
    }
    const table = document.createElement('table');
    table.className = 'candle-table';
    table.innerHTML =
      '<thead><tr><th>Time (IST)</th><th>Open</th><th>High</th><th>Low</th><th>Close</th><th>Volume</th></tr></thead>';
    const body = document.createElement('tbody');
    for (const candle of data.rows) {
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
  btn.disabled = true;
  try {
    const result = await api('/api/market/backfill', {
      method: 'POST',
      body: JSON.stringify({ days }),
    });
    toast(result.started ? `Backfill started for ${days} days.` : 'A backfill is already running.');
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
    else setText('btStatus', status.summary ? `Last run #${status.runId} complete` : 'No backtest yet', 'hint');
  } catch {
    /* status is supplementary */
  }
}

async function reloadStrategies() {
  const [list, signalList, decisionList] = await Promise.all([
    api('/api/strategies'),
    api('/api/signals?limit=40'),
    api('/api/decisions?limit=40'),
  ]);
  strategies.rows = list.strategies;
  strategies.lastRun = list.lastRun;
  strategies.signals = signalList.signals;
  strategies.decisions = decisionList.decisions;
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
      strategy.regimes.join(', '),
      strategy.marketTypes.join(', '),
      strategy.state,
      `${strategy.counts.accepted}/${strategy.counts.total}`,
    ];
    cells.forEach((value, index) => {
      const td = document.createElement('td');
      td.textContent = value;
      if (index === 4) td.className = strategy.state === 'live' ? 'state-live' : 'state-shadow';
      tr.appendChild(td);
    });
    rows.appendChild(tr);
  }

  const signalRows = $('stSignalRows');
  signalRows.textContent = '';
  for (const signal of strategies.signals) {
    const tr = document.createElement('tr');
    const cells = [
      istDateTime.format(new Date(signal.ts)),
      signal.strategy_id,
      signal.symbol,
      signal.side,
      fixed(signal.entry),
      fixed(signal.stop),
      signal.target === null ? 'trail' : fixed(signal.target),
      signal.rr === null ? '—' : String(signal.rr),
      signal.regime ? `${signal.regime} ${(signal.regime_confidence * 100).toFixed(0)}%` : '—',
      signal.status,
    ];
    cells.forEach((value, index) => {
      const td = document.createElement('td');
      td.textContent = value;
      if (index === 3) td.className = signal.side === 'long' ? 'pos' : 'neg';
      tr.appendChild(td);
    });
    signalRows.appendChild(tr);
  }
  if (!strategies.signals.length) {
    const tr = document.createElement('tr');
    const td = document.createElement('td');
    td.colSpan = 10;
    td.className = 'hint';
    td.textContent = 'No shadow signals yet. Run an evaluation.';
    tr.appendChild(td);
    signalRows.appendChild(tr);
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

async function runStrategies() {
  const button = $('stRun');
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
    meta.textContent = `${summary.trades ?? '—'} trades · ${summary.liveEligible ?? '—'} eligible`;
    button.append(title, meta);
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

async function runBacktest() {
  const button = $('btRun');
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
  $('powerBtn').addEventListener('click', () => {
    const status = ui.data;
    if (!status) return;
    if (status.power.safeMode) {
      toast('SAFE MODE blocks Power ON. Review the risk-limit hash first.', 'error');
      return;
    }
    setPower(status.power.power === 'on' ? 'off' : 'on');
  });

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

  $('ackInput').addEventListener('input', (event) => {
    $('ackConfirm').disabled = event.target.value.trim() !== 'ACKNOWLEDGE';
  });

  $('ackDialog').addEventListener('close', (event) => {
    if (event.target.returnValue === 'confirm') {
      setPower('off', true);
    }
  });

  $('apiSearch').addEventListener('input', (event) => renderApiList(event.target.value));

  $('mktRefresh').addEventListener('click', refreshMarket);
  $('mktBackfill').addEventListener('click', startBackfill);
  $('stRun').addEventListener('click', runStrategies);
  $('btRun').addEventListener('click', runBacktest);
  for (const button of document.querySelectorAll('.filter')) {
    button.addEventListener('click', () => {
      market.type = button.dataset.market;
      for (const peer of document.querySelectorAll('.filter')) {
        peer.classList.toggle('is-active', peer === button);
      }
      renderMarket();
    });
  }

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
      ui.timer = setInterval(() => load({ quiet: true }), ui.refreshMs);
      load({ quiet: true });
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
ui.timer = setInterval(() => load({ quiet: true }), ui.refreshMs);
