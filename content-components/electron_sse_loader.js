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
