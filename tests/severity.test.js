'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const {
  SEVERITY_THRESHOLDS,
  getSeverity,
  getUsageWarning,
  formatUsageWarnings,
  usageTip,
  peakTip,
} = require('../content-components/usage_chip.js');

// Minimal DOM shim supporting the exact markup and operations used by CounterView.strip().
function createFakeDocument() {
  class FakeEl {
    constructor(tag) {
      this.tagName = tag.toUpperCase();
      this.children = [];
      this.attrs = {};
      this.style = {};
      this.parentElement = null;
      this.hidden = false;
      this._text = '';
      this.className = '';
    }
    get firstElementChild() { return this.children[0] || null; }
    get lastElementChild() { return this.children[this.children.length - 1] || null; }
    get previousElementSibling() {
      if (!this.parentElement) return null;
      const idx = this.parentElement.children.indexOf(this);
      return idx > 0 ? this.parentElement.children[idx - 1] : null;
    }
    get textContent() {
      if (this.children.length === 0) return this._text;
      return this._text + this.children.map(c => c.textContent).join('');
    }
    set textContent(v) { this._text = String(v); this.children = []; }
    setAttribute(k, v) { this.attrs[k] = String(v); if (k === 'class') this.className = String(v); }
    removeAttribute(k) { delete this.attrs[k]; }
    getAttribute(k) { return Object.hasOwn(this.attrs, k) ? this.attrs[k] : null; }
    hasAttribute(k) { return Object.hasOwn(this.attrs, k); }
    append(...nodes) {
      for (const node of nodes) {
        if (!node) continue;
        const list = node._isFragment ? [...node.children] : [node];
        for (const child of list) {
          if (child.parentElement) {
            const old = child.parentElement.children.indexOf(child);
            if (old >= 0) child.parentElement.children.splice(old, 1);
          }
          child.parentElement = this;
          this.children.push(child);
        }
      }
    }
    before(node) {
      if (!this.parentElement || !node) return;
      const idx = this.parentElement.children.indexOf(this);
      const list = node._isFragment ? [...node.children] : [node];
      for (const child of list) child.parentElement = this.parentElement;
      this.parentElement.children.splice(idx, 0, ...list);
    }
    _all() {
      const out = [];
      for (const c of this.children) {
        out.push(c);
        out.push(...c._all());
      }
      return out;
    }
    _matches(sel) {
      if (sel === '.bar i') return this.tagName === 'I' && this.parentElement?.className.split(/\s+/).includes('bar');
      if (/^\.[a-z]+$/.test(sel)) return this.className.split(/\s+/).includes(sel.slice(1));
      if (sel === 'button') return this.tagName === 'BUTTON';
      return false;
    }
    querySelectorAll(sel) { return this._all().filter(el => el._matches(sel)); }
    querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
  }

  function parseHtml(html) {
    const root = new FakeEl('fragment');
    root._isFragment = true;
    const stack = [root];
    const tokenRe = /<\/?([a-zA-Z0-9]+)([^>]*)>|([^<]+)/g;
    const voidTags = new Set();
    let m;
    while ((m = tokenRe.exec(html))) {
      if (m[3] !== undefined) {
        const text = m[3].trim();
        if (text) stack[stack.length - 1]._text += text;
        continue;
      }
      const isClose = m[0].startsWith('</');
      const tag = m[1].toLowerCase();
      if (isClose) {
        if (stack.length > 1) stack.pop();
        continue;
      }
      const el = new FakeEl(tag);
      const attrRe = /([a-zA-Z0-9:-]+)(?:="([^"]*)")?/g;
      let a;
      while ((a = attrRe.exec(m[2] || ''))) {
        el.setAttribute(a[1], a[2] === undefined ? '' : a[2]);
      }
      stack[stack.length - 1].append(el);
      if (!voidTags.has(tag) && !m[0].endsWith('/>')) stack.push(el);
    }
    return root;
  }

  return {
    createElement(tag) {
      if (tag === 'template') {
        const tpl = { content: null };
        Object.defineProperty(tpl, 'innerHTML', {
          set(val) { tpl.content = parseHtml(val); },
        });
        return tpl;
      }
      return new FakeEl(tag);
    },
  };
}

function loadCounterView() {
  const ctx = vm.createContext({ document: createFakeDocument(), console });
  const src = fs.readFileSync(path.join(__dirname, '../content-components/usage_chip.js'), 'utf8');
  vm.runInContext(src, ctx);
  return vm.runInContext('CounterView', ctx);
}

test('getSeverity handles exact 70/90 thresholds and edge inputs', () => {
  const cases = [
    [0, 'normal'],
    [69, 'normal'],
    [69.9, 'normal'],
    [70, 'warning'],
    [89, 'warning'],
    [89.9, 'warning'],
    [90, 'critical'],
    [100, 'critical'],
    [null, 'normal'],
    [undefined, 'normal'],
    [125, 'critical'],
  ];
  for (const [input, expected] of cases) {
    assert.equal(getSeverity(input), expected, `getSeverity(${String(input)})`);
  }
});

test('widget markup sets data-meter and data-severity independently across all 3 placements', () => {
  const CounterView = loadCounterView();
  const scenarios = [
    { session: 16, weekly: 92, retained: "Last known · Fri 07:39 PM", expected: ['normal', 'critical'] },
    { session: 70, weekly: 69.9, expected: ['warning', 'normal'] },
    { session: 90, weekly: 75, expected: ['critical', 'warning'] },
    { session: null, weekly: 105, expected: ['normal', 'critical'] },
  ];

  for (const placement of ['sidebar', 'composer', 'header']) {
    const view = CounterView.strip(placement, true);
    for (const sc of scenarios) {
      view.update({
        peak: true,
        meters: [
          { visible: true, percent: sc.session, retained: sc.retained, time: '1h 00m', reset: '12:00 PM' },
          { visible: true, percent: sc.weekly, time: '2d 00h', reset: 'Fri 09:00 AM' },
        ],
      });
      const values = view.node.querySelectorAll('.pct');
      const fills = view.node.querySelectorAll('.bar i');
      assert.equal(values.length, 2, `${placement}: expected 2 percentage elements`);
      assert.equal(fills.length, 2, `${placement}: expected 2 bar fill elements`);
      assert.equal(values[0].style.opacity, sc.retained ? '0.65' : '');
      assert.equal(fills[0].style.opacity, values[0].style.opacity);
      assert.equal(values[1].style.opacity, '');
      // The hover card carries the retained note; a native title would show twice.
      assert.ok(!values[0].title);
      assert.equal(values[0].getAttribute('data-meter'), 'session');
      assert.equal(values[1].getAttribute('data-meter'), 'weekly');
      assert.equal(values[0].getAttribute('data-severity'), sc.expected[0], `${placement} session ${sc.session}`);
      assert.equal(values[1].getAttribute('data-severity'), sc.expected[1], `${placement} weekly ${sc.weekly}`);
      assert.equal(fills[0].getAttribute('data-meter'), 'session');
      assert.equal(fills[1].getAttribute('data-meter'), 'weekly');
      assert.equal(fills[0].getAttribute('data-severity'), sc.expected[0], `${placement} session fill ${sc.session}`);
      assert.equal(fills[1].getAttribute('data-severity'), sc.expected[1], `${placement} weekly fill ${sc.weekly}`);
    }
  }
});

test('reference HTML and usage_chip.js share exact severity color tokens', () => {
  const chipSrc = fs.readFileSync(path.join(__dirname, '../content-components/usage_chip.js'), 'utf8');
  const expectedRules = [
    '--warning:#F2B84B;--critical:#F0716A',
    '--warning:#9A6700;--critical:#C2362E',
    '[data-meter][data-severity=normal]{--bar:#D97757}',
    '[data-meter][data-severity=warning]{--bar:var(--warning)}',
    '[data-meter][data-severity=critical]{--bar:var(--critical)}',
    '.bar i[data-severity]{background:var(--bar)}',
    '.pct[data-severity=warning],.pct[data-severity=critical]{color:var(--bar)}',
  ];
  for (const rule of expectedRules) {
    assert.ok(chipSrc.includes(rule), `usage_chip.js missing rule: ${rule}`);
  }
  for (const file of ['glance-strip.html', 'placements.html', 'settings.html']) {
    const html = fs.readFileSync(path.join(__dirname, '../reference', file), 'utf8');
    for (const rule of expectedRules) {
      assert.ok(html.includes(rule), `reference/${file} missing rule: ${rule}`);
    }
  }
});

test('alert level matches severity level across all unified thresholds', () => {
  const cases = [
    [0, 'normal', null],
    [69.9, 'normal', null],
    [70, 'warning', `Session usage reached ${SEVERITY_THRESHOLDS.warning}%`],
    [79, 'warning', `Session usage reached ${SEVERITY_THRESHOLDS.warning}%`],
    [80, 'warning', `Session usage reached ${SEVERITY_THRESHOLDS.warning}%`],
    [89.9, 'warning', `Session usage reached ${SEVERITY_THRESHOLDS.warning}%`],
    [90, 'critical', `Session usage reached ${SEVERITY_THRESHOLDS.critical}%`],
    [94, 'critical', `Session usage reached ${SEVERITY_THRESHOLDS.critical}%`],
    [95, 'critical', `Session usage reached ${SEVERITY_THRESHOLDS.critical}%`],
    [100, 'critical', `Session usage reached ${SEVERITY_THRESHOLDS.critical}%`],
    [null, 'normal', null],
  ];

  for (const [percent, expectedLevel, expectedMsg] of cases) {
    assert.equal(getSeverity(percent), expectedLevel, `severity(${String(percent)})`);
    assert.equal(getUsageWarning({ visible: true, percent }, 'Session'), expectedMsg, `warning(${String(percent)})`);
  }

  // Hidden meters and disabled warn toggle emit no alert text.
  assert.equal(getUsageWarning({ visible: false, percent: 95 }, 'Weekly'), null);
  assert.equal(formatUsageWarnings([
    { visible: true, percent: 70 },
    { visible: true, percent: 90 },
  ], true), `Session usage reached ${SEVERITY_THRESHOLDS.warning}% · Weekly usage reached ${SEVERITY_THRESHOLDS.critical}%`);
  assert.equal(formatUsageWarnings([
    { visible: true, percent: 95 },
    { visible: true, percent: 95 },
  ], false), '');
});

test('settings text is derived from SEVERITY_THRESHOLDS and matches reference/settings.html', () => {
  assert.deepEqual(SEVERITY_THRESHOLDS, { warning: 70, critical: 90 });
  const expectedText = `Warn at ${SEVERITY_THRESHOLDS.warning}% and ${SEVERITY_THRESHOLDS.critical}%`;

  const CounterView = loadCounterView();
  const settingsNode = CounterView.settings();
  assert.ok(settingsNode.textContent.includes(expectedText), `CounterView.settings() missing "${expectedText}"`);

  const chipSrc = fs.readFileSync(path.join(__dirname, '../content-components/usage_chip.js'), 'utf8');
  assert.ok(chipSrc.includes('Warn at ${SEVERITY_THRESHOLDS.warning}% and ${SEVERITY_THRESHOLDS.critical}%'));
  assert.ok(!chipSrc.includes('80%'), 'usage_chip.js must not contain stale 80% threshold');
  assert.ok(!chipSrc.includes('95%'), 'usage_chip.js must not contain stale 95% threshold');

  const refSettings = fs.readFileSync(path.join(__dirname, '../reference/settings.html'), 'utf8');
  assert.ok(refSettings.includes(expectedText), `reference/settings.html missing "${expectedText}"`);
  assert.ok(!refSettings.includes('Warn at 80% and 95%'));
});

test('hover card shows used and total tokens, and says when no total is known', () => {
  const meter = { percent: 16, time: '4h 48m', reset: '12:30 AM', retained: 'Last known · Fri 07:39 PM' };
  const known = usageTip('session', meter, 250000);
  assert.deepEqual(known.bar.ends, ['40,000 used', 'of about 250,000 tokens']);
  assert.deepEqual(known.lines, ['Resets 12:30 AM, in 4h 48m', meter.retained]);
  assert.match(known.note, /estimates/);
  const unknown = usageTip('weekly', { ...meter, percent: 24 }, undefined);
  assert.deepEqual(unknown.bar.ends, ['24% used', '76% left']);
  assert.match(unknown.note, /does not report a token total/);
  assert.equal(usageTip('session', { percent: null, time: '—', reset: '—' }, 250000).bar, undefined);
});

test('peak hover card counts down to 11:00 Pacific in winter and summer', () => {
  Object.assign(globalThis, { PEAK_TIMEZONE: 'America/Los_Angeles', PEAK_START_HOUR_PT: 5, PEAK_END_HOUR_PT: 11 });
  for (const eightAm of ['2026-12-23T16:00:00Z', '2026-07-22T15:00:00Z']) {
    const tip = peakTip(new Date(eightAm));
    assert.equal(tip.value, '3h 0m left');
    assert.equal(tip.bar.percent, 50);
  }
});

test('a message replaces empty bars, and there is no expand button', () => {
  const CounterView = loadCounterView();
  const none = { visible: true, percent: null, time: '–', reset: '–' };
  for (const placement of ['sidebar', 'composer', 'header']) {
    const view = CounterView.strip(placement);
    assert.deepEqual(view.node.querySelectorAll('button').map(b => b.getAttribute('aria-label')), ['Refresh', 'Settings']);
    view.update({ meters: [none, none], peak: false, message: 'Send a message to see your usage.' });
    assert.ok(view.node.querySelectorAll('.row').every(row => row.hidden));
    assert.equal(view.node.querySelector('.message').hidden, false);
    view.update({ meters: [{ ...none, percent: 16 }, none], peak: true, message: null });
    assert.ok(view.node.querySelectorAll('.row').every(row => !row.hidden));
    assert.equal(view.node.querySelector('.message').hidden, true);
  }
});
