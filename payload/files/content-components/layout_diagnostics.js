'use strict';

// Read-only layout diagnostics. Never reads text content, input values,
// query strings, hashes, or URL IDs.

const DIAG_CHAT_MENU_SELECTOR = '[data-testid="chat-title-split"]';
const DIAG_TITLE_ANCHOR_SELECTORS = [
	'[data-testid="chat-title-menu"]',
	'[data-testid="chat-title-split"]',
];
const DIAG_HEADER_BAND_SELECTORS = [
	'[role="toolbar"][aria-label="Page tools"]',
	'[data-testid="chat-header"]',
	'header',
	'[role="banner"]',
];
const DIAG_SIDEBAR_SELECTORS = [
	'aside.dframe-sidebar',
	'.dframe-sidebar-body',
	'aside',
	'nav',
	'[role="complementary"]',
	'[role="navigation"]',
];
const DIAG_COMPOSER_SELECTORS = [
	'.ProseMirror',
	'[aria-label="Write your prompt to Claude"]',
	'[data-testid="chat-input"][contenteditable="true"]',
	'textarea',
	'[contenteditable="true"]',
	'[data-testid="chat-input"]',
];
const DIAG_HEADER_BAND_FALLBACK_HEIGHT = 48;
const DIAG_FIXED_CORNER_MAX_SCAN = 30000;
const DIAG_FIXED_CORNER_MIN_SIZE = 16;
const DIAG_FIXED_CORNER_MIN_FRACTION = 0.6;
const DIAG_FIXED_CORNER_MAX = 25;
const DIAG_FIXED_EDGE_MAX = 25;
const DIAG_FIXED_EDGE_MARGIN = 4;
const DIAG_FULL_PAGE_FRACTION = 0.5;
const DIAG_HEADER_TESTID_MAX = 15;

function diagSafeRect(rect) {
	if (!rect) return null;
	const left = Number(rect.left);
	const top = Number(rect.top);
	const right = Number(rect.right);
	const bottom = Number(rect.bottom);
	const width = Number.isFinite(Number(rect.width)) ? Number(rect.width) : right - left;
	const height = Number.isFinite(Number(rect.height)) ? Number(rect.height) : bottom - top;
	if (![left, top, right, bottom, width, height].every(Number.isFinite)) return null;
	const round = n => Math.round(n * 10) / 10;
	return {
		left: round(left),
		top: round(top),
		right: round(right),
		bottom: round(bottom),
		width: round(width),
		height: round(height),
	};
}

function diagRectOf(el) {
	try {
		if (!el || typeof el.getBoundingClientRect !== 'function') return null;
		return diagSafeRect(el.getBoundingClientRect());
	} catch {
		return null;
	}
}

function diagComputedStyle(el, win) {
	try {
		const fn = win?.getComputedStyle || (typeof getComputedStyle === 'function' ? getComputedStyle : null);
		if (!el || typeof fn !== 'function') return null;
		return fn(el) || null;
	} catch {
		return null;
	}
}

function diagStyleProp(style, camel, kebab) {
	if (!style) return null;
	if (typeof style.getPropertyValue === 'function' && kebab) {
		const v = style.getPropertyValue(kebab);
		if (v !== '' && v != null) return String(v);
	}
	const direct = style[camel];
	return direct !== undefined && direct !== '' ? String(direct) : null;
}

function diagStyleSummary(el, win) {
	const style = diagComputedStyle(el, win);
	return {
		tag: diagTagName(el),
		display: diagStyleProp(style, 'display', 'display'),
		visibility: diagStyleProp(style, 'visibility', 'visibility'),
		opacity: diagStyleProp(style, 'opacity', 'opacity'),
		zIndex: diagStyleProp(style, 'zIndex', 'z-index'),
		overflow: diagStyleProp(style, 'overflow', 'overflow'),
	};
}

function diagTagName(el) {
	const raw = el?.tagName || el?.tag || null;
	return raw ? String(raw).toLowerCase() : null;
}

function diagQueryAll(root, selector) {
	try {
		if (!root || typeof root.querySelectorAll !== 'function') return [];
		const list = root.querySelectorAll(selector);
		return list ? [...list] : [];
	} catch {
		return [];
	}
}

function diagAttr(el, name) {
	try {
		if (typeof el?.getAttribute === 'function') {
			const val = el.getAttribute(name);
			return val == null || val === '' ? null : String(val);
		}
		if (el?.attributes && !Array.isArray(el.attributes) && typeof el.attributes.length !== 'number') {
			return el.attributes[name] ?? null;
		}
		return null;
	} catch {
		return null;
	}
}

function diagClassNames(el) {
	try {
		if (el?.classList && typeof el.classList[Symbol.iterator] === 'function') {
			return [...el.classList].map(String);
		}
		if (typeof el?.className === 'string' && el.className.trim()) {
			return el.className.trim().split(/\s+/);
		}
		return [];
	} catch {
		return [];
	}
}

function diagHasCcuAttr(el) {
	try {
		if (typeof el?.getAttributeNames === 'function') {
			return el.getAttributeNames().some(name => String(name).toLowerCase().startsWith('data-ccu'));
		}
		if (el?.attributes) {
			if (typeof el.attributes.length === 'number') {
				for (let i = 0; i < el.attributes.length; i++) {
					const name = el.attributes[i]?.name;
					if (name && String(name).toLowerCase().startsWith('data-ccu')) return true;
				}
			} else if (typeof el.attributes === 'object') {
				return Object.keys(el.attributes).some(name => name.toLowerCase().startsWith('data-ccu'));
			}
		}
		if (el?.dataset && typeof el.dataset === 'object') {
			return Object.keys(el.dataset).some(key => key.toLowerCase().startsWith('ccu'));
		}
		return false;
	} catch {
		return false;
	}
}

function diagIsOurs(el) {
	try {
		let cur = el;
		for (let depth = 0; cur && depth < 12; depth++) {
			if (diagHasCcuAttr(cur)) return true;
			const classes = diagClassNames(cur);
			if (classes.some(c => c.startsWith('ccu-'))) return true;
			const root = typeof cur.getRootNode === 'function' ? cur.getRootNode() : null;
			if (root && root.host && root.host !== cur) {
				cur = root.host;
				continue;
			}
			cur = cur.parentElement || null;
		}
		return false;
	} catch {
		return false;
	}
}

function classifyPathKind(pathname) {
	if (typeof pathname !== 'string' || !pathname) return 'other';
	const clean = pathname.split('?')[0].split('#')[0].replace(/\/+$/, '') || '/';
	if (clean === '/' || clean === '/new' || clean === '/task/new') return 'new';
	if (clean === '/chat' || clean.startsWith('/chat/')) return 'chat';
	if (clean === '/project' || clean === '/projects' || clean.startsWith('/project/') || clean.startsWith('/projects/')) {
		return 'project';
	}
	if (clean === '/settings' || clean.startsWith('/settings/')) return 'settings';
	return 'other';
}

function diagResolveSelector(doc, selectors) {
	for (const selector of selectors) {
		const matches = diagQueryAll(doc, selector);
		if (matches.length > 0) {
			return {
				found: true,
				count: matches.length,
				rect: diagRectOf(matches[0]),
				selectorUsed: selector,
			};
		}
	}
	return {
		found: false,
		count: 0,
		rect: null,
		selectorUsed: selectors.length === 1 ? selectors[0] : null,
	};
}

function diagResolveAnchor(name, doc, win, fallbackSelectors) {
	const lm = win?.LayoutManager || (typeof LayoutManager !== 'undefined' ? LayoutManager : null);
	if (lm && typeof lm.getAnchor === 'function') {
		try {
			const anchor = lm.getAnchor(name);
			if (anchor) {
				const target = anchor.sidebar || anchor.insertAfter || anchor.parent || anchor.referenceNode || null;
				const result = {
					found: true,
					count: 1,
					rect: diagRectOf(target),
					selectorUsed: anchor.selectorUsed || (anchor.label ? `LayoutManager:${name}:${anchor.label}` : `LayoutManager:${name}`),
				};
				if (anchor.strategy) result.strategy = anchor.strategy;
				return result;
			}
		} catch {
			// Fall through to direct selector inspection.
		}
	}
	return diagResolveSelector(doc, fallbackSelectors);
}

function diagResolveTitleArea(doc, win, chatMenuSelector) {
	const resolveFn = win?.resolveTitleAnchor || (typeof resolveTitleAnchor === 'function' ? resolveTitleAnchor : null);
	const fromLayout = diagResolveAnchor('titleArea', doc, win, [chatMenuSelector]);
	if (fromLayout.found && fromLayout.strategy) return fromLayout;
	if (resolveFn) {
		try {
			const resolved = resolveFn(doc, win);
			if (resolved?.el) {
				return {
					found: true,
					count: 1,
					rect: diagRectOf(resolved.el),
					selectorUsed: resolved.selectorUsed || null,
					strategy: resolved.strategy || null,
				};
			}
			return {
				found: false,
				count: 0,
				rect: null,
				selectorUsed: null,
				strategy: null,
			};
		} catch {
			// Fall through.
		}
	}
	return { ...fromLayout, strategy: fromLayout.strategy || null };
}

function diagFindHeaderBand(doc, win) {
	const main = diagQueryAll(doc, 'main, [role="main"]')[0] || doc;
	const viewportW = Number.isFinite(Number(win?.innerWidth)) ? Number(win.innerWidth) : 0;
	let bandEl = null;
	for (const selector of DIAG_HEADER_BAND_SELECTORS) {
		const scope = selector === 'header' || selector === '[role="banner"]' ? main : doc;
		const matches = diagQueryAll(scope, selector);
		const candidate = matches.find(el => {
			const rect = diagRectOf(el);
			return rect && rect.width > 0 && rect.height > 0;
		}) || matches[0] || null;
		if (candidate) {
			bandEl = candidate;
			break;
		}
	}
	if (!bandEl) {
		const shareMatches = diagQueryAll(doc, '[data-testid*="share" i], [aria-label*="share" i], [data-testid*="panel" i], [aria-label*="panel" i]');
		for (const el of shareMatches) {
			try {
				const row = el.closest?.('header, [role="banner"], [role="toolbar"], [data-testid="chat-header"]');
				if (row) {
					bandEl = row;
					break;
				}
			} catch {
				// ignore
			}
		}
	}
	const elRect = diagRectOf(bandEl);
	const bottom = elRect && elRect.bottom > 0 ? Math.round(elRect.bottom) : DIAG_HEADER_BAND_FALLBACK_HEIGHT;
	return {
		element: bandEl,
		found: !!bandEl,
		rect: {
			left: 0,
			top: 0,
			right: viewportW,
			bottom,
			width: viewportW,
			height: bottom,
		},
	};
}

function diagHeaderTestIds(bandEl) {
	if (!bandEl) return [];
	const ids = [];
	const seen = new Set();
	for (const el of diagQueryAll(bandEl, '[data-testid]')) {
		const val = diagAttr(el, 'data-testid');
		if (!val || seen.has(val)) continue;
		seen.add(val);
		ids.push(val);
		if (ids.length >= DIAG_HEADER_TESTID_MAX) break;
	}
	return ids;
}

function diagSrcOrigin(el, tag) {
	if (tag !== 'iframe' && tag !== 'embed' && tag !== 'object') return undefined;
	const raw = diagAttr(el, tag === 'object' ? 'data' : 'src') || (tag === 'object' ? diagAttr(el, 'src') : null);
	if (!raw) return '';
	const trimmed = String(raw).trim();
	if (!trimmed) return '';
	try {
		const parsed = new URL(trimmed);
		if (parsed.origin && parsed.origin !== 'null') return parsed.origin;
		if (parsed.protocol && parsed.host) return `${parsed.protocol}//${parsed.host}`;
		return '';
	} catch {
		return '';
	}
}

function diagRectIntersectionArea(a, b) {
	const interW = Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left));
	const interH = Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top));
	return interW * interH;
}

function diagBuildFixedEntry(el, tag, rect, style) {
	const entry = {
		tag,
		id: el.id ? String(el.id) : null,
		classes: diagClassNames(el),
		dataTestId: diagAttr(el, 'data-testid'),
		role: diagAttr(el, 'role'),
		rect,
		backgroundColor: diagStyleProp(style, 'backgroundColor', 'background-color'),
		zIndex: diagStyleProp(style, 'zIndex', 'z-index'),
		opacity: diagStyleProp(style, 'opacity', 'opacity'),
		pointerEvents: diagStyleProp(style, 'pointerEvents', 'pointer-events'),
		childElementCount: Number.isFinite(Number(el.childElementCount)) ? Number(el.childElementCount) : 0,
		ours: diagIsOurs(el),
		parentTag: diagTagName(el.parentElement),
		hasShadowRoot: el.shadowRoot != null,
	};
	const srcOrigin = diagSrcOrigin(el, tag);
	if (srcOrigin !== undefined) entry.srcOrigin = srcOrigin;
	return entry;
}

function diagScanFixedElements(doc, win, viewport) {
	const empty = {
		fixedCorner: [],
		fixedCornerScan: { scanned: 0, capped: false },
		fixedEdges: [],
		fullPageLayers: 0,
	};
	if (!doc || !doc.body || typeof doc.createTreeWalker !== 'function' || viewport.w <= 0 || viewport.h <= 0) {
		return empty;
	}
	const quad = {
		left: viewport.w / 2,
		top: viewport.h / 2,
		right: viewport.w,
		bottom: viewport.h,
	};
	const viewportRect = { left: 0, top: 0, right: viewport.w, bottom: viewport.h };
	const viewportArea = viewport.w * viewport.h;
	const fixedCorner = [];
	const fixedEdges = [];
	let fullPageLayers = 0;
	let scanned = 0;
	let capped = false;

	let walker;
	try {
		walker = doc.createTreeWalker(doc.body, 1 /* NodeFilter.SHOW_ELEMENT */);
	} catch {
		return empty;
	}

	while (true) {
		let el;
		try {
			el = walker.nextNode();
		} catch {
			break;
		}
		if (!el) break;
		if (scanned >= DIAG_FIXED_CORNER_MAX_SCAN) {
			capped = true;
			break;
		}
		scanned++;
		if (el === doc.documentElement || el === doc.body) continue;

		const rect = diagRectOf(el);
		if (!rect || rect.width < DIAG_FIXED_CORNER_MIN_SIZE || rect.height < DIAG_FIXED_CORNER_MIN_SIZE) continue;

		const area = rect.width * rect.height;
		if (area <= 0) continue;

		const inCornerQuad = diagRectIntersectionArea(rect, quad) / area >= DIAG_FIXED_CORNER_MIN_FRACTION;
		const viewportInterArea = diagRectIntersectionArea(rect, viewportRect);
		const touchesViewport = viewportInterArea > 0;
		const coversOverHalfViewport = viewportArea > 0 && (viewportInterArea / viewportArea) > DIAG_FULL_PAGE_FRACTION;
		const nearEdge = touchesViewport && (
			rect.left <= DIAG_FIXED_EDGE_MARGIN ||
			rect.top <= DIAG_FIXED_EDGE_MARGIN ||
			rect.right >= viewport.w - DIAG_FIXED_EDGE_MARGIN ||
			rect.bottom >= viewport.h - DIAG_FIXED_EDGE_MARGIN
		);

		if (!inCornerQuad && !nearEdge && !coversOverHalfViewport) continue;

		const style = diagComputedStyle(el, win);
		const position = diagStyleProp(style, 'position', 'position');
		if (position !== 'fixed' && position !== 'absolute') continue;

		const needCorner = inCornerQuad && fixedCorner.length < DIAG_FIXED_CORNER_MAX;
		const isFullPage = position === 'fixed' && coversOverHalfViewport;
		const needEdge = position === 'fixed' && !coversOverHalfViewport && nearEdge && fixedEdges.length < DIAG_FIXED_EDGE_MAX;

		if (isFullPage) fullPageLayers++;
		if (!needCorner && !needEdge) continue;

		const entry = diagBuildFixedEntry(el, diagTagName(el), rect, style);
		if (needCorner) fixedCorner.push(entry);
		if (needEdge) fixedEdges.push(entry);
	}

	return {
		fixedCorner,
		fixedCornerScan: { scanned, capped },
		fixedEdges,
		fullPageLayers,
	};
}

function diagExtensionVersion(win) {
	try {
		const runtime = win?.browser?.runtime || (typeof browser !== 'undefined' ? browser?.runtime : null) ||
			win?.chrome?.runtime || (typeof chrome !== 'undefined' ? chrome?.runtime : null);
		const version = runtime?.getManifest?.()?.version;
		return typeof version === 'string' ? version : null;
	} catch {
		return null;
	}
}

function collectLayoutDiagnostics(doc, win) {
	const d = doc !== undefined ? doc : (typeof document !== 'undefined' ? document : null);
	const w = win !== undefined ? win : (typeof window !== 'undefined' ? window : null);

	const viewport = {
		w: Number.isFinite(Number(w?.innerWidth)) ? Number(w.innerWidth) : 0,
		h: Number.isFinite(Number(w?.innerHeight)) ? Number(w.innerHeight) : 0,
		devicePixelRatio: Number.isFinite(Number(w?.devicePixelRatio)) ? Number(w.devicePixelRatio) : 1,
	};

	const pathname = (() => {
		try {
			return w?.location?.pathname || '';
		} catch {
			return '';
		}
	})();

	const lm = w?.LayoutManager || (typeof LayoutManager !== 'undefined' ? LayoutManager : null);
	let layoutName = null;
	try {
		layoutName = lm?.detectLayout?.()?.name || null;
	} catch {
		layoutName = null;
	}

	const chatMenuSelector = (w?.SELECTORS?.CHAT_MENU) ||
		(typeof SELECTORS !== 'undefined' && SELECTORS?.CHAT_MENU) ||
		DIAG_CHAT_MENU_SELECTOR;

	const headerBand = diagFindHeaderBand(d, w);
	const titleAnchor = diagResolveTitleArea(d, w, chatMenuSelector);
	const sidebarAnchor = diagResolveAnchor('sidebar', d, w, DIAG_SIDEBAR_SELECTORS);
	const composerAnchor = diagResolveAnchor('composer', d, w, DIAG_COMPOSER_SELECTORS);

	const lengthHost = diagQueryAll(d, '.ut-title-stats')[0] || null;
	const hostChain = [];
	let cur = lengthHost;
	for (let i = 0; cur && i < 4; i++) {
		hostChain.push(diagStyleSummary(cur, w));
		cur = cur.parentElement || null;
	}

	const titleAnchorSelectors = Array.isArray(w?.TITLE_ANCHOR_SELECTORS)
		? w.TITLE_ANCHOR_SELECTORS
		: (typeof TITLE_ANCHOR_SELECTORS !== 'undefined' && Array.isArray(TITLE_ANCHOR_SELECTORS)
			? TITLE_ANCHOR_SELECTORS
			: DIAG_TITLE_ANCHOR_SELECTORS);
	const chatMenuCandidates = titleAnchorSelectors.map(selector => {
		const matches = diagQueryAll(d, selector);
		return {
			selector,
			matched: matches.length > 0,
			count: matches.length,
			rect: diagRectOf(matches[0]),
		};
	});

	const ui = w?.usageUI || (typeof usageUI !== 'undefined' ? usageUI : null);
	const chip = ui?.chip || null;
	let obstacleCount = 0;
	if (Array.isArray(chip?.headerObstacleCache?.obstacles)) {
		obstacleCount = chip.headerObstacleCache.obstacles.length;
	} else {
		const collectFn = w?.collectHeaderObstacles || (typeof collectHeaderObstacles === 'function' ? collectHeaderObstacles : null);
		if (collectFn) {
			try {
				obstacleCount = collectFn(headerBand.rect, chip?.host || null, headerBand.element)?.length || 0;
			} catch {
				obstacleCount = 0;
			}
		}
	}

	const fixedScan = diagScanFixedElements(d, w, viewport);
	const usage = ui?.state?.usageData;
	const windowSource = key => {
		const limit = usage?.limits?.[key];
		if (!Number.isFinite(limit?.percentage)) return 'missing';
		if ((limit.validUntil || limit.resetsAt || Infinity) <= Date.now()) return 'expired';
		return ['stream', 'cache'].includes(limit.source) ? limit.source : 'live';
	};

	return {
		version: diagExtensionVersion(w),
		generatedAt: new Date().toISOString(),
		viewport,
		pathKind: classifyPathKind(pathname),
		usage: {
			response: /^(complete|partial|empty|fetch-error|invalid-json|http-\d{3})$/.test(usage?.readingState)
				? usage.readingState : 'unknown',
			session: windowSource('session'),
			weekly: windowSource('weekly'),
			retryAttempts: Number(ui?.state?.loadErrorRefresh?.attempts) || 0,
		},
		layout: {
			name: layoutName,
			anchors: {
				titleArea: titleAnchor,
				sidebar: sidebarAnchor,
				composer: composerAnchor,
			},
		},
		lengthStats: {
			mounted: !!lengthHost,
			hostRect: diagRectOf(lengthHost),
			styles: hostChain,
			chatMenu: chatMenuCandidates,
			headerTestIds: diagHeaderTestIds(headerBand.element),
		},
		fixedCorner: fixedScan.fixedCorner,
		fixedCornerScan: fixedScan.fixedCornerScan,
		fixedEdges: fixedScan.fixedEdges,
		fullPageLayers: fixedScan.fullPageLayers,
		header: {
			bandRect: headerBand.rect,
			bandFound: headerBand.found,
			obstacleCount,
			usageChipMode: typeof chip?.headerMode === 'string' ? chip.headerMode : null,
		},
	};
}

if (typeof module !== 'undefined' && module.exports) {
	module.exports = { collectLayoutDiagnostics, classifyPathKind };
}
