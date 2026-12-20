'use strict';

// Self-heal runner: lockfile management, rotating logger (~200KB), and the
// non-interactive heal decision engine with fully injectable side effects.

const defaultFs = require('fs');
const path = require('path');
const os = require('os');
const { spawnSync: defaultSpawnSync } = require('child_process');
const { PATCH_VERSION, checkPatch, resolveClaudeInstall } = require('./check.js');

const NOTIFY_TITLE = 'Claude Count Usage';
const NOTIFY_RESTORED = 'Usage counter restored after a Claude update';
const NOTIFY_FAILED = 'Usage counter could not be restored; Claude was left unchanged';

function escapeAppleScriptString(str) {
  return String(str || '')
    .replace(/\\/g, '\\\\')
    .replace(/"/g, '\\"')
    .replace(/[\r\n]+/g, ' ');
}

function notify(title, message, { platform = os.platform(), run = defaultSpawnSync } = {}) {
  if (platform !== 'darwin') return false;
  const safeTitle = escapeAppleScriptString(title);
  const safeMessage = escapeAppleScriptString(message);
  try {
    const res = run('osascript', ['-e', `display notification "${safeMessage}" with title "${safeTitle}"`], {
      stdio: 'ignore',
    });
    return res ? res.status === 0 : true;
  } catch {
    return false;
  }
}

const LOCK_STALE_MS = 10 * 60 * 1000;
const LOG_MAX_BYTES = 200 * 1024;
const EXIT_OK = 0;
const EXIT_ERROR = 1;
const EXIT_RETRY_LATER = 75;

function createHealLogger({ logPath, maxBytes = LOG_MAX_BYTES, fsImpl = defaultFs, now = () => Date.now() } = {}) {
  return function log(level, message) {
    const line = `${new Date(now()).toISOString()} [${level}] ${message}\n`;
    if (!logPath) return line;
    try {
      fsImpl.mkdirSync(path.dirname(logPath), { recursive: true });
      let currentSize = 0;
      if (fsImpl.existsSync(logPath)) {
        try { currentSize = Number(fsImpl.statSync(logPath).size) || 0; } catch {}
      }
      if (currentSize + Buffer.byteLength(line, 'utf8') > maxBytes) {
        const rotated = `${logPath}.1`;
        try { fsImpl.rmSync(rotated, { force: true }); } catch {}
        fsImpl.renameSync(logPath, rotated);
      }
      fsImpl.appendFileSync(logPath, line, 'utf8');
    } catch {}
    return line;
  };
}

function acquireHealLock({ lockPath, staleMs = LOCK_STALE_MS, fsImpl = defaultFs, now = () => Date.now() } = {}) {
  if (!lockPath) return { acquired: true, release() {} };
  fsImpl.mkdirSync(path.dirname(lockPath), { recursive: true });

  const tryCreate = () => {
    const fd = fsImpl.openSync(lockPath, 'wx');
    try {
      fsImpl.writeSync(fd, JSON.stringify({ pid: process.pid, createdAt: new Date(now()).toISOString() }));
    } finally {
      fsImpl.closeSync(fd);
    }
  };

  try {
    tryCreate();
  } catch (err) {
    if (err?.code !== 'EEXIST') throw err;
    let age = 0;
    try {
      const stat = fsImpl.statSync(lockPath);
      const mtimeMs = Number.isFinite(Number(stat.mtimeMs)) ? Number(stat.mtimeMs) : now();
      age = now() - mtimeMs;
    } catch {
      age = staleMs;
    }
    if (age < staleMs) {
      return { acquired: false, ageMs: age };
    }
    try { fsImpl.rmSync(lockPath, { force: true }); } catch {}
    try {
      tryCreate();
    } catch {
      return { acquired: false, ageMs: 0 };
    }
  }

  let released = false;
  return {
    acquired: true,
    release() {
      if (released) return;
      released = true;
      try { fsImpl.rmSync(lockPath, { force: true }); } catch {}
    },
  };
}

function deriveAppPathFromAsar(asarPath) {
  const dir = path.dirname(asarPath);
  if (path.basename(dir).toLowerCase() === 'resources') {
    const parent = path.dirname(dir);
    if (path.basename(parent).toLowerCase() === 'contents') return path.dirname(parent);
    if (/^app-/i.test(path.basename(parent))) return path.dirname(parent);
    return parent;
  }
  return dir;
}

function classifyInstallKind(install) {
  if (!install) return 'other';
  if (install.protected) return 'msix';
  if (install.portable) return 'portable';
  const versionBase = install.versionDir ? path.win32.basename(install.versionDir) : '';
  const asarParent = install.asarPath ? path.win32.basename(path.win32.dirname(path.win32.dirname(install.asarPath))) : '';
  if (/^app-/i.test(versionBase) || /^app-/i.test(asarParent) || (install.version && String(install.platform || '').toLowerCase() === 'win32')) {
    return 'squirrel';
  }
  return 'other';
}

function resolveInstallForHeal({
  platform = os.platform(),
  resolveFn = resolveClaudeInstall,
  fallbackLocateFn = null,
  fsImpl = defaultFs,
} = {}) {
  const resolved = resolveFn ? resolveFn(platform, { fs: fsImpl }) : null;
  if (platform === 'win32') {
    if (resolved && resolved.asarPath && classifyInstallKind(resolved) === 'squirrel') {
      return { install: resolved, strategy: 'resolveClaudeInstall', kind: 'squirrel' };
    }
    const fallback = fallbackLocateFn ? fallbackLocateFn() : null;
    if (fallback && fallback.asarPath) {
      return { install: fallback, strategy: 'locateClaude', kind: classifyInstallKind(fallback) };
    }
    if (resolved && resolved.asarPath) {
      return { install: resolved, strategy: 'resolveClaudeInstall', kind: classifyInstallKind(resolved) };
    }
    return null;
  }

  if (resolved && resolved.asarPath) {
    return { install: resolved, strategy: 'resolveClaudeInstall', kind: classifyInstallKind(resolved) };
  }
  const fallback = fallbackLocateFn ? fallbackLocateFn() : null;
  if (fallback && fallback.asarPath) {
    return { install: fallback, strategy: 'locateClaude', kind: classifyInstallKind(fallback) };
  }
  return null;
}

async function runHeal({
  root,
  asarPath = null,
  dryRun = false,
  expectedPatchVersion = PATCH_VERSION,
  platform = os.platform(),
  locate = null,
  resolveInstall = null,
  fallbackLocate = null,
  isClaudeRunning = () => false,
  installFn = async () => { throw new Error('installFn not provided'); },
  now = () => Date.now(),
  fs: fsImpl = defaultFs,
  logger = null,
  stdout = (line) => console.log(line),
} = {}) {
  const logPath = root ? path.join(root, 'logs', 'heal.log') : null;
  const lockPath = root ? path.join(root, 'heal.lock') : null;
  const writeLog = logger || (dryRun ? (() => {}) : createHealLogger({ logPath, fsImpl, now }));
  const emit = (level, msg) => {
    writeLog(level, msg);
    if (dryRun) stdout(msg);
  };

  let lock = { acquired: true, release() {} };
  if (!dryRun && lockPath) {
    try {
      lock = acquireHealLock({ lockPath, fsImpl, now });
    } catch (err) {
      writeLog('error', `Failed to acquire heal lock: ${err.message || err}`);
      return { exitCode: EXIT_ERROR, action: 'lock-error', state: 'error', install: null };
    }
    if (!lock.acquired) {
      writeLog('info', `Heal skipped: lock is held (age=${Math.round((lock.ageMs || 0) / 1000)}s)`);
      return { exitCode: EXIT_OK, action: 'locked', state: 'locked', install: null };
    }
  }

  try {
    let resolvedInfo = null;
    if (asarPath) {
      const explicitInstall = { appPath: deriveAppPathFromAsar(asarPath), asarPath, platform };
      resolvedInfo = { install: explicitInstall, strategy: 'explicit', kind: classifyInstallKind(explicitInstall) };
    } else if (locate && !fallbackLocate && !resolveInstall) {
      const found = locate();
      if (found && found.asarPath) {
        resolvedInfo = { install: found, strategy: 'locate', kind: classifyInstallKind(found) };
      }
    } else {
      resolvedInfo = resolveInstallForHeal({
        platform,
        resolveFn: resolveInstall || resolveClaudeInstall,
        fallbackLocateFn: fallbackLocate || locate,
        fsImpl,
      });
    }

    if (!resolvedInfo || !resolvedInfo.install || !resolvedInfo.install.asarPath) {
      emit('error', 'Claude Desktop installation not found.');
      return { exitCode: EXIT_ERROR, action: 'missing-install', state: 'missing', install: null };
    }

    const { install, strategy, kind } = resolvedInfo;
    writeLog('info', `Resolved install via ${strategy} (kind=${kind}): ${install.asarPath}`);
    if (kind === 'portable' || kind === 'msix') {
      writeLog('info', `Install kind ${kind} does not auto-update, so heal only repairs an unpatched state.`);
    }

    const check = checkPatch({ asarPath: install.asarPath, expectedPatchVersion, fsImpl });
    if (dryRun) {
      let plannedAction = 'none';
      if (check.state === 'patched') plannedAction = 'no-op (already patched)';
      else if (check.state === 'unpatched' || check.state === 'stale') {
        plannedAction = isClaudeRunning({ healMode: true, logger: writeLog }) ? 'defer (Claude is running, would exit 75)' : 'patch Claude Desktop';
      } else {
        plannedAction = `abort (${check.state})`;
      }
      stdout(`state: ${check.state}`);
      stdout(`install: ${install.asarPath}`);
      stdout(`strategy: ${strategy}`);
      stdout(`kind: ${kind}`);
      stdout(`action: ${plannedAction}`);
      stdout(`details: ${check.details}`);
      const exitCode = (check.state === 'missing' || check.state === 'error') ? EXIT_ERROR : EXIT_OK;
      return { exitCode, action: 'dry-run', plannedAction, state: check.state, details: check.details, install, strategy, kind };
    }

    if (check.state === 'patched') {
      writeLog('info', `Already patched (${install.asarPath}): ${check.details}`);
      return { exitCode: EXIT_OK, action: 'noop', state: 'patched', details: check.details, install, strategy, kind };
    }

    if (check.state === 'missing' || check.state === 'error') {
      writeLog('error', `Cannot heal (${check.state}) at ${install.asarPath}: ${check.details}`);
      return { exitCode: EXIT_ERROR, action: 'error', state: check.state, details: check.details, install, strategy, kind };
    }

    // state is 'unpatched' or 'stale'
    if (isClaudeRunning({ healMode: true, logger: writeLog })) {
      writeLog('info', `Deferred heal (${check.state}) at ${install.asarPath}: Claude is running`);
      return { exitCode: EXIT_RETRY_LATER, action: 'deferred', state: check.state, details: check.details, install, strategy, kind };
    }

    writeLog('info', `Healing (${check.state}) at ${install.asarPath}: ${check.details}`);
    try {
      await installFn(install);
    } catch (err) {
      if (err && err.exitCode === EXIT_RETRY_LATER) {
        writeLog('info', `Deferred heal (${check.state}) at ${install.asarPath}: ${err.message || 'Claude is running'}`);
        return { exitCode: EXIT_RETRY_LATER, action: 'deferred', state: check.state, details: err.message || 'Claude is running', install, strategy, kind };
      }
      writeLog('error', `Heal failed during install at ${install.asarPath}: ${err.message || err}`);
      return { exitCode: EXIT_ERROR, action: 'install-failed', state: check.state, error: err.message || String(err), install, strategy, kind };
    }

    const after = checkPatch({ asarPath: install.asarPath, expectedPatchVersion, fsImpl });
    if (after.state === 'patched') {
      writeLog('info', `Heal succeeded at ${install.asarPath}: ${after.details}`);
      return { exitCode: EXIT_OK, action: 'healed', state: after.state, details: after.details, install, strategy, kind };
    }

    writeLog('error', `Heal verification failed (${after.state}) at ${install.asarPath}: ${after.details}`);
    return { exitCode: EXIT_ERROR, action: 'verify-failed', state: after.state, details: after.details, install, strategy, kind };
  } finally {
    lock.release();
  }
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    LOCK_STALE_MS,
    LOG_MAX_BYTES,
    EXIT_OK,
    EXIT_ERROR,
    EXIT_RETRY_LATER,
    NOTIFY_TITLE,
    NOTIFY_RESTORED,
    NOTIFY_FAILED,
    notify,
    createHealLogger,
    acquireHealLock,
    deriveAppPathFromAsar,
    classifyInstallKind,
    resolveInstallForHeal,
    runHeal,
  };
}
