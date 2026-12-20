'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const {
  MARKER_FILENAME,
  TOOL_NAME,
  PATCH_VERSION,
  buildMarkerPayload,
  checkPatch,
  compareSemver,
  resolveClaudeInstall,
} = require('../heal/check.js');
const {
  buildLaunchAgentPlist,
  buildSchtasksCommands,
} = require('../heal/scheduler.js');
const {
  LOCK_STALE_MS,
  LOG_MAX_BYTES,
  EXIT_OK,
  EXIT_ERROR,
  EXIT_RETRY_LATER,
  NOTIFY_TITLE,
  NOTIFY_RESTORED,
  NOTIFY_FAILED,
  notify,
  createHealLogger,
  runHeal,
} = require('../heal/runner.js');
const injector = require('../desktop-injector.js');
const updater = require('../ccu-update.js');

function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ccu-heal-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

// Same ASAR packing format as desktop-injector.js and build/ccu-fixture/asar.js
function buildFixtureAsar(asarPath, filesMap) {
  const header = { files: {} };
  const buffers = [];
  let offset = 0;
  for (const [name, content] of Object.entries(filesMap)) {
    const buf = Buffer.isBuffer(content) ? content : Buffer.from(content, 'utf8');
    const hash = crypto.createHash('sha256').update(buf).digest('hex');
    header.files[name] = {
      offset: String(offset),
      size: buf.length,
      integrity: { algorithm: 'SHA256', hash, blockSize: 4194304, blocks: [hash] },
    };
    buffers.push(buf);
    offset += buf.length;
  }
  const headerBuf = Buffer.from(JSON.stringify(header), 'utf8');
  const padding = (4 - (headerBuf.length % 4)) % 4;
  const payloadSize = 8 + headerBuf.length + padding;
  const prefix = Buffer.alloc(16);
  prefix.writeUInt32LE(4, 0);
  prefix.writeUInt32LE(payloadSize, 4);
  prefix.writeUInt32LE(payloadSize - 4, 8);
  prefix.writeUInt32LE(headerBuf.length, 12);
  fs.mkdirSync(path.dirname(asarPath), { recursive: true });
  fs.writeFileSync(asarPath, Buffer.concat([prefix, headerBuf, Buffer.alloc(padding), ...buffers]));
  return asarPath;
}

function makeFakeExtensionDir(dir, version = '2.0.1') {
  const extDir = path.join(dir, 'ext');
  fs.mkdirSync(extDir, { recursive: true });
  fs.writeFileSync(path.join(extDir, 'manifest.json'), JSON.stringify({ name: 'Claude Count Usage', version }));
  fs.writeFileSync(path.join(extDir, 'manifest_electron.json'), JSON.stringify({ name: 'Claude Count Usage', version }));
  fs.writeFileSync(path.join(extDir, 'wrapper-runtime.js'), '// stub\n');
  fs.writeFileSync(path.join(extDir, 'ccu-update.js'), '// stub\n');
  return extDir;
}

test('checkPatch states: missing, unpatched, patched, stale, legacy-stale, error', t => {
  const dir = tempDir(t);

  // missing
  assert.equal(checkPatch({ asarPath: path.join(dir, 'does-not-exist.asar'), expectedPatchVersion: PATCH_VERSION }).state, 'missing');

  // unpatched (valid asar, no marker)
  const unpatched = buildFixtureAsar(path.join(dir, 'unpatched.asar'), {
    'package.json': JSON.stringify({ name: 'claude', version: '1.10.0', main: 'index.js' }),
    'index.js': 'console.log("hello");\n',
  });
  assert.equal(checkPatch({ asarPath: unpatched, expectedPatchVersion: PATCH_VERSION }).state, 'unpatched');

  // patched (payloadVersion differs, patchVersion equal -> patched)
  const patched = buildFixtureAsar(path.join(dir, 'patched.asar'), {
    'package.json': JSON.stringify({ name: 'claude', version: '1.10.0', main: 'index.js' }),
    'index.js': 'console.log("hello");\n',
    [MARKER_FILENAME]: JSON.stringify(buildMarkerPayload({ patchVersion: PATCH_VERSION, payloadVersion: '9.9.9', claudeVersion: '1.10.0' })),
  });
  const patchedRes = checkPatch({ asarPath: patched, expectedPatchVersion: PATCH_VERSION });
  assert.equal(patchedRes.state, 'patched');
  assert.equal(patchedRes.marker.tool, TOOL_NAME);

  // stale (different patchVersion)
  const stale = buildFixtureAsar(path.join(dir, 'stale.asar'), {
    'package.json': JSON.stringify({ name: 'claude', version: '1.10.0', main: 'index.js' }),
    'index.js': 'console.log("hello");\n',
    [MARKER_FILENAME]: JSON.stringify(buildMarkerPayload({ patchVersion: '0', payloadVersion: '2.0.1', claudeVersion: '1.10.0' })),
  });
  assert.equal(checkPatch({ asarPath: stale, expectedPatchVersion: PATCH_VERSION }).state, 'stale');

  // legacy marker without patchVersion -> stale
  const legacy = buildFixtureAsar(path.join(dir, 'legacy.asar'), {
    'package.json': JSON.stringify({ name: 'claude', version: '1.10.0', main: 'index.js' }),
    'index.js': 'console.log("hello");\n',
    [MARKER_FILENAME]: JSON.stringify({ payloadVersion: '2.0.1', claudeVersion: '1.10.0', tool: TOOL_NAME }),
  });
  assert.equal(checkPatch({ asarPath: legacy, expectedPatchVersion: PATCH_VERSION }).state, 'stale');

  // non-asar / corrupt file -> error
  const corrupt = path.join(dir, 'corrupt.asar');
  fs.writeFileSync(corrupt, 'this is not an asar archive at all');
  assert.equal(checkPatch({ asarPath: corrupt, expectedPatchVersion: PATCH_VERSION }).state, 'error');
});

test('checkPatch reads only the ASAR header and marker bytes, never the whole file', t => {
  const dir = tempDir(t);
  const bigPayload = Buffer.alloc(2 * 1024 * 1024, 0x41); // 2 MB dummy blob
  const markerText = JSON.stringify(buildMarkerPayload({ patchVersion: PATCH_VERSION, payloadVersion: '2.0.1', claudeVersion: '1.10.0' }));
  const asarPath = buildFixtureAsar(path.join(dir, 'big.asar'), {
    'package.json': JSON.stringify({ name: 'claude', version: '1.10.0', main: 'index.js' }),
    'big.bin': bigPayload,
    [MARKER_FILENAME]: markerText,
  });

  const fileSize = fs.statSync(asarPath).size;
  const reads = [];
  const spyFs = {
    existsSync: (...args) => fs.existsSync(...args),
    openSync: (...args) => fs.openSync(...args),
    fstatSync: (...args) => fs.fstatSync(...args),
    closeSync: (...args) => fs.closeSync(...args),
    readSync(fd, buf, offset, length, position) {
      reads.push({ length, position });
      return fs.readSync(fd, buf, offset, length, position);
    },
  };

  const result = checkPatch({ asarPath, expectedPatchVersion: PATCH_VERSION, fsImpl: spyFs });
  assert.equal(result.state, 'patched');
  const totalBytesRead = reads.reduce((sum, r) => sum + r.length, 0);
  assert.ok(totalBytesRead < 4096, `expected tiny header+marker read, got ${totalBytesRead} bytes (file is ${fileSize})`);
  assert.ok(totalBytesRead < fileSize / 100);
});

test('patchAsar writes .ccu-marker.json inside integrity-covered header (hash changes, no hash in marker)', async t => {
  const dir = tempDir(t);
  const fakeHome = path.join(dir, 'home');
  fs.mkdirSync(fakeHome, { recursive: true });
  t.mock.method(os, 'homedir', () => fakeHome);
  t.mock.method(console, 'log', () => {});

  const asarPath = buildFixtureAsar(path.join(dir, 'resources', 'app.asar'), {
    'package.json': JSON.stringify({ name: 'claude', version: '1.10.5', main: 'index.js' }),
    'index.js': 'console.log("orig");\n',
  });
  const extDir = makeFakeExtensionDir(dir, '2.0.1');
  const unpatchedHash = injector.computeAsarHeaderHash(asarPath);

  // Use a temp backup path inside fakeHome (via mocked os.homedir)
  assert.ok(injector.asarBackupPath(asarPath).startsWith(os.platform() === 'darwin' ? fakeHome : dir));

  await injector.patchAsar(asarPath, extDir);
  const patchedHash = injector.computeAsarHeaderHash(asarPath);
  assert.notEqual(patchedHash, unpatchedHash, 'header integrity hash must change after adding marker and wrapper');

  const check = checkPatch({ asarPath, expectedPatchVersion: PATCH_VERSION });
  assert.equal(check.state, 'patched');
  assert.equal(check.marker.patchVersion, PATCH_VERSION);
  assert.equal(check.marker.payloadVersion, '2.0.1');
  assert.equal(check.marker.claudeVersion, '1.10.5');
  assert.equal(check.marker.tool, TOOL_NAME);
  assert.ok(!Number.isNaN(Date.parse(check.marker.patchedAt)));
  assert.equal('hash' in check.marker, false);
  assert.equal('integrityHash' in check.marker, false);
  assert.equal(JSON.stringify(check.marker).includes(patchedHash), false);
});

test('runHeal decision table and dry-run behavior with injected deps', async t => {
  const dir = tempDir(t);
  const unpatched = buildFixtureAsar(path.join(dir, 'unpatched.asar'), {
    'package.json': JSON.stringify({ name: 'claude', version: '1.0.0', main: 'index.js' }),
    'index.js': 'console.log(1);\n',
  });
  const patched = buildFixtureAsar(path.join(dir, 'patched.asar'), {
    'package.json': JSON.stringify({ name: 'claude', version: '1.0.0', main: 'index.js' }),
    'index.js': 'console.log(1);\n',
    [MARKER_FILENAME]: JSON.stringify(buildMarkerPayload({ patchVersion: PATCH_VERSION, payloadVersion: '2.0.1', claudeVersion: '1.0.0' })),
  });
  const stale = buildFixtureAsar(path.join(dir, 'stale.asar'), {
    'package.json': JSON.stringify({ name: 'claude', version: '1.0.0', main: 'index.js' }),
    'index.js': 'console.log(1);\n',
    [MARKER_FILENAME]: JSON.stringify(buildMarkerPayload({ patchVersion: '0', payloadVersion: '2.0.1', claudeVersion: '1.0.0' })),
  });
  const corrupt = path.join(dir, 'corrupt.asar');
  fs.writeFileSync(corrupt, 'nope');

  const writePatchedMarker = (targetAsar) => {
    buildFixtureAsar(targetAsar, {
      'package.json': JSON.stringify({ name: 'claude', version: '1.0.0', main: 'index.js' }),
      'index.js': 'console.log(1);\n',
      [MARKER_FILENAME]: JSON.stringify(buildMarkerPayload({ patchVersion: PATCH_VERSION, payloadVersion: '2.0.1', claudeVersion: '1.0.0' })),
    });
  };

  // 1. unpatched + not running -> installFn called once, exit 0
  let calls = 0;
  const r1 = await runHeal({
    root: path.join(dir, 'r1'),
    expectedPatchVersion: PATCH_VERSION,
    locate: () => ({ appPath: dir, asarPath: unpatched }),
    isClaudeRunning: () => false,
    installFn: async (inst) => { calls++; writePatchedMarker(inst.asarPath); },
  });
  assert.equal(calls, 1);
  assert.equal(r1.exitCode, EXIT_OK);
  assert.equal(r1.action, 'healed');

  // Re-create unpatched for next cases
  buildFixtureAsar(unpatched, {
    'package.json': JSON.stringify({ name: 'claude', version: '1.0.0', main: 'index.js' }),
    'index.js': 'console.log(1);\n',
  });

  // 2. unpatched + running -> installFn not called, exit 75
  calls = 0;
  const r2 = await runHeal({
    root: path.join(dir, 'r2'),
    expectedPatchVersion: PATCH_VERSION,
    locate: () => ({ appPath: dir, asarPath: unpatched }),
    isClaudeRunning: () => true,
    installFn: async () => { calls++; },
  });
  assert.equal(calls, 0);
  assert.equal(r2.exitCode, EXIT_RETRY_LATER);

  // 3. patched -> installFn not called, exit 0
  calls = 0;
  const r3 = await runHeal({
    root: path.join(dir, 'r3'),
    expectedPatchVersion: PATCH_VERSION,
    locate: () => ({ appPath: dir, asarPath: patched }),
    isClaudeRunning: () => false,
    installFn: async () => { calls++; },
  });
  assert.equal(calls, 0);
  assert.equal(r3.exitCode, EXIT_OK);

  // 4. stale + not running -> installFn called once, exit 0
  calls = 0;
  const r4 = await runHeal({
    root: path.join(dir, 'r4'),
    expectedPatchVersion: PATCH_VERSION,
    locate: () => ({ appPath: dir, asarPath: stale }),
    isClaudeRunning: () => false,
    installFn: async (inst) => { calls++; writePatchedMarker(inst.asarPath); },
  });
  assert.equal(calls, 1);
  assert.equal(r4.exitCode, EXIT_OK);

  // 5. lock held -> installFn not called
  const lockRoot = path.join(dir, 'r5');
  fs.mkdirSync(lockRoot, { recursive: true });
  fs.writeFileSync(path.join(lockRoot, 'heal.lock'), JSON.stringify({ pid: 999 }));
  calls = 0;
  const r5 = await runHeal({
    root: lockRoot,
    expectedPatchVersion: PATCH_VERSION,
    locate: () => ({ appPath: dir, asarPath: unpatched }),
    isClaudeRunning: () => false,
    installFn: async () => { calls++; },
  });
  assert.equal(calls, 0);
  assert.equal(r5.action, 'locked');

  // 5b. stale lock (>10 minutes) is ignored and replaced
  const staleLockRoot = path.join(dir, 'r5b');
  fs.mkdirSync(staleLockRoot, { recursive: true });
  const staleLockFile = path.join(staleLockRoot, 'heal.lock');
  fs.writeFileSync(staleLockFile, JSON.stringify({ pid: 888 }));
  const futureNow = Date.now() + LOCK_STALE_MS + 5000;
  calls = 0;
  const r5b = await runHeal({
    root: staleLockRoot,
    now: () => futureNow,
    expectedPatchVersion: PATCH_VERSION,
    locate: () => ({ appPath: dir, asarPath: unpatched }),
    isClaudeRunning: () => false,
    installFn: async (inst) => { calls++; writePatchedMarker(inst.asarPath); },
  });
  assert.equal(calls, 1);
  assert.equal(r5b.exitCode, EXIT_OK);
  assert.equal(fs.existsSync(staleLockFile), false, 'lock released after run');

  // 6. locate returns null -> exit 1, installFn not called
  calls = 0;
  const r6 = await runHeal({
    root: path.join(dir, 'r6'),
    expectedPatchVersion: PATCH_VERSION,
    locate: () => null,
    installFn: async () => { calls++; },
  });
  assert.equal(calls, 0);
  assert.equal(r6.exitCode, EXIT_ERROR);

  // 6b. error state -> exit 1, installFn not called
  calls = 0;
  const r6b = await runHeal({
    root: path.join(dir, 'r6b'),
    expectedPatchVersion: PATCH_VERSION,
    locate: () => ({ appPath: dir, asarPath: corrupt }),
    installFn: async () => { calls++; },
  });
  assert.equal(calls, 0);
  assert.equal(r6b.exitCode, EXIT_ERROR);

  // 7. installFn throws -> exit 1 and logged
  buildFixtureAsar(unpatched, {
    'package.json': JSON.stringify({ name: 'claude', version: '1.0.0', main: 'index.js' }),
    'index.js': 'console.log(1);\n',
  });
  const logged = [];
  const r7 = await runHeal({
    root: path.join(dir, 'r7'),
    expectedPatchVersion: PATCH_VERSION,
    locate: () => ({ appPath: dir, asarPath: unpatched }),
    isClaudeRunning: () => false,
    logger: (lvl, msg) => logged.push(`${lvl}:${msg}`),
    installFn: async () => { throw new Error('disk full'); },
  });
  assert.equal(r7.exitCode, EXIT_ERROR);
  assert.ok(logged.some(l => l.includes('disk full')));

  // 8. dry-run -> prints planned action, calls installFn zero times
  const out = [];
  calls = 0;
  const r8 = await runHeal({
    root: path.join(dir, 'r8'),
    dryRun: true,
    expectedPatchVersion: PATCH_VERSION,
    locate: () => ({ appPath: dir, asarPath: unpatched }),
    isClaudeRunning: () => false,
    stdout: line => out.push(line),
    installFn: async () => { calls++; },
  });
  assert.equal(calls, 0);
  assert.equal(r8.exitCode, EXIT_OK);
  assert.ok(out.some(l => l.includes('state: unpatched')));
  assert.ok(out.some(l => l.includes('action: patch Claude Desktop')));
});

test('resolveClaudeInstall picks highest numeric Windows app-* semver and resolves macOS', () => {
  assert.ok(compareSemver('1.10.0', '1.9.10') > 0);
  assert.ok(compareSemver('1.9.10', '1.9.0') > 0);

  const root = 'C:\\Users\\Test User\\AppData\\Local\\Programs\\Claude';
  const existing = new Set([
    root,
    `${root}\\app-1.9.0\\resources\\app.asar`,
    `${root}\\app-1.10.0\\resources\\app.asar`,
    `${root}\\app-1.9.10\\resources\\app.asar`,
  ]);
  const fakeWinFs = {
    existsSync: p => existing.has(p),
    readdirSync: (dir) => (dir === root ? [
      { name: 'app-1.9.0', isDirectory: () => true },
      { name: 'app-1.10.0', isDirectory: () => true },
      { name: 'app-1.9.10', isDirectory: () => true },
      { name: 'app-2.0.0', isDirectory: () => true }, // no app.asar inside -> ignored
    ] : []),
  };
  const winInstall = resolveClaudeInstall('win32', {
    fs: fakeWinFs,
    homedir: 'C:\\Users\\Test User',
    env: { LOCALAPPDATA: 'C:\\Users\\Test User\\AppData\\Local', APPDATA: 'C:\\Users\\Test User\\AppData\\Roaming' },
  });
  assert.ok(winInstall);
  assert.equal(winInstall.version, '1.10.0');
  assert.equal(winInstall.asarPath, `${root}\\app-1.10.0\\resources\\app.asar`);

  const macAsar = '/Applications/Claude.app/Contents/Resources/app.asar';
  const macInstall = resolveClaudeInstall('darwin', {
    fs: { existsSync: p => p === macAsar },
    homedir: '/tmp/fake-home',
  });
  assert.ok(macInstall);
  assert.equal(macInstall.appPath, '/Applications/Claude.app');
  assert.equal(macInstall.asarPath, macAsar);
});

test('buildLaunchAgentPlist generates well-formed XML with required keys and escaping', () => {
  const plist = buildLaunchAgentPlist({
    label: 'com.claude-count-usage.heal',
    programArguments: ['/usr/local/bin/node', '/tmp/My Folder/desktop-injector.js', '--heal'],
    logPath: '/tmp/My Folder/heal&1.log',
  });
  assert.match(plist, /^<\?xml version="1\.0" encoding="UTF-8"\?>/);
  assert.match(plist, /<key>Label<\/key>\s*<string>com\.claude-count-usage\.heal<\/string>/);
  assert.match(plist, /<key>RunAtLoad<\/key>\s*<true\/>/);
  assert.match(plist, /<key>StartInterval<\/key>\s*<integer>1800<\/integer>/);
  assert.match(plist, /<key>ThrottleInterval<\/key>\s*<integer>60<\/integer>/);
  assert.match(plist, /<key>WatchPaths<\/key>\s*<array>\s*<string>\/Applications<\/string>\s*<\/array>/);
  assert.match(plist, /<key>StandardOutPath<\/key>\s*<string>\/tmp\/My Folder\/heal&amp;1\.log<\/string>/);
  assert.match(plist, /<key>StandardErrorPath<\/key>\s*<string>\/tmp\/My Folder\/heal&amp;1\.log<\/string>/);
});

test('buildSchtasksCommands quotes paths with spaces for logon and 30-minute tasks', () => {
  const nodePath = 'C:\\Program Files\\nodejs\\node.exe';
  const scriptPath = 'C:\\Users\\Test User\\AppData\\Local\\ClaudeCountUsage\\runtime\\desktop-injector.js';
  const plan = buildSchtasksCommands({ taskName: 'ClaudeCountUsage-Heal', nodePath, scriptPath });
  assert.equal(plan.createCommands.length, 2);
  const [logonArgs, intervalArgs] = plan.createCommands;
  assert.ok(logonArgs.includes('ONLOGON'));
  assert.ok(intervalArgs.includes('MINUTE'));
  assert.ok(intervalArgs.includes('30'));
  const expectedTr = `"${nodePath}" "${scriptPath}" --heal`;
  assert.equal(logonArgs[logonArgs.indexOf('/TR') + 1], expectedTr);
  assert.equal(intervalArgs[intervalArgs.indexOf('/TR') + 1], expectedTr);
  assert.notEqual(plan.taskNames[0], plan.taskNames[1]);
});

test('createHealLogger rotates heal.log at size limit', t => {
  const dir = tempDir(t);
  const logPath = path.join(dir, 'logs', 'heal.log');
  const log = createHealLogger({ logPath, maxBytes: 120 });
  for (let i = 0; i < 6; i++) {
    log('info', `entry-${i}-${'x'.repeat(25)}`);
  }
  assert.equal(fs.existsSync(logPath), true);
  assert.equal(fs.existsSync(`${logPath}.1`), true);
  assert.ok(fs.statSync(logPath).size <= 120);
  assert.ok(LOG_MAX_BYTES >= 200 * 1024);
});

test('isClaudeRunning parses Windows tasklist CSV output with injectable exec', () => {
  assert.equal(injector.isClaudeRunning({
    platform: 'win32',
    run: () => ({ status: 0, stdout: '"Claude.exe","12345","Console","1","100,000 K"\r\n' }),
  }), true);
  assert.equal(injector.isClaudeRunning({
    platform: 'win32',
    run: () => ({ status: 0, stdout: 'INFO: No tasks are running which match the specified criteria.\r\n' }),
  }), false);
  assert.equal(injector.isClaudeRunning({
    platform: 'win32',
    run: () => { throw new Error('spawn failed'); },
  }), false);
});

test('isClaudeRunning fails closed on win32 in healMode and logs reason without paths', async t => {
  const logs = [];
  const logger = (level, msg) => logs.push({ level, msg });

  // tasklist throws -> true
  assert.equal(injector.isClaudeRunning({
    platform: 'win32',
    healMode: true,
    logger,
    run: () => { throw new Error('ENOENT C:\\Users\\Secret\\tasklist'); },
  }), true);

  // tasklist exits non-zero -> true
  assert.equal(injector.isClaudeRunning({
    platform: 'win32',
    healMode: true,
    logger,
    run: () => ({ status: 1, stdout: 'INFO: No tasks are running which match the specified criteria.\r\n' }),
  }), true);

  // unrecognised output -> true
  assert.equal(injector.isClaudeRunning({
    platform: 'win32',
    healMode: true,
    logger,
    run: () => ({ status: 0, stdout: 'localized unexpected message\r\n' }),
  }), true);

  // "INFO: No tasks" -> false
  const logsBeforeOk = logs.length;
  assert.equal(injector.isClaudeRunning({
    platform: 'win32',
    healMode: true,
    logger,
    run: () => ({ status: 0, stdout: 'INFO: No tasks are running which match the specified criteria.\r\n' }),
  }), false);
  assert.equal(logs.length, logsBeforeOk);

  // output with a Claude.exe row -> true
  assert.equal(injector.isClaudeRunning({
    platform: 'win32',
    healMode: true,
    logger,
    run: () => ({ status: 0, stdout: '"Claude.exe","12345","Console","1","100,000 K"\r\n' }),
  }), true);
  assert.equal(logs.length, logsBeforeOk);

  // Logged reasons contain no paths or thrown error text.
  assert.equal(logs.length, 3);
  for (const entry of logs) {
    assert.ok(!entry.msg.includes('Secret'), `log leaked message: ${entry.msg}`);
    assert.ok(!entry.msg.includes('\\'), `log leaked backslash: ${entry.msg}`);
    assert.ok(!entry.msg.includes('/'), `log leaked slash: ${entry.msg}`);
  }

  // non-heal mode with failing tasklist -> exact previous behavior (false)
  assert.equal(injector.isClaudeRunning({
    platform: 'win32',
    run: () => { throw new Error('spawn failed'); },
  }), false);
  assert.equal(injector.isClaudeRunning({
    platform: 'win32',
    run: () => ({ status: 1, stdout: '' }),
  }), false);
  assert.equal(injector.isClaudeRunning({
    platform: 'win32',
    run: () => ({ status: 0, stdout: 'localized unexpected message\r\n' }),
  }), false);

  // heal with failing tasklist -> exit 75, installFn not called, no writes, reason in heal.log
  const dir = tempDir(t);
  const root = path.join(dir, 'ccu');
  const asarPath = buildFixtureAsar(path.join(dir, 'resources', 'app.asar'), {
    'package.json': JSON.stringify({ name: 'claude', version: '1.10.0', main: 'index.js' }),
    'index.js': 'console.log("orig");\n',
  });
  const origBytes = fs.readFileSync(asarPath);
  let installCalls = 0;
  const res = await runHeal({
    root,
    platform: 'win32',
    expectedPatchVersion: PATCH_VERSION,
    locate: () => ({ appPath: dir, asarPath, platform: 'win32' }),
    isClaudeRunning: (opts) => injector.isClaudeRunning({
      ...opts,
      platform: 'win32',
      run: () => ({ status: 1, stdout: '' }),
    }),
    installFn: async () => { installCalls++; },
  });
  assert.equal(res.exitCode, EXIT_RETRY_LATER);
  assert.equal(res.action, 'deferred');
  assert.equal(installCalls, 0);
  assert.deepEqual(fs.readFileSync(asarPath), origBytes);
  const healLog = fs.readFileSync(path.join(root, 'logs', 'heal.log'), 'utf8');
  assert.match(healLog, /tasklist exited with status 1/);
});

test('isClaudeRunning fails closed on darwin in healMode and logs reason without paths', () => {
  const logs = [];
  const logger = (level, msg) => logs.push({ level, msg });

  // pgrep throws -> true
  assert.equal(injector.isClaudeRunning({
    platform: 'darwin',
    healMode: true,
    logger,
    run: () => { throw new Error('ENOENT /usr/bin/pgrep'); },
  }), true);

  // pgrep exit > 1 -> true
  assert.equal(injector.isClaudeRunning({
    platform: 'darwin',
    healMode: true,
    logger,
    run: () => ({ status: 2 }),
  }), true);

  // pgrep exit 1 (no match) -> false (no warn logged)
  const logsBeforeOk = logs.length;
  assert.equal(injector.isClaudeRunning({
    platform: 'darwin',
    healMode: true,
    logger,
    run: () => ({ status: 1 }),
  }), false);
  assert.equal(logs.length, logsBeforeOk);

  // pgrep exit 0 (running) -> true (no warn logged)
  assert.equal(injector.isClaudeRunning({
    platform: 'darwin',
    healMode: true,
    logger,
    run: () => ({ status: 0 }),
  }), true);
  assert.equal(logs.length, logsBeforeOk);

  // Logged reasons contain no paths or thrown error text.
  assert.equal(logs.length, 2);
  for (const entry of logs) {
    assert.ok(!entry.msg.includes('/'), `log leaked slash: ${entry.msg}`);
    assert.ok(!entry.msg.includes('ENOENT'), `log leaked error: ${entry.msg}`);
  }

  // Non-heal behavior unchanged: status === 0 -> true, status 1/2 -> false, throw propagates.
  assert.equal(injector.isClaudeRunning({ platform: 'darwin', run: () => ({ status: 0 }) }), true);
  assert.equal(injector.isClaudeRunning({ platform: 'darwin', run: () => ({ status: 1 }) }), false);
  assert.equal(injector.isClaudeRunning({ platform: 'darwin', run: () => ({ status: 2 }) }), false);
  assert.throws(() => injector.isClaudeRunning({
    platform: 'darwin',
    run: () => { throw new Error('pgrep boom'); },
  }), /pgrep boom/);
});

test('healMode never kills Claude and aborts with exit 75 if Claude starts before swap', async t => {
  const dir = tempDir(t);
  const fakeHome = path.join(dir, 'home');
  fs.mkdirSync(fakeHome, { recursive: true });
  t.mock.method(os, 'homedir', () => fakeHome);
  t.mock.method(console, 'log', () => {});

  const asarPath = buildFixtureAsar(path.join(dir, 'resources', 'app.asar'), {
    'package.json': JSON.stringify({ name: 'claude', version: '1.10.0', main: 'index.js' }),
    'index.js': 'console.log("orig");\n',
  });
  const extDir = makeFakeExtensionDir(dir, '2.0.1');
  const origBytes = fs.readFileSync(asarPath);

  // 1. Running at start -> runHeal returns 75, file untouched
  const rStart = await runHeal({
    root: path.join(dir, 'h1'),
    expectedPatchVersion: PATCH_VERSION,
    locate: () => ({ appPath: dir, asarPath }),
    isClaudeRunning: () => true,
    installFn: async () => { throw new Error('must not be called'); },
  });
  assert.equal(rStart.exitCode, EXIT_RETRY_LATER);
  assert.deepEqual(fs.readFileSync(asarPath), origBytes);

  // 2. Starts running between first check and replace/swap -> ClaudeRunningError (75), file untouched
  let checks = 0;
  const rMid = await runHeal({
    root: path.join(dir, 'h2'),
    expectedPatchVersion: PATCH_VERSION,
    locate: () => ({ appPath: dir, asarPath }),
    isClaudeRunning: () => (++checks >= 2),
    installFn: async (inst) => {
      await injector.patchAsar(inst.asarPath, extDir, () => {}, {
        healMode: true,
        isClaudeRunning: () => (++checks >= 2),
      });
    },
  });
  assert.equal(rMid.exitCode, EXIT_RETRY_LATER);
  assert.equal(rMid.action, 'deferred');
  assert.deepEqual(fs.readFileSync(asarPath), origBytes);

  // 3. Not running throughout -> proceeds and patches
  const rOk = await runHeal({
    root: path.join(dir, 'h3'),
    expectedPatchVersion: PATCH_VERSION,
    locate: () => ({ appPath: dir, asarPath }),
    isClaudeRunning: () => false,
    installFn: async (inst) => {
      await injector.patchAsar(inst.asarPath, extDir, () => {}, {
        healMode: true,
        isClaudeRunning: () => false,
      });
    },
  });
  assert.equal(rOk.exitCode, EXIT_OK);
  assert.equal(rOk.action, 'healed');
});

test('notify runs escaped osascript on darwin and is a no-op on win32', () => {
  const calls = [];
  const run = (cmd, args) => { calls.push({ cmd, args }); return { status: 0 }; };

  assert.equal(notify('Title "Q" \\ B', 'Line1\nLine2', { platform: 'darwin', run }), true);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].cmd, 'osascript');
  assert.equal(calls[0].args[0], '-e');
  assert.equal(calls[0].args[1], 'display notification "Line1 Line2" with title "Title \\"Q\\" \\\\ B"');

  assert.equal(notify('Title', 'Message', { platform: 'win32', run }), false);
  assert.equal(calls.length, 1);
});

test('finalizeMacHealInstall verifies statically, rolls back on each failure, and notifies safely', t => {
  const baseCases = [
    { name: 'marker-fail', checkState: 'stale', plistHash: 'abc123', headerHash: 'abc123', codesignStatus: 0, expectedFail: 'marker' },
    { name: 'plist-fail', checkState: 'patched', plistHash: 'mismatch', headerHash: 'abc123', codesignStatus: 0, expectedFail: 'plist-integrity' },
    { name: 'codesign-fail', checkState: 'patched', plistHash: 'abc123', headerHash: 'abc123', codesignStatus: 1, expectedFail: 'codesign' },
    { name: 'all-pass', checkState: 'patched', plistHash: 'ABC123', headerHash: 'abc123', codesignStatus: 0, expectedFail: null },
  ];

  for (const tc of baseCases) {
    const dir = tempDir(t);
    const appPath = path.join(dir, 'AppBundle');
    const stage = path.join(dir, 'stage');
    const previous = path.join(stage, 'previous');
    const asarPath = path.join(appPath, 'Contents', 'Resources', 'app.asar');
    fs.mkdirSync(appPath, { recursive: true });
    fs.mkdirSync(previous, { recursive: true });
    fs.writeFileSync(path.join(appPath, 'marker.txt'), 'new');
    fs.writeFileSync(path.join(previous, 'marker.txt'), 'old');

    const notifications = [];
    const logged = [];
    let cleaned = 0;
    const renameCalls = [];
    const trackingFs = {
      renameSync: (from, to) => {
        renameCalls.push([from, to]);
        fs.renameSync(from, to);
      },
    };

    const run = () => injector.finalizeMacHealInstall({
      appPath,
      asarPath,
      previous,
      stage,
      exists: true,
      expectedPatchVersion: PATCH_VERSION,
      fsImpl: trackingFs,
      checkPatchFn: () => ({ state: tc.checkState, details: 'detail-secret-path' }),
      readPlistHashFn: () => tc.plistHash,
      computeHashFn: () => tc.headerHash,
      codesignFn: () => ({ status: tc.codesignStatus }),
      notifyFn: (title, message) => notifications.push({ title, message }),
      cleanupFn: () => { cleaned++; },
      logError: (msg) => logged.push(msg),
    });

    if (tc.expectedFail) {
      assert.throws(run, err => err.exitCode === 1 && err.failedCheck === tc.expectedFail, tc.name);
      assert.equal(renameCalls.length, 2, `${tc.name}: expected app->failed and previous->app`);
      assert.equal(renameCalls[0][0], appPath);
      assert.equal(renameCalls[0][1], path.join(stage, 'failed.app'));
      assert.equal(renameCalls[1][0], previous);
      assert.equal(renameCalls[1][1], appPath);
      assert.equal(fs.readFileSync(path.join(appPath, 'marker.txt'), 'utf8'), 'old', `${tc.name}: restored previous`);
      assert.equal(cleaned, 0);
      assert.equal(logged.length, 1);
      assert.deepEqual(notifications, [{ title: NOTIFY_TITLE, message: NOTIFY_FAILED }]);
    } else {
      const res = run();
      assert.equal(res.ok, true);
      assert.equal(renameCalls.length, 0);
      assert.equal(fs.readFileSync(path.join(appPath, 'marker.txt'), 'utf8'), 'new');
      assert.equal(cleaned, 1);
      assert.equal(logged.length, 0);
      assert.deepEqual(notifications, [{ title: NOTIFY_TITLE, message: NOTIFY_RESTORED }]);
    }

    // Confirm notifications never contain file paths or error details.
    for (const n of notifications) {
      assert.ok(!n.message.includes('/'), `${tc.name}: message contains slash`);
      assert.ok(!n.message.includes('\\'), `${tc.name}: message contains backslash`);
      assert.ok(!n.message.includes('detail-secret-path'), `${tc.name}: message leaked detail`);
      assert.ok(!n.message.includes('mismatch'), `${tc.name}: message leaked error`);
      assert.ok(!n.message.includes('codesign'), `${tc.name}: message leaked error`);
    }
  }
});

test('Windows resolver prefers squirrel over portable, falls back to locateClaude, and logs kind', async t => {
  const dir = tempDir(t);
  const squirrelAsar = buildFixtureAsar(path.join(dir, 'squirrel', 'app-1.12.0', 'resources', 'app.asar'), {
    'package.json': JSON.stringify({ name: 'claude', version: '1.12.0', main: 'index.js' }),
    'index.js': 'console.log("orig");\n',
    [MARKER_FILENAME]: JSON.stringify(buildMarkerPayload({ patchVersion: PATCH_VERSION, payloadVersion: '2.0.1', claudeVersion: '1.12.0' })),
  });
  const portableAsar = buildFixtureAsar(path.join(dir, 'portable', 'resources', 'app.asar'), {
    'package.json': JSON.stringify({ name: 'claude', version: '1.11.0', main: 'index.js' }),
    'index.js': 'console.log("orig");\n',
    [MARKER_FILENAME]: JSON.stringify(buildMarkerPayload({ patchVersion: PATCH_VERSION, payloadVersion: '2.0.1', claudeVersion: '1.11.0' })),
  });

  // 0. resolveClaudeInstall itself prefers squirrel over portable when both exist.
  const winHome = 'C:\\Users\\Test User';
  const portableRoot = `${winHome}\\AppData\\Local\\ClaudeDesktopInjector\\Claude`;
  const programsRoot = `${winHome}\\AppData\\Local\\Programs\\Claude`;
  const existing = new Set([
    portableRoot,
    `${portableRoot}\\resources\\app.asar`,
    programsRoot,
    `${programsRoot}\\app-1.12.0\\resources\\app.asar`,
  ]);
  const bothResolved = resolveClaudeInstall('win32', {
    fs: {
      existsSync: p => existing.has(p),
      readdirSync: d => (d === programsRoot ? [{ name: 'app-1.12.0', isDirectory: () => true }] : []),
    },
    homedir: winHome,
    env: { LOCALAPPDATA: `${winHome}\\AppData\\Local`, APPDATA: `${winHome}\\AppData\\Roaming` },
  });
  assert.ok(bothResolved);
  assert.equal(bothResolved.version, '1.12.0');
  assert.equal(bothResolved.asarPath, `${programsRoot}\\app-1.12.0\\resources\\app.asar`);
  assert.ok(!bothResolved.portable);

  // 1. Only portable exists -> found via locateClaude fallback + logs strategy, kind, and non-auto-update note.
  const logs1 = [];
  const rPortable = await runHeal({
    root: path.join(dir, 'w1'),
    platform: 'win32',
    expectedPatchVersion: PATCH_VERSION,
    resolveInstall: () => null,
    fallbackLocate: () => ({ appPath: path.dirname(path.dirname(portableAsar)), asarPath: portableAsar, portable: true, platform: 'win32' }),
    logger: (level, msg) => logs1.push(`${level}:${msg}`),
    installFn: async () => { throw new Error('must not install'); },
  });
  assert.equal(rPortable.exitCode, EXIT_OK);
  assert.equal(rPortable.strategy, 'locateClaude');
  assert.equal(rPortable.kind, 'portable');
  assert.equal(rPortable.install.asarPath, portableAsar);
  assert.ok(logs1.some(l => l.includes('locateClaude') && l.includes('kind=portable')));
  assert.ok(logs1.some(l => l.includes('does not auto-update')));

  // 2. Both squirrel and portable exist -> squirrel wins via resolveClaudeInstall.
  const logs2 = [];
  const rBoth = await runHeal({
    root: path.join(dir, 'w2'),
    platform: 'win32',
    expectedPatchVersion: PATCH_VERSION,
    resolveInstall: () => ({
      appPath: path.join(dir, 'squirrel'),
      versionDir: path.join(dir, 'squirrel', 'app-1.12.0'),
      asarPath: squirrelAsar,
      version: '1.12.0',
      platform: 'win32',
    }),
    fallbackLocate: () => ({ appPath: path.dirname(path.dirname(portableAsar)), asarPath: portableAsar, portable: true, platform: 'win32' }),
    logger: (level, msg) => logs2.push(`${level}:${msg}`),
    installFn: async () => { throw new Error('must not install'); },
  });
  assert.equal(rBoth.exitCode, EXIT_OK);
  assert.equal(rBoth.strategy, 'resolveClaudeInstall');
  assert.equal(rBoth.kind, 'squirrel');
  assert.equal(rBoth.install.asarPath, squirrelAsar);
  assert.ok(logs2.some(l => l.includes('resolveClaudeInstall') && l.includes('kind=squirrel')));
  assert.ok(!logs2.some(l => l.includes('does not auto-update')));

  // 3. Neither exists -> exit 1 with no install call.
  let installCalls = 0;
  const rNone = await runHeal({
    root: path.join(dir, 'w3'),
    platform: 'win32',
    expectedPatchVersion: PATCH_VERSION,
    resolveInstall: () => null,
    fallbackLocate: () => null,
    logger: () => {},
    installFn: async () => { installCalls++; },
  });
  assert.equal(rNone.exitCode, EXIT_ERROR);
  assert.equal(installCalls, 0);

  // 4. MSIX install logs non-auto-update note.
  const logs4 = [];
  const rMsix = await runHeal({
    root: path.join(dir, 'w4'),
    platform: 'win32',
    expectedPatchVersion: PATCH_VERSION,
    resolveInstall: () => null,
    fallbackLocate: () => ({ appPath: path.dirname(path.dirname(portableAsar)), asarPath: portableAsar, protected: true, platform: 'win32' }),
    logger: (level, msg) => logs4.push(`${level}:${msg}`),
    installFn: async () => { throw new Error('must not install'); },
  });
  assert.equal(rMsix.kind, 'msix');
  assert.ok(logs4.some(l => l.includes('kind=msix')));
  assert.ok(logs4.some(l => l.includes('does not auto-update')));
});

test('buildInstallerEntries includes heal/check.js, heal/runner.js, and heal/scheduler.js', t => {
  const { buildInstallerEntries } = require('../scripts/build-package.js');
  const repoRoot = path.join(__dirname, '..');
  const fakeStage = tempDir(t);
  const extDir = path.join(fakeStage, 'extension');
  const runtimeDir = path.join(fakeStage, 'runtime');
  fs.mkdirSync(extDir, { recursive: true });
  fs.mkdirSync(runtimeDir, { recursive: true });
  fs.writeFileSync(path.join(extDir, 'background.js'), '// stub\n');
  fs.writeFileSync(path.join(runtimeDir, 'wrapper-runtime.js'), '// stub\n');

  const entries = buildInstallerEntries(repoRoot, extDir, runtimeDir);
  const names = new Set(entries.map(e => e.name));
  assert.ok(names.has('desktop-injector.js'));
  assert.ok(names.has('heal/check.js'));
  assert.ok(names.has('heal/runner.js'));
  assert.ok(names.has('heal/scheduler.js'));
  for (const name of ['heal/check.js', 'heal/runner.js', 'heal/scheduler.js']) {
    const entry = entries.find(e => e.name === name);
    assert.ok(fs.existsSync(entry.file), `${name} points to an existing file`);
  }
});
