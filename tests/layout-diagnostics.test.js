'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');

const { collectLayoutDiagnostics, classifyPathKind } = require('../content-components/layout_diagnostics.js');

function makeEl(tag, opts = {}) {
	const attrs = { ...(opts.attrs || {}) };
	const classes = opts.classes || [];
	const styles = opts.styles || {};
	const el = {
		tagName: tag.toUpperCase(),
		id: opts.id || '',
		classList: {
			[Symbol.iterator]: () => classes[Symbol.iterator](),
		},
		className: classes.join(' '),
		textContent: opts.textContent || '',
		value: opts.value || '',
		childElementCount: opts.childElementCount ?? (opts.children?.length || 0),
		parentElement: opts.parentElement || null,
		children: opts.children || [],
		attributes: attrs,
		dataset: opts.dataset || {},
		__styles: styles,
		__rect: opts.rect || { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 },
		__root: opts.root || null,
		getAttribute(name) { return Object.hasOwn(attrs, name) ? attrs[name] : null; },
		getAttributeNames() { return Object.keys(attrs); },
		getBoundingClientRect() { return this.__rect; },
		getRootNode() { return this.__root || null; },
		closest() { return null; },
		querySelectorAll(sel) {
			return opts.queryMap?.[sel] ?? [];
		},
	};
	for (const child of el.children) child.parentElement = el;
	return el;
}

test('output contains every required field for a minimal fake DOM', () => {
	const parent3 = makeEl('div', { styles: { display: 'block', visibility: 'visible', opacity: '1', zIndex: 'auto', overflow: 'visible' } });
	const parent2 = makeEl('div', { parentElement: parent3, styles: { display: 'flex', visibility: 'visible', opacity: '1', zIndex: '1', overflow: 'hidden' } });
	const parent1 = makeEl('div', { parentElement: parent2, styles: { display: 'flex', visibility: 'visible', opacity: '1', zIndex: '2', overflow: 'visible' } });
	const statsHost = makeEl('div', {
		classes: ['ut-title-stats'],
		parentElement: parent1,
		rect: { left: 260, top: 30, right: 500, bottom: 46, width: 240, height: 16 },
		styles: { display: 'block', visibility: 'visible', opacity: '1', zIndex: '3', overflow: 'visible' },
	});
	const chatTitle = makeEl('button', {
		attrs: { 'data-testid': 'chat-title-split' },
		rect: { left: 259, top: 8, right: 445, bottom: 32, width: 186, height: 24 },
	});
	const headerEl = makeEl('header', {
		rect: { left: 0, top: 0, right: 1288, bottom: 42, width: 1288, height: 42 },
		queryMap: {
			'[data-testid]': Array.from({ length: 18 }, (_, i) => makeEl('div', { attrs: { 'data-testid': `hdr-${i}` } })),
		},
	});
	const doc = {
		documentElement: makeEl('html'),
		body: makeEl('body'),
		querySelectorAll(sel) {
			if (sel === 'main, [role="main"]') return [];
			if (sel === 'header') return [headerEl];
			if (sel === '.ut-title-stats') return [statsHost];
			if (sel === '[data-testid="chat-title-split"]') return [chatTitle];
			return [];
		},
		elementsFromPoint() { return []; },
	};
	const win = {
		innerWidth: 1288,
		innerHeight: 800,
		devicePixelRatio: 2,
		location: { pathname: '/chat/12345678-1234-1234-1234-1234567890ab', search: '?secret=1', hash: '#token' },
		browser: { runtime: { getManifest: () => ({ version: '2.0.1' }) } },
		getComputedStyle: el => el.__styles || {},
		LayoutManager: {
			detectLayout: () => ({ name: 'desktopChat' }),
			getAnchor: name => ({
				titleArea: { parent: chatTitle, label: 'chat-title' },
				sidebar: { sidebar: makeEl('aside', { rect: { left: 0, top: 0, right: 250, bottom: 800, width: 250, height: 800 } }) },
				composer: null,
			}[name] || null),
		},
		usageUI: {
			chip: {
				headerMode: 'shrunk',
				headerObstacleCache: { obstacles: [{}, {}, {}] },
			},
		},
	};

	const report = collectLayoutDiagnostics(doc, win);
	assert.equal(report.version, '2.0.1');
	assert.match(report.generatedAt, /^\d{4}-\d{2}-\d{2}T/);
	assert.deepEqual(report.viewport, { w: 1288, h: 800, devicePixelRatio: 2 });
	assert.equal(report.pathKind, 'chat');
	assert.equal(report.layout.name, 'desktopChat');
	assert.equal(report.layout.anchors.titleArea.found, true);
	assert.equal(report.layout.anchors.titleArea.count, 1);
	assert.ok(report.layout.anchors.titleArea.rect);
	assert.ok(report.layout.anchors.titleArea.selectorUsed);
	assert.equal(report.layout.anchors.sidebar.found, true);
	assert.equal(report.layout.anchors.composer.found, false);
	assert.equal(report.layout.anchors.composer.count, 0);

	assert.equal(report.lengthStats.mounted, true);
	assert.ok(report.lengthStats.hostRect);
	assert.equal(report.lengthStats.styles.length, 4);
	assert.equal(report.lengthStats.chatMenu.matched, true);
	assert.equal(report.lengthStats.chatMenu.count, 1);
	assert.equal(report.lengthStats.headerTestIds.length, 15, 'headerTestIds capped at 15');

	assert.ok(Array.isArray(report.fixedCorner));
	assert.equal(report.header.bandFound, true);
	assert.equal(report.header.bandRect.bottom, 42);
	assert.equal(report.header.obstacleCount, 3);
	assert.equal(report.header.usageChipMode, 'shrunk');
});

test('privacy: excludes chat message text, input values, URL IDs, queries, and hashes', () => {
	const secretMessage = 'PRIVATE_CHAT_MESSAGE_BODY_XYZ987';
	const secretInput = 'SECRET_DRAFT_PROMPT_ABC123';
	const secretId = 'deadbeef-1111-2222-3333-444455556666';
	const secretQuery = 'token=SUPER_SECRET_QUERY';
	const secretHash = 'frag=SUPER_SECRET_HASH';

	const stray = makeEl('div', {
		id: 'overlay-box',
		classes: ['dark-panel'],
		textContent: secretMessage,
		value: secretInput,
		rect: { left: 1240, top: 610, right: 1280, bottom: 780, width: 40, height: 170 },
		styles: { position: 'fixed', backgroundColor: 'rgb(20, 20, 22)', zIndex: '50', opacity: '1', pointerEvents: 'auto' },
	});
	const doc = {
		documentElement: makeEl('html'),
		body: makeEl('body', { textContent: secretMessage }),
		querySelectorAll: () => [makeEl('p', { textContent: secretMessage, value: secretInput })],
		elementsFromPoint: () => [stray],
	};
	const win = {
		innerWidth: 1288,
		innerHeight: 800,
		devicePixelRatio: 1,
		location: { pathname: `/chat/${secretId}`, search: `?${secretQuery}`, hash: `#${secretHash}` },
		getComputedStyle: el => el.__styles || {},
	};

	const raw = JSON.stringify(collectLayoutDiagnostics(doc, win));
	for (const forbidden of [secretMessage, secretInput, secretId, secretQuery, secretHash]) {
		assert.equal(raw.includes(forbidden), false, `output leaked sensitive string: ${forbidden}`);
	}
	assert.equal(classifyPathKind('/new'), 'new');
	assert.equal(classifyPathKind(`/chat/${secretId}`), 'chat');
	assert.equal(classifyPathKind(`/projects/${secretId}`), 'project');
	assert.equal(classifyPathKind('/settings/billing'), 'settings');
	assert.equal(classifyPathKind('/something/else'), 'other');
});

test('fake fixed 40x170 element in bottom-right is listed in fixedCorner with ours=false', () => {
	const parent = makeEl('div');
	const stray = makeEl('div', {
		id: 'stray-rect',
		classes: ['unknown-widget'],
		parentElement: parent,
		childElementCount: 2,
		attrs: { 'data-testid': 'mystery-box', role: 'region' },
		rect: { left: 1240, top: 620, right: 1280, bottom: 790, width: 40, height: 170 },
		styles: {
			position: 'fixed',
			backgroundColor: 'rgb(18, 18, 20)',
			zIndex: '999',
			opacity: '0.95',
			pointerEvents: 'auto',
		},
	});
	const doc = {
		documentElement: makeEl('html'),
		body: makeEl('body'),
		querySelectorAll: () => [],
		elementsFromPoint: (x, y) => (x >= 1200 && y >= 600 ? [stray] : []),
	};
	const win = {
		innerWidth: 1288,
		innerHeight: 800,
		devicePixelRatio: 1,
		location: { pathname: '/new' },
		getComputedStyle: el => el.__styles || {},
	};

	const report = collectLayoutDiagnostics(doc, win);
	const found = report.fixedCorner.find(e => e.id === 'stray-rect');
	assert.ok(found, 'expected stray 40x170 element in fixedCorner');
	assert.equal(found.ours, false);
	assert.equal(found.tag, 'div');
	assert.equal(found.dataTestId, 'mystery-box');
	assert.equal(found.role, 'region');
	assert.equal(found.backgroundColor, 'rgb(18, 18, 20)');
	assert.equal(found.zIndex, '999');
	assert.equal(found.opacity, '0.95');
	assert.equal(found.pointerEvents, 'auto');
	assert.equal(found.childElementCount, 2);
	assert.equal(found.parentTag, 'div');
	assert.equal(found.rect.width, 40);
	assert.equal(found.rect.height, 170);
});

test('element with data-ccu attribute or inside our shadow host is listed with ours=true', () => {
	const oursDirect = makeEl('div', {
		id: 'ccu-direct',
		attrs: { 'data-ccu-counter': '' },
		rect: { left: 1000, top: 600, right: 1200, bottom: 720, width: 200, height: 120 },
		styles: { position: 'fixed', backgroundColor: 'rgb(26, 26, 30)', zIndex: '1000', opacity: '1', pointerEvents: 'auto' },
	});
	const shadowHost = makeEl('div', { attrs: { 'data-ccu-settings': '' } });
	const shadowChild = makeEl('div', {
		id: 'ccu-shadow-inner',
		root: { host: shadowHost },
		rect: { left: 900, top: 500, right: 1260, bottom: 760, width: 360, height: 260 },
		styles: { position: 'absolute', backgroundColor: 'rgb(22, 22, 26)', zIndex: '10', opacity: '1', pointerEvents: 'auto' },
	});
	const doc = {
		documentElement: makeEl('html'),
		body: makeEl('body'),
		querySelectorAll: () => [],
		elementsFromPoint: () => [oursDirect, shadowChild],
	};
	const win = {
		innerWidth: 1288,
		innerHeight: 800,
		devicePixelRatio: 1,
		location: { pathname: '/new' },
		getComputedStyle: el => el.__styles || {},
	};

	const report = collectLayoutDiagnostics(doc, win);
	assert.equal(report.fixedCorner.find(e => e.id === 'ccu-direct')?.ours, true);
	assert.equal(report.fixedCorner.find(e => e.id === 'ccu-shadow-inner')?.ours, true);
});

test('failing selector yields found:false and count:0 instead of throwing', () => {
	const doc = {
		documentElement: makeEl('html'),
		body: makeEl('body'),
		querySelectorAll() {
			throw new SyntaxError('invalid selector');
		},
		elementsFromPoint() {
			throw new Error('unavailable');
		},
	};
	const win = {
		innerWidth: 1288,
		innerHeight: 800,
		devicePixelRatio: 1,
		location: { pathname: '/chat/abc' },
		SELECTORS: { CHAT_MENU: '[bad=selector' },
	};

	const report = collectLayoutDiagnostics(doc, win);
	assert.equal(report.layout.anchors.titleArea.found, false);
	assert.equal(report.layout.anchors.titleArea.count, 0);
	assert.equal(report.layout.anchors.sidebar.found, false);
	assert.equal(report.layout.anchors.sidebar.count, 0);
	assert.equal(report.layout.anchors.composer.found, false);
	assert.equal(report.layout.anchors.composer.count, 0);
	assert.equal(report.lengthStats.chatMenu.matched, false);
	assert.equal(report.lengthStats.chatMenu.count, 0);
	assert.deepEqual(report.fixedCorner, []);
});

test('never throws on an empty document or missing window', () => {
	const empty = collectLayoutDiagnostics({}, {});
	assert.equal(empty.version, null);
	assert.deepEqual(empty.viewport, { w: 0, h: 0, devicePixelRatio: 1 });
	assert.equal(empty.pathKind, 'other');
	assert.equal(empty.layout.name, null);
	assert.equal(empty.lengthStats.mounted, false);
	assert.deepEqual(empty.fixedCorner, []);
	assert.equal(empty.header.bandFound, false);

	const nulled = collectLayoutDiagnostics(null, null);
	assert.equal(nulled.lengthStats.mounted, false);
	assert.deepEqual(nulled.fixedCorner, []);
});
