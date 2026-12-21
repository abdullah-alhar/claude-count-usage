'use strict';

// Test-only Node oracle. Accept fixture bytes on stdin, never a path to a real app.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { readAsarHeader, computeAsarHeaderHash, integrityTableDigestFromTable, patchAsar } = require('../../desktop-injector.js');
const { readAsarHeaderMinimal, checkPatch, PATCH_VERSION } = require('../../heal/check.js');

function compareInput(bytes, file) {
  fs.writeFileSync(file, bytes);
  // The bounded reader must accept the input before the installer reads any length fields.
  let checked;
  try {
    checked = readAsarHeaderMinimal(file);
  } catch {
    return { accepted: false };
  }
  fs.closeSync(checked.fd);
  const { dataOffset, jsonLen } = readAsarHeader(file);
  return {
    accepted: true,
    header: bytes.subarray(16, 16 + jsonLen).toString('base64'),
    dataOffset,
    digest: computeAsarHeaderHash(file),
  };
}

// Only named synthetic fixtures reach patchAsar. Never accept a file path or archive here.
const chunk = 4 * 1024 * 1024;
const sizes = new Map([
  ['empty-file', 0], ['below-chunk', chunk - 1], ['exact-chunk', chunk],
  ['above-chunk', chunk + 1], ['two-chunks', chunk * 2], ['third-chunk', chunk * 2 + 37],
]);

function encodeArchive(files, body) {
  const header = Buffer.from(JSON.stringify({ files }));
  const padding = Buffer.alloc((4 - header.length % 4) % 4);
  const prefix = Buffer.alloc(16);
  const payloadSize = 8 + header.length + padding.length;
  [4, payloadSize, payloadSize - 4, header.length].forEach((n, i) => prefix.writeUInt32LE(n, 4 * i));
  return Buffer.concat([prefix, header, padding, ...body]);
}

function originalArchive(mode) {
  const asset = Buffer.from([0, 128, 255]);
  const pkg = Buffer.from('{"name":"fixture","main":"index.js","version":"1.2.3"}');
  const main = Buffer.from('fixture();');
  const size = sizes.get(mode);
  const binary = Buffer.alloc(size ?? 0);
  // A repeated chunk or a lost trailing byte must be visible in the comparison.
  for (let i = 0; i < binary.length; i++) binary[i] = (i * 31 + (i >>> 16)) & 255;
  const nested = {
    'café.bin': { size: 3, offset: '0' },
    'native.node': { unpacked: true, size: 999 },
  };
  if (size !== undefined) {
    nested['keep.bin'] = { size, offset: String(asset.length + pkg.length), executable: true };
  }
  return encodeArchive({
    'package.json': { size: pkg.length, offset: '3' },
    nested: { files: nested },
    'index.js': { size: main.length, offset: String(asset.length + pkg.length + binary.length) },
  }, [asset, pkg, binary, main]);
}

// Build old layouts from a known-good first patch so each case changes one input.
function existingArchive(file, mode) {
  const bytes = fs.readFileSync(file);
  const { header: { files }, dataOffset } = readAsarHeader(file);
  const build = files['.vite'].files.build.files;
  const wrapper = build['ccu_wrapper.js'];
  const marker = files['.ccu-marker.json'];
  const pkg = files['package.json'];
  const read = node => {
    const start = dataOffset + Number(node.offset);
    return bytes.subarray(start, start + node.size);
  };
  const parts = new Map([files.nested.files['café.bin'], pkg, files['index.js'], wrapper, marker]
    .map(node => [node, read(node)]));
  switch (mode) {
    case 'payload-only':
      return bytes;
    case 'earlier-bootstrap': {
      const original = read(wrapper).toString();
      const earlier = original.replace("  path.join(ccuRoot(), 'runtime.old', 'wrapper-runtime.js'),\n", '');
      if (earlier === original) throw new Error('Earlier bootstrap fixture needs updating');
      parts.set(wrapper, Buffer.from(earlier));
      break;
    }
    case 'legacy-main': {
      const manifest = JSON.parse(read(pkg));
      delete manifest._originalMain;
      parts.set(pkg, Buffer.from(JSON.stringify(manifest)));
      parts.set(wrapper, Buffer.from('// __CLAUDE_COUNT_USAGE_WRAPPER__\n// old loader'));
      break;
    }
    case 'changed-wrapper':
      parts.set(wrapper, Buffer.from('// obsolete loader'));
      break;
    case 'stale-marker':
      parts.set(marker, Buffer.from('{"patchVersion":"obsolete"}'));
      break;
    case 'invalid-marker':
      parts.set(marker, Buffer.from('{'));
      break;
    case 'missing-marker':
      parts.delete(marker);
      delete files['.ccu-marker.json'];
      break;
    default:
      throw new Error('Unknown repack fixture');
  }
  let offset = 0;
  for (const [node, data] of parts) {
    node.offset = String(offset);
    node.size = data.length;
    if (node.integrity) {
      const hash = require('node:crypto').createHash('sha256').update(data).digest('hex');
      node.integrity.hash = hash;
      node.integrity.blocks = [hash];
    }
    offset += data.length;
  }
  return encodeArchive(files, [...parts.values()]);
}

async function repack(dir, file, mode) {
  const original = originalArchive(mode);
  fs.writeFileSync(file, original);
  const sidecar = path.join(file + '.unpacked', 'nested', 'native.node');
  fs.mkdirSync(path.dirname(sidecar), { recursive: true });
  const native = Buffer.alloc(999, 0xa5);
  fs.writeFileSync(sidecar, native);
  const ext = path.join(dir, 'extension');
  fs.mkdirSync(ext);
  fs.writeFileSync(path.join(ext, 'manifest.json'), '{"version":"2.0.1"}');
  const options = { healMode: true, runtimeDir: dir, isClaudeRunning: () => false };
  // Confine the fixed clock and muted progress output to this one-shot test process.
  const RealDate = Date;
  global.Date = class extends RealDate {
    constructor(...args) { super(...(args.length ? args : ['2026-01-02T03:04:05.000Z'])); }
  };
  console.log = () => {};
  const first = await patchAsar(file, ext, () => {}, options);
  let rewrites = 0;
  if (mode && !sizes.has(mode)) {
    const prior = existingArchive(file, mode);
    fs.writeFileSync(file, prior);
    if (mode === 'payload-only') fs.writeFileSync(path.join(ext, 'manifest.json'), '{"version":"9.9.9"}');
    const upgrade = await patchAsar(file, ext, () => { rewrites++; }, options);
    if (upgrade.alreadyPatched && !prior.equals(fs.readFileSync(file))) throw new Error('No-op changed archive');
  }
  const bytes = fs.readFileSync(file);
  const { header: index, dataOffset } = readAsarHeader(file);
  const wrapper = index.files['.vite'].files.build.files['ccu_wrapper.js'];
  const start = dataOffset + Number(wrapper.offset);
  const repeat = await patchAsar(file, ext, () => { throw new Error('unexpected rewrite'); }, options);
  return {
    rewrites,
    backupIntact: original.equals(fs.readFileSync(first.backupAsar)),
    sidecarIntact: native.equals(fs.readFileSync(sidecar)),
    archive: bytes.toString('base64'),
    wrapper: bytes.subarray(start, start + wrapper.size).toString('base64'),
    version: PATCH_VERSION,
    stable: repeat.alreadyPatched && bytes.equals(fs.readFileSync(file)),
    digest: computeAsarHeaderHash(file),
  };
}

async function main() {
  const inputs = JSON.parse(fs.readFileSync(0, 'utf8'));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ccu-parity-'));
  try {
    const file = path.join(dir, 'fixture.asar');
    switch (process.argv[2] || 'headers') {
      case 'headers':
        return inputs.map(bytes => compareInput(Buffer.from(bytes, 'base64'), file));
      case 'markers':
        return inputs.map(bytes => {
          fs.writeFileSync(file, Buffer.from(bytes, 'base64'));
          return checkPatch({ asarPath: file, expectedPatchVersion: 'fixture-v1' }).state;
        });
      case 'tables':
        return inputs.map(({ table, overrides }) =>
          integrityTableDigestFromTable(table, overrides)?.toString('hex') || '');
      case 'repack':
        return await repack(dir, file, inputs);
      default:
        throw new Error('Unknown comparison');
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

main().then(result => process.stdout.write(JSON.stringify(result))).catch(err => {
  console.error(err);
  process.exitCode = 1;
});
