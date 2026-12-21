'use strict';

const fs = require('node:fs');
const assert = require('node:assert/strict');

const stable = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;

function plan(versions, ref, releases) {
  const version = versions[0];
  assert.ok(stable.test(version), 'Expected stable x.y.z version');
  assert.ok(versions.every(v => v === version), 'Run npm run set-version to synchronize versions');
  const tag = 'v' + version;
  assert.ok(ref === 'refs/heads/main' || ref === 'refs/tags/' + tag, 'Unexpected branch or mismatched tag');
  for (const release of releases) {
    if (release.draft) continue;
    if (release.tag_name === tag) return null;
    if (release.prerelease || !release.tag_name.startsWith('v')) continue;
    const previous = release.tag_name.slice(1);
    if (!stable.test(previous)) continue;
    const parts = previous.split('.');
    for (const [i, part] of version.split('.').entries()) {
      if (part === parts[i]) continue;
      if (BigInt(part) < BigInt(parts[i])) return null;
      break;
    }
  }
  return tag;
}

if (require.main === module) {
  const versions = ['manifest_electron.json', 'manifest.json', 'package.json'].map(file => require('../' + file).version);
  const releases = JSON.parse(fs.readFileSync(0, 'utf8')).flat();
  const tag = plan(versions, process.env.GITHUB_REF, releases);
  console.log(tag || '');
}

module.exports = { plan };
