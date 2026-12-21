'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { manageHealAgent, installUserRuntime, readHealRuntimeHelpers } = require('../desktop-injector.js');
const { PATCH_VERSION } = require('../heal/check.js');
const { launchAgentPath } = require('../heal/scheduler.js');
const { parsePlistXml, collectHealStatus, formatHealStatus } = require('../heal/status.js');
const updater = require('../ccu-update.js');

function fixture(t) {
  const homedir = fs.mkdtempSync(path.join(os.tmpdir(), 'ccu-agent-'));
  t.after(() => fs.rmSync(homedir, { recursive: true, force: true }));
  const root = path.join(homedir, 'Library', 'Application Support', 'ClaudeCountUsage');
  const agent = path.join(root, 'heal-agent');
  const plist = launchAgentPath(homedir);
  const calls = [];
  const output = [];
  const options = {
    platform: 'darwin', root, homedir, stdout: line => output.push(line),
    checkPatch: () => ({ state: 'patched' }),
    fsImpl: {
      ...fs,
      existsSync: file => file.startsWith('/Applications/') ? false : fs.existsSync(file),
    },
    execFileSyncImpl(cmd, args, opts) {
      calls.push([cmd, ...args]);
      if (cmd === 'launchctl') return '';
      assert.equal(cmd, process.execPath);
      assert.deepEqual(args, [path.join(agent, 'desktop-injector.js'), '--heal', '--dry-run']);
      assert.ok(fs.statSync(opts.cwd).isDirectory());
      assert.deepEqual(Object.keys(opts.env), ['PATH']);
      return 'state: patched\n';
    },
  };
  const status = () => collectHealStatus({
    ...options, locate: () => null, execImpl: () => ({ status: 0 }),
  });
  const enable = overrides => manageHealAgent('--enable-heal-only', { ...options, ...overrides });
  const disable = overrides => manageHealAgent('--disable-heal', { ...options, ...overrides });
  return { homedir, root, agent, plist, calls, output, options, status, enable, disable };
}

function payload(dir) {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify({ version: '1.2.3' }));
  for (const file of ['background.js', 'bg-components/update-check.js', 'content-components/settings_card.js']) {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), '// payload');
  }
}

function helpers(dir) {
  fs.mkdirSync(dir, { recursive: true });
  for (const name of ['wrapper-runtime.js', 'ccu-update.js']) fs.writeFileSync(path.join(dir, name), '// release');
}

test('preview and registration select a complete, versioned agent and a separate launchd log', t => {
  const f = fixture(t);
  f.enable({ printOnly: true });
  assert.equal(fs.existsSync(f.root), false);
  const preview = f.output.join('\n');
  assert.ok(preview.includes(path.join(f.agent, 'desktop-injector.js')));
  assert.ok(preview.includes(path.join(f.root, 'logs', 'heal-launchd.log')));
  f.enable();
  const parsed = parsePlistXml(fs.readFileSync(f.plist, 'utf8'));
  assert.deepEqual(parsed.programArguments, [process.execPath, path.join(f.agent, 'desktop-injector.js'), '--heal']);
  assert.equal(parsed.standardOutPath, path.join(f.root, 'logs', 'heal-launchd.log'));
  assert.equal(parsed.standardErrorPath, parsed.standardOutPath);
  const status = f.status();
  assert.deepEqual(status.missingRuntimeFiles, []);
  assert.equal(status.version, PATCH_VERSION);
  assert.equal(status.launchAgent.scriptInside, true);
  assert.equal(status.log.duplicateLinesPossible, false);
  assert.doesNotMatch(formatHealStatus(status), /appear twice|ERROR:/);
});

test('package update and normal installation replace payload trees without changing the agent', t => {
  const f = fixture(t);
  f.enable();
  const snapshot = () => fs.readdirSync(f.agent, { recursive: true }).sort().map(name => {
    const file = path.join(f.agent, name);
    const stat = fs.statSync(file);
    return [name, stat.ino, stat.mtimeMs, stat.isFile() && fs.readFileSync(file)];
  });
  const original = snapshot();
  const source = path.join(f.homedir, 'installer');
  payload(source);
  helpers(source);
  installUserRuntime(source, { root: f.root });
  assert.deepEqual(snapshot(), original);
  for (const dir of ['extension', 'runtime']) fs.writeFileSync(path.join(f.root, dir, 'old'), '');
  const packageDir = path.join(f.homedir, 'package');
  payload(path.join(packageDir, 'extension'));
  helpers(path.join(packageDir, 'runtime'));
  fs.writeFileSync(path.join(packageDir, 'version.json'), '{"version":"1.2.3"}');
  updater.applyUpdatePackage({ root: f.root, packageDir });
  for (const dir of ['extension', 'runtime']) {
    assert.ok(!fs.existsSync(path.join(f.root, dir, 'old')));
    assert.ok(fs.existsSync(path.join(f.root, dir + '.old', 'old')));
  }
  assert.deepEqual(snapshot(), original);
});

test('bad bytes and a failed self-check both preserve the previous agent', t => {
  const f = fixture(t);
  f.enable();
  f.calls.length = 0;
  fs.writeFileSync(path.join(f.agent, 'old'), 'original');
  const fsImpl = { ...f.options.fsImpl, copyFileSync: (from, to) => fs.writeFileSync(to, 'bad') };
  assert.throws(() => f.enable({ fsImpl }), /byte verification/);
  assert.equal(fs.readFileSync(path.join(f.agent, 'old'), 'utf8'), 'original');
  let sawPrevious = false;
  assert.throws(() => f.enable({ execFileSyncImpl() {
    sawPrevious = fs.existsSync(path.join(f.agent + '.prev', 'old'));
    return 'state: stale';
  } }), /self-check failed/);
  assert.ok(sawPrevious);
  assert.equal(fs.readFileSync(path.join(f.agent, 'old'), 'utf8'), 'original');
  assert.deepEqual(f.calls, []);
  f.enable();
  assert.ok(!fs.existsSync(f.agent + '.prev'));
  assert.ok(!fs.existsSync(path.join(f.agent, 'old')));
});

test('status identifies a missing module, wrong VERSION and escaped script', t => {
  const f = fixture(t);
  f.enable();
  fs.unlinkSync(path.join(f.agent, 'heal', 'runner.js'));
  fs.writeFileSync(path.join(f.agent, 'VERSION'), '999');
  const outside = path.join(f.root, 'outside.js');
  fs.writeFileSync(outside, '');
  const script = path.join(f.agent, 'desktop-injector.js');
  fs.writeFileSync(f.plist, fs.readFileSync(f.plist, 'utf8').replace(script, outside));
  const text = formatHealStatus(f.status());
  assert.ok(text.includes(f.agent));
  assert.match(text, /ERROR: .*runner.js/);
  assert.match(text, /ERROR: VERSION: 999/);
  assert.match(text, /ERROR: Plist script outside heal-agent/);
});

test('different payload realpaths replace the installed extension with the source files', t => {
  const f = fixture(t);
  const source = path.join(f.homedir, 'installer');
  const installed = updater.extensionDir(f.root);
  payload(source);
  helpers(source);
  payload(installed);
  fs.writeFileSync(path.join(installed, 'obsolete.js'), '// previous release');
  fs.writeFileSync(path.join(source, 'background.js'), '// new background');
  fs.writeFileSync(path.join(source, 'bg-components/update-check.js'), '// new update check');

  installUserRuntime(source, { root: f.root });

  assert.ok(!fs.existsSync(path.join(installed, 'obsolete.js')));
  for (const name of ['manifest.json', 'background.js', 'bg-components/update-check.js', 'content-components/settings_card.js']) {
    assert.deepEqual(fs.readFileSync(path.join(installed, name)), fs.readFileSync(path.join(source, name)), name);
  }
});

test('self-copy guard skips payload writes and deletions for the same realpath and its alias', t => {
  const f = fixture(t);
  f.enable();
  const ext = path.join(f.root, 'extension');
  payload(ext);
  const alias = path.join(f.root, 'alias');
  fs.symlinkSync(ext, alias, 'junction');
  const mutations = [];
  for (const name of ['writeFileSync', 'copyFileSync', 'rmSync', 'renameSync', 'mkdirSync', 'unlinkSync']) {
    const original = fs[name];
    t.mock.method(fs, name, (...args) => {
      const paths = args.slice(0, ['renameSync', 'copyFileSync'].includes(name) ? 2 : 1);
      if (paths.some(file => [alias, ext].some(dir => file === dir || file.startsWith(dir + path.sep)))) {
        mutations.push([name, ...paths]);
      }
      return original(...args);
    });
  }
  for (const source of [ext, alias]) {
    installUserRuntime(source, { root: f.root, healHelpers: readHealRuntimeHelpers(f.agent) });
  }
  assert.deepEqual(mutations, []);
  for (const name of ['wrapper-runtime.js', 'ccu-update.js']) {
    assert.deepEqual(fs.readFileSync(path.join(f.root, 'runtime', name)), fs.readFileSync(path.join(f.agent, name)));
  }
});

test('disable preserves agent unless explicitly purged, including when already disabled', t => {
  const f = fixture(t);
  f.enable();
  f.calls.length = 0;
  for (const purge of [false, true]) f.disable({ purge, printOnly: true });
  assert.ok(fs.existsSync(f.plist) && fs.existsSync(f.agent));
  assert.deepEqual(f.calls, []);
  assert.ok(f.output.at(-1).includes(f.agent));
  f.disable();
  assert.ok(!fs.existsSync(f.plist) && fs.existsSync(f.agent));
  f.disable({ purge: true });
  assert.ok(!fs.existsSync(f.agent));
  assert.deepEqual(f.calls, [['launchctl', 'unload', f.plist]]);
});
