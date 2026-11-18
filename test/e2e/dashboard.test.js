import test from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
import { createApp } from '../../src/server.js';
import { makeTempRoot, removeTempRoot } from '../helpers/temp-root.js';

/**
 * End-to-end UI smoke tests (docs/07 §2.4). Runs against a real Chrome through the
 * dev-only `playwright-core` dependency; no browser download is needed. If Chrome is
 * not installed the test is skipped rather than failing an otherwise valid checkout.
 */
async function bootFrom(root) {
  const app = createApp({
    rootDir: root,
    env: { NODE_ENV: 'test', HOUSEFLY_DISABLE_NETWORK: '1' },
  });
  const address = await app.listen(0, '127.0.0.1');
  return { app, base: `http://127.0.0.1:${address.port}` };
}

const visible = (page, id) =>
  page.evaluate((viewId) => !document.getElementById(viewId).classList.contains('hidden'), id);

test('dashboard end-to-end: shell, tabs, AutoTrader, Break, refresh, responsive', async (t) => {
  const root = makeTempRoot();
  const { app, base } = await bootFrom(root);

  let browser;
  try {
    browser = await chromium.launch({ channel: 'chrome', headless: true });
  } catch (err) {
    await app.close();
    removeTempRoot(root);
    t.skip(`system Chrome not available: ${err.message.split('\n')[0]}`);
    return;
  }
  t.after(async () => {
    await browser?.close();
    await app.close();
    removeTempRoot(root);
  });

  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  const consoleErrors = [];
  const pageErrors = [];
  const failedRequests = [];
  page.on('console', (msg) => {
    if (msg.type() === 'error') consoleErrors.push(msg.text());
  });
  page.on('pageerror', (err) => pageErrors.push(err.message));
  page.on('requestfailed', (req) => {
    failedRequests.push(`${req.method()} ${req.url()} — ${req.failure()?.errorText ?? 'failed'}`);
  });

  await page.goto(base, { waitUntil: 'networkidle' });
  await page.waitForFunction(() => document.getElementById('powerState')?.textContent !== '—');

  await t.test('loads the shell with a running engine and no in-app power button', async () => {
    assert.equal(await page.title(), 'HOUSEFLY — Delta India trading');
    assert.match(await page.locator('#powerState').textContent(), /ON|RUNNING/i);
    assert.match(await page.locator('#autoBadge').textContent(), /AUTOTRADER OFF/);
    assert.match(await page.locator('#modeBadge').textContent(), /PAPER/);
    assert.match(await page.locator('#clock').textContent(), /IST/);
    assert.equal(await page.locator('#powerBtn').count(), 0);
    assert.equal(await page.locator('nav.tabs .tab').count(), 9);
    assert.ok(
      await page.evaluate(() => {
        const el = document.getElementById('banner');
        return el.classList.contains('hidden') || el.classList.contains('warn');
      }),
      'banner must be hidden or an idle-capital warning, never a red error',
    );
  });

  await t.test('every tab switches to its own view', async () => {
    const views = [
      ['market', 'view-market'],
      ['strategies', 'view-strategies'],
      ['edge', 'view-edge'],
      ['trades', 'view-trades'],
      ['wallet', 'view-wallet'],
      ['settings', 'view-settings'],
      ['logs', 'view-logs'],
      ['explorer', 'view-explorer'],
      ['overview', 'view-overview'],
    ];
    for (const [name, view] of views) {
      await page.locator(`.tab[data-view="${name}"]`).click();
      await page.waitForFunction(
        (target) => !document.getElementById(target).classList.contains('hidden'),
        view,
      );
      assert.ok(await visible(page, view), `${view} should be visible`);
      assert.equal(
        await page.locator('.tab.is-active').getAttribute('data-view'),
        name,
        `${name} tab should be active`,
      );
      assert.equal(new URL(page.url()).hash, `#${name}`);
    }
  });

  await t.test('API Explorer renders the full operation inventory', async () => {
    await page.locator('.tab[data-view="explorer"]').click();
    await page.waitForFunction(() => /operations/.test(document.getElementById('apiCount').textContent));
    assert.match(await page.locator('#apiCount').textContent(), /^50 operations$/);
    assert.ok((await page.locator('#apiList li').count()) >= 50);
  });

  await t.test('AutoTrader toggles through the header and persists in the API', async () => {
    await page.locator('#autoBtn').click();
    await page.waitForFunction(
      () => document.getElementById('autoBadge').textContent.includes('AUTOTRADER ON'),
    );
    assert.equal(await page.locator('#autoBtn').textContent(), 'Stop AutoTrader');
    const on = await (await fetch(`${base}/api/status`)).json();
    assert.equal(on.status.autoTrader, 'on');

    await page.locator('#autoBtn').click();
    await page.waitForFunction(
      () => document.getElementById('autoBadge').textContent.includes('AUTOTRADER OFF'),
    );
    const off = await (await fetch(`${base}/api/status`)).json();
    assert.equal(off.status.autoTrader, 'off');
  });

  await t.test('Break dialog opens with no positions, cancels, starts and resumes', async () => {
    await page.locator('#breakBtn').click();
    await page.waitForFunction(() => document.getElementById('breakDialog').open);
    assert.match(await page.locator('#breakPositions').textContent(), /No open positions/);
    assert.equal(await page.locator('#breakConfirm').isEnabled(), true);

    await page.locator('#breakDialog button[value="cancel"]').click();
    await page.waitForFunction(() => !document.getElementById('breakDialog').open);
    assert.equal((await (await fetch(`${base}/api/break`)).json()).break.active, false);

    await page.locator('#breakBtn').click();
    await page.waitForFunction(() => document.getElementById('breakDialog').open);
    await page.locator('#breakConfirm').click();
    await page.waitForFunction(() => !document.getElementById('breakDialog').open);
    await page.waitForFunction(() => document.getElementById('breakBtn').textContent === 'Resume Break');
    assert.equal((await (await fetch(`${base}/api/break`)).json()).break.active, true);

    await page.locator('#breakBtn').click();
    await page.waitForFunction(() => document.getElementById('breakBtn').textContent === 'Take Break');
    assert.equal((await (await fetch(`${base}/api/break`)).json()).break.active, false);
  });

  await t.test('refresh re-renders local data without an error banner', async () => {
    await page.locator('#refreshBtn').click();
    await page.waitForFunction(
      () => document.getElementById('toast').textContent === 'Refreshed from local data.',
    );
    assert.ok(
      await page.evaluate(() => {
        const el = document.getElementById('banner');
        return el.classList.contains('hidden') || el.classList.contains('warn');
      }),
      'refresh must not surface a red error banner',
    );
    assert.match(await page.locator('#clock').textContent(), /\d{2}:\d{2}:\d{2} IST/);
  });

  await t.test('layout has no horizontal overflow at 1280px and 390px', async () => {
    for (const width of [1280, 390]) {
      await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
      for (const name of ['overview', 'market', 'strategies', 'edge', 'trades', 'wallet', 'settings', 'logs', 'explorer']) {
        await page.locator(`.tab[data-view="${name}"]`).click();
        const { overflow, offenders } = await page.evaluate(() => {
          const viewport = window.innerWidth;
          const nodes = [...document.querySelectorAll('*')]
            .filter((el) => {
              const rect = el.getBoundingClientRect();
              return rect.width > 0 && rect.right > viewport + 1;
            })
            .slice(0, 8)
            .map((el) => {
              const rect = el.getBoundingClientRect();
              const cls = typeof el.className === 'string' ? `.${el.className.trim().split(/\s+/).join('.')}` : '';
              return `${el.tagName.toLowerCase()}${el.id ? `#${el.id}` : ''}${cls} right=${Math.round(rect.right)} width=${Math.round(rect.width)}`;
            });
          return { overflow: document.documentElement.scrollWidth - viewport, offenders: nodes };
        });
        assert.ok(
          overflow <= 1,
          `${name} overflows by ${overflow}px at ${width}px: ${JSON.stringify(offenders)}`,
        );
      }
    }
  });

  await t.test('produced no console errors, page errors or failed requests', async () => {
    assert.deepEqual(pageErrors, []);
    assert.deepEqual(consoleErrors, []);
    assert.deepEqual(failedRequests, []);
  });
});
