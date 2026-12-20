'use strict';

const assert = require('node:assert/strict');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const { resolveHealOverrides, asarBackupPath } = require('../desktop-injector.js');
const { parseArgs } = require('../scripts/heal-simulate.js');

const FAKE_HOME = '/tmp/fake-home';
const identityRealpath = p => p;

test('resolveHealOverrides ignores all env overrides when --app-path is absent', () => {
  const res = resolveHealOverrides({
    appPath: null,
    allowReal: false,
    homedir: FAKE_HOME,
    realpath: identityRealpath,
    env: {
      CCU_RUNTIME_DIR: '/tmp/custom-runtime',
      CCU_ASSUME_NOT_RUNNING: '1',
      CCU_FORCE_VERIFY_FAIL: 'codesign',
    },
  });
  assert.equal(res.ok, true);
  assert.equal(res.enabled, false);
  assert.equal(res.appPath, null);
  assert.equal(res.runtimeDir, null);
  assert.equal(res.assumeNotRunning, false);
  assert.equal(res.forceVerifyFail, null);
});

test('resolveHealOverrides refuses real Claude.app paths without --i-know-this-is-real', () => {
  const realPaths = [
    '/Applications/Claude.app',
    '/Applications/Claude.app/',
    '/applications/claude.app',
    path.join(FAKE_HOME, 'Applications', 'Claude.app'),
  ];
  for (const target of realPaths) {
    const res = resolveHealOverrides({
      appPath: target,
      allowReal: false,
      homedir: FAKE_HOME,
      realpath: identityRealpath,
      env: {},
    });
    assert.equal(res.ok, false, `expected refusal for ${target}`);
    assert.match(res.error, /--i-know-this-is-real/);
  }

  // Symlink resolving to /Applications/Claude.app is also refused.
  const symlinkRes = resolveHealOverrides({
    appPath: '/tmp/symlink-to-claude',
    allowReal: false,
    homedir: FAKE_HOME,
    realpath: p => (p === '/tmp/symlink-to-claude' ? '/Applications/Claude.app' : p),
    env: {},
  });
  assert.equal(symlinkRes.ok, false);
  assert.match(symlinkRes.error, /Refusing/);
});

test('resolveHealOverrides allows --i-know-this-is-real override and temp paths with env flags', () => {
  const overrideRes = resolveHealOverrides({
    appPath: '/Applications/Claude.app',
    allowReal: true,
    homedir: FAKE_HOME,
    realpath: identityRealpath,
    env: { CCU_RUNTIME_DIR: '/tmp/rt' },
  });
  assert.equal(overrideRes.ok, true);
  assert.equal(overrideRes.enabled, true);
  assert.equal(overrideRes.appPath, '/Applications/Claude.app');
  assert.equal(overrideRes.runtimeDir, path.resolve('/tmp/rt'));

  const tempRes = resolveHealOverrides({
    appPath: '/tmp/ccu-heal-sim-test/Claude.app',
    allowReal: false,
    homedir: FAKE_HOME,
    realpath: identityRealpath,
    env: {
      CCU_RUNTIME_DIR: '/tmp/ccu-heal-sim-test/runtime',
      CCU_ASSUME_NOT_RUNNING: '1',
      CCU_FORCE_VERIFY_FAIL: 'codesign',
    },
  });
  assert.equal(tempRes.ok, true);
  assert.equal(tempRes.enabled, true);
  assert.equal(tempRes.appPath, path.resolve('/tmp/ccu-heal-sim-test/Claude.app'));
  assert.equal(tempRes.runtimeDir, path.resolve('/tmp/ccu-heal-sim-test/runtime'));
  assert.equal(tempRes.assumeNotRunning, true);
  assert.equal(tempRes.forceVerifyFail, 'codesign');
});

test('resolveHealOverrides requires isolated CCU_RUNTIME_DIR when --app-path is set', () => {
  const realRuntime = path.join(FAKE_HOME, 'Library', 'Application Support', 'ClaudeCountUsage');

  // Missing CCU_RUNTIME_DIR -> refused
  const missingRes = resolveHealOverrides({
    appPath: '/tmp/copy/Claude.app',
    allowReal: false,
    homedir: FAKE_HOME,
    realpath: identityRealpath,
    env: {},
  });
  assert.equal(missingRes.ok, false);
  assert.match(missingRes.error, /CCU_RUNTIME_DIR/);
  assert.match(missingRes.error, /--i-know-this-is-real/);

  // Empty / whitespace CCU_RUNTIME_DIR -> refused
  for (const emptyVal of ['', '   ']) {
    const emptyRes = resolveHealOverrides({
      appPath: '/tmp/copy/Claude.app',
      allowReal: false,
      homedir: FAKE_HOME,
      realpath: identityRealpath,
      env: { CCU_RUNTIME_DIR: emptyVal },
    });
    assert.equal(emptyRes.ok, false);
    assert.match(emptyRes.error, /CCU_RUNTIME_DIR/);
  }

  // Real ClaudeCountUsage folder (direct, trailing slash, case variation) -> refused
  for (const target of [realRuntime, `${realRuntime}/`, realRuntime.toLowerCase()]) {
    const realRes = resolveHealOverrides({
      appPath: '/tmp/copy/Claude.app',
      allowReal: false,
      homedir: FAKE_HOME,
      realpath: identityRealpath,
      env: { CCU_RUNTIME_DIR: target },
    });
    assert.equal(realRes.ok, false, `expected refusal for ${target}`);
    assert.match(realRes.error, /ClaudeCountUsage/);
    assert.match(realRes.error, /--i-know-this-is-real/);
  }

  // Symlink resolving to real ClaudeCountUsage -> refused
  const symlinkRes = resolveHealOverrides({
    appPath: '/tmp/copy/Claude.app',
    allowReal: false,
    homedir: FAKE_HOME,
    realpath: p => (p === '/tmp/rt-symlink' ? realRuntime : p),
    env: { CCU_RUNTIME_DIR: '/tmp/rt-symlink' },
  });
  assert.equal(symlinkRes.ok, false);
  assert.match(symlinkRes.error, /ClaudeCountUsage/);

  // --i-know-this-is-real overrides both missing and real CCU_RUNTIME_DIR refusals
  const overrideMissing = resolveHealOverrides({
    appPath: '/tmp/copy/Claude.app',
    allowReal: true,
    homedir: FAKE_HOME,
    realpath: identityRealpath,
    env: {},
  });
  assert.equal(overrideMissing.ok, true);
  assert.equal(overrideMissing.runtimeDir, null);

  const overrideRealRuntime = resolveHealOverrides({
    appPath: '/tmp/copy/Claude.app',
    allowReal: true,
    homedir: FAKE_HOME,
    realpath: identityRealpath,
    env: { CCU_RUNTIME_DIR: realRuntime },
  });
  assert.equal(overrideRealRuntime.ok, true);
  assert.equal(overrideRealRuntime.runtimeDir, path.resolve(realRuntime));
});

test('resolveHealOverrides only treats CCU_ASSUME_NOT_RUNNING === "1" as true', () => {
  const res = resolveHealOverrides({
    appPath: '/tmp/copy/Claude.app',
    homedir: FAKE_HOME,
    realpath: identityRealpath,
    env: { CCU_RUNTIME_DIR: '/tmp/copy/runtime', CCU_ASSUME_NOT_RUNNING: '0' },
  });
  assert.equal(res.ok, true);
  assert.equal(res.assumeNotRunning, false);
});

test('asarBackupPath respects runtimeDir override on darwin', () => {
  if (os.platform() !== 'darwin') return;
  const custom = '/tmp/ccu-sim-rt';
  assert.equal(
    asarBackupPath('/tmp/copy/Claude.app/Contents/Resources/app.asar', custom),
    path.join(custom, 'backup', 'app.asar.original')
  );
});

test('heal-simulate parseArgs handles --original and --keep', () => {
  assert.deepEqual(parseArgs([]), { originalPath: null, keep: false });
  assert.deepEqual(parseArgs(['--keep', '--original', '/tmp/orig.asar']), {
    originalPath: path.resolve('/tmp/orig.asar'),
    keep: true,
  });
});
