/**
 * Claude Count Usage - completion-stream usage parsing (content-components/sse_bridge.js)
 *
 * On the free plan /usage reports nothing, so the `message_limit` event of the completion stream is
 * the only usage the extension ever sees. If its shape drifts, free accounts silently fall back to
 * "Starts with your next message" on both bars. This pins the shape with synthetic readings
 * (tests/fixtures/free-plan-message-limit.json) and walks it through the same path the page uses:
 * postMessage from injections/sse-watcher.js -> sse_bridge listener -> UI listeners + background.
 */

'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');

const rootDir = path.join(__dirname, '..');
const fixture = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'free-plan-message-limit.json'), 'utf8'));

let passedTests = 0;
function assert(condition, message) {
	if (!condition) {
		console.error(`  ✗ ${message}`);
		process.exit(1);
	}
	console.log(`  ✓ ${message}`);
	passedTests++;
}

// Minimal content-script world: sse_bridge.js registers one window 'message' listener at load.
const windowListeners = [];
const backgroundMessages = [];
const fakeWindow = {
	location: { origin: 'https://claude.ai' },
	addEventListener: (type, fn) => { if (type === 'message') windowListeners.push(fn); },
	postMessage: () => {}
};
// Stands in for the browser's resource timing, so the test can deliver entries the way Chromium does.
let performanceCallback = null;
class FakePerformanceObserver {
	constructor(callback) { performanceCallback = callback; }
	observe() {}
}
const pageDiagnostics = {
	injections: {}, watcherInstalledAt: null, watcherWrappedNativeFetch: null,
	watcherCompletions: [], streamsReceived: 0, streamsWithUsage: 0, browserCompletions: []
};
const context = vm.createContext({ redact: require('../lib/redact.js'),
	window: fakeWindow,
	PerformanceObserver: FakePerformanceObserver,
	pageDiagnostics,
	console,
	setTimeout: (fn) => fn(),
	Log: () => {},
	CONFIG: { SSE_SAME_WINDOW_TOLERANCE_MS: 60 * 1000, ESTIMATION_MULTIPLIER: 1 },
	GPTTokenizer_o200k_base: { countTokens: (text) => text.length },
	getActiveOrgId: () => 'org-1',
	sendBackgroundMessage: (message) => { backgroundMessages.push(message); return Promise.resolve(); }
});
vm.runInContext(fs.readFileSync(path.join(rootDir, 'content-components', 'sse_bridge.js'), 'utf8'), context);

console.log('\nsse_bridge: free-plan message_limit (synthetic)');

const limits = context.parseSseLimits(fixture.message_limit);
assert(limits !== null, 'parseSseLimits finds usage in the synthetic payload');
assert(limits.session.percentage === 25, '5h utilization 0.25 -> session 25%');
assert(limits.session.resetsAt === 1893456000 * 1000, '5h resets_at seconds -> epoch ms');
assert(limits.weekly.percentage === 0, '7d utilization 0 -> weekly 0% (zero is a value, not missing)');
assert(limits.weekly.resetsAt === 1893974400 * 1000, '7d resets_at seconds -> epoch ms');

const exceeded = context.parseSseWindow({ status: 'exceeded_limit', resets_at: 1893456000, utilization: 0.98 });
assert(exceeded.percentage === 100, 'exceeded_limit reads as 100% even though utilization stops at 0.98');
assert(context.parseSseLimits({ windows: {} }) === null, 'payload without 5h/7d windows reports nothing');

console.log('\nsse_bridge: page message -> UI listeners and background');

const uiUpdates = [];
context.onSsePartialUsage((update) => uiUpdates.push(update));
for (const invalid of [
	{ origin: 'https://example.invalid', source: fakeWindow, data: { type: 'claudeUsageTrackerStream' } },
	{ origin: fakeWindow.location.origin, source: fakeWindow, data: { type: 'other' } },
	{ origin: fakeWindow.location.origin, source: {}, data: { type: 'claudeUsageTrackerStream' } },
	{ origin: fakeWindow.location.origin, source: fakeWindow, data: { type: 'claudeUsageTrackerStream', rawAssistantTokens: '9' } }
]) windowListeners[0](invalid);
assert(!pageDiagnostics.streamsReceived && !backgroundMessages.length && !uiUpdates.length, 'invalid origin, source, type and token counts are ignored');
assert(windowListeners.length === 1, 'sse_bridge listens for the watcher\'s postMessage');

windowListeners[0]({
	source: fakeWindow,
	origin: 'https://claude.ai',
	data: {
		type: 'claudeUsageTrackerStream',
		streamOrgId: 'org-1',
		conversationId: 'conv-1',
		isRetry: false,
		messageLimit: fixture.message_limit,
		rawAssistantTokens: 9,
		sawNonTextBlock: false,
		assistantUuid: 'a-1',
		parentUuid: 'h-1',
		model: 'claude-sonnet-5-5'
	}
});

assert(uiUpdates.length === 1, 'UI listeners receive one update per completion');
assert(uiUpdates[0].session.percentage === 25 && uiUpdates[0].weekly.percentage === 0, 'UI update carries session 25% and weekly 0%');
assert(backgroundMessages.length === 1 && backgroundMessages[0].type === 'reportStreamCompletion', 'background gets reportStreamCompletion');
assert(backgroundMessages[0].sseLimits.session.percentage === 25, 'background snapshot carries the session window (free-plan fallback source)');
assert(backgroundMessages[0].sseLimits.weekly.percentage === 0, 'background snapshot carries the weekly window');

windowListeners[0]({
	source: fakeWindow,
	origin: 'https://claude.ai',
	data: { type: 'claudeUsageTrackerStream', streamOrgId: 'org-2', messageLimit: fixture.message_limit, assistantText: '' }
});
assert(uiUpdates.length === 1, 'a stream from another org is ignored');

console.log('\nsse_bridge: diagnostics for the debug log header');

assert(pageDiagnostics.streamsReceived === 2 && pageDiagnostics.streamsWithUsage === 2, 'every stream is counted, including one from another org');

windowListeners[0]({ source: fakeWindow, origin: 'https://claude.ai', data: { type: 'claudeUsageTrackerDiag', stage: 'installed', nativeFetch: true } });
assert(pageDiagnostics.watcherInstalledAt !== null && pageDiagnostics.watcherWrappedNativeFetch === true, 'watcher install is recorded with its fetch kind');

windowListeners[0]({ source: fakeWindow, origin: 'https://claude.ai', data: { type: 'claudeUsageTrackerDiag', stage: 'completion', status: 200, contentType: 'text/event-stream' } });
assert(pageDiagnostics.watcherCompletions.join() === 'completion 200 text/event-stream', 'completion seen by the watcher is recorded');
assert(uiUpdates.length === 1 && backgroundMessages.length === 1, 'diagnostic messages never reach the usage path');

assert(typeof performanceCallback === 'function', 'sse_bridge observes resource timing');
performanceCallback({ getEntries: () => [
	{ name: 'https://claude.ai/api/organizations/o/chat_conversations/c/completion', initiatorType: 'fetch', responseStatus: 200 },
	{ name: 'https://claude.ai/api/organizations/o/chat_conversations/c?tree=True', initiatorType: 'fetch', responseStatus: 200 },
	{ name: 'https://claude.ai/api/organizations/o/chat_conversations/c/retry_completion?x=1', initiatorType: 'xmlhttprequest' },
	{ name: 'https://claude.ai/claudeai-rpc/anthropic.bard.api.v1alpha.ConversationService/PerformAction', initiatorType: 'fetch', responseStatus: 204 }
] });
assert(pageDiagnostics.browserCompletions.join('; ') === 'fetch 200; xmlhttprequest; fetch 204', 'browser-recorded legacy and Bard sends are counted with how they were made');

// Exercise the main-process shaper through both request listeners, then through the real
// content bridge and Settings button. No network, account, debug flag or clipboard needed.
(async () => {
	const runtime = fs.readFileSync(path.join(rootDir, 'wrapper-runtime.js'), 'utf8');
	const hooks = {};
	const sess = { webRequest: {
		onBeforeRequest: (_, fn) => { hooks.before = fn; },
		onCompleted: (_, fn) => { hooks.completed = fn; }
	} };
	const wc = { session: sess, getURL: () => 'https://claude.ai/chat/c', isDestroyed: () => false };
	const native = vm.createContext({ redact: require("../lib/redact.js"), URL, sess, wc, setTimeout, webContents: { getAllWebContents: () => [wc] },
		isClaudeUrl: url => url.startsWith('https://claude.ai/') });
	vm.runInContext(runtime.slice(runtime.indexOf('function serializeForScript'), runtime.indexOf('// Register before navigation')) +
		'\nnetworkView(wc).detailed = true; registerNetworkTrace(sess)', native);
	const request = { id: 42, method: 'POST', resourceType: 'xhr', url: 'https://claude.ai/api/new-send?secret-query',
		initiator: 'https://claude.ai/path?secret-ref', uploadData: ['secret-body'], timestamp: 100,
		frame: { parent: {}, routingId: 3 }, webContents: wc, webContentsId: 7 };
	let allowed = false;
	hooks.before(request, result => { allowed = !result.cancel; });
	hooks.completed({ ...request, timestamp: 120, statusCode: 200, responseHeaders: {
		'Set-Cookie': ['secret-cookie'], 'Content-Type': ['text/event-stream; secret-param']
	} });
	const batch = vm.runInContext('({ firstApi: networkView(wc).firstApi, events: networkView(wc).pending })', native);
	assert(allowed && batch.events.length === 2 && batch.firstApi === 100, 'main observer allows the original request and captures both stages');
	assert(!JSON.stringify(batch).includes('secret') && batch.events[1].initiator === 'https://claude.ai', 'main trace strips query, body, cookies and header parameters');
	context.localStorage = { getItem: key => key === 'claude_usage_debug_net' ? '1' : null };
	context.batch = batch;
	vm.runInContext('networkTrace.watcherAt = 110; receiveMainNetwork(batch)', context);
	assert(backgroundMessages.at(-1).type === 'refreshUsageData', 'an iframe POST to a new send path refreshes immediately without reading its body');
	let copied;
	context.navigator = { clipboard: { writeText: async text => { copied = text; } } };
	context.document = { addEventListener() {} };
	context.localize = key => key;
	const buttons = new Map();
	context.stubElement = () => ({ appendChild() {}, setAttribute() {}, addEventListener() {}, style: {} });
	context.stubButton = (name, _, handler) => { buttons.set(name, handler); return context.stubElement(); };
	vm.runInContext(fs.readFileSync(path.join(rootDir, 'content-components', 'settings_card.js'), 'utf8') +
		'\nObject.assign(settingsCard, {createButton: stubButton, el: stubElement, createRow: stubElement}); settingsCard.elements = settingsCard.createDebugRows().elements', context);
	await buttons.get('Copy network diagnostics')();
	assert(copied.includes('Watcher timing: after | watcher=110 firstAPI=100') &&
		copied.includes('main completed POST /api/[redacted] | context=iframe') &&
		copied.includes('status=200 type=text/event-stream send=stream candidate') && !copied.includes('secret'),
		'the dedicated button copies safe timing and request evidence when enabled');
	const previous = backgroundMessages.length;
	context.localStorage.getItem = () => '1';
	vm.runInContext('receiveMainNetwork(batch)', context);
	assert(backgroundMessages.length === previous, 'the kill switch suppresses the main-process refresh signal');
	vm.runInContext('for (let i = 0; i < 205; i++) recordNetworkEvent({at:i})', context);
	assert(vm.runInContext('networkTrace.events.length === 200 && networkTrace.events[0].at === 5', context),
		'the bounded trace retains only the latest 200 events');
	console.log(`\nAll ${passedTests} SSE stream tests passed.`);
})().catch(error => { console.error(error); process.exitCode = 1; });
