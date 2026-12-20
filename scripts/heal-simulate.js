#!/usr/bin/env node
'use strict';

// Safe macOS-only simulation for desktop-injector.js --heal.
// Operates strictly on temporary copies of /Applications/Claude.app and never
// modifies the real Claude.app, Service Worker caches, LaunchAgents, or runtime dir.

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync, spawnSync } = require('child_process');

const updater = require('../ccu-update.js');
const { PATCH_VERSION, checkPatch } = require('../heal/check.js');
const { NOTIFY_FAILED } = require('../heal/runner.js');
const { computeAsarHeaderHash } = require('../desktop-injector.js');

const REAL_APP_PATH = '/Applications/Claude.app';
const ASAR_REL = path.join('Contents', 'Resources', 'app.asar');
const PLIST_REL = path.join('Contents', 'Info.plist');
const INJECTOR_PATH = path.join(__dirname, '..', 'desktop-injector.js');

function parseArgs(argv) {
  let originalPath = null;
  let keep = false;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--original' && argv[i + 1]) {
      originalPath = path.resolve(argv[++i]);
    } else if (arg === '--keep') {
      keep = true;
    }
  }
  return { originalPath, keep };
}

function readPlistAsarHash(appPath) {
  const plistPath = path.join(appPath, PLIST_REL);
  const res = spawnSync('/usr/libexec/PlistBuddy', [
    '-c',
    'Print :ElectronAsarIntegrity:Resources/app.asar:hash',
    plistPath,
  ], { encoding: 'utf8' });
  if (res.status !== 0) return null;
  return (res.stdout || '').trim() || null;
}

function setPlistAsarHash(appPath, headerHash) {
  const plistPath = path.join(appPath, PLIST_REL);
  const setRes = spawnSync('/usr/libexec/PlistBuddy', [
    '-c',
    `Set :ElectronAsarIntegrity:Resources/app.asar:hash ${headerHash}`,
    '-c',
    'Save',
    plistPath,
  ], { encoding: 'utf8' });
  if (setRes.status === 0) return;
  execFileSync('/usr/libexec/PlistBuddy', [
    '-c',
    `Add :ElectronAsarIntegrity:Resources/app.asar:hash string ${headerHash}`,
    '-c',
    'Save',
    plistPath,
  ], { encoding: 'utf8' });
}

function simulateUpdateOnCopy(copyAppPath, originalAsarPath) {
  const destAsar = path.join(copyAppPath, ASAR_REL);
  fs.copyFileSync(originalAsarPath, destAsar);
  const origHeaderHash = computeAsarHeaderHash(destAsar);
  setPlistAsarHash(copyAppPath, origHeaderHash);
  return origHeaderHash;
}

function isCopyProcessRunning(copyAppPath) {
  const res = spawnSync('pgrep', ['-f', `${copyAppPath}/Contents`], { stdio: 'ignore' });
  return res.status === 0;
}

function runHealAgainstCopy({ copyAppPath, runtimeDir, extraEnv = {} }) {
  return spawnSync(process.execPath, [INJECTOR_PATH, '--heal', '--app-path', copyAppPath], {
    encoding: 'utf8',
    env: {
      ...process.env,
      CCU_RUNTIME_DIR: runtimeDir,
      CCU_ASSUME_NOT_RUNNING: '1',
      ...extraEnv,
    },
  });
}

function printSummaryTable(results) {
  console.log('\n=== Heal Simulation Summary ===');
  const stepWidth = 34;
  const header = `${'Step'.padEnd(stepWidth)} | Result | Details`;
  console.log(header);
  console.log('-'.repeat(header.length + 12));
  for (const row of results) {
    const status = row.ok ? 'PASS  ' : 'FAIL  ';
    console.log(`${row.step.padEnd(stepWidth)} | ${status} | ${row.detail}`);
  }
}

function main() {
  if (process.platform !== 'darwin') {
    console.log('heal-simulate.js is macOS-only; skipping on ' + process.platform + '.');
    process.exit(0);
  }

  const { originalPath, keep } = parseArgs(process.argv.slice(2));
  const defaultOriginal = path.join(updater.ccuRoot(), 'backup', 'app.asar.original');
  const originalAsarPath = originalPath || defaultOriginal;

  if (!fs.existsSync(REAL_APP_PATH)) {
    console.error(`Real Claude.app not found at ${REAL_APP_PATH}`);
    process.exit(1);
  }
  if (!fs.existsSync(originalAsarPath)) {
    console.error(`Original ASAR backup not found at ${originalAsarPath}. Pass --original <path>.`);
    process.exit(1);
  }

  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ccu-heal-sim-'));
  const results = [];
  const record = (step, ok, detail) => {
    results.push({ step, ok, detail });
    console.log(`[${ok ? 'PASS' : 'FAIL'}] ${step}: ${detail}`);
  };

  let realBeforeHeader = null;
  let realBeforePlist = null;
  const copy1Dir = path.join(workDir, 'normal');
  const copy1App = path.join(copy1Dir, 'Claude.app');
  const runtime1Dir = path.join(workDir, 'runtime-normal');
  const copy2Dir = path.join(workDir, 'rollback');
  const copy2App = path.join(copy2Dir, 'Claude.app');
  const runtime2Dir = path.join(workDir, 'runtime-rollback');

  try {
    // Step 1: Copy real app and record real hashes.
    console.log(`\nStep 1: Creating temp work dir ${workDir} and copying ${REAL_APP_PATH}...`);
    fs.mkdirSync(copy1Dir, { recursive: true });
    fs.mkdirSync(runtime1Dir, { recursive: true });
    realBeforeHeader = computeAsarHeaderHash(path.join(REAL_APP_PATH, ASAR_REL));
    realBeforePlist = readPlistAsarHash(REAL_APP_PATH);
    execFileSync('/bin/cp', ['-R', '-p', REAL_APP_PATH, copy1App]);
    const step1Ok = fs.existsSync(copy1App) && !!realBeforeHeader && !!realBeforePlist;
    record('1. Copy & snapshot real app', step1Ok, `realHeader=${(realBeforeHeader || 'missing').slice(0, 12)}..., realPlist=${(realBeforePlist || 'missing').slice(0, 12)}...`);

    // Step 2: Simulate an update on the first copy.
    console.log('\nStep 2: Simulating update on copy (restoring original app.asar & Info.plist hash)...');
    const origHeaderHash = simulateUpdateOnCopy(copy1App, originalAsarPath);
    const preCheck = checkPatch({ asarPath: path.join(copy1App, ASAR_REL), expectedPatchVersion: PATCH_VERSION });
    const step2Ok = preCheck.state === 'unpatched' && readPlistAsarHash(copy1App) === origHeaderHash;
    record('2. Simulate update on copy', step2Ok, `state=${preCheck.state}, origHeader=${origHeaderHash.slice(0, 12)}...`);

    // Step 3: Run heal against the first copy.
    console.log('\nStep 3: Running desktop-injector.js --heal --app-path on copy...');
    const healRes = runHealAgainstCopy({ copyAppPath: copy1App, runtimeDir: runtime1Dir });
    const step3Ok = healRes.status === 0;
    record('3. Run heal on copy', step3Ok, `exit=${healRes.status}`);
    if (!step3Ok && healRes.stderr) console.error(healRes.stderr.trim());

    // Step 4: Verify healed copy.
    console.log('\nStep 4: Verifying healed copy (marker, Info.plist hash, codesign, no launched process)...');
    const copy1Asar = path.join(copy1App, ASAR_REL);
    const postCheck = checkPatch({ asarPath: copy1Asar, expectedPatchVersion: PATCH_VERSION });
    const copy1ActualHeader = computeAsarHeaderHash(copy1Asar);
    const copy1Plist = readPlistAsarHash(copy1App);
    const csRes = spawnSync('codesign', ['--verify', '--deep', '--strict', copy1App], { encoding: 'utf8' });
    const launched = isCopyProcessRunning(copy1App);
    const step4Ok = postCheck.state === 'patched'
      && !!copy1Plist
      && copy1Plist.toLowerCase() === copy1ActualHeader.toLowerCase()
      && csRes.status === 0
      && !launched;
    record(
      '4. Verify healed copy',
      step4Ok,
      `marker=${postCheck.state}, plistMatchesHeader=${String(copy1Plist).toLowerCase() === copy1ActualHeader.toLowerCase()}, codesign=${csRes.status}, launched=${launched}`
    );

    // Step 5: Rollback scenario with forced codesign failure.
    console.log('\nStep 5: Running rollback scenario on fresh copy (CCU_FORCE_VERIFY_FAIL=codesign)...');
    fs.mkdirSync(copy2Dir, { recursive: true });
    fs.mkdirSync(runtime2Dir, { recursive: true });
    execFileSync('/bin/cp', ['-R', '-p', REAL_APP_PATH, copy2App]);
    const preRollbackHeader = simulateUpdateOnCopy(copy2App, originalAsarPath);
    const rollbackRes = runHealAgainstCopy({
      copyAppPath: copy2App,
      runtimeDir: runtime2Dir,
      extraEnv: { CCU_FORCE_VERIFY_FAIL: 'codesign' },
    });
    const postRollbackHeader = computeAsarHeaderHash(path.join(copy2App, ASAR_REL));
    const rollbackCheck = checkPatch({ asarPath: path.join(copy2App, ASAR_REL), expectedPatchVersion: PATCH_VERSION });
    const rollbackLogPath = path.join(runtime2Dir, 'logs', 'heal.log');
    const rollbackLog = fs.existsSync(rollbackLogPath) ? fs.readFileSync(rollbackLogPath, 'utf8') : '';
    const notifyLogged = rollbackLog.includes('[notify suppressed]') && rollbackLog.includes(NOTIFY_FAILED);
    const step5Ok = rollbackRes.status === 1
      && postRollbackHeader === preRollbackHeader
      && rollbackCheck.state === 'unpatched'
      && notifyLogged;
    record(
      '5. Rollback on verify failure',
      step5Ok,
      `exit=${rollbackRes.status}, restored=${postRollbackHeader === preRollbackHeader}, marker=${rollbackCheck.state}, notifyLogged=${notifyLogged}`
    );

    // Step 6: Verify the real app is unchanged.
    console.log('\nStep 6: Verifying REAL /Applications/Claude.app is unchanged...');
    const realAfterHeader = computeAsarHeaderHash(path.join(REAL_APP_PATH, ASAR_REL));
    const realAfterPlist = readPlistAsarHash(REAL_APP_PATH);
    const step6Ok = realAfterHeader === realBeforeHeader && realAfterPlist === realBeforePlist;
    record(
      '6. Real app unchanged',
      step6Ok,
      step6Ok
        ? 'header & Info.plist hashes match Step 1'
        : `MISMATCH header(${realBeforeHeader} != ${realAfterHeader}) plist(${realBeforePlist} != ${realAfterPlist})`
    );
    if (!step6Ok) {
      console.error('\nCRITICAL: REAL /Applications/Claude.app hash or Info.plist changed during simulation!');
    }
  } catch (err) {
    record('Unexpected error', false, err.message || String(err));
  } finally {
    printSummaryTable(results);
    if (keep) {
      console.log(`\nKeeping temp work dir: ${workDir}`);
    } else {
      try {
        fs.rmSync(workDir, { recursive: true, force: true });
        console.log('\nDeleted temp work dir.');
      } catch (err) {
        console.warn(`\nCould not remove temp work dir ${workDir}: ${err.message}`);
      }
    }
  }

  const allPassed = results.length === 6 && results.every(r => r.ok);
  process.exit(allPassed ? 0 : 1);
}

if (require.main === module) {
  main();
}

module.exports = { parseArgs };
