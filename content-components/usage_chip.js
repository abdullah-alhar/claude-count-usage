'use strict';

class UsageChip {
	constructor(ui) {
		this.ui = ui;
		this.host = document.createElement('div');
		this.host.className = 'ut-chip-host';
		const shadow = this.host.attachShadow({ mode: 'open' });
		const css = document.createElement('link');
		css.rel = 'stylesheet';
		css.href = browser.runtime.getURL('tracker-styles.css');
		shadow.append(css);
		this.button = this.element('button', 'ccu-chip');
		this.button.type = 'button';
		this.button.setAttribute('aria-expanded', 'false');
		this.button.setAttribute('aria-controls', 'usage-details');
		this.button.setAttribute('aria-label', localize('sheet.details'));
		this.icon = this.element('span', 'ccu-chip-rings');
		this.caption = this.element('span');
		this.button.append(this.icon, this.caption);
		this.panel = this.element('section', 'ccu-popover');
		this.panel.id = 'usage-details';
		this.panel.popover = 'auto';
		this.panel.setAttribute('aria-label', localize('sheet.details'));
		shadow.append(this.button, this.panel);
		const header = this.element('header');
		this.peak = this.element('span', 'ccu-peak', localize('usage.peak'));
		const refresh = this.element('button', 'ccu-action', '↻');
		refresh.setAttribute('aria-label', localize('settings.refresh'));
		refresh.onclick = async () => {
			refresh.disabled = true;
			try {
				const result = await sendBackgroundMessage({ type: 'refreshUsageData' });
				if (!result?.success) this.status.textContent = localize('settings.refresh_error');
			} catch { this.status.textContent = localize('settings.refresh_error'); }
			finally { refresh.disabled = false; }
		};
		const settings = this.element('button', 'ccu-action', '⚙');
		settings.setAttribute('aria-label', localize('settings.title'));
		settings.onclick = () => {
			this.panel.hidePopover();
			const { top, left } = this.button.getBoundingClientRect();
			document.dispatchEvent(new CustomEvent('ut:toggleSettings', { detail: { position: { top, left } } }));
		};
		header.append(this.element('strong', '', localize('sheet.details')), this.peak, refresh, settings);
		this.grid = this.element('div', 'ccu-grid');
		this.extra = this.element('div', 'ccu-extra');
		this.status = this.element('span');
		this.plan = this.element('span');
		const footer = this.element('footer');
		footer.append(this.status, this.plan);
		this.panel.append(header, this.grid, this.extra, footer);
		this.button.popoverTargetElement = this.panel;
		this.button.onclick = event => {
			event.preventDefault();
			if (this.panel.matches(':popover-open')) this.panel.hidePopover();
			else {
				this.panel.showPopover();
				this.render();
				this.position();
			}
		};
		this.panel.addEventListener('toggle', () => {
			this.button.setAttribute('aria-expanded', String(this.panel.matches(':popover-open')));
		});
		window.addEventListener('resize', () => this.position());
		window.addEventListener('scroll', () => this.position(), true);
	}

	element(tag, className = '', text = '') {
		const el = document.createElement(tag);
		el.className = className;
		el.textContent = text;
		return el;
	}

	ring(percent, color, small = false) {
		const ns = 'http://www.w3.org/2000/svg';
		const size = small ? 24 : 84;
		const radius = small ? 10 : 34;
		const ring = document.createElementNS(ns, 'svg');
		ring.setAttribute('class', 'ccu-ring');
		ring.setAttribute('viewBox', '0 0 ' + size + ' ' + size);
		ring.setAttribute('aria-hidden', String(small));
		if (!small) ring.setAttribute('aria-label', percent == null ? '—' : Math.round(percent) + '%');
		for (const foreground of [false, true]) {
			const arc = document.createElementNS(ns, 'circle');
			arc.setAttribute('cx', size / 2);
			arc.setAttribute('cy', size / 2);
			arc.setAttribute('r', radius);
			arc.setAttribute('fill', 'none');
			arc.setAttribute('stroke', foreground ? color : '#2c2c32');
			arc.setAttribute('stroke-width', small ? 2.5 : 8);
			if (foreground) {
				arc.setAttribute('class', 'ccu-arc');
				arc.setAttribute('pathLength', 100);
				arc.setAttribute('stroke-dasharray', '100 100');
				arc.setAttribute('stroke-dashoffset', 100 - Math.min(100, Math.max(0, percent || 0)));
				arc.setAttribute('stroke-linecap', 'round');
				arc.setAttribute('transform', 'rotate(-90 ' + size/2 + ' ' + size/2 + ')');
				if (!percent) arc.setAttribute('stroke-opacity', 0);
			}
			ring.append(arc);
		}
		if (!small) {
			const label = document.createElementNS(ns, 'text');
			label.setAttribute('x', 42);
			label.setAttribute('y', 48);
			label.setAttribute('text-anchor', 'middle');
			label.textContent = percent == null ? '—' : Math.round(percent) + '%';
			ring.append(label);
		}
		return ring;
	}

	position() {
		if (!this.panel.matches(':popover-open')) return;
		const rect = this.button.getBoundingClientRect();
		const { offsetWidth: width, offsetHeight: height } = this.panel;
		this.panel.style.left = Math.max(8, Math.min(rect.right - width, window.innerWidth - width - 8)) + 'px';
		const top = rect.bottom + height + 14 <= window.innerHeight ? rect.bottom + 14 : rect.top - height - 10;
		this.panel.style.top = Math.max(8, Math.min(top, window.innerHeight - height - 8)) + 'px';
	}

	mount(placement) {
		const main = document.querySelector('main, [role="main"]') || document;
		const visible = (root, selector) => [...root.querySelectorAll(selector)].find(node =>
			node.getClientRects().length && getComputedStyle(node).visibility === 'visible' && !node.closest('aside, nav, [role="navigation"], [hidden], [inert], [aria-hidden="true"]'));
		let parent;
		let before = null;
		let style;
		if (placement === 'composer') {
			// The compact chat footer can be a sibling of main in split view.
			const prompt = '[data-testid="chat-input"], [aria-label="Write your prompt to Claude"], .ProseMirror';
			const editor = visible(document, prompt) || visible(main, 'textarea, [contenteditable="true"]') ||
				visible(document, 'textarea, [contenteditable="true"]');
			before = editor?.closest('form') || editor?.closest('fieldset, [data-testid="chat-input-container"], [data-testid="composer"]') ||
				editor?.closest('[data-testid="chat-input"]') || editor;
			parent = before?.parentElement;
			if (!parent) {
				// Claude mounts the editor asynchronously during navigation. Retry on the next layout change.
				return this.mount('header');
			}
			style = 'display:flex;justify-content:flex-end;flex:none;margin-block-end:6px';
		} else {
			const title = visible(document, '[data-testid="chat-title-split"]');
			parent = title?.closest('header, [role="banner"], [data-testid="chat-header"]') ||
				title?.closest('.flex-1')?.parentElement || visible(document, '[data-testid="chat-header"]');
			if (!parent && /\/chat\//.test(location.pathname)) parent = visible(main, 'header, [role="banner"]');
			// New chat has no conversation toolbar. Reserve the rightmost control slot for Claude.
			style = parent ? 'display:flex;width:max-content;flex:none;align-self:center;margin-inline-start:auto' :
				'position:fixed;inset-block-start:8px;inset-inline-end:56px;z-index:1000;width:max-content';
			parent ||= document.body;
		}
		this.host.style.cssText = style;
		if (this.host.parentElement !== parent || (before && this.host.nextElementSibling !== before)) {
			parent.insertBefore(this.host, before);
		}
	}

	render() {
		const { usageData: data, sidebarDisplay: prefs } = this.ui.state;
		const visible = key => isSidebarItemVisible(prefs, key);
		const limits = (data?.getActiveLimits() || []).filter(l => visible(l.key));
		if (data?.subscriptionTier === 'claude_free' && !data.loadError) {
			for (const key of FREE_PLAN_WINDOWS) {
				if (visible(key) && !limits.some(l => l.key === key)) limits.push({ key });
			}
		}
		const meters = limits.map(limit => {
			const waiting = isFreeWindowWaiting(data, limit);
			const percent = waiting || !Number.isFinite(limit.percentage) ? null : limit.percentage;
			const remaining = waiting ? '' : this.ui.usageSection.formatResetTime(limit.resetsAt).replace(/^⏱\s*/, '');
			const label = this.ui.usageSection.getLimitLabel(limit.key).replace(/[:：]\s*$/, '');
			const when = remaining && limit.resetsAt > Date.now() ? new Date(limit.resetsAt).toLocaleTimeString(localeForIntl(), {
				hour: '2-digit', minute: '2-digit', ...(limit.key === 'session' ? {} : { weekday: 'short' })
			}) : '';
			return { key: limit.key, label, percent, remaining, detail: waiting ? localize('usage.starts_next_message') : [remaining, when].filter(Boolean).join(' · '),
				color: limit.key === 'session' ? '#E8875F' : '#7FA3FF' };
		});
		const main = meters.find(m => m.key === 'session') || meters[0];
		const caption = main?.percent != null ? [Math.round(main.percent) + '%', main.remaining].filter(Boolean).join(' · ') : localize('usage.header');
		if (this.caption.textContent !== caption) this.caption.textContent = caption;
		const chipMeters = meters.filter(m => FREE_PLAN_WINDOWS.includes(m.key));
		const iconKey = JSON.stringify(chipMeters.map(m => [m.key, m.percent]));
		if (this.iconKey !== iconKey) {
			this.iconKey = iconKey;
			this.icon.replaceChildren(...chipMeters.map(m => this.ring(m.percent, m.color, true)));
		}
		this.button.setAttribute('aria-label', localize('sheet.details') + ' · ' + caption);
		if (!this.panel.matches(':popover-open')) return;
		const gridKey = JSON.stringify(meters);
		if (this.gridKey !== gridKey) {
			this.gridKey = gridKey;
			this.grid.replaceChildren(...meters.map(m => {
				const card = this.element('div', 'ccu-meter');
				card.append(this.ring(m.percent, m.color), this.element('strong', '', m.label), this.element('small', '', m.detail));
				return card;
			}));
		}
		this.peak.hidden = this.ui.elements.sidebar.peakIndicator.style.display === 'none';
		const extra = data?.hasExtraUsageConfigured() && visible('extraUsage');
		this.extra.hidden = !extra;
		if (extra) {
			const total = data.getExtraUsageEffectiveTotal();
			const used = data.extraUsage.usedCredits;
			const bar = this.element('progress');
			bar.max = Math.max(1, total);
			bar.value = used;
			this.extra.replaceChildren(this.element('span', '', this.ui.usageSection.getLimitLabel('extraUsage')),
				this.element('span', '', new Intl.NumberFormat(localeForIntl(), { style: 'currency', currency: 'USD' }).format(used / 100)), bar);
		}
		const stamp = data?.readingAt && new Date(data.readingAt).toLocaleTimeString(localeForIntl(), { hour: '2-digit', minute: '2-digit' });
		this.status.textContent = data?.loadError ? localize('settings.refresh_error') : stamp
			? localize(data.retainedReading ? 'sheet.retained' : 'sheet.updated') + ' · ' + stamp : localize('sheet.waiting');
		this.plan.textContent = data?.subscriptionTier?.replace(/^claude_/, '').replace(/_/g, ' ') || '';
		this.position();
	}
}
