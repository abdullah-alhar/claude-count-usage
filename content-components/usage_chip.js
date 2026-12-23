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
	const peak = '<span class="pk"><b></b>Peak</span>';
	// Every placement uses the same meter: label, bar, percent, time left.
	const meter = (key, label) => `<div class="row"><span>${label}</span><div class="bar"><i data-meter="${key}" data-severity="normal" style="width:0%"></i></div><b class="pct" data-meter="${key}" data-severity="normal">–</b><span class="time">–</span></div>`;
	const meters = meter('session', 'Session') + meter('weekly', 'Weekly');
	const message = '<div class="message" hidden></div>';
	const sidebar = `<div class="strip"><div class="head"><span class="title">Usage</span>${peak}<span class="gap"></span>${refresh}${gear}</div>${meters}${message}</div>`;
	const line = `<div class="strip">${meters}${message}${peak}<span class="gap"></span>${refresh}${gear}</div>`;
	const toggle = (name, label, hint = '') => `<div class="li"><span class="lbl">${label}${hint && `<small>${hint}</small>`}</span><button role="switch" aria-checked="true" class="sw" aria-label="${name}"><span></span></button></div>`;
	const settings = `<div class="w sheet">
<div class="sheet-head"><button class="ib" aria-label="Back" hidden><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M15 6l-6 6 6 6"></path></svg></button><span class="title">Usage settings</span><span class="gap"></span><button class="ib" aria-label="Close"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"></path></svg></button></div>
<div class="sheet-body">
<div class="sec">Where to show it</div>
<div class="seg"><button data-placement="sidebar" aria-pressed="true">Sidebar</button><button data-placement="header" aria-pressed="false">Header</button><button data-placement="composer" aria-pressed="false">Message box</button></div>
<div class="sec">What to show</div>
<div class="grp">${toggle('Session', 'Session limit')}${toggle('Weekly', 'Weekly limit')}${toggle('Peak', 'Peak hours badge', 'Shows when limits run out faster')}${toggle('Extra', 'Extra usage', 'Money spent after your plan runs out')}</div>
<div class="sec">Alerts</div>
<div class="grp">${toggle('Warn', 'Warn me', `At ${SEVERITY_THRESHOLDS.warning}% and ${SEVERITY_THRESHOLDS.critical}%`)}${toggle('Reset', 'Tell me when a limit resets')}</div>
</div>
<div class="sheet-foot"><span class="version">–</span><span class="gap"></span><button class="btn" data-action="more">More options</button></div>
</div>`;
	// Font and text color are inherited from Claude, and every tint is mixed from that text color,
	// so the counter follows Claude's typeface and its light or dark theme.
	const styles = `:host{--muted:color-mix(in srgb,currentColor 64%,transparent);--line:color-mix(in srgb,currentColor 12%,transparent);--fill:color-mix(in srgb,currentColor 9%,transparent);--surface:#2b2b2a;--blue:#2c84db;--warning:#F2B84B;--critical:#F0716A}
:host([data-theme=light]){--surface:#fff;--warning:#9A6700;--critical:#C2362E}
button{font:inherit;color:inherit;cursor:pointer}[hidden]{display:none!important}
button:focus-visible,select:focus-visible,a:focus-visible,input:focus-visible+.ut-switch{outline:2px solid var(--blue);outline-offset:1px}
.w{box-sizing:border-box;font-size:13px;line-height:1.4}
.gap{flex:1}
.strip{display:flex;box-sizing:border-box}
.head{display:flex;align-items:center;gap:8px;min-height:28px}
.title{font-weight:500}
.row{display:grid;grid-template-columns:52px minmax(24px,1fr) 34px 54px;gap:8px;align-items:center;min-height:24px;font-variant-numeric:tabular-nums;white-space:nowrap}
.bar{height:4px;border-radius:2px;background:var(--line);overflow:hidden}
.bar i{display:block;height:100%;border-radius:2px;transition:width .3s ease-out}
.pct{font-weight:500;text-align:right}
.time,.message,.version,.status{color:var(--muted)}
.time{font-size:12px;text-align:right}
.pk{display:inline-flex;gap:5px;align-items:center;padding:1px 8px;border-radius:999px;background:var(--fill);color:var(--muted);font-size:11px;white-space:nowrap}
.pk b{width:5px;height:5px;border-radius:50%;background:#D97757}
.ib{width:28px;height:28px;flex:none;padding:0;border:none;background:transparent;color:var(--muted);border-radius:8px;display:grid;place-items:center}
.ib:hover{background:var(--fill);color:inherit}
.ib[aria-busy=true] svg{animation:ccu-spin .8s linear infinite}
@keyframes ccu-spin{to{transform:rotate(360deg)}}
.sheet{display:flex;flex-direction:column;max-height:inherit;background:var(--surface);border:1px solid var(--line);border-radius:14px;box-shadow:0 12px 32px rgba(0,0,0,.28);overflow:hidden}
.sheet-head,.sheet-foot{flex:none;display:flex;align-items:center;gap:8px;padding:10px 10px 6px 16px}
.sheet-head .title{font-size:15px}
.sheet-head [aria-label=Back]{margin-left:-8px}
.sheet-foot{padding:8px 10px 10px 16px;border-top:1px solid var(--line);font-size:12px}
.sheet-body{flex:1 1 auto;min-height:0;overflow-y:auto;overscroll-behavior:contain;padding:0 16px 12px}
.sec{margin:14px 0 6px;font-size:12px;color:var(--muted)}
.sheet-body>.sec:first-child{margin-top:4px}
.btn{min-height:32px;padding:0 12px;border-radius:8px;border:1px solid var(--line);background:transparent;font-size:13px;white-space:nowrap}
.btn:hover:not(:disabled){background:var(--fill)}
.btn:disabled{opacity:.5;cursor:default}
.grp{border:1px solid var(--line);border-radius:12px;padding:0 12px}
.grp>*+*{border-top:1px solid var(--line)}
.li{display:flex;justify-content:space-between;align-items:center;gap:12px;min-height:42px}
.lbl{min-width:0}
.lbl small{display:block;font-size:12px;color:var(--muted)}
.li:has(small){min-height:50px}
.sw{width:36px;height:20px;flex:none;border-radius:10px;border:none;background:var(--blue);padding:2px;display:flex}
.sw span{width:16px;height:16px;border-radius:50%;background:#fff;transform:translateX(16px);transition:transform .15s ease-out}
.sw.off{background:color-mix(in srgb,currentColor 28%,transparent)}
.sw.off span{transform:none}
.seg{display:grid;grid-template-columns:1fr 1fr 1fr;gap:2px;padding:2px;border-radius:10px;background:var(--fill)}
.seg button{min-height:30px;padding:0 4px;border:none;border-radius:8px;background:transparent;color:var(--muted);white-space:nowrap}
.seg button[aria-pressed=true]{background:color-mix(in srgb,currentColor 18%,transparent);color:inherit}
[data-meter][data-severity=normal]{--bar:#D97757}
[data-meter][data-severity=warning]{--bar:var(--warning)}
[data-meter][data-severity=critical]{--bar:var(--critical)}
.bar i[data-severity]{background:var(--bar)}
.pct[data-severity=warning],.pct[data-severity=critical]{color:var(--bar)}
.pct.none{color:var(--muted)}
@media (prefers-reduced-motion:reduce){*{animation:none!important;transition:none!important}}
`;

	// Popups need an opaque surface, so they have to know which theme Claude is in.
	function syncTheme(host, source = host) {
		const { color, fontFamily } = getComputedStyle(source);
		const [r, g, b] = (color.match(/[\d.]+/g) || [255, 255, 255]).map(Number);
		// color(srgb ...) and oklch() report fractions; Chromium keeps rgb() for ordinary colors.
		const scale = /^rgb/.test(color) ? 255 : 1;
		host.dataset.theme = (0.299 * r + 0.587 * g + 0.114 * b) / scale < 0.5 ? 'light' : 'dark';
		if (source !== host) Object.assign(host.style, { color, fontFamily });
	}

	function root(host) {
		const shadow = host.attachShadow({ mode: 'open' });
		const style = document.createElement('style');
		style.textContent = styles + `
			:host{all:initial;display:block;color:inherit;font-family:inherit;line-height:normal;direction:ltr}
			:host,.w,.w *{-webkit-app-region:no-drag}
			button{pointer-events:auto}
			button svg{pointer-events:none}
			.live{padding-inline:var(--ccu-inset,2px);position:relative}
			.live.sidebar{padding-block:4px 8px}
			.live.sidebar .strip{flex-direction:column}
			.live.sidebar .head .ib:last-child{margin-right:-6px}
			.live.sidebar .message{padding-block:2px 4px}
			.live.header .strip,.live.composer .strip{align-items:center;gap:14px;height:32px}
			.live.header .row,.live.composer .row{display:flex}
			.live.header .bar{width:50px}
			.live.header .ib+.ib,.live.composer .ib+.ib{margin-left:-12px}
			.live.composer{width:min(100%,680px);min-width:0;padding-inline:12px 8px;container-type:inline-size}
			.live.composer .bar{width:72px}
			@container (max-width:520px){.live.composer .strip{gap:10px}.live.composer .bar{display:none}}
			@container (max-width:380px){.composer .time{display:none}}
			.status{font-size:12px}
			.status:empty{display:none}
			.live.header .status{position:absolute;top:100%;right:0;width:max-content;max-width:300px;margin-top:4px;padding:6px 10px;border:1px solid var(--line);border-radius:8px;background:var(--surface)}
			.live.header .status.quiet{width:1px;height:1px;padding:0;border:0;overflow:hidden;clip-path:inset(50%)}
			.ut-usage-notice{margin-bottom:6px;padding:8px 10px;border:1px solid var(--line);border-radius:8px;font-size:12px}
			.ut-usage-notice a{color:inherit}
			.live.header .ut-usage-notice{position:absolute;top:100%;right:0;width:280px;margin-top:4px;background:var(--surface)}
			.tip{position:fixed;inset:auto;margin:0;width:max-content;max-width:270px;padding:10px 12px;background:var(--surface);color:inherit;border:1px solid var(--line);border-radius:10px;box-shadow:0 8px 24px rgba(0,0,0,.28);font-size:12px;line-height:1.45;pointer-events:none}
			.tip:popover-open{display:flex;flex-direction:column;gap:6px}
			.tip.wide{width:270px}
			.tip .top,.tip .ends{display:flex;justify-content:space-between;gap:12px;align-items:baseline;font-variant-numeric:tabular-nums}
			.tip .top{font-size:13px;font-weight:500}
			.tip .top b{font-weight:500;white-space:nowrap}
			.tip .ends span+span,.tip small{color:var(--muted)}
			.tip small{font-size:11px}
			.ut-settings-row{display:flex;align-items:center;gap:10px;min-height:42px;box-sizing:border-box;padding-block:6px}
			.ut-settings-row-split,.ut-settings-switch-row{justify-content:space-between}
			.ut-settings-row-stack{flex-direction:column;align-items:stretch;gap:8px;padding-block:10px}
			.ut-settings-more{width:100%;padding-inline:0;border-width:1px 0 0;background:transparent;text-align:start}
			.ut-settings-more svg{flex:none;color:var(--muted);transition:transform .15s ease-out}
			.ut-settings-more[aria-expanded=true] svg{transform:rotate(90deg)}
			.ut-settings-row-label{min-width:0}
			.ut-settings-switch-row{position:relative;cursor:pointer}
			.ut-switch-input{position:absolute;opacity:0;width:1px;height:1px}
			.ut-switch{position:relative;flex:none;width:36px;height:20px;border-radius:10px;background:color-mix(in srgb,currentColor 28%,transparent)}
			.ut-switch::after{content:'';position:absolute;top:2px;left:2px;width:16px;height:16px;border-radius:50%;background:#fff;transition:transform .15s ease-out}
			.ut-switch-input:checked+.ut-switch{background:var(--blue)}
			.ut-switch-input:checked+.ut-switch::after{transform:translateX(16px)}
			.ut-switch-input:disabled+.ut-switch{opacity:.4}
			.ut-settings-btn{flex:none;min-height:30px;padding:0 11px;border-radius:8px;border:1px solid var(--line);background:transparent;font-size:12px}
			.ut-settings-btn:hover:not(:disabled){background:var(--fill)}
			.ut-settings-btn:disabled{opacity:.5;cursor:default}
			.ut-settings-btn-primary{background:var(--blue);border-color:var(--blue);color:#fff}
			.ut-settings-btn-primary:hover:not(:disabled){background:#2575c4}
			.ut-settings-select{max-width:170px;min-height:30px;padding:0 8px;border-radius:8px;border:1px solid var(--line);background:var(--surface);color:inherit;font:inherit;font-size:12px}
			.ut-settings-action-row,.ut-settings-update-links{display:flex;align-items:center;flex-wrap:wrap;gap:8px}
			.ut-settings-status{flex:1;font-size:12px}
			.ut-settings-inline-status,.ut-settings-hint,.ut-settings-update-notes{font-size:12px;color:var(--muted)}
			.ut-settings-link{color:var(--blue);font-size:12px}
			.ut-settings-row-note>*{flex:1}
			.ut-settings-update-callout{display:flex;flex-direction:column;gap:8px;padding-block:4px}
			.ut-settings-update-versions{display:flex;gap:8px;font-weight:500}
			.ut-settings-update-notes{max-height:72px;overflow:auto;white-space:pre-wrap}
			.ut-settings-update-progress-bar{height:4px;margin-top:8px;border-radius:2px;background:var(--line);overflow:hidden}
			.ut-settings-update-progress-fill{width:0;height:100%;background:var(--blue);transition:width .18s ease-out}
			.ut-settings-update-progress-text{margin-top:4px;font-size:12px}
			.ut-settings-log-view{max-height:180px;margin:0;padding:8px;overflow:auto;border:1px solid var(--line);border-radius:8px;font:11px/1.45 ui-monospace,Menlo,monospace;white-space:pre-wrap;word-break:break-word;user-select:text}
		`;
		shadow.append(style);
		return shadow;
	}

	function fragment(markup) {
		const template = document.createElement('template');
		template.innerHTML = markup;
		return template.content;
	}

	function strip(placement) {
		const node = fragment(placement === 'sidebar' ? sidebar : line).firstElementChild;
		for (const button of node.querySelectorAll('button')) button.type = 'button';
		const badge = node.querySelector('.pk');
		const note = node.querySelector('.message');
		const values = node.querySelectorAll('.pct');
		const fills = node.querySelectorAll('.bar i');
		const times = node.querySelectorAll('.time');
		const rows = [...node.querySelectorAll('.row')];

		// `message` replaces the bars while there is nothing to measure.
		function update({ meters, peak, message }) {
			badge.hidden = !peak;
			note.hidden = !message;
			note.textContent = message || '';
			rows.forEach((row, i) => {
				const meter = meters[i];
				const severity = getSeverity(meter.percent);
				const empty = meter.percent == null;
				row.hidden = !meter.visible || !!message;
				for (const el of [values[i], fills[i]]) {
					el.style.opacity = meter.retained ? '0.65' : '';
					el.setAttribute('data-severity', severity);
				}
				values[i].className = empty ? 'pct none' : 'pct';
				values[i].textContent = empty ? '–' : Math.round(meter.percent) + '%';
				values[i].setAttribute('aria-label', (i ? 'Weekly ' : 'Session ') + (empty ? 'no reading' : values[i].textContent));
				fills[i].style.width = Math.min(100, Math.max(0, meter.percent || 0)) + '%';
				times[i].textContent = meter.time;
			});
		}
		return { node, update, badge, groups: rows.map(row => [row]) };
	}

	return { root, syncTheme, strip, settings: () => fragment(settings).firstElementChild };
})();

// Hover card content. `bar` draws a full-width track with a label under each end.
// Claude reports percentages only, so there are no token totals here.
const PLAN_NAMES = { claude_free: 'Free plan', claude_pro: 'Pro plan', claude_team: 'Team plan',
	claude_max_5x: 'Max plan', claude_max_20x: 'Max plan' };

function usageTip(key, meter, tier) {
	const title = key === 'weekly' ? 'Weekly limit, 7 days' : 'Session limit, 5 hours';
	const lines = [];
	if (meter.time !== '–') lines.push(`Resets ${meter.reset}, in ${meter.time}`);
	else if (meter.reset !== '–') lines.push(meter.reset);
	if (meter.retained) lines.push(meter.retained);
	if (meter.percent == null) return { title, lines: ['No reading yet.', ...lines], note: null };

	const percent = Math.round(meter.percent);
	return {
		title,
		value: percent + '% used',
		bar: {
			meter: key, severity: getSeverity(meter.percent), percent: meter.percent,
			ends: [PLAN_NAMES[tier] || '', `${Math.max(0, 100 - percent)}% left`]
		},
		lines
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
	Settings: { title: 'Settings', lines: ['Move the counter, choose what it shows, and set alerts.'] }
};
const TIP_DELAY_MS = 250;
const REFRESH_FAILED = 'Could not refresh. Try again in a moment.';

const HEADER_BAR_FULL_WIDTH = 50;
const HEADER_BAR_MIN_WIDTH = 24;
const HEADER_FIRST_GUESS_WIDTH = 375;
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
		this.status = document.createElement('div');
		this.status.className = 'status';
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
					this.setStatus('Could not open usage settings.');
					Log('warn', 'Usage settings failed to open:', error);
				});
			} else if (action === 'Refresh') {
				this.refresh(button);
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
		if (kind === 'Refresh') return { title: 'Refresh', lines: ['Get the newest usage numbers from Claude.'], note: this.stamp };
		if (BUTTON_TIPS[kind]) return BUTTON_TIPS[kind];
		const i = FREE_PLAN_WINDOWS.indexOf(kind);
		const meter = this.meters?.[i];
		if (!meter) return null;
		return usageTip(kind, meter, this.ui.state.usageData?.subscriptionTier);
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

	setStatus(text) {
		this.status.textContent = text;
		// In the header the colored number already warns; a box below it would cover the chat.
		this.status.classList.toggle('quiet', text === this.warning);
	}

	async refresh(button) {
		button.disabled = true;
		button.setAttribute('aria-busy', 'true');
		this.setStatus(this.warning || '');
		try {
			const result = await sendBackgroundMessage({ type: 'refreshUsageData' });
			if (!result?.success || result.isLoadError) this.setStatus(REFRESH_FAILED);
		} catch {
			this.setStatus(REFRESH_FAILED);
		} finally {
			button.disabled = false;
			button.removeAttribute('aria-busy');
		}
	}

	// Line the counter up with the icons of Claude's own sidebar items.
	alignSidebar(anchor) {
		if (this.alignedTo === anchor?.insertAfter) return;
		const icon = anchor?.insertAfter?.querySelector?.('svg')?.getBoundingClientRect();
		const own = this.host.getBoundingClientRect?.();
		if (!icon?.width || !own?.width) return;
		this.alignedTo = anchor.insertAfter;
		this.content.style.setProperty('--ccu-inset', Math.max(0, Math.min(20, Math.round(icon.left - own.left))) + 'px');
	}

	setLayout(layout) {
		if (layout === this.layout) return;
		this.aimTip(null);
		this.layout = layout;
		this.view = CounterView.strip(layout);
		this.content.className = 'w live ' + layout;
		if (layout !== 'sidebar') {
			this.alignedTo = null;
			this.content.style.removeProperty('--ccu-inset');
		}
		this.content.replaceChildren(this.view.node);
		this.extra = document.createElement('div');
		this.extra.className = 'time';
		this.extra.style.textAlign = 'start';
		this.content.append(this.extra, this.status);
		if (this.ui.replyWarning) this.content.prepend(this.ui.replyWarning);
		this.setStatus(this.status.textContent);
		this.render();
	}

	render() {
		if (!this.view) return;
		if (this.host.isConnected) CounterView.syncTheme(this.host);
		const { usageData: data, sidebarDisplay: prefs, showPeakBadge, currentModel } = this.ui.state;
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
				hours + 'h ' + minutes % 60 + 'm') : '–';
			const reset = waiting ? localize('usage.starts_next_message') : minutes > 0 ? clock(limit.resetsAt, key === 'weekly') : '–';
			const retained = percent != null && limit.source && limit.readingAt
				? 'Last known reading, ' + clock(limit.readingAt, true) : null;
			return { visible: prefs[key] !== false, waiting, percent, time, reset, retained };
		});
		const peak = showPeakBadge && meters[0].percent != null && isPeakHours() && !data.isSpendingCredits(currentModel);
		this.stamp = data?.readingAt ? 'Last updated ' + clock(data.readingAt) : null;
		const shown = meters.filter(meter => meter.visible);
		// Say what is going on instead of drawing empty bars.
		const message = !shown.length || shown.some(meter => meter.percent != null) ? null
			: !data ? 'Loading usage…'
			: data.loadError ? 'Could not load usage. Press refresh.'
			: shown.some(meter => meter.waiting) ? 'Send a message to see your usage.' : 'No usage reported yet.';
		const model = { meters, peak, message };
		const key = JSON.stringify(model);
		const shape = JSON.stringify([peak, message, meters.map(meter => meter.visible)]);
		if (shape !== this.lastShape) {
			this.lastShape = shape;
			if (this.layout !== 'header') this.lastHeaderFullWidth = this.lastHeaderMinWidth = null;
		}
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
			this.setStatus(warning);
		}
		this.extra.hidden = !prefs.extraUsage || !data?.hasExtraUsageConfigured();
		if (!this.extra.hidden) this.extra.textContent = 'Extra usage $' + (data.extraUsage.usedCredits / 100).toFixed(2);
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
			this.lastHeaderHeight = this.view?.node?.offsetHeight || this.host.offsetHeight || this.lastHeaderHeight || 35;
			return { fullWidth, minWidth, height: this.lastHeaderHeight };
		}
		// Another layout's size says nothing about the header's. Guess low so the header is tried;
		// mount() then measures the real size and backs out before anything is painted.
		const fullWidth = this.lastHeaderFullWidth || HEADER_FIRST_GUESS_WIDTH;
		const minWidth = this.lastHeaderMinWidth || Math.max(0, fullWidth - 2 * (HEADER_BAR_FULL_WIDTH - HEADER_BAR_MIN_WIDTH));
		const height = this.lastHeaderHeight || 32;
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
		const wasFallback = !!this.headerFallbackActive || !this.lastHeaderFullWidth;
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
