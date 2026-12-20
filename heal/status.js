'use strict';

// Read-only self-heal status inspector and --with-heal --print-only preview builder.
// Every side effect (fs, exec, platform, homedir, uid, now) is injectable.

const defaultFs = require('fs');
const path = require('path');
const os = require('os');
const { spawnSync: defaultSpawnSync } = require('child_process');
const { PATCH_VERSION, checkPatch, resolveClaudeInstall } = require('./check.js');
const {
  LAUNCH_AGENT_LABEL,
  WIN_TASK_NAME,
  buildLaunchAgentPlist,
  buildSchtasksCommands,
  launchAgentPath,
} = require('./scheduler.js');

const HEAL_MODULE_FILES = ['check.js', 'runner.js', 'scheduler.js', 'status.js'];
const RUNTIME_EXTRA_FILES = ['desktop-injector.js', 'wrapper-runtime.js', 'ccu-update.js'];

const RUNTIME_FILES = [...RUNTIME_EXTRA_FILES, ...HEAL_MODULE_FILES.map(name => path.join('heal', name))];

function isFile(file, fsImpl) {
  try { return !!file && fsImpl.statSync(file).isFile(); } catch { return false; }
}

function unescapeXml(value) {
  return String(value || '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

function parsePlistXml(xml) {
  const text = String(xml || '');
  const readKeyRaw = (key) => {
    const re = new RegExp(`<key>\\s*${key}\\s*</key>\\s*([\\s\\S]*?)(?=<key>|</dict>)`);
    const m = text.match(re);
    return m ? m[1].trim() : null;
  };
  const readStrings = (raw) => {
    if (!raw) return [];
    const out = [];
    const re = /<string>([\s\S]*?)<\/string>/g;
    let m;
    while ((m = re.exec(raw))) out.push(unescapeXml(m[1]));
    return out;
  };
  const readBool = (key) => {
    const raw = readKeyRaw(key);
    if (!raw) return null;
    if (/<true\s*\/>/.test(raw)) return true;
    if (/<false\s*\/>/.test(raw)) return false;
    return null;
  };
  const readInteger = (key) => {
    const raw = readKeyRaw(key);
    if (!raw) return null;
    const m = raw.match(/<integer>\s*(-?\d+)\s*<\/integer>/);
    return m ? Number.parseInt(m[1], 10) : null;
  };

  return {
    programArguments: readStrings(readKeyRaw('ProgramArguments')),
    runAtLoad: readBool('RunAtLoad'),
    startInterval: readInteger('StartInterval'),
    throttleInterval: readInteger('ThrottleInterval'),
    watchPaths: readStrings(readKeyRaw('WatchPaths')),
    standardOutPath: readStrings(readKeyRaw('StandardOutPath'))[0] || null,
    standardErrorPath: readStrings(readKeyRaw('StandardErrorPath'))[0] || null,
  };
}

function defaultCcuRoot(platform = os.platform(), homedir = os.homedir(), env = process.env) {
  if (platform === 'darwin') return path.join(homedir, 'Library', 'Application Support', 'ClaudeCountUsage');
  if (platform === 'win32') return path.join(env.APPDATA || path.join(homedir, 'AppData', 'Roaming'), 'ClaudeCountUsage');
  return path.join(env.XDG_CONFIG_HOME || path.join(homedir, '.config'), 'ClaudeCountUsage');
}

function extractPatchVersion(source) {
  const m = String(source || '').match(/const\s+PATCH_VERSION\s*=\s*['"]([^'"]+)['"]/);
  return m ? m[1] : null;
}

function isExecutableFile(filePath, fsImpl = defaultFs) {
  if (!filePath) return { exists: false, executable: false };
  let exists = false;
  try {
    exists = fsImpl.existsSync(filePath);
  } catch {
    return { exists: false, executable: false };
  }
  if (!exists) return { exists: false, executable: false };
  try {
    const mode = fsImpl.constants?.X_OK ?? 1;
    fsImpl.accessSync(filePath, mode);
    return { exists: true, executable: true };
  } catch {
    return { exists: true, executable: false };
  }
}

function parseLastExitCode(lines) {
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i];
    const explicit = line.match(/\bexit(?:ed|Code)?\s*(?:=|with\s+status|:)?\s*(-?\d+)\b/i);
    if (explicit) return Number.parseInt(explicit[1], 10);
    if (/Deferred heal\b/i.test(line)) return 75;
    if (/Heal succeeded\b/i.test(line)) return 0;
    if (/Already patched\b/i.test(line)) return 0;
    if (/Heal (?:failed|verification failed)\b/i.test(line)) return 1;
  }
  return null;
}

function collectHealStatus({
  platform = os.platform(),
  homedir = os.homedir(),
  env = process.env,
  root = defaultCcuRoot(platform, homedir, env),
  uid = typeof process.getuid === 'function' ? process.getuid() : null,
  label = LAUNCH_AGENT_LABEL,
  expectedPatchVersion = PATCH_VERSION,
  fsImpl = defaultFs,
  execImpl = defaultSpawnSync,
  logLimit = 20,
  now = () => Date.now(),
  locate = () => resolveClaudeInstall(platform, { fs: fsImpl, homedir, env }),
  isClaudeRunning = () => false,
} = {}) {
  const install = locate();
  const asarPath = install?.asarPath || null;
  const patch = asarPath
    ? checkPatch({ asarPath, expectedPatchVersion, fsImpl })
    : { state: 'missing', details: 'Claude Desktop installation not found' };
  const claudeRunning = Boolean(isClaudeRunning({ healMode: true }));

  const runtimeRoot = path.join(root, 'heal-agent');
  const healDir = path.join(runtimeRoot, 'heal');
  let version = null;
  try { version = fsImpl.readFileSync(path.join(runtimeRoot, 'VERSION'), 'utf8').trim(); } catch {}
  const missingRuntimeFiles = [...RUNTIME_FILES, 'VERSION'].filter(name => !isFile(path.join(runtimeRoot, name), fsImpl));
  const healFiles = {};
  let installedPatchVersion = null;
  for (const name of HEAL_MODULE_FILES) {
    const full = path.join(healDir, name);
    const present = !missingRuntimeFiles.includes(path.join('heal', name));
    healFiles[name] = present;
    if (present && name === 'check.js') {
      try {
        installedPatchVersion = extractPatchVersion(fsImpl.readFileSync(full, 'utf8'));
      } catch {
        installedPatchVersion = null;
      }
    }
  }
  const allHealFilesPresent = HEAL_MODULE_FILES.every(name => healFiles[name]);
  const patchVersionMatches = installedPatchVersion !== null && installedPatchVersion === String(expectedPatchVersion);

  const lockPath = path.join(root, 'heal.lock');
  let lock = { present: false, path: lockPath, ageSeconds: null, stale: false };
  if (fsImpl.existsSync(lockPath)) {
    let ageMs = null;
    try {
      const stat = fsImpl.statSync(lockPath);
      if (Number.isFinite(Number(stat.mtimeMs))) ageMs = Math.max(0, now() - Number(stat.mtimeMs));
    } catch {}
    const ageSeconds = ageMs === null ? null : Math.round(ageMs / 1000);
    lock = {
      present: true,
      path: lockPath,
      ageSeconds,
      stale: ageMs !== null && ageMs >= 10 * 60 * 1000,
    };
  }

  const logPath = path.join(root, 'logs', 'heal.log');
  let logLines = [];
  let lastExitCode = null;
  if (fsImpl.existsSync(logPath)) {
    try {
      const content = fsImpl.readFileSync(logPath, 'utf8');
      const allLines = content.split(/\r?\n/).filter(Boolean);
      logLines = allLines.slice(-logLimit);
      lastExitCode = parseLastExitCode(allLines);
    } catch {}
  }

  let launchAgent = null;
  if (platform === 'darwin') {
    const plistPath = launchAgentPath(homedir, label);
    const plistExists = fsImpl.existsSync(plistPath);
    let parsed = null;
    let nodeInfo = { path: null, exists: false, executable: false };
    if (plistExists) {
      try {
        parsed = parsePlistXml(fsImpl.readFileSync(plistPath, 'utf8'));
        const nodePath = parsed.programArguments[0] || null;
        nodeInfo = { path: nodePath, ...isExecutableFile(nodePath, fsImpl) };
      } catch {}
    }

    let loaded = false;
    const launchTarget = uid !== null ? `gui/${uid}/${label}` : null;
    if (launchTarget) {
      try {
        const res = execImpl('launchctl', ['print', launchTarget], { encoding: 'utf8', stdio: 'ignore' });
        loaded = Boolean(res && res.status === 0);
      } catch {
        loaded = false;
      }
    }

    const scriptPath = parsed?.programArguments[1];
    let scriptInside = false;
    if (scriptPath && path.isAbsolute(scriptPath)) {
      try {
        const rel = path.relative(fsImpl.realpathSync(runtimeRoot), fsImpl.realpathSync(scriptPath));
        scriptInside = scriptPath.startsWith(runtimeRoot + path.sep) &&
          !!rel && !rel.startsWith('..') && !path.isAbsolute(rel);
      } catch {}
    }
    launchAgent = {
      scriptInside,
      label,
      plistPath,
      plistExists,
      loaded,
      runAtLoad: parsed ? parsed.runAtLoad : null,
      startInterval: parsed ? parsed.startInterval : null,
      watchPaths: parsed ? parsed.watchPaths : [],
      programArguments: parsed ? parsed.programArguments : [],
      scriptExists: isFile(parsed?.programArguments[1], fsImpl),
      standardOutPath: parsed ? parsed.standardOutPath : null,
      standardErrorPath: parsed ? parsed.standardErrorPath : null,
      node: nodeInfo,
    };
  }

  const logDupRisk = Boolean(
    launchAgent &&
    launchAgent.plistExists && launchAgent.scriptExists &&
    // Only static verification failures go to both notifyLogger and console.error.
    launchAgent.standardErrorPath === logPath &&
    launchAgent.programArguments.includes('--heal') &&
    !launchAgent.programArguments.includes('--dry-run')
  );

  return {
    platform,
    installPath: asarPath,
    patchState: patch.state,
    patchDetails: patch.details,
    claudeRunning,
    launchAgent,
    agentDir: runtimeRoot,
    agentDirExists: fsImpl.existsSync(runtimeRoot),
    version,
    versionMatches: version === String(expectedPatchVersion),
    missingRuntimeFiles,
    healFiles: {
      dir: healDir,
      files: healFiles,
      allPresent: allHealFilesPresent,
      installedPatchVersion,
      expectedPatchVersion: String(expectedPatchVersion),
      patchVersionMatches,
    },
    lock,
    log: {
      path: logPath,
      lines: logLines,
      lastExitCode,
      duplicateLinesPossible: logDupRisk,
    },
  };
}

function formatHealStatus(status) {
  const lines = [];
  lines.push('=== Self-Heal Status ===');
  lines.push(`Platform: ${status.platform}`);
  lines.push(`Install path: ${status.installPath || '(not found)'}`);
  lines.push(`Patch state: ${status.patchState} (${status.patchDetails})`);
  lines.push(`Claude running: ${status.claudeRunning ? 'yes' : 'no'}`);

  if (status.platform === 'darwin' && status.launchAgent) {
    const la = status.launchAgent;
    lines.push('');
    lines.push('LaunchAgent:');
    lines.push(`  Label: ${la.label}`);
    lines.push(`  Plist: ${la.plistExists ? 'exists' : 'not registered'} (${la.plistPath})`);
    lines.push(`  Loaded in launchctl: ${la.loaded ? 'yes' : 'no'}`);
    if (la.plistExists) {
      lines.push(`  RunAtLoad: ${la.runAtLoad === null ? 'unknown' : String(la.runAtLoad)}`);
      lines.push(`  StartInterval: ${la.startInterval === null ? 'unknown' : String(la.startInterval)}`);
      lines.push(`  WatchPaths: ${la.watchPaths.length ? la.watchPaths.join(', ') : '(none)'}`);
      lines.push(`  Node path: ${la.node.path || '(missing)'} (exists=${la.node.exists ? 'yes' : 'no'}, executable=${la.node.executable ? 'yes' : 'no'})`);
    }
  } else {
    lines.push('');
    lines.push('LaunchAgent: (not applicable on this platform)');
  }

  lines.push('');
  const missing = status.missingRuntimeFiles;
  const agent = status.launchAgent;
  const script = agent?.plistExists ? (agent.scriptExists ? 'yes' : 'no') : 'n/a';
  lines.push(`Heal agent directory: ${status.agentDir}`);
  if (agent && !agent.plistExists && !agent.loaded && !status.agentDirExists) {
    lines.push('Self-heal is not enabled.');
  } else {
    lines.push(`${status.versionMatches ? '' : 'ERROR: '}VERSION: ${status.version || '(missing)'} (expected ${status.healFiles.expectedPatchVersion})`);
    const error = missing.length || script === 'no' ? 'ERROR: ' : '';
    if (agent?.plistExists && agent.scriptExists && !agent.scriptInside) {
      lines.push(`ERROR: Plist script outside heal-agent: ${agent.programArguments[1]}`);
    }
    lines.push(`${error}Runtime files complete: ${missing.length ? 'no (missing: ' + missing.join(', ') + ')' : 'yes'} | Plist script exists: ${script}`);
    lines.push(`Heal files (${status.healFiles.dir}):`);
    for (const name of HEAL_MODULE_FILES) {
      lines.push(`  ${name}: ${status.healFiles.files[name] ? 'present' : 'missing'}`);
    }
    lines.push(`  PATCH_VERSION: installed=${status.healFiles.installedPatchVersion || '(missing)'}, expected=${status.healFiles.expectedPatchVersion}, match=${status.healFiles.patchVersionMatches ? 'yes' : 'no'}`);
  }

  lines.push('');
  if (status.lock.present) {
    const ageLabel = status.lock.ageSeconds === null ? 'unknown age' : `${status.lock.ageSeconds}s`;
    lines.push(`Lock file: present (${ageLabel}${status.lock.stale ? ', STALE' : ''}) (${status.lock.path})`);
  } else {
    lines.push(`Lock file: absent (${status.lock.path})`);
  }

  lines.push(`Last exit code: ${status.log.lastExitCode === null ? '(not logged)' : String(status.log.lastExitCode)}`);
  lines.push(`Log file: ${status.log.path}`);
  if (status.log.lines.length) {
    lines.push(`Last ${status.log.lines.length} line(s) of heal.log:`);
    for (const line of status.log.lines) lines.push(`  ${line}`);
  } else {
    lines.push('Last lines of heal.log: (empty or absent)');
  }

  if (status.log.duplicateLinesPossible) {
    lines.push('Warning: LaunchAgent stderr and healLogger both write macOS static verification failures to heal.log. Those messages may appear twice.');
  }

  if (status.platform === 'darwin' && status.launchAgent) {
    lines.push('');
    lines.push(status.launchAgent.plistExists
      ? 'Hint: disable with `node desktop-injector.js --disable-heal [--purge] [--print-only]` (re-register: `--enable-heal-only`).'
      : 'Hint: enable with `node desktop-injector.js --enable-heal-only [--print-only]` (disable: `--disable-heal`).');
  }

  return lines.join('\n');
}

function validateLaunchAgentPaths({ nodePath, scriptPath, runtimeRoot }) {
  const errors = [];
  if (!nodePath || !path.isAbsolute(nodePath)) {
    errors.push(`Node path must be absolute: ${nodePath || '(empty)'}`);
  }
  if (!scriptPath || !path.isAbsolute(scriptPath)) {
    errors.push(`Heal script path must be absolute: ${scriptPath || '(empty)'}`);
  }
  if (runtimeRoot && scriptPath && path.isAbsolute(scriptPath)) {
    const rel = path.relative(path.resolve(runtimeRoot), path.resolve(scriptPath));
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) {
      errors.push(`Heal script path must live inside ClaudeCountUsage heal-agent (${runtimeRoot}): ${scriptPath}`);
    }
  }
  return { ok: errors.length === 0, errors };
}

function buildHealRegistrationPlan({
  platform = os.platform(),
  sourceDir,
  root = defaultCcuRoot(platform),
  nodePath = process.execPath,
  homedir = os.homedir(),
  label = LAUNCH_AGENT_LABEL,
  taskName = WIN_TASK_NAME,
} = {}) {
  const destRuntime = path.join(root, 'heal-agent');
  const scriptPath = path.join(destRuntime, 'desktop-injector.js');
  const logPath = path.join(root, 'logs', 'heal-launchd.log');
  const filesToCopy = RUNTIME_FILES.map(name => ({
    from: path.join(sourceDir, name), to: path.join(destRuntime, name),
  }));

  const validation = validateLaunchAgentPaths({ nodePath, scriptPath, runtimeRoot: destRuntime });
  if (!validation.ok) {
    throw new Error(validation.errors.join('; '));
  }

  if (platform === 'darwin') {
    const plistPath = launchAgentPath(homedir, label);
    const plist = buildLaunchAgentPlist({
      label,
      programArguments: [nodePath, scriptPath, '--heal'],
      logPath,
    });
    const commands = [
      ['launchctl', 'unload', plistPath],
      ['launchctl', 'load', plistPath],
    ];
    return { platform, nodePath, scriptPath, logPath, plistPath, plist, commands, filesToCopy };
  }

  if (platform === 'win32') {
    const sch = buildSchtasksCommands({ taskName, nodePath, scriptPath });
    const commands = sch.createCommands.map(args => ['schtasks', ...args]);
    return { platform, nodePath, scriptPath, logPath, taskNames: sch.taskNames, commands, filesToCopy };
  }

  return { platform, nodePath, scriptPath, logPath, commands: [], filesToCopy };
}

function formatHealRegistrationPreview(plan) {
  const lines = [];
  lines.push('=== Self-Heal Registration Preview (--print-only; no changes made) ===');
  lines.push(`Platform: ${plan.platform}`);
  lines.push(`Node path: ${plan.nodePath}`);
  lines.push(`Script path: ${plan.scriptPath}`);
  lines.push(`Log path: ${plan.logPath}`);
  if (plan.plistPath) lines.push(`Plist path: ${plan.plistPath}`);
  if (plan.taskNames) lines.push(`Task names: ${plan.taskNames.join(', ')}`);

  lines.push('');
  lines.push('Files that would be copied:');
  for (const item of plan.filesToCopy) {
    lines.push(`  ${item.from} -> ${item.to}`);
  }

  lines.push('');
  lines.push(`Generate ${path.join(path.dirname(plan.scriptPath), 'VERSION')} = ${PATCH_VERSION}`);
  lines.push('Commands that would be run:');
  if (plan.commands.length) {
    for (const cmd of plan.commands) lines.push(`  ${cmd.join(' ')}`);
  } else {
    lines.push('  (none on this platform)');
  }

  if (plan.plist) {
    lines.push('');
    lines.push('Plist XML that would be written:');
    lines.push(plan.plist.trimEnd());
  }

  return lines.join('\n');
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    HEAL_MODULE_FILES,
    parsePlistXml,
    extractPatchVersion,
    isExecutableFile,
    parseLastExitCode,
    collectHealStatus,
    formatHealStatus,
    validateLaunchAgentPaths,
    buildHealRegistrationPlan,
    formatHealRegistrationPreview,
  };
}
