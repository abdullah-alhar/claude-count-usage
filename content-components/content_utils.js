/* global localize, fmtNum, normalizeLocale, setLocaleOverride,
   modelFamilyFromVersion, defaultModelForTier, defaultModelVersionForTier */
'use strict';

// Constants
const isElectron = typeof navigator !== 'undefined' && (navigator.userAgent.includes("Electron") || typeof window.electron !== 'undefined');
const BLUE_HIGHLIGHT = "#2c84db";
const RED_WARNING = "#de2929";
// Amber picked to sit in the same contrast band as BLUE_HIGHLIGHT on both claude.ai themes
// (~3.2:1 on the light background, ~3.9:1+ on the dark one) while staying clearly apart from red.
// Mirrored as --ut-orange in tracker-styles.css.
const ORANGE_WARNING = "#dd6b0a";
// SUCCESS_GREEN means "resetting / cached / done" and is deliberately not part of the severity scale.
const SUCCESS_GREEN = "#22c55e";

// Single source of truth for threshold colors. percentage is 0-100.
function getSeverityColor(percentage) {
	const red = (CONFIG?.WARNING_THRESHOLD ?? 0.9) * 100;
	const orange = (CONFIG?.CAUTION_THRESHOLD ?? 0.7) * 100;
	if (percentage >= red) return RED_WARNING;
	if (percentage >= orange) return ORANGE_WARNING;
	return BLUE_HIGHLIGHT;
}

// For absolute limits (length, cost): scales value so that redAt lands exactly on the red tier.
function getSeverityColorForLimit(value, redAt) {
	if (!(redAt > 0)) return BLUE_HIGHLIGHT;
	return getSeverityColor((value / redAt) * (CONFIG?.WARNING_THRESHOLD ?? 0.9) * 100);
}

// For a count that runs down (messages left): red below redBelow. Orange starts where the same
// ratio as the percentage tiers puts it - with 70%/90% that is 3x redBelow - so no second magic
// number is needed.
function getSeverityColorForRemaining(remaining, redBelow) {
	if (!(redBelow > 0)) return BLUE_HIGHLIGHT;
	const red = CONFIG?.WARNING_THRESHOLD ?? 0.9;
	const orange = CONFIG?.CAUTION_THRESHOLD ?? 0.7;
	// Rounded: (1 - 0.7) / (1 - 0.9) is 3.0000000000000004 in floating point.
	const orangeBelow = redBelow * Math.round(((1 - orange) / (1 - red)) * 1000) / 1000;
	if (remaining < redBelow) return RED_WARNING;
	if (remaining < orangeBelow) return ORANGE_WARNING;
	return BLUE_HIGHLIGHT;
}

const SELECTORS = {
	MODEL_PICKER: '[data-testid="model-selector-dropdown"]',
	CHAT_MENU: '[data-testid="chat-title-split"]',
	MODEL_SELECTOR: '[data-testid="model-selector-dropdown"]',
	INIT_LOGIN_SCREEN: 'button[data-testid="login-with-google"]',
	VERIF_LOGIN_SCREEN: 'input[data-testid="code"]'
};
// Dynamic debug setting - will be loaded from storage
let FORCE_DEBUG = false;

// Error handlers are registered synchronously so they're active from the start of page load,
// before the async storage read below resolves.
// event.error is null for errors the page world raises (they reach us sanitized), so fall back to
// the message and location - a bare "null" says nothing.
window.addEventListener('error', async function (event) {
	await logError(event.error ?? `${event.message || 'Unknown error'} (${event.filename || '?'}:${event.lineno || 0})`);

});

window.addEventListener('unhandledrejection', async function (event) {
	await logError(event.reason);

});

// What this page load has seen of the reply-reading path, kept in memory so the debug log Copy can
// report it even if log lines were lost. Filled by electron_reciever.js and sse_bridge.js.
const pageDiagnostics = {
	injections: {},              // file -> 'pending' | 'loaded' | 'failed'
	watcherInstalledAt: null,
	watcherWrappedNativeFetch: null,
	watcherCompletions: [],      // "kind status content-type" per completion/timeline stream the watcher saw
	streamsReceived: 0,
	streamsWithUsage: 0,
	browserCompletions: []       // initiatorType per message send the browser itself recorded
};

// Load FORCE_DEBUG from storage
browser.storage.local.get('force_debug').then(result => {
	FORCE_DEBUG = result.force_debug || false;
});

// Global variables that will be shared across all content scripts
let CONFIG;
let trackerStartupFailed = false;

// Debug logs are buffered in memory and flushed on a short debounce so logging (which happens inside
// the per-frame update loop) never blocks on storage. Up to ~1s of logs can be lost on navigation.
let pendingLogEntries = [];
let logFlushScheduled = false;

function scheduleLogFlush() {
	if (logFlushScheduled) return;
	logFlushScheduled = true;
	setTimeout(flushLogs, 1000);
}

async function flushLogs() {
	logFlushScheduled = false;
	if (pendingLogEntries.length === 0) return;
	const batch = pendingLogEntries;
	pendingLogEntries = [];
	// The background owns debug_logs (see appendLogEntries in bg-components/utils.js). Writing it
	// from here as well lost lines whenever both flushed at once.
	try {
		if (await browser.runtime.sendMessage({ type: 'appendDebugLogs', entries: batch })) return;
	} catch (e) {
		// Background unreachable - fall back to writing directly, accepting the race.
	}
	try {
		const result = await browser.storage.local.get('debug_logs');
		const logs = result.debug_logs || [];
		logs.push(...batch);
		while (logs.length > 1000) logs.shift();
		await browser.storage.local.set({ debug_logs: logs });
	} catch (e) {
		try {
			await browser.storage.local.set({ debug_logs: batch.slice(-100) });
		} catch (e2) {
			// Give up — never let logging throw.
		}
	}
}

// Logging function
async function Log(...args) {
	const sender = `content:${document.title.substring(0, 20)}${document.title.length > 20 ? '...' : ''}`;
	let level = "debug";

	// If first argument is a valid log level, use it and remove it from args
	if (typeof args[0] === 'string' && ["debug", "warn", "error"].includes(args[0])) {
		level = args.shift();
	}

	// Gate: when FORCE_DEBUG is off, only log within the debug window. When on, skip the storage read.
	if (!FORCE_DEBUG) {
		const result = await browser.storage.local.get('debug_mode_until');
		const debugUntil = result.debug_mode_until;
		if (!debugUntil || debugUntil <= Date.now()) return;
	}

	writeTrackerLog(level, sender, args);
}

function writeTrackerLog(level, sender, args) {
	if (level === "warn") {
		console.warn("[UsageTracker]", ...args);
	} else if (level === "error") {
		console.error("[UsageTracker]", ...args);
	} else {
		console.log("[UsageTracker]", ...args);
	}

	const timestamp = new Date().toLocaleString('default', {
		hour: '2-digit',
		minute: '2-digit',
		second: '2-digit',
		hour12: false,
		fractionalSecondDigits: 3
	});

	let message = args.map(arg => {
		if (arg instanceof Error) {
			return arg.stack || `${arg.name}: ${arg.message}`;
		}
		if (typeof arg === 'object') {
			// Handle null case
			if (arg === null) return 'null';
			// For other objects, try to stringify with error handling
			try {
				return JSON.stringify(arg, Object.getOwnPropertyNames(arg), 2);
			} catch (e) {
				return String(arg);
			}
		}
		return String(arg);
	}).join(' ');

	// Cap per-entry size so a large payload can't bloat storage past quota.
	const MAX_LOG_MESSAGE = 2000;
	if (message.length > MAX_LOG_MESSAGE) {
		message = message.slice(0, MAX_LOG_MESSAGE) + `…[truncated ${message.length - MAX_LOG_MESSAGE} chars]`;
	}

	// Buffer + debounced flush — no awaited storage I/O in the caller's path.
	pendingLogEntries.push({ timestamp, sender, level, message });
	if (pendingLogEntries.length > 1000) pendingLogEntries.shift();
	scheduleLogFlush();
}

async function logError(error) {
	// If object is not an error, log it as a string
	if (!(error instanceof Error)) {
		await Log("error", JSON.stringify(error));
		return
	}

	await Log("error", error.toString());
	if ("captureStackTrace" in Error) {
		Error.captureStackTrace(error, logError);
	}
	await Log("error", JSON.stringify(error.stack));
}

// Utility functions
const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms));

// Resolves once claude.ai has finished loading and its main thread has gone idle. Content scripts
// start at document_idle, which on Claude Desktop is while the app is still booting behind a black
// window; anything heavy done then (DOM scans, forced layouts, background fetches) competes with
// that boot and stretches the black screen. timeoutMs caps the wait on a page that never idles.
let pageSettledPromise = null;
function waitForPageSettled(timeoutMs = 8000) {
	if (pageSettledPromise) return pageSettledPromise;
	pageSettledPromise = new Promise(resolve => {
		const deadline = Date.now() + timeoutMs;
		const whenIdle = () => {
			const remaining = Math.max(0, deadline - Date.now());
			if (typeof requestIdleCallback === 'function') {
				requestIdleCallback(() => resolve(), { timeout: remaining });
			} else {
				setTimeout(resolve, Math.min(remaining, 500));
			}
		};
		if (document.readyState === 'complete') {
			whenIdle();
		} else {
			window.addEventListener('load', whenIdle, { once: true });
			setTimeout(resolve, timeoutMs);
		}
	});
	return pageSettledPromise;
}

function isIncognitoConversation() {
	return new URLSearchParams(window.location.search).has('incognito');
}

function getConversationId() {
	if (isIncognitoConversation()) {
		try {
			const data = JSON.parse(sessionStorage.getItem('incognito_temporary_conversation_uuid'));
			return data?.uuid || null;
		} catch {
			return null;
		}
	}
	const match = window.location.pathname.match(/\/chat\/([^/?]+)/);
	return match ? match[1] : null;
}

function getActiveOrgId() {
	return document.cookie.split('; ').find(row => row.startsWith('lastActiveOrg='))?.split('=')[1] || null;
}

async function sendBackgroundMessage(message) {
	const enrichedMessage = {
		...message,
		orgId: getActiveOrgId()
	};
	const maxAttempts = 10;
	for (let attempt = 1; attempt <= maxAttempts; attempt++) {
		try {
			const response = await browser.runtime.sendMessage(enrichedMessage);
			if (message.type !== 'getConfig' || response) return response;
		} catch (error) {
			if (!error.message?.includes('Receiving end does not exist')) throw error;
		}

		if (attempt === maxAttempts) {
			throw new Error(`Background worker did not answer ${message.type} after ${attempt} attempts.`);
		}
		if (attempt === 1 && message.type === 'getConfig') {
			writeTrackerLog('debug', 'startup', ['Waiting for tracker to start…']);
		}
		await sleep(200);
	}
}

async function waitForElement(target, selector, maxTime = 1000) {
	let elapsed = 0;
	const waitInterval = 100
	while (elapsed < maxTime) {
		const element = target.querySelector(selector);
		if (element) return element;
		await sleep(waitInterval);
		elapsed += waitInterval;
	}

	return null;
}

// When the picker can't be read (it isn't always rendered, and claude.ai changes its markup without
// notice), fall back to fallbackVersion - the model the conversation actually ran on, as
// the background got it from the API - and only then to the plan default: claude.ai defaults Max to
// Opus and everyone else to Sonnet. A wrong guess here prices the next message on the wrong model
// and, because prompt caching is per model, also shows it at the full uncached price.
// Pass null for subscriptionTier if it isn't known yet.
async function getCurrentModel(maxWait = 3000, subscriptionTier = null, fallbackVersion = null) {
	const fallback = () => modelFamilyFromVersion(fallbackVersion) || defaultModelForTier(subscriptionTier);
	const modelSelector = await waitForElement(document, SELECTORS.MODEL_PICKER, maxWait);
	if (!modelSelector) return fallback();

	const fullModelName = modelSelector.querySelector('.whitespace-nowrap')?.textContent?.trim();
	if (!fullModelName) return fallback();

	const matchedModel = modelFamilyFromVersion(fullModelName);
	if (matchedModel) return matchedModel;

	await Log("Could not find matching model, returning default")
	return fallback();
}

async function getCurrentModelVersion(maxWait = 3000, subscriptionTier = null, fallbackVersion = null) {
	const fallback = () => fallbackVersion || defaultModelVersionForTier(subscriptionTier);
	const modelSelector = await waitForElement(document, SELECTORS.MODEL_PICKER, maxWait);
	if (!modelSelector) return fallback();
	const text = modelSelector.querySelector('.whitespace-nowrap')?.textContent?.trim();
	if (!text) return fallback();
	const normalizedText = text.toLowerCase();
	const matchedModel = Object.keys(CONFIG.MODEL_VERSION_MAP).find(key => normalizedText.startsWith(key));
	return matchedModel ? CONFIG.MODEL_VERSION_MAP[matchedModel] : fallback();
}

function isMobileView() {
	return matchMedia('(pointer: coarse)').matches && window.innerWidth < 768;
}

function isCodePage() {
	return window.location.pathname.includes('claude-code-desktop') || window.location.pathname.includes('/code');
}


// Which pieces of the sidebar section the user wants shown. Purely content-side UI state — the
// background never reads it — so it lives in storage.local directly, like usageSectionCollapsed.
// Keys are limit keys ('session', 'weekly', 'fableWeekly', 'extraUsage').
// A missing key means visible, so an empty object is the default "show everything".
const SIDEBAR_DISPLAY_KEY = 'sidebarDisplay';

async function getSidebarDisplayPrefs() {
	const stored = await browser.storage.local.get(SIDEBAR_DISPLAY_KEY);
	const prefs = stored[SIDEBAR_DISPLAY_KEY];
	return (prefs && typeof prefs === 'object') ? prefs : {};
}

// Written whole, once, when the settings card is saved — never per-checkbox, so there is no
// read-modify-write for concurrent edits to race over.
async function setSidebarDisplayPrefs(prefs) {
	await browser.storage.local.set({ [SIDEBAR_DISPLAY_KEY]: prefs });
}

// Convenience: toggle a single key without touching the rest.
async function setSidebarDisplayPref(key, visible) {
	const prefs = await getSidebarDisplayPrefs();
	if (visible) {
		delete prefs[key]; // Missing key = visible (default)
	} else {
		prefs[key] = false;
	}
	await setSidebarDisplayPrefs(prefs);
}

function isSidebarItemVisible(prefs, key) {
	return prefs[key] !== false;
}


// Pin the active UI locale and persist it as lastLang so the popup and background (which have
// no claude.ai DOM) can localize too. Normally fetched from /api/account_profile at boot. But
// right after a language change, the background pins the authoritative value (from the PUT body)
// with a short TTL — within that window we trust it and skip the GET, because the GET can briefly
// lag behind the change. Falls back to the stored value, then English.
async function applyLocale() {
	const stored = await browser.storage.local.get(['lastLang', 'lastLangPinnedUntil', 'languageOverride']);
	let norm;
	if (stored.languageOverride) {
		// Explicit user choice wins over everything: skip the account fetch and the PUT pin.
		norm = normalizeLocale(stored.languageOverride);
	} else if (stored.lastLangPinnedUntil && Date.now() < stored.lastLangPinnedUntil) {
		norm = normalizeLocale(stored.lastLang || 'en');
	} else {
		const acc = await sendBackgroundMessage({ type: 'getAccountLocale' });
		norm = normalizeLocale(acc || stored.lastLang || 'en');
	}
	setLocaleOverride(norm);
	await browser.storage.local.set({ lastLang: norm });
}

function getResetTimeHTML(timeInfo) {
	const prefix = localize('reset.prefix');

	if (!timeInfo || !timeInfo.timestamp) {
		return `${prefix} <span>${localize('reset.not_set')}</span>`;
	}

	const now = Date.now();
	const diff = timeInfo.timestamp - now;

	if (diff <= 0 || timeInfo.expired) {
		return `<span style="color: ${SUCCESS_GREEN}">${localize('common.resetting')}</span>`;
	}

	// Convert to seconds and round to nearest minute
	const totalMinutes = Math.round(diff / (1000 * 60));

	if (totalMinutes === 0) {
		return `${prefix} <span style="color: ${BLUE_HIGHLIGHT}">${localize('reset.under_1m')}</span>`;
	}

	const hours = Math.floor(totalMinutes / 60);
	const minutes = totalMinutes % 60;

	const timeString = hours > 0 ? localize('time.hm', { h: hours, m: minutes }) : localize('time.m', { m: totalMinutes });

	return `${prefix} <span style="color: ${BLUE_HIGHLIGHT}">${timeString}</span>`;
}

// Tooltips use the CDS color vars (--cds-tooltip-bg/-fg), which are scoped to .cds-root.
// Append them into a dedicated portal so the vars resolve outside claude.ai's own roots.
let _tooltipPortal = null;
function getTooltipPortal() {
	if (_tooltipPortal && _tooltipPortal.isConnected) return _tooltipPortal;

	const existing = document.querySelector('.cds-root[data-cds-portal]');
	if (existing) {
		_tooltipPortal = existing;
		return _tooltipPortal;
	}

	const reference = document.querySelector('.cds-root');
	const portal = document.createElement('div');
	portal.className = 'cds-root pointer-events-none';
	portal.setAttribute('data-cds-portal', '');

	if (reference) {
		for (const attr of ['data-density', 'data-mode', 'data-platform', 'data-font']) {
			const val = reference.getAttribute(attr);
			if (val) portal.setAttribute(attr, val);
		}
	}

	document.body.appendChild(portal);
	_tooltipPortal = portal;
	return _tooltipPortal;
}

function setupTooltip(element, tooltip, options = {}) {
	if (!element || !tooltip) return;

	// Check if already set up
	if (element.hasAttribute('data-tooltip-setup')) {
		return;
	}
	element.setAttribute('data-tooltip-setup', 'true');

	const { topOffset = 10 } = options;

	// Add standard classes for all tooltip elements
	element.classList.add('ut-tooltip-trigger', 'ut-info-item');
	element.style.cursor = 'help';


	let pressTimer;
	let tooltipHideTimer;

	const showTooltip = () => {
		const rect = element.getBoundingClientRect();
		tooltip.style.opacity = '1';
		const tooltipRect = tooltip.getBoundingClientRect();

		let leftPos = rect.left + (rect.width / 2);
		if (leftPos + (tooltipRect.width / 2) > window.innerWidth) {
			leftPos = window.innerWidth - tooltipRect.width - 10;
		}
		if (leftPos - (tooltipRect.width / 2) < 0) {
			leftPos = tooltipRect.width / 2 + 10;
		}

		let topPos = rect.top - tooltipRect.height - topOffset;
		if (topPos < 10) {
			topPos = rect.bottom + 10;
		}

		tooltip.style.left = `${leftPos}px`;
		tooltip.style.top = `${topPos}px`;
		tooltip.style.transform = 'translateX(-50%)';
	};

	const hideTooltip = () => {
		tooltip.style.opacity = '0';
		clearTimeout(tooltipHideTimer);
	};

	// Pointer events work for both mouse and touch
	element.addEventListener('pointerdown', (e) => {

		if (e.pointerType === 'touch' || isMobileView()) {
			// Touch/mobile: long press
			pressTimer = setTimeout(() => {
				showTooltip();

				// Auto-hide after 3 seconds
				tooltipHideTimer = setTimeout(hideTooltip, 3000);
			}, 500);
		}
		// Mouse is handled by enter/leave below
	});

	element.addEventListener('pointerup', (e) => {
		if (e.pointerType === 'touch' || isMobileView()) {
			clearTimeout(pressTimer);
		}
	});

	element.addEventListener('pointercancel', (e) => {
		clearTimeout(pressTimer);
		hideTooltip();
	});

	// Keep mouse hover for desktop
	if (!isMobileView()) {
		element.addEventListener('pointerenter', (e) => {
			if (e.pointerType === 'mouse') {
				showTooltip();
			}
		});

		element.addEventListener('pointerleave', (e) => {
			if (e.pointerType === 'mouse') {
				hideTooltip();
			}
		});
	}
}

// Progress bar component
class ProgressBar {
	constructor(options = {}) {
		const {
			width = '100%',
			height = '6px'
		} = options;

		this.container = document.createElement('div');
		this.container.className = 'ut-progress';
		if (width !== '100%') this.container.style.width = width;

		this.track = document.createElement('div');
		this.track.className = 'ut-progress-track';
		if (height !== '6px') this.track.style.height = height;

		this.bar = document.createElement('div');
		this.bar.className = 'ut-progress-bar';
		this.bar.style.background = BLUE_HIGHLIGHT;

		this.tooltip = document.createElement('div');
		this.tooltip.className = 'bg-[var(--cds-tooltip-bg)] text-[var(--cds-tooltip-fg)] ut-tooltip shadow-sm dark:shadow-panel-sm';

		this.track.appendChild(this.bar);
		this.container.appendChild(this.track);
		getTooltipPortal().appendChild(this.tooltip);
		setupTooltip(this.container, this.tooltip, { topOffset: 10 });
	}

	updateProgress(total, maxTokens) {
		const percentage = (total / maxTokens) * 100;
		this.bar.style.width = `${Math.min(percentage, 100)}%`;
		this.bar.style.background = getSeverityColor(percentage);
		this.tooltip.textContent = localize('usage.bar_credits', { used: fmtNum(total), total: fmtNum(maxTokens), pct: percentage.toFixed(1) });
	}

	setMarker(percentage, label) {
		if (!this.marker) {
			this.marker = document.createElement('div');
			this.marker.className = 'ut-weekly-marker';
			this.marker.style.setProperty('--marker-color', RED_WARNING);
			this.container.style.paddingTop = '10px';
			this.container.style.marginTop = '-10px';
			this.container.appendChild(this.marker);

			this.markerTooltip = document.createElement('div');
			this.markerTooltip.className = 'bg-[var(--cds-tooltip-bg)] text-[var(--cds-tooltip-fg)] ut-tooltip shadow-sm dark:shadow-panel-sm';
			getTooltipPortal().appendChild(this.markerTooltip);
			setupTooltip(this.marker, this.markerTooltip);
		}
		this.marker.style.left = `${Math.min(percentage, 100)}%`;
		this.marker.style.display = 'block';
		if (label) this.markerTooltip.textContent = label;
	}

	clearMarker() {
		if (this.marker) {
			this.marker.style.display = 'none';
			this.container.style.paddingTop = '';
			this.container.style.marginTop = '';
		}
	}
}

// Message handlers for background script requests
browser.runtime.onMessage.addListener(async (message) => {
	if (message.type === 'getActiveModel') {
		return await getCurrentModel();
	}
	if (message.action === 'fetchInPage') {
		const org = getActiveOrgId();
		if (!org || message.url !== `https://claude.ai/api/organizations/${encodeURIComponent(org)}/usage`) return null;
		const response = await fetch(message.url, { credentials: 'same-origin', redirect: 'error' });
		return { status: response.status, data: response.ok ? await response.json() : null };
	}
	if (message.action === "getOrgID") {
		return Promise.resolve({ orgId: getActiveOrgId() });
	}
});

// Style injection
async function injectStyles() {
	if (document.getElementById('ut-styles')) return;
	try {
		const cssContent = await fetch(browser.runtime.getURL('tracker-styles.css')).then(r => r.text());
		const style = document.createElement('link');
		style.rel = 'stylesheet';
		style.id = 'ut-styles';
		style.href = `data:text/css;charset=utf-8,${encodeURIComponent(cssContent)}`;
		document.head.appendChild(style);
	} catch (error) {
		await Log("error", 'Failed to load tracker styles:', error);
	}
}

// ========== PAGE LAYOUTS ==========
// Centralized layout detection and anchor resolution.
// Each layout has match() to detect the page and anchors to find DOM insertion points.
// Checked in order; first match() wins.

const SIDEBAR_ROOT_SELECTOR = 'aside, nav, [role="complementary"], [role="navigation"]';
const SIDEBAR_NAV_LABELS = ['Plugins', 'Artifacts', 'Projects', 'Search', 'New'];
const SIDEBAR_NAV_CONTROL = 'a, button, [role="link"], [role="button"]';

function getSidebarNavAnchor(sidebar) {
	const controls = new Map();
	for (const element of sidebar.querySelectorAll(`${SIDEBAR_NAV_CONTROL}, h2, h3, [role="heading"]`)) {
		if (!element.getClientRects().length || element.closest('[hidden], [aria-hidden="true"], [inert]')) continue;
		if (element.textContent.trim() === 'Pinned' && getComputedStyle(element).visibility === 'visible') break;
		if (!element.matches(SIDEBAR_NAV_CONTROL)) continue;
		const label = [element, ...element.querySelectorAll('*')].find(node =>
			SIDEBAR_NAV_LABELS.includes(node.textContent.trim()) &&
			node.closest(SIDEBAR_NAV_CONTROL) === element &&
			!node.closest('[hidden], [aria-hidden="true"], [inert]') &&
			node.getClientRects().length &&
			getComputedStyle(node).visibility === 'visible'
		)?.textContent.trim();
		if (label && !controls.has(label)) controls.set(label, element);
	}

	const label = SIDEBAR_NAV_LABELS.find(name => controls.has(name));
	if (!label) return null;

	const control = controls.get(label);
	const peers = [...controls.values()].filter(other => other !== control);
	let row = control.closest('li');
	if (!row || !sidebar.contains(row)) row = control;
	for (let candidate = control; candidate.parentElement && candidate !== sidebar; candidate = candidate.parentElement) {
		const siblings = [...candidate.parentElement.children];
		if (siblings.some(sibling => sibling !== candidate && peers.some(peer => sibling.contains(peer)))) {
			row = candidate;
			break;
		}
	}

	let start = 0;
	let end = 0;
	for (let node = control; node; node = node.parentElement) {
		const style = getComputedStyle(node);
		start += parseFloat(style.paddingInlineStart) || 0;
		end += parseFloat(style.paddingInlineEnd) || 0;
		if (node === row) break;
	}
	return {
		sidebar,
		label,
		insertAfter: row,
		styles: { paddingInlineStart: `${start}px`, paddingInlineEnd: `${end}px` },
		classes: { add: ['shrink-0'], remove: ['px-2'] },
	};
}

// Locate sidebar position: under "Customize" and above "Projects" section
function getSidebarUnderCustomizeAnchor(sidebarRoot) {
	const asideOrNav = sidebarRoot || document.querySelector('aside') || document.querySelector('nav');
	if (!asideOrNav) return null;

	const scrollArea = asideOrNav.querySelector('.overflow-y-auto')
		|| asideOrNav.querySelector('[class*="overflow"]')
		|| asideOrNav.querySelector('[class*="scroll"]')
		|| asideOrNav;

	// 1. Look for Customize item (a, button, role=button, or text "Customize")
	let customizeEl = scrollArea.querySelector('a[href*="customiz"], [data-testid*="customiz"]');
	if (!customizeEl) {
		const candidates = scrollArea.querySelectorAll('a, button, [role="button"], [role="link"], span, p, div');
		for (const el of candidates) {
			if (el.children.length <= 2 && /^customize$/i.test(el.textContent.trim())) {
				customizeEl = el.closest('a, button, [role="button"], [role="link"]') || el;
				break;
			}
		}
	}

	// 2. Look for the Projects section (the section below Customize, with '+' button or heading "Projects")
	let projectsSection = null;
	const candidateHeaders = scrollArea.querySelectorAll('div, h2, h3, span, p');
	for (const el of candidateHeaders) {
		if (el.children.length <= 2 && /^projects$/i.test(el.textContent.trim())) {
			// Skip the top navigation link to /projects
			if (!el.closest('a[href$="/projects"]') && !el.closest('a[href$="/project"]')) {
				const sectionHeader = el.closest('div[class*="flex"], section') || el;
				if (customizeEl) {
					const cRect = customizeEl.getBoundingClientRect();
					const sRect = sectionHeader.getBoundingClientRect();
					if (sRect.top >= cRect.top - 5) {
						projectsSection = sectionHeader;
						break;
					}
				} else {
					projectsSection = sectionHeader;
					break;
				}
			}
		}
	}

	// If projectsSection found, find its top-level block inside scrollArea
	if (projectsSection) {
		let block = projectsSection;
		while (block.parentElement && block.parentElement !== scrollArea) {
			block = block.parentElement;
		}
		if (block && block.parentElement === scrollArea) {
			return {
				parent: scrollArea,
				referenceNode: block,
				classes: { add: ['shrink-0', 'px-2', 'my-2'] },
			};
		}
		return {
			parent: projectsSection.parentElement,
			referenceNode: projectsSection,
			classes: { add: ['shrink-0', 'px-2', 'my-2'] },
		};
	}

	// If customizeEl found, find its row or top nav group to insert after
	if (customizeEl) {
		let block = customizeEl;
		// Walk up to find the top-level block inside scrollArea or the nav group
		while (block.parentElement && block.parentElement !== scrollArea) {
			if (block.parentElement.children.length <= 6 && block.parentElement.lastElementChild === block) {
				block = block.parentElement;
				break;
			}
			block = block.parentElement;
		}
		return {
			insertAfter: block,
			classes: { add: ['shrink-0', 'px-2', 'my-2'] },
		};
	}

	return null;
}

function getSidebarRegularAnchor() {
	const underCustomize = getSidebarUnderCustomizeAnchor();
	if (underCustomize) return underCustomize;

	// Strategy 1: Original selector chain (pre-2026 Claude web)
	const sidebarNav = document.querySelector('nav.flex');
	if (sidebarNav) {
		const containerWrapper = sidebarNav.querySelector('.flex.flex-grow.flex-col.overflow-y-auto');
		const containers = containerWrapper?.querySelectorAll('.flex-1.relative');
		if (containers?.length) {
			let mainContainer = containers[containers.length - 1].querySelector('.px-2.mt-4');
			if (!mainContainer) mainContainer = containers[containers.length - 1].querySelector('.px-2.pt-2');
			if (mainContainer) {
				const starredSection = mainContainer.querySelector('div.flex.flex-col.mb-4');
				const prefSwitcher = mainContainer.querySelector('.preset-switcher-section');
				const referenceNode = prefSwitcher || starredSection || mainContainer.firstChild || null;
				return {
					parent: mainContainer,
					referenceNode,
					classes: { remove: ['px-2'] },
				};
			}
		}

		// Strategy 2: nav.flex exists but inner structure changed — find any scrollable area
		const scrollArea = sidebarNav.querySelector('.overflow-y-auto')
			|| sidebarNav.querySelector('[class*="overflow"]');
		if (scrollArea) {
			// Find the deepest container that holds chat items
			const chatContainer = scrollArea.querySelector('.px-2') || scrollArea;
			return {
				parent: chatContainer,
				referenceNode: chatContainer.firstElementChild || null,
			};
		}

		// Strategy 3: Just mount at the top of the nav
		return {
			parent: sidebarNav,
			referenceNode: sidebarNav.firstElementChild || null,
			classes: { add: ['px-2'] },
		};
	}

	// Strategy 4: No nav.flex — look for sidebar by structure
	// Claude's sidebar typically contains links to /new, /projects, etc.
	const sidebarLink = document.querySelector('a[href="/new"]')
		|| document.querySelector('a[href="/projects"]')
		|| document.querySelector('a[href*="/project"]');
	if (sidebarLink) {
		// Walk up to find the sidebar root (usually 3-5 levels up)
		let sidebar = sidebarLink.parentElement;
		for (let i = 0; i < 6 && sidebar; i++) {
			// The sidebar root is typically a wide container with overflow-y-auto somewhere inside
			if (sidebar.offsetHeight > 200 && sidebar.offsetWidth > 100 && sidebar.offsetWidth < 400) {
				break;
			}
			sidebar = sidebar.parentElement;
		}

		if (sidebar) {
			const scrollArea = sidebar.querySelector('.overflow-y-auto')
				|| sidebar.querySelector('[style*="overflow"]')
				|| sidebar;

			// Look for the section AFTER the nav links (where "Chats" starts)
			const chatSection = scrollArea.querySelector('[class*="mt-"]')
				|| scrollArea.querySelector('[class*="pt-"]');
			const mountPoint = chatSection || scrollArea;

			return {
				parent: mountPoint,
				referenceNode: mountPoint.firstElementChild || null,
				classes: { add: ['px-2'] },
			};
		}
	}

	// Diagnostic dump when nothing works
	dumpSidebarDiagnostics('regular');
	return null;
}

function getSidebarDesktopAnchor() {
	const underCustomize = getSidebarUnderCustomizeAnchor();
	if (underCustomize) return underCustomize;

	// Strategy 1: Primary selectors (older Claude Desktop with dframe classes)
	const sidebarBody = document.querySelector('.dframe-sidebar-body');
	if (sidebarBody) {
		const navScroll = sidebarBody.querySelector('.dframe-nav-scroll');
		if (navScroll) {
			const referenceNode = Array.from(navScroll.children)
				.find(child => !child.classList.contains('ut-usage-sidebar')) || null;
			return {
				parent: navScroll,
				referenceNode,
				classes: { add: ['shrink-0'] },
			};
		}
		// dframe-sidebar-body exists but inner structure changed
		const scrollChild = sidebarBody.querySelector('[class*="scroll"]')
			|| sidebarBody.querySelector('.overflow-y-auto')
			|| sidebarBody;
		return {
			parent: scrollChild,
			referenceNode: scrollChild.firstElementChild || null,
			classes: { add: ['shrink-0'] },
		};
	}

	// Strategy 2: aside.dframe-sidebar exists but no body class
	const sidebar = document.querySelector('aside.dframe-sidebar');
	if (sidebar) {
		const scrollArea = sidebar.querySelector('.overflow-y-auto')
			|| sidebar.querySelector('[class*="scroll"]')
			|| sidebar;
		const referenceNode = Array.from(scrollArea.children)
			.find(child => !child.classList.contains('ut-usage-sidebar')) || null;
		return {
			parent: scrollArea,
			referenceNode,
			classes: { add: ['shrink-0'] },
		};
	}

	// Strategy 3: No dframe classes at all — Claude Desktop dropped them.
	// Fall through to the regular anchor which has its own broad strategies.
	return getSidebarRegularAnchor();
}

// Ultimate fallback: find the sidebar by VISUAL layout, not CSS classes.
// Scans for a narrow column (100-400px) on the left side of the viewport.
// This survives any class name reshuffling by Claude Desktop.
function getLastResortSidebarAnchor() {
	const underCustomize = getSidebarUnderCustomizeAnchor();
	if (underCustomize) return underCustomize;

	// Strategy 0: Any aside or nav element on the page
	const asideOrNav = document.querySelector('aside') || document.querySelector('nav');
	if (asideOrNav) {
		const scrollArea = asideOrNav.querySelector('.overflow-y-auto')
			|| asideOrNav.querySelector('[class*="overflow"]')
			|| asideOrNav.querySelector('[class*="scroll"]')
			|| asideOrNav;
		const referenceNode = Array.from(scrollArea.children)
			.find(child => !child.classList.contains('ut-usage-sidebar')) || null;
		console.log(`[CCU] Last-resort Strategy 0: found ${asideOrNav.tagName.toLowerCase()}`);
		return {
			parent: scrollArea,
			referenceNode,
			classes: { add: ['shrink-0', 'px-2'] },
		};
	}

	// Strategy A: Look for the container of navigation links (New, Projects, etc.)
	// Try various href patterns
	const navLink = document.querySelector('a[href="/new"]')
		|| document.querySelector('a[href="/projects"]')
		|| document.querySelector('a[href^="/chat"]')
		|| document.querySelector('a[href="/recents"]')
		|| document.querySelector('a[href="/"]');

	if (navLink) {
		// Walk up from the link to find a sidebar-width container
		let el = navLink;
		for (let i = 0; i < 10 && el && el !== document.body; i++) {
			el = el.parentElement;
			const rect = el.getBoundingClientRect();
			// Sidebar: 100-400px wide, starts near left edge, tall
			if (rect.width > 100 && rect.width < 400 && rect.left < 50 && rect.height > 200) {
				console.log(`[CCU] Last-resort: found sidebar via navLink walk. tag=${el.tagName} class="${(el.className || '').toString().substring(0, 60)}"`);
				// Find scrollable area inside, or use the element itself
				const scrollArea = el.querySelector('.overflow-y-auto')
					|| el.querySelector('[style*="overflow"]')
					|| el;
				return {
					parent: scrollArea,
					referenceNode: scrollArea.firstElementChild || null,
					classes: { add: ['shrink-0', 'px-2'] },
				};
			}
		}
	}

	// Strategy B: Scan body's direct children for a narrow left column
	for (const child of document.body.children) {
		const rect = child.getBoundingClientRect();
		if (rect.width > 100 && rect.width < 400 && rect.left < 50 && rect.height > 200) {
			// This looks like a sidebar. Find scrollable area inside.
			const scrollArea = child.querySelector('.overflow-y-auto')
				|| child.querySelector('[style*="overflow"]');
			if (scrollArea) {
				console.log(`[CCU] Last-resort: found sidebar via body scan. tag=${child.tagName} class="${(child.className || '').toString().substring(0, 60)}"`);
				return {
					parent: scrollArea,
					referenceNode: scrollArea.firstElementChild || null,
					classes: { add: ['shrink-0', 'px-2'] },
				};
			}
		}
	}

	// Strategy C: Scan one level deeper
	for (const child of document.body.children) {
		for (const grandchild of child.children) {
			const rect = grandchild.getBoundingClientRect();
			if (rect.width > 100 && rect.width < 400 && rect.left < 50 && rect.height > 200) {
				const scrollArea = grandchild.querySelector('.overflow-y-auto')
					|| grandchild.querySelector('[style*="overflow"]')
					|| grandchild;
				console.log(`[CCU] Last-resort: found sidebar via deep scan. tag=${grandchild.tagName} class="${(grandchild.className || '').toString().substring(0, 60)}"`);
				return {
					parent: scrollArea,
					referenceNode: scrollArea.firstElementChild || null,
					classes: { add: ['shrink-0', 'px-2'] },
				};
			}
		}
	}

	// This runs on every mount attempt until the sidebar renders (many times a second during boot),
	// so only say it once per page.
	if (!lastResortFailureLogged) {
		lastResortFailureLogged = true;
		console.log('[CCU] Last-resort sidebar detection also failed.');
	}
	return null;
}
let lastResortFailureLogged = false;

// Dump DOM info to the debug log when sidebar can't be found. Called from every failed anchor
// lookup, which happens continuously while the page is still rendering, so it is rate-limited:
// each dump is several storage round-trips plus full-document queries.
const SIDEBAR_DIAG_INTERVAL_MS = 60_000;
let lastSidebarDiagAt = 0;
function dumpSidebarDiagnostics(source) {
	if (typeof Log !== 'function') return;
	const now = Date.now();
	if (now - lastSidebarDiagAt < SIDEBAR_DIAG_INTERVAL_MS) return;
	lastSidebarDiagAt = now;

	const checks = {
		'aside.dframe-sidebar': !!document.querySelector('aside.dframe-sidebar'),
		'.dframe-sidebar-body': !!document.querySelector('.dframe-sidebar-body'),
		'.dframe-nav-scroll': !!document.querySelector('.dframe-nav-scroll'),
		'nav.flex': !!document.querySelector('nav.flex'),
		'nav (any)': !!document.querySelector('nav'),
		'aside (any)': !!document.querySelector('aside'),
		'a[href="/new"]': !!document.querySelector('a[href="/new"]'),
		'a[href="/projects"]': !!document.querySelector('a[href="/projects"]'),
		'[data-testid="model-selector-dropdown"]': !!document.querySelector('[data-testid="model-selector-dropdown"]'),
		'.overflow-y-auto': document.querySelectorAll('.overflow-y-auto').length,
	};

	// Dump the first few levels of body's children
	const bodyChildren = Array.from(document.body.children).slice(0, 10).map(el => {
		const tag = el.tagName.toLowerCase();
		const cls = el.className ? `.${String(el.className).split(/\s+/).slice(0, 5).join('.')}` : '';
		const id = el.id ? `#${el.id}` : '';
		return `${tag}${id}${cls}`;
	});

	Log('warn', `[SIDEBAR DIAG: ${source}] Selectors: ${JSON.stringify(checks)}`);
	Log('warn', `[SIDEBAR DIAG: ${source}] body children: ${bodyChildren.join(' | ')}`);

	// Find ALL nav and aside elements and dump their structures
	for (const tag of ['nav', 'aside']) {
		document.querySelectorAll(tag).forEach((el, i) => {
			const cls = String(el.className || '').split(/\s+/).slice(0, 8).join(' ');
			const childTags = Array.from(el.children).slice(0, 5).map(c => {
				return `${c.tagName.toLowerCase()}.${String(c.className || '').split(/\s+/).slice(0, 4).join('.')}`;
			});
			Log('warn', `[SIDEBAR DIAG] ${tag}[${i}] class="${cls}" children=[${childTags.join(', ')}]`);
		});
	}
}

function getChatAreaRegularAnchor() {
	const modelSelector = document.querySelector(SELECTORS.MODEL_SELECTOR);
	if (!modelSelector) return null;

	const toolbarRow = modelSelector.closest('.flex.w-full.items-center');
	if (!toolbarRow) return null;

	return {
		insertAfter: toolbarRow,
		styles: { paddingLeft: '6px', paddingRight: '', paddingBottom: '' },
	};
}

// The title line is a single element that gets re-anchored as the layout changes, and
// in-page navigation (incognito <-> normal chat) can hand it from one anchor to another
// without a reload. Every titleArea anchor therefore spreads this reset and states the
// muted-text class explicitly, so nothing the previous anchor set can survive the move.
const TITLE_AREA_STYLE_RESET = {
	flexBasis: '',
	marginTop: '',
	marginLeft: '',
	paddingLeft: '',
	position: '',
	top: '',
	zIndex: '',
	minWidth: '',
	overflow: '',
	whiteSpace: '',
};

// Mobile headers are position:absolute with a fixed height, so forcing our line onto a
// second line inside them renders it outside the header, on top of the message list (and
// pushes the page's own buttons out with it). The layout already reserves the header's
// height as margin-top on the sibling scroll container, so take a strip of that instead:
// sit between the two and carry the reservation on our own margin. When our line is empty
// its height is 0, so the scroller ends up exactly where the original margin put it.
function getMobileTitleAreaAnchor(headerRow) {
	const container = headerRow?.parentElement;
	const scroller = container?.querySelector(':scope > .overflow-y-auto.overflow-x-hidden');
	if (!scroller) return null;

	const headerHeight = Math.round(headerRow.getBoundingClientRect().height);
	if (!headerHeight) return null;

	// An older build forced a wrap here, which is what pushed the header's own controls out.
	headerRow.classList.remove('flex-wrap');
	scroller.style.marginTop = '0px';

	return {
		parent: container,
		referenceNode: scroller,
		styles: {
			...TITLE_AREA_STYLE_RESET,
			// Line up with the title's glyphs: the header's own padding, plus the 6px the
			// title button insets its text by.
			paddingLeft: `${(parseFloat(getComputedStyle(headerRow).paddingLeft) || 0) + 6}px`,
			// The margin keeps the reservation intact (and stays correct when the line is
			// empty); `top` does the tucking, so the scroller never creeps under the header.
			marginTop: `${headerHeight}px`,
			position: 'relative',
			top: '-8px',
			zIndex: '11', // above the header's gradient overlay
		},
		classes: { toggle: { 'text-text-500': true, 'bg-bg-100': false, '!px-2': false } },
	};
}

// Hand the header-height reservation back to the scroll container. Needed when the view
// stops being mobile (resize past the breakpoint, tablet rotation) - otherwise the offset
// we moved onto our own element stays gone and the messages slide under the header.
function clearMobileTitleAreaOffset(headerRow) {
	const scroller = headerRow?.parentElement?.querySelector(':scope > .overflow-y-auto.overflow-x-hidden');
	if (scroller?.style.marginTop) scroller.style.marginTop = '';
}

// How far the title's first glyph sits from the start of the title row.
//
// The title is a button that pokes out to the left with a negative offset and pads its text back
// in, so its text does NOT start where the row does. Our line is a plain sibling with no such
// padding, and used to hard-code 6px to match. claude.ai has since restyled that button - it now
// sits 10px out with 10px of padding, i.e. an inset of 0 - so the constant became a 6px rightward
// offset against the title. Measure it instead, and the alignment survives the next restyle.
function getTitleTextInset(titleLine) {
	const btn = titleLine?.querySelector('button');
	if (!btn) return 0;
	const wrapper = [...titleLine.children].find(child => child.contains(btn));
	if (!wrapper) return 0;

	const wrapperLeft = wrapper.getBoundingClientRect().left;
	const btnRect = btn.getBoundingClientRect();
	// Nothing is laid out yet (hidden tab, first paint) - 0 is the safe guess, and the anchor is
	// recomputed on later passes anyway.
	if (!btnRect.width) return 0;

	const padding = parseFloat(getComputedStyle(btn).paddingLeft) || 0;
	return Math.max(0, Math.round(btnRect.left + padding - wrapperLeft));
}

function getTitleAreaAnchor() {
	const chatTitle = document.querySelector(SELECTORS.CHAT_MENU);
	if (!chatTitle) return null;

	const titleLine = chatTitle.closest('.flex-1') || chatTitle.parentElement;
	if (!titleLine) return null;

	const headerRow = titleLine.parentElement;

	if (isMobileView()) {
		return getMobileTitleAreaAnchor(headerRow);
	} else {
		clearMobileTitleAreaOffset(headerRow);
		titleLine.classList.add('flex-wrap');

		return {
			parent: titleLine,
			referenceNode: null,
			styles: { ...TITLE_AREA_STYLE_RESET, flexBasis: '100%', paddingLeft: `${getTitleTextInset(titleLine)}px` },
			classes: { toggle: { 'text-text-500': true } }
		};
	}
}

const pageLayouts = {
	// Desktop client layouts (checked first — matches if dframe classes or isElectron).
	// The web layouts below are NOT dead in the desktop-only build: isElectron is a user-agent /
	// window.electron test that may be false inside Claude Desktop's page, in which case these
	// layouts are what actually run there. Verify in the app before removing any of them.
	desktopChat: {
		match() {
			return (!!document.querySelector('aside.dframe-sidebar') || isElectron)
				&& !isCodePage() && !isIncognitoConversation() && !!getConversationId();
		},
		anchors: {
			sidebar: getSidebarDesktopAnchor,
			chatArea: getChatAreaRegularAnchor,
			titleArea() {
				const chatTitle = document.querySelector(SELECTORS.CHAT_MENU);
				if (!chatTitle) return null;

				const titleLine = chatTitle.closest('.font-base-bold') || chatTitle.parentElement;
				if (!titleLine) return null;

				const headerRow = titleLine.parentElement;

				if (isMobileView()) {
					return getMobileTitleAreaAnchor(headerRow);
				} else {
					clearMobileTitleAreaOffset(headerRow);
					titleLine.classList.add('flex-wrap');

					return {
						parent: titleLine,
						referenceNode: null,
						styles: { ...TITLE_AREA_STYLE_RESET, flexBasis: '100%', paddingLeft: `${getTitleTextInset(titleLine)}px` },
						classes: { toggle: { 'text-text-500': true } },
					};
				}
			},
		},
	},
	desktopCoworkHome: {
		match() {
			return (!!document.querySelector('aside.dframe-sidebar') || isElectron)
				&& window.location.pathname === '/task/new';
		},
		anchors: {
			sidebar: getSidebarDesktopAnchor,
			chatArea() {
				const chatInput = document.querySelector('[data-testid="chat-input"]');
				if (!chatInput) return null;

				const inputContainer = chatInput.closest('.flex.flex-col.gap-3');
				if (!inputContainer) return null;

				const toolbarRow = inputContainer.querySelector('.flex.w-full.items-center');
				if (!toolbarRow) return null;

				return {
					insertAfter: toolbarRow,
					styles: { paddingLeft: '6px', paddingRight: '', paddingBottom: '' },
				};
			},
		},
	},
	desktopHome: {
		match() {
			return (!!document.querySelector('aside.dframe-sidebar') || isElectron)
				&& !isCodePage() && !getConversationId();
		},
		anchors: {
			sidebar: getSidebarDesktopAnchor,
			chatArea: getChatAreaRegularAnchor,
		},
	},
	// Web layouts
	chat: {
		match() { return !isCodePage() && !isIncognitoConversation() && !!getConversationId(); },
		anchors: {
			sidebar: getSidebarRegularAnchor,
			chatArea: getChatAreaRegularAnchor,
			titleArea: getTitleAreaAnchor,
		},
	},
	code: {
		match() { return isCodePage(); },
		anchors: {
			sidebar() {
				const sidebarNav = document.querySelector('nav.flex');

				if (sidebarNav) {
					const scrollArea = sidebarNav.querySelector('.flex-grow.overflow-y-auto');
					if (!scrollArea) return null;
					return {
						parent: scrollArea.parentElement,
						referenceNode: scrollArea,
						classes: { add: ['px-2'] },
					};
				}

				// Standalone code sidebar (no nav element)
				const codeLink = document.querySelector('a[href="/code"]');
				if (!codeLink) return null;

				const sidebarRoot = codeLink.closest('.flex.flex-col.h-full.bg-bg-100');
				if (!sidebarRoot) return null;

				const scrollArea = sidebarRoot.querySelector('.overflow-y-auto.overflow-x-hidden');
				if (!scrollArea) return null;

				const outerWrapper = scrollArea.parentElement.parentElement;
				return {
					parent: outerWrapper,
					referenceNode: outerWrapper.firstElementChild,
					classes: { add: ['px-2'] },
				};
			},
			chatArea() {
				const modelSelector = document.querySelector(SELECTORS.MODEL_SELECTOR);
				if (!modelSelector) return null;

				const toolbar = modelSelector.closest('.flex.items-center.p-2');
				if (!toolbar) return null;

				return {
					insertAfter: toolbar,
					styles: { paddingLeft: '8px', paddingRight: '8px', paddingBottom: '4px' },
				};
			},
		},
	},
	incognitoConversation: {
		// Incognito conversations have no convID in the URL and a special sessionStorage key for it instead, but otherwise behave like regular chats.
		match() { return isIncognitoConversation(); },
		anchors: {
			sidebar: getSidebarRegularAnchor,
			chatArea: getChatAreaRegularAnchor,
			titleArea() {
				// The label used to live under .z-header, which no longer exists - it now sits
				// in a fixed title bar. Matched structurally rather than by its text: the layout
				// is already gated on isIncognitoConversation(), so testing for "Incognito chat"
				// bought nothing and broke in every locale but English.
				const label = document.querySelector('.fixed.draggable > .text-sm.select-none');
				if (!label) return null;

				return {
					insertAfter: label,
					styles: {
						...TITLE_AREA_STYLE_RESET,
						// That bar is a fixed-height, nowrap flex row with room to spare, so sit
						// inline beside the label instead of forcing a line it can't accommodate.
						// min-width/overflow keep a long conversation from blowing the bar out.
						minWidth: '0',
						overflow: 'hidden',
						whiteSpace: 'nowrap',
					},
					// Drop the muted class so the text inherits the bar's own colour - it themes
					// independently of the page body.
					classes: { toggle: { 'text-text-500': false, 'bg-bg-100': false } },
				};
			},
		},
	},
	home: {
		match() { return !isCodePage() && !getConversationId(); },
		anchors: {
			sidebar: getSidebarRegularAnchor,
			chatArea: getChatAreaRegularAnchor,
		},
	},
};

const LayoutManager = {
	detectLayout() {
		for (const [name, layout] of Object.entries(pageLayouts)) {
			if (layout.match()) return { name, ...layout };
		}
		return null;
	},
	getAnchor(anchorName) {
		if (anchorName === 'sidebar') {
			let preferred = null;
			for (const sidebar of document.querySelectorAll(SIDEBAR_ROOT_SELECTOR)) {
				if (sidebar.parentElement?.closest(SIDEBAR_ROOT_SELECTOR)) continue;
				const candidate = getSidebarNavAnchor(sidebar);
				if (candidate && (!preferred || SIDEBAR_NAV_LABELS.indexOf(candidate.label) < SIDEBAR_NAV_LABELS.indexOf(preferred.label))) {
					preferred = candidate;
				}
				if (preferred?.label === 'Plugins') break;
			}
			if (preferred) return preferred;
		}
		const layout = this.detectLayout();
		const anchorFn = layout?.anchors?.[anchorName];
		let anchor = anchorFn ? anchorFn() : null;
		if (anchorName === 'sidebar') {
			anchor ||= getLastResortSidebarAnchor();
			const parent = anchor?.parent || anchor?.insertAfter?.parentElement;
			if (parent) {
				const sidebar = parent.closest(SIDEBAR_ROOT_SELECTOR) || parent;
				return getSidebarNavAnchor(sidebar) || { ...anchor, sidebar };
			}
		}
		return anchor;
	},
};

function mountToAnchor(element, anchor) {
	let needsInsert;
	if (anchor.insertAfter) {
		needsInsert = anchor.insertAfter.nextElementSibling !== element;
	} else if (anchor.referenceNode) {
		needsInsert = element.nextElementSibling !== anchor.referenceNode
			|| element.parentElement !== anchor.parent;
	} else {
		// A null referenceNode means "last child", so check for that and not merely for parentage.
		// Renaming a conversation re-renders the header and React puts the title back BEFORE our
		// line, which leaves us still a child of the right parent but now the first one - the stats
		// render above the title until a reload. Comparing parents alone can't see that.
		needsInsert = element.parentElement !== anchor.parent || element.nextElementSibling !== null;
	}

	if (needsInsert) {
		if (anchor.insertAfter) {
			anchor.insertAfter.after(element);
		} else {
			anchor.parent.insertBefore(element, anchor.referenceNode || null);
		}
	}

	if (anchor.styles) Object.assign(element.style, anchor.styles);
	if (anchor.classes?.add) element.classList.add(...anchor.classes.add);
	if (anchor.classes?.remove) element.classList.remove(...anchor.classes.remove);
	if (anchor.classes?.toggle) {
		for (const [cls, force] of Object.entries(anchor.classes.toggle)) {
			element.classList.toggle(cls, force);
		}
	}
	return true;
}

function createTrackerErrorNotice(title, description, reason, source) {
	const issueUrl = new URL('https://github.com/abdullah-alhar/claude-count-usage/issues/new');
	const version = browser.runtime.getManifest().version;
	issueUrl.searchParams.set('title', title);
	issueUrl.searchParams.set('body', `Tracker version: ${version}\nPlatform: ${navigator.platform}\nError: ${reason}\n\nWhat happened before the error?\n`);
	writeTrackerLog('error', source, [title, reason, issueUrl.href]);

	const notice = document.createElement('div');
	notice.className = 'ut-usage-notice ut-usage-notice-error text-xs';
	notice.setAttribute('role', 'alert');
	const message = document.createElement('div');
	message.textContent = description;
	const link = document.createElement('a');
	link.textContent = 'Report issue on GitHub';
	link.href = issueUrl.href;
	link.target = '_blank';
	link.rel = 'noopener noreferrer';
	link.style.textDecoration = 'underline';
	notice.append(message, link);
	return notice;
}

function showTrackerStartupFailure(error) {
	trackerStartupFailed = true;
	const notice = createTrackerErrorNotice('Usage tracker failed to start', 'Usage tracker couldn’t start. Reload to try again.', error.message || String(error), 'startup');

	const mount = () => {
		if (notice.isConnected && !notice.classList.contains('ut-startup-fallback')) return;
		const anchor = LayoutManager.getAnchor('sidebar');
		notice.classList.toggle('ut-startup-fallback', !anchor);
		if (anchor) mountToAnchor(notice, anchor);
		else if (!notice.isConnected) document.body.appendChild(notice);
	};
	mount();
	new MutationObserver(mount).observe(document.body, { childList: true, subtree: true });
}

// Main initialization
async function initExtension() {
	if (window.claudeTrackerInstance) {
		Log('Instance already running, stopping');
		return;
	}
	window.claudeTrackerInstance = true;

	// Let claude.ai finish booting before touching the DOM or asking the background for anything.
	await waitForPageSettled();

	// Clean up any leftover UI elements from a previous instance (e.g. extension toggled off/on)
	document.querySelectorAll('[class^="ut-"], [class*=" ut-"]').forEach(el => el.remove());
	const oldStyles = document.getElementById('ut-styles');
	if (oldStyles) oldStyles.remove();

	await injectStyles();

	// Resolve the account UI language and pin it BEFORE assigning CONFIG. UI scripts gate their
	// construction on CONFIG, so pinning the locale first means every static string (sidebar
	// header, tooltips) is built in the right language.
	try {
		const cfg = await sendBackgroundMessage({ type: 'getConfig' });
		await applyLocale();
		CONFIG = cfg;
	} catch (error) {
		showTrackerStartupFailure(error);
		return;
	}
	await Log("Config received...");

	// Incognito conversations never have the standard sidebar structure.
    // Skip the 6-second wait to avoid a spurious warning and wasted polling.
    if (new URLSearchParams(window.location.search).has('incognito')) {
        await Log('Incognito mode: skipping sidebar anchor wait');
        sendBackgroundMessage({ type: 'requestData' });
        sendBackgroundMessage({ type: 'initOrg' });
        await Log('Initialization complete. Ready to track tokens.');
        return;
    }

	// Wait for page to be ready (sidebar anchor available = logged in and DOM loaded)
	const LOGIN_CHECK_DELAY = 10000;
	while (true) {
		let sidebarAnchor = null;
		const maxWait = 6000;
		const interval = 100;
		let elapsed = 0;
		while (elapsed < maxWait) {
			sidebarAnchor = LayoutManager.getAnchor('sidebar');
			if (sidebarAnchor) break;
			await sleep(interval);
			elapsed += interval;
		}

		if (!sidebarAnchor) {
			// Last resort: try to find any narrow left-side column on the page
			console.log('[CCU] No sidebar anchor from LayoutManager. Trying last-resort detection...');
			sidebarAnchor = getLastResortSidebarAnchor();
		}

		if (sidebarAnchor) {
			// Anchors come as { parent, referenceNode } or as { insertAfter } (the "under Customize"
			// spot); mark whichever container we mount into. Reading .parent unconditionally threw on
			// the second shape, which aborted init before requestData and left the usage bars empty.
			const mountParent = sidebarAnchor.parent || sidebarAnchor.insertAfter?.parentElement || null;
			if (mountParent?.getAttribute('data-script-loaded')) {
				await Log('Script already running, stopping duplicate');
				return;
			}
			mountParent?.setAttribute('data-script-loaded', true);
			break;
		}

		const initialLoginScreen = document.querySelector(SELECTORS.INIT_LOGIN_SCREEN);
		const verificationLoginScreen = document.querySelector(SELECTORS.VERIF_LOGIN_SCREEN);
		if (!initialLoginScreen && !verificationLoginScreen) {
			await Log("warn", 'No sidebar anchor found and no login screen detected, proceeding anyway');
			// Dump diagnostic info to console for debugging
			console.log('[CCU] SIDEBAR DETECTION FAILED. DOM dump for debugging:');
			console.log('[CCU] aside.dframe-sidebar:', !!document.querySelector('aside.dframe-sidebar'));
			console.log('[CCU] nav.flex:', !!document.querySelector('nav.flex'));
			console.log('[CCU] nav (any):', document.querySelectorAll('nav').length);
			console.log('[CCU] aside (any):', document.querySelectorAll('aside').length);
			console.log('[CCU] a[href="/new"]:', !!document.querySelector('a[href="/new"]'));
			console.log('[CCU] a[href="/projects"]:', !!document.querySelector('a[href="/projects"]'));
			console.log('[CCU] .overflow-y-auto:', document.querySelectorAll('.overflow-y-auto').length);
			// Dump body > children structure
			Array.from(document.body.children).slice(0, 8).forEach((el, i) => {
				const tag = el.tagName?.toLowerCase();
				const cls = (el.className || '').toString().substring(0, 100);
				const rect = el.getBoundingClientRect();
				console.log(`[CCU] body>child[${i}]: <${tag}> class="${cls}" rect=${Math.round(rect.width)}x${Math.round(rect.height)} @${Math.round(rect.left)},${Math.round(rect.top)}`);
				// Also dump first 3 children
				Array.from(el.children).slice(0, 3).forEach((c, j) => {
					const ctag = c.tagName?.toLowerCase();
					const ccls = (c.className || '').toString().substring(0, 80);
					const crect = c.getBoundingClientRect();
					console.log(`[CCU]   child[${i}][${j}]: <${ctag}> class="${ccls}" rect=${Math.round(crect.width)}x${Math.round(crect.height)} @${Math.round(crect.left)},${Math.round(crect.top)}`);
				});
			});
			break;
		}
		await Log('Login screen detected, waiting before retry...');
		await sleep(LOGIN_CHECK_DELAY);
	}

	// Request initial data
	sendBackgroundMessage({ type: 'requestData' });
	sendBackgroundMessage({ type: 'initOrg' });

	await Log('Initialization complete. Ready to track tokens.');
}

// Self-initialize
(async () => {
	try {
		await initExtension();
	} catch (error) {
		await Log("error", 'Failed to initialize Chat Token Counter:', error);
	}
})();
