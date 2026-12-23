'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { writeZip } = require('../scripts/lib/zip-writer.js');

const root = path.join(__dirname, '..');
const runtime = fs.readFileSync(path.join(root, 'wrapper-runtime.js'), 'utf8');
const section = runtime.slice(runtime.indexOf('// ── In-app update'), runtime.indexOf('function setupPolyfills'));

// Runs the real update code against a temporary folder, a test signing key and a fake GitHub.
function setup(t, { badSignature = false } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ccu-auto-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const write = (file, text) => {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), text);
    return path.join(dir, file);
  };
  const keys = crypto.generateKeyPairSync('ed25519');
  const updater = require(write('updater.cjs', fs.readFileSync(path.join(root, 'ccu-update.js'), 'utf8')
    .replace(/-----BEGIN PUBLIC KEY-----[\s\S]*?-----END PUBLIC KEY-----/, keys.publicKey.export({ format: 'pem', type: 'spki' }).trim())));
  const ROOT = path.join(dir, 'user');
  write('user/extension/manifest.json', '{"version":"2.0.0"}');
  write('user/runtime/wrapper-runtime.js', '// old');
  const files = { 'version.json': '{"version":"2.1.0"}', 'extension/manifest.json': '{"version":"2.1.0"}',
    'extension/background.js': '// new', 'extension/bg-components/update-check.js': '', 'extension/content-components/settings_card.js': '', 'runtime/wrapper-runtime.js': '// new', 'runtime/ccu-update.js': '// new' };
  const zip = path.join(dir, 'release.zip');
  writeZip(Object.entries(files).map(([name, text]) => ({ name, file: write('package/' + name, text) })), zip);
  const bytes = fs.readFileSync(zip);
  const signature = badSignature ? Buffer.alloc(64) : crypto.sign(null, bytes, keys.privateKey);
  const state = { downloads: 0, notices: [], errors: [], quit: null };
  updater.downloadToFile = async (url, file) => {
    if (url.endsWith('.sig')) return fs.writeFileSync(file, signature);
    state.downloads++;
    fs.writeFileSync(file, bytes);
  };
  const release = { latestVersion: '2.1.0', updateAvailable: true, extension: {
    url: 'https://github.com/x.zip', signatureUrl: 'https://github.com/x.zip.sig', size: bytes.length,
    sha256: crypto.createHash('sha256').update(bytes).digest('hex') } };
  const context = vm.createContext({ fs, path, updater, ROOT, Date, URL, setTimeout, redact: String, console: { error: (...args) => state.errors.push(args.join(" ")) }, release,
    app: { on: (name, handler) => { if (name === 'will-quit') state.quit = handler; } },
    showNotification: (_title, body) => state.notices.push(body), extensionsBySession: new WeakMap() });
  vm.runInContext(section + '\nfetchRelease = async () => release;', context);
  return { state, send: payload => vm.runInContext('handleUpdateRequest', context)(payload, {}),
    installed: () => updater.readExtensionVersion(path.join(ROOT, 'extension')),
    waiting: () => fs.existsSync(path.join(updater.tempDir(ROOT), 'auto-update')) };
}

test('an automatic update waits for Claude to quit, then installs before quitting ends', async t => {
  const run = setup(t);
  await run.send({ auto: true, version: '2.1.0' });
  assert.equal(run.installed(), '2.0.0', 'files of the running tracker are not touched');
  assert.match(run.state.notices.join(), /2\.1\.0 is ready.*when you quit Claude/);
  await run.send({ auto: true, version: '2.1.0' });
  assert.equal(run.state.downloads, 1, 'the same version is downloaded once');
  run.state.quit();
  const now = run.installed();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(run.state.errors, []);
  assert.equal(now, '2.1.0', 'installed without waiting for a promise');
  assert.equal(run.waiting(), false);
});

test('turning automatic updates off removes the waiting package', async t => {
  const run = setup(t);
  await run.send({ auto: true, version: '2.1.0' });
  await run.send({ auto: false });
  assert.equal(run.waiting(), false);
  run.state.quit();
  assert.equal(run.installed(), '2.0.0');
});

test('a package with a bad signature is never kept or installed, and is not retried at once', async t => {
  const run = setup(t, { badSignature: true });
  await run.send({ auto: true, version: '2.1.0' });
  await run.send({ auto: true, version: '2.1.0' });
  assert.equal(run.state.downloads, 1);
  assert.match(run.state.errors.join(), /Invalid release signature/);
  assert.deepEqual(run.state.notices, []);
  assert.equal(run.waiting(), false);
  run.state.quit();
  assert.equal(run.installed(), '2.0.0');
});
