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

// Only patch a fixed synthetic archive. No caller-provided archive or path reaches patchAsar.
async function repack(dir, file) {
  const asset = Buffer.from([0, 128, 255]);
  const pkg = Buffer.from('{"name":"fixture","main":"index.js","version":"1.2.3"}');
  const main = Buffer.from('fixture();');
  const header = Buffer.from(JSON.stringify({ files: {
    'package.json': { size: pkg.length, offset: '3' },
    nested: { files: {
      'café.bin': { size: 3, offset: '0' },
      'native.node': { unpacked: true, size: 999 },
    } },
    'index.js': { size: main.length, offset: String(3 + pkg.length) },
  } }));
  const padding = Buffer.alloc((4 - header.length % 4) % 4);
  const prefix = Buffer.alloc(16);
  const payloadSize = 8 + header.length + padding.length;
  [4, payloadSize, payloadSize - 4, header.length].forEach((n, i) => prefix.writeUInt32LE(n, 4 * i));
  fs.writeFileSync(file, Buffer.concat([prefix, header, padding, asset, pkg, main]));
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
  await patchAsar(file, ext, () => {}, options);
  const bytes = fs.readFileSync(file);
  const { header: index, dataOffset } = readAsarHeader(file);
  const wrapper = index.files['.vite'].files.build.files['ccu_wrapper.js'];
  const start = dataOffset + Number(wrapper.offset);
  const repeat = await patchAsar(file, ext, () => { throw new Error('unexpected rewrite'); }, options);
  return {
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
        return await repack(dir, file);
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
