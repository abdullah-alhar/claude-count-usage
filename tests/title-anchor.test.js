'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');

const {
	resolveTitleAnchor,
	resetTitleAnchorMissLog,
	TITLE_ANCHOR_SELECTORS,
} = require('../content-components/title_anchor.js');

function makeEl(tag, opts = {}) {
	const attrs = { ...(opts.attrs || {}) };
	const el = {
		tagName: tag.toUpperCase(),
		className: opts.className || '',
		textContent: opts.textContent || '',
		parentElement: opts.parentElement || null,
		children: [],
		ownerDocument: opts.ownerDocument || null,
		__styles: opts.styles || { display: 'block', visibility: 'visible', opacity: '1' },
		__rect: opts.rect || { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 },
		getAttribute(name) { return Object.hasOwn(attrs, name) ? attrs[name] : null; },
		hasAttribute(name) { return Object.hasOwn(attrs, name); },
		getBoundingClientRect() { return this.__rect; },
		matches(selector) {
			return selector.split(',').some(part => matchesSingle(this, part.trim()));
		},
		closest(selector) {
			let cur = this;
			while (cur) {
				if (cur.matches(selector)) return cur;
				cur = cur.parentElement;
			}
			return null;
		},
		querySelectorAll(selector) {
			const out = [];
			const walk = (node) => {
				for (const child of node.children) {
					if (selector === '*' || child.matches(selector)) out.push(child);
					walk(child);
				}
			};
			walk(this);
			return out;
		},
		appendChild(child) {
			child.parentElement = this;
			this.children.push(child);
			return child;
		},
	};
	return el;
}

function matchesSingle(el, sel) {
	if (sel === '*') return true;
	const attrContains = sel.match(/^\[([\w-]+)\*="([^"]+)"(?:\s+i)?\]$/);
	if (attrContains) {
		const val = el.getAttribute(attrContains[1]);
		return val != null && val.toLowerCase().includes(attrContains[2].toLowerCase());
	}
	const attrExact = sel.match(/^\[([\w-]+)="([^"]+)"\]$/);
	if (attrExact) {
		return el.getAttribute(attrExact[1]) === attrExact[2];
	}
	const attrPresence = sel.match(/^\[([\w-]+)\]$/);
	if (attrPresence) {
		return el.hasAttribute(attrPresence[1]);
	}
	return el.tagName.toLowerCase() === sel.toLowerCase();
}

function makeDoc(header) {
	const root = makeEl('document');
	const body = makeEl('body');
	const main = makeEl('main');
	if (header) main.appendChild(header);
	body.appendChild(main);
	root.appendChild(body);
	return {
		body,
		documentElement: root,
		querySelectorAll: (sel) => root.querySelectorAll(sel),
	};
}

function makeWin(extra = {}) {
	return {
		innerWidth: 1391,
		innerHeight: 884,
		getComputedStyle: el => el.__styles || {},
		...extra,
	};
}

test('chat-title-menu only -> returned with testid selector', () => {
	resetTitleAnchorMissLog();
	const header = makeEl('header', { rect: { left: 0, top: 0, right: 1391, bottom: 45, width: 1391, height: 45 } });
	const menu = makeEl('div', {
		attrs: { 'data-testid': 'chat-title-menu' },
		textContent: 'My Chat Title',
		rect: { left: 260, top: 10, right: 440, bottom: 35, width: 180, height: 25 },
	});
	header.appendChild(menu);

	const result = resolveTitleAnchor(makeDoc(header), makeWin());
	assert.ok(result);
	assert.equal(result.el, menu);
	assert.equal(result.selectorUsed, '[data-testid="chat-title-menu"]');
	assert.equal(result.strategy, 'testid-menu');
});

test('chat-title-split only -> returned via fallback selector', () => {
	resetTitleAnchorMissLog();
	const header = makeEl('header', { rect: { left: 0, top: 0, right: 1391, bottom: 45, width: 1391, height: 45 } });
	const split = makeEl('div', {
		attrs: { 'data-testid': 'chat-title-split' },
		textContent: 'Legacy Title',
		rect: { left: 260, top: 10, right: 440, bottom: 35, width: 180, height: 25 },
	});
	header.appendChild(split);

	const result = resolveTitleAnchor(makeDoc(header), makeWin());
	assert.ok(result);
	assert.equal(result.el, split);
	assert.equal(result.selectorUsed, '[data-testid="chat-title-split"]');
	assert.equal(result.strategy, 'testid-split-fallback');
});

test('both present -> chat-title-menu wins', () => {
	resetTitleAnchorMissLog();
	const header = makeEl('header', { rect: { left: 0, top: 0, right: 1391, bottom: 45, width: 1391, height: 45 } });
	const split = makeEl('div', {
		attrs: { 'data-testid': 'chat-title-split' },
		textContent: 'Legacy Title',
		rect: { left: 260, top: 10, right: 440, bottom: 35, width: 180, height: 25 },
	});
	const menu = makeEl('div', {
		attrs: { 'data-testid': 'chat-title-menu' },
		textContent: 'New Title',
		rect: { left: 260, top: 10, right: 440, bottom: 35, width: 180, height: 25 },
	});
	header.appendChild(split);
	header.appendChild(menu);

	const result = resolveTitleAnchor(makeDoc(header), makeWin());
	assert.ok(result);
	assert.equal(result.el, menu);
	assert.equal(result.selectorUsed, TITLE_ANCHOR_SELECTORS[0]);
	assert.equal(result.strategy, 'testid-menu');
});

test('structural fallback finds left-most text element inside band and ignores Share and panel toggle', () => {
	resetTitleAnchorMissLog();
	const header = makeEl('header', { rect: { left: 0, top: 0, right: 1391, bottom: 45, width: 1391, height: 45 } });
	const share = makeEl('button', {
		attrs: { 'data-testid': 'wiggle-controls-actions-share' },
		textContent: 'Share',
		rect: { left: 100, top: 8, right: 160, bottom: 36, width: 60, height: 28 },
	});
	const panel = makeEl('button', {
		attrs: { 'data-testid': 'side-panel-toggle' },
		textContent: 'Panel',
		rect: { left: 170, top: 8, right: 210, bottom: 36, width: 40, height: 28 },
	});
	const titleWrap = makeEl('div', {
		textContent: 'Structural Title',
		rect: { left: 260, top: 8, right: 460, bottom: 36, width: 200, height: 28 },
	});
	const rightText = makeEl('span', {
		textContent: 'Secondary',
		rect: { left: 700, top: 12, right: 780, bottom: 32, width: 80, height: 20 },
	});
	header.appendChild(share);
	header.appendChild(panel);
	header.appendChild(titleWrap);
	header.appendChild(rightText);

	const result = resolveTitleAnchor(makeDoc(header), makeWin());
	assert.ok(result);
	assert.equal(result.el, titleWrap);
	assert.equal(result.strategy, 'structural');
});

test('candidate with zero rect or outside header band is skipped', () => {
	resetTitleAnchorMissLog();
	const header = makeEl('header', { rect: { left: 0, top: 0, right: 1391, bottom: 45, width: 1391, height: 45 } });
	const zeroMenu = makeEl('div', {
		attrs: { 'data-testid': 'chat-title-menu' },
		textContent: 'Zero',
		rect: { left: 260, top: 10, right: 260, bottom: 10, width: 0, height: 0 },
	});
	const outsideMenu = makeEl('div', {
		attrs: { 'data-testid': 'chat-title-menu' },
		textContent: 'Outside',
		rect: { left: 260, top: 200, right: 440, bottom: 230, width: 180, height: 30 },
	});
	const validSplit = makeEl('div', {
		attrs: { 'data-testid': 'chat-title-split' },
		textContent: 'Valid Fallback',
		rect: { left: 260, top: 10, right: 440, bottom: 35, width: 180, height: 25 },
	});
	header.appendChild(zeroMenu);
	header.appendChild(outsideMenu);
	header.appendChild(validSplit);

	const result = resolveTitleAnchor(makeDoc(header), makeWin());
	assert.ok(result);
	assert.equal(result.el, validSplit);
	assert.equal(result.selectorUsed, '[data-testid="chat-title-split"]');
});

test('button candidate promotes to nearest ancestor with title text and without Share/panel controls', () => {
	resetTitleAnchorMissLog();
	const header = makeEl('header', { rect: { left: 0, top: 0, right: 1391, bottom: 45, width: 1391, height: 45 } });
	const titleContainer = makeEl('div', {
		className: 'title-container',
		textContent: 'Project Plan',
		rect: { left: 259, top: 6, right: 445, bottom: 38, width: 186, height: 32 },
	});
	const menuBtn = makeEl('button', {
		attrs: { 'data-testid': 'chat-title-menu', 'aria-haspopup': 'menu' },
		textContent: 'Project Plan',
		rect: { left: 259, top: 8, right: 445, bottom: 34, width: 186, height: 26 },
	});
	const share = makeEl('button', {
		attrs: { 'data-testid': 'wiggle-controls-actions-share' },
		textContent: 'Share',
		rect: { left: 1200, top: 8, right: 1260, bottom: 36, width: 60, height: 28 },
	});
	titleContainer.appendChild(menuBtn);
	header.appendChild(titleContainer);
	header.appendChild(share);

	const result = resolveTitleAnchor(makeDoc(header), makeWin());
	assert.ok(result);
	assert.equal(result.el, titleContainer);
	assert.equal(result.promoted, true);
	assert.equal(result.selectorUsed, '[data-testid="chat-title-menu"]');
});

test('nothing found -> null, no throw, and miss log fires once with header data-testid list', () => {
	resetTitleAnchorMissLog();
	const header = makeEl('header', { rect: { left: 0, top: 0, right: 1391, bottom: 45, width: 1391, height: 45 } });
	const share = makeEl('button', {
		attrs: { 'data-testid': 'wiggle-controls-actions-share' },
		textContent: 'Share',
		rect: { left: 1200, top: 8, right: 1260, bottom: 36, width: 60, height: 28 },
	});
	const panel = makeEl('button', {
		attrs: { 'data-testid': 'side-panel-toggle' },
		textContent: 'Panel',
		rect: { left: 1270, top: 8, right: 1300, bottom: 36, width: 30, height: 28 },
	});
	header.appendChild(share);
	header.appendChild(panel);

	const logs = [];
	const win = makeWin({ Log: (...args) => logs.push(args.join(' ')) });
	const doc = makeDoc(header);

	assert.equal(resolveTitleAnchor(doc, win), null);
	assert.equal(resolveTitleAnchor(doc, win), null);
	assert.equal(logs.length, 1);
	assert.ok(logs[0].includes('wiggle-controls-actions-share'));
	assert.ok(logs[0].includes('side-panel-toggle'));
});

test('empty document -> null without throwing', () => {
	resetTitleAnchorMissLog();
	assert.equal(resolveTitleAnchor({}, {}), null);
	assert.equal(resolveTitleAnchor(null, null), null);
});

test('structural fallback excludes sidebar wordmark, elements inside sidebar, and our own widget descendants', () => {
	resetTitleAnchorMissLog();
	const header = makeEl('header', { rect: { left: 0, top: 0, right: 1391, bottom: 45, width: 1391, height: 45 } });
	const sidebar = makeEl('aside', { rect: { left: 0, top: 0, right: 318, bottom: 884, width: 318, height: 884 } });
	const wordmark = makeEl('span', {
		textContent: 'Claude',
		rect: { left: 20, top: 10, right: 90, bottom: 35, width: 70, height: 25 },
	});
	const insideSidebar = makeEl('span', {
		textContent: 'Nav Item',
		rect: { left: 320, top: 10, right: 335, bottom: 35, width: 15, height: 25 },
	});
	sidebar.contains = node => node === sidebar || node === insideSidebar;
	const ownWidget = makeEl('div', {
		attrs: { 'data-ccu-counter': '' },
		textContent: '12%',
		rect: { left: 322, top: 10, right: 338, bottom: 35, width: 16, height: 25 },
	});
	const ownChild = makeEl('span', {
		textContent: '12%',
		rect: { left: 322, top: 10, right: 338, bottom: 35, width: 16, height: 25 },
	});
	ownWidget.appendChild(ownChild);
	const title = makeEl('div', {
		textContent: 'Actual Chat Title',
		rect: { left: 340, top: 10, right: 520, bottom: 35, width: 180, height: 25 },
	});
	header.appendChild(wordmark);
	header.appendChild(insideSidebar);
	header.appendChild(ownWidget);
	header.appendChild(title);

	const doc = makeDoc(header);
	const winWithSidebar = makeWin({
		LayoutManager: {
			getAnchor: name => (name === 'sidebar' ? { sidebar } : null),
		},
	});
	const withSidebar = resolveTitleAnchor(doc, winWithSidebar);
	assert.ok(withSidebar);
	assert.equal(withSidebar.el, title);
	assert.equal(withSidebar.strategy, 'structural');

	// Without sidebar anchor, behaves as before (left-most non-excluded element wins).
	const withoutSidebar = resolveTitleAnchor(doc, makeWin());
	assert.ok(withoutSidebar);
	assert.equal(withoutSidebar.el, wordmark);
	assert.equal(withoutSidebar.strategy, 'structural');
});
