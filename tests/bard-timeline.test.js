// Runs injections/sse-watcher.js against a fake claude.ai page whose fetch answers the new chat
// backend's StreamTimeline RPC with hand-encoded Connect/protobuf frames, and checks that the
// message_limit event comes out in the JSON shape sse_bridge.js already parses.
//
// Field numbers are from anthropic/bard/api/v1alpha/bard_api.proto as bundled by claude.ai on
// 2026-10-12 - see the comment block above pumpTimeline in the watcher.
'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const zlib = require('zlib');

const rootDir = path.join(__dirname, '..');

let passedTests = 0;
function assert(condition, message) {
	if (!condition) {
		console.error(`  ✗ ${message}`);
		process.exit(1);
	}
	console.log(`  ✓ ${message}`);
	passedTests++;
}

// --- minimal protobuf encoder ---
function varint(n) {
	const out = [];
	while (n >= 128) {
		out.push((n % 128) | 128);
		n = Math.floor(n / 128);
	}
	out.push(n);
	return Buffer.from(out);
}
const tag = (field, wire) => varint(field * 8 + wire);
const vField = (field, n) => Buffer.concat([tag(field, 0), varint(n)]);
const lenField = (field, bytes) => Buffer.concat([tag(field, 2), varint(bytes.length), bytes]);
const strField = (field, s) => lenField(field, Buffer.from(s, 'utf8'));
function doubleField(field, x) {
	const b = Buffer.alloc(8);
	b.writeDoubleLE(x);
	return Buffer.concat([tag(field, 1), b]);
}

function limitWindow({ status, seconds, utilization }) {
	const parts = [vField(1, status), lenField(2, Buffer.concat([vField(1, seconds), vField(2, 5)]))];
	if (utilization !== undefined) parts.push(doubleField(3, utilization));
	parts.push(vField(5, 2)); // period - present in real payloads, must be skipped
	return Buffer.concat(parts);
}
function messageLimit(windows, status = 1) {
	return Buffer.concat([
		vField(1, status),
		strField(9, 'five_hour'),
		...Object.entries(windows).map(([key, w]) => lenField(13, Buffer.concat([strField(1, key), lenField(2, limitWindow(w))])))
	]);
}
const timelineResponse = (streamEvent) => lenField(1, streamEvent);
const limitEvent = (ml) => timelineResponse(Buffer.concat([lenField(4, ml), lenField(10, vField(1, 7))]));
const appendEvent = (text) => timelineResponse(lenField(2, strField(3, text)));

function envelope(message, { gzip = false, end = false } = {}) {
	const body = gzip ? zlib.gzipSync(message) : message;
	const head = Buffer.alloc(5);
	head[0] = (gzip ? 0x01 : 0) | (end ? 0x02 : 0);
	head.writeUInt32BE(body.length, 1);
	return Buffer.concat([head, body]);
}

// --- fake page ---
const posted = [];
const listeners = [];
const fetchResponses = [];
const fakeWindow = {
	location: { origin: 'https://claude.ai' },
	postMessage: (data) => posted.push(data),
	addEventListener: (type, fn) => { if (type === 'message') listeners.push(fn); },
	fetch: async () => fetchResponses.shift()
};
const context = vm.createContext({
	redact: require('../lib/redact.js'), window: fakeWindow,
	localStorage: { getItem: () => null },
	Request, URL, Headers, Response, Blob, DecompressionStream, TextDecoder, DataView, Uint8Array,
	Function, Error, Math, Object, Number, String
});
vm.runInContext(fs.readFileSync(path.join(rootDir, 'injections', 'sse-watcher.js'), 'utf8'), context);

function streamResponse(chunks, contentType = 'application/connect+proto') {
	const body = new ReadableStream({
		start(controller) {
			for (const c of chunks) controller.enqueue(new Uint8Array(c));
			controller.close();
		}
	});
	return new Response(body, { status: 200, headers: { 'content-type': contentType } });
}

// Split a byte buffer into uneven chunks so envelopes and varints straddle read boundaries.
function choppy(buffer, sizes) {
	const out = [];
	let i = 0;
	for (let k = 0; i < buffer.length; k++) {
		const n = sizes[k % sizes.length];
		out.push(buffer.subarray(i, i + n));
		i += n;
	}
	return out;
}

const settle = () => new Promise(resolve => setTimeout(resolve, 50));
// Gzip decoding can take longer than settle() on a busy CI runner, so wait for the result itself.
const waitForUsage = async (count) => {
	const deadline = Date.now() + 5000;
	while (posted.filter(m => m.type === 'claudeUsageTrackerStream').length < count && Date.now() < deadline) {
		await new Promise(resolve => setTimeout(resolve, 5));
	}
	await settle(); // leave time for an unexpected extra message to show up
};

(async () => {
	// Synthetic probe: an unrecognised API path is discoverable without exposing its query or body.
	const events = [];
	let onPing;
	const debugWindow = {
		location: fakeWindow.location,
		frames: [],
		addEventListener: (_, fn) => { onPing = fn; },
		postMessage: data => events.push(data),
		fetch: async () => new Response(null, { status: 204 })
	};
	vm.runInNewContext(fs.readFileSync(path.join(rootDir, 'injections', 'sse-watcher.js'), 'utf8'), {
		redact: require('../lib/redact.js'), window: debugWindow, Request, Headers, URL, TextDecoder, localStorage: { getItem: key => key === 'claude_usage_debug_net' ? '1' : null }
	});
	const probe = new Request('https://claude.ai/api/test-send?secret-query', { method: 'POST', body: 'secret-body' });
	await debugWindow.fetch(probe);
	await debugWindow.fetch('/api/test-send?other');
	onPing({ source: debugWindow, origin: debugWindow.location.origin, data: { type: 'claudeUsageTrackerPing' } });
	const paths = events.filter(event => event.stage === 'network');
	assert(paths.length === 1 && paths[0].path === '/api/[redacted]' && paths[0].method === 'POST',
		'startup diagnostics report an unknown API path once for Request and relative URL inputs');
	assert(!JSON.stringify(events).includes('secret-'), 'diagnostics omit query strings and request bodies');

	console.log('\nsse-watcher: bard StreamTimeline (Connect/protobuf)');

	assert(posted.some(m => m.type === 'claudeUsageTrackerDiag' && m.stage === 'installed'), 'watcher announces itself on install');
	const before = posted.length;
	listeners.forEach(fn => fn({ source: fakeWindow, origin: fakeWindow.location.origin, data: { type: 'claudeUsageTrackerPing' } }));
	assert(posted.length === before + 1 && posted.at(-1).stage === 'installed', 'watcher re-announces itself when pinged');

	const stream = Buffer.concat([
		envelope(appendEvent('Hi Sajeer! What can I help you with tonight?')),
		envelope(limitEvent(messageLimit({
			'5h': { status: 1, seconds: 1893456000, utilization: 0.25 },
			'7d': { status: 1, seconds: 1893974400 } // utilization 0 is omitted on the wire
		})), { gzip: true }),
		envelope(appendEvent('more text')),
		envelope(limitEvent(messageLimit({ '5h': { status: 3, seconds: 1893456000, utilization: 0.98 } }, 3))),
		envelope(Buffer.from('{}'), { end: true }),
		envelope(limitEvent(messageLimit({ '5h': { status: 1, seconds: 1, utilization: 0.5 } }))) // after end: ignored
	]);
	fetchResponses.push(streamResponse(choppy(stream, [3, 1, 7, 64, 2])));
	posted.length = 0;

	const pageResponse = await context.window.fetch('/claudeai-rpc/anthropic.bard.api.v1alpha.ConversationService/StreamTimeline', {
		method: 'POST',
		headers: new Headers({ 'x-organization-uuid': 'org-1', 'content-type': 'application/connect+proto' })
	});
	assert(pageResponse.status === 200, 'the page still gets its response');
	const pageBytes = new Uint8Array(await pageResponse.arrayBuffer());
	assert(pageBytes.length === stream.length, 'the page still reads the whole stream, untouched');
	await waitForUsage(2);

	assert(posted.some(m => m.type === 'claudeUsageTrackerDiag' && m.stage === 'timeline' && m.status === 200), 'timeline stream is reported to the debug log');
	const usage = posted.filter(m => m.type === 'claudeUsageTrackerStream');
	assert(usage.length === 2, 'one usage message per message_limit event; content appends and post-trailer frames ignored');

	const [first, second] = usage;
	assert(first.usageOnly === true && first.conversationId === null, 'usage-only: nothing to count toward conversation length');
	assert(first.streamOrgId === 'org-1', 'org comes from the request header');
	assert(first.messageLimit.type === 'within_limit', 'MessageLimit status maps to the JSON type');
	assert(first.messageLimit.windows['5h'].status === 'within_limit', '5h window status');
	assert(first.messageLimit.windows['5h'].resets_at === 1893456000, '5h resets_at is unix seconds');
	assert(Math.abs(first.messageLimit.windows['5h'].utilization - 0.25) < 1e-12, '5h utilization read from the double');
	assert(first.messageLimit.windows['7d'].utilization === 0, 'omitted utilization reads as 0, like claude.ai\'s converter');
	assert(second.messageLimit.windows['5h'].status === 'exceeded_limit', 'exceeded window keeps its status');

	// The JSON shape must be what sse_bridge parses.
	const bridgeContext = vm.createContext({
		window: { location: { origin: 'https://claude.ai' }, addEventListener() {}, postMessage() {} },
		setTimeout: (fn) => fn(), Log: () => {}, CONFIG: { SSE_SAME_WINDOW_TOLERANCE_MS: 60000, ESTIMATION_MULTIPLIER: 1 },
		pageDiagnostics: { watcherCompletions: [], browserCompletions: [], injections: {} },
		getActiveOrgId: () => 'org-1', sendBackgroundMessage: () => Promise.resolve()
	});
	vm.runInContext(fs.readFileSync(path.join(rootDir, 'content-components', 'sse_bridge.js'), 'utf8'), bridgeContext);
	const limits = bridgeContext.parseSseLimits(first.messageLimit);
	assert(limits.session.percentage === 25 && limits.weekly.percentage === 0, 'sse_bridge reads session 25% / weekly 0% from it');
	assert(bridgeContext.parseSseLimits(second.messageLimit).session.percentage === 100, 'sse_bridge shows an exceeded window as 100%');

	console.log('\nsse-watcher: bard StreamTimeline (Connect JSON)');
	posted.length = 0;
	const jsonFrame = envelope(Buffer.from(JSON.stringify({ event: { messageLimit: {
		status: 'MESSAGE_LIMIT_STATUS_WITHIN_LIMIT',
		windows: {
			'5h': { status: 'MESSAGE_LIMIT_STATUS_WITHIN_LIMIT', resetsAt: '2030-01-01T20:00:00Z', utilization: 0.25 },
			'7d': { status: 1, resetsAt: '2030-01-06T20:00:00Z', utilization: 0.01 }
		}
	} } })), { gzip: true });
	let timeline;
	fetchResponses.push(new Response(new ReadableStream({
		start(controller) { timeline = controller; }
	}), { headers: { 'content-type': 'application/connect+json; charset=utf-8' } }));
	const jsonResponse = await context.window.fetch(new Request('https://claude.ai/v1/code/rpc/anthropic.bard.api.v1alpha.ConversationService/StreamTimeline?test=1', {
		headers: { 'x-organization-uuid': 'org-1' }
	}));
	for (const chunk of choppy(jsonFrame, [3, 40, 1])) timeline.enqueue(chunk);
	const pageReader = jsonResponse.body.getReader();
	let readBytes = 0;
	while (readBytes < jsonFrame.length) readBytes += (await pageReader.read()).value.length;
	await waitForUsage(1);
	const jsonUsage = posted.filter(m => m.type === 'claudeUsageTrackerStream');
	assert(jsonUsage.length === 1 && jsonUsage[0].streamOrgId === 'org-1', 'Connect JSON reports usage for the request org before the timeline closes');
	const jsonLimits = bridgeContext.parseSseLimits(jsonUsage[0].messageLimit);
	assert(jsonLimits.session.percentage === 25 && jsonLimits.weekly.percentage === 1, 'Connect JSON updates both usage windows');
	assert(jsonLimits.session.resetsAt === Date.parse('2030-01-01T20:00:00Z'), 'Connect JSON preserves the reset time');
	timeline.close();
	assert((await pageReader.read()).done, 'the app can finish reading the same timeline');

	console.log('\nsse-watcher: other requests');
	posted.length = 0;
	fetchResponses.push(new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } }));
	await context.window.fetch('/claudeai-rpc/anthropic.bard.api.v1alpha.ConversationService/PerformAction', { method: 'POST' });
	fetchResponses.push(streamResponse([Buffer.from('not a connect stream at all, just bytes')], 'text/plain'));
	await context.window.fetch('/api/organizations/o/chat_conversations/c?tree=True');
	await settle();
	assert(posted.every(m => m.stage === 'network'), 'non-stream requests only produce metadata');

	fetchResponses.push(streamResponse([Buffer.from([0x00, 0xff, 0xff, 0xff, 0xff, 1, 2, 3])]));
	await context.window.fetch('/claudeai-rpc/anthropic.bard.api.v1alpha.ConversationService/StreamTimeline', { method: 'POST' });
	await settle();
	assert(!posted.some(m => m.type === 'claudeUsageTrackerStream'), 'an implausible frame length stops the watch instead of misreading');

	console.log(`\nAll ${passedTests} bard timeline tests passed.`);
})().catch(error => {
	console.error(error);
	process.exit(1);
});
