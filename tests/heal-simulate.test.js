'use strict';

const assert = require('node:assert/strict');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const { resolveHealOverrides, asarBackupPath } = require('../desktop-injector.js');
const { parseArgs } = require('../scripts/heal-simulate.js');

const FAKE_HOME = path.resolve('/tmp/fake-home');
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
    realpath: p => (p === path.resolve('/tmp/symlink-to-claude') ? path.resolve('/Applications/Claude.app') : p),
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
  assert.equal(overrideRes.appPath, path.resolve('/Applications/Claude.app'));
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

  // Real ClaudeCountUsage folder, subfolders, nested subfolders, parent folders, trailing slash, case variants -> refused
  const parentAppSupport = path.join(FAKE_HOME, 'Library', 'Application Support');
  const refusedTargets = [
    realRuntime,
    `${realRuntime}/`,
    realRuntime.toLowerCase(),
    path.join(realRuntime, 'tmp'),
    path.join(realRuntime, 'backup'),
    `${path.join(realRuntime, 'backup')}/`,
    path.join(realRuntime, 'backup', 'nested', 'dir'),
    path.join(realRuntime, 'TMP').toUpperCase(),
    parentAppSupport,
    `${parentAppSupport}/`,
    FAKE_HOME,
  ];
  for (const target of refusedTargets) {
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

  // Symlink resolving to real ClaudeCountUsage or into a subfolder -> refused
  const symlinkRes = resolveHealOverrides({
    appPath: '/tmp/copy/Claude.app',
    allowReal: false,
    homedir: FAKE_HOME,
    realpath: p => (p === path.resolve('/tmp/rt-symlink') ? realRuntime : p),
    env: { CCU_RUNTIME_DIR: '/tmp/rt-symlink' },
  });
  assert.equal(symlinkRes.ok, false);
  assert.match(symlinkRes.error, /ClaudeCountUsage/);

  const symlinkSubRes = resolveHealOverrides({
    appPath: '/tmp/copy/Claude.app',
    allowReal: false,
    homedir: FAKE_HOME,
    realpath: p => (p === path.resolve('/tmp/rt-sub-symlink') ? path.join(realRuntime, 'backup', 'sub') : p),
    env: { CCU_RUNTIME_DIR: '/tmp/rt-sub-symlink' },
  });
  assert.equal(symlinkSubRes.ok, false);
  assert.match(symlinkSubRes.error, /ClaudeCountUsage/);

  // Sibling with matching string prefix and isolated temp dirs (including heal-simulate layout) -> allowed
  const siblingRuntime = `${realRuntime}.backup-123`;
  const simTempRuntime = path.join(os.tmpdir(), 'ccu-heal-sim-example', 'runtime-normal');
  for (const allowed of [siblingRuntime, simTempRuntime]) {
    const allowedRes = resolveHealOverrides({
      appPath: '/tmp/copy/Claude.app',
      allowReal: false,
      homedir: FAKE_HOME,
      realpath: identityRealpath,
      env: { CCU_RUNTIME_DIR: allowed },
    });
    assert.equal(allowedRes.ok, true, `expected allow for ${allowed}`);
    assert.equal(allowedRes.runtimeDir, path.resolve(allowed));
  }

  // --i-know-this-is-real overrides missing, real, subfolder, symlink, and parent refusals
  const overrideMissing = resolveHealOverrides({
    appPath: '/tmp/copy/Claude.app',
    allowReal: true,
    homedir: FAKE_HOME,
    realpath: identityRealpath,
    env: {},
  });
  assert.equal(overrideMissing.ok, true);
  assert.equal(overrideMissing.runtimeDir, null);

  for (const target of [realRuntime, path.join(realRuntime, 'tmp'), parentAppSupport]) {
    const overrideRes = resolveHealOverrides({
      appPath: '/tmp/copy/Claude.app',
      allowReal: true,
      homedir: FAKE_HOME,
      realpath: identityRealpath,
      env: { CCU_RUNTIME_DIR: target },
    });
    assert.equal(overrideRes.ok, true, `expected override allow for ${target}`);
    assert.equal(overrideRes.runtimeDir, path.resolve(target));
  }
  const overrideSymlink = resolveHealOverrides({
    appPath: '/tmp/copy/Claude.app',
    allowReal: true,
    homedir: FAKE_HOME,
    realpath: p => (p === path.resolve('/tmp/rt-sub-symlink') ? path.join(realRuntime, 'backup') : p),
    env: { CCU_RUNTIME_DIR: '/tmp/rt-sub-symlink' },
  });
  assert.equal(overrideSymlink.ok, true);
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
