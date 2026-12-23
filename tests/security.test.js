'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const https = require('node:https');
const { spawnSync, execFileSync } = require('node:child_process');
const { EventEmitter } = require('node:events');
const { Readable } = require('node:stream');
const injector = require('../desktop-injector.js');
const updater = require('../ccu-update.js');
const redact = require('../lib/redact.js');
const { writeZip } = require('../scripts/lib/zip-writer.js');

function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ccu-security-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('installer discards a corrupted download before extraction', t => {
  const dir = tempDir(t);
  const home = path.join(fs.realpathSync(dir), 'home');
  const tmp = path.join(home, 'downloads');
  fs.mkdirSync(tmp, { recursive: true });
  if (process.platform === 'win32') {
    // Replace only the transport. cmd and PowerShell execute the release hash check.
    const script = fs.readFileSync('install.bat', 'utf8');
    const download = '(New-Object System.Net.WebClient).DownloadFile($env:GITHUB_ZIP, $env:ZIP_PATH)';
    assert.ok(script.includes(download));
    fs.writeFileSync(path.join(dir, 'install.bat'), script.replace(download,
      "[IO.File]::WriteAllText($env:ZIP_PATH, 'damaged')").replace('EXPECTED_SHA256=UNPINNED', 'EXPECTED_SHA256=' + '0'.repeat(64)));
    const result = spawnSync('cmd.exe', ['/d', '/c', 'install.bat'], { cwd: dir, encoding: 'utf8',
      env: { ...process.env, HOME: home, USERPROFILE: home, TEMP: tmp, TMP: tmp } });
    assert.equal(result.status, 1);
    assert.match(result.stdout, /SHA-256 verification failed/);
    for (const folder of fs.readdirSync(tmp)) assert.deepEqual(fs.readdirSync(path.join(tmp, folder)), []);
    return;
  }
  const env = { HOME: home, TMPDIR: tmp, PATH: [home, path.dirname(process.execPath), '/usr/bin', '/bin'].join(':') };
  for (const key of ['CONFIG_HOME', 'CACHE_HOME', 'DATA_HOME', 'STATE_HOME', 'RUNTIME_DIR']) {
    const folder = path.join(home, key.toLowerCase());
    fs.mkdirSync(folder, { mode: 0o700 });
    env['XDG_' + key] = folder;
  }
  fs.writeFileSync(path.join(home, 'install.command'), fs.readFileSync('install.command', 'utf8')
    .replace('EXPECTED_SHA256="UNPINNED"', `EXPECTED_SHA256="${'0'.repeat(64)}"`));
  // Record the actual destination before the installer's EXIT trap removes it.
  fs.writeFileSync(path.join(home, 'curl'), `#!/bin/sh
for last do :; done
cd "$(dirname "$last")" || exit 1
case "$(pwd -P)" in
  "$HOME"/downloads/ccu-dl.*) ;;
  *) exit 1 ;;
esac
printf '%s' "$last" > "$HOME/destination"
printf damaged > "$last"
`, { mode: 0o700 });
  const result = spawnSync('/bin/bash', ['install.command'], { cwd: home, encoding: 'utf8', env });
  assert.equal(result.status, 1);
  assert.match(result.stdout, /SHA-256 mismatch/);
  assert.deepEqual(fs.readdirSync(tmp), []);
  const destination = fs.readFileSync(path.join(home, 'destination'), 'utf8');
  assert.match(path.relative(home, destination), /^downloads\/ccu-dl\.[^/]+\/repo\.zip$/);
  assert.deepEqual(fs.readdirSync(dir), ['home']);
});

test('repo copies of the Mac scripts use their own folder, and nothing is downloaded',
  { skip: process.platform === 'win32' }, t => {
  const dir = fs.realpathSync(tempDir(t));
  const repo = path.join(dir, 'my project');
  const bin = path.join(dir, 'bin');
  for (const folder of [repo, bin, path.join(dir, 'tmp')]) fs.mkdirSync(folder);
  for (const file of spawnSync('git', ['ls-files', '-z', '--', '.', ':!payload'], { encoding: 'utf8' }).stdout.split('\0').filter(Boolean)) {
    if (!fs.existsSync(file)) continue;
    fs.mkdirSync(path.dirname(path.join(repo, file)), { recursive: true });
    fs.copyFileSync(file, path.join(repo, file));
  }
  // The stand-in injector only records its arguments. Failing keeps the script from restarting Claude.
  fs.writeFileSync(path.join(repo, 'desktop-injector.js'),
    "require('fs').appendFileSync(process.env.HOME + '/calls', process.argv[2] + ' ' + require('fs').existsSync(__dirname + '/background.js') + '\\n'); process.exit(1);");
  for (const name of ['curl', 'pkill', 'open', 'clear']) {
    fs.writeFileSync(path.join(bin, name), `#!/bin/sh\necho ${name} >> "$HOME/commands"\n`, { mode: 0o755 });
  }
  const env = { HOME: dir, TMPDIR: path.join(dir, 'tmp'), PATH: [bin, path.dirname(process.execPath), '/usr/bin', '/bin'].join(':') };
  for (const script of ['install.command', 'uninstall.command']) {
    const result = spawnSync('/bin/bash', [path.join(repo, script)], { cwd: dir, env, encoding: 'utf8' });
    assert.equal(result.status, 1, result.stdout + result.stderr);
    assert.match(result.stdout, /Using the files in .*my project/);
  }
  assert.equal(fs.readFileSync(path.join(dir, 'calls'), 'utf8'), 'install true\ndelete true\n');
  const commands = fs.existsSync(path.join(dir, 'commands')) ? fs.readFileSync(path.join(dir, 'commands'), 'utf8') : '';
  assert.doesNotMatch(commands, /curl|pkill|open/);

  fs.copyFileSync('install.command', path.join(dir, 'install.command'));
  const alone = spawnSync('/bin/bash', [path.join(dir, 'install.command')], { cwd: dir, env, encoding: 'utf8' });
  assert.equal(alone.status, 1);
  assert.match(alone.stdout, /needs the rest of the project folder/);
});

test('unsigned, incorrectly signed and unpinned updates preserve the installation', async t => {
  const root = tempDir(t);
  const zipPath = path.join(root, 'update.zip');
  fs.writeFileSync(zipPath, 'fixture');
  const sha256 = await updater.sha256File(zipPath);
  const args = { root, zipPath, sha256 };
  await assert.rejects(updater.applyUpdateZip({ root, zipPath }), /SHA-256 is required/);
  await assert.rejects(updater.applyUpdateZip(args), /signature is required/);
  const { privateKey } = crypto.generateKeyPairSync('ed25519');
  fs.writeFileSync(zipPath + '.sig', crypto.sign(null, fs.readFileSync(zipPath), privateKey));
  await assert.rejects(updater.applyUpdateZip(args), /Invalid release signature/);
  assert.ok(!fs.existsSync(updater.extensionDir(root)));
});

for (const [location, expected, requests] of [
  ['http://github.com/asset', /download origin/, 1],
  ['https://example.invalid/asset', /download origin/, 1]
]) {
  test('reject installer redirect to ' + location, async t => {
    let calls = 0;
    t.mock.method(https, 'get', (_url, _options, cb) => {
      calls++;
      cb({ statusCode: 302, headers: { location }, resume() {} });
      return Object.assign(new EventEmitter(), { setTimeout() {} });
    });
    await assert.rejects(injector.httpGet('https://github.com/start'), expected);
    assert.equal(calls, requests);
  });
}

function mockRedirectChain(t, redirects) {
  const urls = Array.from({ length: redirects + 1 }, (_, i) => 'https://github.com/hop-' + i);
  const visited = [];
  t.mock.method(https, 'get', (url, _options, respond) => {
    const index = urls.indexOf(url.href);
    assert.notEqual(index, -1, 'unexpected URL: ' + url.href);
    visited.push(url.href);
    if (index < redirects) {
      respond({ statusCode: 302, headers: { location: urls[index + 1] }, resume() {} });
    } else {
      const response = Readable.from(['release payload']);
      response.statusCode = 200;
      respond(response);
    }
    return Object.assign(new EventEmitter(), { setTimeout() {} });
  });
  return { urls, visited };
}

test('five allowed HTTPS redirects reach the payload', async t => {
  const { urls, visited } = mockRedirectChain(t, 5);
  assert.equal(await injector.httpGet(urls[0]), 'release payload');
  assert.deepEqual(visited, urls);
});

test('five allowed HTTPS redirects are followed and the sixth is rejected', async t => {
  const { urls, visited } = mockRedirectChain(t, 6);
  await assert.rejects(injector.httpGet(urls[0]), /Too many redirects/);
  assert.deepEqual(visited, urls.slice(0, 6));
});

test('reject ZIP entries outside the extraction directory', t => {
  const root = tempDir(t);
  const zip = path.join(root, 'sample.zip');
  for (const name of ['../../evil.js', '/absolute.js', 'C:/absolute.js']) {
    writeZip([{ name, data: 'fixture' }], zip);
    assert.throws(() => updater.extractZipBuffer(fs.readFileSync(zip), root), /Unsafe ZIP path/);
  }
});

test('discard an unsigned MSIX or one from another publisher', t => {
  const file = path.join(tempDir(t), 'fixture.msix');
  for (const [status, publisher] of [['NotSigned', 'Anthropic'], ['Valid', 'Example Corp']]) {
    fs.writeFileSync(file, 'fixture');
    assert.throws(() => injector.verifyWindowsPublisher(file, () => JSON.stringify({ status, publisher })), /discarded/i);
    assert.equal(fs.existsSync(file), false);
  }
});

test('Windows download stops before install for unsigned or wrong-publisher packages', async t => {
  const root = tempDir(t);
  const cache = path.join(root, 'downloads');
  const file = path.join(cache, 'Claude-1.2-x64.msix');
  const fixture = path.join(root, 'test.zip');
  writeZip([{ name: 'fixture.bin', data: crypto.randomBytes(2048) }], fixture);
  fs.mkdirSync(cache);
  t.mock.method(os, 'platform', () => 'win32');
  t.mock.method(os, 'arch', () => 'x64');
  t.mock.method(updater, 'ccuRoot', () => root);
  let downloaded = 0;
  t.mock.method(https, 'get', (url, _options, callback) => {
    if (new URL(url).hostname === 'claude.ai') {
      callback({ resume() {}, headers: { location: 'https://downloads.claude.ai/1.2/Claude-x64.msix' } });
    } else {
      downloaded++;
      const response = fs.createReadStream(fixture);
      Object.assign(response, { statusCode: 200, headers: {} });
      callback(response);
    }
    return Object.assign(new EventEmitter(), { setTimeout() {} });
  });

  let verdict;
  const inspected = [];
  t.mock.method(require('node:child_process'), 'execFileSync', (command, args, options) => {
    assert.equal(command, 'powershell.exe');
    if (options.env.CCU_CACHE === cache) return ''; // Windows cache ACL setup
    assert.match(args.at(-1), /Get-AuthenticodeSignature/);
    inspected.push(options.env.CCU_MSIX);
    return JSON.stringify(verdict);
  });
  // The installer captures execFileSync at module load. Load a fresh instance with the mock.
  const id = require.resolve('../desktop-injector.js');
  const previous = require.cache[id];
  delete require.cache[id];
  t.after(() => { require.cache[id] = previous; });
  const windowsInstaller = require(id);
  verdict = { status: 'NotSigned', publisher: 'Anthropic' };
  await assert.rejects(windowsInstaller.downloadClaude(), /signature verification/);
  assert.equal(downloaded, 1);
  assert.equal(fs.existsSync(file), false);

  fs.copyFileSync(fixture, file);
  verdict = { status: 'Valid', publisher: 'Example Corp' };
  await assert.rejects(windowsInstaller.downloadClaude(), /signature verification/);
  assert.equal(downloaded, 1);
  assert.deepEqual(inspected, [file, file]);
  assert.equal(fs.existsSync(file), false);
});

test('diagnostics remove private URL, header and conversation values', () => {
  const id = '00000000-0000-4000-8000-000000000000';
  const input = ['/api/organizations/' + id + '?token=abc', 'Bearer xyz', 'Cookie: session=private',
    'example@example.invalid', { message: 'private message', reply: 'private reply' }];
  assert.deepEqual(redact(input), ['/api/organizations/[redacted]', ...Array(4).fill('[redacted]')]);
});

test('uninstall cancellation preserves every listed target', async t => {
  t.mock.method(console, 'log', () => {});
  const removed = [];
  const prompt = new EventEmitter();
  prompt.question = (_question, callback) => callback('no');
  prompt.close = () => prompt.emit('close');
  t.mock.method(require('node:readline'), 'createInterface', () => prompt);
  await injector.cmdDelete({ locate: () => ({ platform: 'darwin', appPath: 'fixture.app' }),
    patched: () => true, remove: target => removed.push(target) });
  assert.deepEqual(removed, []);
});

test('uninstall restores official Claude before removing anything', async t => {
  t.mock.method(console, 'log', () => {});
  const removed = [];
  const options = { locate: () => ({ platform: 'darwin', appPath: 'fixture.app' }),
    patched: () => true, ask: async () => true, remove: target => removed.push(target) };
  await assert.rejects(injector.cmdDelete({ ...options, restore: async () => { throw new Error('offline'); } }), /offline/);
  assert.deepEqual(removed, []);
  const restored = [];
  await injector.cmdDelete({ ...options, restore: async appPath => restored.push(appPath) });
  assert.deepEqual(restored, ['fixture.app']);
  // The app is swapped by restore; only the tracker folder is deleted.
  assert.deepEqual(removed, [updater.ccuRoot()]);
});

test('both manifests limit web resources to Claude', () => {
  for (const manifest of [require('../manifest.json'), require('../manifest_electron.json')]) {
    for (const resource of manifest.web_accessible_resources) assert.deepEqual(resource.matches, ['https://claude.ai/*']);
  }
});

test('tracked files exclude local home paths, logs and launcher binaries', () => {
  const tracked = execFileSync('git', ['ls-files', '-z'], { encoding: 'utf8' }).split('\0').filter(Boolean);
  assert.ok(tracked.length);
  const prefix = Buffer.from('/' + 'Users/');
  const staged = spawnSync('git', ['grep', '--cached', '--text', '-l', '-F', '-e', prefix.toString()], { encoding: 'utf8' });
  assert.equal(staged.status, 1, staged.stdout || staged.stderr); // git grep returns 1 for no matches
  for (const file of tracked) {
    assert.doesNotMatch(file, /(?:\.exe$|\.app(?:\/|$)|\.log$)/i);
    assert.ok(!fs.readFileSync(file).includes(prefix), file);
  }
});
