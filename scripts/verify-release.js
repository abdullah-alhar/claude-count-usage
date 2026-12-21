#!/usr/bin/env node
'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const updater = require('../ccu-update.js');

const RELEASE_BASE = 'https://github.com/abdullah-alhar/claude-count-usage/releases';

function verifyUploadedAssets(uploaded, tag, assets) {
  assert.equal(uploaded.tag_name, tag);
  const releasePage = RELEASE_BASE + '/tag/';
  const draftTag = uploaded.draft === true && uploaded.html_url?.startsWith(releasePage)
    ? uploaded.html_url.slice(releasePage.length)
    : null;
  const downloadTag = /^untagged-[0-9a-f]+$/.test(draftTag) ? draftTag : tag;

  for (const expected of assets) {
    const actual = uploaded.assets.find(asset => asset.name === expected.name);
    assert.ok(actual, 'Missing uploaded asset ' + expected.name);
    assert.equal(actual.size, expected.size, expected.name + ' size');
    assert.equal(actual.digest, expected.digest, expected.name + ' digest');
    assert.equal(actual.browser_download_url, `${RELEASE_BASE}/download/${downloadTag}/${expected.name}`,
      expected.name + ' browser_download_url');
  }
}

async function main() {
  const dist = path.resolve(process.argv[2] || 'dist');
  const manifestPath = path.join(dist, 'latest.json');
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  const version = require('../manifest_electron.json').version;
  assert.equal(manifest.version, version);
  for (const file of ['../manifest.json', '../package.json']) assert.equal(require(file).version, version);

  const tag = 'v' + version;
  const binaries = ['ccu-darwin-arm64', 'ccu-darwin-amd64', 'ccu-windows-arm64.exe', 'ccu-windows-amd64.exe'];
  const native = ['darwin', 'windows'].flatMap(os => ['arm64', 'amd64'].map(arch => `ccu-native-${os}-${arch}.zip`));
  const assets = [];
  for (const [name, metadata] of [
    ['ccu-extension.zip', manifest.extension],
    ['Mac.installer.zip', manifest.installers.mac],
    ['windows.installer.zip', manifest.installers.windows],
    ['ccu-extension.zip.sig', null],
    ...['ccu-installer.zip', 'install.command', 'uninstall.command', 'install.bat', 'uninstall.bat'].map(name => [name, null]),
    ...binaries.map(name => [name, null]),
    ...native.map(name => [name, null]),
    ['ccu-native-checksums.txt', null],
    ['ccu-checksums.txt', null],
    ['ccu-licenses.txt', null],
    ['latest.json', null]
  ]) {
    const file = path.join(dist, name);
    const size = fs.statSync(file).size;
    const sha256 = await updater.sha256File(file);
    const url = `${RELEASE_BASE}/download/${tag}/${name}`;
    if (metadata) assert.deepEqual(metadata, { url, size, sha256, ...(name === 'ccu-extension.zip' ? { signatureUrl: url + '.sig' } : {}) });
    assets.push({ name, browser_download_url: url, size, digest: 'sha256:' + sha256 });
  }

  const notices = fs.readFileSync(path.join(dist, 'ccu-licenses.txt'), 'utf8');
  assert.ok(notices.startsWith(fs.readFileSync(path.join(__dirname, '..', 'LICENSE.md'), 'utf8')));
  assert.ok(notices.includes('The Go Authors.'));
  assert.ok(notices.includes('esbuild') && notices.includes('golang.org/x/sys'));
  for (const [names, file] of [[binaries, 'ccu-checksums.txt'], [native, 'ccu-native-checksums.txt']]) {
    const checksums = assets.filter(asset => names.includes(asset.name)).map(asset => {
      assert.ok(asset.size > 0, asset.name + ' is empty');
      return asset.digest.slice('sha256:'.length) + '  ' + asset.name + '\n';
    }).join('');
    assert.equal(fs.readFileSync(path.join(dist, file), 'utf8'), checksums);
  }

  const release = { tag_name: tag, html_url: `${RELEASE_BASE}/tag/${tag}`, assets };
  if (process.argv[3]) {
    const uploaded = JSON.parse(fs.readFileSync(process.argv[3], 'utf8'));
    verifyUploadedAssets(uploaded, tag, assets);
  }

  const { buildUpdateStatus } = await import('../bg-components/update-check.js');
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'ccu-verify-release-'));
  try {
    for (const platform of ['mac', 'windows']) {
      const status = buildUpdateStatus(release, '0.0.0', platform, Date.now());
      assert.ok(status.updateAvailable);
      assert.deepEqual(status.extension, manifest.extension);
      assert.equal(status.downloadUrl, manifest.installers[platform].url);
    }
    const result = await updater.applyUpdateZip({
      zipPath: path.join(dist, 'ccu-extension.zip'), root: work, sha256: manifest.extension.sha256, version
    });
    assert.equal(result.version, version);
    assert.equal(updater.readExtensionVersion(updater.extensionDir(work)), version);
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
  console.log('Verified release metadata, asset hashes and automatic installation of ' + version);
}

if (require.main === module) {
  main().catch(error => {
    console.error(error);
    process.exitCode = 1;
  });
}

module.exports = { verifyUploadedAssets };
