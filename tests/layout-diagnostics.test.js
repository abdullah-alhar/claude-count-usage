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
		shadowRoot: opts.shadowRoot ?? null,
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

function makeDocWithElements(elements, extra = {}) {
	return {
		documentElement: makeEl('html'),
		body: makeEl('body', extra.bodyOpts),
		createTreeWalker(root, whatToShow) {
			assert.equal(whatToShow, 1, 'expected NodeFilter.SHOW_ELEMENT (1)');
			let idx = 0;
			return {
				nextNode() {
					return idx < elements.length ? elements[idx++] : null;
				},
			};
		},
		querySelectorAll: extra.querySelectorAll || (() => []),
	};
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
	const doc = makeDocWithElements([statsHost, chatTitle, headerEl], {
		querySelectorAll(sel) {
			if (sel === 'main, [role="main"]') return [];
			if (sel === 'header') return [headerEl];
			if (sel === '.ut-title-stats') return [statsHost];
			if (sel === '[data-testid="chat-title-split"]') return [chatTitle];
			return [];
		},
	});
	const win = {
		innerWidth: 1288,
		innerHeight: 673,
		devicePixelRatio: 2,
		location: { pathname: '/chat/12345678-1234-1234-1234-1234567890ab', search: '?secret=1', hash: '#token' },
		browser: { runtime: { getManifest: () => ({ version: '2.0.1' }) } },
		getComputedStyle: el => el.__styles || {},
		LayoutManager: {
			detectLayout: () => ({ name: 'desktopChat' }),
			getAnchor: name => ({
				titleArea: { parent: chatTitle, label: 'chat-title' },
				sidebar: { sidebar: makeEl('aside', { rect: { left: 0, top: 0, right: 250, bottom: 673, width: 250, height: 673 } }) },
				composer: null,
			}[name] || null),
		},
		usageUI: {
			state: {
				usageData: { readingState: 'http-403', orgId: 'private-org', errorDetails: 'private-response',
					limits: { session: { percentage: 42, source: 'cache' } } },
				loadErrorRefresh: { attempts: 2 }
			},
			chip: {
				headerMode: 'shrunk',
				headerObstacleCache: { obstacles: [{}, {}, {}] },
			},
		},
	};

	const report = collectLayoutDiagnostics(doc, win);
	assert.deepEqual(report.usage, { response: 'http-403', session: 'cache', weekly: 'missing', retryAttempts: 2 });
	assert.doesNotMatch(JSON.stringify(report), /private-org|private-response/);
	assert.equal(report.version, '2.0.1');
	assert.match(report.generatedAt, /^\d{4}-\d{2}-\d{2}T/);
	assert.deepEqual(report.viewport, { w: 1288, h: 673, devicePixelRatio: 2 });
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
	assert.equal(Array.isArray(report.lengthStats.chatMenu), true);
	assert.equal(report.lengthStats.chatMenu.length, 2);
	const menuCand = report.lengthStats.chatMenu.find(c => c.selector === '[data-testid="chat-title-menu"]');
	const splitCand = report.lengthStats.chatMenu.find(c => c.selector === '[data-testid="chat-title-split"]');
	assert.deepEqual(menuCand, { selector: '[data-testid="chat-title-menu"]', matched: false, count: 0, rect: null });
	assert.equal(splitCand.matched, true);
	assert.equal(splitCand.count, 1);
	assert.ok(splitCand.rect);
	assert.equal(report.lengthStats.headerTestIds.length, 15, 'headerTestIds capped at 15');

	assert.ok(Array.isArray(report.fixedCorner));
	assert.deepEqual(report.fixedCornerScan, { scanned: 3, capped: false });
	assert.ok(Array.isArray(report.fixedEdges));
	assert.equal(report.fullPageLayers, 0);
	assert.equal(report.header.bandFound, true);
	assert.equal(report.header.bandRect.bottom, 42);
	assert.equal(report.header.obstacleCount, 3);
	assert.equal(report.header.usageChipMode, 'shrunk');
});

test('a) 24x84 fixed element at x 1251-1275, y 564-648 in 1288x673 is listed in fixedCorner with ours=false', () => {
	const parent = makeEl('div');
	const stray = makeEl('div', {
		id: 'stray-rect',
		classes: ['unknown-widget'],
		parentElement: parent,
		childElementCount: 2,
		shadowRoot: {},
		attrs: { 'data-testid': 'mystery-box', role: 'region' },
		rect: { left: 1251, top: 564, right: 1275, bottom: 648, width: 24, height: 84 },
		styles: {
			position: 'fixed',
			backgroundColor: 'rgb(18, 18, 20)',
			zIndex: '999',
			opacity: '0.95',
			pointerEvents: 'auto',
		},
	});
	const doc = makeDocWithElements([stray]);
	const win = {
		innerWidth: 1288,
		innerHeight: 673,
		devicePixelRatio: 1,
		location: { pathname: '/new' },
		getComputedStyle: el => el.__styles || {},
	};

	const report = collectLayoutDiagnostics(doc, win);
	const found = report.fixedCorner.find(e => e.id === 'stray-rect');
	assert.ok(found, 'expected stray 24x84 element in fixedCorner');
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
	assert.equal(found.hasShadowRoot, true);
	assert.equal(found.rect.width, 24);
	assert.equal(found.rect.height, 84);
	assert.equal(Object.hasOwn(found, 'srcOrigin'), false);
});

test('b) same element with pointer-events:none is still listed', () => {
	const stray = makeEl('div', {
		id: 'stray-pe-none',
		rect: { left: 1251, top: 564, right: 1275, bottom: 648, width: 24, height: 84 },
		styles: {
			position: 'fixed',
			backgroundColor: 'rgb(18, 18, 20)',
			zIndex: '50',
			opacity: '1',
			pointerEvents: 'none',
		},
	});
	const doc = makeDocWithElements([stray]);
	const win = {
		innerWidth: 1288,
		innerHeight: 673,
		devicePixelRatio: 1,
		location: { pathname: '/new' },
		getComputedStyle: el => el.__styles || {},
	};

	const report = collectLayoutDiagnostics(doc, win);
	const found = report.fixedCorner.find(e => e.id === 'stray-pe-none');
	assert.ok(found);
	assert.equal(found.pointerEvents, 'none');
	assert.equal(found.ours, false);
});

test('c) position:absolute element in bottom-right is listed in fixedCorner', () => {
	const absEl = makeEl('div', {
		id: 'abs-corner',
		rect: { left: 1100, top: 500, right: 1200, bottom: 600, width: 100, height: 100 },
		styles: {
			position: 'absolute',
			backgroundColor: 'rgb(20, 20, 24)',
			zIndex: '10',
			opacity: '1',
			pointerEvents: 'auto',
		},
	});
	const doc = makeDocWithElements([absEl]);
	const win = {
		innerWidth: 1288,
		innerHeight: 673,
		devicePixelRatio: 1,
		location: { pathname: '/new' },
		getComputedStyle: el => el.__styles || {},
	};

	const report = collectLayoutDiagnostics(doc, win);
	const found = report.fixedCorner.find(e => e.id === 'abs-corner');
	assert.ok(found);
	assert.equal(found.hasShadowRoot, false);
	assert.equal(found.ours, false);
});

test('d) element with data-ccu attribute or inside our shadow host has ours=true', () => {
	const oursDirect = makeEl('div', {
		id: 'ccu-direct',
		attrs: { 'data-ccu-counter': '' },
		rect: { left: 1000, top: 500, right: 1200, bottom: 620, width: 200, height: 120 },
		styles: { position: 'fixed', backgroundColor: 'rgb(26, 26, 30)', zIndex: '1000', opacity: '1', pointerEvents: 'auto' },
	});
	const shadowHost = makeEl('div', { attrs: { 'data-ccu-settings': '' } });
	const shadowChild = makeEl('div', {
		id: 'ccu-shadow-inner',
		root: { host: shadowHost },
		rect: { left: 900, top: 400, right: 1260, bottom: 660, width: 360, height: 260 },
		styles: { position: 'absolute', backgroundColor: 'rgb(22, 22, 26)', zIndex: '10', opacity: '1', pointerEvents: 'auto' },
	});
	const doc = makeDocWithElements([oursDirect, shadowChild]);
	const win = {
		innerWidth: 1288,
		innerHeight: 673,
		devicePixelRatio: 1,
		location: { pathname: '/new' },
		getComputedStyle: el => el.__styles || {},
	};

	const report = collectLayoutDiagnostics(doc, win);
	assert.equal(report.fixedCorner.find(e => e.id === 'ccu-direct')?.ours, true);
	assert.equal(report.fixedCorner.find(e => e.id === 'ccu-shadow-inner')?.ours, true);
});

test('e) 10x10 element and element mostly outside bottom-right quadrant are not listed', () => {
	const tiny = makeEl('div', {
		id: 'tiny-box',
		rect: { left: 1250, top: 600, right: 1260, bottom: 610, width: 10, height: 10 },
		styles: { position: 'fixed' },
	});
	// Bottom-right quadrant starts at x=644, y=336.5. This rect spans x=400..700 (only 56/300 = 18.6% inside quadrant).
	const outsideQuad = makeEl('div', {
		id: 'mostly-outside',
		rect: { left: 400, top: 400, right: 700, bottom: 500, width: 300, height: 100 },
		styles: { position: 'fixed' },
	});
	let computedCalls = 0;
	const doc = makeDocWithElements([tiny, outsideQuad]);
	const win = {
		innerWidth: 1288,
		innerHeight: 673,
		devicePixelRatio: 1,
		location: { pathname: '/new' },
		getComputedStyle(el) {
			computedCalls++;
			return el.__styles || {};
		},
	};

	const report = collectLayoutDiagnostics(doc, win);
	assert.deepEqual(report.fixedCorner, []);
	assert.equal(computedCalls, 0, 'should skip rect-rejected elements before calling getComputedStyle');
});

test('fixedEdges lists fixed edge elements while counting >50% viewport overlays in fullPageLayers', () => {
	const topBar = makeEl('div', {
		id: 'top-fixed-bar',
		rect: { left: 100, top: 2, right: 400, bottom: 42, width: 300, height: 40 },
		styles: { position: 'fixed', backgroundColor: 'rgb(14, 14, 16)', zIndex: '20', opacity: '1', pointerEvents: 'auto' },
	});
	const backdrop = makeEl('div', {
		id: 'full-backdrop',
		rect: { left: 0, top: 0, right: 1288, bottom: 673, width: 1288, height: 673 },
		styles: { position: 'fixed', backgroundColor: 'rgba(0, 0, 0, 0.5)', zIndex: '9999', opacity: '1', pointerEvents: 'auto' },
	});
	const doc = makeDocWithElements([topBar, backdrop]);
	const win = {
		innerWidth: 1288,
		innerHeight: 673,
		devicePixelRatio: 1,
		location: { pathname: '/new' },
		getComputedStyle: el => el.__styles || {},
	};

	const report = collectLayoutDiagnostics(doc, win);
	assert.equal(report.fullPageLayers, 1);
	assert.equal(report.fixedEdges.length, 1);
	assert.equal(report.fixedEdges[0].id, 'top-fixed-bar');
	assert.equal(report.fixedCorner.find(e => e.id === 'full-backdrop'), undefined);
});

test('f) 40000-element fake DOM caps at scanned=30000 with capped=true', () => {
	const elements = Array.from({ length: 40000 }, () => ({
		tagName: 'DIV',
		getBoundingClientRect: () => ({ left: 0, top: 0, right: 10, bottom: 10, width: 10, height: 10 }),
	}));
	const doc = makeDocWithElements(elements);
	const win = {
		innerWidth: 1288,
		innerHeight: 673,
		devicePixelRatio: 1,
		location: { pathname: '/new' },
		getComputedStyle() {
			throw new Error('should not call getComputedStyle for 10x10 elements');
		},
	};

	const report = collectLayoutDiagnostics(doc, win);
	assert.deepEqual(report.fixedCornerScan, { scanned: 30000, capped: true });
	assert.deepEqual(report.fixedCorner, []);
});

test('g) iframe srcOrigin keeps only origin and drops path, query, and hash', () => {
	const frame = makeEl('iframe', {
		id: 'ext-frame',
		attrs: { src: 'chrome-extension://abc123/panel.html?token=SECRET#x' },
		rect: { left: 1200, top: 520, right: 1275, bottom: 648, width: 75, height: 128 },
		styles: { position: 'fixed', backgroundColor: 'rgb(0, 0, 0)', zIndex: '10', opacity: '1', pointerEvents: 'auto' },
	});
	const emptyEmbed = makeEl('embed', {
		id: 'empty-embed',
		rect: { left: 1100, top: 520, right: 1180, bottom: 648, width: 80, height: 128 },
		styles: { position: 'fixed', backgroundColor: 'transparent', zIndex: '5', opacity: '1', pointerEvents: 'auto' },
	});
	const doc = makeDocWithElements([frame, emptyEmbed]);
	const win = {
		innerWidth: 1288,
		innerHeight: 673,
		devicePixelRatio: 1,
		location: { pathname: '/new' },
		getComputedStyle: el => el.__styles || {},
	};

	const report = collectLayoutDiagnostics(doc, win);
	const foundFrame = report.fixedCorner.find(e => e.id === 'ext-frame');
	assert.ok(foundFrame);
	assert.equal(foundFrame.srcOrigin, 'chrome-extension://abc123');
	assert.equal(report.fixedCorner.find(e => e.id === 'empty-embed')?.srcOrigin, '');

	const raw = JSON.stringify(report);
	assert.equal(raw.includes('SECRET'), false);
	assert.equal(raw.includes('panel.html'), false);
});

test('h) privacy: excludes chat message text, input values, URL IDs, queries, and hashes', () => {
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
		rect: { left: 1240, top: 560, right: 1280, bottom: 650, width: 40, height: 90 },
		styles: { position: 'fixed', backgroundColor: 'rgb(20, 20, 22)', zIndex: '50', opacity: '1', pointerEvents: 'auto' },
	});
	const doc = makeDocWithElements([stray], {
		bodyOpts: { textContent: secretMessage },
		querySelectorAll: () => [makeEl('p', { textContent: secretMessage, value: secretInput })],
	});
	const win = {
		innerWidth: 1288,
		innerHeight: 673,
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

test('failing selector yields found:false and count:0 instead of throwing', () => {
	const doc = {
		documentElement: makeEl('html'),
		body: makeEl('body'),
		querySelectorAll() {
			throw new SyntaxError('invalid selector');
		},
		createTreeWalker() {
			throw new Error('unavailable');
		},
	};
	const win = {
		innerWidth: 1288,
		innerHeight: 673,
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
	assert.equal(Array.isArray(report.lengthStats.chatMenu), true);
	assert.equal(report.lengthStats.chatMenu.length, 2);
	for (const candidate of report.lengthStats.chatMenu) {
		assert.equal(candidate.matched, false);
		assert.equal(candidate.count, 0);
		assert.equal(candidate.rect, null);
	}
	assert.deepEqual(report.fixedCorner, []);
	assert.deepEqual(report.fixedCornerScan, { scanned: 0, capped: false });
	assert.deepEqual(report.fixedEdges, []);
	assert.equal(report.fullPageLayers, 0);
});

test('never throws on an empty document or missing window', () => {
	const empty = collectLayoutDiagnostics({}, {});
	assert.equal(empty.version, null);
	assert.deepEqual(empty.viewport, { w: 0, h: 0, devicePixelRatio: 1 });
	assert.equal(empty.pathKind, 'other');
	assert.equal(empty.layout.name, null);
	assert.equal(empty.lengthStats.mounted, false);
	assert.deepEqual(empty.fixedCorner, []);
	assert.deepEqual(empty.fixedCornerScan, { scanned: 0, capped: false });
	assert.deepEqual(empty.fixedEdges, []);
	assert.equal(empty.fullPageLayers, 0);
	assert.equal(empty.header.bandFound, false);

	const nulled = collectLayoutDiagnostics(null, null);
	assert.equal(nulled.lengthStats.mounted, false);
	assert.deepEqual(nulled.fixedCorner, []);
	assert.deepEqual(nulled.fixedCornerScan, { scanned: 0, capped: false });
	assert.deepEqual(nulled.fixedEdges, []);
	assert.equal(nulled.fullPageLayers, 0);
});
