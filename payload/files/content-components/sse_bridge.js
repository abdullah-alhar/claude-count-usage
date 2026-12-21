/* global Log, CONFIG, getActiveOrgId, sendBackgroundMessage */
'use strict';

// Consumes the single `claudeUsageTrackerStream` message that injections/usage-sse-watcher.js
// emits per completion, and splits it two ways:
//
//   * session usage -> straight to the UI actors in this same page, which overwrite that one
//     field on the usage data they already hold. No background hop, so the bars move with zero
//     added latency even if the service worker is asleep.
//   * the reply's token count -> to the background, which owns the cached ConversationData and
//     turns it into a provisional length/cost estimate (see reportStreamCompletion in
//     background.js). The background answers on the normal updateConversationData channel.
//
// The watcher counts locally and passes only a number across the page boundary.
//
// Plain callback registry rather than a DOM CustomEvent: every subscriber is a content script
// sharing this scope, so there is no reason to route through the page's window (which would also
// let page scripts listen in) or to worry about how detail objects cross worlds in Firefox.
// This file loads before the UI actors, so the registry exists by the time they subscribe.
const ssePartialUsageListeners = [];

function onSsePartialUsage(listener) {
	ssePartialUsageListeners.push(listener);
}

// The `windows` map in the stream is NOT shaped like the /usage endpoint's `limits` array:
// utilization is a 0-1 fraction rather than a 0-100 percent, and resets_at is unix seconds rather
// than an ISO string. ADAPT HERE if that changes.
//
// Full message_limit payload, as observed 2026-08-20 on a within-limit response (see
// injections/usage-sse-watcher.js for the surrounding stream):
//   type, overageStatus          "within_limit"; other states not captured
//   resetsAt, remaining, perModelLimit   all null while within limit
//   representativeClaim          "five_hour" - names the limit `resolved` describes
//   overageResetsAt, overageInUse
//   windows                      { "5h", "7d", "7d_oi", "overage" }, each
//                                { status, resets_at (unix seconds), utilization (0-1) }
//   resolved                     { status, limit, spend, disabled_reason, notice }
//
// `resolved.limit` is the single limit the server considers representative, and unlike `windows`
// it IS shaped like a /usage `limits[]` entry: { kind, group, percent (0-100 integer), severity,
// resets_at (ISO string), scope, is_active }. Tempting, but it only ever describes one limit, so
// it cannot stand in for the /usage fetch. (`spend` was null here even with extra usage enabled.)
//
// utilization is rounded to 2 decimals - whole-percent granularity, matching /usage's integer
// percent. Neither side is more precise than the other; they just round independently.
//
function parseSseWindow(win) {
	if (!win || !Number.isFinite(win.utilization) || !Number.isFinite(win.resets_at) || win.resets_at <= 0) return null;

	// A window that has actually bound still reports a fraction below one - observed 0.98 alongside
	// status "exceeded_limit" and surpassed_threshold 1.0 (see injections/usage-sse-watcher.js).
	// So the number cannot be trusted to reach the cap on its own, and "98%" beside a composer that
	// refuses to send reads as the extension being wrong. Let status win.
	const exceeded = win.status === 'exceeded_limit';

	return {
		percentage: exceeded ? 100 : Math.round(win.utilization * 100),
		resetsAt: win.resets_at * 1000
	};
}

// The live in-page update takes the 5h window only. `7d` moves by a fraction of a percent per
// message, so refreshing it a second early buys nothing.
function parseSseSessionLimit(messageLimit) {
	return parseSseWindow(messageLimit?.windows?.['5h']);
}

// Everything the stream reports that maps cleanly onto a /usage limit key, for the background to
// persist. This exists for ONE case: the free plan, where /usage answers with every field null and
// an empty `limits` array, leaving the stream as the only place usage is ever reported. On every
// other tier the stored copy is written and never read - see applySseUsageFallback in
// bg-components/claude-api.js, which is gated to claude_free.
//
// `7d_oi` is still left alone: it looks like the weekly scoped to whichever model served the
// request - which model that is differs per account, and the stream never says - and its value
// disagreed with /usage's weekly_scoped by a point when checked (0.1 against percent 11). It does
// not appear in free-plan payloads at all. `overage` is extra-usage spend, which a free account
// cannot have (canUseExtraUsage excludes claude_free), so it has no fallback to feed.
function parseSseLimits(messageLimit) {
	const session = parseSseWindow(messageLimit?.windows?.['5h']);
	const weekly = parseSseWindow(messageLimit?.windows?.['7d']);
	if (!session && !weekly) return null;
	return { session, weekly };
}

// Session usage only ever rises within a window, so a lower number from the stream is noise: both
// sides quantise a fractional utilization to whole percent independently, and the stream's figure
// is taken a moment before the accounting settles, so they can disagree by one. Observed live as
// 37% -> 36% -> 37%, the bar ticking backwards for the ~3s until the full fetch corrected it.
// A genuine reset does drop the number, and that always comes with a new reset timestamp.
//
// This guards the in-page update only. mergeSseWindow in bg-components/claude-api.js applies the
// same rule to the snapshot the background persists, sharing the tolerance through CONFIG.
//
// CONFIG is safe to read here: both subscribers gate handleSsePartialUsage on uiReady, which their
// init() only sets after blocking on `while (!CONFIG)`.
function shouldApplySseSession(current, incoming) {
	if (!current) return true;
	const sameWindow = Math.abs((current.resetsAt || 0) - incoming.resetsAt) < CONFIG.SSE_SAME_WINDOW_TOLERANCE_MS;
	return !sameWindow || incoming.percentage > current.percentage;
}

// Resource timing records every request the page makes, whichever fetch (or XHR) made it, so it
// tells "the message was never sent from this page" apart from "it was sent past our fetch wrapper".
// Entries land when the response finishes, i.e. after the reply has streamed.
// Both the old send (/completion, /completion2) and the new backend's (ConversationService/PerformAction).
const COMPLETION_PATH_RE = /\/chat_conversations\/[^/?]+\/(retry_)?completion2?(\?|$)|[/.]ConversationService\/PerformAction(\?|$)/;

function watchCompletionRequests() {
	try {
		new PerformanceObserver((list) => {
			for (const entry of list.getEntries()) {
				if (!COMPLETION_PATH_RE.test(entry.name)) continue;
				const how = `${entry.initiatorType}${entry.responseStatus ? ' ' + entry.responseStatus : ''}`;
				pageDiagnostics.browserCompletions.push(how);
				Log(`Browser recorded a completion request (${how})`);
			}
		}).observe({ type: 'resource', buffered: true });
	} catch (error) {
		Log('warn', 'Resource timing unavailable:', error);
	}
}

// Only metadata goes in this in-memory buffer. The clipboard never includes the general debug log.
const networkTrace = {
	events: [], firstApi: null, watcherAt: null, lastSendAt: null, intentAt: null,
	starts: new Map()
};

function recordNetworkEvent(event) {
	if (localStorage.getItem('claude_usage_debug_net') !== '1') return;
	networkTrace.events.push(Object.fromEntries(Object.entries(event).map(([key, value]) => [key, redact(value)])));
	if (networkTrace.events.length > 200) networkTrace.events.shift();
}

function networkDiagnosticsText() {
	const { firstApi, watcherAt, events } = networkTrace;
	let order = 'unknown';
	if (firstApi != null && watcherAt != null) {
		order = watcherAt === firstApi ? 'same millisecond' : watcherAt < firstApi ? 'before' : 'after';
	}
	return [`Watcher timing: ${order} | watcher=${watcherAt ?? '?'} firstAPI=${firstApi ?? '?'} (epoch ms)`,
		`Page streams received: ${pageDiagnostics.streamsReceived} (with usage: ${pageDiagnostics.streamsWithUsage})`,
		...events.slice().sort((a, b) => a.at - b.at).map(e =>
			`${e.at} ${e.source} ${e.stage} ${e.method} ${e.path} | context=${e.context} resource=${e.resourceType || '-'} initiator=${e.initiator || '-'} contents=${e.contents ?? '-'} frame=${e.frame ?? '-'} worker=${e.worker ?? '-'} id=${e.id ?? '-'} status=${e.status ?? '-'} type=${e.contentType || '-'} send=${e.send || '-'}`)
	].join('\n');
}

function receiveMainNetwork(batch) {
	if (localStorage.getItem('claude_usage_sse_off') === '1') return;
	if (Number.isFinite(batch.firstApi)) networkTrace.firstApi = batch.firstApi;
	let refresh = false;
	for (const raw of (Array.isArray(batch.events) ? batch.events.slice(-200) : [])) {
		if (!raw || !Number.isFinite(raw.at) || typeof raw.method !== 'string' || typeof raw.path !== 'string' ||
			(raw.status != null && !Number.isFinite(raw.status)) || !['before', 'completed'].includes(raw.stage)) continue;
		// Pick fields individually: never stringify incoming messages, requests or headers.
		const e = { at: raw.at, source: 'main', stage: raw.stage, method: raw.method,
			path: String(raw.path).split(/[?#]/)[0], context: raw.context, id: raw.id,
			resourceType: raw.resourceType, initiator: raw.initiator, contents: raw.contents,
			frame: raw.frame, worker: raw.worker, status: raw.status, contentType: raw.contentType };
		if (e.method === 'POST' && e.stage === 'before') {
			networkTrace.starts.set(e.id, e.at);
			if (networkTrace.starts.size > 200) networkTrace.starts.delete(networkTrace.starts.keys().next().value);
		}
		if (e.method === 'POST' && e.stage === 'completed') {
			const started = networkTrace.starts.get(e.id);
			networkTrace.starts.delete(e.id);
			if (e.status >= 200 && e.status < 300) {
				if (COMPLETION_PATH_RE.test(e.path)) e.send = 'known endpoint';
				else if (e.contentType === 'text/event-stream') e.send = 'stream candidate';
				else if (networkTrace.intentAt && started >= networkTrace.intentAt && started - networkTrace.intentAt < 3000) e.send = 'composer candidate';
				// A new JSON/RPC endpoint may be indistinguishable from any other POST.
				// Recheck usage conservatively without declaring an unrelated request a send.
				if (e.send) networkTrace.lastSendAt = started ?? e.at;
				refresh = true;
			}
		}
		recordNetworkEvent(e);
	}
	if (refresh) refreshAfterNetworkPost();
}

// Collapse a burst into one in-flight read and at most one trailing read.
let networkRefreshPending = false;
let networkRefreshAgain = false;
async function refreshAfterNetworkPost() {
	if (networkRefreshPending) {
		networkRefreshAgain = true;
		return;
	}
	networkRefreshPending = true;
	try {
		do {
			networkRefreshAgain = false;
			await sendBackgroundMessage({ type: 'refreshUsageData' });
		} while (networkRefreshAgain);
	} catch {} finally { networkRefreshPending = false; }
}

function initSseBridge() {
	watchCompletionRequests();
	// Capture only the gesture time. Never read the composer's value.
	const markIntent = event => {
		if (event.isTrusted && event.target?.closest?.('form')?.querySelector('[contenteditable="true"], textarea')) {
			networkTrace.intentAt = Date.now();
		}
	};
	window.addEventListener('submit', markIntent, true);
	window.addEventListener('keydown', event => {
		if (event.key === 'Enter' && !event.shiftKey && !event.isComposing &&
			event.isTrusted && event.target?.closest?.('[contenteditable="true"],textarea')) networkTrace.intentAt = Date.now();
	}, true);
	window.addEventListener('click', event => {
		if (event.target?.closest?.('button[type="submit"],button[aria-label^="Send"]')) markIntent(event);
	}, true);
	// The watcher may have started before this listener existed (see its ping handler).
	setTimeout(() => window.postMessage({ type: 'claudeUsageTrackerPing' }, window.location.origin), 0);
	window.addEventListener('message', (event) => {
		if (event.origin !== window.location.origin) return;
		if (event.source !== window) return;
		if (event.data?.type === 'ccuMainNetwork' && event.source === window) {
			receiveMainNetwork(event.data);
			return;
		}
		if (event.data?.type === 'claudeUsageTrackerDiag') {
			const { stage, status, contentType, nativeFetch } = event.data;
			if (stage === 'installed' && event.source === window && event.data.context !== 'iframe') {
				if (Number.isFinite(event.data.at)) networkTrace.watcherAt = event.data.at;
				pageDiagnostics.watcherInstalledAt = new Date().toLocaleTimeString();
				pageDiagnostics.watcherWrappedNativeFetch = typeof nativeFetch === 'boolean' ? nativeFetch : null;
				Log(`SSE watcher: installed (wrapped native fetch: ${nativeFetch})`);
			} else if (stage === 'network' && localStorage.getItem('claude_usage_sse_off') !== '1') {
				const { transport, method, path } = event.data;
				recordNetworkEvent({ at: event.data.at, source: 'renderer', stage: transport, method,
					path: String(path).split(/[?#]/)[0], context: event.data.context, contentType });
				if (localStorage.getItem('claude_usage_debug_net') === '1') Log(`SSE watcher: ${event.data.context} ${transport} ${method} ${path} ${contentType || ''}`);
			} else if (stage === 'context' && localStorage.getItem('claude_usage_debug_net') === '1') {
				Log(`SSE watcher: installed via ${event.data.source} at ${event.data.installedState}; frames=${event.data.frames} Worker=${event.data.worker} SharedWorker=${event.data.sharedWorker}`);
			} else if (stage === 'completion' || stage === 'timeline') {
				pageDiagnostics.watcherCompletions.push(`${stage} ${Number(status) || 0} ${redact(contentType) || 'no content type'}`);
				Log(`SSE watcher: ${stage} response ${status} (${contentType || 'no content type'})`);
			}
			return;
		}
		if (event.data?.type !== 'claudeUsageTrackerStream') return;
		const data = event.data;
		if (['streamOrgId', 'conversationId', 'assistantUuid', 'parentUuid'].some(key =>
			data[key] != null && typeof data[key] !== 'string')) return;
		if (['usageOnly', 'isRetry', 'replyCompleted', 'rejected', 'sawNonTextBlock'].some(key =>
			data[key] != null && typeof data[key] !== 'boolean')) return;
		if (data.rawAssistantTokens != null && (!Number.isSafeInteger(data.rawAssistantTokens) || data.rawAssistantTokens < 0)) return;
		pageDiagnostics.streamsReceived++;
		if (event.data.messageLimit?.windows) pageDiagnostics.streamsWithUsage++;

		Log('SSE stream received:', event.data.usageOnly ? 'timeline usage' : event.data.rejected ? 'rejected send' : 'reply',
			'| usage in stream:', event.data.messageLimit?.windows ? Object.keys(event.data.messageLimit.windows).join(',') : 'none');

		// The stream came from this tab, so it is this tab's org unless the user switched orgs
		// mid-generation. Cheap to rule out.
		const myOrgId = getActiveOrgId();
		if (event.data.streamOrgId && myOrgId && event.data.streamOrgId !== myOrgId) return;

		const session = parseSseSessionLimit(event.data.messageLimit);
		const weekly = parseSseWindow(event.data.messageLimit?.windows?.['7d']);
		if (session || weekly || event.data.replyCompleted) {
			Log('SSE usage:', 'session', session ? session.percentage + '%' : '-', 'weekly', weekly ? weekly.percentage + '%' : '-');
			for (const listener of ssePartialUsageListeners) {
				try {
					listener({ session, weekly, replyCompleted: event.data.replyCompleted === true });
				} catch (error) {
					Log('warn', 'SSE partial usage listener failed:', error);
				}
			}
		}

		// Deferred a tick: the page is mid-repaint as the stream closes, and there is most of a
		// second of budget before the authoritative pass lands, so there is no reason to compete.
		setTimeout(() => reportStreamToBackground(event.data), 0);
	});
}

function reportStreamToBackground(data) {
	// Two independent payloads ride this one hop. The usage snapshot needs neither a conversation
	// nor CONFIG, and on the free plan it is the only usage the background will ever see, so it must
	// not be lost to the token count's preconditions - hence those guards moved inside.
	const sseLimits = parseSseLimits(data.messageLimit);

	// CONFIG arrives asynchronously at boot; without it the multiplier is unknown, and a count that
	// silently omits it would read ~17% low. With no conversation there is nothing to attach an
	// estimate to either. A refused send is skipped outright: it generated no reply and created no
	// message, so pricing its empty text would add the prompt to a conversation that never grew.
	const rawCount = data.rawAssistantTokens;
	const tokens = !data.rejected && data.conversationId && CONFIG && Number.isSafeInteger(rawCount) && rawCount >= 0
		? Math.round(rawCount * CONFIG.ESTIMATION_MULTIPLIER) : null;
	if (!sseLimits && tokens === null) return;

	sendBackgroundMessage({
		type: 'reportStreamCompletion',
		conversationId: data.conversationId,
		isRetry: !!data.isRetry,
		sseLimits,
		// null rather than 0, so the handler can tell "no reply to price" from "an empty reply".
		assistantTokens: tokens,
		unreliable: !!data.sawNonTextBlock,
		assistantUuid: data.assistantUuid || null,
		parentUuid: data.parentUuid || null
	}).catch(error => Log('warn', 'Failed to report stream completion:', error));
}

initSseBridge();
