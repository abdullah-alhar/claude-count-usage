'use strict';

// Pure anchor resolver for the conversation title row used by LengthUI.
// Tries current and legacy data-testid selectors before falling back structurally
// inside the header band. Never logs message or title text.

const TITLE_ANCHOR_SELECTORS = [
	'[data-testid="chat-title-menu"]',
	'[data-testid="chat-title-split"]',
];
const TITLE_HEADER_BAND_SELECTORS = [
	'[role="toolbar"][aria-label="Page tools"]',
	'[data-testid="chat-header"]',
	'header',
	'[role="banner"]',
];
const TITLE_EXCLUDE_CONTROL_SELECTOR = '[data-testid*="share" i], [aria-label*="share" i], [data-testid*="panel" i], [aria-label*="panel" i]';
const TITLE_BAND_FALLBACK_HEIGHT = 48;
const TITLE_STRUCTURAL_MAX_ELEMENTS = 500;
const TITLE_HEADER_TESTID_LOG_MAX = 15;

let _titleAnchorMissLogged = false;

function resetTitleAnchorMissLog() {
	_titleAnchorMissLogged = false;
}

function taQueryAll(root, selector) {
	try {
		if (!root || typeof root.querySelectorAll !== 'function') return [];
		const list = root.querySelectorAll(selector);
		return list ? [...list] : [];
	} catch {
		return [];
	}
}

function taMatches(el, selector) {
	try {
		return typeof el?.matches === 'function' && el.matches(selector);
	} catch {
		return false;
	}
}

function taRect(el) {
	try {
		if (!el || typeof el.getBoundingClientRect !== 'function') return null;
		const r = el.getBoundingClientRect();
		if (!r) return null;
		const left = Number(r.left);
		const top = Number(r.top);
		const right = Number(r.right);
		const bottom = Number(r.bottom);
		const width = Number.isFinite(Number(r.width)) ? Number(r.width) : right - left;
		const height = Number.isFinite(Number(r.height)) ? Number(r.height) : bottom - top;
		if (![left, top, right, bottom, width, height].every(Number.isFinite)) return null;
		return { left, top, right, bottom, width, height };
	} catch {
		return null;
	}
}

function taStyle(el, win) {
	try {
		const fn = win?.getComputedStyle || (typeof getComputedStyle === 'function' ? getComputedStyle : null);
		return el && typeof fn === 'function' ? (fn(el) || null) : null;
	} catch {
		return null;
	}
}

function taIsVisible(el, win) {
	const rect = taRect(el);
	if (!rect || rect.width <= 0 || rect.height <= 0) return false;
	const style = taStyle(el, win);
	if (style) {
		if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') {
			return false;
		}
	}
	return true;
}

function taIntersects(a, b) {
	return a.right > b.left && a.left < b.right && a.bottom > b.top && a.top < b.bottom;
}

function taInside(inner, outer) {
	return inner.left >= outer.left && inner.top >= outer.top &&
		inner.right <= outer.right && inner.bottom <= outer.bottom;
}

function taAttr(el, name) {
	try {
		if (typeof el?.getAttribute === 'function') return el.getAttribute(name);
		if (el?.attributes && !Array.isArray(el.attributes) && typeof el.attributes.length !== 'number') {
			return el.attributes[name] ?? null;
		}
		return null;
	} catch {
		return null;
	}
}

function taHasAttr(el, name) {
	try {
		if (typeof el?.hasAttribute === 'function') return el.hasAttribute(name);
		return taAttr(el, name) != null;
	} catch {
		return false;
	}
}

function taTagName(el) {
	const raw = el?.tagName || el?.tag || '';
	return String(raw).toUpperCase();
}

function taIsMenuTrigger(el) {
	if (!el) return false;
	if (taTagName(el) === 'BUTTON') return true;
	const role = String(taAttr(el, 'role') || '').toLowerCase();
	if (role === 'button' || role === 'menu') return true;
	if (taHasAttr(el, 'aria-haspopup')) return true;
	return false;
}

function taIsExcludedControl(el) {
	if (!el) return false;
	if (taMatches(el, TITLE_EXCLUDE_CONTROL_SELECTOR)) return true;
	const testId = String(taAttr(el, 'data-testid') || '').toLowerCase();
	const ariaLabel = String(taAttr(el, 'aria-label') || '').toLowerCase();
	return testId.includes('share') || testId.includes('panel') ||
		ariaLabel.includes('share') || ariaLabel.includes('panel');
}

function taContainsExcludedControl(el) {
	if (taIsExcludedControl(el)) return true;
	const descendants = taQueryAll(el, TITLE_EXCLUDE_CONTROL_SELECTOR);
	return descendants.length > 0;
}

function taIsOwnElement(el) {
	let cur = el;
	for (let depth = 0; cur && depth < 12; depth++) {
		if (taHasAttr(cur, 'data-ccu-counter') || taHasAttr(cur, 'data-ccu-settings') || taHasAttr(cur, 'data-ccu-sidebar-widget')) {
			return true;
		}
		if (typeof cur.getAttributeNames === 'function') {
			try {
				if (cur.getAttributeNames().some(name => String(name).toLowerCase().startsWith('data-ccu'))) {
					return true;
				}
			} catch {
				// ignore
			}
		}
		const cls = typeof cur.className === 'string' ? cur.className : '';
		if (cls.includes('ut-title-stats') || cls.includes('ccu-')) return true;
		const root = typeof cur.getRootNode === 'function' ? cur.getRootNode() : null;
		if (root && root.host && root.host !== cur) {
			cur = root.host;
			continue;
		}
		cur = cur.parentElement || null;
	}
	return false;
}

function taGetSidebarBounds(win) {
	const lm = win?.LayoutManager || (typeof LayoutManager !== 'undefined' ? LayoutManager : null);
	if (!lm || typeof lm.getAnchor !== 'function') return { element: null, right: null };
	try {
		const anchor = lm.getAnchor('sidebar');
		const element = anchor?.sidebar || anchor?.parent || anchor?.insertAfter || anchor?.referenceNode || null;
		const rect = taRect(element);
		const right = rect && Number.isFinite(rect.right) ? rect.right : null;
		return { element, right };
	} catch {
		return { element: null, right: null };
	}
}

function taIsInsideSidebar(el, sidebarEl) {
	if (!el || !sidebarEl) return false;
	if (el === sidebarEl) return true;
	if (typeof sidebarEl.contains === 'function') {
		try {
			if (sidebarEl.contains(el)) return true;
		} catch {
			// Fall through to parent walk.
		}
	}
	let cur = el.parentElement || null;
	for (let depth = 0; cur && depth < 32; depth++) {
		if (cur === sidebarEl) return true;
		cur = cur.parentElement || null;
	}
	return false;
}

function taHasText(el) {
	try {
		return typeof el?.textContent === 'string' && el.textContent.trim().length > 0;
	} catch {
		return false;
	}
}

function taFindHeaderBand(doc, win) {
	const main = taQueryAll(doc, 'main, [role="main"]')[0] || doc;
	let bandEl = null;
	for (const selector of TITLE_HEADER_BAND_SELECTORS) {
		const scope = selector === 'header' || selector === '[role="banner"]' ? main : doc;
		const matches = taQueryAll(scope, selector);
		const candidate = matches.find(el => {
			const rect = taRect(el);
			return rect && rect.width > 0 && rect.height > 0;
		}) || matches[0] || null;
		if (candidate) {
			bandEl = candidate;
			break;
		}
	}
	if (!bandEl) {
		for (const el of taQueryAll(doc, TITLE_EXCLUDE_CONTROL_SELECTOR)) {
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
	const elRect = taRect(bandEl);
	const fallbackW = Number.isFinite(Number(win?.innerWidth)) ? Number(win.innerWidth) : 10000;
	const bandRect = elRect && elRect.width > 0 && elRect.height > 0
		? elRect
		: { left: 0, top: 0, right: fallbackW, bottom: TITLE_BAND_FALLBACK_HEIGHT, width: fallbackW, height: TITLE_BAND_FALLBACK_HEIGHT };
	return { element: bandEl, rect: bandRect };
}

function taHeaderTestIds(bandEl) {
	if (!bandEl) return [];
	const seen = new Set();
	const out = [];
	for (const el of taQueryAll(bandEl, '[data-testid]')) {
		const id = taAttr(el, 'data-testid');
		if (!id || seen.has(id)) continue;
		seen.add(id);
		out.push(id);
		if (out.length >= TITLE_HEADER_TESTID_LOG_MAX) break;
	}
	return out;
}

function taPromoteTrigger(el, bandEl) {
	if (!taIsMenuTrigger(el)) return { el, promoted: false };
	let cur = el.parentElement || null;
	while (cur && cur !== bandEl && cur !== cur.ownerDocument?.body && cur !== cur.ownerDocument?.documentElement) {
		const tag = taTagName(cur);
		if (tag === 'BODY' || tag === 'HTML') break;
		if (taContainsExcludedControl(cur)) break;
		if (taHasText(cur)) {
			return { el: cur, promoted: true };
		}
		cur = cur.parentElement || null;
	}
	return { el, promoted: false };
}

function taStructuralFallback(bandEl, bandRect, win) {
	if (!bandEl) return null;
	const sidebar = taGetSidebarBounds(win);
	const candidates = [];
	const list = taQueryAll(bandEl, '*');
	const limit = Math.min(list.length, TITLE_STRUCTURAL_MAX_ELEMENTS);
	for (let i = 0; i < limit; i++) {
		const el = list[i];
		if (!el || taIsOwnElement(el)) continue;
		if (taIsInsideSidebar(el, sidebar.element)) continue;
		if (!taHasText(el)) continue;
		if (taContainsExcludedControl(el)) continue;
		if (!taIsVisible(el, win)) continue;
		const rect = taRect(el);
		if (!rect || !taInside(rect, bandRect)) continue;
		if (sidebar.right !== null && rect.left < sidebar.right) continue;
		candidates.push({ el, rect, area: rect.width * rect.height });
	}
	if (!candidates.length) return null;
	// Left-most element wins; break ties by smallest area so the title node beats full-width wrappers.
	candidates.sort((a, b) => (a.rect.left - b.rect.left) || (a.area - b.area));
	return candidates[0].el;
}

function taLogMissOnce(bandEl, win) {
	if (_titleAnchorMissLogged) return;
	_titleAnchorMissLogged = true;
	const logger = win?.Log || (typeof Log === 'function' ? Log : null);
	if (typeof logger !== 'function') return;
	const testIds = taHeaderTestIds(bandEl);
	logger('warn', `TitleAnchor: No matching title anchor found. Header data-testid values: [${testIds.join(', ')}]`);
}

function resolveTitleAnchor(doc, win) {
	const d = doc !== undefined ? doc : (typeof document !== 'undefined' ? document : null);
	const w = win !== undefined ? win : (typeof window !== 'undefined' ? window : null);
	if (!d || typeof d.querySelectorAll !== 'function') {
		return null;
	}

	const { element: bandEl, rect: bandRect } = taFindHeaderBand(d, w);

	// 1. Explicit data-testid candidates in priority order.
	for (let i = 0; i < TITLE_ANCHOR_SELECTORS.length; i++) {
		const selector = TITLE_ANCHOR_SELECTORS[i];
		const strategy = i === 0 ? 'testid-menu' : 'testid-split-fallback';
		for (const el of taQueryAll(d, selector)) {
			if (!taIsVisible(el, w)) continue;
			const rect = taRect(el);
			if (!rect || !taIntersects(rect, bandRect)) continue;
			const { el: target, promoted } = taPromoteTrigger(el, bandEl);
			return { el: target, selectorUsed: selector, strategy, promoted };
		}
	}

	// 2. Structural fallback inside the header band.
	const structural = taStructuralFallback(bandEl, bandRect, w);
	if (structural) {
		const { el: target, promoted } = taPromoteTrigger(structural, bandEl);
		return { el: target, selectorUsed: 'structural:header-left-text', strategy: 'structural', promoted };
	}

	taLogMissOnce(bandEl, w);
	return null;
}

if (typeof module !== 'undefined' && module.exports) {
	module.exports = {
		resolveTitleAnchor,
		resetTitleAnchorMissLog,
		TITLE_ANCHOR_SELECTORS,
	};
}
