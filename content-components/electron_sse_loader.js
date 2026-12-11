'use strict';

// Electron builds that ignore the manifest's MAIN world still need to hook fetch early:
// Claude can open the timeline while the document is loading and reuse it for later sends.
const desktopSseWatcherLoaded = new Promise(resolve => {
	const root = document.head || document.documentElement;
	if (!root) {
		resolve(false);
		return;
	}
	const script = document.createElement('script');
	script.src = chrome.runtime.getURL('injections/sse-watcher.js');
	script.onload = () => {
		script.remove();
		resolve(true);
	};
	script.onerror = () => {
		script.remove();
		resolve(false);
	};
	root.appendChild(script);
});

// Count text in the same world that reads it. Leave the early fetch hook off the critical path.
function loadPageTokenizer() {
	const script = document.createElement('script');
	script.src = chrome.runtime.getURL('lib/o200k_base.js');
	script.onload = script.onerror = () => script.remove();
	(document.head || document.documentElement).appendChild(script);
}
if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', loadPageTokenizer, { once: true });
else loadPageTokenizer();

if (window === window.top) {
	chrome.runtime.onMessage.addListener((message, sender) => {
		if (sender.id === chrome.runtime.id && message.type === 'relayFrameStream' &&
			['claudeUsageTrackerDiag', 'claudeUsageTrackerStream'].includes(message.payload?.type)) {
			window.postMessage(message.payload, location.origin);
		}
	});
} else {
	window.addEventListener('message', event => {
		if (event.source === window && event.origin === location.origin &&
			['claudeUsageTrackerDiag', 'claudeUsageTrackerStream'].includes(event.data?.type)) {
			chrome.runtime.sendMessage({ type: 'relayFrameStream', payload: event.data }, () => void chrome.runtime.lastError);
		}
	});
	desktopSseWatcherLoaded.then(() => window.postMessage({ type: 'claudeUsageTrackerPing' }, location.origin));
}
