'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createRequire } = require('node:module');
const { compileFunction } = require('node:vm');
const test = require('node:test');
const { buildHealRegistrationPlan, parsePlistXml } = require('../heal/status.js');
const { launchAgentPath } = require('../heal/scheduler.js');

const sourceDir = path.dirname(__dirname);
const homedir = path.resolve('fixture-home');
const root = path.join(homedir, 'ccu');
const plist = launchAgentPath(homedir);
const script = path.join(root, 'heal-agent', 'desktop-injector.js');
const plan = buildHealRegistrationPlan({ platform: 'darwin', sourceDir, root, homedir });

test('every copied module has its complete relative require graph in the copy plan', () => {
  const files = new Map(plan.filesToCopy.map(item => [item.from, item.to]));
  assert.equal(files.get(path.join(sourceDir, 'desktop-injector.js')), script);
  for (const [file, dest] of files) {
    const source = fs.readFileSync(file, 'utf8');
    const local = /\brequire\s*\(\s*(['"`])(\.{1,2}\/[^'"`]+)\1\s*\)/g;
    for (const [, , request] of source.matchAll(local)) {
      const dep = createRequire(file).resolve(request);
      assert.equal(files.get(dep), path.resolve(path.dirname(dest), path.relative(path.dirname(file), dep)),
        `${file} requires ${request} outside the runtime copy`);
    }
  }
});

function fixture(t, registered = false) {
  const calls = [];
  const writes = [];
  const output = [];
  const files = new Map(registered ? [[plist, 'old']] : []);
  const fsImpl = {
    existsSync: file => files.has(file) || file === process.execPath || file.startsWith(sourceDir + path.sep) && !file.startsWith(homedir),
    accessSync(file) { if (file !== process.execPath) throw new Error('denied'); },
    statSync: () => ({ isFile: () => true }),
    mkdirSync: dir => writes.push(dir),
    copyFileSync(from, to) { writes.push(to); files.set(to, from); },
    mkdtempSync(prefix) { writes.push(prefix); return prefix + 'fixture'; },
    rmdirSync: dir => writes.push(dir),
    writeFileSync(file, data) { writes.push(file); files.set(file, data); },
    readFileSync(file) { return Buffer.from(files.get(file) || file); },
    renameSync(from, to) {
      writes.push(to);
      for (const [file, value] of [...files]) {
        if (!file.startsWith(from + path.sep)) continue;
        files.set(to + file.slice(from.length), value);
        files.delete(file);
      }
    },
    rmSync(file) { writes.push(file); files.delete(file); },
  };
  const options = {
    platform: 'darwin', homedir, root, fsImpl, stdout: line => output.push(line),
    checkPatch: () => ({ state: 'patched' }),
    execFileSyncImpl(cmd, args, opts) {
      calls.push([cmd, ...args]);
      if (cmd === 'launchctl') return '';
      assert.equal(files.get(script), path.join(sourceDir, 'desktop-injector.js'));
      assert.equal(opts.cwd, writes.at(-1) + 'fixture');
      assert.deepEqual(Object.keys(opts.env), ['PATH']);
      assert.ok(!opts.env.PATH.includes(sourceDir));
      return 'state: patched\n';
    },
  };

  // Replace lexical bindings in an isolated module. Spying on exports would miss internal calls.
  const id = require.resolve('../desktop-injector.js');
  const source = fs.readFileSync(id, 'utf8').replace(/^#!.*/, '');
  const forbidden = t.mock.fn(() => { throw new Error('Unexpected installer operation'); });
  const names = ['closeRunningClaude', 'signMac', 'signMacNative', 'cmdInstall', 'cmdPatch',
    'installMacDesktop', 'installUserRuntime', 'installDownloadedClaude', 'runMacInstaller',
    'launchClaude', 'clearServiceWorkerCache', 'patchAsar', 'downloadClaude'];
  const bindings = names.map(name => name + ' = forbidden;').join('\n');
  const load = compileFunction(source + '\n' + bindings, ['module', 'require', '__dirname', 'forbidden']);
  const mod = { exports: {} };
  load(mod, createRequire(id), sourceDir, forbidden);
  t.after(() => assert.equal(forbidden.mock.callCount(), 0));
  const run = (command, overrides) => mod.exports.manageHealAgent(command, { ...options, ...overrides });
  return { calls, writes, output, files, run };
}

test('enable copies first, checks independently and loads once with the current node', t => {
  const f = fixture(t);
  f.run('--enable-heal-only');
  for (const { from, to } of plan.filesToCopy) assert.equal(f.files.get(to), from);
  assert.deepEqual(f.calls, [
    [process.execPath, script, '--heal', '--dry-run'],
    ['launchctl', 'unload', plist], ['launchctl', 'load', plist],
  ]);
  assert.deepEqual(parsePlistXml(f.files.get(plist)).programArguments, [process.execPath, script, '--heal']);
});

test('unpatched and invalid node paths refuse before writes or execution', t => {
  const f = fixture(t);
  for (const state of ['unpatched', 'stale', 'missing', 'error']) {
    assert.throws(() => f.run('--enable-heal-only', { checkPatch: () => ({ state }) }), /must be patched/);
  }
  for (const nodePath of ['node', path.join(root, 'denied')]) {
    assert.throws(() => f.run('--enable-heal-only', { nodePath }), /absolute|executable/);
  }
  assert.deepEqual([f.calls, f.writes], [[], []]);
});

test('failed, incomplete or stale self-check cannot register', t => {
  const f = fixture(t);
  for (const result of [null, 'no state', 'state: stale']) {
    const execFileSyncImpl = t.mock.fn(() => {
      if (result === null) throw new Error('check exited 1');
      return result;
    });
    assert.throws(() => f.run('--enable-heal-only', { execFileSyncImpl }), /self-check failed/);
    assert.equal(execFileSyncImpl.mock.callCount(), 1);
    assert.equal(execFileSyncImpl.mock.calls[0].arguments[0], process.execPath);
    assert.ok(!f.files.has(plist));
  }
});

test('both previews are read only', t => {
  const f = fixture(t, true);
  for (const cmd of ['--enable-heal-only', '--disable-heal']) f.run(cmd, { printOnly: true });
  assert.deepEqual([f.calls, f.writes], [[], []]);
  assert.match(f.output.join('\n'), /--heal --dry-run/);
  assert.match(f.output.join('\n'), /launchctl load/);
  assert.match(f.output.at(-1), /launchctl unload/);
});

test('disable only unloads and removes the plist, then becomes a no-op', t => {
  const f = fixture(t, true);
  f.run('--disable-heal');
  assert.ok(!f.files.has(plist));
  f.run('--disable-heal');
  assert.match(f.output.at(-1), /No heal LaunchAgent registered/);
  assert.deepEqual(f.calls, [['launchctl', 'unload', plist]]);
  assert.deepEqual(f.writes, [plist]);
});
