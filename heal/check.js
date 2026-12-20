'use strict';

// Pure ASAR marker detection and newest-install resolver for self-heal.
// Zero external dependencies; reads only the ASAR header index and the single
// marker entry when checking an archive.

const defaultFs = require('fs');
const path = require('path');
const os = require('os');

const MARKER_FILENAME = '.ccu-marker.json';
const TOOL_NAME = 'claude-count-usage';
// Bump only when patchAsar, wrapper-runtime.js, or the integrity/signing logic changes.
const PATCH_VERSION = '1';
const MAX_ASAR_HEADER_BYTES = 64 * 1024 * 1024;
const MAX_MARKER_BYTES = 64 * 1024;

function readExpectedPayloadVersion(baseDir = path.join(__dirname, '..'), fsImpl = defaultFs) {
  for (const name of ['manifest_electron.json', 'manifest.json', 'package.json']) {
    try {
      const parsed = JSON.parse(fsImpl.readFileSync(path.join(baseDir, name), 'utf8'));
      if (parsed && typeof parsed.version === 'string' && parsed.version.trim()) {
        return parsed.version.trim();
      }
    } catch {}
  }
  return null;
}

function buildMarkerPayload({
  patchVersion = PATCH_VERSION,
  payloadVersion = '',
  claudeVersion = '',
  patchedAt = new Date().toISOString(),
}) {
  return {
    patchVersion: String(patchVersion),
    payloadVersion: String(payloadVersion || ''),
    patchedAt,
    claudeVersion: String(claudeVersion || ''),
    tool: TOOL_NAME,
  };
}

function readRangeSync(fsImpl, fd, length, position) {
  const buf = Buffer.alloc(length);
  let total = 0;
  while (total < length) {
    const read = fsImpl.readSync(fd, buf, total, length - total, position + total);
    if (!read || read <= 0) break;
    total += read;
  }
  if (total !== length) {
    throw new Error(`Short read: expected ${length} bytes, got ${total}`);
  }
  return buf;
}

function readAsarHeaderMinimal(asarPath, fsImpl = defaultFs) {
  const fd = fsImpl.openSync(asarPath, 'r');
  try {
    const stat = fsImpl.fstatSync(fd);
    const fileSize = Number(stat?.size);
    if (!Number.isFinite(fileSize) || fileSize < 16) {
      throw new Error('Archive is smaller than ASAR header prefix');
    }

    const prefix = readRangeSync(fsImpl, fd, 16, 0);
    const sizeType = prefix.readUInt32LE(0);
    const payloadSize = prefix.readUInt32LE(4);
    const headerPayloadSize = prefix.readUInt32LE(8);
    const jsonLen = prefix.readUInt32LE(12);

    if (sizeType !== 4) {
      throw new Error(`Invalid ASAR pickle size field (${sizeType})`);
    }
    if (payloadSize < 8 || headerPayloadSize < 4 || jsonLen === 0 || jsonLen > MAX_ASAR_HEADER_BYTES) {
      throw new Error('Invalid ASAR header sizes');
    }
    if (16 + jsonLen > fileSize || 8 + payloadSize > fileSize) {
      throw new Error('ASAR header exceeds file size');
    }

    const headerBuf = readRangeSync(fsImpl, fd, jsonLen, 16);
    const header = JSON.parse(headerBuf.toString('utf8'));
    if (!header || typeof header !== 'object' || !header.files || typeof header.files !== 'object') {
      throw new Error('ASAR header JSON is missing files index');
    }

    return { header, headerBuf, dataOffset: 8 + payloadSize, fileSize, fd };
  } catch (err) {
    try { fsImpl.closeSync(fd); } catch {}
    throw err;
  }
}

function checkPatch({ asarPath, expectedPatchVersion = PATCH_VERSION, fsImpl = defaultFs } = {}) {
  if (!asarPath || typeof asarPath !== 'string') {
    return { state: 'error', details: 'No asarPath provided' };
  }
  if (!fsImpl.existsSync(asarPath)) {
    return { state: 'missing', details: `Archive not found: ${asarPath}` };
  }

  let opened;
  try {
    opened = readAsarHeaderMinimal(asarPath, fsImpl);
  } catch (err) {
    return { state: 'error', details: `Unreadable or corrupt ASAR: ${err.message || err}` };
  }

  const { header, dataOffset, fileSize, fd } = opened;
  try {
    const markerNode = header.files[MARKER_FILENAME];
    if (!markerNode || typeof markerNode !== 'object') {
      return { state: 'unpatched', details: `Marker ${MARKER_FILENAME} not found in ASAR header` };
    }
    if (markerNode.unpacked) {
      return { state: 'error', details: `Marker ${MARKER_FILENAME} is marked unpacked` };
    }
    const size = Number(markerNode.size);
    const offset = Number.parseInt(markerNode.offset, 10);
    if (!Number.isFinite(size) || size <= 0 || size > MAX_MARKER_BYTES || !Number.isFinite(offset) || offset < 0) {
      return { state: 'error', details: `Marker ${MARKER_FILENAME} has invalid offset or size` };
    }
    const start = dataOffset + offset;
    if (start + size > fileSize) {
      return { state: 'error', details: `Marker ${MARKER_FILENAME} extends past end of ASAR` };
    }

    const markerBuf = readRangeSync(fsImpl, fd, size, start);
    let marker;
    try {
      marker = JSON.parse(markerBuf.toString('utf8'));
    } catch (err) {
      return { state: 'error', details: `Marker ${MARKER_FILENAME} contains invalid JSON: ${err.message}` };
    }
    if (!marker || typeof marker !== 'object') {
      return { state: 'error', details: `Marker ${MARKER_FILENAME} is not a JSON object` };
    }

    if (typeof marker.patchVersion !== 'string' || !marker.patchVersion) {
      return {
        state: 'stale',
        details: `Legacy marker missing patchVersion (expected ${expectedPatchVersion})`,
        marker,
      };
    }

    if (expectedPatchVersion && marker.patchVersion !== String(expectedPatchVersion)) {
      return {
        state: 'stale',
        details: `Installed patchVersion ${marker.patchVersion} differs from expected ${expectedPatchVersion}`,
        marker,
      };
    }

    return {
      state: 'patched',
      details: `Marker matches patchVersion ${marker.patchVersion}`,
      marker,
    };
  } catch (err) {
    return { state: 'error', details: `Failed to read marker: ${err.message || err}` };
  } finally {
    try { fsImpl.closeSync(fd); } catch {}
  }
}

function parseSemverParts(raw) {
  if (typeof raw !== 'string') return null;
  const match = raw.match(/^(\d+(?:\.\d+)*)(?:-([0-9A-Za-z.-]+))?$/);
  if (!match) return null;
  const core = match[1].split('.').map(n => Number.parseInt(n, 10));
  if (core.some(n => !Number.isFinite(n))) return null;
  return { core, prerelease: match[2] || null };
}

function compareSemver(a, b) {
  const pa = parseSemverParts(a);
  const pb = parseSemverParts(b);
  if (!pa && !pb) return 0;
  if (!pa) return -1;
  if (!pb) return 1;
  const len = Math.max(pa.core.length, pb.core.length);
  for (let i = 0; i < len; i++) {
    const da = pa.core[i] || 0;
    const db = pb.core[i] || 0;
    if (da !== db) return da < db ? -1 : 1;
  }
  if (pa.prerelease && !pb.prerelease) return -1;
  if (!pa.prerelease && pb.prerelease) return 1;
  if (pa.prerelease && pb.prerelease && pa.prerelease !== pb.prerelease) {
    return pa.prerelease < pb.prerelease ? -1 : 1;
  }
  return 0;
}

function listDirNames(fsImpl, dir) {
  try {
    return fsImpl.readdirSync(dir, { withFileTypes: true }).map(entry => (
      typeof entry === 'string'
        ? { name: entry, isDirectory: true }
        : { name: entry.name, isDirectory: typeof entry.isDirectory === 'function' ? entry.isDirectory() : true }
    ));
  } catch {
    return [];
  }
}

function findNewestWindowsAsarInDir(dir, fsImpl, p) {
  if (!fsImpl.existsSync(dir)) return null;
  const entries = listDirNames(fsImpl, dir);
  const versioned = [];
  for (const entry of entries) {
    if (!entry.isDirectory) continue;
    const match = entry.name.match(/^app-(\d+(?:\.\d+)*(?:-[0-9A-Za-z.-]+)?)$/i);
    if (!match) continue;
    const asarPath = p.join(dir, entry.name, 'resources', 'app.asar');
    if (!fsImpl.existsSync(asarPath)) continue;
    versioned.push({
      version: match[1],
      appPath: dir,
      versionDir: p.join(dir, entry.name),
      asarPath,
    });
  }
  if (versioned.length > 0) {
    versioned.sort((a, b) => compareSemver(b.version, a.version));
    return versioned[0];
  }

  for (const rel of [p.join('resources', 'app.asar'), p.join('app', 'resources', 'app.asar')]) {
    const asarPath = p.join(dir, rel);
    if (fsImpl.existsSync(asarPath)) {
      return { appPath: dir, versionDir: dir, asarPath, version: null };
    }
  }
  return null;
}

function resolveClaudeInstall(platform = os.platform(), deps = {}) {
  const fsImpl = deps.fs || defaultFs;
  const homedir = deps.homedir || os.homedir();
  const env = deps.env || process.env;

  if (platform === 'darwin') {
    const p = path.posix;
    const macAppPaths = deps.macAppPaths || [
      '/Applications/Claude.app',
      p.join(homedir, 'Applications', 'Claude.app'),
    ];
    for (const appPath of macAppPaths) {
      const asarPath = p.join(appPath, 'Contents', 'Resources', 'app.asar');
      if (fsImpl.existsSync(asarPath)) {
        return { appPath, asarPath, platform: 'darwin', version: null };
      }
    }
    return null;
  }

  if (platform === 'win32') {
    const p = path.win32;
    const localAppData = env.LOCALAPPDATA || p.join(homedir, 'AppData', 'Local');
    const appData = env.APPDATA || p.join(homedir, 'AppData', 'Roaming');
    const searchRoots = deps.searchRoots || [
      { dir: p.join(homedir, 'AppData', 'Local', 'ClaudeDesktopInjector', 'Claude'), portable: true },
      { dir: p.join(localAppData, 'Programs', 'Claude') },
      { dir: p.join(appData, 'Claude') },
      { dir: p.join(localAppData, 'Claude') },
    ];

    let firstFallback = null;
    for (const candidate of searchRoots) {
      const dir = typeof candidate === 'string' ? candidate : candidate.dir;
      const found = findNewestWindowsAsarInDir(dir, fsImpl, p);
      if (!found) continue;
      const result = {
        ...found,
        platform: 'win32',
        ...(candidate.portable ? { portable: true } : {}),
      };
      // Prefer Squirrel app-<semver> installs over portable/unversioned copies.
      if (found.version && !candidate.portable) {
        return result;
      }
      if (!firstFallback) firstFallback = result;
    }
    return firstFallback;
  }

  return null;
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    MARKER_FILENAME,
    TOOL_NAME,
    PATCH_VERSION,
    readExpectedPayloadVersion,
    buildMarkerPayload,
    readAsarHeaderMinimal,
    checkPatch,
    compareSemver,
    resolveClaudeInstall,
  };
}
