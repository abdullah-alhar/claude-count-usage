/* global CONFIG, trackerStartupFailed, Log, ProgressBar, sendBackgroundMessage, getActiveOrgId,
   setupTooltip, getTooltipPortal, getResetTimeHTML, sleep, isMobileView, isCodePage, UsageData, isPeakHours,
   RED_WARNING, BLUE_HIGHLIGHT, SUCCESS_GREEN, getSeverityColor, SELECTORS, LayoutManager, mountToAnchor,
   localize, fmtNum, localeForIntl, onSsePartialUsage, shouldApplySseSession,
   SIDEBAR_DISPLAY_KEY, getSidebarDisplayPrefs, isSidebarItemVisible */
'use strict';

// A limit whose reset time has passed needs fresh data from the server to clear. The server does
// not always have it yet - it can keep reporting the window that just expired - so this retries on
// a backoff instead of asking once. Both bounds matter: asking once and giving up leaves the bar
// stuck on "Resetting..." forever if the request fails, and asking every frame turns a window the
// server hasn't rolled over yet into a request per second.
const EXPIRY_GRACE_MS = 10 * 1000;			// how far past the reset before client fallback asks
const EXPIRY_RETRY_BASE_MS = 30 * 1000;		// first retry delay, doubling per attempt
const EXPIRY_RETRY_MAX_MS = 5 * 60 * 1000;	// ceiling for that backoff

// The free plan's windows only exist while the completion stream says so: /usage reports nothing,
// and a window whose reset time has passed stays gone until the next message starts a new one.
// There is nothing to wait for or refresh in that state, so it is shown as "starts with your next
// message" rather than "Resetting..." (which never cleared) or an empty box.
const FREE_PLAN_WINDOWS = ['session', 'weekly'];

function isFreeWindowWaiting(usageData, limit) {
	if (usageData?.subscriptionTier !== 'claude_free' || usageData.loadError) return false;
	return !limit || !!(limit.resetsAt && limit.resetsAt <= Date.now());
}

// Usage section with multiple limit bars
class UsageSection {
	constructor() {
		this.elements = this.createElement();
		this.limitBars = new Map(); // limitKey -> { row, percentage, resetTime, progressBar }
		this.hiddenKeys = new Set(); // limit keys the user switched off in settings
		this.notice = null; // stand-in shown when the server reports no limits at all
	}

	createElement() {
		const container = document.createElement('div');
		container.className = 'ut-container';

		const barsContainer = document.createElement('div');
		barsContainer.className = 'ut-bars-container';

		container.appendChild(barsContainer);
		return { container, barsContainer };
	}

	createLimitBar(limitKey) {
		const row = document.createElement('div');
		row.className = 'ut-limit-row ut-mb-2';

		const topLine = document.createElement('div');
		topLine.className = 'text-text-000 ut-row ut-justify-between ut-mb-1 ut-select-none';
		topLine.style.whiteSpace = 'nowrap';

		const leftSide = document.createElement('div');
		leftSide.className = 'ut-row';

		const title = document.createElement('span');
		title.className = 'text-xs';
		title.textContent = this.getLimitLabel(limitKey);
		title.style.minWidth = '95px';
		title.style.display = 'inline-block';

		const percentage = document.createElement('span');
		percentage.className = 'text-xs';
		percentage.style.minWidth = '30px';

		leftSide.appendChild(title);
		leftSide.appendChild(percentage);

		const resetTime = document.createElement('div');
		resetTime.className = 'text-text-400 text-xs ut-limit-reset';

		topLine.appendChild(leftSide);
		topLine.appendChild(resetTime);

		const progressBar = new ProgressBar();

		row.appendChild(topLine);
		row.appendChild(progressBar.container);

		return { row, percentage, resetTime, progressBar };
	}

	getLimitLabel(limitKey) {
		const labelKeys = {
			session: 'usage.label_session',
			weekly: 'usage.label_weekly',
			sonnetWeekly: 'usage.label_sonnet_weekly',
			opusWeekly: 'usage.label_opus_weekly',
			fableWeekly: 'usage.label_fable_weekly',
			extraUsage: 'usage.label_extra'
		};
		return labelKeys[limitKey] ? localize(labelKeys[limitKey]) : limitKey;
	}

	render(usageData) {
		if (!usageData) return;

		const activeLimits = usageData.getActiveLimits();
		const { barsContainer } = this.elements;

		// Track which limits we've seen this render
		const seenKeys = new Set();

		for (const limit of activeLimits) {
			// Hidden bars are left out of seenKeys, so the teardown pass below removes them.
			if (this.hiddenKeys.has(limit.key)) continue;

			seenKeys.add(limit.key);
			let barElements = this.limitBars.get(limit.key);

			if (!barElements) {
				barElements = this.createLimitBar(limit.key);
				this.limitBars.set(limit.key, barElements);
				barsContainer.appendChild(barElements.row);
			}

			const { percentage, resetTime, progressBar } = barElements;

			progressBar.updateProgress(limit.percentage, 100);

			// Override tooltip with estimated token values
			let cap = CONFIG.ESTIMATED_CAPS?.[usageData.subscriptionTier]?.[limit.key];
			if (limit.key === 'session' && isPeakHours()) cap = cap / CONFIG.PEAK_SESSION_MULTIPLIER;
			if (cap) {
				const used = Math.round((limit.percentage / 100) * cap);
				progressBar.tooltip.textContent = localize('usage.tooltip_tokens', { used: fmtNum(used), cap: fmtNum(cap), pct: limit.percentage.toFixed(0) });
			} else {
				progressBar.tooltip.textContent = localize('usage.tooltip_pct_used', { pct: limit.percentage.toFixed(0) });
			}

			if (isFreeWindowWaiting(usageData, limit)) {
				this.renderWaitingRow(barElements);
				continue;
			}

			const isResetting = limit.resetsAt && limit.resetsAt <= Date.now();
			const color = isResetting ? SUCCESS_GREEN : getSeverityColor(limit.percentage);
			percentage.textContent = isResetting ? '—' : `${limit.percentage.toFixed(0)}%`;
			percentage.style.color = color;

			resetTime.innerHTML = this.formatResetTime(limit.resetsAt);
		}

		// Free plan: always show both windows. One that isn't running (never started, or reset)
		// gets a row saying the next message starts it, instead of silently disappearing. A failed
		// fetch is not the free plan, though - the notice below has to show the error.
		if (usageData.subscriptionTier === 'claude_free' && !usageData.loadError) {
			for (const key of FREE_PLAN_WINDOWS) {
				if (seenKeys.has(key) || this.hiddenKeys.has(key)) continue;
				seenKeys.add(key);
				let barElements = this.limitBars.get(key);
				if (!barElements) {
					barElements = this.createLimitBar(key);
					this.limitBars.set(key, barElements);
					barsContainer.appendChild(barElements.row);
				}
				this.renderWaitingRow(barElements);
			}
		}

		// Extra usage bar (shown whenever extra usage is set up, even before limits are maxed —
		// credits can be spent before normal usage runs out)
		if (usageData.hasExtraUsageConfigured() && !this.hiddenKeys.has('extraUsage')) {
			seenKeys.add('extraUsage');
			let barElements = this.limitBars.get('extraUsage');

			if (!barElements) {
				barElements = this.createLimitBar('extraUsage');
				this.limitBars.set('extraUsage', barElements);
				barsContainer.appendChild(barElements.row);
			}

			const { percentage, resetTime, progressBar } = barElements;
			const effectiveTotal = usageData.getExtraUsageEffectiveTotal();
			const used = usageData.extraUsage.usedCredits;
			const pct = effectiveTotal > 0 ? (used / effectiveTotal) * 100 : 0;

			progressBar.updateProgress(pct, 100);

			const usedDollars = (used / 100).toFixed(2);
			const totalDollars = (effectiveTotal / 100).toFixed(2);
			progressBar.tooltip.textContent = localize('usage.tooltip_dollars', { used: usedDollars, total: totalDollars });

			const color = getSeverityColor(pct);
			percentage.textContent = `${pct.toFixed(0)}%`;
			percentage.style.color = color;

			resetTime.innerHTML = '';
		}

		// Remove bars for limits no longer active
		for (const [key, barElements] of this.limitBars) {
			if (!seenKeys.has(key)) {
				barElements.row.remove();
				this.limitBars.delete(key);
			}
		}

		// Re-append in limit order (seenKeys keeps insertion order). Without this a bar switched
		// back on in settings is appended at the end instead of returning to its old position.
		for (const key of seenKeys) {
			barsContainer.appendChild(this.limitBars.get(key).row);
		}

		this.renderNotice(usageData);
		const sendAt = typeof networkTrace !== 'undefined' && networkTrace.lastSendAt;
		const showAge = sendAt || usageData.loadError || usageData.subscriptionTier === 'claude_free';
		if (showAge && (sendAt || activeLimits.length || usageData.hasExtraUsageConfigured())) {
			if (!this.ageLabel) {
				this.ageLabel = document.createElement('small');
				this.ageLabel.className = 'text-text-400 text-xs';
			}
			const time = usageData.readingAt && new Date(usageData.readingAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
			const retained = usageData.subscriptionTier === 'claude_free' && (sendAt
				? !(usageData.readingAt >= sendAt) : usageData.retainedReading);
			const prefix = usageData.loadError ? 'Stale · ' : retained && time ? 'Last known value · ' : '';
			this.ageLabel.textContent = prefix + (time ? 'Updated ' + time : 'No usage reading yet');
			barsContainer.appendChild(this.ageLabel);
		} else if (this.ageLabel) {
			this.ageLabel.remove();
			this.ageLabel = null;
		}
	}

	// With nothing to draw the section is just a header sitting on top of the footers, which reads
	// as the extension being broken rather than as claude.ai reporting nothing. Say which it is.
	//
	// Keyed off hasNoReportedUsage() rather than "no rows were drawn": switching every bar off in
	// settings also empties the container, and that user must not be told the server reports
	// nothing. Appended last so it can never land between bars.
	renderWaitingRow({ percentage, resetTime, progressBar }) {
		progressBar.updateProgress(0, 100);
		progressBar.tooltip.textContent = localize('usage.starts_next_message');
		percentage.textContent = '—';
		percentage.style.color = '';
		resetTime.textContent = localize('usage.starts_next_message');
	}

	renderNotice(usageData) {
		// The free plan's waiting rows (see render) already say what is going on - but only when
		// the fetch actually succeeded. A failed fetch on a free account is an error, not a plan.
		const freeRowsShown = usageData.subscriptionTier === 'claude_free' && !usageData.loadError;
		if (!usageData.hasNoReportedUsage() || freeRowsShown) {
			if (this.notice) {
				this.notice.remove();
				this.notice = null;
			}
			return;
		}

		if (!this.notice) {
			this.notice = document.createElement('div');
			this.elements.barsContainer.appendChild(this.notice);
		}

		this.notice.className = 'ut-usage-notice ut-usage-notice-error text-xs';
		const warningTitle = document.createElement('div');
		warningTitle.className = 'ut-usage-error-title';
		warningTitle.textContent = usageData.loadError
			? localize('usage.fetch_failed', { error: usageData.errorDetails || 'unknown error' })
			: localize('usage.limits_unavailable');
		this.notice.replaceChildren(warningTitle);
	}

	formatResetTime(timestamp) {
		if (!timestamp) return '';
		const diff = timestamp - Date.now();
		if (diff <= 0) return `<span style="color: ${SUCCESS_GREEN}">${localize('common.resetting')}</span>`;

		const hours = Math.floor(diff / (1000 * 60 * 60));
		const minutes = Math.floor((diff % (1000 * 60 * 60)) / (1000 * 60));

		if (hours >= 24) {
			const days = Math.floor(hours / 24);
			const remainingHours = hours % 24;
			return `⏱ ${localize('time.dh', { d: days, h: remainingHours })}`;
		}
		if (hours === 0) {
			return `⏱ ${localize('time.m', { m: minutes })}`;
		}
		return `⏱ ${localize('time.hm', { h: hours, m: minutes })}`;
	}

	renderResetTimes(usageData) {
		if (!usageData) return;

		for (const limit of usageData.getActiveLimits()) {
			const barElements = this.limitBars.get(limit.key);
			if (barElements) {
				if (isFreeWindowWaiting(usageData, limit)) {
					this.renderWaitingRow(barElements);
					continue;
				}
				const isResetting = limit.resetsAt && limit.resetsAt <= Date.now();
				barElements.resetTime.innerHTML = this.formatResetTime(limit.resetsAt);
				if (isResetting) {
					barElements.percentage.textContent = '—';
					barElements.percentage.style.color = SUCCESS_GREEN;
				}
			}
		}
	}
}

// Usage UI actor - owns sidebar and chat area usage displays
class UsageUI {
	constructor() {
		// State
		this.state = {
			usageData: null,
			currentModel: null,
			// limitKey -> { requestedAt, attempts } for expired limits we've asked to refresh.
			// Cleared for a limit once its reset time is in the future again.
			expiryRefreshes: new Map(),
			// { requestedAt, attempts } while a failed /usage fetch is being retried on the same
			// backoff. Cleared as soon as a good response arrives.
			loadErrorRefresh: null,
			collapsed: false,
			sidebarDisplay: {},
		};

		// Element references
		this.elements = {
			sidebar: null,
			tooltips: null,
		};

		// Sub-component
		this.usageSection = null;

		this.uiReady = false;
		this.pendingUpdate = null;

		this.lastUpdateTime = 0;
		this.updateInterval = 1000;
		this.wasPeakHours = isPeakHours();


		this.setupMessageListener();
		this.init();
	}

	// ========== SETUP ==========

	setupMessageListener() {
		browser.runtime.onMessage.addListener((message) => {
			if (message.type === 'updateUsage') {
				const msgOrgId = message.data.usageData?.orgId;
				const myOrgId = getActiveOrgId();
				if (msgOrgId && myOrgId && msgOrgId !== myOrgId) return;
				this.handleUsageUpdate(message.data.usageData);
				this.checkReplyUsage(message.data);
			}
		});

		onSsePartialUsage((update) => this.handleSsePartialUsage(update));

		// Keep the collapsed state and the display toggles in sync across tabs. The settings card
		// writes storage from this same page, so this doubles as the in-page live-update path.
		browser.storage.onChanged.addListener((changes, area) => {
			if (area !== 'local') return;

			if (changes.usageSectionCollapsed) {
				const collapsed = changes.usageSectionCollapsed.newValue === true;
				if (this.uiReady && collapsed !== this.state.collapsed) {
					this.setCollapsed(collapsed, false);
				}
			}

			if (changes[SIDEBAR_DISPLAY_KEY] && this.uiReady) {
				this.state.sidebarDisplay = changes[SIDEBAR_DISPLAY_KEY].newValue || {};
				this.applySidebarDisplay();
			}
		});
	}

	async init() {
		await Log('UsageUI: Initializing...');

		while (!CONFIG) {
			if (trackerStartupFailed) return;
			await sleep(100);
		}

		const stored = await browser.storage.local.get('usageSectionCollapsed');
		this.state.collapsed = stored.usageSectionCollapsed === true;
		this.state.sidebarDisplay = await getSidebarDisplayPrefs();

		this.usageSection = new UsageSection();
		this.elements.sidebar = await this.createSidebarElements();
		this.elements.tooltips = this.createTooltips();
		this.attachTooltips();
		this.setCollapsed(this.state.collapsed, false);
		this.applySidebarDisplay();

		this.uiReady = true;
		await Log('UsageUI: Ready');

		// Process pending update (only most recent matters)
		if (this.pendingUpdate) {
			this.state.usageData = UsageData.fromJSON(this.pendingUpdate);
			this.pendingUpdate = null;
			this.renderAll();
		}

		this.startUpdateLoop();
	}

	// ========== CREATE (pure DOM construction) ==========

	async createSidebarElements() {
		const container = document.createElement('div');
		container.className = 'ut-usage-sidebar flex flex-col mb-6';
		container.setAttribute('data-ccu-sidebar-widget', '');

		const { header, toggle, peakIndicator } = this.createHeader();
		const content = document.createElement('div');
		content.className = 'ut-usage-sidebar-content flex min-h-0 flex-col pl-2';

		const sectionsContainer = document.createElement('ul');
		sectionsContainer.className = '-mx-1.5 flex flex-1 flex-col px-1.5 gap-px';
		sectionsContainer.appendChild(this.usageSection.elements.container);
		content.appendChild(sectionsContainer);

		// No promotional footers — usage bars only

		container.appendChild(header);
		container.appendChild(content);

		const elements = { container, content, toggle, peakIndicator };
		toggle.addEventListener('click', () => this.setCollapsed(!this.state.collapsed));

		return elements;
	}

	createHeader() {
		const header = document.createElement('div');
		header.className = 'ut-row ut-justify-between';

		// Collapse toggle - mirrors the site's own sidebar section headers (label + chevron
		// that only shows on hover while expanded, and stays visible while collapsed).
		const toggle = document.createElement('button');
		toggle.type = 'button';
		toggle.className = 'ut-usage-toggle';
		toggle.setAttribute('aria-expanded', String(!this.state.collapsed));

		const title = document.createElement('h3');
		title.textContent = localize('usage.header');
		title.className = 'text-text-500 text-xs select-none';

		const chevron = document.createElement('span');
		chevron.className = 'ut-collapse-chevron text-text-500';
		chevron.setAttribute('aria-hidden', 'true');
		chevron.innerHTML = `
			<svg xmlns="http://www.w3.org/2000/svg" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">
				<path d="M9 18l6-6-6-6"/>
			</svg>
		`;

		toggle.appendChild(title);
		toggle.appendChild(chevron);

		const settingsButton = document.createElement('button');
		settingsButton.className = 'ut-button ut-button-icon hover:bg-bg-400 hover:text-text-100';
		settingsButton.style.color = BLUE_HIGHLIGHT;
		settingsButton.style.padding = '0';
		settingsButton.style.width = '1rem';
		settingsButton.style.height = '1rem';
		settingsButton.innerHTML = `
			<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" fill="currentColor" viewBox="0 0 24 24">
				<path d="M19.43 12.98c.04-.32.07-.64.07-.98 0-.34-.03-.66-.07-.98l2.11-1.65c.19-.15.24-.42.12-.64l-2-3.46c-.12-.22-.39-.3-.61-.22l-2.49 1c-.52-.4-1.08-.73-1.69-.98l-.38-2.65C14.46 2.18 14.25 2 14 2h-4c-.25 0-.46.18-.49.42l-.38 2.65c-.61.25-1.17.59-1.69.98l-2.49-1c-.23-.09-.49 0-.61.22l-2 3.46c-.13.22-.07.49.12.64l2.11 1.65c-.04.32-.07.65-.07.98 0 .33.03.66.07.98l-2.11 1.65c-.19.15-.24.42-.12.64l2 3.46c.12.22.39.3.61.22l2.49-1c.52.4 1.08.73 1.69.98l.38 2.65c.03.24.24.42.49.42h4c.25 0 .46-.18.49-.42l.38-2.65c.61-.25 1.17-.59 1.69-.98l2.49 1c.23.09.49 0 .61-.22l2-3.46c.12-.22.07-.49-.12-.64l-2.11-1.65zM12 15.5c-1.93 0-3.5-1.57-3.5-3.5s1.57-3.5 3.5-3.5 3.5 1.57 3.5 3.5-1.57 3.5-3.5 3.5z"/>
			</svg>
		`;

		settingsButton.addEventListener('click', () => {
			const buttonRect = settingsButton.getBoundingClientRect();
			document.dispatchEvent(new CustomEvent('ut:toggleSettings', {
				detail: { position: { top: buttonRect.top - 5, left: buttonRect.right + 5 } }
			}));
		});

		// Peak hours indicator
		const peakIndicator = document.createElement('div');
		peakIndicator.className = 'text-text-400 text-xs';
		peakIndicator.style.cssText = `color: ${RED_WARNING}; font-weight: bold; margin-right: 8px; display: none; user-select: none;`;
		peakIndicator.textContent = localize('usage.peak');

		const actions = document.createElement('div');
		actions.className = 'ut-row';
		actions.appendChild(peakIndicator);
		actions.appendChild(settingsButton);

		header.appendChild(toggle);
		header.appendChild(actions);
		return { header, toggle, peakIndicator };
	}

	// Push the display prefs into the DOM. Hidden bars drop out of the next render (the section's
	// teardown pass removes their rows), and re-checking one rebuilds it on the render after that.
	applySidebarDisplay() {
		const prefs = this.state.sidebarDisplay;

		this.usageSection.hiddenKeys = new Set(
			Object.keys(prefs).filter(key => !isSidebarItemVisible(prefs, key))
		);

		// No desktop/promotional footer in this build.

		if (this.state.usageData) this.renderAll();
	}

	// Keys the settings card builds its checkbox list from, ignoring the hide prefs.
	//
	// Limits are listed only when the account actually has them — an account's set of limit bars
	// is fixed by its tier, so a toggle for one it never gets would be dead UI. Extra usage is
	// different: it's a baseline switch, always offered, because the credits bar appears the
	// moment extra usage is enabled and someone who never wants to see it should be able to say
	// so in advance. Off means never; on means show it if and when it becomes relevant.
	availableLimitKeys() {
		const keys = new Set(['session', 'weekly']);
		const usageData = this.state.usageData;
		if (usageData) {
			for (const limit of usageData.getActiveLimits()) {
				keys.add(limit.key);
			}
		}
		keys.add('extraUsage');
		return Array.from(keys);
	}

	setCollapsed(collapsed, persist = true) {
		this.state.collapsed = collapsed;

		const { container, content, toggle } = this.elements.sidebar;
		content.style.display = collapsed ? 'none' : '';
		// mb-6 exists to separate the bars from the recents list; with nothing below the
		// header there's nothing to separate, so claw the space back.
		container.style.marginBottom = collapsed ? '0.5rem' : '';
		container.classList.toggle('ut-collapsed', collapsed);
		toggle.setAttribute('aria-expanded', String(!collapsed));

		if (persist) browser.storage.local.set({ usageSectionCollapsed: collapsed });
	}

	createTooltips() {
		const create = (text) => {
			const tooltip = document.createElement('div');
			tooltip.className = 'bg-[var(--cds-tooltip-bg)] text-[var(--cds-tooltip-fg)] ut-tooltip font-normal font-ui shadow-sm dark:shadow-panel-sm';
			tooltip.textContent = text;
			tooltip.style.maxWidth = '400px';
			tooltip.style.textAlign = 'left';
			tooltip.style.whiteSpace = 'pre-line';
			getTooltipPortal().appendChild(tooltip);
			return tooltip;
		};

		// Convert peak hours (1pm-7pm GMT) to user's local timezone
		const formatLocal = (utcHour) => {
			const d = new Date();
			d.setUTCHours(utcHour, 0, 0, 0);
			return d.toLocaleTimeString(localeForIntl(), { hour: 'numeric', minute: '2-digit' });
		};
		const peakStart = formatLocal(12);
		const peakEnd = formatLocal(18);

		return {
			peak: create(localize('usage.tooltip_peak', { start: peakStart, end: peakEnd })),
		};
	}

	attachTooltips() {
		setupTooltip(this.elements.sidebar.peakIndicator, this.elements.tooltips.peak);
	}

	// ========== MOUNT (attach to page) ==========

	mountSidebar() {
		const anchor = LayoutManager.getAnchor('sidebar');
		if (!anchor) return false;
		const widget = this.elements.sidebar.container;
		if (this.sidebarRoot !== anchor.sidebar) this.observeSidebar(anchor.sidebar);
		const mounted = anchor.sidebar.querySelector('[data-ccu-sidebar-widget]');
		if (mounted && mounted !== widget) return true;

		widget.setAttribute('data-ccu-sidebar-placement', anchor.label ? 'nav' : 'legacy');
		if (!anchor.label) {
			widget.style.paddingInlineStart = '';
			widget.style.paddingInlineEnd = '';
		}
		const label = anchor.label ? `after ${anchor.label}` : 'legacy placement';
		if (this.sidebarAnchorLabel !== label || !widget.isConnected) {
			this.sidebarAnchorLabel = label;
			Log(`UsageUI: Sidebar anchor: ${label}`);
		}
		return mountToAnchor(widget, anchor);
	}

	observeSidebar(sidebar) {
		this.sidebarObserver?.disconnect();
		clearTimeout(this.sidebarMountTimer);
		this.sidebarRoot = sidebar;
		const widget = this.elements.sidebar.container;
		this.sidebarObserver = new MutationObserver(records => {
			const changed = records.some(record => !widget.contains(record.target) &&
				(record.removedNodes.length || [...record.addedNodes].some(node => node !== widget)));
			if (!changed) return;
			clearTimeout(this.sidebarMountTimer);
			this.sidebarMountTimer = setTimeout(() => this.mountSidebar(), 75);
		});
		this.sidebarObserver.observe(sidebar, { childList: true, subtree: true });
	}

	// ========== RENDER (state → DOM) ==========

	renderAll() {
		this.renderSidebar();
	}

	renderSidebar() {
		const { usageData } = this.state;
		if (!usageData) return;
		const session = usageData.limits.session;
		const showPeak = session && isPeakHours() && !isFreeWindowWaiting(usageData, session)
			&& !usageData.isSpendingCredits(this.state.currentModel);
		this.elements.sidebar.peakIndicator.style.display = showPeak ? '' : 'none';
		this.usageSection.render(usageData);
	}

	renderResetTimes() {
		const { usageData } = this.state;
		if (!usageData) return;

		// Sidebar
		this.usageSection.renderResetTimes(usageData);
		if (isFreeWindowWaiting(usageData, usageData.limits.session)) {
			this.elements.sidebar.peakIndicator.style.display = 'none';
		}
	}

	// ========== MESSAGE HANDLERS ==========

	handleUsageUpdate(usageDataJSON) {
		if (!this.uiReady) {
			Log('UsageUI: Not ready, queueing update');
			this.pendingUpdate = usageDataJSON;
			return;
		}

		this.state.usageData = UsageData.fromJSON(usageDataJSON);
		this.renderAll();
	}

	// Session usage read straight off the completion stream, about a second ahead of the full
	// fetch. Overwrites the one field it knows and leaves everything else alone; if no usage has
	// arrived yet there is nothing to overwrite, so we just wait for the full fetch.
	// On the free plan the stream is the only source for the weekly window too, so it is applied
	// here as well instead of waiting for the background round trip (up to the post-stream
	// cooldown). Paid plans keep taking weekly from /usage, which the stream's 7d can differ from.
	handleSsePartialUsage({ session, weekly, replyCompleted }) {
		if (session) this.clearReplyWarning();
		else if (replyCompleted) this.replyAwaitingUsage = { at: Date.now(), orgId: getActiveOrgId() };
		if (!this.uiReady || !this.state.usageData) return;
		const limits = this.state.usageData.limits;
		let changed = false;
		if (session && shouldApplySseSession(limits.session, session)) {
			limits.session = session;
			changed = true;
		}
		if (weekly && this.state.usageData.subscriptionTier === 'claude_free' && shouldApplySseSession(limits.weekly, weekly)) {
			limits.weekly = weekly;
			changed = true;
		}
		if (changed) {
			this.state.usageData.readingAt = Date.now();
			this.state.usageData.retainedReading = false;
			this.renderAll();
		}
	}

	clearReplyWarning() {
		this.replyAwaitingUsage = null;
		this.replyWarning?.remove();
		this.replyWarning = null;
	}

	checkReplyUsage({ usageData, refreshStartedAt, sessionFromCache }) {
		if (!this.replyAwaitingUsage) return;
		if (this.replyAwaitingUsage.orgId !== getActiveOrgId()) {
			this.clearReplyWarning();
			return;
		}
		if (!this.uiReady || refreshStartedAt < this.replyAwaitingUsage.at || !refreshStartedAt) return;
		const session = usageData.limits?.session;
		if ((!sessionFromCache && session && (!session.resetsAt || session.resetsAt > Date.now()))
			|| this.state.usageData?.isSpendingCredits(this.state.currentModel)) {
			this.clearReplyWarning();
			return;
		}
		if (this.replyWarning) return;
		const reason = usageData.loadError ? 'The usage refresh failed after the reply.'
			: 'The completed reply and follow-up refresh supplied no fresh session reading.';
		this.replyWarning = createTrackerErrorNotice('Session usage unavailable after reply',
			'Claude replied, but the tracker couldn’t confirm your session usage. Check the debug log in Usage settings.',
			reason, 'usage');
		this.elements.sidebar.content.prepend(this.replyWarning);
	}

	// ========== CHECKS ==========

	checkExpiredLimits() {
		const { usageData } = this.state;
		if (!usageData) return;

		const now = Date.now();
		const activeLimits = usageData.getActiveLimits();

		// Forget limits that are no longer reported, so their records can't suppress a later request.
		const activeKeys = new Set(activeLimits.map(limit => limit.key));
		for (const key of this.state.expiryRefreshes.keys()) {
			if (!activeKeys.has(key)) this.state.expiryRefreshes.delete(key);
		}

		for (const limit of activeLimits) {
			if (!limit.resetsAt || limit.resetsAt > now - EXPIRY_GRACE_MS) {
				// Not expired - the window rolled over (or never lapsed), so drop any backoff and let
				// the next expiry ask immediately.
				this.state.expiryRefreshes.delete(limit.key);
				continue;
			}

			// Note the backoff is per limit, not per reset timestamp: a server that hands back a
			// *different* still-expired timestamp each time is exactly the case we must not answer
			// with a request per frame. Only a reset time that has actually moved into the future
			// (handled above) earns an immediate request.
			const previous = this.state.expiryRefreshes.get(limit.key);
			if (previous) {
				const wait = Math.min(EXPIRY_RETRY_BASE_MS * 2 ** previous.attempts, EXPIRY_RETRY_MAX_MS);
				if (now - previous.requestedAt < wait) continue;
				previous.requestedAt = now;
				previous.attempts++;
			} else {
				this.state.expiryRefreshes.set(limit.key, { requestedAt: now, attempts: 0 });
			}

			Log(`UsageUI: Limit "${limit.key}" expired, requesting fresh data`);
			sendBackgroundMessage({ type: 'requestData' }).catch(async (error) => {
				// The request never reached the background (or it threw). Undo the attempt bump so we
				// keep retrying at the base interval instead of backing off toward the ceiling - a
				// failed request tells us nothing about whether the server has rolled the window over.
				const record = this.state.expiryRefreshes.get(limit.key);
				if (record && record.attempts > 0) record.attempts--;
				await Log("warn", `UsageUI: Refresh request for expired limit "${limit.key}" failed:`, error);
			});
			return; // one request is enough, it fetches all limits
		}
	}

	// A failed /usage leaves nothing to draw until a later request succeeds, so retry it on the
	// same backoff rails as an expired window. A good response clears the record, which is what
	// stops the retries.
	checkLoadError() {
		const { usageData } = this.state;
		if (!usageData) return;

		if (!usageData.loadError) {
			this.state.loadErrorRefresh = null;
			return;
		}

		const now = Date.now();
		const previous = this.state.loadErrorRefresh;
		if (previous) {
			const wait = Math.min(EXPIRY_RETRY_BASE_MS * 2 ** previous.attempts, EXPIRY_RETRY_MAX_MS);
			if (now - previous.requestedAt < wait) return;
			previous.requestedAt = now;
			previous.attempts++;
		} else {
			this.state.loadErrorRefresh = { requestedAt: now, attempts: 0 };
		}

		Log('UsageUI: Usage data failed to load, requesting fresh data');
		sendBackgroundMessage({ type: 'requestData' }).catch(async (error) => {
			// As with expired limits, a request that never reached the background should retry at
			// the base interval rather than back off toward the ceiling.
			const record = this.state.loadErrorRefresh;
			if (record && record.attempts > 0) record.attempts--;
			await Log("warn", "UsageUI: Refresh request after a usage load failure failed:", error);
		});
	}

	checkModelChange() {
		const modelSelector = document.querySelector(SELECTORS.MODEL_SELECTOR);
		const modelName = modelSelector?.textContent?.trim() || null;

		if (modelName && modelName !== this.state.currentModel) {
			this.state.currentModel = modelName;
			this.renderSidebar();
		}
	}

	checkPeakHoursChange() {
		const peak = isPeakHours();
		if (peak !== this.wasPeakHours) {
			this.wasPeakHours = peak;
			this.renderSidebar();
		}
	}

	// ========== UPDATE LOOP ==========

	startUpdateLoop() {
		// Debounced mount — only re-insert elements when the DOM actually
		// needs it, not on every tick. Prevents the up/down glitch.
		// Also rate-limited: the observer fires on every DOM change, and while claude.ai is
		// rendering that is every frame. Each mount walks the sidebar and reads layout, so running
		// it per frame slowed the page's own rendering. A quiet page still re-mounts on the next frame.
		const MIN_MOUNT_GAP_MS = 150;
		let mountPending = false;
		let lastMountAt = 0;
		const scheduledMount = () => {
			if (mountPending) return;
			mountPending = true;
			const mount = () => requestAnimationFrame(() => {
				mountPending = false;
				lastMountAt = Date.now();
				if (!this.sidebarRoot?.isConnected) this.mountSidebar();
			});
			const wait = MIN_MOUNT_GAP_MS - (Date.now() - lastMountAt);
			if (wait > 0) setTimeout(mount, wait);
			else mount();
		};

		// Watch for layout shifts so we can re-anchor after Claude re-renders
		const domObserver = new MutationObserver(() => scheduledMount());
		domObserver.observe(document.body, { childList: true, subtree: true });

		// Initial mount
		scheduledMount();

		// Separate 1-second tick for counters / model checks only — no DOM moves here
		const update = async (timestamp) => {
			if (timestamp - this.lastUpdateTime >= this.updateInterval) {
				this.lastUpdateTime = timestamp;
				this.renderResetTimes();
				this.checkExpiredLimits();
				this.checkLoadError();
				this.checkModelChange();
				this.checkPeakHoursChange();
			}
			requestAnimationFrame(update);
		};
		requestAnimationFrame(update);
	}
}

// Self-initialize
const usageUI = new UsageUI();