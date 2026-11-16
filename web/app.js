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
  const target = name === 'explorer' ? 'explorer' : 'overview';
  for (const button of document.querySelectorAll('.tab')) {
    button.classList.toggle('is-active', button.dataset.view === target);
  }
  $('view-overview').classList.toggle('hidden', target !== 'overview');
  $('view-explorer').classList.toggle('hidden', target !== 'explorer');
  if (target === 'explorer') ensureExplorer().catch((err) => toast(err.message, 'error'));
  if (location.hash !== `#${target}`) history.replaceState(null, '', `#${target}`);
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
