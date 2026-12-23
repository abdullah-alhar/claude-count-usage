#!/usr/bin/env node
/**
 * Claude Count Usage — Desktop Injector & Patcher
 * Pure Node.js, zero npm dependencies.
 * Created by Abdullah Alhar
 *
 * Supports:
 *   - Locating installed Claude Desktop (macOS & Windows)
 *   - Auto-downloading & installing official Claude Desktop if missing
 *   - Surgical in-place ASAR patching with full pickle alignment & SHA256 integrity
 *   - Embedding Electron polyfills (CUT_ALARM, CUT_NOTIFICATION, tab events)
 *   - Ad-hoc code signing & quarantine removal on macOS
 *   - Clean unpatching / restoring from backup
 */

'use strict';

const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { execFileSync, spawn, spawnSync } = require('child_process');
const updater = require('./ccu-update.js');
const {
  MARKER_FILENAME,
  PATCH_VERSION,
  readExpectedPayloadVersion,
  readAsarHeaderMinimal,
  buildMarkerPayload,
  checkPatch,
  resolveClaudeInstall,
} = require('./heal/check.js');
const { launchAgentPath, registerHealScheduler, unregisterHealScheduler } = require('./heal/scheduler.js');
const {
  runHeal,
  createHealLogger,
  notify,
  NOTIFY_TITLE,
  NOTIFY_RESTORED,
  NOTIFY_FAILED,
} = require('./heal/runner.js');
const {
  collectHealStatus,
  formatHealStatus,
  buildHealRegistrationPlan,
  formatHealRegistrationPreview,
} = require('./heal/status.js');

const MARKER = '// __CLAUDE_COUNT_USAGE_WRAPPER__';
const RUNTIME_FILES = ['wrapper-runtime.js', 'ccu-update.js'];

// ─── Platform & Paths ───────────────────────────────────────

const MAC_APP_PATHS = [
  '/Applications/Claude.app',
  path.join(os.homedir(), 'Applications', 'Claude.app')
];

const MAC_RELEASES_FEED =
  'https://downloads.claude.ai/releases/darwin/universal/RELEASES.json';

const WIN_LATEST_REDIRECT = (arch) =>
  `https://claude.ai/api/desktop/win32/${arch}/msix/latest/redirect`;

function locateClaude() {
  const plat = os.platform();
  if (plat === 'darwin') {
    for (const appPath of MAC_APP_PATHS) {
      const asarPath = path.join(appPath, 'Contents', 'Resources', 'app.asar');
      if (fs.existsSync(asarPath)) {
        return { appPath, asarPath, platform: 'darwin' };
      }
    }
    return null;
  }

  if (plat === 'win32') {
    // 1. Check portable directory
    const portableDir = path.join(os.homedir(), 'AppData', 'Local', 'ClaudeDesktopInjector', 'Claude');
    const portableAsar = findAsarUnder(portableDir);
    if (portableAsar) {
      return { appPath: portableDir, asarPath: portableAsar, platform: 'win32', portable: true };
    }

    // 2. Check local AppData paths
    const localAppData = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
    const appData = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
    const candidateDirs = [
      path.join(localAppData, 'Programs', 'Claude'),
      path.join(appData, 'Claude'),
      path.join(localAppData, 'Claude')
    ];
    for (const dir of candidateDirs) {
      const asar = findAsarUnder(dir);
      if (asar) return { appPath: dir, asarPath: asar, platform: 'win32' };
    }

    // 3. Check WindowsApps (MSIX install)
    const windowsApps = 'C:\\Program Files\\WindowsApps';
    if (fs.existsSync(windowsApps)) {
      try {
        for (const entry of fs.readdirSync(windowsApps)) {
          if (/^AnthropicPBC\.Claude/i.test(entry)) {
            const dir = path.join(windowsApps, entry);
            const asar = findAsarUnder(dir);
            if (asar) return { appPath: dir, asarPath: asar, platform: 'win32', protected: true };
          }
        }
      } catch {
        // Access denied without admin
      }
    }
    return null;
  }

  return null;
}

function findAsarUnder(dir, maxDepth = 4) {
  if (!fs.existsSync(dir) || maxDepth < 0) return null;
  const candidates = [
    path.join(dir, 'resources', 'app.asar'),
    path.join(dir, 'app', 'resources', 'app.asar'),
    path.join(dir, 'Contents', 'Resources', 'app.asar'),
    path.join(dir, 'app.asar')
  ];
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  try {
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.isDirectory() && !['node_modules', 'injected-extension', '.git'].includes(entry.name)) {
        const found = findAsarUnder(path.join(dir, entry.name), maxDepth - 1);
        if (found) return found;
      }
    }
  } catch {}
  return null;
}

// ─── Network Downloader (Zero external deps) ────────────────

const DOWNLOAD_HOSTS = [
  'claude.ai', 'downloads.claude.ai', 'github.com', 'api.github.com',
  'objects.githubusercontent.com', 'release-assets.githubusercontent.com', 'raw.githubusercontent.com'
];

function checkedDownloadUrl(value, base) {
  const url = new URL(value, base);
  if (url.protocol !== 'https:' || !DOWNLOAD_HOSTS.includes(url.hostname) || url.port || url.username || url.password) {
    throw new Error('Unexpected installer download origin');
  }
  return url;
}

async function installerResponse(value, redirects = 0) {
  const url = checkedDownloadUrl(value);
  const response = await new Promise((resolve, reject) => {
    const req = require('https').get(url, { headers: { 'User-Agent': 'ClaudeCountUsage-Installer' } }, resolve);
    req.setTimeout(30000, () => req.destroy(new Error('Installer download timed out')));
    req.on('error', reject);
  });
  if (response.statusCode >= 300 && response.statusCode < 400 && response.headers.location) {
    response.resume();
    if (redirects >= 5) throw new Error('Too many redirects');
    return installerResponse(checkedDownloadUrl(response.headers.location, url), redirects + 1);
  }
  if (response.statusCode !== 200) {
    response.resume();
    throw new Error(`Installer download failed with HTTP ${response.statusCode}`);
  }
  return response;
}

async function httpGet(url) {
  const response = await installerResponse(url);
  response.setEncoding('utf8');
  let data = '';
  for await (const chunk of response) data += chunk;
  return data;
}

async function downloadFile(url, dest, onProgress) {
  const response = await installerResponse(url);
  const total = Number(response.headers['content-length']);
  let bytes = 0;
  response.on('data', chunk => {
    bytes += chunk.length;
    if (total && onProgress) onProgress(bytes / total);
  });
  const work = fs.mkdtempSync(path.join(path.dirname(dest), 'incoming-'));
  try {
    const incoming = path.join(work, 'package');
    await require('stream/promises').pipeline(response, fs.createWriteStream(incoming, { mode: 0o600 }));
    fs.renameSync(incoming, dest);
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
}

function verifyWindowsPublisher(file, run = execFileSync) {
  try {
    const output = run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
      "$ErrorActionPreference='Stop'; $s=Get-AuthenticodeSignature -LiteralPath $env:CCU_MSIX; " +
      "[pscustomobject]@{status=$s.Status.ToString();publisher=$s.SignerCertificate.GetNameInfo('SimpleName',$false)} | ConvertTo-Json -Compress"
    ], { encoding: 'utf8', env: { ...process.env, CCU_MSIX: file } });
    const { status, publisher } = JSON.parse(output);
    if (status === 'Valid' && /^(Anthropic|Anthropic,? PBC)$/i.test(publisher)) return;
  } catch {}
  fs.rmSync(file, { force: true });
  throw new Error('Claude MSIX failed Anthropic publisher or signature verification. Package discarded.');
}

function installerCache() {
  const dir = path.join(updater.ccuRoot(), 'downloads');
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (fs.lstatSync(dir).isSymbolicLink()) throw new Error('Unsafe installer cache');
  if (process.platform === 'win32') {
    execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
      "$ErrorActionPreference='Stop'; $acl=New-Object System.Security.AccessControl.DirectorySecurity; " +
      "$acl.SetAccessRuleProtection($true,$false); $sid=[Security.Principal.WindowsIdentity]::GetCurrent().User; " +
      "$rule=New-Object System.Security.AccessControl.FileSystemAccessRule($sid,'FullControl','ContainerInherit,ObjectInherit','None','Allow'); " +
      "$acl.AddAccessRule($rule); Set-Acl -LiteralPath $env:CCU_CACHE -AclObject $acl"
    ], { env: { ...process.env, CCU_CACHE:dir } });
  } else fs.chmodSync(dir, 0o700);
  return dir;
}

async function getMacDownloadUrl() {
  const data = await httpGet(MAC_RELEASES_FEED);
  const json = JSON.parse(data);
  const releases = json.releases || [];
  if (releases.length === 0) throw new Error('Releases feed was empty');
  const version = json.currentRelease;
  const release = releases.find(entry => entry.updateTo?.version === version);
  const url = release?.updateTo?.url;
  if (!/^\d+(?:\.\d+)+$/.test(version) || !url || new URL(url).origin !== 'https://downloads.claude.ai') {
    throw new Error('Cannot determine the current official Claude Desktop release.');
  }
  return { url, version };
}

async function getWindowsDownloadUrl(arch = 'x64') {
  return new Promise((resolve, reject) => {
    const https = require('https');
    const req = https.get(WIN_LATEST_REDIRECT(arch), { headers: { 'User-Agent': 'ClaudeCountUsage-Installer' } }, (res) => {
      res.resume();
      const loc = res.headers.location;
      if (!loc) return reject(new Error(`Expected redirect from MSIX endpoint, got HTTP ${res.statusCode}`));
      const match = loc.match(/\/([\d.]+)\/Claude-[^/]+\.msix$/);
      try { checkedDownloadUrl(loc); } catch (err) { return reject(err); }
      resolve({ url: loc, version: match ? match[1] : 'latest' });
    });
    req.on('error', reject);
  });
}

const ANTHROPIC_SIGNATURE = 'anchor apple generic and certificate leaf[subject.OU] = "Q6L2SF6YDW"';

function signedByAnthropic(file, requirement = ANTHROPIC_SIGNATURE) {
  return spawnSync('/usr/bin/codesign', ['--verify', '--deep', '--strict', '-R=' + requirement, file]).status === 0;
}

function hasSignedMacUpdater(appPath) {
  const frameworks = path.join(appPath, 'Contents', 'Frameworks');
  return ['Squirrel.framework/Resources/ShipIt', 'Mantle.framework', 'ReactiveObjC.framework', 'Squirrel.framework']
    .every(name => signedByAnthropic(path.join(frameworks, name)));
}

// Current Claude builds embed a SHA-256 fingerprint of the ElectronAsarIntegrity table in Anthropic's
// signed Electron framework. Electron fails closed when the table no longer matches, so after changing
// app.asar the fingerprint is rewritten and only the code that loads it is re-signed.
function electronFrameworkBinary(appPath) {
  return path.join(appPath, 'Contents', 'Frameworks', 'Electron Framework.framework', 'Electron Framework');
}

function asarIntegrityEnforced(appPath) {
  const binary = electronFrameworkBinary(appPath);
  try {
    const slot = fs.readFileSync(binary).indexOf(INTEGRITY_SENTINEL);
    return slot >= 0;
  } catch {
    return false;
  }
}

const INTEGRITY_SENTINEL = Buffer.from('AGbevlPCksUGKNL8TSn7wGmJEuJsXb2A');

function readIntegrityTable(appPath) {
  const plist = path.join(appPath, 'Contents', 'Info.plist');
  const result = spawnSync('/usr/bin/plutil', ['-extract', 'ElectronAsarIntegrity', 'json', '-o', '-', plist], { encoding: 'utf8' });
  if (result.status !== 0 || !result.stdout) return null;
  try {
    const table = JSON.parse(result.stdout);
    return table && typeof table === 'object' ? table : null;
  } catch {
    return null;
  }
}

// `overrides` lets a caller hash an older version of the table (e.g. with the pre-patch app.asar
// hash) so the fingerprint that build embedded can be located.
function integrityTableDigestFromTable(table, overrides = null) {
  if (!table) return null;
  const keys = Object.keys(table).sort();
  if (!keys.length) return null;
  return crypto.createHash('sha256').update(keys.map(key => {
    const entry = table[key];
    const hash = overrides && overrides[key] ? overrides[key] : entry.hash;
    return key + entry.algorithm + hash;
  }).join('')).digest();
}

function integrityTableDigest(appPath, overrides = null) {
  return integrityTableDigestFromTable(readIntegrityTable(appPath), overrides);
}

function replaceIntegrityDigest(binary, digest) {
  const slot = binary.indexOf(INTEGRITY_SENTINEL);
  if (slot < 0) return binary;
  if (binary[slot + 32] !== 1 || binary[slot + 33] !== 1) {
    throw new Error('Unrecognized asar integrity fingerprint format in the Electron framework.');
  }
  digest.copy(binary, slot + 34);
  return binary;
}

// Older builds may embed either the 64-character asar header hash as plain text or the raw
// 32-byte sha256 of the integrity table. Rewrite whichever encoding is present, in place.
function applyEmbeddedIntegrityFingerprint(binary, { digest, oldHash = null, newHeaderHash = null, oldTableDigest = null } = {}) {
  const slot = binary.indexOf(INTEGRITY_SENTINEL);
  if (slot >= 0) {
    if (binary[slot + 32] !== 1 || binary[slot + 33] !== 1) {
      throw new Error('Unrecognized asar integrity fingerprint format in the Electron framework.');
    }
    if (digest && !binary.subarray(slot + 34, slot + 66).equals(digest)) digest.copy(binary, slot + 34);
    return { binary, replaced: true, mode: 'sentinel' };
  }

  let replaced = false;
  if (oldHash && newHeaderHash && oldHash !== newHeaderHash) {
    const oldBuf = Buffer.from(oldHash, 'ascii');
    const newBuf = Buffer.from(newHeaderHash, 'ascii');
    if (oldBuf.length === newBuf.length) {
      let pos = 0;
      while ((pos = binary.indexOf(oldBuf, pos)) !== -1) {
        newBuf.copy(binary, pos);
        replaced = true;
        pos += oldBuf.length;
      }
    }
  }
  if (oldTableDigest && digest) {
    let pos = 0;
    while ((pos = binary.indexOf(oldTableDigest, pos)) !== -1) {
      digest.copy(binary, pos);
      replaced = true;
      pos += oldTableDigest.length;
    }
  }
  return { binary, replaced, mode: replaced ? 'embedded' : 'none' };
}

// Fails closed: without the new fingerprint the signed app aborts at launch ("quit unexpectedly").
// Tests call this directly so they can exercise it on any platform.
function patchElectronIntegrityDigestUnchecked(appPath, oldHash = null, tableOverride = null) {
  const table = tableOverride || readIntegrityTable(appPath);
  const digest = integrityTableDigestFromTable(table);
  if (!digest) throw new Error('Cannot read ElectronAsarIntegrity from Info.plist');

  const binaryPath = electronFrameworkBinary(appPath);
  const binary = fs.readFileSync(binaryPath);
  const appAsarKey = 'Resources/app.asar';
  const newHeaderHash = table[appAsarKey]?.hash || null;
  const oldTableDigest = (oldHash && table[appAsarKey])
    ? integrityTableDigestFromTable(table, { [appAsarKey]: oldHash })
    : null;

  const result = applyEmbeddedIntegrityFingerprint(binary, {
    digest,
    oldHash: typeof oldHash === 'string' ? oldHash : null,
    newHeaderHash,
    oldTableDigest
  });

  if (!result.replaced) {
    console.log('No embedded integrity fingerprint in this Claude build');
    return result;
  }

  fs.writeFileSync(binaryPath, result.binary);
  console.log(result.mode === 'sentinel'
    ? 'Updated the asar integrity fingerprint in Electron Framework.'
    : 'Updated the embedded asar integrity fingerprint in Electron Framework.');
  return result;
}

function patchElectronIntegrityDigest(appPath, oldHash = null) {
  if (os.platform() !== 'darwin') return;
  return patchElectronIntegrityDigestUnchecked(appPath, oldHash);
}

function macVersion(appPath) {
  const result = spawnSync('/usr/bin/plutil', ['-extract', 'CFBundleShortVersionString', 'raw', path.join(appPath, 'Contents/Info.plist')], { encoding: 'utf8' });
  return result.status === 0 ? result.stdout.trim() : '';
}

function isZipComplete(filePath) {
  try {
    if (!fs.existsSync(filePath)) return false;
    const stat = fs.statSync(filePath);
    if (stat.size < 1024) return false;
    // An MSIX/ZIP file must end with the End of Central Directory (EOCD) signature: 0x06054b50 ("PK\x05\x06")
    const fd = fs.openSync(filePath, 'r');
    const readLen = Math.min(stat.size, 65557);
    const buf = Buffer.alloc(readLen);
    fs.readSync(fd, buf, 0, readLen, stat.size - readLen);
    fs.closeSync(fd);
    return buf.includes(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  } catch {
    return false;
  }
}

async function downloadClaude(macRelease = null) {
  const destDir = installerCache();
  const plat = os.platform();
  const arch = os.arch() === 'arm64' ? 'arm64' : 'x64';

  if (plat === 'darwin') {
    console.log('Fetching latest Claude Desktop release info from Anthropic CDN...');
    const { url, version } = macRelease || await getMacDownloadUrl();
    const dest = path.join(destDir, `Claude-${version}.zip`);

    if (isZipComplete(dest)) {
      console.log(`Using verified cached package: ${dest}`);
      return { filePath: dest, version, platform: 'darwin' };
    }

    if (fs.existsSync(dest)) {
      console.log(`Found partial download (${(fs.statSync(dest).size / (1024 * 1024)).toFixed(1)} MB). Resuming download...`);
    } else {
      console.log(`Downloading Claude Desktop ${version} (${arch})...`);
    }

    await downloadFile(url, dest, (p) => {
      process.stdout.write(`\rProgress: ${(p * 100).toFixed(0)}% `);
    });
    process.stdout.write('\n');

    if (!isZipComplete(dest)) {
      console.warn('Downloaded archive appears incomplete. Retrying clean download...');
      try { fs.rmSync(dest, { force: true }); } catch {}
      await downloadFile(url, dest);
    }

    return { filePath: dest, version, platform: 'darwin' };
  }

  if (plat === 'win32') {
    console.log('Fetching latest Claude Desktop MSIX info from Anthropic CDN...');
    const { url, version } = await getWindowsDownloadUrl(arch);
    const dest = path.join(destDir, `Claude-${version}-${arch}.msix`);
    const zipAlias = dest.replace(/\.msix$/i, '.zip');

    // If an incomplete or corrupt package was left behind, wipe it
    if (fs.existsSync(dest)) {
      if (!isZipComplete(dest)) {
        console.log(`Clearing corrupted or incomplete cached package: ${dest}`);
        try { fs.rmSync(dest, { force: true }); } catch {}
        try { fs.rmSync(zipAlias, { force: true }); } catch {}
      } else {
        console.log(`Using verified cached package: ${dest}`);
        verifyWindowsPublisher(dest);
        return { filePath: dest, version, platform: 'win32' };
      }
    }

    console.log(`Downloading fresh Claude Desktop ${version} (${arch})...`);
    await downloadFile(url, dest, (p) => {
      process.stdout.write(`\rProgress: ${(p * 100).toFixed(0)}% `);
    });
    process.stdout.write('\n');

    if (!isZipComplete(dest)) {
      console.warn('Downloaded package appears incomplete or corrupt. Retrying clean download...');
      try { fs.rmSync(dest, { force: true }); } catch {}
      try { fs.rmSync(zipAlias, { force: true }); } catch {}
      await downloadFile(url, dest);
    }

    verifyWindowsPublisher(dest);
    return { filePath: dest, version, platform: 'win32' };
  }

  throw new Error(`Unsupported platform: ${plat}`);
}

function installDownloadedClaude(filePath) {
  const plat = os.platform();
  if (plat === 'darwin') {
    let destDir = '/Applications';
    try {
      fs.accessSync(destDir, fs.constants.W_OK);
    } catch {
      destDir = path.join(os.homedir(), 'Applications');
      fs.mkdirSync(destDir, { recursive: true });
    }

    const appDest = path.join(destDir, 'Claude.app');
    if (fs.existsSync(appDest)) {
      console.log('Removing previous broken/outdated app bundle at', appDest);
      fs.rmSync(appDest, { recursive: true, force: true });
    }

    console.log(`Extracting Claude.app directly to ${destDir} with ditto...`);
    execFileSync('ditto', ['-xk', filePath, destDir], { stdio: 'inherit' });

    if (!fs.existsSync(appDest)) {
      throw new Error(`Claude.app not found at ${appDest} after extraction`);
    }

    return appDest;
  }

  if (plat === 'win32') {
    const destDir = path.join(os.homedir(), 'AppData', 'Local', 'ClaudeDesktopInjector', 'Claude');
    if (fs.existsSync(destDir)) fs.rmSync(destDir, { recursive: true, force: true });
    fs.mkdirSync(destDir, { recursive: true });

    if (!isZipComplete(filePath)) {
      try { fs.rmSync(filePath, { force: true }); } catch {}
      throw new Error(`The installer package at ${filePath} was incomplete or corrupted. It has been removed. Please run the installer again to complete the download.`);
    }

    const zipAlias = filePath.replace(/\.msix$/i, '.zip');
    fs.copyFileSync(filePath, zipAlias);

    console.log('Extracting portable Claude package...');
    let extracted = false;
    try {
      execFileSync('tar.exe', ['-xf', zipAlias, '-C', destDir]);
      extracted = true;
    } catch {}

    if (!extracted) {
      execFileSync('powershell.exe', [
        '-NoProfile',
        '-Command',
        `Expand-Archive -Path "${zipAlias}" -DestinationPath "${destDir}" -Force`
      ]);
    }
    return destDir;
  }

  throw new Error(`Unsupported platform: ${plat}`);
}

// ─── Pure Node ASAR Engine ──────────────────────────────────

function computeIntegrity(buf) {
  const hash = crypto.createHash('sha256').update(buf).digest('hex');
  return {
    algorithm: 'SHA256',
    hash: hash,
    blockSize: 4194304,
    blocks: [hash]
  };
}

function readAsarHeader(asarPath) {
  const fd = fs.openSync(asarPath, 'r');
  const prefix = Buffer.alloc(16);
  fs.readSync(fd, prefix, 0, 16, 0);

  const payloadSize = prefix.readUInt32LE(4);
  const jsonLen = prefix.readUInt32LE(12);

  const headerBuf = Buffer.alloc(jsonLen);
  fs.readSync(fd, headerBuf, 0, jsonLen, 16);
  fs.closeSync(fd);

  const header = JSON.parse(headerBuf.toString('utf8'));
  const dataOffset = 8 + payloadSize;

  return { header, dataOffset, jsonLen, payloadSize };
}

function getNode(header, relPath) {
  const parts = relPath.split(/[/\\]/);
  let curr = header;
  for (const p of parts) {
    if (!curr.files || !curr.files[p]) return null;
    curr = curr.files[p];
  }
  return curr;
}

function setNode(header, relPath, fileInfo) {
  const parts = relPath.split(/[/\\]/);
  let curr = header;
  for (let i = 0; i < parts.length - 1; i++) {
    const p = parts[i];
    if (!curr.files[p]) curr.files[p] = { files: {} };
    curr = curr.files[p];
  }
  curr.files[parts[parts.length - 1]] = fileInfo;
}

function readFileFromAsar(asarPath, dataOffset, node) {
  if (node.unpacked) return null;
  const fd = fs.openSync(asarPath, 'r');
  const buf = Buffer.alloc(node.size);
  const start = dataOffset + parseInt(node.offset, 10);
  fs.readSync(fd, buf, 0, node.size, start);
  fs.closeSync(fd);
  return buf;
}

function tryLoadAsar(asarPath) {
  try {
    if (!fs.existsSync(asarPath)) return null;
    const { header, dataOffset, jsonLen, payloadSize } = readAsarHeader(asarPath);
    const pkgNode = getNode(header, 'package.json');
    if (!pkgNode) return null;
    const pkgBuf = readFileFromAsar(asarPath, dataOffset, pkgNode);
    if (!pkgBuf) return null;
    const pkg = JSON.parse(pkgBuf.toString('utf8'));
    if (!pkg || typeof pkg !== 'object' || !pkg.name) return null;
    return { header, dataOffset, jsonLen, payloadSize, pkgNode, pkgBuf, pkg };
  } catch {
    return null;
  }
}


// ─── Wrapper Source ─────────────────────────────────────────

function generateWrapperSource(relativeMainPath) {
  // Deliberately tiny and dependency-free. Everything that changes between releases lives in
  // the user's folder (runtime/ + extension/), so this file is written once by the installer and
  // never needs to be rewritten by an update - which keeps the signed app bundle untouched.
  return `'use strict';
${MARKER}
require('events').EventEmitter.defaultMaxListeners = 100;
const path = require('path');
const fs = require('fs');
const os = require('os');

function ccuRoot() {
  if (process.platform === 'darwin') return path.join(os.homedir(), 'Library', 'Application Support', 'ClaudeCountUsage');
  if (process.platform === 'win32') return path.join(process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'), 'ClaudeCountUsage');
  return path.join(process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config'), 'ClaudeCountUsage');
}

const candidates = [
  path.join(ccuRoot(), 'runtime', 'wrapper-runtime.js'),
  path.join(ccuRoot(), 'runtime.old', 'wrapper-runtime.js'),
  path.join(process.resourcesPath || '', 'injected-extension', 'wrapper-runtime.js')
];
let loaded = false;
for (const file of candidates) {
  if (loaded) break;
  try {
    if (fs.existsSync(file)) { require(file); loaded = true; }
  } catch (err) {
    console.error('[CCU] Runtime failed to load from', file, err);
  }
}
if (!loaded) console.error('[CCU] Tracker runtime not found; Claude will start without usage tracking.');

require(${JSON.stringify(relativeMainPath)});
`;
}

// ─── Process & Lock Management ──────────────────────────────

function sleepSync(ms) {
  try {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
  } catch {
    const end = Date.now() + ms;
    while (Date.now() < end) {}
  }
}

class ClaudeRunningError extends Error {
  constructor(message = 'Claude Desktop is running; aborting heal without making changes.') {
    super(message);
    this.name = 'ClaudeRunningError';
    this.exitCode = 75;
  }
}

function isClaudeRunning({ platform = os.platform(), run = spawnSync, healMode = false, logger = null } = {}) {
  const logReason = (reason) => {
    if (healMode && typeof logger === 'function') logger('warn', reason);
  };
  if (platform === 'darwin') {
    try {
      const result = run('pgrep', ['-x', 'Claude'], { stdio: 'ignore' });
      if (healMode) {
        if (!result || result.error) {
          logReason('pgrep failed to execute; treating Claude as running');
          return true;
        }
        if (result.status === 0) return true;
        if (result.status === 1) return false;
        logReason(`pgrep exited with status ${result.status}; treating Claude as running`);
        return true;
      }
      return result.status === 0;
    } catch (err) {
      if (healMode) {
        logReason('pgrep threw an error; treating Claude as running');
        return true;
      }
      throw err;
    }
  }
  if (platform === 'win32') {
    try {
      const result = run('tasklist', ['/FI', 'IMAGENAME eq Claude.exe', '/FO', 'CSV', '/NH'], {
        encoding: 'utf8',
        windowsHide: true,
      });
      if (!result || result.error || result.status !== 0) {
        if (healMode) {
          const reason = result?.error
            ? 'tasklist failed to execute; treating Claude as running'
            : (!result
              ? 'tasklist returned no result; treating Claude as running'
              : `tasklist exited with status ${result.status}; treating Claude as running`);
          logReason(reason);
          return true;
        }
        return false;
      }
      const out = String(result.stdout || '');
      if (out.toLowerCase().includes('"claude.exe"')) return true;
      if (/INFO:\s*No tasks/i.test(out)) return false;
      if (healMode) {
        logReason('tasklist returned unrecognized output; treating Claude as running');
        return true;
      }
      return false;
    } catch {
      if (healMode) {
        logReason('tasklist threw an error; treating Claude as running');
        return true;
      }
      return false;
    }
  }
  return false;
}

function waitForClaudeToExit(timeoutMs) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    if (!isClaudeRunning()) return true;
    sleepSync(100);
  }
  return !isClaudeRunning();
}

// Closing must be reliable before the signed bundle is renamed/replaced. Claude ignores SIGTERM
// often enough that the old single pkill left it running and the installer failed with "Please
// quit Claude Desktop". Ask nicely, wait, then force-kill it and any Electron helpers.
// Claude Code is also claude.exe on Windows, so never kill by image name. Only the desktop app
// has resources\app.asar beside its executable.
const WIN_CLOSE_CLAUDE = "Get-Process -Name claude -ErrorAction SilentlyContinue | Where-Object { $_.Path -and (Test-Path -LiteralPath (Join-Path (Split-Path $_.Path) 'resources\\app.asar')) } | Stop-Process -Force";

function closeRunningClaude() {
  if (os.platform() === 'win32') {
    try {
      execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', WIN_CLOSE_CLAUDE], { stdio: 'ignore', windowsHide: true });
    } catch {}
    sleepSync(800);
    return;
  }
  if (os.platform() !== 'darwin') return;

  try {
    execFileSync('pkill', ['-x', 'Claude'], { stdio: 'ignore' });
  } catch {}
  if (waitForClaudeToExit(5000)) return;

  try {
    execFileSync('pkill', ['-9', '-x', 'Claude'], { stdio: 'ignore' });
  } catch {}
  for (const pattern of ['Claude Helper', 'Claude.app/Contents/MacOS/Claude']) {
    try {
      execFileSync('pkill', ['-9', '-f', pattern], { stdio: 'ignore' });
    } catch {}
  }
  waitForClaudeToExit(5000);
}

function safeReplaceAsar(tempAsarPath, asarPath, options = {}) {
  const healMode = !!options.healMode;
  const checkRunning = options.isClaudeRunning || isClaudeRunning;
  if (healMode) {
    if (checkRunning({ healMode: true })) throw new ClaudeRunningError();
  } else {
    closeRunningClaude();
  }
  let attempts = 0;
  const maxAttempts = 6;
  while (true) {
    try {
      if (healMode && checkRunning({ healMode: true })) throw new ClaudeRunningError();
      if (os.platform() === 'win32' && fs.existsSync(asarPath)) {
        const oldTemp = asarPath + '.old-' + Date.now();
        try {
          fs.renameSync(asarPath, oldTemp);
          try { fs.unlinkSync(oldTemp); } catch {}
        } catch {
          try { fs.unlinkSync(asarPath); } catch {}
        }
      }
      fs.renameSync(tempAsarPath, asarPath);
      return;
    } catch (err) {
      if (err instanceof ClaudeRunningError) throw err;
      attempts++;
      if (attempts >= maxAttempts) {
        if (healMode && checkRunning({ healMode: true })) throw new ClaudeRunningError();
        try {
          fs.copyFileSync(tempAsarPath, asarPath);
          try { fs.unlinkSync(tempAsarPath); } catch {}
          return;
        } catch (copyErr) {
          if (err.code === 'EPERM' || err.code === 'EBUSY' || err.code === 'EACCES') {
            throw new Error(`Permission denied (${err.code}) while replacing app.asar.\nClaude Desktop appears to be running and locking app.asar.\nPlease close Claude Desktop completely (from Task Manager if needed) and run the installer again.\n(${err.message})`);
          }
          throw err;
        }
      }
      if (healMode) {
        if (checkRunning({ healMode: true })) throw new ClaudeRunningError();
      } else {
        closeRunningClaude();
      }
      const delay = attempts * 300;
      try {
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, delay);
      } catch {
        const end = Date.now() + delay;
        while (Date.now() < end) {}
      }
    }
  }
}

// ─── Surgical ASAR Patcher ──────────────────────────────────

function asarBackupPath(asarPath, runtimeDir = null) {
  if (os.platform() === 'darwin') {
    return path.join(runtimeDir || updater.ccuRoot(), 'backup', 'app.asar.original');
  }
  return asarPath + '.bak';
}

async function patchAsar(asarPath, extensionDir, beforeRewrite = () => {}, options = {}) {
  if (!fs.existsSync(asarPath)) throw new Error(`No app.asar at ${asarPath}`);
  if (!fs.existsSync(extensionDir)) throw new Error(`Extension dir not found at ${extensionDir}`);

  const resourcesDir = path.dirname(asarPath);

  // 1. Load and validate package.json, with automatic recovery from healthy backups if corrupted
  let asarInfo = tryLoadAsar(asarPath);
  if (!asarInfo) {
    const candidateBackups = [
      asarPath + '.original',
      asarPath + '.bak',
      asarPath + '.backup',
      asarBackupPath(asarPath, options.runtimeDir)
    ];
    let recovered = false;
    for (const backupFile of candidateBackups) {
      if (fs.existsSync(backupFile)) {
        const backupInfo = tryLoadAsar(backupFile);
        if (backupInfo) {
          beforeRewrite();
          console.log(`Notice: Existing ${path.basename(asarPath)} was corrupted. Automatically restored from healthy backup (${path.basename(backupFile)})...`);
          fs.copyFileSync(backupFile, asarPath);
          asarInfo = backupInfo;
          recovered = true;
          break;
        }
      }
    }
    if (!asarInfo) {
      throw new Error(
        `The Claude Desktop archive (${asarPath}) is corrupted and contains invalid JSON.\n` +
        `Please reinstall Claude Desktop from https://claude.ai/download to restore a clean copy, then run this installer again.`
      );
    }
  }

  const { header, dataOffset, pkg } = asarInfo;

  // Determine current and original main
  const currentMain = pkg.main || 'index.js';
  let originalMain = pkg._originalMain;

  // Check if target file already has our wrapper
  let currentMainBuf = null;
  const currentMainNode = getNode(header, currentMain);
  if (currentMainNode) {
    currentMainBuf = readFileFromAsar(asarPath, dataOffset, currentMainNode);
    if (currentMainBuf && currentMainBuf.toString('utf8').includes(MARKER)) {
      console.log('app.asar already has the Claude Count Usage bootstrap; checking for changes...');
      if (!originalMain) {
        if (getNode(header, '.vite/build/index.pre.js')) {
          originalMain = '.vite/build/index.pre.js';
        } else {
          originalMain = 'index.js';
        }
      }
    }
  }

  if (!originalMain) {
    // If currentMain is already a wrapper (e.g. from previous launcher), find underlying index.pre.js
    if (currentMain.includes('wrapper') && getNode(header, '.vite/build/index.pre.js')) {
      originalMain = '.vite/build/index.pre.js';
    } else {
      originalMain = currentMain;
    }
  }

  // Create wrapper file
  const wrapperRelPath = '.vite/build/ccu_wrapper.js';
  const relativeRequire = './' + path.relative(path.dirname(wrapperRelPath), originalMain).replace(/\\/g, '/');
  const wrapperSource = generateWrapperSource(relativeRequire);
  const wrapperBuf = Buffer.from(wrapperSource, 'utf8');

  const payloadVersion = readExtensionVersion(extensionDir) || readExpectedPayloadVersion(__dirname) || '';
  const patchVersion = options.patchVersion || PATCH_VERSION;
  let existingMarkerMatches = false;
  const existingMarkerNode = getNode(header, MARKER_FILENAME);
  if (existingMarkerNode) {
    try {
      const markerBufExisting = readFileFromAsar(asarPath, dataOffset, existingMarkerNode);
      const parsedMarker = markerBufExisting ? JSON.parse(markerBufExisting.toString('utf8')) : null;
      existingMarkerMatches = !!parsedMarker && parsedMarker.patchVersion === patchVersion;
    } catch {
      existingMarkerMatches = false;
    }
  }

  // Normal updates only replace files in the user folder. The asar is rewritten once (to install
  // this bootstrap and marker) and then never again, which avoids re-signing and touching a running bundle.
  const earlierBootstrap = wrapperSource.replace("  path.join(ccuRoot(), 'runtime.old', 'wrapper-runtime.js'),\n", '');
  const currentSource = currentMainBuf?.toString('utf8');
  if (pkg.main === wrapperRelPath && [wrapperSource, earlierBootstrap].includes(currentSource) && existingMarkerMatches) {
    console.log('app.asar already loads the user runtime; keeping the signed bundle intact.');
    return { asarPath, backupAsar: null, alreadyPatched: true };
  }

  beforeRewrite();

  // Update package.json
  pkg._originalMain = originalMain;
  pkg.main = wrapperRelPath;
  const newPkgBuf = Buffer.from(JSON.stringify(pkg, null, 2), 'utf8');

  // Build patch marker written at the ASAR root before header serialization/integrity hashing.
  const markerPayload = buildMarkerPayload({
    patchVersion,
    payloadVersion,
    claudeVersion: pkg.version || '',
  });
  const markerBuf = Buffer.from(JSON.stringify(markerPayload, null, 2), 'utf8');

  // Collect all files in header to rebuild archive
  const fileEntries = [];
  function collectFiles(node, prefix = '') {
    for (const [name, child] of Object.entries(node.files || {})) {
      const rel = prefix ? prefix + '/' + name : name;
      if (child.files) {
        collectFiles(child, rel);
      } else if (!child.unpacked) {
        fileEntries.push({
          rel,
          node: child,
          origOffset: parseInt(child.offset, 10),
          size: child.size
        });
      }
    }
  }
  collectFiles(header);
  fileEntries.sort((a, b) => a.origOffset - b.origOffset);

  // Files to replace or add
  const replacements = new Map();
  replacements.set('package.json', newPkgBuf);
  replacements.set(wrapperRelPath, wrapperBuf);
  replacements.set(MARKER_FILENAME, markerBuf);

  // Update header node entries
  setNode(header, wrapperRelPath, {
    size: wrapperBuf.length,
    offset: '0',
    integrity: computeIntegrity(wrapperBuf)
  });

  setNode(header, 'package.json', {
    size: newPkgBuf.length,
    offset: '0',
    integrity: computeIntegrity(newPkgBuf)
  });

  setNode(header, MARKER_FILENAME, {
    size: markerBuf.length,
    offset: '0',
    integrity: computeIntegrity(markerBuf)
  });

  // Recompute offsets
  let currentOffset = 0;
  const filesToWrite = [];

  for (const entry of fileEntries) {
    if (replacements.has(entry.rel)) {
      const buf = replacements.get(entry.rel);
      const node = getNode(header, entry.rel);
      node.offset = String(currentOffset);
      node.size = buf.length;
      node.integrity = computeIntegrity(buf);
      filesToWrite.push({ type: 'buffer', buf, rel: entry.rel });
      currentOffset += buf.length;
      replacements.delete(entry.rel);
    } else {
      entry.node.offset = String(currentOffset);
      filesToWrite.push({
        type: 'asar_slice',
        origStart: dataOffset + entry.origOffset,
        size: entry.size,
        rel: entry.rel
      });
      currentOffset += entry.size;
    }
  }

  // Any remaining new files (like wrapper.js if it wasn't in original asar)
  for (const [rel, buf] of replacements.entries()) {
    const node = getNode(header, rel);
    node.offset = String(currentOffset);
    node.size = buf.length;
    node.integrity = computeIntegrity(buf);
    filesToWrite.push({ type: 'buffer', buf, rel });
    currentOffset += buf.length;
  }

  // Serialize new header with 4-byte pickle alignment
  const newHeaderJson = JSON.stringify(header);
  const newHeaderBuf = Buffer.from(newHeaderJson, 'utf8');
  const padding = (4 - (newHeaderBuf.length % 4)) % 4;
  const payloadSize = 8 + newHeaderBuf.length + padding;

  const prefixBuf = Buffer.alloc(16);
  prefixBuf.writeUInt32LE(4, 0);
  prefixBuf.writeUInt32LE(payloadSize, 4);
  prefixBuf.writeUInt32LE(payloadSize - 4, 8);
  prefixBuf.writeUInt32LE(newHeaderBuf.length, 12);

  // Write new asar to temp file
  const tempAsarPath = asarPath + '.tmp-' + Date.now();
  const outFd = fs.openSync(tempAsarPath, 'w');
  const inFd = fs.openSync(asarPath, 'r');

  try {
    fs.writeSync(outFd, prefixBuf);
    fs.writeSync(outFd, newHeaderBuf);
    if (padding > 0) fs.writeSync(outFd, Buffer.alloc(padding));

    const CHUNK_SIZE = 4 * 1024 * 1024; // 4MB chunks
    const chunkBuf = Buffer.alloc(CHUNK_SIZE);

    for (const item of filesToWrite) {
      if (item.type === 'buffer') {
        fs.writeSync(outFd, item.buf);
      } else if (item.type === 'asar_slice') {
        let remaining = item.size;
        let pos = item.origStart;
        while (remaining > 0) {
          const toRead = Math.min(remaining, CHUNK_SIZE);
          fs.readSync(inFd, chunkBuf, 0, toRead, pos);
          fs.writeSync(outFd, chunkBuf, 0, toRead);
          pos += toRead;
          remaining -= toRead;
        }
      }
    }
  } finally {
    fs.closeSync(inFd);
    fs.closeSync(outFd);
  }

  // Backup original asar once. On macOS keep it out of the signed bundle (the 200+ MB file would
  // otherwise sit inside Claude.app and be re-signed along with it).
  const backupAsar = asarBackupPath(asarPath, options.runtimeDir);
  if (!fs.existsSync(backupAsar)) {
    fs.mkdirSync(path.dirname(backupAsar), { recursive: true });
    const origCandidate = asarPath + '.original';
    if (fs.existsSync(origCandidate) && tryLoadAsar(origCandidate)) {
      console.log('Creating safety backup from clean original:', backupAsar);
      fs.copyFileSync(origCandidate, backupAsar);
    } else {
      console.log('Creating safety backup:', backupAsar);
      fs.copyFileSync(asarPath, backupAsar);
    }
  }

  // Replace asar safely
  try {
    if (options.healMode && (options.isClaudeRunning || isClaudeRunning)({ healMode: true })) {
      throw new ClaudeRunningError();
    }
    if (os.platform() === 'darwin') fs.renameSync(tempAsarPath, asarPath);
    else safeReplaceAsar(tempAsarPath, asarPath, options);
    console.log('Patched app.asar successfully.');
  } finally {
    if (fs.existsSync(tempAsarPath)) {
      try { fs.unlinkSync(tempAsarPath); } catch {}
    }
  }

  // Seed copy next to asar: used as a fallback if the user-folder copy is ever missing.
  installExtensionFolder(path.join(resourcesDir, 'injected-extension'), extensionDir, options.healMode);

  return { asarPath, backupAsar, alreadyPatched: false };
}

function shouldIgnoreExtensionEntry(name) {
  const lower = name.toLowerCase();

  // OS metadata and thumbnail caches
  if (lower === '.ds_store' || lower === 'desktop.ini') return true;
  if (lower === 'thumbs.db' || lower.startsWith('thumbs.db')) return true;
  if (lower.startsWith('ehthumbs') && lower.endsWith('.db')) return true;
  if (name.startsWith('._')) return true;

  // Version control, dependency, and build scratch folders
  if (lower === '.git' || lower === '.github' || lower === 'node_modules') return true;

  // Repo-only folders and installer icons: never loaded by the extension, just more files for
  // Claude to carry and for antivirus to scan
  if (lower === 'tests' || lower === 'scripts' || lower === 'assets') return true;
  if (lower === 'installer' || lower === 'build' || lower === 'dist') return true;
  if (lower.endsWith('.icns') || lower.endsWith('.ico')) return true;

  // macOS app bundles (e.g. Install.app, Uninstall.app with Icon\r)
  if (lower.endsWith('.app')) return true;

  // Standalone installers, executables, scripts, and archives
  if (lower.endsWith('.bat') || lower.endsWith('.cmd') || lower.endsWith('.command') || lower.endsWith('.sh') || lower.endsWith('.ps1')) return true;
  if (lower.endsWith('.exe') || lower.endsWith('.zip') || lower.endsWith('.msix') || lower.endsWith('.dmg') || lower.endsWith('.pkg')) return true;

  // Patching scripts and repository documentation not needed by the extension runtime
  if (lower === 'desktop-injector.js') return true;
  if (['readme.md', 'privacy.md', 'license.md', 'security.md', 'contributing.md'].includes(lower)) return true;

  // Backups and temporary files
  if (lower.endsWith('.bak') || lower.endsWith('.tmp') || lower.endsWith('.swp')) return true;

  // Catch any filename containing Windows-illegal characters (\r, \n, :, *, ?, ", <, >, |)
  // This explicitly prevents crashes from macOS custom icon files (e.g. 'Icon\r')
  if (/[\r\n:*?"<>|]/.test(name)) return true;

  return false;
}

function cleanOsJunk(dir) {
  try {
    if (!fs.existsSync(dir)) return;
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      const lower = entry.name.toLowerCase();
      if (lower === 'thumbs.db' || lower.startsWith('thumbs.db') || lower === '.ds_store' || entry.name.startsWith('._')) {
        try { fs.rmSync(full, { force: true }); } catch {}
      } else if (entry.isDirectory() && entry.name !== '.git' && entry.name !== 'node_modules') {
        cleanOsJunk(full);
      }
    }
  } catch {}
}

function copyExtensionDirRecursive(srcDir, destDir) {
  if (!fs.existsSync(destDir)) {
    fs.mkdirSync(destDir, { recursive: true });
  }

  let entries = [];
  try {
    entries = fs.readdirSync(srcDir, { withFileTypes: true });
  } catch (err) {
    console.warn(`[Warning] Unable to read directory ${srcDir}: ${err.message}`);
    return;
  }

  for (const entry of entries) {
    const name = entry.name;
    if (shouldIgnoreExtensionEntry(name)) continue;

    const srcPath = path.join(srcDir, name);
    const destPath = path.join(destDir, name);

    try {
      if (entry.isDirectory()) {
        copyExtensionDirRecursive(srcPath, destPath);
      } else if (entry.isFile() || entry.isSymbolicLink()) {
        const parentDir = path.dirname(destPath);
        if (!fs.existsSync(parentDir)) {
          fs.mkdirSync(parentDir, { recursive: true });
        }
        fs.copyFileSync(srcPath, destPath);
      }
    } catch (err) {
      console.warn(`[Warning] Skipping non-essential file "${name}": ${err.message}`);
    }
  }
}

function installExtensionFolder(destExtDir, extensionDir, preserveSource = false) {
  console.log('Installing extension to:', destExtDir);

  // Clean junk like Thumbs.db from source folder if present
  if (!preserveSource) cleanOsJunk(extensionDir);

  // Remove previous injected-extension if present
  if (fs.existsSync(destExtDir)) {
    try {
      fs.rmSync(destExtDir, { recursive: true, force: true });
    } catch (err) {
      console.warn(`[Warning] Could not fully remove old extension folder: ${err.message}`);
    }
  }

  copyExtensionDirRecursive(extensionDir, destExtDir);

  // Ensure manifest.json in dest is the electron manifest
  const manifestElectron = path.join(destExtDir, 'manifest_electron.json');
  if (fs.existsSync(manifestElectron)) {
    try {
      fs.copyFileSync(manifestElectron, path.join(destExtDir, 'manifest.json'));
    } catch (err) {
      console.warn(`[Warning] Could not copy manifest_electron.json to manifest.json: ${err.message}`);
    }
  }

  // Ensure manifest.json exists in destination
  const manifestDest = path.join(destExtDir, 'manifest.json');
  if (!fs.existsSync(manifestDest)) {
    throw new Error(`Extension installation failed: manifest.json missing in ${destExtDir}`);
  }
}

// ─── User-folder install (the updateable half) ─────────────
//
// The extension and runtime live outside Claude.app so updates never modify the signed bundle.
// The bootstrap inside app.asar loads them from here, with the bundled copy as a fallback.

function readExtensionVersion(extensionDir) {
  for (const name of ['manifest.json', 'manifest_electron.json']) {
    try {
      const parsed = JSON.parse(fs.readFileSync(path.join(extensionDir, name), 'utf8'));
      if (parsed && parsed.version) return String(parsed.version);
    } catch {}
  }
  return null;
}

// Read only the two runtime helpers in heal mode. Payload installation never opens the agent.
function readHealRuntimeHelpers(sourceDir) {
  return RUNTIME_FILES.map(name => ({ name, bytes: fs.readFileSync(path.join(sourceDir, name)) }));
}

function installUserRuntime(extensionDir, options = {}) {
  const root = options.root || updater.ccuRoot();
  const destExtension = updater.extensionDir(root);
  const destRuntime = updater.runtimeDir(root);
  const samePayload = fs.existsSync(destExtension) &&
    fs.realpathSync(extensionDir) === fs.realpathSync(destExtension);

  // A repair already has the live extension. Never stage or swap it onto itself.
  if (samePayload) {
    if (options.healHelpers) {
      fs.mkdirSync(destRuntime, { recursive: true });
      for (const { name, bytes } of options.healHelpers) {
        fs.writeFileSync(path.join(destRuntime, name), bytes);
      }
    }
    return { root, extensionDir: destExtension, runtimeDir: destRuntime, version: readExtensionVersion(destExtension) };
  }

  for (const file of RUNTIME_FILES) {
    if (!fs.existsSync(path.join(extensionDir, file))) {
      throw new Error(`Installer is missing ${file}; re-download the installer.`);
    }
  }

  fs.mkdirSync(updater.tempDir(root), { recursive: true });
  const staging = fs.mkdtempSync(path.join(updater.tempDir(root), 'installer-'));
  try {
    const ext = updater.extensionDir(staging);
    const runtime = updater.runtimeDir(staging);
    installExtensionFolder(ext, extensionDir);
    fs.mkdirSync(runtime);
    for (const file of RUNTIME_FILES) {
      fs.copyFileSync(path.join(extensionDir, file), path.join(runtime, file));
    }
    const version = readExtensionVersion(ext);
    fs.writeFileSync(path.join(staging, 'version.json'), JSON.stringify({ version }));
    updater.applyUpdatePackage({ packageDir: staging, root });
    console.log('Installed tracker files to:', root);
    return { root, extensionDir: destExtension, runtimeDir: destRuntime, version };
  } finally {
    fs.rmSync(staging, { recursive: true, force: true });
  }
}

function unpatchAsar(asarPath) {
  const candidateBackups = [
    asarPath + '.original',
    asarPath + '.bak',
    asarPath + '.backup',
    asarBackupPath(asarPath)
  ];
  let backupToRestore = null;
  for (const candidate of candidateBackups) {
    if (fs.existsSync(candidate)) {
      const info = tryLoadAsar(candidate);
      if (info) {
        backupToRestore = candidate;
        const mainNode = getNode(info.header, info.pkg.main || 'index.js');
        let isPatched = false;
        if (mainNode) {
          const mainContent = readFileFromAsar(candidate, info.dataOffset, mainNode);
          if (mainContent && mainContent.toString('utf8').includes(MARKER)) {
            isPatched = true;
          }
        }
        if (!isPatched) break;
      }
    }
  }
  if (!backupToRestore) {
    throw new Error(`No valid backup file found for ${asarPath} (.original or .bak).`);
  }
  fs.copyFileSync(backupToRestore, asarPath);
  const resourcesDir = path.dirname(asarPath);
  const extDir = path.join(resourcesDir, 'injected-extension');
  if (fs.existsSync(extDir)) fs.rmSync(extDir, { recursive: true, force: true });

  // Restore .exe on Windows if backup exists
  if (os.platform() === 'win32') {
    const parentDir = path.dirname(resourcesDir);
    const candidates = [
      path.join(parentDir, 'Claude.exe'),
      path.join(path.dirname(parentDir), 'Claude.exe')
    ];
    for (const exe of candidates) {
      if (fs.existsSync(exe + '.bak')) {
        try { fs.copyFileSync(exe + '.bak', exe); } catch {}
      }
    }
  }

  console.log('Restored original app.asar from backup.');
}

// ─── ASAR Header Hash Computation ──────────────────────────

function computeAsarHeaderHash(asarPath) {
  const fd = fs.openSync(asarPath, 'r');
  const prefix = Buffer.alloc(16);
  fs.readSync(fd, prefix, 0, 16, 0);
  const jsonLen = prefix.readUInt32LE(12);
  const headerBuf = Buffer.alloc(jsonLen);
  fs.readSync(fd, headerBuf, 0, jsonLen, 16);
  fs.closeSync(fd);
  return crypto.createHash('sha256').update(headerBuf).digest('hex');
}

// ─── Windows: Update ASAR Integrity Hash & Fuses in Claude.exe ─────
//
// On Windows, Electron stores the expected ASAR header hash as a PE
// resource (type "INTEGRITY", name "ELECTRONASAR") inside the main .exe.
// The resource contains JSON like:
//   [{"file":"resources\\app.asar","alg":"sha256","value":"<64-char hex>"}]
//
// After we modify app.asar, the old hash no longer matches. We find the
// old hash string in the .exe binary and replace it with the new hash.
// We also flip the Electron fuses for double protection.
// This is zero-dependency — no resedit or PE parser needed.

function updateWindowsExeIntegrity(appPath, asarPath, options = {}) {
  if (os.platform() !== 'win32') return;
  const healMode = !!options.healMode;
  const checkRunning = options.isClaudeRunning || isClaudeRunning;

  const newHash = computeAsarHeaderHash(asarPath);
  let oldHash = null;
  const bakAsar = asarPath + '.bak';
  if (fs.existsSync(bakAsar)) {
    try {
      oldHash = computeAsarHeaderHash(bakAsar);
    } catch {}
  }

  // Find Claude.exe
  function findExe(dir, depth = 3) {
    if (!fs.existsSync(dir) || depth < 0) return null;
    for (const c of [path.join(dir, 'Claude.exe'), path.join(dir, 'app', 'Claude.exe')]) {
      if (fs.existsSync(c)) return c;
    }
    try {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        if (entry.isDirectory() && !['node_modules', 'injected-extension'].includes(entry.name)) {
          const res = findExe(path.join(dir, entry.name), depth - 1);
          if (res) return res;
        }
      }
    } catch {}
    return null;
  }

  const exePath = findExe(appPath);
  if (!exePath) {
    console.warn('Could not find Claude.exe — skipping ASAR integrity hash update.');
    return;
  }

  console.log(`Updating ASAR integrity in ${path.basename(exePath)} ...`);

  // Backup the exe
  const bakPath = exePath + '.bak';
  if (!fs.existsSync(bakPath)) {
    try { fs.copyFileSync(exePath, bakPath); } catch {}
  }

  const exeBuf = fs.readFileSync(exePath);
  let replaced = false;

  // 1. If oldHash is known from app.asar.bak, search and replace it across the whole exe
  if (oldHash && oldHash.length === 64) {
    const oldBuf = Buffer.from(oldHash, 'ascii');
    const newBuf = Buffer.from(newHash, 'ascii');
    let pos = 0;
    while ((pos = exeBuf.indexOf(oldBuf, pos)) !== -1) {
      newBuf.copy(exeBuf, pos);
      console.log(`  Replaced integrity hash in exe: ${oldHash} -> ${newHash}`);
      replaced = true;
      pos += 64;
    }
  }

  // 2. Search for integrity JSON block anywhere in the binary ("value":"<64 hex>")
  const patterns = [
    Buffer.from('"value":"'),
    Buffer.from('"hash":"')
  ];
  for (const pat of patterns) {
    let pos = 0;
    while ((pos = exeBuf.indexOf(pat, pos)) !== -1) {
      const hashStart = pos + pat.length;
      if (hashStart + 64 <= exeBuf.length) {
        const candidate = exeBuf.slice(hashStart, hashStart + 64).toString('ascii');
        if (/^[0-9a-fA-F]{64}$/.test(candidate) && candidate.toLowerCase() !== newHash.toLowerCase()) {
          console.log(`  Found integrity hash in resource: ${candidate}`);
          console.log(`  Replacing with: ${newHash}`);
          Buffer.from(newHash, 'ascii').copy(exeBuf, hashStart);
          replaced = true;
        }
      }
      pos += pat.length;
    }
  }

  // 3. Fallback: Search near "app.asar" for any 64-char hex
  const asarRef = Buffer.from('app.asar');
  let asarPos = 0;
  while ((asarPos = exeBuf.indexOf(asarRef, asarPos)) !== -1) {
    const region = exeBuf.slice(asarPos, Math.min(exeBuf.length, asarPos + 512));
    const regionStr = region.toString('ascii');
    const hexMatch = regionStr.match(/([0-9a-fA-F]{64})/);
    if (hexMatch && hexMatch[1].toLowerCase() !== newHash.toLowerCase()) {
      const hashOffset = asarPos + regionStr.indexOf(hexMatch[1]);
      console.log(`  Found hash near app.asar: ${hexMatch[1]}`);
      console.log(`  Replacing with: ${newHash}`);
      Buffer.from(newHash, 'ascii').copy(exeBuf, hashOffset);
      replaced = true;
    }
    asarPos += asarRef.length;
  }

  // 4. Also flip Electron Fuses (double protection)
  const sentinel = Buffer.from('dL7pKGdnNz796PbbjQWNKmHXBZaB9tsX');
  const idx = exeBuf.indexOf(sentinel);
  if (idx !== -1) {
    const version = exeBuf[idx + sentinel.length];
    const wireLen = exeBuf[idx + sentinel.length + 1];
    if (version === 1 && wireLen >= 5) {
      const fuse4Pos = idx + sentinel.length + 2 + 4; // EnableEmbeddedAsarIntegrityValidation
      if (exeBuf[fuse4Pos] === 0x31) {
        exeBuf[fuse4Pos] = 0x30; // disable
        console.log('  Disabled EnableEmbeddedAsarIntegrityValidation fuse');
        replaced = true;
      }
      if (wireLen >= 6) {
        const fuse5Pos = idx + sentinel.length + 2 + 5; // OnlyLoadAppFromAsar
        if (exeBuf[fuse5Pos] === 0x31) {
          exeBuf[fuse5Pos] = 0x30; // disable
          console.log('  Disabled OnlyLoadAppFromAsar fuse');
          replaced = true;
        }
      }
    }
  }

  if (replaced) {
    let attempts = 0;
    while (true) {
      try {
        if (healMode && checkRunning({ healMode: true })) throw new ClaudeRunningError();
        fs.writeFileSync(exePath, exeBuf);
        console.log('  Updated ASAR integrity in exe successfully.');
        break;
      } catch (err) {
        if (err instanceof ClaudeRunningError) throw err;
        attempts++;
        if (attempts >= 4) {
          console.warn(`  Warning: Could not write updated integrity to ${path.basename(exePath)} (${err.message}). Continuing...`);
          break;
        }
        if (healMode) {
          if (checkRunning({ healMode: true })) throw new ClaudeRunningError();
        } else {
          closeRunningClaude();
        }
        const end = Date.now() + 300;
        while (Date.now() < end) {}
      }
    }
  } else {
    console.warn('  Notice: Could not locate integrity hash pattern in exe.');
  }
}

// ─── macOS Info.plist ElectronAsarIntegrity & Code Signing ──

function checkMacBundleOwner(appPath) {
  const owner = fs.statSync(appPath).uid;
  if (owner !== process.geteuid()) {
    throw new Error(`Claude.app is owned by UID ${owner}, but the installer is running as UID ${process.geteuid()}. Run the installer as the app's owner, without sudo.`);
  }
}

function checkMacBundleAccess({ appPath, asarPath }) {
  checkMacBundleOwner(appPath);
  fs.accessSync(path.dirname(asarPath), fs.constants.W_OK);
  for (const file of [asarPath, path.join(appPath, 'Contents', 'Info.plist')]) {
    fs.closeSync(fs.openSync(file, 'r+'));
  }
}

function readInfoPlistHash(appPath) {
  try {
    const infoPlist = path.join(appPath, 'Contents', 'Info.plist');
    const value = execFileSync('/usr/libexec/PlistBuddy', [
      '-c',
      'Print :ElectronAsarIntegrity:Resources/app.asar:hash',
      infoPlist
    ], { encoding: 'utf8' }).trim();
    return value || null;
  } catch {
    return null;
  }
}

function updateInfoPlistHash(appPath, asarPath) {
  if (os.platform() !== 'darwin') return;
  const infoPlist = path.join(appPath, 'Contents', 'Info.plist');
  if (!fs.existsSync(infoPlist)) {
    throw new Error(`Info.plist not found at ${infoPlist}`);
  }

  // Captured before the write: older builds embed this value, and patchElectronIntegrityDigest
  // needs it to find the fingerprint that must be rewritten.
  const oldHash = readInfoPlistHash(appPath);
  const headerHash = computeAsarHeaderHash(asarPath);
  console.log(`Updating ElectronAsarIntegrity in Info.plist to: ${headerHash}`);

  try {
    execFileSync('/usr/libexec/PlistBuddy', [
      '-c',
      `Set :ElectronAsarIntegrity:Resources/app.asar:hash ${headerHash}`,
      '-c',
      'Save',
      infoPlist
    ]);
  } catch {
    try {
      execFileSync('/usr/libexec/PlistBuddy', [
        '-c',
        `Add :ElectronAsarIntegrity:Resources/app.asar:hash string ${headerHash}`,
        '-c',
        'Save',
        infoPlist
      ]);
    } catch (e) {
      throw new Error(`Failed to write ElectronAsarIntegrity to Info.plist: ${e.message}`);
    }
  }

  verifyInfoPlistHash(appPath, asarPath);
  return oldHash;
}

function verifyInfoPlistHash(appPath, asarPath) {
  const infoPlist = path.join(appPath, 'Contents', 'Info.plist');
  const readBack = execFileSync('/usr/libexec/PlistBuddy', [
    '-c',
    'Print :ElectronAsarIntegrity:Resources/app.asar:hash',
    infoPlist
  ], { encoding: 'utf8' }).trim();

  const headerHash = computeAsarHeaderHash(asarPath);
  console.log(`ASAR header SHA256: ${headerHash}\nInfo.plist SHA256:  ${readBack}`);
  if (readBack !== headerHash) {
    throw new Error(
      `ElectronAsarIntegrity verification mismatch in Info.plist: expected "${headerHash}", read back "${readBack}"`
    );
  }
  console.log('Verified ElectronAsarIntegrity in Info.plist matches asar header hash.');
}

// ── Mac re-signing ──────────────────────────────────────────
//
// Patching app.asar and Info.plist breaks Anthropic's signature, so the bundle is re-signed ad-hoc.
// A plain `codesign --deep --sign -` also throws away every entitlement, and Claude checks for
// com.apple.security.virtualization before starting Cowork's VM: without it Cowork (local file
// access, "organize my folder", ...) is silently switched off - Claude's log shows
// "macOS VM-support probe: entitlement_missing". So each component gets its own entitlements back.
//
// Restricted entitlements (keychain groups, app/team identifiers) can only be claimed by
// Anthropic's certificate; macOS kills an ad-hoc process that claims them (verified: SIGKILL at
// launch), so those stay dropped - which the old re-sign already did implicitly.
const RESTRICTED_ENTITLEMENT = (key) =>
  key === 'keychain-access-groups' ||
  key === 'application-identifier' ||
  key === 'com.apple.application-identifier' ||
  key === 'com.apple.security.application-groups' ||
  key.startsWith('com.apple.developer.');

// Fallbacks for a bundle that was already stripped by an earlier install (nothing left to read).
// Taken from the official Claude 2.2553.1 signature, restricted keys removed.
const DEVICE_ENTITLEMENTS = {
  'com.apple.security.virtualization': true,
  'com.apple.security.cs.allow-jit': true,
  'com.apple.security.automation.apple-events': true,
  'com.apple.security.device.audio-input': true,
  'com.apple.security.device.camera': true,
  'com.apple.security.device.bluetooth': true,
  'com.apple.security.device.usb': true,
  'com.apple.security.device.print': true,
  'com.apple.security.personal-information.location': true,
  'com.apple.security.personal-information.photos-library': true
};
const DEFAULT_ENTITLEMENTS = {
  '': DEVICE_ENTITLEMENTS, // the main app
  'Claude Helper.app': DEVICE_ENTITLEMENTS,
  'Claude Helper (GPU).app': { 'com.apple.security.cs.allow-jit': true },
  'Claude Helper (Renderer).app': { 'com.apple.security.cs.allow-jit': true },
  'Claude Helper (Plugin).app': {
    'com.apple.security.cs.allow-jit': true,
    'com.apple.security.cs.allow-unsigned-executable-memory': true,
    'com.apple.security.cs.disable-library-validation': true
  }
};

function readEntitlements(codePath) {
  try {
    const xml = execFileSync('codesign', ['-d', '--entitlements', '-', '--xml', codePath], { stdio: ['ignore', 'pipe', 'ignore'] });
    if (!xml || !xml.length) return null;
    const json = execFileSync('plutil', ['-convert', 'json', '-o', '-', '-'], { input: xml });
    const parsed = JSON.parse(json.toString('utf8'));
    return parsed && Object.keys(parsed).length ? parsed : null;
  } catch {
    return null;
  }
}

function withoutRestricted(entitlements) {
  const out = {};
  for (const [key, value] of Object.entries(entitlements || {})) {
    if (!RESTRICTED_ENTITLEMENT(key)) out[key] = value;
  }
  return out;
}

function signWithEntitlements(codePath, entitlements, requirement = null) {
  const tmpJson = path.join(os.tmpdir(), `ccu-ent-${process.pid}-${Date.now()}.plist`);
  try {
    fs.writeFileSync(tmpJson, JSON.stringify(entitlements));
    execFileSync('plutil', ['-convert', 'xml1', tmpJson]);
    const reqArgs = requirement ? ['-r', requirement] : [];
    execFileSync('codesign', ['--force', '--sign', '-', ...reqArgs, '--entitlements', tmpJson, codePath], { stdio: 'inherit' });
  } finally {
    try { fs.rmSync(tmpJson, { force: true }); } catch {}
  }
}

// Claude keeps its cookie/session encryption key in the login keychain ("Claude Safe Storage") and
// reads it on the main thread at startup. The keychain only hands it over silently to code matching
// the requirement it trusted. An ad-hoc signature's default requirement is its cdhash, which changes
// on every install, so after each install macOS put up an access prompt on launch - frequently behind
// the window - and Claude sat on a black screen until someone found and answered it. Pinning the
// requirement to the bundle identifier makes one "Always Allow" survive later installs and updates.
function stableDesignatedRequirement(appPath) {
  try {
    const id = execFileSync('/usr/libexec/PlistBuddy', ['-c', 'Print :CFBundleIdentifier', path.join(appPath, 'Contents', 'Info.plist')], { encoding: 'utf8' }).trim();
    return /^[A-Za-z0-9.-]+$/.test(id) ? `=designated => identifier "${id}"` : null;
  } catch {
    return null;
  }
}

// Signs only the code that loads the modified framework and archive. Squirrel, Mantle and
// ReactiveObjC keep Anthropic's signatures so ShipIt can still install Claude updates.
function signMacNative(appPath) {
  const frameworksDir = path.join(appPath, 'Contents', 'Frameworks');
  const helpers = fs.readdirSync(frameworksDir).filter(name => name.endsWith('.app'));
  console.log('Removing quarantine from modified code...');
  execFileSync('xattr', ['-dr', 'com.apple.quarantine', appPath]);
  for (const name of helpers) {
    const codePath = path.join(frameworksDir, name);
    const entitlements = withoutRestricted(readEntitlements(codePath) || DEFAULT_ENTITLEMENTS[name] || {});
    signWithEntitlements(codePath, entitlements);
    console.log(`Re-signed ${name}`);
  }
  const framework = path.join(frameworksDir, 'Electron Framework.framework');
  execFileSync('codesign', ['--force', '--sign', '-', framework], { stdio: 'inherit' });
  console.log('Re-signed Electron Framework.framework');
  const entitlements = withoutRestricted(readEntitlements(appPath) || DEVICE_ENTITLEMENTS);
  signWithEntitlements(appPath, entitlements, stableDesignatedRequirement(appPath));
  execFileSync('codesign', ['--verify', '--deep', '--strict', appPath], { stdio: 'inherit' });
  if (!hasSignedMacUpdater(appPath)) throw new Error('Claude updater components did not retain their Anthropic signatures.');
  verifyInfoPlistHash(appPath, path.join(appPath, 'Contents', 'Resources', 'app.asar'));
}

function signMac(appPath) {
  if (os.platform() !== 'darwin') return;

  // Only app.asar and Info.plist changed. Signing nested code breaks ShipIt's library validation.
  const entitlements = withoutRestricted(readEntitlements(appPath) || DEVICE_ENTITLEMENTS);
  execFileSync('xattr', ['-dr', 'com.apple.quarantine', appPath]);
  signWithEntitlements(appPath, entitlements, stableDesignatedRequirement(appPath));
  if (!hasSignedMacUpdater(appPath)) throw new Error('Claude updater components did not retain their Anthropic signatures.');
  verifyMacSignature(appPath, path.join(appPath, 'Contents', 'Resources', 'app.asar'));

  try {
    const dr = spawnSync('codesign', ['-d', '-r-', appPath], { encoding: 'utf8' }).stderr || '';
    if (/designated => identifier /.test(dr)) {
      console.log('Verified: stable signing requirement set (keychain access survives future updates).');
    } else {
      console.warn('[Warning] Signing requirement is not stable - macOS may ask for keychain access after each update.');
    }
  } catch {}

  const finalEntitlements = readEntitlements(appPath) || {};
  if (finalEntitlements['com.apple.security.virtualization']) {
    console.log('Verified: virtualization entitlement present (Cowork can start its VM).');
  } else {
    console.warn('[Warning] Virtualization entitlement missing after re-signing - Cowork file access will be unavailable.');
  }
}

function verifyMacSignature(appPath, asarPath) {
  console.log('Verifying macOS signature...');
  execFileSync('codesign', ['--verify', '--deep', '--strict', '--verbose=2', appPath], { stdio: 'inherit' });

  const details = spawnSync('codesign', ['-dv', appPath], { encoding: 'utf8' });
  if (details.error) throw details.error;
  const signature = details.stdout + details.stderr;
  process.stdout.write(signature);
  if (details.status !== 0 || !/^Signature=adhoc$/m.test(signature) || /^TeamIdentifier=Q6L2SF6YDW$/m.test(signature)) {
    throw new Error('Expected an ad-hoc signature without the original Anthropic TeamIdentifier.');
  }

  verifyInfoPlistHash(appPath, asarPath);

  const attributes = execFileSync('xattr', ['-lr', appPath], { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 });
  const quarantine = attributes.split('\n').filter(line => line.includes('quarantine'));
  if (quarantine.length) {
    throw new Error(`Quarantine attributes remain:\n${quarantine.join('\n')}`);
  }
  console.log('xattr -lr | grep quarantine: no matches');
}

// ─── macOS Leftover Cleanup ─────────────────────────────────

function cleanupMacLeftovers(appPath) {
  if (os.platform() !== 'darwin') return;

  // 1. Drop an update staged before this install: it was downloaded for the bundle being replaced
  // (~380 MB), and Claude downloads a fresh one on its next update check anyway.
  const home = os.homedir();
  const shipItCacheDir = path.join(home, 'Library', 'Caches', 'com.anthropic.claudefordesktop.ShipIt');
  try {
    if (fs.existsSync(shipItCacheDir)) {
      for (const item of fs.readdirSync(shipItCacheDir)) {
        try { fs.rmSync(path.join(shipItCacheDir, item), { recursive: true, force: true }); } catch {}
      }
    }
  } catch {}

  // 2. Remove obsolete LaunchAgents that previously ran legacy patch engines on reboot
  const launchAgentsDir = path.join(home, 'Library', 'LaunchAgents');
  const obsoletePlists = [
    'com.abdullah.claude-count-usage.plist',
    'com.local.claude-desktop-injector.watcher.plist'
  ];
  for (const plistName of obsoletePlists) {
    const plistFile = path.join(launchAgentsDir, plistName);
    if (fs.existsSync(plistFile)) {
      try { execFileSync('launchctl', ['unload', plistFile], { stdio: 'ignore' }); } catch {}
      try { fs.rmSync(plistFile, { force: true }); } catch {}
      console.log(`Cleaned up obsolete launch agent: ${plistName}`);
    }
  }

}

// ─── Windows Start Menu & Desktop Shortcut Creation ────────

function setupWindowsShortcuts(appPath) {
  if (os.platform() !== 'win32') return;

  function findExe(dir, depth = 3) {
    if (!fs.existsSync(dir) || depth < 0) return null;
    const candidates = [
      path.join(dir, 'Claude.exe'),
      path.join(dir, 'app', 'Claude.exe')
    ];
    for (const c of candidates) {
      if (fs.existsSync(c)) return c;
    }
    try {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        if (entry.isDirectory() && !['node_modules', 'injected-extension'].includes(entry.name)) {
          const res = findExe(path.join(dir, entry.name), depth - 1);
          if (res) return res;
        }
      }
    } catch {}
    return null;
  }

  const exePath = findExe(appPath);
  if (!exePath) {
    console.warn('Notice: Could not locate Claude.exe to create shortcut.');
    return;
  }

  console.log('Creating Windows Start Menu and Desktop shortcuts for Claude...');
  const appData = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
  const userProfile = process.env.USERPROFILE || os.homedir();

  const startMenuDir = path.join(appData, 'Microsoft', 'Windows', 'Start Menu', 'Programs');
  const desktopDir = path.join(userProfile, 'Desktop');

  const startMenuLnk = path.join(startMenuDir, 'Claude.lnk');
  const desktopLnk = path.join(desktopDir, 'Claude.lnk');
  const exeDir = path.dirname(exePath);

  try {
    fs.mkdirSync(startMenuDir, { recursive: true });
    const psScript = `
$ws = New-Object -ComObject WScript.Shell
$s1 = $ws.CreateShortcut('${startMenuLnk.replace(/'/g, "''")}')
$s1.TargetPath = '${exePath.replace(/'/g, "''")}'
$s1.WorkingDirectory = '${exeDir.replace(/'/g, "''")}'
$s1.IconLocation = '${exePath.replace(/'/g, "''")},0'
$s1.Description = 'Claude Desktop'
$s1.Save()

$s2 = $ws.CreateShortcut('${desktopLnk.replace(/'/g, "''")}')
$s2.TargetPath = '${exePath.replace(/'/g, "''")}'
$s2.WorkingDirectory = '${exeDir.replace(/'/g, "''")}'
$s2.IconLocation = '${exePath.replace(/'/g, "''")},0'
$s2.Description = 'Claude Desktop'
$s2.Save()
`;
    execFileSync('powershell.exe', ['-NoProfile', '-Command', psScript], { windowsHide: true });
    console.log('Created Start Menu shortcut (Windows Search will now find Claude).');
  } catch (err) {
    console.warn('Could not create shortcut:', err.message);
  }
}

// ─── High-Level CLI Actions ─────────────────────────────────

// Chromium keeps an extension's registered service worker, and serves its cached script, across
// app restarts. After an update that changes background.js, Claude Desktop would otherwise keep
// running the old cached background. The shared implementation lives in ccu-update.js so the
// in-app updater clears exactly the same cache.
function clearServiceWorkerCache() {
  const cleared = updater.clearServiceWorkerCache();
  for (const dir of cleared) console.log('Cleared cached service workers:', dir);
}

function macInstallAction(installed, latest, healthy) {
  if (!installed) return 'download';
  if (!/^\d+(?:\.\d+)+$/.test(installed)) throw new Error(`Unrecognized installed Claude version: ${installed}`);
  const order = installed.localeCompare(latest, 'en', { numeric: true });
  if (order > 0 && !healthy) throw new Error(`Cannot repair ${installed} from older release ${latest}. No downgrade performed.`);
  return order < 0 || !healthy ? 'download' : 'reuse';
}

function captureCommand(command, args) {
  try {
    const result = spawnSync(command, args, { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 });
    return `${result.stdout || ''}${result.stderr || ''}`.trim();
  } catch (error) {
    return `Could not run ${command}: ${error.message}`;
  }
}

// A launch that aborts inside Electron (integrity mismatch, a broken signature) exits before any
// window appears, which the installer used to report as success. Start the new bundle once, watch
// it and its log, then kill it. Staying alive counts as success: on a first install Claude may be
// waiting behind the "Claude Safe Storage" keychain prompt, which is not a launch failure.
async function launchSelfTest(appPath) {
  if (os.platform() !== 'darwin') return { ok: true, exitCode: null, signal: null, log: '', skipped: true };
  if (process.env.CCU_SKIP_SELFTEST === '1') {
    console.warn('Skipping the Claude launch self-test (CCU_SKIP_SELFTEST=1).');
    return { ok: true, exitCode: null, signal: null, log: '', skipped: true };
  }

  const executable = path.join(appPath, 'Contents', 'MacOS', 'Claude');
  if (!fs.existsSync(executable)) {
    return { ok: false, exitCode: null, signal: null, log: `Missing executable: ${executable}` };
  }

  closeRunningClaude();
  for (let i = 0; i < 50 && spawnSync('pgrep', ['-x', 'Claude']).status === 0; i++) {
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  if (spawnSync('pgrep', ['-x', 'Claude']).status === 0) {
    return { ok: false, exitCode: null, signal: null, log: 'Claude was still running; the launch self-test could not start.' };
  }

  const logPath = path.join(os.tmpdir(), `ccu-launch-${process.pid}-${Date.now()}.log`);
  const fd = fs.openSync(logPath, 'w');
  let child;
  try {
    child = spawn(executable, [], { detached: true, stdio: ['ignore', fd, fd] });
  } finally {
    fs.closeSync(fd);
  }

  let spawnError = null;
  child.once('error', (error) => { spawnError = error; });
  child.unref();

  await new Promise(resolve => setTimeout(resolve, 12000));

  const log = fs.existsSync(logPath) ? fs.readFileSync(logPath, 'utf8') : '';
  const alive = !spawnError && child.exitCode === null && child.signalCode === null;
  const fatal = /FATAL|Integrity|Check failed|Trace\/BPT|Assertion/.test(log);
  const exitCode = child.exitCode;
  const signal = child.signalCode;

  try { spawnSync('pkill', ['-f', `${appPath}/Contents`], { stdio: 'ignore' }); } catch {}
  for (let i = 0; i < 50 && spawnSync('pgrep', ['-f', `${appPath}/Contents`]).status === 0; i++) {
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  try { fs.rmSync(logPath, { force: true }); } catch {}

  return { ok: alive && !fatal, exitCode, signal, log };
}

function saveCrashEvidence(appPath, selfTestResult) {
  const evidencePath = path.join(os.homedir(), 'ccu-install-crash.log');
  const sections = [];

  sections.push('=== macOS version ===\n' + captureCommand('sw_vers', []));
  sections.push('=== Architecture ===\n' + captureCommand('uname', ['-m']));
  sections.push('=== Claude version ===\n' + (macVersion(appPath) || 'unknown'));
  sections.push('=== codesign details ===\n' + captureCommand('codesign', ['-dvvv', '--entitlements', '-', appPath]));
  sections.push('=== codesign verify ===\n' + captureCommand('codesign', ['--verify', '--deep', '--strict', '--verbose=4', appPath]));
  sections.push('=== Launch self-test log ===\n' + (selfTestResult?.log || ''));

  let report = '';
  try {
    const reportsDir = path.join(os.homedir(), 'Library', 'Logs', 'DiagnosticReports');
    const cutoff = Date.now() - 5 * 60 * 1000;
    const newest = fs.readdirSync(reportsDir)
      .filter(name => /^Claude.*\.(ips|crash)$/i.test(name))
      .map(name => {
        const fullPath = path.join(reportsDir, name);
        return { fullPath, mtimeMs: fs.statSync(fullPath).mtimeMs };
      })
      .filter(entry => entry.mtimeMs >= cutoff)
      .sort((a, b) => b.mtimeMs - a.mtimeMs)[0];
    if (newest) {
      report = fs.readFileSync(newest.fullPath, 'utf8').split(/\r?\n/).slice(0, 200).join('\n');
    }
  } catch {}
  sections.push('=== Latest crash report ===\n' + (report || 'No recent Claude crash report found'));

  try {
    fs.writeFileSync(evidencePath, sections.join('\n\n') + '\n', { mode: 0o600 });
    console.log(`Crash evidence written to ${evidencePath}`);
  } catch (error) {
    console.warn(`Could not write crash evidence to ${evidencePath}: ${error.message}`);
  }
  return evidencePath;
}

function verifyMacHealStatic({
  appPath,
  asarPath,
  expectedPatchVersion = PATCH_VERSION,
  checkPatchFn = checkPatch,
  readPlistHashFn = readInfoPlistHash,
  computeHashFn = computeAsarHeaderHash,
  codesignFn = (target) => spawnSync('codesign', ['--verify', '--deep', '--strict', target], { encoding: 'utf8' }),
} = {}) {
  const markerCheck = checkPatchFn({ asarPath, expectedPatchVersion });
  if (!markerCheck || markerCheck.state !== 'patched') {
    const state = markerCheck ? markerCheck.state : 'unknown';
    const details = markerCheck ? markerCheck.details : 'no result';
    return { ok: false, failedCheck: 'marker', reason: `checkPatch returned ${state}: ${details}` };
  }

  let plistHash = null;
  let headerHash = null;
  try {
    plistHash = readPlistHashFn(appPath);
    headerHash = computeHashFn(asarPath);
  } catch (err) {
    return { ok: false, failedCheck: 'plist-integrity', reason: `Integrity hash check failed: ${err.message || err}` };
  }
  if (!plistHash || !headerHash || String(plistHash).toLowerCase() !== String(headerHash).toLowerCase()) {
    return {
      ok: false,
      failedCheck: 'plist-integrity',
      reason: `Info.plist ElectronAsarIntegrity (${plistHash || 'missing'}) does not match ASAR header hash (${headerHash || 'missing'})`,
    };
  }

  let codesignResult = null;
  try {
    codesignResult = codesignFn(appPath);
  } catch (err) {
    return { ok: false, failedCheck: 'codesign', reason: `codesign verify threw: ${err.message || err}` };
  }
  const status = typeof codesignResult === 'number' ? codesignResult : codesignResult?.status;
  if (status !== 0) {
    return { ok: false, failedCheck: 'codesign', reason: `codesign --verify --deep --strict exited with status ${status}` };
  }

  return { ok: true };
}

function finalizeMacHealInstall({
  appPath,
  asarPath,
  previous,
  stage,
  exists,
  expectedPatchVersion = PATCH_VERSION,
  fsImpl = fs,
  checkPatchFn = checkPatch,
  readPlistHashFn = readInfoPlistHash,
  computeHashFn = computeAsarHeaderHash,
  codesignFn,
  notifyFn = notify,
  cleanupFn = cleanupMacLeftovers,
  logError = (msg) => console.error(msg),
} = {}) {
  const staticCheck = verifyMacHealStatic({
    appPath,
    asarPath,
    expectedPatchVersion,
    checkPatchFn,
    readPlistHashFn,
    computeHashFn,
    codesignFn,
  });
  if (!staticCheck.ok) {
    const failedApp = path.join(stage, 'failed.app');
    fsImpl.renameSync(appPath, failedApp);
    if (exists) fsImpl.renameSync(previous, appPath);
    logError(`macOS heal static verification failed (${staticCheck.failedCheck}): ${staticCheck.reason}`);
    notifyFn(NOTIFY_TITLE, NOTIFY_FAILED);
    const err = new Error(`macOS heal static verification failed (${staticCheck.failedCheck}). Rolled back.`);
    err.exitCode = 1;
    err.failedCheck = staticCheck.failedCheck;
    err.reason = staticCheck.reason;
    throw err;
  }
  cleanupFn(appPath);
  notifyFn(NOTIFY_TITLE, NOTIFY_RESTORED);
  return { ok: true };
}

function safeRealpath(targetPath, realpathFn = fs.realpathSync) {
  const resolved = path.resolve(targetPath);
  try {
    return realpathFn(resolved);
  } catch {
    return resolved;
  }
}

function isSameOrNestedPath(a, b) {
  const segsA = path.resolve(a).toLowerCase().split(path.sep).filter(Boolean);
  const segsB = path.resolve(b).toLowerCase().split(path.sep).filter(Boolean);
  const minLen = Math.min(segsA.length, segsB.length);
  for (let i = 0; i < minLen; i++) {
    if (segsA[i] !== segsB[i]) return false;
  }
  return true;
}

function resolveHealOverrides({
  appPath = null,
  allowReal = false,
  env = process.env,
  homedir = os.homedir(),
  realpath = fs.realpathSync,
} = {}) {
  if (!appPath) {
    return {
      ok: true,
      enabled: false,
      appPath: null,
      runtimeDir: null,
      assumeNotRunning: false,
      forceVerifyFail: null,
    };
  }

  const resolvedAppPath = path.resolve(appPath);
  const canonicalAppPath = safeRealpath(resolvedAppPath, realpath);
  const realTargets = [
    '/Applications/Claude.app',
    path.join(homedir, 'Applications', 'Claude.app'),
  ];
  const forbidden = new Set();
  for (const target of realTargets) {
    const resolvedTarget = path.resolve(target);
    forbidden.add(resolvedTarget.toLowerCase());
    forbidden.add(safeRealpath(resolvedTarget, realpath).toLowerCase());
  }

  const isRealTarget = forbidden.has(resolvedAppPath.toLowerCase()) || forbidden.has(canonicalAppPath.toLowerCase());
  if (isRealTarget && !allowReal) {
    return {
      ok: false,
      enabled: true,
      appPath: resolvedAppPath,
      error: `Refusing to run --heal --app-path against real Claude.app (${resolvedAppPath}). Pass --i-know-this-is-real to override.`,
    };
  }

  const rawRuntimeDir = env && typeof env.CCU_RUNTIME_DIR === 'string' ? env.CCU_RUNTIME_DIR.trim() : '';
  let runtimeDir = null;
  if (!rawRuntimeDir) {
    if (!allowReal) {
      return {
        ok: false,
        enabled: true,
        appPath: resolvedAppPath,
        error: 'Refusing to run --heal --app-path without CCU_RUNTIME_DIR. Set CCU_RUNTIME_DIR to an isolated temporary folder, or pass --i-know-this-is-real to override.',
      };
    }
  } else {
    const resolvedRuntimeDir = path.resolve(rawRuntimeDir);
    const canonicalRuntimeDir = safeRealpath(resolvedRuntimeDir, realpath);
    const realRuntimeDir = path.resolve(path.join(homedir, 'Library', 'Application Support', 'ClaudeCountUsage'));
    const canonicalRealRuntimeDir = safeRealpath(realRuntimeDir, realpath);
    const candidateRuntimeDirs = [resolvedRuntimeDir, canonicalRuntimeDir];
    const forbiddenRuntimeDirs = [realRuntimeDir, canonicalRealRuntimeDir];
    const isRealRuntime = candidateRuntimeDirs.some(candidate =>
      forbiddenRuntimeDirs.some(forbidden => isSameOrNestedPath(candidate, forbidden))
    );
    if (isRealRuntime && !allowReal) {
      return {
        ok: false,
        enabled: true,
        appPath: resolvedAppPath,
        error: `Refusing to run --heal --app-path with CCU_RUNTIME_DIR equal to, inside, or containing real ClaudeCountUsage (${resolvedRuntimeDir}). Pass --i-know-this-is-real to override.`,
      };
    }
    runtimeDir = resolvedRuntimeDir;
  }

  return {
    ok: true,
    enabled: true,
    appPath: resolvedAppPath,
    runtimeDir,
    assumeNotRunning: !!(env && env.CCU_ASSUME_NOT_RUNNING === '1'),
    forceVerifyFail: env && env.CCU_FORCE_VERIFY_FAIL ? String(env.CCU_FORCE_VERIFY_FAIL).trim() : null,
  };
}

async function installMacDesktop(extensionDir, options = {}) {
  const healMode = !!options.healMode;
  const checkRunning = options.isClaudeRunning || isClaudeRunning;
  if (healMode && checkRunning({ healMode: true })) throw new ClaudeRunningError();
  // Local-testing installers (install-v2) patch whatever Claude Desktop is already installed:
  // no release feed lookup, no download, no version comparison.
  const appPathOverride = options.appPath || null;
  const redirected = !!appPathOverride;
  const skipVersionCheck = process.env.CCU_SKIP_VERSION_CHECK === '1' || healMode || redirected;
  let appPath = appPathOverride || MAC_APP_PATHS.find(p => fs.existsSync(p));
  if (!appPath) {
    if (skipVersionCheck) {
      throw new Error('No existing Claude Desktop found. This installer patches the installed app and does not download one.');
    }
    try { fs.accessSync('/Applications', fs.constants.W_OK); appPath = MAC_APP_PATHS[0]; }
    catch { appPath = MAC_APP_PATHS[1]; }
  }
  if (redirected && !fs.existsSync(appPath)) {
    throw new Error(`Target app bundle not found at ${appPath}`);
  }
  const release = skipVersionCheck ? null : await getMacDownloadUrl();
  const parent = path.dirname(appPath);
  fs.mkdirSync(parent, { recursive: true });
  const stage = fs.mkdtempSync(path.join(parent, '.claude-count-install-'));
  const candidate = path.join(stage, 'Claude.app');
  const previous = path.join(stage, 'previous.app');
  const asarRelative = 'Contents/Resources/app.asar';
  const official = ANTHROPIC_SIGNATURE + ' and identifier "com.anthropic.claudefordesktop"';
  const exists = fs.existsSync(appPath);
  try {
    if (exists) checkMacBundleOwner(appPath);
    const version = exists ? macVersion(appPath) : null;
    const patched = exists && isAsarPatched(path.join(appPath, asarRelative));
    const healthy = exists && hasSignedMacUpdater(appPath) && (patched
      ? spawnSync('codesign', ['--verify', '--deep', '--strict', appPath]).status === 0
      : signedByAnthropic(appPath, official));
    const action = skipVersionCheck ? 'reuse' : macInstallAction(version, release.version, healthy);
    console.log(skipVersionCheck
      ? `Claude Desktop: using installed ${version || 'not found'} (version check skipped).`
      : `Claude Desktop: installed ${version || 'not found'}, official release ${release.version}.`);
    if (action === 'download') {
      const { filePath } = await downloadClaude(release);
      execFileSync('/usr/bin/ditto', ['-xk', filePath, stage]);
      if (macVersion(candidate) !== release.version || !signedByAnthropic(candidate, official) || !hasSignedMacUpdater(candidate)) {
        fs.rmSync(filePath, { force: true });
        throw new Error('Downloaded Claude Desktop failed version or signature verification. Existing app was not replaced.');
      }
    } else {
      console.log('Using the installed Claude Desktop build; no Desktop download needed.');
      execFileSync('/usr/bin/ditto', [appPath, candidate]);
    }
    const asar = path.join(candidate, asarRelative);
    const { alreadyPatched } = await patchAsar(asar, extensionDir, () => {}, {
      healMode,
      isClaudeRunning: checkRunning,
      runtimeDir: options.runtimeDir || null,
    });
    if (!alreadyPatched) {
      const oldHash = updateInfoPlistHash(candidate, asar);
      patchElectronIntegrityDigest(candidate, oldHash);
      signMacNative(candidate);
    }
    if (!isAsarPatched(asar)) throw new Error('Tracker bootstrap verification failed.');
    // The candidate was patched as a copy, so Claude may stay open while that happens. In interactive
    // mode it is closed before swapping. In healMode we NEVER kill Claude — we check and abort with 75.
    if (healMode) {
      if (checkRunning({ healMode: true })) throw new ClaudeRunningError();
    } else {
      closeRunningClaude();
      if (checkRunning()) {
        throw new Error('Claude Desktop is still running after a force quit. Quit it manually and run the installer again.');
      }
    }
    if ((exists && macVersion(appPath) !== version) || exists !== fs.existsSync(appPath)) {
      throw new Error('Claude Desktop changed during installation; run the installer again.');
    }
    if (!alreadyPatched) {
      if (exists) fs.renameSync(appPath, previous);
      try { fs.renameSync(candidate, appPath); }
      catch (error) {
        if (exists) fs.renameSync(previous, appPath);
        throw error;
      }
    }
    try {
      installUserRuntime(extensionDir, { root: options.runtimeDir, healHelpers: healMode ? readHealRuntimeHelpers(__dirname) : null });
    } catch (error) {
      if (!alreadyPatched) {
        fs.renameSync(appPath, candidate);
        if (exists) fs.renameSync(previous, appPath);
      }
      throw error;
    }
    if (redirected) {
      console.log('Skipping Service Worker cache clear (--app-path mode).');
    } else {
      clearServiceWorkerCache();
    }
    if (!alreadyPatched) {
      if (healMode) {
        const forceFail = redirected ? options.forceVerifyFail : null;
        const notifyFn = redirected
          ? (title, message) => {
            const line = `[notify suppressed] ${title}: ${message}`;
            if (typeof options.notifyLogger === 'function') options.notifyLogger('info', line);
            console.log(line);
          }
          : (options.notifyFn || notify);
        const cleanupFn = redirected
          ? () => { console.log('Skipping macOS leftovers/LaunchAgent cleanup (--app-path mode).'); }
          : (options.cleanupFn || cleanupMacLeftovers);
        const checkPatchFn = forceFail === 'marker'
          ? () => ({ state: 'stale', details: 'forced failure via CCU_FORCE_VERIFY_FAIL=marker' })
          : (options.checkPatchFn || checkPatch);
        const readPlistHashFn = forceFail === 'plist-integrity'
          ? () => '0'.repeat(64)
          : (options.readPlistHashFn || readInfoPlistHash);
        const codesignFn = forceFail === 'codesign'
          ? () => ({ status: 1 })
          : options.codesignFn;
        finalizeMacHealInstall({
          appPath,
          asarPath: path.join(appPath, asarRelative),
          previous,
          stage,
          exists,
          expectedPatchVersion: options.patchVersion || PATCH_VERSION,
          checkPatchFn,
          readPlistHashFn,
          computeHashFn: options.computeHashFn || computeAsarHeaderHash,
          codesignFn,
          notifyFn,
          cleanupFn,
          logError: (msg) => {
            if (typeof options.notifyLogger === 'function') options.notifyLogger('error', msg);
            console.error(msg);
          },
        });
      } else {
        const selfTest = await launchSelfTest(appPath);
        if (!selfTest.ok) {
          // Keep the old bundle until the new one has proven it can start. If it cannot, put the
          // previous app back and leave the crash evidence where the installer can point at it.
          const failedApp = path.join(stage, 'failed.app');
          fs.renameSync(appPath, failedApp);
          if (exists) fs.renameSync(previous, appPath);
          const evidencePath = saveCrashEvidence(failedApp, selfTest);
          throw new Error(`Claude Desktop failed its launch self-test. The install was rolled back${exists ? ' to your previous Claude.app' : ''}. Crash evidence: ${evidencePath}`);
        }
        cleanupMacLeftovers(appPath);
      }
    }
    if (fs.existsSync(previous)) fs.rmSync(previous, { recursive: true });
    console.log(`Claude Count ${readExtensionVersion(extensionDir)} installed in ${appPath}.`);
  } finally {
    if (!fs.existsSync(previous)) fs.rmSync(stage, { recursive: true, force: true });
  }
}

function installHealAgentFiles(plan, fsImpl, verify) {
  const agent = path.dirname(plan.scriptPath);
  const previous = agent + '.prev';
  fsImpl.mkdirSync(path.dirname(agent), { recursive: true });
  const staging = fsImpl.mkdtempSync(agent + '.tmp-');
  try {
    const version = path.join(staging, 'VERSION');
    fsImpl.writeFileSync(version, PATCH_VERSION);
    for (const { from, to } of plan.filesToCopy) {
      const staged = path.join(staging, path.relative(agent, to));
      fsImpl.mkdirSync(path.dirname(staged), { recursive: true });
      fsImpl.copyFileSync(from, staged);
    }
    for (const { from, to } of plan.filesToCopy) {
      const staged = path.join(staging, path.relative(agent, to));
      if (!fsImpl.readFileSync(from).equals(fsImpl.readFileSync(staged))) {
        throw new Error(`Heal agent byte verification failed: ${from}`);
      }
    }
    if (!Buffer.from(PATCH_VERSION).equals(fsImpl.readFileSync(version))) {
      throw new Error('Heal agent byte verification failed: VERSION');
    }

    // Recover an interrupted swap before starting a new one.
    if (fsImpl.existsSync(previous)) {
      if (fsImpl.existsSync(agent)) throw new Error(`Unresolved previous heal agent: ${previous}`);
      fsImpl.renameSync(previous, agent);
    }
    const hadAgent = fsImpl.existsSync(agent);
    if (hadAgent) fsImpl.renameSync(agent, previous);
    let promoted = false;
    try {
      fsImpl.renameSync(staging, agent);
      promoted = true;
      verify();
    } catch (err) {
      if (promoted) fsImpl.renameSync(agent, staging);
      if (hadAgent) fsImpl.renameSync(previous, agent);
      throw err;
    }
    if (hadAgent) fsImpl.rmSync(previous, { recursive: true, force: true });
  } finally {
    fsImpl.rmSync(staging, { recursive: true, force: true });
  }
}

function checkHealCopy(plan, fsImpl, run) {
  const cwd = fsImpl.mkdtempSync(path.join(os.tmpdir(), 'ccu-heal-check-'));
  try {
    const output = run(plan.nodePath, [plan.scriptPath, '--heal', '--dry-run'], {
      cwd, encoding: 'utf8', env: { PATH: '/usr/bin:/bin:/usr/sbin:/sbin' },
    });
    // RunAtLoad starts the agent immediately. Refuse if Claude changed during copying.
    if (!/^state: patched\r?$/m.test(output)) {
      throw new Error(`expected state: patched, got ${String(output).trim() || '(no output)'}`);
    }
  } catch (err) {
    throw new Error(`Standalone heal self-check failed: ${err.stderr || err.message}`);
  } finally {
    fsImpl.rmdirSync(cwd);
  }
}

function manageHealAgent(command, options = {}) {
  const {
    platform = os.platform(), homedir = os.homedir(), fsImpl = fs,
    nodePath = process.execPath, stdout = console.log, printOnly = false,
    execFileSyncImpl = execFileSync,
  } = options;
  if (platform !== 'darwin') throw new Error(`${command} requires macOS LaunchAgents.`);
  if (command === '--disable-heal') {
    const plistPath = launchAgentPath(homedir);
    const agent = path.join(options.root || updater.ccuRoot(), 'heal-agent');
    if (!fsImpl.existsSync(plistPath)) {
      stdout('No heal LaunchAgent registered.');
    } else if (printOnly) {
      stdout(`Would run launchctl unload "${plistPath}" then delete that plist.`);
    } else {
      unregisterHealScheduler({ platform, homedir, fsImpl, execFileSyncImpl });
      stdout(`Removed heal LaunchAgent: ${plistPath}`);
    }
    if (options.purge) {
      if (printOnly) return stdout(`Would remove ${agent}`);
      fsImpl.rmSync(agent, { recursive: true, force: true });
      stdout(`Removed heal agent: ${agent}`);
    }
    return;
  }

  if (!path.isAbsolute(nodePath)) throw new Error('Node path must be absolute.');
  try {
    fsImpl.accessSync(nodePath, fs.constants.X_OK);
    if (!fsImpl.statSync(nodePath).isFile()) throw new Error('Not a file');
  } catch {
    throw new Error(`Node path is not executable: ${nodePath}`);
  }
  const install = resolveClaudeInstall(platform, { fs: fsImpl, homedir });
  const patch = (options.checkPatch || checkPatch)({ asarPath: install?.asarPath, fsImpl });
  if (patch.state !== 'patched') {
    throw new Error(`Cannot enable heal: Claude must be patched (state: ${patch.state}).`);
  }
  return enableHealScheduler(__dirname, { ...options, selfCheck: true });
}

function enableHealScheduler(sourceDir, options = {}) {
  const platform = options.platform || os.platform();
  const root = options.root || updater.ccuRoot();
  const nodePath = options.nodePath || process.execPath;
  const fsImpl = options.fsImpl || fs;
  const execFileSyncImpl = options.execFileSyncImpl;
  const printOnly = !!options.printOnly;

  const plan = buildHealRegistrationPlan({
    platform,
    sourceDir,
    root,
    nodePath,
    homedir: options.homedir || os.homedir(),
  });

  if (printOnly) {
    const text = formatHealRegistrationPreview(plan);
    if (options.selfCheck) {
      (options.stdout || console.log)(`After copying, before registration: "${nodePath}" "${plan.scriptPath}" --heal --dry-run (isolated temporary directory)`);
    }
    (options.stdout || console.log)(text);
    return { platform, registered: false, printOnly: true, plan };
  }

  const { scriptPath, logPath } = plan;
  installHealAgentFiles(plan, fsImpl, () => {
    if (options.selfCheck) checkHealCopy(plan, fsImpl, execFileSyncImpl || execFileSync);
  });
  fsImpl.mkdirSync(path.dirname(logPath), { recursive: true });

  const result = registerHealScheduler({
    platform,
    nodePath,
    scriptPath,
    logPath,
    homedir: options.homedir || os.homedir(),
    fsImpl,
    ...(execFileSyncImpl ? { execFileSyncImpl } : {}),
  });
  (options.stdout || console.log)('Enabled self-heal scheduler:', result.plistPath || (result.taskNames || []).join(', '));
  return result;
}

async function cmdInstall(extensionDir, options = {}) {
  if (options.printOnly) {
    if (options.withHeal) enableHealScheduler(__dirname, options);
    return;
  }
  const healMode = !!options.healMode;
  const checkRunning = options.isClaudeRunning || isClaudeRunning;
  if (os.platform() === 'darwin') {
    await installMacDesktop(extensionDir, options);
    if (options.withHeal) enableHealScheduler(__dirname);
    return;
  }
  if (healMode) {
    if (checkRunning({ healMode: true })) throw new ClaudeRunningError();
  } else {
    closeRunningClaude();
  }
  let install = locateClaude();

  if (install && install.platform === 'win32' && install.protected) {
    console.log('Detected MSIX installation in WindowsApps (protected by system permissions).');
    console.log('Setting up editable portable Claude Desktop in AppData...');
    const portableDir = path.join(os.homedir(), 'AppData', 'Local', 'ClaudeDesktopInjector', 'Claude');
    let copied = false;
    try {
      if (fs.existsSync(portableDir)) fs.rmSync(portableDir, { recursive: true, force: true });
      fs.mkdirSync(portableDir, { recursive: true });
      fs.cpSync(install.appPath, portableDir, { recursive: true });
      if (findAsarUnder(portableDir)) {
        copied = true;
        console.log('Copied Claude files to:', portableDir);
      }
    } catch {
      copied = false;
    }

    if (!copied) {
      console.log('Fetching official installer directly from Anthropic...');
      const { filePath } = await downloadClaude();
      installDownloadedClaude(filePath);
    }
    install = locateClaude();
    if (!install || install.protected) throw new Error('Failed to set up editable Claude Desktop installation');
  }

  if (!install) {
    console.log('Claude Desktop not detected (or repairing bundle)...');
    console.log('Fetching official installer directly from Anthropic...');
    const { filePath } = await downloadClaude();
    const appPath = installDownloadedClaude(filePath);
    console.log('Installed Claude Desktop to:', appPath);
    install = locateClaude();
    if (!install) throw new Error('Failed to locate Claude Desktop after installation');
  } else {
    console.log(`Found Claude Desktop at: ${install.appPath}`);
  }

  console.log(`Patching ${install.asarPath} ...`);
  const patchResult = await patchAsar(install.asarPath, extensionDir, () => {}, options);
  installUserRuntime(extensionDir, { healHelpers: healMode ? readHealRuntimeHelpers(__dirname) : null });
  clearServiceWorkerCache();


  if (install.platform === 'win32') {
    if (!patchResult.alreadyPatched) updateWindowsExeIntegrity(install.appPath, install.asarPath, options);
    if (!healMode) setupWindowsShortcuts(install.appPath);
  }

  if (!isAsarPatched(install.asarPath)) {
    throw new Error(`Verification failed: ${install.asarPath} does not contain the injection marker after patching.`);
  }

  if (options.withHeal) enableHealScheduler(__dirname);
  if (install.platform !== 'darwin') console.log('\n Claude Count Usage installed successfully into Claude Desktop!');
}

async function cmdPatch(extensionDir, options = {}) {
  if (options.printOnly) {
    if (options.withHeal) enableHealScheduler(__dirname, options);
    return;
  }
  if (os.platform() === 'darwin') {
    await installMacDesktop(extensionDir);
    if (options.withHeal) enableHealScheduler(__dirname);
    return;
  }
  closeRunningClaude();
  const install = locateClaude();
  if (!install) {
    throw new Error('Claude Desktop not found. Use "install" to automatically download and install it.');
  }
  if (install.protected) throw new Error('Open the standard installer to set up an editable Claude Desktop installation.');
  const patchResult = await patchAsar(install.asarPath, extensionDir);
  installUserRuntime(extensionDir);
  clearServiceWorkerCache();
  if (install.platform === 'win32') {
    if (!patchResult.alreadyPatched) updateWindowsExeIntegrity(install.appPath, install.asarPath);
    setupWindowsShortcuts(install.appPath);
  }
  if (!isAsarPatched(install.asarPath)) {
    throw new Error(`Verification failed: ${install.asarPath} does not contain the injection marker after patching.`);
  }
  if (options.withHeal) enableHealScheduler(__dirname);
  if (install.platform !== 'darwin') console.log('Patched successfully.');
}

function launchClaude() {
  const install = locateClaude();
  if (!install) throw new Error('Claude Desktop could not be located for restart');
  if (install.platform === 'darwin') {
    execFileSync('open', ['-a', install.appPath]);
    return;
  }
  const executable = path.join(path.dirname(path.dirname(install.asarPath)), 'Claude.exe');
  if (!fs.existsSync(executable)) throw new Error('Claude.exe was not found at ' + executable);
  return new Promise((resolve, reject) => {
    const child = spawn(executable, [], { cwd: path.dirname(executable), detached: true, stdio: 'ignore' });
    child.once('error', reject);
    child.once('spawn', () => {
      child.unref();
      resolve();
    });
  });
}

function cmdUnpatch() {
  closeRunningClaude();
  const install = locateClaude();
  if (!install) throw new Error('Claude Desktop not found.');
  if (install.platform === 'darwin') checkMacBundleAccess(install);
  unpatchAsar(install.asarPath);
  clearServiceWorkerCache();
  try { unregisterHealScheduler(); } catch {}
  try { fs.rmSync(updater.ccuRoot(), { recursive: true, force: true }); } catch {}
  if (install.platform === 'darwin') {
    cleanupMacLeftovers(install.appPath);
    updateInfoPlistHash(install.appPath, install.asarPath);
    signMac(install.appPath);
  }
  if (install.platform !== 'darwin') console.log('Unpatched and restored original Claude Desktop.');
}

function isAsarPatched(asarPath) {
  try {
    const info = tryLoadAsar(asarPath);
    if (!info) return false;
    const { header, dataOffset, pkg } = info;
    const mainNode = getNode(header, pkg.main || 'index.js');
    if (!mainNode) return false;
    const mainContent = readFileFromAsar(asarPath, dataOffset, mainNode);
    return mainContent ? mainContent.toString('utf8').includes(MARKER) : false;
  } catch {
    return false;
  }
}

function cmdCheck() {
  const install = locateClaude();
  if (!install) {
    console.log('NOT_INSTALLED');
    process.exit(1);
  }
  if (isAsarPatched(install.asarPath)) {
    console.log('PATCHED');
    return;
  }
  console.log('UNPATCHED');
}

// ─── Full Uninstall (delete the whole app, not just the patch) ─────
//
// Reuses locateClaude(), which already recursively searches the
// portable/Programs/AppData/WindowsApps locations and is the same
// logic the (working) installer relies on to find Claude. This
// avoids re-implementing a weaker path search in shell/batch that
// misses non-standard install locations (e.g. MSI/portable copies).

function locateDoctorApp(homedir, fsImpl) {
  const macAppPaths = ['/Applications/Claude.app', path.join(homedir, 'Applications', 'Claude.app')];
  const found = resolveClaudeInstall('darwin', { fs: fsImpl, homedir, macAppPaths });
  if (found) return found;
  // Even with a missing ASAR we can inspect the bundle and its signature.
  const appPath = macAppPaths.find(dir => fsImpl.existsSync(dir));
  return appPath ? { appPath, asarPath: path.join(appPath, 'Contents', 'Resources', 'app.asar') } : null;
}

function latestClaudeCrash(homedir, fsImpl) {
  const dir = path.join(homedir, 'Library', 'Logs', 'DiagnosticReports');
  let latest = null;
  try {
    for (const name of fsImpl.readdirSync(dir)) {
      if (!/^Claude(?:[-_ ].*)?\.(?:ips|crash)$/i.test(name)) continue;
      const stat = fsImpl.lstatSync(path.join(dir, name));
      if (stat.isFile() && (!latest || stat.mtimeMs > latest.time)) latest = { name, time: stat.mtimeMs };
    }
  } catch (err) {
    return err.code === 'ENOENT' ? 'none found' : 'unavailable';
  }
  return latest?.name || 'none found';
}

function doctor({
  platform = os.platform(), homedir = os.homedir(), fsImpl = fs, run = spawnSync,
  locate = () => locateDoctorApp(homedir, fsImpl),
  uid = typeof process.getuid === 'function' ? process.getuid() : null,
} = {}) {
  if (platform !== 'darwin') return 'Claude Count Usage doctor currently supports macOS only.';
  const install = locate();
  const probe = (cmd, args) => {
    try {
      const res = run(cmd, args, { encoding: 'utf8', timeout: 30000, maxBuffer: 32 * 1024 * 1024 });
      return res.error || res.status == null ? null : res;
    } catch { return null; }
  };
  let job = null;
  const status = collectHealStatus({
    platform, homedir, fsImpl, uid, locate: () => install, logLimit: 50,
    execImpl: (_cmd, args) => {
      job = probe('/bin/launchctl', args);
      return job;
    },
  });
  const lines = ['=== Claude Count Usage doctor (read-only) ==='];
  const yes = value => value ? 'yes' : 'no';
  const value = result => result?.status === 0 ? (result.stdout || '').trim() : '';
  lines.push(`Claude app: ${install?.appPath || 'not found'}`);
  lines.push(`Patch state: ${status.patchState} (${status.patchDetails})`);
  if (install) {
    const { appPath, asarPath } = install;
    const plist = path.join(appPath, 'Contents', 'Info.plist');
    const version = value(probe('/usr/bin/plutil', ['-extract', 'CFBundleShortVersionString', 'raw', plist]));
    // Only inspect an existing plist.
    const hash = fsImpl.existsSync(plist) ? value(probe('/usr/libexec/PlistBuddy',
      ['-c', 'Print :ElectronAsarIntegrity:Resources/app.asar:hash', plist])).toLowerCase() : '';
    const expected = /^[a-f0-9]{64}$/.test(hash) ? hash : null;
    let actual = null;
    try {
      const { fd, headerBuf } = readAsarHeaderMinimal(asarPath, fsImpl);
      try { actual = crypto.createHash('sha256').update(headerBuf).digest('hex'); }
      finally { fsImpl.closeSync(fd); }
    } catch { /* A damaged ASAR must not prevent the remaining checks. */ }
    lines.push(`Claude version: ${version || 'unavailable'}`);
    lines.push(`Info.plist ASAR SHA-256: ${expected || 'unavailable'}`);
    lines.push(`ASAR header SHA-256: ${actual || 'unavailable'}`);
    lines.push(`Integrity: ${expected && actual ? (expected === actual ? 'match' : 'MISMATCH') : 'unknown'}`);
    const signature = probe('/usr/bin/codesign', ['--verify', '--deep', '--strict', appPath]);
    lines.push(`codesign: ${signature ? (signature.status === 0 ? 'pass' : 'FAIL') + ' (exit ' + signature.status + ')' : 'unavailable'}`);
    const attrs = probe('/usr/bin/xattr', ['-r', appPath]);
    const quarantined = /\bcom\.apple\.quarantine\b/.test(value(attrs));
    lines.push(`Quarantine: ${attrs?.status === 0 ? (quarantined ? 'present' : 'absent') : 'unknown'}`);
  }
  const agent = status.launchAgent;
  const loaded = !job || ![0, 113].includes(job.status) ? 'unknown' : yes(agent.loaded);
  lines.push(`LaunchAgent: plist=${yes(agent.plistExists)}, loaded=${loaded}`);
  if (agent.plistExists) {
    lines.push(`Node executable: ${yes(agent.node.executable)} | Script exists: ${yes(agent.scriptExists)} | Inside heal-agent: ${yes(agent.scriptInside)}`);
  }
  if (!agent.plistExists && !agent.loaded && !fsImpl.existsSync(status.agentDir)) {
    lines.push('Heal agent: not installed');
  } else {
    lines.push(`Heal agent: ${status.missingRuntimeFiles.length ? 'missing ' + status.missingRuntimeFiles.join(', ') : 'complete'}`);
    lines.push(`VERSION: ${status.version || 'missing'} | PATCH_VERSION: ${status.healFiles.installedPatchVersion || 'missing'} | Expected: ${PATCH_VERSION} | Match: ${yes(status.versionMatches && status.healFiles.patchVersionMatches)}`);
  }
  lines.push(`Latest Claude crash report: ${latestClaudeCrash(homedir, fsImpl)}`);
  lines.push(`Last logged heal exit: ${status.log.lastExitCode ?? 'unknown'}`);
  lines.push('heal.log (last 50 nonempty lines):', ...(status.log.lines.length ? status.log.lines : ['(empty or unavailable)']));
  return lines.join('\n').split(homedir).join('~')
    .replace(/\b(?:cookie|authorization|x-api-key)\s*:[^\r\n]*/gi, '[redacted header]')
    .replace(/\bBearer\s+\S+/gi, 'Bearer [redacted]')
    .replace(/https?:\/\/\S+/gi, '[URL]')
    .replace(/[\w.+-]+@[\w.-]+\.[a-z]{2,}/gi, '[email]');
}

function cmdLocate() {
  const install = locateClaude();
  if (!install) {
    console.log('NOT_FOUND');
    process.exit(1);
  }
  if (install.protected) {
    console.log('PROTECTED:' + install.appPath);
    process.exit(2);
  }
  console.log('FOUND:' + install.appPath);
}

async function askYes(prompt) {
  const rl = require('readline').createInterface({ input: process.stdin, output: process.stdout });
  try {
    return await new Promise(resolve => {
      rl.once('close', () => resolve(false));
      rl.question(prompt + ' Type yes: ', answer => resolve(answer === 'yes'));
    });
  } finally { rl.close(); }
}

// An existing official package is left alone; Add-AppxPackage refuses to install over a newer one.
const WIN_RESTORE_CLAUDE = "$ErrorActionPreference='Stop'; if (-not (Get-AppxPackage | Where-Object { $_.Publisher -match 'Anthropic' })) { Add-AppxPackage -Path $env:CCU_MSIX }";

async function restoreOfficialClaude(appPath, beforeSwap = () => {}) {
  const { filePath, version, platform } = await downloadClaude();
  if (platform === 'win32') {
    beforeSwap();
    execFileSync('powershell.exe', ['-NoProfile', '-Command', WIN_RESTORE_CLAUDE],
      { env: { ...process.env, CCU_MSIX: filePath }, stdio: 'inherit' });
    return;
  }
  const stage = fs.mkdtempSync(path.join(path.dirname(appPath), '.claude-restore-'));
  try {
    execFileSync('/usr/bin/ditto', ['-xk', filePath, stage]);
    const candidate = path.join(stage, 'Claude.app');
    if (macVersion(candidate) !== version || !signedByAnthropic(candidate,
      ANTHROPIC_SIGNATURE + ' and identifier "com.anthropic.claudefordesktop"')) {
      fs.rmSync(filePath, { force: true });
      throw new Error('Official Claude Desktop signature or version verification failed');
    }
    beforeSwap();
    const previous = path.join(stage, 'previous.app');
    if (fs.existsSync(appPath)) fs.renameSync(appPath, previous);
    try { fs.renameSync(candidate, appPath); }
    catch (error) {
      if (fs.existsSync(previous)) fs.renameSync(previous, appPath);
      throw error;
    }
  } finally { fs.rmSync(stage, { recursive: true, force: true }); }
}

async function cmdDelete({ locate = locateClaude, patched = isAsarPatched, ask = askYes, remove = fs.rmSync, restore = restoreOfficialClaude } = {}) {
  const install = locate();
  if (install?.protected) throw new Error('Managed Claude Desktop installation. Use Windows Settings to manage the app.');
  const root = updater.ccuRoot();
  let appPath = null;
  if (install && patched(install.asarPath)) {
    appPath = install.appPath;
    if (install.platform === 'win32' && !install.portable) {
      const programs = path.join(process.env.LOCALAPPDATA, 'Programs', 'Claude');
      if (appPath !== programs) throw new Error('Claude was found in a data directory. Automatic removal is unsafe.');
    }
  }
  const paths = [appPath, root].filter(Boolean);
  console.log('The following folders and their contents will be removed:');
  for (const target of paths) console.log(target);
  if (appPath) console.log('Claude Desktop stays installed: the patched app is replaced by a verified official build. Chats, settings and login data are kept.');
  if (!await ask('Remove these folders?')) return;
  const stopHeal = () => { try { unregisterHealScheduler(); } catch {} };
  if (appPath) {
    // Download and verify first. If that fails, nothing has been changed.
    await restore(appPath, () => { closeRunningClaude(); stopHeal(); });
    // macOS swaps the app in place; on Windows the official package lives elsewhere.
    if (install.platform === 'win32') remove(appPath, { recursive: true, force: true });
  } else {
    stopHeal();
  }
  // Last, because the verified download is cached inside it.
  remove(root, { recursive: true, force: true });
}

// ─── Offline update (used by tests and by hand) ─────────────

async function cmdUpdate(zipPath, options = {}) {
  if (!zipPath || !fs.existsSync(zipPath)) {
    throw new Error('Usage: desktop-injector.js update <package.zip> [--sha256 <hash>] [--version <version>]');
  }
  const result = await updater.applyUpdateZip({
    zipPath,
    sha256: options.sha256,
    version: options.version
  });
  console.log(`Updated tracker files to ${result.version || 'unknown version'}. Restart Claude Desktop to use them.`);
  return result;
}

// ─── CLI Entrypoint ─────────────────────────────────────────

async function runMacInstaller(cmd, extensionDir, extraArgs = []) {
  const logPath = path.join(os.homedir(), 'ccu-install.log');
  const log = fs.openSync(logPath, 'w', 0o600);
  try {
    // Capture inherited tool output as well as installer messages.
    const worker = spawn(process.execPath, [__filename, cmd, extensionDir, '--mac-install-worker', ...extraArgs], {
      stdio: ['inherit', 'pipe', 'pipe']
    });
    let logError;
    const record = (chunk) => {
      if (logError) return;
      try {
        fs.writeFileSync(log, chunk);
      } catch (err) {
        logError = err;
      }
    };
    for (const [input, output] of [[worker.stdout, process.stdout], [worker.stderr, process.stderr]]) {
      input.on('data', (chunk) => {
        record(chunk);
        output.write(chunk);
      });
    }
    const status = await new Promise((resolve, reject) => {
      worker.once('error', reject);
      worker.once('close', resolve);
    });
    if (logError) throw logError;

    if (status !== 0) {
      const details = fs.readFileSync(logPath, 'utf8');
      if (/\b(?:EPERM|EACCES)\b|permission denied|operation not permitted|access denied/i.test(details)) {
        const message = 'macOS blocked a write. In System Settings → Privacy & Security, grant Terminal App Management or Full Disk Access, then run the installer again as the app owner.\n';
        record(message);
        process.stderr.write(message);
      }
    }
    const result = `Claude Count Usage ${cmd} ${status === 0 ? 'succeeded' : 'failed'}. Log: ${logPath}\n`;
    record(result);
    if (logError) throw logError;
    (status === 0 ? process.stdout : process.stderr).write(result);
    return status === 0 ? 0 : 1;
  } finally {
    fs.closeSync(log);
  }
}

if (require.main === module) {
  const [, , cmd, arg1, ...rest] = process.argv;
  const allArgs = process.argv.slice(2);
  const extDir = (arg1 && !arg1.startsWith('--')) ? arg1 : __dirname;
  const flag = (name, fallback = null) => {
    const i = allArgs.indexOf(name);
    return i >= 0 && allArgs[i + 1] ? allArgs[i + 1] : fallback;
  };
  const withHeal = allArgs.includes('--with-heal');
  const printOnly = allArgs.includes('--print-only');
  const macWorker = os.platform() === 'darwin' && rest.includes('--mac-install-worker');

  (async () => {
    if (cmd === 'doctor') {
      console.log(doctor());
      return;
    }
    if (cmd === '--enable-heal-only' || cmd === '--disable-heal') {
      return manageHealAgent(cmd, { printOnly, purge: allArgs.includes('--purge') });
    }
    if (cmd === '--heal-status') {
      const status = collectHealStatus({
        platform: os.platform(),
        homedir: os.homedir(),
        env: process.env,
        root: updater.ccuRoot(),
        expectedPatchVersion: PATCH_VERSION,
        locate: () => resolveClaudeInstall(os.platform(), { fs }) || locateClaude(),
        isClaudeRunning: (opts) => isClaudeRunning({ healMode: true, ...opts }),
      });
      console.log(formatHealStatus(status));
      process.exit(0);
      return;
    }
    if (printOnly && withHeal) {
      enableHealScheduler(__dirname, { printOnly: true });
      process.exit(0);
      return;
    }
    if (printOnly) {
      console.log('--print-only makes no changes (combine with --with-heal to preview scheduler registration).');
      process.exit(0);
      return;
    }
    if (cmd === '--heal') {
      const overrides = resolveHealOverrides({
        appPath: flag('--app-path'),
        allowReal: allArgs.includes('--i-know-this-is-real'),
        env: process.env,
        homedir: os.homedir(),
      });
      if (!overrides.ok) {
        console.error(overrides.error);
        process.exit(1);
        return;
      }
      const root = (overrides.enabled && overrides.runtimeDir) ? overrides.runtimeDir : updater.ccuRoot();
      const storedExt = updater.extensionDir(root);
      const fromAgent = path.basename(__dirname) === 'heal-agent';
      const healExtDir = fromAgent || fs.existsSync(storedExt) ? storedExt : __dirname;
      const dryRun = allArgs.includes('--dry-run');
      const healLogger = dryRun ? null : createHealLogger({ logPath: path.join(root, 'logs', 'heal.log') });
      const healIsClaudeRunning = (opts = {}) => {
        if (overrides.enabled && overrides.assumeNotRunning) {
          if (typeof healLogger === 'function') healLogger('info', 'CCU_ASSUME_NOT_RUNNING=1 (--app-path mode): treating Claude as not running');
          return false;
        }
        return isClaudeRunning({ healMode: true, logger: healLogger, ...opts });
      };
      const asarArg = flag('--asar') || (overrides.enabled ? path.join(overrides.appPath, 'Contents', 'Resources', 'app.asar') : null);
      const result = await runHeal({
        root,
        asarPath: asarArg,
        dryRun,
        expectedPatchVersion: PATCH_VERSION,
        platform: os.platform(),
        fallbackLocate: locateClaude,
        logger: healLogger,
        isClaudeRunning: healIsClaudeRunning,
        installFn: async () => {
          if (fromAgent && !fs.existsSync(path.join(storedExt, 'manifest.json'))) {
            throw new Error(`Missing installed payload at ${storedExt}`);
          }
          const prevSkip = process.env.CCU_SKIP_VERSION_CHECK;
          process.env.CCU_SKIP_VERSION_CHECK = '1';
          try {
            await cmdInstall(healExtDir, {
              withHeal: false,
              quiet: true,
              healMode: true,
              isClaudeRunning: healIsClaudeRunning,
              appPath: overrides.enabled ? overrides.appPath : null,
              runtimeDir: (overrides.enabled && overrides.runtimeDir) ? overrides.runtimeDir : null,
              notifyLogger: healLogger,
              forceVerifyFail: overrides.enabled ? overrides.forceVerifyFail : null,
            });
          } finally {
            if (prevSkip === undefined) delete process.env.CCU_SKIP_VERSION_CHECK;
            else process.env.CCU_SKIP_VERSION_CHECK = prevSkip;
          }
        },
      });
      process.exit(result.exitCode);
      return;
    }
    if (os.platform() === 'darwin' && !macWorker && ['install', 'patch', 'unpatch'].includes(cmd)) {
      try {
        process.exitCode = await runMacInstaller(cmd, extDir, withHeal ? ['--with-heal'] : []);
      } catch (err) {
        console.error(`Claude Count Usage ${cmd} failed: ${err.message}`);
        process.exitCode = 1;
      }
      return;
    }
    switch (cmd) {
      case 'install':
        await cmdInstall(extDir, { withHeal });
        if (macWorker) return;
        process.exit(0);
        break;
      case 'patch':
        await cmdPatch(extDir, { withHeal });
        if (rest.includes('--launch')) await launchClaude();
        if (macWorker) return;
        process.exit(0);
        break;
      case 'unpatch':
        cmdUnpatch();
        if (macWorker) return;
        process.exit(0);
        break;
      case 'update':
        await cmdUpdate(arg1, { sha256: flag('--sha256'), version: flag('--version') });
        process.exit(0);
        break;
      case 'check':
        cmdCheck();
        break;
      case 'locate':
        cmdLocate();
        process.exit(0);
        break;
      case 'delete':
        await cmdDelete();
        process.exit(0);
        break;
      default:
        console.log(`Usage:
  node desktop-injector.js install [extensionDir] [--with-heal] [--print-only]
  node desktop-injector.js patch   [extensionDir] [--with-heal] [--print-only]
  node desktop-injector.js --heal  [--dry-run] [--asar <path>] [--app-path <path>] [--i-know-this-is-real]
  node desktop-injector.js doctor
  node desktop-injector.js --heal-status
  node desktop-injector.js --enable-heal-only [--print-only]
  node desktop-injector.js --disable-heal [--purge] [--print-only]
  node desktop-injector.js unpatch
  node desktop-injector.js update  <package.zip> [--sha256 <hash>] [--version <version>]
  node desktop-injector.js check
  node desktop-injector.js locate
  node desktop-injector.js delete`);
        process.exit(1);
    }
  })().catch((err) => {
    console.error('\n❌ Error:', err.message || err);
    if (macWorker) {
      process.exitCode = 1;
      return;
    }
    process.exit(1);
  });
}

module.exports = {
  httpGet,
  downloadFile,
  verifyWindowsPublisher,
  locateClaude,
  downloadClaude,
  installDownloadedClaude,
  patchAsar,
  unpatchAsar,
  signMac,
  readAsarHeader,
  isAsarPatched,
  updateInfoPlistHash,
  doctor,
  cmdLocate,
  cmdDelete,
  cmdUpdate,
  installUserRuntime,
  readHealRuntimeHelpers,
  patchElectronIntegrityDigest,
  patchElectronIntegrityDigestUnchecked,
  applyEmbeddedIntegrityFingerprint,
  integrityTableDigestFromTable,
  readIntegrityTable,
  replaceIntegrityDigest,
  launchSelfTest,
  saveCrashEvidence,
  asarBackupPath,
  signMacNative,
  asarIntegrityEnforced,
  MARKER,
  MARKER_FILENAME,
  computeAsarHeaderHash,
  checkPatch,
  resolveClaudeInstall,
  isClaudeRunning,
  ClaudeRunningError,
  verifyMacHealStatic,
  finalizeMacHealInstall,
  resolveHealOverrides,
  manageHealAgent,
  enableHealScheduler,
  collectHealStatus,
  formatHealStatus,
  buildHealRegistrationPlan,
  formatHealRegistrationPreview,
  notify
};
