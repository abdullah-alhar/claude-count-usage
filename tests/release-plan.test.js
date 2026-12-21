'use strict';

const assert = require('node:assert/strict');
const { plan } = require('../scripts/release-plan.js');

const main = 'refs/heads/main';
const versions = ['2.0.10', '2.0.10', '2.0.10'];
const previous = { tag_name: 'v2.0.9' };
const current = { tag_name: 'v2.0.10' };
assert.equal(plan(versions, main, []), current.tag_name);
assert.equal(plan(versions, main, [previous, { ...current, draft: true }]), current.tag_name);
assert.equal(plan(versions, 'refs/tags/v2.0.10', [previous]), current.tag_name);
assert.equal(plan(versions, main, [current]), null);
assert.equal(plan(versions, main, [previous, { tag_name: 'v2.1.0' }]), null);
assert.throws(() => plan(versions, 'refs/tags/v2.0.9', []), /mismatched/);
assert.throws(() => plan(['2.0.10', '2.0.9'], main, []), /synchronize/);
assert.throws(() => plan(['2.0.10-beta'], main, []), /stable/);

// The publish step compares stdout directly with the tag from the plan job.
const { execFileSync } = require('node:child_process');
const tag = 'v' + require('../manifest_electron.json').version;
function run(releases) {
  return execFileSync(process.execPath, [require.resolve('../scripts/release-plan.js')], {
    input: JSON.stringify(releases), env: { ...process.env, GITHUB_REF: main }, encoding: 'utf8'
  }).trim();
}
assert.equal(run([[]]), tag);
assert.equal(run([[], [{ tag_name: tag }]]), '');
