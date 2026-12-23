'use strict';

// Single source of truth for v2 usage severity and alert thresholds.
// Legacy getSeverityColor() in content_utils.js remains untouched because it reads CONFIG and returns hex.
const SEVERITY_THRESHOLDS = { warning: 70, critical: 90 };

function getSeverity(pct) {
	if (pct == null || typeof pct === 'boolean') return 'normal';
	const n = Number(pct);
	if (!Number.isFinite(n)) return 'normal';
	if (n >= SEVERITY_THRESHOLDS.critical) return 'critical';
	if (n >= SEVERITY_THRESHOLDS.warning) return 'warning';
	return 'normal';
}

function getUsageWarning(meter, label) {
	if (!meter?.visible) return null;
	const level = getSeverity(meter.percent);
	if (level === 'normal') return null;
	const threshold = SEVERITY_THRESHOLDS[level];
	return `${label} usage reached ${threshold}%`;
}

function formatUsageWarnings(meters, warnEnabled) {
	if (!warnEnabled) return '';
	return meters.flatMap((meter, i) => {
		const msg = getUsageWarning(meter, i ? 'Weekly' : 'Session');
		return msg ? [msg] : [];
	}).join(' · ');
}

// Static handoff markup only. Account data is assigned through DOM properties.
const CounterView = (() => {
	const refresh = `<button class="ib" aria-label="Refresh"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M21 12a9 9 0 1 1-3-6.7L21 8"></path><path d="M21 3v5h-5"></path></svg></button>`;
	const gear = `<button class="ib" aria-label="Settings"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><circle cx="12" cy="12" r="3"></circle><path d="M9.5 2h5l.6 2.7 2.1 1.2 2.6-.8 2.5 4.3-2 1.9v2.4l2 1.9-2.5 4.3-2.6-.8-2.1 1.2-.6 2.2h-5l-.6-2.2-2.1-1.2-2.6.8-2.5-4.3 2-1.9v-2.4l-2-1.9 2.5-4.3 2.6.8 2.1-1.2z"></path></svg></button>`;
	const chevron = `<button class="ib" aria-label="Expand details" aria-expanded="false"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M6 9l6 6 6-6"></path></svg></button>`;
	const sidebar = `<div class="card"><div style="display:flex;align-items:center;justify-content:space-between"><div style="display:flex;gap:8px;align-items:center"><span style="font-size:13px;font-weight:600">Usage</span><span class="pk"><b></b>PEAK</span></div><div style="display:flex">${refresh}${gear}${chevron}</div></div><div class="row"><span>Session</span><div class="bar"><i data-meter="session" data-severity="normal" style="width:0%"></i></div><b data-meter="session" data-severity="normal" style="text-align:right">0%</b><span class="mono">—</span></div><div class="row"><span>Weekly</span><div class="bar"><i data-meter="weekly" data-severity="normal" style="width:0%"></i></div><b data-meter="weekly" data-severity="normal" style="text-align:right">0%</b><span class="mono">—</span></div></div>`;
	const composer = `<div style="display:flex;align-items:center;gap:14px;height:44px;padding:0 8px 0 14px;background:#1A1A1E;border:1px solid #2C2C32;border-radius:12px;width:680px;box-sizing:border-box">
<span class="pk"><b></b>PEAK</span>
<span style="font-size:12px">Session</span><div class="bar" style="width:90px"><i data-meter="session" data-severity="normal" style="width:0%"></i></div><b data-meter="session" data-severity="normal" style="font-size:12px">0%</b><span class="mono">—</span>
<span style="width:1px;height:18px;background:#2C2C32"></span>
<span style="font-size:12px">Weekly</span><div class="bar" style="width:90px"><i data-meter="weekly" data-severity="normal" style="width:0%"></i></div><b data-meter="weekly" data-severity="normal" style="font-size:12px">0%</b><span class="mono">—</span>
<span style="flex:1"></span>${refresh}${gear}</div>`;
	const header = `<div style="display:inline-flex;align-items:center;gap:10px;height:40px;padding:0 6px 0 14px;background:#1A1A1E;border:1px solid #2C2C32;border-radius:20px">
<span class="pk"><b></b>PEAK</span><b data-meter="session" data-severity="normal" style="font-size:13px">0%</b><span class="mono">—</span><span style="color:#3A3A42">|</span><b data-meter="weekly" data-severity="normal" style="font-size:13px">0%</b><span class="mono">—</span>
${gear}</div>`;
	const details = `<div style="border-top:1px solid #2C2C32;padding-top:10px;display:grid;grid-template-columns:1fr 1fr;gap:10px">
<div><div class="sec">SESSION RESETS</div><div style="font-size:13px;margin-top:3px">—</div></div>
<div><div class="sec">WEEKLY RESETS</div><div style="font-size:13px;margin-top:3px">—</div></div></div>
<div style="background:#221A16;border:1px solid #4A2E22;border-radius:10px;padding:9px 11px;font-size:12px;line-height:1.4;color:#F2D6CA">Peak hours: your session drains faster right now.</div>
<div style="display:flex;justify-content:space-between;font-size:11px;color:#8E8E98"><span>—</span><span>—</span></div>`;
	const settings = `<div class="w" style="width:400px;height:640px;padding:20px">
<div style="height:100%;background:#16161A;border:1px solid #2C2C32;border-radius:18px;display:flex;flex-direction:column;overflow:hidden">
<div style="display:flex;justify-content:space-between;align-items:center;padding:16px 18px 8px"><div><div style="font-size:16px;font-weight:600">Usage settings</div><div style="font-size:11px;color:#8E8E98;margin-top:2px">v2.0.1 · up to date</div></div><button class="ib" aria-label="Close" style="background:#24242A"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"></path></svg></button></div>
<div style="padding:8px 18px;display:flex;flex-direction:column;gap:16px;flex:1">
<div><div class="sec" style="margin-bottom:8px">PLACEMENT (APPLIES INSTANTLY)</div><div class="seg"><button>Header</button><button aria-pressed="true">Sidebar</button><button>Composer</button></div></div>
<div><div class="sec" style="margin-bottom:8px">SHOW</div><div style="background:#1E1E23;border-radius:12px">
<div class="li"><span>Session (5h)</span><button role="switch" aria-checked="true" class="sw" aria-label="Session"><span></span></button></div><div class="li"><span>Weekly</span><button role="switch" aria-checked="true" class="sw" aria-label="Weekly"><span></span></button></div><div class="li"><span>PEAK badge</span><button role="switch" aria-checked="true" class="sw" aria-label="Peak"><span></span></button></div><div class="li" style="border:none"><span>Extra usage</span><button role="switch" aria-checked="false" class="sw off" aria-label="Extra"><span></span></button></div></div></div>
<div><div class="sec" style="margin-bottom:8px">ALERTS</div><div style="background:#1E1E23;border-radius:12px">
<div class="li"><span>Warn at ${SEVERITY_THRESHOLDS.warning}% and ${SEVERITY_THRESHOLDS.critical}%</span><button role="switch" aria-checked="true" class="sw" aria-label="Warn"><span></span></button></div><div class="li" style="border:none"><span>Notify when a limit resets</span><button role="switch" aria-checked="true" class="sw" aria-label="Reset"><span></span></button></div></div></div>
<button class="btn" style="align-self:flex-start;color:#B4B4BC">Advanced: logs, diagnostics &#9656;</button>
</div>
<div style="display:flex;justify-content:space-between;align-items:center;padding:12px 18px;border-top:1px solid #2C2C32"><button class="btn">Check for updates</button><button class="btn" style="background:#ECECEE;color:#141416;font-weight:600;border:none">Done</button></div>
</div></div>`;
	const styles = `button{font:inherit;cursor:pointer}[hidden]{display:none!important}
.w{font-family:Inter,system-ui,sans-serif;color:#ECECEE;box-sizing:border-box}
.card{background:#1A1A1E;border:1px solid #2C2C32;border-radius:14px;padding:12px;display:flex;flex-direction:column;gap:10px;width:300px;box-sizing:border-box}
.row{display:grid;grid-template-columns:50px 1fr 34px 58px;gap:8px;align-items:center;font-size:12px}
.bar{height:6px;border-radius:3px;background:#2C2C32;overflow:hidden}
.bar i{display:block;height:100%;border-radius:3px}
.pk{font-size:10px;font-weight:700;letter-spacing:.06em;color:#FFB08F;background:#3A2218;padding:3px 7px;border-radius:5px;display:inline-flex;gap:5px;align-items:center}
.pk b{width:6px;height:6px;border-radius:3px;background:#E8875F}
.ib{width:32px;height:32px;border:none;background:transparent;color:#B4B4BC;border-radius:8px;display:grid;place-items:center}
.mono{font-family:'JetBrains Mono',monospace;color:#A3A3AD;font-size:11px}
.sec{font-size:11px;font-weight:600;color:#8E8E98;letter-spacing:.05em}
.cap{font-size:12px;color:#8E8E98;margin-bottom:8px}
.btn{height:40px;padding:0 14px;border-radius:10px;border:1px solid #3A3A42;background:transparent;color:#ECECEE;font-size:13px}
.sw{width:44px;height:26px;border-radius:13px;border:none;background:#5B7FE0;padding:3px;display:flex;justify-content:flex-end}
.sw.off{background:#3A3A42;justify-content:flex-start}
.sw span{width:20px;height:20px;border-radius:10px;background:#fff}
.li{display:flex;justify-content:space-between;align-items:center;padding:0 14px;height:46px;border-bottom:1px solid #2A2A30;font-size:14px}
.seg{display:grid;grid-template-columns:1fr 1fr 1fr;gap:6px}
.seg button{height:40px;border-radius:10px;border:1px solid #2C2C32;background:#1E1E23;color:#B4B4BC;font-size:12px}
.seg button[aria-pressed=true]{border:2px solid #7FA3FF;background:#1C2233;color:#ECECEE;font-weight:600}
[data-meter=session][data-severity=normal]{--bar:#E8875F}
[data-meter=weekly][data-severity=normal]{--bar:#7FA3FF}
[data-meter][data-severity=warning]{--bar:#F2B84B}
[data-meter][data-severity=critical]{--bar:#E5534B}
.bar i[data-severity]{background:var(--bar)}
b[data-severity]{color:var(--bar)}
`;
	const fonts = "https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700&family=JetBrains+Mono:wght@500&display=swap";

	function root(host) {
		const shadow = host.attachShadow({ mode: 'open' });
		const link = document.createElement('link');
		link.rel = 'stylesheet';
		link.href = fonts;
		// Chromium resolves font faces through the document font set.
		if (!document.querySelector('link[data-ccu-fonts]')) {
			const registration = link.cloneNode();
			registration.dataset.ccuFonts = '';
			document.head.append(registration);
		}
		const style = document.createElement('style');
		style.textContent = styles + `
			:host{all:initial;display:block;line-height:normal;direction:ltr}
			:host,.w,.w *{-webkit-app-region:no-drag}
			button{pointer-events:auto}
			.ib svg{pointer-events:none}
			.card{max-width:100%}
			.live .mono,.live .pk{white-space:nowrap}
			.live .ib{flex:none}
			.live .row{grid-template-columns:50px minmax(12px,1fr) 34px 58px}
			.live .bar{min-width:12px}
			.live .card{width:300px}
			.live .details{margin-top:6px}
			.live.composer{width:min(100%,680px);min-width:0;container-type:inline-size}
			.composer .strip{max-width:100%;gap:clamp(4px,7cqw - 33.6px,14px)!important}
			.composer .strip .bar{flex:1 1 90px;max-width:90px}
			.composer .strip .mono,.composer .strip .pk,.composer .strip b{flex:none}
			@container (max-width:480px){
				.composer .strip{display:grid!important;grid-template-columns:50px minmax(12px,1fr) 34px 58px;align-items:center;height:auto!important;padding:6px 10px!important;gap:6px!important}
				.composer .strip .bar{width:100%!important;max-width:none}
				.composer .strip .pk{grid-area:1/1/2/3;justify-self:start}
				.composer .strip .ib{grid-row:1;grid-column:3/5;justify-self:end}
				.composer .strip [aria-label="Refresh"]{margin-right:64px}
				.composer .strip [aria-label="Settings"]{margin-right:32px}
				.composer .strip>span:nth-child(6),.composer .strip>span:nth-child(11){display:none}
			}
			.live [role=status]:empty{display:none}
			.tip{position:fixed;inset:auto;margin:0;width:max-content;max-width:270px;padding:12px;background:#24242A;color:#ECECEE;border:1px solid #3A3A42;border-radius:10px;box-shadow:0 8px 24px rgba(0,0,0,.45);font-size:12px;line-height:1.45;pointer-events:none}
			.tip:popover-open{display:flex;flex-direction:column;gap:8px}
			.tip.wide{width:270px}
			.tip .top,.tip .ends{display:flex;justify-content:space-between;gap:12px;align-items:baseline;font-variant-numeric:tabular-nums}
			.tip .top{font-size:13px;font-weight:600}
			.tip .top b{font-weight:600;white-space:nowrap}
			.tip .bar{background:#3A3A42}
			.tip .ends{margin-top:-3px}
			.tip .ends span+span,.tip small{color:#A3A3AD}
			.tip small{font-size:11px}
		`;
		shadow.append(link, style);
		return shadow;
	}

	function fragment(markup) {
		const template = document.createElement('template');
		template.innerHTML = markup;
		return template.content;
	}

	function strip(placement, interactive) {
		const node = fragment({ sidebar, composer, header }[placement]).firstElementChild;
		const values = [...node.querySelectorAll('b[style]')];
		// The compact illustrations omit actions required in all live placements.
		if (interactive && placement !== 'sidebar') {
			if (placement === 'header') {
				node.querySelector('button').before(fragment(refresh));
				const bars = fragment(composer).querySelectorAll('.bar');
				values.forEach((value, i) => {
					bars[i].style.width = '50px';
					value.before(bars[i]);
				});
			}
			node.append(fragment(chevron));
		}
		for (const button of node.querySelectorAll('button')) button.type = 'button';
		const times = node.querySelectorAll('.mono');
		const fills = node.querySelectorAll('.bar i');
		const rows = node.querySelectorAll('.row');
		const badge = node.querySelector('.pk');
		const disclosure = node.querySelector('[aria-expanded]');
		const detail = fragment(details);
		const [resets, peakNote, footer] = detail.children;
		const panel = placement === 'sidebar' ? node : document.createElement('div');
		if (panel !== node) panel.className = 'card details';
		const fields = values.map((value, i) => {
			const bar = fills[i]?.parentElement;
			const group = rows[i] ? [rows[i]] : [placement === 'composer' && bar.previousElementSibling, bar, value, times[i]].filter(Boolean);
			return { value, group, fill: fills[i], time: times[i], reset: resets.children[i] };
		});
		const divider = [...node.children].find(el => el.textContent === '|' || el.style.width === '1px');

		function update({ meters, peak, expanded, stamp, plan }) {
			badge.hidden = !peak;
			peakNote.hidden = !peak;
			fields.forEach(({ value, group, fill, time, reset }, i) => {
				const meter = meters[i];
				const meterKey = i ? 'weekly' : 'session';
				const severity = getSeverity(meter.percent);
				for (const el of group) el.hidden = !meter.visible;
				reset.hidden = !meter.visible;
				for (const el of [value, fill].filter(Boolean)) el.style.opacity = meter.retained ? '0.65' : '';
				value.textContent = meter.percent == null ? '—' : Math.round(meter.percent) + '%';
				value.setAttribute('aria-label', (i ? 'Weekly ' : 'Session ') + value.textContent);
				value.setAttribute('data-meter', meterKey);
				value.setAttribute('data-severity', severity);
				if (fill) {
					fill.setAttribute('data-meter', meterKey);
					fill.setAttribute('data-severity', severity);
					fill.style.width = Math.min(100, Math.max(0, meter.percent || 0)) + '%';
				}
				time.textContent = meter.time;
				reset.lastElementChild.textContent = meter.reset;
			});
			if (divider) divider.hidden = !meters.every(m => m.visible);
			resets.hidden = !meters.some(m => m.visible);
			footer.firstElementChild.textContent = stamp;
			footer.lastElementChild.textContent = plan;
			disclosure?.setAttribute('aria-expanded', String(expanded));
			if (expanded && !resets.parentElement) panel.append(detail);
			if (!expanded && resets.parentElement) detail.append(resets, peakNote, footer);
			if (panel !== node) panel.hidden = !expanded;
		}
		return { node, panel, update, badge, groups: fields.map(field => field.group) };
	}

	return { root, strip, settings: () => fragment(settings).firstElementChild };
})();

// Hover card content. `bar` draws a full-width track with a label under each end.
// Claude reports percentages only, so token counts come from CONFIG.ESTIMATED_CAPS and say so.
function usageTip(key, meter, cap) {
	const title = key === 'weekly' ? 'Weekly limit, 7 days' : 'Session limit, 5 hours';
	const lines = [];
	if (meter.time !== '—') lines.push(`Resets ${meter.reset}, in ${meter.time}`);
	else if (meter.reset !== '—') lines.push(meter.reset);
	if (meter.retained) lines.push(meter.retained);
	if (meter.percent == null) return { title, lines: ['No reading yet.', ...lines], note: null };

	const percent = Math.round(meter.percent);
	const count = n => Math.round(n).toLocaleString('en-US');
	return {
		title,
		value: percent + '%',
		bar: {
			meter: key, severity: getSeverity(meter.percent), percent: meter.percent,
			ends: cap > 0 ? [`${count(cap * meter.percent / 100)} used`, `of about ${count(cap)} tokens`]
				: [`${percent}% used`, `${Math.max(0, 100 - percent)}% left`]
		},
		lines,
		note: cap > 0 ? 'Token numbers are estimates. Claude only reports the percentage.'
			: 'Claude does not report a token total for this limit.'
	};
}

// Today's peak window in the user's own time zone.
function peakWindow(now = new Date()) {
	const parts = new Intl.DateTimeFormat('en-US', {
		timeZone: PEAK_TIMEZONE, hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
	}).formatToParts(now);
	const get = type => Number(parts.find(part => part.type === type).value);
	const midnight = Math.floor(now.getTime() / 60000) - get('hour') * 60 - get('minute');
	const at = hour => new Date((midnight + hour * 60) * 60000);
	return { start: at(PEAK_START_HOUR_PT), end: at(PEAK_END_HOUR_PT) };
}

function peakTip(now = new Date()) {
	const clock = date => date.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
	const { start, end } = peakWindow(now);
	const left = Math.max(0, Math.ceil((end - now) / 60000));
	return {
		title: 'Peak hours',
		value: `${Math.floor(left / 60)}h ${left % 60}m left`,
		bar: { meter: 'session', severity: 'normal', percent: 100 * (now - start) / (end - start), ends: [clock(start), clock(end)] },
		lines: ['Claude is busy, so your 5-hour session limit runs out faster. Your weekly limit is not affected.'],
		note: `Weekdays only, shown in your time. Save long tasks for after ${clock(end)}.`
	};
}

const BUTTON_TIPS = {
	Refresh: { title: 'Refresh', lines: ['Get the newest usage numbers from Claude.'] },
	Settings: { title: 'Settings', lines: ['Move the counter, choose what it shows, and set alerts.'] }
};
const TIP_DELAY_MS = 250;

const HEADER_BAR_FULL_WIDTH = 50;
const HEADER_BAR_MIN_WIDTH = 24;
const HEADER_BAND_FALLBACK_HEIGHT = 48;
const HEADER_SLOT_MARGIN = 8;
const HEADER_TEXT_NODE_CAP = 300;
const HEADER_SAMPLE_STEP_PX = 8;
const HEADER_OBSTACLE_CACHE_MS = 250;
let headerTextCapLogged = false;

function isOwnHeaderObstacle(obs, self) {
	if (!obs) return true;
	if (self && obs === self) return true;
	if (obs.isSelf || obs.isHost) return true;
	if (obs.dataset && Object.hasOwn(obs.dataset, 'ccuCounter')) return true;
	if (obs.el && self && (obs.el === self || (typeof self.contains === 'function' && self.contains(obs.el)))) return true;
	if (self && typeof obs.hasAttribute === 'function' && obs.hasAttribute('data-ccu-counter')) return true;
	if (typeof obs.matches === 'function' && obs.matches('[data-ccu-counter]')) return true;
	return false;
}

/**
 * Pure horizontal slot resolver for the header placement.
 * Keeps the widget strictly inside `band` vertically (`top + height <= band.bottom`)
 * and never shifts downward into chat content.
 */
function resolveHeaderSlot({ band, obstacles = [], fullWidth, minWidth, height, margin = HEADER_SLOT_MARGIN, self = null }) {
	const bandLeft = Number.isFinite(band?.left) ? band.left : 0;
	const bandRight = Number.isFinite(band?.right) ? band.right : 0;
	const bandTop = Number.isFinite(band?.top) ? band.top : 0;
	const bandBottom = Number.isFinite(band?.bottom) ? band.bottom : HEADER_BAND_FALLBACK_HEIGHT;
	const bandHeight = bandBottom - bandTop;
	const safeHeight = Math.max(0, Number.isFinite(height) ? height : 0);
	const safeFullWidth = Math.max(0, Number.isFinite(fullWidth) ? fullWidth : 0);
	const safeMinWidth = Math.max(0, Number.isFinite(minWidth) ? minWidth : safeFullWidth);
	const safeMargin = Math.max(0, Number.isFinite(margin) ? margin : HEADER_SLOT_MARGIN);

	// Vertically centered inside band, always bounded so top + height <= bandBottom.
	const centeredTop = bandTop + Math.floor((bandHeight - safeHeight) / 2);
	const top = bandHeight >= safeHeight
		? Math.min(Math.max(bandTop, centeredTop), bandBottom - safeHeight)
		: bandBottom - safeHeight;

	const usableStart = bandLeft + safeMargin;
	const usableEnd = bandRight - safeMargin;
	if (bandHeight < safeHeight || usableEnd <= usableStart) {
		return { mode: 'fallback', left: bandLeft, top, width: 0 };
	}

	const blocked = [];
	for (const obs of obstacles) {
		if (isOwnHeaderObstacle(obs, self)) continue;
		const left = Number(obs.left);
		const right = Number(obs.right);
		const oTop = Number(obs.top);
		const oBottom = Number(obs.bottom);
		if (![left, right, oTop, oBottom].every(Number.isFinite)) continue;
		if (right <= left || oBottom <= oTop) continue;
		if (oBottom <= bandTop || oTop >= bandBottom) continue;
		if (right <= bandLeft || left >= bandRight) continue;
		const start = Math.max(usableStart, left - safeMargin);
		const end = Math.min(usableEnd, right + safeMargin);
		if (end > start) blocked.push({ start, end });
	}

	blocked.sort((a, b) => a.start - b.start || a.end - b.end);
	const merged = [];
	for (const interval of blocked) {
		const prev = merged[merged.length - 1];
		if (prev && interval.start <= prev.end) {
			if (interval.end > prev.end) prev.end = interval.end;
		} else {
			merged.push({ start: interval.start, end: interval.end });
		}
	}

	const gaps = [];
	let cursor = usableStart;
	for (const interval of merged) {
		if (interval.start > cursor) {
			gaps.push({ start: cursor, end: interval.start, width: interval.start - cursor });
		}
		if (interval.end > cursor) cursor = interval.end;
	}
	if (usableEnd > cursor) {
		gaps.push({ start: cursor, end: usableEnd, width: usableEnd - cursor });
	}

	if (!gaps.length) {
		return { mode: 'fallback', left: usableStart, top, width: 0 };
	}

	// Pick the widest free gap, breaking ties toward the right side.
	gaps.sort((a, b) => (b.width - a.width) || (b.end - a.end));
	const best = gaps[0];

	if (best.width >= safeFullWidth) {
		return { mode: 'full', left: best.end - safeFullWidth, top, width: safeFullWidth };
	}
	if (best.width >= safeMinWidth) {
		return { mode: 'shrunk', left: best.end - best.width, top, width: best.width };
	}
	return { mode: 'fallback', left: best.end - best.width, top, width: 0 };
}

function getHeaderBandElement(visible, main) {
	const toolbar = visible(document, '[role="toolbar"][aria-label="Page tools"], [data-testid="chat-header"]') ||
		visible(main, 'header, [role="banner"]');
	if (toolbar) return toolbar;
	const control = visible(document, '[data-testid*="share" i], [aria-label*="share" i], [data-testid*="panel" i], [aria-label*="panel" i]');
	if (control) {
		const row = control.closest('header, [role="banner"], [role="toolbar"], [data-testid="chat-header"]');
		if (row) return row;
	}
	return null;
}

function getHeaderBand(visible, main) {
	const bandEl = getHeaderBandElement(visible, main);
	const rect = bandEl?.getBoundingClientRect?.();
	const bottom = rect && Number.isFinite(rect.bottom) && rect.bottom > 0
		? Math.round(rect.bottom)
		: HEADER_BAND_FALLBACK_HEIGHT;
	return { band: { left: 0, right: innerWidth, top: 0, bottom }, element: bandEl };
}

function collectHeaderObstacles(band, host, bandElement = null) {
	const selector = [
		SELECTORS.MODEL_SELECTOR,
		SELECTORS.CHAT_MENU,
		'[data-testid*="share" i]',
		'[data-testid*="panel" i]',
		'[aria-label*="share" i]',
		'[aria-label*="panel" i]',
		'[aria-label^="Model:" i]',
		'button',
		'a',
		'[role="button"]',
		'[role="link"]',
		'h1',
		'h2',
		'input',
		'select',
	].join(',');

	const seen = new Set();
	const obstacles = [];
	const isVisible = el => {
		if (!el || el === host || host?.contains?.(el) || el.contains?.(host)) return false;
		if (el.closest?.('[hidden], [aria-hidden="true"], [inert]')) return false;
		if (!el.getClientRects?.().length) return false;
		const style = getComputedStyle(el);
		return style.visibility === 'visible' && style.display !== 'none' && style.opacity !== '0';
	};
	const pushRect = (rect, el) => {
		if (!rect) return;
		if (rect.right <= rect.left || rect.bottom <= rect.top) return;
		if (rect.bottom <= band.top || rect.top >= band.bottom) return;
		if (rect.right <= band.left || rect.left >= band.right) return;
		obstacles.push({ left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom, el });
	};

	if (bandElement) {
		for (const el of bandElement.querySelectorAll?.(selector) || []) {
			if (seen.has(el) || !isVisible(el)) continue;
			seen.add(el);
			pushRect(el.getBoundingClientRect(), el);
		}

		// Catch non-interactive text nodes (chat title text, "Free plan · Upgrade" chip, badges)
		// strictly inside the header band container, capped to avoid large-DOM walks.
		if (typeof document.createTreeWalker === 'function' && typeof document.createRange === 'function') {
			const walker = document.createTreeWalker(bandElement, 4 /* NodeFilter.SHOW_TEXT */);
			let visited = 0;
			let node;
			while ((node = walker.nextNode())) {
				visited++;
				if (visited > HEADER_TEXT_NODE_CAP) {
					if (!headerTextCapLogged) {
						headerTextCapLogged = true;
						if (typeof Log === 'function') {
							Log('warn', `UsageChip: Header obstacle text-node scan hit cap (${HEADER_TEXT_NODE_CAP})`);
						}
					}
					break;
				}
				if (!node.nodeValue || !node.nodeValue.trim()) continue;
				const parent = node.parentElement;
				if (!parent || seen.has(parent)) continue;
				// Skip text nodes whose parent has no layout box before creating a Range.
				if (!isVisible(parent)) continue;
				const range = document.createRange();
				range.selectNodeContents(node);
				for (const rect of range.getClientRects()) {
					pushRect(rect, parent);
				}
			}
		}
		return obstacles;
	}

	// No header band element found: sample along the band centerline with no text-node walk.
	if (typeof document.elementsFromPoint === 'function') {
		const y = band.top + (band.bottom - band.top) / 2;
		for (let x = band.left; x < band.right; x += HEADER_SAMPLE_STEP_PX) {
			for (const el of document.elementsFromPoint(x, y) || []) {
				if (!el || seen.has(el)) continue;
				seen.add(el);
				if (el === document.documentElement || el === document.body) continue;
				if (el.matches?.('main, [role="main"], header, [role="banner"]')) continue;
				if (!isVisible(el)) continue;
				pushRect(el.getBoundingClientRect(), el);
			}
		}
	}

	return obstacles;
}

function counterObstacles() {
	const selectors = [SELECTORS.MODEL_SELECTOR, '[data-testid*="share" i]', '[data-testid*="panel" i] button',
		'button[data-testid*="panel" i]', '[aria-label*="share" i]', '[aria-label*="panel" i]',
		'[aria-label^="Model:" i]', '[role="toolbar"][aria-label="Page tools"] :is(button,a)', 'header button', '[role="banner"] button', '[data-testid="chat-header"] button'];
	return [...document.querySelectorAll(selectors.join(','))]
		.filter(el => el.getClientRects().length && getComputedStyle(el).visibility === 'visible')
		.map(el => el.getBoundingClientRect());
}

function counterIntersects(a, b) {
	return a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
}

class UsageChip {
	constructor(ui) {
		this.ui = ui;
		this.host = document.createElement('div');
		this.host.dataset.ccuCounter = '';
		const root = CounterView.root(this.host);
		this.content = document.createElement('div');
		this.content.className = 'w live';
		this.content.style.maxWidth = '100%';
		this.status = document.createElement('div');
		this.status.className = 'sec';
		this.status.setAttribute('role', 'status');
		root.append(this.content);
		this.setupTips(root);
		this.content.addEventListener('click', e => {
			const button = e.target.closest('button');
			if (button) {
				e.preventDefault();
				e.stopPropagation();
			}
			const action = button?.getAttribute('aria-label');
			if (action === 'Settings') {
				if (settingsCard.isOpen) settingsCard.close();
				else settingsCard.open().catch(error => {
					settingsCard.close();
					this.status.textContent = 'Could not open usage settings.';
					Log('warn', 'Usage settings failed to open:', error);
				});
			} else if (action === 'Refresh') {
				this.refresh(button);
			} else if (button?.hasAttribute('aria-expanded') || (!button && this.layout === 'header' && this.view.node.contains(e.target))) {
				ui.setCollapsed(!ui.state.collapsed);
			}
		});
	}

	setupTips(root) {
		this.tip = document.createElement('div');
		this.tip.className = 'w tip';
		this.tip.setAttribute('role', 'tooltip');
		// The top layer keeps the sidebar's overflow and transforms from clipping it.
		this.tip.setAttribute('popover', 'manual');
		root.append(this.tip);
		this.content.addEventListener('pointermove', e => {
			if (e.pointerType !== 'touch') this.aimTip(this.tipTargetAt(e));
		});
		this.content.addEventListener('pointerleave', () => this.aimTip(null));
		this.content.addEventListener('pointerdown', () => {
			this.aimTip(null);
			this.tipMuted = true;
		});
		this.content.addEventListener('focusin', e => {
			if (e.target.matches('button:focus-visible')) this.aimTip({ kind: e.target.getAttribute('aria-label'), el: e.target });
		});
		this.content.addEventListener('focusout', () => this.aimTip(null));
		this.content.addEventListener('keydown', e => { if (e.key === 'Escape') this.aimTip(null); });
	}

	// The bars are only 6px tall, so match the whole label + bar + number area.
	tipTargetAt(e) {
		const button = e.target.closest('button');
		if (button) return { kind: button.getAttribute('aria-label'), el: button };
		if (this.view.badge.contains(e.target)) return { kind: 'peak', el: this.view.badge };
		for (const [i, group] of this.view.groups.entries()) {
			const rects = group.filter(el => !el.hidden).map(el => el.getBoundingClientRect()).filter(r => r.width);
			if (!rects.length) continue;
			const pad = 5;
			if (e.clientX >= Math.min(...rects.map(r => r.left)) - pad && e.clientX <= Math.max(...rects.map(r => r.right)) + pad &&
				e.clientY >= Math.min(...rects.map(r => r.top)) - pad && e.clientY <= Math.max(...rects.map(r => r.bottom)) + pad) {
				return { kind: FREE_PLAN_WINDOWS[i], el: group.find(el => el.classList.contains('bar')) || group[0] };
			}
		}
		return null;
	}

	aimTip(target) {
		if (target?.kind === this.tipTarget?.kind && target?.el === this.tipTarget?.el) return;
		const wasOpen = this.tip.matches(':popover-open');
		this.tipTarget = target;
		this.tipMuted = false;
		clearTimeout(this.tipTimer);
		if (!target) {
			if (wasOpen) this.tip.hidePopover();
		} else if (wasOpen) {
			this.showTip();
		} else {
			this.tipTimer = setTimeout(() => { if (!this.tipMuted) this.showTip(); }, TIP_DELAY_MS);
		}
	}

	tipContent(kind) {
		if (kind === 'peak') return peakTip();
		if (BUTTON_TIPS[kind]) return BUTTON_TIPS[kind];
		const i = FREE_PLAN_WINDOWS.indexOf(kind);
		if (i < 0) {
			return this.ui.state.collapsed ? { title: 'Show details', lines: ['See reset times and your plan.'] }
				: { title: 'Hide details', lines: ['Show only the bars.'] };
		}
		const meter = this.meters?.[i];
		if (!meter) return null;
		let cap = CONFIG?.ESTIMATED_CAPS?.[this.ui.state.usageData?.subscriptionTier]?.[kind];
		if (cap && kind === 'session' && isPeakHours()) cap /= CONFIG.PEAK_SESSION_MULTIPLIER;
		return usageTip(kind, meter, cap);
	}

	showTip() {
		const { kind, el } = this.tipTarget || {};
		const content = el?.isConnected && !el.hidden ? this.tipContent(kind) : null;
		if (!content) {
			this.aimTip(null);
			return;
		}
		const part = (tag, className, ...children) => {
			const node = document.createElement(tag);
			node.className = className;
			node.append(...children);
			return node;
		};
		const { title, value, bar, lines, note } = content;
		const top = part('div', 'top', part('span', '', title));
		if (value) top.append(part('b', '', value));
		const nodes = [top];
		if (bar) {
			const fill = part('i', '');
			fill.style.width = Math.min(100, Math.max(0, bar.percent)) + '%';
			for (const node of [fill, top.lastElementChild]) {
				node.setAttribute('data-meter', bar.meter);
				node.setAttribute('data-severity', bar.severity);
			}
			nodes.push(part('div', 'bar', fill), part('div', 'ends', ...bar.ends.map(end => part('span', '', end))));
		}
		nodes.push(...lines.map(line => part('div', '', line)));
		if (note) nodes.push(part('small', '', note));
		this.tip.classList.toggle('wide', !!bar);
		this.tip.replaceChildren(...nodes);
		if (!this.tip.matches(':popover-open')) this.tip.showPopover();
		// Sit outside the counter so the numbers stay readable; above it when it is by the message box.
		const box = this.view.node.getBoundingClientRect();
		const at = el.getBoundingClientRect();
		const { offsetWidth: width, offsetHeight: height } = this.tip;
		const gap = 8;
		const above = box.top - height - gap;
		const below = box.bottom + gap;
		const preferAbove = this.layout === 'composer' ? above >= gap : below + height > innerHeight - gap && above >= gap;
		this.tip.style.top = (preferAbove ? above : below) + 'px';
		this.tip.style.left = Math.max(gap, Math.min(at.left + at.width / 2 - width / 2, innerWidth - width - gap)) + 'px';
	}

	async refresh(button) {
		button.disabled = true;
		this.status.textContent = this.warning || '';
		try {
			const result = await sendBackgroundMessage({ type: 'refreshUsageData' });
			if (!result?.success || result.isLoadError) this.status.textContent = localize('settings.refresh_error');
		} catch {
			this.status.textContent = localize('settings.refresh_error');
		} finally {
			button.disabled = false;
		}
	}

	setLayout(layout) {
		if (layout === this.layout) return;
		this.aimTip(null);
		this.layout = layout;
		this.view = CounterView.strip(layout, true);
		const { node, panel } = this.view;
		this.content.classList.toggle('composer', layout === 'composer');
		if (layout === 'composer') node.classList.add('strip');
		this.content.replaceChildren(node);
		if (panel !== node) this.content.append(panel);
		this.extra = document.createElement('div');
		this.extra.className = 'mono';
		this.content.append(this.extra, this.status);
		if (this.ui.replyWarning) this.content.prepend(this.ui.replyWarning);
		this.render();
	}

	render() {
		if (!this.view) return;
		const { usageData: data, sidebarDisplay: prefs, showPeakBadge, collapsed, currentModel } = this.ui.state;
		const now = Date.now();
		const clock = (date, weekly) => new Date(date).toLocaleTimeString('en-US', {
			hour: '2-digit', minute: '2-digit', ...(weekly ? { weekday: 'short' } : {})
		});
		const meters = FREE_PLAN_WINDOWS.map(key => {
			const limit = data?.limits[key];
			const waiting = isFreeWindowWaiting(data, limit);
			const expired = limit?.validUntil && limit.validUntil <= now;
			const percent = waiting || expired || !Number.isFinite(limit?.percentage) ? null : limit.percentage;
			const minutes = Math.ceil((limit?.resetsAt - now) / 60000);
			const hours = Math.floor(minutes / 60);
			const time = minutes > 0 ? (hours >= 24 ? Math.floor(hours / 24) + 'd ' + hours % 24 + 'h' :
				hours + 'h ' + minutes % 60 + 'm') : '—';
			const reset = waiting ? localize('usage.starts_next_message') : minutes > 0 ? clock(limit.resetsAt, key === 'weekly') : '—';
			const retained = percent != null && limit.source && limit.readingAt
				? 'Last known · ' + clock(limit.readingAt, true) : null;
			return { visible: prefs[key] !== false, percent, time, reset, retained };
		});
		const peak = showPeakBadge && meters[0].percent != null && isPeakHours() && !data.isSpendingCredits(currentModel);
		const cachedMeter = meters.find(meter => meter.retained);
		const stamp = cachedMeter ? cachedMeter.retained : data?.loadError ? localize('settings.refresh_error') : data?.readingAt ?
			(data.retainedReading ? 'Retained reading' : 'Last reading') + ' · ' + clock(data.readingAt) : localize('sheet.waiting');
		const plan = (data?.subscriptionTier || '').replace(/^claude_/, '').replaceAll('_', ' ').replace(/^./, c => c.toUpperCase());
		const model = { meters, peak, expanded: !collapsed, stamp, plan };
		const key = JSON.stringify(model);
		if (this.lastView !== this.view || this.lastKey !== key) {
			this.view.update(model);
			this.meters = meters;
			if (this.tip.matches(':popover-open')) this.showTip();
			this.lastKey = key;
			this.lastView = this.view;
		}
		const warning = formatUsageWarnings(meters, this.ui.state.warn);
		if (warning !== this.warning) {
			this.warning = warning;
			this.status.textContent = warning;
		}
		this.extra.hidden = !prefs.extraUsage || !data?.hasExtraUsageConfigured();
		if (!this.extra.hidden) this.extra.textContent = 'Extra usage · $' + (data.extraUsage.usedCredits / 100).toFixed(2);
	}

	// Stay outside the editable subtree. Claude nests the typing row in a
	// rounded surface, with the model selector in a separate row below it.
	composerSlot(editor) {
		if (!editor) return null;
		const boundary = editor.closest('form, fieldset, [data-testid="composer"], [data-testid="chat-input-container"]');
		let parent = boundary;
		for (let el = editor.parentElement; el && el !== document.body; el = el.parentElement) {
			if (el.matches('main, footer, [role="main"]')) break;
			const style = getComputedStyle(el);
			const column = !style.display?.includes('flex') || style.flexDirection === 'column';
			if (column && !el.isContentEditable && (parseFloat(style.borderRadius) >= 10 ||
				el.matches('[data-testid="chat-input-container"], [data-testid="composer"], .flex.flex-col.gap-3'))) {
				parent = el;
				break;
			}
			if (el === boundary) break;
		}
		if (!parent || parent === editor || parent.isContentEditable) parent = editor.parentElement;
		if (!parent || parent.isContentEditable) return null;
		const picker = parent.querySelector(SELECTORS.MODEL_SELECTOR + ', [aria-label^="Model:" i]');
		let row = picker;
		while (row && row.parentElement !== parent) row = row.parentElement;
		return { parent, before: row && !row.contains(editor) ? row : null };
	}

	setHeaderMode(mode, detail = '') {
		if (this.headerMode === mode) return;
		this.headerMode = mode;
		if (typeof Log === 'function') {
			Log(`UsageChip: Header placement mode: ${mode}${detail ? ' (' + detail + ')' : ''}`);
		}
	}

	headerBarElements() {
		const node = this.view?.node;
		if (!node || typeof node.querySelectorAll !== 'function') return [];
		return [...node.querySelectorAll('.bar')].filter(bar => !bar.hidden);
	}

	setHeaderBarWidth(px) {
		for (const bar of this.headerBarElements()) {
			bar.style.width = px + 'px';
		}
	}

	measureHeaderWidths() {
		if (this.layout === 'header' && this.host.offsetWidth > 0) {
			const bars = this.headerBarElements();
			const shrinkUsed = bars.reduce((sum, bar) => {
				const w = parseFloat(bar.style.width);
				return sum + (Number.isFinite(w) ? Math.max(0, HEADER_BAR_FULL_WIDTH - w) : 0);
			}, 0);
			const fullWidth = this.host.offsetWidth + shrinkUsed;
			const minWidth = fullWidth - bars.length * (HEADER_BAR_FULL_WIDTH - HEADER_BAR_MIN_WIDTH);
			this.lastHeaderFullWidth = fullWidth;
			this.lastHeaderMinWidth = minWidth;
			this.lastHeaderHeight = this.host.offsetHeight || this.lastHeaderHeight || 35;
			return { fullWidth, minWidth, height: this.lastHeaderHeight };
		}
		const fullWidth = this.lastHeaderFullWidth || this.host.offsetWidth || 375;
		const minWidth = this.lastHeaderMinWidth || Math.max(0, fullWidth - 2 * (HEADER_BAR_FULL_WIDTH - HEADER_BAR_MIN_WIDTH));
		const height = this.lastHeaderHeight || this.host.offsetHeight || 35;
		return { fullWidth, minWidth, height };
	}

	invalidateHeaderObstacles() {
		this.headerObstacleCache = null;
	}

	getHeaderObstacles(band, bandEl, { allowStale = false, now = Date.now() } = {}) {
		const cache = this.headerObstacleCache;
		const sameBand = cache &&
			cache.element === bandEl &&
			cache.band.left === band.left &&
			cache.band.right === band.right &&
			cache.band.top === band.top &&
			cache.band.bottom === band.bottom;
		if (sameBand && (allowStale || (now - cache.at) < HEADER_OBSTACLE_CACHE_MS)) {
			return cache.obstacles;
		}
		const obstacles = collectHeaderObstacles(band, this.host, bandEl);
		this.headerObstacleCache = {
			at: now,
			element: bandEl,
			band: { ...band },
			obstacles,
		};
		return obstacles;
	}

	mount(placement, options = {}) {
		const main = document.querySelector('main, [role="main"]') || document;
		const visible = (root, selector) => [...root.querySelectorAll(selector)].find(node =>
			node.getClientRects().length && getComputedStyle(node).visibility === 'visible' &&
			!node.closest('aside, nav, [role="navigation"], [hidden], [inert], [aria-hidden="true"]'));
		const findComposerSlot = () => {
			const editor = visible(document, '.ProseMirror, [aria-label="Write your prompt to Claude"], [data-testid="chat-input"][contenteditable="true"]') ||
				visible(main, 'textarea, [contenteditable="true"]') || visible(document, 'textarea, [contenteditable="true"], [data-testid="chat-input"]');
			return this.composerSlot(editor);
		};
		const applyComposerStyles = () => {
			this.host.style.cssText = 'display:flex;justify-content:center;flex:none;width:100%;margin-block:6px;grid-column:1/-1;max-width:100%;min-width:0';
		};
		const applyHeaderBaseStyles = () => {
			this.host.style.cssText = 'position:fixed;inset-block-start:8px;inset-inline-end:56px;z-index:1000;width:max-content;-webkit-app-region:no-drag;pointer-events:auto';
		};

		const host = this.host;
		if (placement === 'composer') {
			const slot = findComposerSlot();
			if (!slot) return this.mount('header');
			this.headerFallbackActive = false;
			this.headerMode = null;
			applyComposerStyles();
			if (host.parentElement !== slot.parent || host.nextElementSibling !== slot.before) {
				slot.parent.insertBefore(host, slot.before);
			}
			this.setLayout('composer');
			return;
		}

		// Header placement: resolve strictly horizontally inside headerBand.
		const { band, element: bandEl } = getHeaderBand(visible, main);
		this.headerBandElement = bandEl;
		const obstacles = this.getHeaderObstacles(band, bandEl, {
			allowStale: !!options.reuseObstacleCache,
			now: options.now,
		});
		const metrics = this.measureHeaderWidths();
		const slot = resolveHeaderSlot({
			band,
			obstacles,
			fullWidth: metrics.fullWidth,
			minWidth: metrics.minWidth,
			height: metrics.height,
			margin: HEADER_SLOT_MARGIN,
			self: host,
		});

		const applyFallbackPlacement = (detail) => {
			const composerSlot = findComposerSlot();
			if (composerSlot) {
				this.headerFallbackActive = true;
				this.headerFallbackTarget = 'composer';
				host.removeAttribute?.('data-ccu-sidebar-widget');
				host.removeAttribute?.('data-ccu-sidebar-placement');
				this.setHeaderMode('fallback-composer', detail);
				applyComposerStyles();
				if (host.parentElement !== composerSlot.parent || host.nextElementSibling !== composerSlot.before) {
					composerSlot.parent.insertBefore(host, composerSlot.before);
				}
				this.setLayout('composer');
				return;
			}
			// No composer slot available on this page: try visible sidebar temporarily,
			// otherwise hide until header space or a composer returns.
			if (typeof this.ui?.mountSidebar === 'function' && this.ui.mountSidebar()) {
				this.headerFallbackActive = true;
				this.headerFallbackTarget = 'sidebar';
				this.setHeaderMode('fallback-sidebar', detail);
				this.setLayout('sidebar');
				return;
			}
			this.headerFallbackActive = true;
			this.headerFallbackTarget = 'hidden';
			host.removeAttribute?.('data-ccu-sidebar-widget');
			host.removeAttribute?.('data-ccu-sidebar-placement');
			this.setHeaderMode('fallback-hidden', detail);
			host.style.display = 'none';
		};

		if (slot.mode === 'fallback') {
			applyFallbackPlacement(`band=${band.bottom}px`);
			return;
		}

		// Space is available in the header ('full' or 'shrunk').
		const wasFallback = !!this.headerFallbackActive;
		this.headerFallbackActive = false;
		this.headerFallbackTarget = null;
		host.removeAttribute?.('data-ccu-sidebar-widget');
		host.removeAttribute?.('data-ccu-sidebar-placement');
		applyHeaderBaseStyles();
		// A fixed pill is out of flow so it cannot squeeze Share or the title off screen.
		if (host.parentElement !== document.body) {
			document.body.insertBefore(host, null);
		}
		this.setLayout(innerWidth >= 560 ? 'header' : 'sidebar');

		let activeSlot = slot;
		let activeMetrics = metrics;
		if (wasFallback) {
			// Re-measure now that the header layout is rendered so bar widths match reality.
			this.setHeaderBarWidth(HEADER_BAR_FULL_WIDTH);
			activeMetrics = this.measureHeaderWidths();
			activeSlot = resolveHeaderSlot({
				band,
				obstacles,
				fullWidth: activeMetrics.fullWidth,
				minWidth: activeMetrics.minWidth,
				height: activeMetrics.height,
				margin: HEADER_SLOT_MARGIN,
				self: host,
			});
			if (activeSlot.mode === 'fallback') {
				applyFallbackPlacement(`re-measure, band=${band.bottom}px`);
				return;
			}
		}

		if (activeSlot.mode === 'shrunk') {
			const bars = this.headerBarElements();
			const deficit = Math.max(0, activeMetrics.fullWidth - activeSlot.width);
			const shrinkPerBar = bars.length ? Math.ceil(deficit / bars.length) : 0;
			const barWidth = Math.max(HEADER_BAR_MIN_WIDTH, HEADER_BAR_FULL_WIDTH - shrinkPerBar);
			this.setHeaderBarWidth(barWidth);
			this.setHeaderMode('shrunk', `width=${activeSlot.width}px, bar=${barWidth}px`);
		} else {
			this.setHeaderBarWidth(HEADER_BAR_FULL_WIDTH);
			this.setHeaderMode('full', `width=${activeSlot.width}px`);
		}

		host.style.left = activeSlot.left + 'px';
		host.style.top = activeSlot.top + 'px';
	}
}

if (typeof module !== 'undefined' && module.exports) {
	module.exports = {
		SEVERITY_THRESHOLDS,
		getSeverity,
		getUsageWarning,
		formatUsageWarnings,
		CounterView,
		usageTip,
		peakWindow,
		peakTip,
		resolveHeaderSlot,
		collectHeaderObstacles,
		HEADER_BAR_FULL_WIDTH,
		HEADER_BAR_MIN_WIDTH,
		HEADER_SLOT_MARGIN,
		HEADER_BAND_FALLBACK_HEIGHT,
		HEADER_TEXT_NODE_CAP,
		HEADER_SAMPLE_STEP_PX,
		HEADER_OBSTACLE_CACHE_MS,
	};
}
