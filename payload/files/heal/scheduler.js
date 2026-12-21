'use strict';

// Pure LaunchAgent plist and Windows Task Scheduler (schtasks) builders, plus
// register/unregister helpers. Never executed unless explicitly requested.

const defaultFs = require('fs');
const path = require('path');
const os = require('os');
const { execFileSync: defaultExecFileSync } = require('child_process');

const LAUNCH_AGENT_LABEL = 'com.claude-count-usage.heal';
const WIN_TASK_NAME = 'ClaudeCountUsage-Heal';

function escapeXml(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function buildLaunchAgentPlist({
  label = LAUNCH_AGENT_LABEL,
  programArguments = [],
  logPath = '',
  startInterval = 1800,
  throttleInterval = 60,
  watchPaths = ['/Applications'],
} = {}) {
  const argsXml = programArguments.map(arg => `    <string>${escapeXml(arg)}</string>`).join('\n');
  const watchXml = watchPaths.map(p => `    <string>${escapeXml(p)}</string>`).join('\n');
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
    '<plist version="1.0">',
    '<dict>',
    '  <key>Label</key>',
    `  <string>${escapeXml(label)}</string>`,
    '  <key>ProgramArguments</key>',
    '  <array>',
    argsXml,
    '  </array>',
    '  <key>RunAtLoad</key>',
    '  <true/>',
    '  <key>StartInterval</key>',
    `  <integer>${Math.max(1, Math.round(Number(startInterval) || 1800))}</integer>`,
    '  <key>ThrottleInterval</key>',
    `  <integer>${Math.max(1, Math.round(Number(throttleInterval) || 60))}</integer>`,
    '  <key>WatchPaths</key>',
    '  <array>',
    watchXml,
    '  </array>',
    '  <key>StandardOutPath</key>',
    `  <string>${escapeXml(logPath)}</string>`,
    '  <key>StandardErrorPath</key>',
    `  <string>${escapeXml(logPath)}</string>`,
    '</dict>',
    '</plist>',
    '',
  ].join('\n');
}

function quoteWinArg(value) {
  const str = String(value);
  return `"${str.replace(/"/g, '\\"')}"`;
}

function buildSchtasksCommands({
  taskName = WIN_TASK_NAME,
  nodePath,
  scriptPath,
  intervalMinutes = 30,
} = {}) {
  const tr = `${quoteWinArg(nodePath)} ${quoteWinArg(scriptPath)} --heal`;
  const logonTaskName = `${taskName}-Logon`;
  const intervalTaskName = `${taskName}-Interval`;
  return {
    tr,
    taskNames: [logonTaskName, intervalTaskName],
    createCommands: [
      ['/Create', '/F', '/TN', logonTaskName, '/SC', 'ONLOGON', '/TR', tr],
      ['/Create', '/F', '/TN', intervalTaskName, '/SC', 'MINUTE', '/MO', String(intervalMinutes), '/TR', tr],
    ],
    deleteCommands: [
      ['/Delete', '/F', '/TN', logonTaskName],
      ['/Delete', '/F', '/TN', intervalTaskName],
    ],
  };
}

function launchAgentPath(homedir = os.homedir(), label = LAUNCH_AGENT_LABEL) {
  return path.join(homedir, 'Library', 'LaunchAgents', `${label}.plist`);
}

function registerHealScheduler({
  platform = os.platform(),
  nodePath = process.execPath,
  scriptPath,
  logPath,
  label = LAUNCH_AGENT_LABEL,
  taskName = WIN_TASK_NAME,
  homedir = os.homedir(),
  fsImpl = defaultFs,
  execFileSyncImpl = defaultExecFileSync,
} = {}) {
  if (!scriptPath) throw new Error('scriptPath is required to register heal scheduler');

  if (platform === 'darwin') {
    const plistPath = launchAgentPath(homedir, label);
    fsImpl.mkdirSync(path.dirname(plistPath), { recursive: true });
    const plist = buildLaunchAgentPlist({
      label,
      programArguments: [nodePath, scriptPath, '--heal'],
      logPath: logPath || path.join(homedir, 'Library', 'Application Support', 'ClaudeCountUsage', 'logs', 'heal-launchd.log'),
    });
    fsImpl.writeFileSync(plistPath, plist, 'utf8');
    try { execFileSyncImpl('launchctl', ['unload', plistPath], { stdio: 'ignore' }); } catch {}
    execFileSyncImpl('launchctl', ['load', plistPath], { stdio: 'ignore' });
    return { platform, registered: true, plistPath };
  }

  if (platform === 'win32') {
    const plan = buildSchtasksCommands({ taskName, nodePath, scriptPath });
    for (const args of plan.createCommands) {
      execFileSyncImpl('schtasks', args, { stdio: 'ignore', windowsHide: true });
    }
    return { platform, registered: true, taskNames: plan.taskNames, tr: plan.tr };
  }

  return { platform, registered: false, reason: `Unsupported platform: ${platform}` };
}

function unregisterHealScheduler({
  platform = os.platform(),
  label = LAUNCH_AGENT_LABEL,
  taskName = WIN_TASK_NAME,
  homedir = os.homedir(),
  fsImpl = defaultFs,
  execFileSyncImpl = defaultExecFileSync,
} = {}) {
  if (platform === 'darwin') {
    const plistPath = launchAgentPath(homedir, label);
    if (!fsImpl.existsSync(plistPath)) return { platform, removed: false };
    try { execFileSyncImpl('launchctl', ['unload', plistPath], { stdio: 'ignore' }); } catch {}
    fsImpl.rmSync(plistPath, { force: true });
    return { platform, removed: true, plistPath };
  }

  if (platform === 'win32') {
    const plan = buildSchtasksCommands({ taskName, nodePath: 'node', scriptPath: 'desktop-injector.js' });
    let removed = false;
    for (const args of plan.deleteCommands) {
      try {
        execFileSyncImpl('schtasks', args, { stdio: 'ignore', windowsHide: true });
        removed = true;
      } catch {}
    }
    return { platform, removed, taskNames: plan.taskNames };
  }

  return { platform, removed: false };
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    LAUNCH_AGENT_LABEL,
    WIN_TASK_NAME,
    escapeXml,
    buildLaunchAgentPlist,
    quoteWinArg,
    buildSchtasksCommands,
    launchAgentPath,
    registerHealScheduler,
    unregisterHealScheduler,
  };
}
