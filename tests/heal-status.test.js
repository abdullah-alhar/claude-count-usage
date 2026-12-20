'use strict';

const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const { PATCH_VERSION, MARKER_FILENAME, buildMarkerPayload } = require('../heal/check.js');
const { LAUNCH_AGENT_LABEL, buildLaunchAgentPlist, launchAgentPath } = require('../heal/scheduler.js');
const {
  parsePlistXml,
  extractPatchVersion,
  collectHealStatus,
  formatHealStatus,
  validateLaunchAgentPaths,
  buildHealRegistrationPlan,
  formatHealRegistrationPreview,
} = require('../heal/status.js');
const { enableHealScheduler } = require('../desktop-injector.js');

function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ccu-heal-status-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function buildFixtureAsar(outPath, files) {
  const entries = Object.entries(files).map(([name, content]) => ({
    name,
    buf: Buffer.isBuffer(content) ? content : Buffer.from(content, 'utf8'),
  }));
  const tree = { files: {} };
  let offset = 0;
  for (const entry of entries) {
    tree.files[entry.name] = { size: entry.buf.length, offset: String(offset) };
    offset += entry.buf.length;
  }
  const headerBuf = Buffer.from(JSON.stringify(tree), 'utf8');
  const padding = (4 - (headerBuf.length % 4)) % 4;
  const payloadSize = 8 + headerBuf.length + padding;
  const prefix = Buffer.alloc(16);
  prefix.writeUInt32LE(4, 0);
  prefix.writeUInt32LE(payloadSize, 4);
  prefix.writeUInt32LE(payloadSize - 4, 8);
  prefix.writeUInt32LE(headerBuf.length, 12);
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, Buffer.concat([prefix, headerBuf, Buffer.alloc(padding), ...entries.map(e => e.buf)]));
  return outPath;
}

function createFakeExec(exitCode = 0) {
  const calls = [];
  const fn = (cmd, args) => {
    calls.push({ cmd, args });
    return { status: exitCode, stdout: '' };
  };
  fn.calls = calls;
  return fn;
}

function seedHealRuntime(root, patchVersion = PATCH_VERSION) {
  const healDir = path.join(root, 'heal-agent', 'heal');
  fs.mkdirSync(healDir, { recursive: true });
  fs.writeFileSync(path.join(healDir, 'check.js'), `const PATCH_VERSION = '${patchVersion}';\n`);
  fs.writeFileSync(path.join(healDir, 'runner.js'), '// runner\n');
  fs.writeFileSync(path.join(healDir, 'scheduler.js'), '// scheduler\n');
  fs.writeFileSync(path.join(healDir, 'status.js'), '// status');
  for (const name of ['desktop-injector.js', 'wrapper-runtime.js', 'ccu-update.js']) {
    fs.writeFileSync(path.join(root, 'heal-agent', name), '// fixture');
  }
  fs.writeFileSync(path.join(root, 'heal-agent', 'VERSION'), patchVersion);
  return healDir;
}

test('collectHealStatus reports nothing registered when plist, runtime, lock, and log are absent', t => {
  const dir = tempDir(t);
  const fakeHome = path.join(dir, 'home');
  const root = path.join(fakeHome, 'Library', 'Application Support', 'ClaudeCountUsage');
  const asarPath = buildFixtureAsar(path.join(dir, 'Claude.app', 'Contents', 'Resources', 'app.asar'), {
    'package.json': JSON.stringify({ name: 'claude', main: 'index.js' }),
    'index.js': 'console.log(1);\n',
  });
  const exec = createFakeExec(113);

  const status = collectHealStatus({
    platform: 'darwin',
    homedir: fakeHome,
    root,
    uid: 501,
    locate: () => ({ appPath: path.join(dir, 'Claude.app'), asarPath, platform: 'darwin' }),
    isClaudeRunning: () => false,
    execImpl: exec,
  });

  assert.equal(status.patchState, 'unpatched');
  assert.equal(status.claudeRunning, false);
  assert.equal(status.launchAgent.plistExists, false);
  assert.equal(status.launchAgent.loaded, false);
  assert.equal(status.healFiles.allPresent, false);
  assert.equal(status.healFiles.patchVersionMatches, false);
  assert.equal(status.lock.present, false);
  assert.deepEqual(status.log.lines, []);
  assert.equal(status.log.lastExitCode, null);

  // Only read-only launchctl print was invoked.
  assert.equal(exec.calls.length, 1);
  assert.equal(exec.calls[0].cmd, 'launchctl');
  assert.deepEqual(exec.calls[0].args, ['print', `gui/501/${LAUNCH_AGENT_LABEL}`]);

  const text = formatHealStatus(status);
  assert.match(text, /not registered/);
  assert.match(text, /Self-heal is not enabled\./);
  assert.doesNotMatch(text, /ERROR:|VERSION:|Runtime files complete:/);
  assert.match(text, /Hint: .*--enable-heal-only.*--disable-heal/);
  assert.doesNotMatch(text, /appear twice/);
  assert.match(text, /Loaded in launchctl: no/);
  assert.match(text, /Claude running: no/);
});

test('missing agent files remain errors for a loaded job, an existing plist or a partial install', t => {
  const homedir = tempDir(t);
  const root = path.join(homedir, 'ccu');
  const read = loaded => formatHealStatus(collectHealStatus({
    platform: 'darwin', homedir, root, uid: 501, locate: () => null,
    isClaudeRunning: () => false, execImpl: createFakeExec(loaded ? 0 : 1),
  }));
  assert.match(read(true), /ERROR: Runtime files complete: no/);
  const plist = launchAgentPath(homedir);
  fs.mkdirSync(path.dirname(plist), { recursive: true });
  fs.writeFileSync(plist, buildLaunchAgentPlist({ programArguments: [process.execPath, '/missing.js', '--heal'] }));
  assert.match(read(false), /ERROR: .*Plist script exists: no/);
  fs.unlinkSync(plist);
  fs.mkdirSync(path.join(root, 'heal-agent'), { recursive: true });
  assert.match(read(false), /ERROR: VERSION:/);
});

test('collectHealStatus reports registered and healthy LaunchAgent with log tail and exit code', t => {
  const dir = tempDir(t);
  const fakeHome = path.join(dir, 'home');
  const root = path.join(fakeHome, 'Library', 'Application Support', 'ClaudeCountUsage');
  seedHealRuntime(root, PATCH_VERSION);

  const nodeBin = path.join(dir, 'node');
  fs.writeFileSync(nodeBin, '#!/bin/sh\n', { mode: 0o755 });
  const scriptPath = path.join(root, 'heal-agent', 'desktop-injector.js');
  const logPath = path.join(root, 'logs', 'heal.log');
  fs.mkdirSync(path.dirname(logPath), { recursive: true });
  const logLines = Array.from({ length: 25 }, (_, i) => `2026-12-20T00:00:${String(i).padStart(2, '0')}Z [info] line ${i}`);
  logLines.push('2026-12-20T00:01:00Z [info] Heal succeeded at /tmp/app.asar: Marker matches patchVersion 1');
  fs.writeFileSync(logPath, logLines.join('\n') + '\n');

  const plistPath = launchAgentPath(fakeHome, LAUNCH_AGENT_LABEL);
  fs.mkdirSync(path.dirname(plistPath), { recursive: true });
  fs.writeFileSync(plistPath, buildLaunchAgentPlist({
    label: LAUNCH_AGENT_LABEL,
    programArguments: [nodeBin, scriptPath, '--heal'],
    logPath,
  }));

  const asarPath = buildFixtureAsar(path.join(dir, 'Claude.app', 'Contents', 'Resources', 'app.asar'), {
    'package.json': JSON.stringify({ name: 'claude', main: 'index.js' }),
    'index.js': 'console.log(1);\n',
    [MARKER_FILENAME]: JSON.stringify(buildMarkerPayload({ patchVersion: PATCH_VERSION, payloadVersion: '2.0.1' })),
  });
  const exec = createFakeExec(0);

  const status = collectHealStatus({
    platform: 'darwin',
    homedir: fakeHome,
    root,
    uid: 501,
    locate: () => ({ appPath: path.join(dir, 'Claude.app'), asarPath, platform: 'darwin' }),
    isClaudeRunning: () => true,
    execImpl: exec,
  });

  assert.equal(status.patchState, 'patched');
  assert.equal(status.claudeRunning, true);
  assert.equal(status.launchAgent.plistExists, true);
  assert.equal(status.launchAgent.loaded, true);
  assert.equal(status.launchAgent.runAtLoad, true);
  assert.equal(status.launchAgent.startInterval, 1800);
  assert.deepEqual(status.launchAgent.watchPaths, ['/Applications']);
  assert.equal(status.launchAgent.node.path, nodeBin);
  assert.equal(status.launchAgent.node.exists, true);
  assert.equal(status.launchAgent.node.executable, true);
  assert.equal(status.healFiles.allPresent, true);
  assert.equal(status.healFiles.installedPatchVersion, PATCH_VERSION);
  assert.equal(status.healFiles.patchVersionMatches, true);
  assert.equal(status.log.lines.length, 20);
  assert.equal(status.log.lastExitCode, 0);

  const text = formatHealStatus(status);
  assert.match(text, /Loaded in launchctl: yes/);
  assert.match(text, /Runtime files complete: yes .*Plist script exists: yes/);
  assert.equal(status.log.duplicateLinesPossible, true);
  assert.match(text, /appear twice/);
  assert.equal(text.match(/Hint:/g).length, 1);
  assert.match(text, /Hint: .*--disable-heal.*--enable-heal-only/);
  assert.match(text, /RunAtLoad: true/);
  assert.match(text, /StartInterval: 1800/);
  assert.match(text, /WatchPaths: \/Applications/);
  assert.match(text, /exists=yes, executable=yes/);
  assert.match(text, /match=yes/);
  assert.match(text, /Last exit code: 0/);
});

test('collectHealStatus flags missing node path, stale lock, and outdated PATCH_VERSION', t => {
  const dir = tempDir(t);
  const fakeHome = path.join(dir, 'home');
  const root = path.join(fakeHome, 'Library', 'Application Support', 'ClaudeCountUsage');
  seedHealRuntime(root, '0');

  const missingNode = path.join(dir, 'does-not-exist-node');
  const plistPath = launchAgentPath(fakeHome, LAUNCH_AGENT_LABEL);
  fs.mkdirSync(path.dirname(plistPath), { recursive: true });
  fs.writeFileSync(plistPath, buildLaunchAgentPlist({
    label: LAUNCH_AGENT_LABEL,
    programArguments: [missingNode, path.join(root, 'heal-agent', 'desktop-injector.js'), '--heal'],
    logPath: path.join(root, 'logs', 'heal.log'),
  }));

  const lockPath = path.join(root, 'heal.lock');
  fs.writeFileSync(lockPath, '{}');
  const oldTime = new Date(Date.now() - 15 * 60 * 1000);
  fs.utimesSync(lockPath, oldTime, oldTime);

  const logPath = path.join(root, 'logs', 'heal.log');
  fs.mkdirSync(path.dirname(logPath), { recursive: true });
  fs.writeFileSync(logPath, '2026-12-20T00:00:00Z [info] Deferred heal (unpatched): Claude is running\n');

  const status = collectHealStatus({
    platform: 'darwin',
    homedir: fakeHome,
    root,
    uid: 501,
    locate: () => null,
    isClaudeRunning: () => true,
    execImpl: createFakeExec(1),
  });

  assert.equal(status.launchAgent.node.exists, false);
  assert.equal(status.launchAgent.node.executable, false);
  assert.equal(status.healFiles.installedPatchVersion, '0');
  assert.equal(status.healFiles.patchVersionMatches, false);
  assert.equal(status.lock.present, true);
  assert.equal(status.lock.stale, true);
  assert.ok(status.lock.ageSeconds >= 14 * 60);
  assert.equal(status.log.lastExitCode, 75);

  const text = formatHealStatus(status);
  assert.match(text, /exists=no, executable=no/);
  assert.match(text, /match=no/);
  assert.match(text, /STALE/);
  assert.match(text, /Last exit code: 75/);
});

test('collectHealStatus on non-darwin omits LaunchAgent details', t => {
  const dir = tempDir(t);
  const root = path.join(dir, 'ClaudeCountUsage');
  const exec = createFakeExec(0);
  const status = collectHealStatus({
    platform: 'win32',
    homedir: dir,
    root,
    locate: () => null,
    isClaudeRunning: () => false,
    execImpl: exec,
  });
  assert.equal(status.launchAgent, null);
  assert.equal(exec.calls.length, 0);
  assert.match(formatHealStatus(status), /not applicable on this platform/);
});

test('--with-heal --print-only registers nothing, writes no files, and runs zero exec calls', t => {
  const dir = tempDir(t);
  const fakeHome = path.join(dir, 'home');
  const root = path.join(fakeHome, 'Library', 'Application Support', 'ClaudeCountUsage');
  const exec = createFakeExec(0);
  const lines = [];
  const repoRoot = path.join(__dirname, '..');

  const res = enableHealScheduler(repoRoot, {
    platform: 'darwin',
    root,
    homedir: fakeHome,
    nodePath: '/opt/homebrew/bin/node',
    printOnly: true,
    execFileSyncImpl: exec,
    stdout: (line) => lines.push(line),
  });

  assert.equal(res.registered, false);
  assert.equal(res.printOnly, true);
  assert.equal(exec.calls.length, 0);
  assert.equal(fs.existsSync(root), false);
  assert.equal(fs.existsSync(launchAgentPath(fakeHome, LAUNCH_AGENT_LABEL)), false);

  const output = lines.join('\n');
  assert.match(output, /--print-only; no changes made/);
  assert.match(output, /Node path: \/opt\/homebrew\/bin\/node/);
  assert.match(output, /launchctl unload /);
  assert.match(output, /launchctl load /);
  assert.match(output, /heal\/check\.js/);
  assert.match(output, /heal\/runner\.js/);
  assert.match(output, /heal\/scheduler\.js/);
  assert.match(output, /<key>ProgramArguments<\/key>/);
});

test('validateLaunchAgentPaths enforces absolute paths inside ClaudeCountUsage runtime', () => {
  const runtimeRoot = '/tmp/home/Library/Application Support/ClaudeCountUsage/runtime';
  assert.equal(validateLaunchAgentPaths({
    nodePath: '/usr/local/bin/node',
    scriptPath: path.join(runtimeRoot, 'desktop-injector.js'),
    runtimeRoot,
  }).ok, true);

  assert.equal(validateLaunchAgentPaths({
    nodePath: 'node',
    scriptPath: path.join(runtimeRoot, 'desktop-injector.js'),
    runtimeRoot,
  }).ok, false);

  assert.equal(validateLaunchAgentPaths({
    nodePath: '/usr/local/bin/node',
    scriptPath: './desktop-injector.js',
    runtimeRoot,
  }).ok, false);

  assert.equal(validateLaunchAgentPaths({
    nodePath: '/usr/local/bin/node',
    scriptPath: '/tmp/repo-checkout/desktop-injector.js',
    runtimeRoot,
  }).ok, false);
});

test('parsePlistXml and extractPatchVersion round-trip generated values', () => {
  const plist = buildLaunchAgentPlist({
    label: LAUNCH_AGENT_LABEL,
    programArguments: ['/opt/homebrew/bin/node', '/tmp/My App/runtime/desktop-injector.js', '--heal'],
    logPath: '/tmp/My App/logs/heal&1.log',
  });
  const parsed = parsePlistXml(plist);
  assert.deepEqual(parsed.programArguments, [
    '/opt/homebrew/bin/node',
    '/tmp/My App/runtime/desktop-injector.js',
    '--heal',
  ]);
  assert.equal(parsed.standardOutPath, '/tmp/My App/logs/heal&1.log');
  assert.equal(parsed.standardErrorPath, parsed.standardOutPath);
  assert.equal(parsed.runAtLoad, true);
  assert.equal(parsed.startInterval, 1800);
  assert.deepEqual(parsed.watchPaths, ['/Applications']);
  assert.equal(extractPatchVersion("const PATCH_VERSION = '42';"), '42');
});

test('generated LaunchAgent plist passes plutil -lint on darwin', { skip: process.platform !== 'darwin' }, t => {
  const dir = tempDir(t);
  const root = path.join(dir, 'ClaudeCountUsage');
  const plan = buildHealRegistrationPlan({
    platform: 'darwin',
    sourceDir: path.join(__dirname, '..'),
    root,
    homedir: dir,
    nodePath: process.execPath,
  });
  const preview = formatHealRegistrationPreview(plan);
  assert.ok(preview.includes(plan.plistPath));
  const plistFile = path.join(dir, 'test.plist');
  fs.writeFileSync(plistFile, plan.plist, 'utf8');
  const lint = spawnSync('plutil', ['-lint', plistFile], { encoding: 'utf8' });
  assert.equal(lint.status, 0, lint.stderr || lint.stdout);
});

test('preview needs no status object', () => {
  const plan = buildHealRegistrationPlan({ platform: 'darwin', sourceDir: path.dirname(__dirname) });
  assert.doesNotThrow(() => formatHealRegistrationPreview(plan));
});

test('status distinguishes missing runtime files from a missing plist target and ignores stdout alone', t => {
  const homedir = tempDir(t);
  const root = path.join(homedir, 'ccu');
  const heal = seedHealRuntime(root);
  const plist = launchAgentPath(homedir);
  const target = path.join(homedir, 'other.js');
  fs.mkdirSync(path.dirname(plist), { recursive: true });
  const xml = buildLaunchAgentPlist({
    programArguments: [process.execPath, target, '--heal'],
    logPath: path.join(root, 'logs', 'heal.log'),
  });
  fs.writeFileSync(plist, xml.replace(/(<key>StandardErrorPath<\/key>\s*<string>)[^<]+/, '$1/tmp/other'));
  const read = () => formatHealStatus(collectHealStatus({
    platform: 'darwin', root, homedir, locate: () => null,
    isClaudeRunning: () => false, execImpl: createFakeExec(),
  }));
  assert.match(read(), /ERROR: Runtime files complete: yes .*Plist script exists: no/);
  assert.doesNotMatch(read(), /appear twice/);
  fs.writeFileSync(target, '// fixture');
  assert.doesNotMatch(read(), /appear twice/);
  fs.unlinkSync(path.join(heal, 'status.js'));
  assert.match(read(), /ERROR: Runtime files complete: no .*status.js.*Plist script exists: yes/);
});
