'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const redact = require('../lib/redact.js');
const labels = require('../scripts/build-log-labels.js');

const root = path.join(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8').replace(/\r\n/g, '\n');

// Runs with this file, so npm test needs no new entry.
require('./auto-update.test.js');

test('log label list in redact.js is up to date', () => {
  const current = read('lib/redact.js');
  assert.equal(current, labels.render(current), 'run: node scripts/build-log-labels.js');
});

test('debug logs keep fixed messages and error types, not private values', () => {
  assert.equal(redact('Task processing failed:'), 'Task processing failed:');
  assert.equal(redact('extension load failed'), 'extension load failed');
  assert.equal(redact('2.0.2 in 40ms from extension'), '2.0.2 in 40ms from extension');
  assert.equal(redact(new TypeError('Failed to fetch')), 'TypeError: Failed to fetch');
  assert.equal(redact(Object.assign(new Error('secret chat text'), { code: 'ENOENT' })), 'Error ENOENT: [redacted]');
  assert.equal(redact('TypeError: secret chat text'), 'TypeError: [redacted]');
  assert.equal(redact('Task processing failed: secret'), '[redacted]');
});

test('download link never gives Windows a darwin file or a bare binary', async () => {
  const { pickDownloadUrl } = await import('../bg-components/update-check.js');
  const names = ['ccu-darwin-arm64', 'Claude-Count-Usage-Mac.zip', 'Claude-Count-Usage-Windows.zip',
    'Mac.installer.zip', 'windows.installer.zip'];
  const release = { html_url: 'page', assets: names.map(name => ({ name, browser_download_url: name })) };
  assert.equal(pickDownloadUrl(release, 'windows'), 'windows.installer.zip');
  assert.equal(pickDownloadUrl(release, 'mac'), 'Mac.installer.zip');
  assert.equal(pickDownloadUrl({ html_url: 'page', assets: release.assets.slice(0, 3) }, 'windows'), 'page');
});

test('reset notification checks the account and limit that were maxed', async () => {
  const body = read('background.js').match(/async function checkResetNotifications\(\) \{([\s\S]*?)\n\}/)[1];
  async function run(usage) {
    const resetTime = Date.now() - 1000;
    const entries = new Map([[`${resetTime}:org-b:weekly`, { orgId: 'org-b', limitKey: 'weekly' }]]);
    const asked = [];
    let notified = 0;
    const scope = {
      getStorageValue: async () => true,
      scheduledNotifications: { entries: async () => [...entries], delete: async key => entries.delete(key) },
      browser: { tabs: { query: async () => [{ id: 1 }] }, storage: { local: { get: async () => ({}) } }, runtime: { getURL: x => x } },
      getStrategy: () => ({ apiForTab: (tab, orgId) => ({ getUsageData: async () => { asked.push(orgId); return usage(resetTime); } }) }),
      normalizeLocale: x => x, translate: (loc, key) => key,
      createNotification: async () => { notified++; }, Log: async () => {}
    };
    await new Function(...Object.keys(scope), 'return (async () => {' + body + '})()')(...Object.values(scope));
    return { asked, notified, left: entries.size };
  }
  // Session is empty but the weekly limit is still the old, full window.
  assert.deepEqual(await run(t => ({ limits: { session: { percentage: 0 }, weekly: { percentage: 100, resetsAt: t } } })),
    { asked: ['org-b'], notified: 0, left: 1 });
  assert.deepEqual(await run(t => ({ limits: { weekly: { percentage: 3, resetsAt: t + 7 * 86400000 } } })),
    { asked: ['org-b'], notified: 1, left: 0 });
  assert.deepEqual(await run(() => ({ fetchSuccess: false, limits: {} })),
    { asked: ['org-b'], notified: 0, left: 1 });
});
