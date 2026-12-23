const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const yml = fs.readFileSync(path.join(__dirname, '..', '.github', 'workflows', 'ci.yml'), 'utf8')
  .replace(/\r\n/g, '\n');
const step = yml.split('- name: Go test and vet')[1];

test('Go step exists', () => assert.ok(step));
test('uses bash, so Windows does not use PowerShell', () => assert.match(step, /shell: bash/));
test('never runs tests built for another platform', () =>
  assert.doesNotMatch(step, /GOOS=.*go test/));
test('still runs the native tests', () => assert.match(step, /go test -count=1 /));
test('vets every platform', () => {
  for (const t of ['darwin/amd64', 'darwin/arm64', 'windows/amd64', 'windows/arm64', 'linux/amd64']) {
    assert.ok(step.includes(t), t);
  }
});

test('downloads all Go modules before going offline', () => {
  const download = step.indexOf('go mod download');
  assert.ok(download !== -1, 'go mod download is missing');
  assert.ok(download < step.indexOf('go test'), 'download must come first');
  assert.match(step, /GOPROXY=https:\S+ go mod download/);
});

const release = fs.readFileSync(path.join(__dirname, '..', '.github', 'workflows', 'release.yml'), 'utf8')
  .replace(/\r\n/g, '\n');
const { spawnSync } = require('node:child_process');

test('CI does not wait for a Mac, and publishing does not run on one', () => {
  assert.match(yml, /inputs\.os \|\| '\["ubuntu-latest", "windows-latest"\]'/);
  assert.doesNotMatch(release, /runs-on: macos/);
});

test('release uses a Mac that passed, and stops if Mac tests failed or no Mac was free',
  { skip: process.platform === 'win32' }, t => {
    const block = release.split('- name: Choose a Mac that passed')[1].split('run: |\n')[1].split('\n\n')[0];
    const dir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'ccu-mac-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const choose = jobs => {
      fs.writeFileSync(path.join(dir, 'gh'), `#!/bin/sh\ncat <<'X'\n${jobs.join('\n')}\nX\n`, { mode: 0o755 });
      const output = path.join(dir, 'output');
      fs.writeFileSync(output, '');
      // Same flags as GitHub. Without them macOS bash can load ~/.bashrc, which may put the real gh first.
      const { status } = spawnSync('bash', ['--noprofile', '--norc', '-eo', 'pipefail', '-c', block],
        { env: { PATH: `${dir}:/usr/bin:/bin`, GITHUB_OUTPUT: output }, encoding: 'utf8' });
      return [status, fs.readFileSync(output, 'utf8').trim()];
    };
    const intel = 'mac / Tests (macos-15-intel)', arm = 'mac / Tests (macos-15)';
    assert.deepEqual(choose([`success 0 ${intel}`, `success 0 ${arm}`]), [0, 'os=macos-15-intel']);
    assert.deepEqual(choose([`cancelled 0 ${intel}`, `success 0 ${arm}`]), [0, 'os=macos-15']);
    assert.deepEqual(choose([`failure 1 ${intel}`, `success 0 ${arm}`]), [1, '']);
    assert.deepEqual(choose([`cancelled 0 ${intel}`, `cancelled 0 ${arm}`]), [1, '']);
  });
