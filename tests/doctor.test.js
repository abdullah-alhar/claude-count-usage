'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { doctor } = require('../desktop-injector.js');
const { MARKER_FILENAME, PATCH_VERSION, buildMarkerPayload } = require('../heal/check.js');
const { buildLaunchAgentPlist, launchAgentPath, LAUNCH_AGENT_LABEL } = require('../heal/scheduler.js');

function fixture(t) {
  const homedir = fs.mkdtempSync(path.join(os.tmpdir(), 'ccu-doctor-'));
  t.after(() => fs.rmSync(homedir, { recursive: true, force: true }));
  const appPath = path.join(homedir, 'Applications', 'Claude.app');
  const asarPath = path.join(appPath, 'Contents', 'Resources', 'app.asar');
  const plist = path.join(appPath, 'Contents', 'Info.plist');
  const root = path.join(homedir, 'Library', 'Application Support', 'ClaudeCountUsage');
  const reports = path.join(homedir, 'Library', 'Logs', 'DiagnosticReports');
  const write = (file, data) => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, data);
  };
  const marker = Buffer.from(JSON.stringify(buildMarkerPayload({ patchVersion: PATCH_VERSION })));
  // Preserve whitespace to catch accidental hashing of re-serialized JSON.
  const header = Buffer.from(JSON.stringify({ files: { [MARKER_FILENAME]: { size: marker.length, offset: '0' } } }, null, 2));
  const pad = Buffer.alloc((4 - header.length % 4) % 4);
  const prefix = Buffer.alloc(16);
  [4, 8 + header.length + pad.length, 4 + header.length + pad.length, header.length]
    .forEach((n, i) => prefix.writeUInt32LE(n, i * 4));
  write(asarPath, Buffer.concat([prefix, header, pad, marker]));
  write(plist, 'fixture');
  const hash = crypto.createHash('sha256').update(header).digest('hex');
  const calls = [];
  const replies = {
    launchctl: { status: 0 },
    plutil: { status: 0, stdout: '19.1.2\n' },
    PlistBuddy: { status: 0, stdout: hash },
    codesign: { status: 0 },
    xattr: { status: 0, stdout: '' },
  };
  const reads = [];
  const fsImpl = new Proxy(fs, {
    get(target, key) {
      if (key === 'constants') return target.constants;
      return (...args) => {
        reads.push([key, ...args]);
        if (typeof args[0] === 'string' && !args[0].startsWith(homedir + path.sep)) {
          throw new Error('outside fixture');
        }
        if (!['readFileSync', 'existsSync', 'statSync', 'lstatSync', 'readdirSync', 'realpathSync',
          'accessSync', 'openSync', 'fstatSync', 'readSync', 'closeSync'].includes(key)) throw new Error('write');
        return target[key](...args);
      };
    },
  });
  const report = (overrides = {}) => doctor({
    platform: 'darwin', homedir, fsImpl, uid: 501, locate: () => ({ appPath, asarPath }),
    run(cmd, args) {
      const name = path.basename(cmd);
      calls.push([name, ...args]);
      return replies[name];
    },
    ...overrides,
  });
  return { homedir, appPath, asarPath, plist, reports, root, write, hash, calls, replies, reads, report };
}

test('doctor checks exact header bytes, signature, quarantine and agent using only read operations', t => {
  const f = fixture(t);
  const dir = path.join(f.root, 'heal-agent');
  const script = path.join(dir, 'desktop-injector.js');
  const node = path.join(f.homedir, 'node');
  f.write(node, '');
  fs.chmodSync(node, 0o700);
  for (const name of ['desktop-injector.js', 'wrapper-runtime.js', 'ccu-update.js', 'heal/status.js', 'heal/scheduler.js', 'heal/runner.js']) {
    f.write(path.join(dir, name), '');
  }
  f.write(path.join(dir, 'heal/check.js'), `const PATCH_VERSION = '${PATCH_VERSION}';`);
  f.write(path.join(dir, 'VERSION'), PATCH_VERSION);
  f.write(launchAgentPath(f.homedir), buildLaunchAgentPlist({ programArguments: [node, script, '--heal'] }));
  const text = f.report();
  assert.match(text, /Claude version: 19\.1\.2/);
  assert.match(text, /Patch state: patched/);
  assert.equal(text.split(f.hash).length, 3);
  assert.match(text, /Integrity: match/);
  assert.match(text, /codesign: pass/);
  assert.match(text, /Quarantine: absent/);
  assert.match(text, /Heal agent: complete/);
  assert.match(text, /Match: yes/);
  assert.match(text, /plist=yes, loaded=yes/);
  assert.match(text, /Inside heal-agent: yes/);
  assert.deepEqual(f.calls, [
    ['launchctl', 'print', 'gui/501/' + LAUNCH_AGENT_LABEL],
    ['plutil', '-extract', 'CFBundleShortVersionString', 'raw', f.plist],
    ['PlistBuddy', '-c', 'Print :ElectronAsarIntegrity:Resources/app.asar:hash', f.plist],
    ['codesign', '--verify', '--deep', '--strict', f.appPath],
    ['xattr', '-r', f.appPath],
  ]);
  for (const [key, file, mode] of f.reads) {
    assert.doesNotMatch(key, /write|mkdir|rename|unlink|rmSync/);
    if (key === 'openSync') assert.equal(mode, 'r');
    if (typeof file === 'string') assert.ok(file.startsWith(f.homedir + path.sep));
  }
});

test('doctor shows mismatch, failed signature, quarantine and partial agent independently', t => {
  const f = fixture(t);
  f.replies.PlistBuddy.stdout = '0'.repeat(64);
  f.replies.codesign = { status: 1 };
  f.replies.xattr.stdout = 'Claude.app: com.apple.quarantine';
  f.replies.launchctl.status = 113;
  f.write(path.join(f.root, 'heal-agent', 'VERSION'), 'old');
  const text = f.report();
  assert.match(text, /Integrity: MISMATCH/);
  assert.match(text, /codesign: FAIL \(exit 1\)/);
  assert.match(text, /Quarantine: present/);
  assert.match(text, /loaded=no/);
  assert.match(text, /missing desktop-injector.js/);
  assert.match(text, /Match: no/);
});

test('doctor reports only the newest Claude crash filename and 50 sanitized log lines', t => {
  const f = fixture(t);
  for (const [name, time] of [['Claude-older.ips', 10], ['Claude_latest.crash', 30], ['Other.ips', 40]]) {
    const file = path.join(f.reports, name);
    f.write(file, 'private crash body');
    fs.utimesSync(file, time, time);
  }
  f.write(path.join(f.root, 'logs/heal.log'), Array.from({ length: 55 }, (_, i) =>
    `record=${i} ${f.homedir} Bearer secret https://example.org/token name@example.org`).join('\n'));
  const text = f.report({ locate: () => null });
  assert.match(text, /Claude app: not found/);
  assert.match(text, /Latest Claude crash report: Claude_latest.crash/);
  assert.doesNotMatch(text, /private crash body|older|Other.ips|secret|example.org|record=4 /);
  assert.ok(!text.includes(f.homedir));
  assert.equal(text.match(/record=/g).length, 50);
  assert.ok(!f.reads.some(([key, file]) => key === 'readFileSync' && file.startsWith(f.reports)));
  assert.equal(f.calls.length, 1);
});

test('damaged archive and unavailable commands do not mask other checks or report false success', t => {
  const f = fixture(t);
  f.write(f.asarPath, 'broken');
  const text = f.report({ run() { throw new Error('unavailable'); } });
  assert.match(text, /Patch state: error/);
  assert.match(text, /Integrity: unknown/);
  assert.match(text, /loaded=unknown/);
  assert.match(text, /codesign: unavailable/);
  assert.match(text, /Quarantine: unknown/);
  assert.match(text, /Latest Claude crash report: none found/);
  assert.match(text, /empty or unavailable/);
});

test('unsupported platforms run no probes', t => {
  const f = fixture(t);
  assert.match(f.report({ platform: 'win32' }), /macOS only/);
  assert.deepEqual(f.calls, []);
  assert.deepEqual(f.reads, []);
});

test('a missing ASAR still allows bundle checks in the user Applications folder', t => {
  const f = fixture(t);
  fs.unlinkSync(f.asarPath);
  const fsImpl = {
    ...fs,
    existsSync: file => file.startsWith(f.homedir + path.sep) && fs.existsSync(file),
  };
  const text = f.report({ locate: undefined, fsImpl });
  assert.ok(text.includes('Claude app: ' + path.join('~', 'Applications', 'Claude.app')));
  assert.match(text, /Patch state: missing/);
  assert.match(text, /Claude version: 19.1.2/);
  assert.match(text, /Integrity: unknown/);
  assert.match(text, /codesign: pass/);
});
