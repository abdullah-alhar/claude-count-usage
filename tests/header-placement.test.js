'use strict';

const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const { resolveHeaderSlot, HEADER_BAR_FULL_WIDTH, HEADER_BAR_MIN_WIDTH } = require('../content-components/usage_chip.js');

test('screenshot geometry fits in shrunk mode inside the Upgrade-to-Share gap', () => {
	const band = { left: 0, right: 1288, top: 0, bottom: 42 };
	const obstacles = [
		{ left: 259, top: 10, right: 445, bottom: 32 },  // chat title
		{ left: 693, top: 8, right: 841, bottom: 34 },   // Free plan · Upgrade chip
		{ left: 1196, top: 6, right: 1246, bottom: 36 }, // Share button
		{ left: 1262, top: 6, right: 1276, bottom: 36 }, // panel toggle
	];
	const result = resolveHeaderSlot({
		band,
		obstacles,
		fullWidth: 375,
		minWidth: 323,
		height: 35,
		margin: 8,
	});
	assert.equal(result.mode, 'shrunk');
	assert.ok(result.left >= 849, `expected left >= 849, got ${result.left}`);
	assert.ok(result.left + result.width <= 1188, `expected right <= 1188, got ${result.left + result.width}`);
	assert.ok(result.top >= 0, `expected top >= 0, got ${result.top}`);
	assert.ok(result.top + 35 <= band.bottom, `expected bottom <= ${band.bottom}, got ${result.top + 35}`);
});

test('wide window with ample free gap selects full mode right-aligned in gap', () => {
	const band = { left: 0, right: 1600, top: 0, bottom: 48 };
	const obstacles = [
		{ left: 200, top: 10, right: 380, bottom: 34 },
		{ left: 1480, top: 8, right: 1540, bottom: 38 },
		{ left: 1556, top: 8, right: 1584, bottom: 38 },
	];
	const result = resolveHeaderSlot({
		band,
		obstacles,
		fullWidth: 375,
		minWidth: 323,
		height: 35,
		margin: 8,
	});
	assert.equal(result.mode, 'full');
	assert.equal(result.width, 375);
	assert.equal(result.left + result.width, 1472);
	assert.ok(result.left >= 388);
	assert.ok(result.top >= band.top && result.top + 35 <= band.bottom);
});

test('obstacles filling the header band trigger fallback mode', () => {
	const band = { left: 0, right: 900, top: 0, bottom: 42 };
	const obstacles = [
		{ left: 0, top: 0, right: 320, bottom: 42 },
		{ left: 320, top: 0, right: 620, bottom: 42 },
		{ left: 620, top: 0, right: 900, bottom: 42 },
	];
	const result = resolveHeaderSlot({
		band,
		obstacles,
		fullWidth: 375,
		minWidth: 323,
		height: 35,
		margin: 8,
	});
	assert.equal(result.mode, 'fallback');
	assert.ok(result.top + 35 <= band.bottom);
});

test('top + height never exceeds band.bottom across varied inputs', () => {
	const widths = [320, 480, 768, 1024, 1288, 1920];
	const bottoms = [24, 34, 35, 42, 48, 64];
	const heights = [28, 35, 44];
	const margins = [0, 4, 8, 12];
	const obstacleSets = [
		[],
		[{ left: 0, top: 0, right: 2000, bottom: 80 }],
		[{ left: 100, top: 100, right: 900, bottom: 140 }], // outside band vertically
		[
			{ left: 100, top: 2, right: 260, bottom: 30 },
			{ left: 240, top: 4, right: 500, bottom: 32 }, // overlapping
			{ left: 700, top: 0, right: 900, bottom: 48 },
		],
	];

	for (const right of widths) {
		for (const bottom of bottoms) {
			for (const height of heights) {
				for (const margin of margins) {
					for (const obstacles of obstacleSets) {
						const band = { left: 0, right, top: 0, bottom };
						const result = resolveHeaderSlot({
							band,
							obstacles,
							fullWidth: 375,
							minWidth: 323,
							height,
							margin,
						});
						assert.ok(['full', 'shrunk', 'fallback'].includes(result.mode));
						assert.ok(
							result.top + height <= band.bottom,
							`overflowed band: right=${right} bottom=${bottom} height=${height} margin=${margin} -> top=${result.top}`
						);
						if (bottom < height) assert.equal(result.mode, 'fallback');
					}
				}
			}
		}
	}
});

test('widget own host passed in obstacles is ignored', () => {
	const band = { left: 0, right: 1200, top: 0, bottom: 44 };
	const selfRect = { left: 600, top: 4, right: 1180, bottom: 39 };
	const selfHost = { contains: el => el === selfChild };
	const selfChild = {};

	const byIdentity = resolveHeaderSlot({
		band,
		obstacles: [selfRect],
		fullWidth: 375,
		minWidth: 323,
		height: 35,
		margin: 8,
		self: selfRect,
	});
	assert.equal(byIdentity.mode, 'full');

	const byFlag = resolveHeaderSlot({
		band,
		obstacles: [{ ...selfRect, isSelf: true }],
		fullWidth: 375,
		minWidth: 323,
		height: 35,
		margin: 8,
	});
	assert.equal(byFlag.mode, 'full');

	const byDataset = resolveHeaderSlot({
		band,
		obstacles: [{ ...selfRect, dataset: { ccuCounter: '' } }],
		fullWidth: 375,
		minWidth: 323,
		height: 35,
		margin: 8,
	});
	assert.equal(byDataset.mode, 'full');

	const byElement = resolveHeaderSlot({
		band,
		obstacles: [{ ...selfRect, el: selfChild }],
		fullWidth: 375,
		minWidth: 323,
		height: 35,
		margin: 8,
		self: selfHost,
	});
	assert.equal(byElement.mode, 'full');
});

test('equal-width free gaps prefer the rightmost gap and ignore off-band obstacles', () => {
	const band = { left: 0, right: 1000, top: 0, bottom: 44 };
	// Two equal gaps: [8, 442] (434px) and [558, 992] (434px).
	const obstacles = [
		{ left: 450, top: 4, right: 550, bottom: 38 },
		{ left: 600, top: 60, right: 980, bottom: 100 }, // below band, must be ignored
	];
	const result = resolveHeaderSlot({
		band,
		obstacles,
		fullWidth: 375,
		minWidth: 323,
		height: 35,
		margin: 8,
	});
	assert.equal(result.mode, 'full');
	assert.equal(result.left + result.width, 992);
});

test('UsageChip falls back to composer when header is crowded and returns automatically without changing saved placement', () => {
	class Element {
		constructor(tag, attrs = {}) {
			this.tag = tag;
			this.attrs = attrs;
			this.children = [];
			this.parentElement = null;
			this.style = { cssText: '' };
			this.dataset = {};
			this.rect = { left: 0, top: 0, right: 0, bottom: 0 };
			this.offsetWidth = 0;
			this.offsetHeight = 0;
		}
		get nextElementSibling() {
			const s = this.parentElement?.children || [];
			return s[s.indexOf(this) + 1] || null;
		}
		getClientRects() { return this.rect.right > this.rect.left ? [this.rect] : []; }
		getBoundingClientRect() { return this.rect; }
		contains(node) { return this === node || this.children.some(c => c.contains(node)); }
		matches(sel) {
			return sel.split(',').some(p => {
				const s = p.trim();
				if (s === this.tag) return true;
				const m = s.match(/^\[([\w-]+)(?:="([^"]*)")?\]$/);
				return !!m && Object.hasOwn(this.attrs, m[1]) && (m[2] === undefined || this.attrs[m[1]] === m[2]);
			});
		}
		closest(sel) { return this.matches(sel) ? this : this.parentElement?.closest(sel) || null; }
		querySelectorAll(sel) {
			return this.children.flatMap(c => [...(c.matches(sel) ? [c] : []), ...c.querySelectorAll(sel)]);
		}
		querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
		insertBefore(node, ref) {
			node.remove();
			const idx = ref ? this.children.indexOf(ref) : this.children.length;
			this.children.splice(idx, 0, node);
			node.parentElement = this;
		}
		appendChild(node) { this.insertBefore(node, null); }
		remove() {
			if (!this.parentElement) return;
			const idx = this.parentElement.children.indexOf(this);
			if (idx >= 0) this.parentElement.children.splice(idx, 1);
			this.parentElement = null;
		}
	}

	const document = new Element('document');
	const body = new Element('body');
	const main = new Element('main');
	const header = new Element('header');
	header.rect = { left: 0, top: 0, right: 1288, bottom: 42 };
	const sidebarNav = new Element('button');
	sidebarNav.rect = { left: 0, top: 6, right: 259, bottom: 36 };
	const title = new Element('button');
	title.rect = { left: 259, top: 10, right: 445, bottom: 32 };
	const upgrade = new Element('button');
	upgrade.rect = { left: 693, top: 8, right: 841, bottom: 34 };
	const blocker = new Element('button');
	blocker.rect = { left: 0, top: 0, right: 1288, bottom: 42 };
	const share = new Element('button');
	share.rect = { left: 1196, top: 6, right: 1246, bottom: 36 };
	const panelToggle = new Element('button');
	panelToggle.rect = { left: 1262, top: 6, right: 1276, bottom: 36 };
	const form = new Element('form');
	const editor = new Element('textarea');
	editor.rect = { left: 200, top: 600, right: 900, bottom: 660 };
	form.appendChild(editor);
	header.appendChild(sidebarNav);
	header.appendChild(title);
	header.appendChild(upgrade);
	header.appendChild(blocker);
	header.appendChild(share);
	header.appendChild(panelToggle);
	main.appendChild(header);
	main.appendChild(form);
	body.appendChild(main);
	document.appendChild(body);
	document.body = body;
	document.createElement = tag => new Element(tag);

	const logs = [];
	const context = vm.createContext({
		document,
		innerWidth: 1288,
		innerHeight: 800,
		SELECTORS: { MODEL_SELECTOR: '[data-testid="model-selector-dropdown"]', CHAT_MENU: '[data-testid="chat-title-split"]' },
		getComputedStyle: el => ({ visibility: 'visible', display: 'block', opacity: '1', borderRadius: '0px', ...el.style }),
		Log: (...args) => logs.push(args.join(' ')),
	});
	vm.runInContext(readFileSync(path.join(__dirname, '../content-components/usage_chip.js'), 'utf8'), context);

	const chip = vm.runInContext('Object.create(UsageChip.prototype)', context);
	chip.host = new Element('div');
	chip.host.dataset.ccuCounter = '';
	chip.host.offsetWidth = 375;
	chip.host.offsetHeight = 35;
	const bar1 = new Element('div');
	const bar2 = new Element('div');
	bar1.style.width = HEADER_BAR_FULL_WIDTH + 'px';
	bar2.style.width = HEADER_BAR_FULL_WIDTH + 'px';
	chip.view = { node: { querySelectorAll: () => [bar1, bar2] } };
	chip.setLayout = layout => { chip.layout = layout; };
	chip.ui = { state: { placement: 'header' } };

	// 1. Crowded header -> falls back to composer without altering saved placement
	chip.mount('header');
	assert.equal(chip.layout, 'composer');
	assert.equal(chip.host.parentElement, form);
	assert.equal(chip.ui.state.placement, 'header');
	assert.equal(chip.headerMode, 'fallback');

	// 2. Blocker removed -> shrinks into the 849..1188 gap inside headerBand
	blocker.remove();
	chip.mount('header');
	assert.equal(chip.layout, 'header');
	assert.equal(chip.host.parentElement, body);
	assert.equal(chip.headerMode, 'shrunk');
	assert.ok(parseFloat(chip.host.style.left) >= 849);
	assert.ok(parseFloat(chip.host.style.top) + 35 <= 42);
	const shrunkBarWidth = parseFloat(bar1.style.width);
	assert.ok(shrunkBarWidth >= HEADER_BAR_MIN_WIDTH && shrunkBarWidth < HEADER_BAR_FULL_WIDTH);

	// 3. Upgrade chip closed -> returns to full mode with 50px bars
	upgrade.remove();
	chip.mount('header');
	assert.equal(chip.headerMode, 'full');
	assert.equal(bar1.style.width, HEADER_BAR_FULL_WIDTH + 'px');
	assert.equal(bar2.style.width, HEADER_BAR_FULL_WIDTH + 'px');
	assert.ok(logs.some(l => l.includes('fallback')));
	assert.ok(logs.some(l => l.includes('shrunk')));
	assert.ok(logs.some(l => l.includes('full')));
});
