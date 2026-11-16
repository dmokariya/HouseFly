import { execFile } from 'node:child_process';

/**
 * Notification centre. In-app delivery is a database row; macOS and webhook are optional
 * channels whose success/failure is recorded per notification. Failures never throw into
 * trading code.
 */
export function createNotifier({ repos, config, appState, logger, macosEnabled = true }) {
  const recent = new Map();

  function macNotify(title, body) {
    return new Promise((resolve) => {
      const script = `display notification ${JSON.stringify(body || '')} with title ${JSON.stringify(title)}`;
      execFile('osascript', ['-e', script], { timeout: 5000 }, (err) => {
        resolve(err ? { ok: false, error: err.message } : { ok: true });
      });
    });
  }

  async function webhookNotify(url, payload) {
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(5000),
      });
      return { ok: res.ok, status: res.status };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  }

  async function notify({
    severity = 'info',
    category = 'system',
    title,
    body = '',
    data = {},
    macos = severity !== 'debug',
    webhook = true,
    dedupeKey = null,
  }) {
    try {
      if (dedupeKey) {
        const last = recent.get(dedupeKey) || 0;
        if (Date.now() - last < 60_000) return { skipped: 'duplicate' };
        recent.set(dedupeKey, Date.now());
        if (recent.size > 200) {
          for (const [key, ts] of recent) if (Date.now() - ts > 300_000) recent.delete(key);
        }
      }
      const id = repos.notifications.insert({ severity, category, title, body, data });
      const delivered = { inApp: true };
      if (macosEnabled && macos) delivered.macos = await macNotify(title, body);
      const webhookUrl = appState.get('notify_webhook', '');
      if (webhook && webhookUrl) {
        delivered.webhook = await webhookNotify(webhookUrl, {
          id,
          severity,
          category,
          title,
          body,
          data,
          ts: Date.now(),
        });
      }
      repos.notifications.updateDelivery(id, delivered);
      return { id, delivered };
    } catch (err) {
      logger.error('notification failed', { error: err.message, title });
      return { error: err.message };
    }
  }

  return {
    notify,
    test: () =>
      notify({
        severity: 'info',
        category: 'test',
        title: 'HOUSEFLY test notification',
        body: 'If you can see this, the in-app centre and channels are wired.',
        data: { test: true },
        dedupeKey: `test-${Date.now()}`,
      }),
  };
}
