'use strict';

// Bridges Claude Desktop's main process (alarms, window focus) and the fetch monkeypatch to the background.
async function initElectronReceiver() {
	console.log('Electron receiver initializing...');
	const announceTrace = () => console.log(localStorage.getItem('claude_usage_sse_off') === '1'
		? 'CCU_NETWORK_OFF' : localStorage.getItem('claude_usage_debug_net') === '1' ? 'CCU_NETWORK_DETAIL' : 'CCU_NETWORK_READY');
	announceTrace();
	window.addEventListener('storage', event => {
		if (event.key === 'claude_usage_sse_off') announceTrace();
	});

	// Keep the idle injection as a fallback if Desktop did not run the earlier loader.
	const watcher = 'injections/sse-watcher.js';
	pageDiagnostics.injections[watcher] = 'pending';
	Promise.resolve(typeof desktopSseWatcherLoaded !== 'undefined' && desktopSseWatcherLoaded).then(loaded => {
		if (loaded) {
			pageDiagnostics.injections[watcher] = 'loaded';
			Log(`Injected page script: ${watcher}`);
		} else {
			injectPageScript(watcher);
		}
	});

	// Get monkeypatch patterns for request interception
	const patterns = await browser.runtime.sendMessage({
		type: 'getMonkeypatchPatterns'
	});

	if (patterns) {
		setupRequestInterception(patterns);
	}

	// Alarm events from Node
	window.addEventListener('electronAlarmFired', (event) => {
		chrome.runtime.sendMessage({
			type: 'electron-alarm',
			name: event.detail.name
		});
	});

	window.addEventListener('online', () => {
		browser.runtime.sendMessage({ type: 'usageOnline' }).catch(() => {});
	});

	// Tab activity events from Node
	window.addEventListener('electronTabActivated', (event) => {
		chrome.runtime.sendMessage({
			type: 'electronTabActivated',
			details: event.detail
		});
	});

	window.addEventListener('electronTabDeactivated', (event) => {
		chrome.runtime.sendMessage({
			type: 'electronTabDeactivated',
			details: event.detail
		});
	});

	window.addEventListener('electronTabRemoved', (event) => {
		chrome.runtime.sendMessage({
			type: 'electronTabRemoved',
			details: event.detail
		});
	});

	// Request/Response interception events
	window.addEventListener('interceptedRequest', async (event) => {
		browser.runtime.sendMessage({
			type: 'interceptedRequest',
			details: event.detail
		});
	});

	window.addEventListener('interceptedResponse', async (event) => {
		browser.runtime.sendMessage({
			type: 'interceptedResponse',
			details: event.detail
		});
	});

	// Lets the background re-arm main-process alarms (lost on app restart) and refresh stale usage.
	// That refresh and the update check are network requests, so hold them until claude.ai has
	// finished booting rather than competing with its own startup requests.
	waitForPageSettled().then(() => browser.runtime.sendMessage({ type: 'electronPageReady' })).catch(() => {});

	console.log('Electron receiver initialized');
}

function setupRequestInterception(patterns) {
	// Inject external request interception script with patterns as data attribute
	injectPageScript('injections/webrequest-polyfill.js', { patterns: JSON.stringify(patterns) });
}

// Runs an extension file in the page's own world (where claude.ai's window.fetch lives).
function injectPageScript(file, dataset = {}) {
	const script = document.createElement('script');
	script.src = browser.runtime.getURL(file);
	Object.assign(script.dataset, dataset);
	pageDiagnostics.injections[file] = 'pending';
	script.onload = function () {
		pageDiagnostics.injections[file] = 'loaded';
		Log(`Injected page script: ${file}`);
		this.remove();
	};
	// Without this a blocked injection is silent, and a debug log can't tell "never loaded" apart
	// from "loaded but saw nothing".
	script.onerror = function () {
		pageDiagnostics.injections[file] = 'failed';
		Log('error', `Failed to inject page script: ${file}`);
		this.remove();
	};
	(document.head || document.documentElement).appendChild(script);
}

// Initialize
initElectronReceiver();
