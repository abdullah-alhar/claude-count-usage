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

test('CI and Release never wait for Apple Silicon runners', () => {
  const release = fs.readFileSync(path.join(__dirname, '..', '.github', 'workflows', 'release.yml'), 'utf8');
  for (const text of [yml, release]) assert.doesNotMatch(text, /macos-(?!15-intel\b|arm64\.yml)/);
});
