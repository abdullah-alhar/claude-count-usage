'use strict';
/**
 * Writes the tracker's own fixed log messages into lib/redact.js, so debug logs stay readable.
 * Only literal strings from the source qualify; anything built at runtime is still redacted.
 */
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const target = path.join(root, 'lib', 'redact.js');
const BEGIN = '// BEGIN generated log labels';
const END = '// END generated log labels';

function sources() {
  const out = ['background.js', 'wrapper-runtime.js'];
  for (const dir of ['bg-components', 'content-components', 'injections']) {
    for (const name of fs.readdirSync(path.join(root, dir))) {
      if (name.endsWith('.js')) out.push(dir + '/' + name);
    }
  }
  return out;
}

function collectLabels() {
  const call = /\b(?:Log|RawLog|writeTrackerLog|startupLog)\(\s*(?:(["'])(?:debug|warn|error)\1\s*,\s*)?(["'])((?:\\.|(?!\2)[^\\\n])*)\2/g;
  const labels = new Set();
  for (const file of sources()) {
    for (const match of fs.readFileSync(path.join(root, file), 'utf8').matchAll(call)) {
      labels.add(match[3].replace(/\\(.)/g, '$1'));
    }
  }
  return [...labels].sort();
}

function render(current) {
  const start = current.indexOf(BEGIN);
  const end = current.indexOf(END);
  if (start < 0 || end < 0) throw new Error('lib/redact.js is missing the label markers');
  const list = collectLabels().map(label => '  ' + JSON.stringify(label)).join(',\n');
  return current.slice(0, start) + BEGIN + ' (node scripts/build-log-labels.js)\nvar redactLabels = new Set([\n' +
    list + '\n]);\n' + current.slice(end);
}

if (require.main === module) {
  fs.writeFileSync(target, render(fs.readFileSync(target, 'utf8')));
}

module.exports = { render, collectLabels };
