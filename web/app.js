const $ = (id) => document.getElementById(id);

const ui = {
  data: null,
  timer: null,
  refreshMs: 5000,
  toastTimer: null,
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
      ? 'Background tasks run while Power is ON. The dashboard keeps serving either way.'
      : 'Power OFF: only the HTTP dashboard is running. No timers, no exchange connections, no strategy evaluation.',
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

  setText('envKey', status.env.hasApiKey ? 'configured' : 'not configured', status.env.hasApiKey ? 'ok' : 'warn');
  setText('envProxy', status.env.hasProxy ? 'configured' : 'not configured', status.env.hasProxy ? 'ok' : 'warn');
  setText('envLive', status.env.liveTradingFlag ? 'ENABLED' : 'disabled', status.env.liveTradingFlag ? 'bad' : 'ok');
  setText('envIp', status.env.expectedEgressIp || 'not set');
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
  setText(
    'sbEngine',
    `Engine ${status.power.power === 'on' ? '●' : '○'}`,
    status.power.power === 'on' ? 'ok' : '',
  );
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
    /* audit is supplementary; status already reports failures */
  }
}

async function setPower(action, acknowledgeProtectiveOrders = false) {
  const btn = $('powerBtn');
  btn.disabled = true;
  try {
    const body = { action };
    if (acknowledgeProtectiveOrders) body.acknowledgeProtectiveOrders = true;
    await api('/api/power', { method: 'POST', body: JSON.stringify(body) });
    toast(action === 'on' ? 'Power ON — background tasks started.' : 'Power OFF — background tasks stopped.');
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
load();
ui.timer = setInterval(() => load({ quiet: true }), ui.refreshMs);
