'use strict';

// Test-only Node oracle. Accept fixture bytes on stdin, never a path to a real app.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { readAsarHeader, computeAsarHeaderHash } = require('../../desktop-injector.js');
const { readAsarHeaderMinimal } = require('../../heal/check.js');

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

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ccu-parity-'));
try {
  const inputs = JSON.parse(fs.readFileSync(0, 'utf8'));
  const file = path.join(dir, 'fixture.asar');
  process.stdout.write(JSON.stringify(inputs.map(bytes => compareInput(Buffer.from(bytes, 'base64'), file))));
} finally {
  fs.rmSync(dir, { recursive: true, force: true });
}
