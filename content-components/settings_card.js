/* global sendBackgroundMessage, Log, BLUE_HIGHLIGHT, SUCCESS_GREEN, RED_WARNING,
   SIDEBAR_DISPLAY_KEY, getSidebarDisplayPrefs, isSidebarItemVisible, setSidebarDisplayPref,
   localize, localeForIntl, applyLocale, usageUI, isElectron, collectLayoutDiagnostics */
'use strict';

// Compact settings and the existing advanced diagnostics and update controls.

// Native names are deliberately not localized: people look for their own language by its own name.
const LANGUAGE_NAMES = {
	'en': 'English',
	'fr': 'Français',
	'de': 'Deutsch',
	'hi': 'हिन्दी',
	'id': 'Bahasa Indonesia',
	'it': 'Italiano',
	'ja': '日本語',
	'ko': '한국어',
	'pt-BR': 'Português (Brasil)',
	'es': 'Español'
};

// Release links come from the GitHub API response. Only ever render github.com https URLs as links,
// so a malformed or hostile payload can't turn into a javascript: or off-site link.
function isSafeReleaseUrl(url) {
	return typeof url === 'string' && /^https:\/\/github\.com\//.test(url);
}

function formatRelativeTime(timestamp) {
	const diffSeconds = Math.round((timestamp - Date.now()) / 1000);
	const units = [['day', 86400], ['hour', 3600], ['minute', 60]];
	try {
		const rtf = new Intl.RelativeTimeFormat(localeForIntl(), { numeric: 'auto' });
		for (const [unit, seconds] of units) {
			if (Math.abs(diffSeconds) >= seconds) return rtf.format(Math.round(diffSeconds / seconds), unit);
		}
		return rtf.format(0, 'minute');
	} catch (e) {
		return new Date(timestamp).toLocaleString();
	}
}

function detectInstallPlatform() {
	const ua = (typeof navigator !== 'undefined' && navigator.userAgent) || '';
	if (/Mac/i.test(ua)) return 'mac';
	if (/Win/i.test(ua)) return 'windows';
	return 'other';
}

class SettingsCard {
	constructor() {
		this.isOpen = false;
		this.elements = null;
		this.lastStatus = null;
		this.updateAction = null;
		this.updateProgress = null;
		this._onUpdateState = (event) => this.renderUpdateProgress(event.detail || {});
		if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
			window.addEventListener('ccuUpdateState', this._onUpdateState);
		}
		this._onEsc = (e) => { if (e.key === 'Escape') this.close(); };
		this._onClickOutside = (e) => {
			if (this.elements && !e.composedPath().includes(this.host) && !e.composedPath().includes(usageUI.chip.host)) this.close();
		};
	}

	async open() {
		if (this.isOpen) return;
		if (!this.elements) {
			this.host = document.createElement('div');
			this.host.dataset.ccuSettings = '';
			// Keep this non-modal so the counter stays clickable while settings are open.
			this.host.style.cssText = 'position:fixed;inset:auto;margin:0;padding:0;border:0;background:transparent;z-index:2147483646;width:min(340px,calc(100vw - 16px));height:auto;pointer-events:auto;-webkit-app-region:no-drag';
			if (this.host.showPopover) this.host.popover = 'manual';
			const root = CounterView.root(this.host);
			this.elements = this.createElement();
			root.append(this.elements.card);
			this.onWindowResize = () => this.position();
			// Claude re-renders constantly. Stay put unless the counter ends up under the panel.
			this.onCounterMoved = () => {
				if (counterIntersects(this.host.getBoundingClientRect(), usageUI.chip.view.node.getBoundingClientRect())) this.position();
			};
		}
		this.isOpen = true;
		document.body.append(this.host);
		if (this.host.popover === 'manual') this.host.showPopover();
		CounterView.syncTheme(this.host, usageUI.chip.host);
		this.elements.showAdvanced(false);
		this.syncControls();
		this.position();
		window.addEventListener('resize', this.onWindowResize);
		document.addEventListener('ut:counterMoved', this.onCounterMoved);
		document.addEventListener('keydown', this._onEsc);
		document.addEventListener('mousedown', this._onClickOutside);
		this.elements.closeBtn.focus({ preventScroll: true });
		usageUI.chip.content.querySelector('[aria-label="Settings"]').setAttribute('aria-expanded', 'true');
		await this.loadCurrentState();
	}

	position() {
		if (!this.isOpen) return;
		const widget = usageUI.chip.view.node.getBoundingClientRect();
		const obstacles = [usageUI.chip.content.getBoundingClientRect(), ...counterObstacles()];
		const gap = 8;
		const width = Math.min(340, innerWidth - 2 * gap);
		this.host.style.maxHeight = innerHeight - 2 * gap + 'px';
		const wanted = this.elements.card.offsetHeight;
		const clamp = x => Math.max(gap, Math.min(x, innerWidth - width - gap));
		const xs = [widget.right + gap, widget.left - width - gap, widget.right - width, widget.left, 0, innerWidth - width,
			...obstacles.flatMap(r => [r.right + gap, r.left - width - gap])].map(clamp);
		// Find a free vertical interval next to the widget. Short windows scroll inside the panel.
		let best;
		for (const left of xs) {
			const blocked = obstacles.filter(r => r.left < left + width && r.right > left && r.bottom > 0)
				.map(r => ({ top: r.top - gap, bottom: r.bottom + gap }))
				.sort((a, b) => a.top - b.top);
			let start = gap;
			for (const rect of [...blocked, { top: innerHeight - gap }]) {
				const height = Math.min(wanted, Math.min(rect.top, innerHeight - gap) - start);
				const top = Math.max(start, Math.min(widget.top, rect.top - height, innerHeight - gap - height));
				const distance = Math.max(0, widget.left - left - width, left - widget.right) +
					Math.max(0, widget.top - top - height, top - widget.bottom);
				const score = height - distance / 4;
				if (height > 0 && (!best || score > best.score)) best = { left, top, height, score };
				start = Math.max(start, rect.bottom);
			}
		}
		if (!best) return;
		Object.assign(this.host.style, { left: best.left + 'px', top: best.top + 'px', maxHeight: best.height + 'px' });
	}

	close() {
		if (!this.isOpen) return;
		this.isOpen = false;
		window.removeEventListener('resize', this.onWindowResize);
		document.removeEventListener('ut:counterMoved', this.onCounterMoved);
		document.removeEventListener('keydown', this._onEsc);
		document.removeEventListener('mousedown', this._onClickOutside);
		this.host.remove();
		usageUI.chip.content.querySelector('[aria-label="Settings"]')?.setAttribute('aria-expanded', 'false');
	}

	// Throws the card away and builds it again in the current locale, keeping it open in place.
	async rebuild() {
		const wasOpen = this.isOpen;
		this.close();
		if (this.elements) {
			this.host.remove();
			this.elements = null;
		}
		if (wasOpen) await this.open();
	}

	// ── Building blocks ──────────────────────────────────────────────────────

	el(tag, className, text) {
		const node = document.createElement(tag);
		if (className) node.className = className;
		if (text !== undefined) node.textContent = text;
		return node;
	}

	createSection(titleKey) {
		const container = this.el('section', 'ut-settings-section');
		container.appendChild(this.el('div', 'sec', localize(titleKey)));
		const group = this.el('div', 'grp');
		container.appendChild(group);
		return { container, group };
	}

	createRow(extraClass) {
		return this.el('div', 'ut-settings-row' + (extraClass ? ' ' + extraClass : ''));
	}

	// A row label with an optional muted line under it.
	createLabel(text, hint) {
		const label = this.el('span', 'lbl ut-settings-row-label', text);
		if (hint) label.appendChild(this.el('small', '', hint));
		return label;
	}

	createSwitch(labelText, hint, onChange) {
		const row = this.el('label', 'ut-settings-row ut-settings-switch-row');
		const text = this.createLabel(labelText, hint);

		const input = document.createElement('input');
		input.type = 'checkbox';
		input.className = 'ut-switch-input';
		input.setAttribute('role', 'switch');
		input.addEventListener('change', () => onChange(input.checked));

		const track = this.el('span', 'ut-switch');
		track.setAttribute('aria-hidden', 'true');

		row.appendChild(text);
		row.appendChild(input);
		row.appendChild(track);
		return { row, input };
	}

	createButton(text, variant, onClick) {
		const btn = this.el('button', `ut-button ut-settings-btn ut-settings-btn-${variant} text-xs`, text);
		btn.type = 'button';
		btn.addEventListener('click', onClick);
		return btn;
	}

	createStatusLine(className) {
		const status = this.el('div', 'ut-settings-inline-status text-xs' + (className ? ' ' + className : ''));
		status.style.display = 'none';
		return status;
	}

	// ── Card ─────────────────────────────────────────────────────────────────

	syncControls() {
		const { placement, sidebarDisplay, warn, showPeakBadge } = usageUI.state;
		for (const button of this.elements.card.querySelectorAll('.seg button')) {
			button.setAttribute('aria-pressed', String(button.dataset.placement === placement));
		}
		const states = { Session: sidebarDisplay.session !== false, Weekly: sidebarDisplay.weekly !== false,
			Peak: showPeakBadge, Extra: !!sidebarDisplay.extraUsage, Warn: warn, Reset: this.resetEnabled };
		for (const button of this.elements.card.querySelectorAll('[role=switch]')) {
			const checked = !!states[button.ariaLabel];
			button.setAttribute('aria-checked', String(checked));
			button.classList.toggle('off', !checked);
		}
	}

	async toggle(name, value) {
		const state = usageUI.state;
		let save;
		if (name === 'Reset') {
			this.resetEnabled = value;
			save = sendBackgroundMessage({ type: 'setResetNotifEnabled', value });
		} else if (name === 'Peak') {
			state.showPeakBadge = value;
			save = browser.storage.local.set({ showPeakBadge: value });
		} else if (name === 'Warn') {
			state.warn = value;
			save = browser.storage.local.set({ usageWarn: value });
		} else {
			const key = name === 'Extra' ? 'extraUsage' : name.toLowerCase();
			state.sidebarDisplay = { ...state.sidebarDisplay, [key]: value };
			save = setSidebarDisplayPrefs(state.sidebarDisplay);
		}
		this.syncControls();
		usageUI.renderAll();
		await save;
	}

	createElement() {
		const card = CounterView.settings();
		card.setAttribute('role', 'dialog');
		card.setAttribute('aria-label', 'Usage settings');
		for (const button of card.querySelectorAll('button')) button.type = 'button';
		const [head, body, footer] = card.children;
		const title = head.querySelector('.title');
		const back = head.querySelector('[aria-label=Back]');
		const closeBtn = head.querySelector('[aria-label=Close]');
		const headerVersion = footer.querySelector('.version');
		const more = footer.querySelector('[data-action=more]');
		headerVersion.textContent = 'Version ' + (browser.runtime.getManifest?.()?.version || '');
		closeBtn.onclick = () => this.close();
		for (const button of body.querySelectorAll('.seg button')) {
			button.onclick = () => {
				const usagePlacement = button.dataset.placement;
				usageUI.state.placement = usagePlacement;
				usageUI.mountPlacement();
				this.syncControls();
				browser.storage.local.set({ usagePlacement });
			};
		}
		for (const button of body.querySelectorAll('[role=switch]')) {
			button.onclick = () => this.toggle(button.ariaLabel, button.getAttribute('aria-checked') !== 'true');
		}

		const advanced = this.el('div', 'sheet-body');
		body.after(advanced);
		const showAdvanced = show => {
			// Both pages share one height, so switching never resizes or moves the panel.
			if (show) card.style.height = card.getBoundingClientRect().height + 'px';
			else card.style.height = '';
			body.hidden = footer.hidden = show;
			advanced.hidden = back.hidden = !show;
			title.textContent = show ? 'More options' : 'Usage settings';
			if (!show) return;
			if (!this.elements.updateCheckBtn) {
				const updates = this.createUpdatesSection();
				const extras = this.createMoreSection();
				const usage = this.createUsageSection();
				Object.assign(this.elements, updates, extras, usage);
				advanced.append(updates.container, extras.container);
				this.loadAdvancedState();
				if (this.updateInfo) this.renderUpdateStatus(this.updateInfo.currentVersion, this.updateInfo.status);
			}
			advanced.scrollTop = 0;
		};
		more.onclick = () => showAdvanced(true);
		back.onclick = () => {
			showAdvanced(false);
			more.focus({ preventScroll: true });
		};
		return { card, closeBtn, headerVersion, showAdvanced };
	}

	// ── 1. Usage & Refresh ───────────────────────────────────────────────────

	createUsageSection() {
		const refreshGroup = this.el('div', 'ut-settings-group');

		const refreshRow = this.createRow('ut-settings-row-split');
		const refreshLabel = this.el('span', 'ut-settings-row-label text-text-100', localize('settings.refresh_label'));
		refreshLabel.title = localize('settings.refresh_hint');
		refreshRow.appendChild(refreshLabel);
		const refreshBtn = this.el('button', 'ut-button ut-settings-btn ut-settings-btn-secondary ut-settings-refresh-btn text-xs', localize('settings.refresh'));
		refreshBtn.type = 'button';
		refreshBtn.title = localize('settings.refresh_hint');
		refreshBtn.addEventListener('click', () => this.refreshUsage());
		refreshRow.appendChild(refreshBtn);
		const refreshStatus = this.createStatusLine('ut-settings-refresh-status');
		const checkboxList = this.el('div', 'ut-settings-checkbox-list');
		refreshGroup.append(refreshRow, refreshStatus);
		return { checkboxList, refreshBtn, refreshStatus, refreshGroup };
	}

	async refreshUsage() {
		const btn = this.elements?.refreshBtn;
		const status = this.elements?.refreshStatus;
		if (!btn || btn.disabled) return;

		btn.disabled = true;
		status.style.display = 'block';
		status.style.color = BLUE_HIGHLIGHT;
		status.textContent = localize('settings.refreshing') || 'Refreshing…';

		try {
			const res = await sendBackgroundMessage({ type: 'refreshUsageData' });
			if (res && res.success) {
				status.style.color = SUCCESS_GREEN;
				status.textContent = localize('settings.refresh_success') || '✓ Updated';
				await this.rebuildDisplayToggles();
			} else {
				status.style.color = RED_WARNING;
				status.textContent = res?.errorDetails ? `✗ ${res.errorDetails}` : (localize('settings.refresh_error') || '✗ Refresh failed');
			}
		} catch (err) {
			status.style.color = RED_WARNING;
			status.textContent = localize('settings.refresh_error') || '✗ Refresh failed';
			await Log('warn', 'Settings: Manual usage refresh failed:', err);
		} finally {
			// Cooldown to prevent spam-clicking
			setTimeout(() => {
				if (btn) btn.disabled = false;
				setTimeout(() => {
					if (status && status.textContent === (localize('settings.refresh_success') || '✓ Updated')) {
						status.style.display = 'none';
					}
				}, 1500);
			}, 2000);
		}
	}

	createUpdatesSection() {
		const { container, group } = this.createSection('settings.section_updates');

		// Version + status line and the check button; filled by renderUpdateStatus()
		const checkRow = this.createRow('ut-settings-row-split');
		const updateInfo = this.el('div', 'lbl');
		const updateCheckBtn = this.createButton(localize('settings.update_check_short'), 'secondary', () => this.checkForUpdatesNow());
		checkRow.appendChild(updateInfo);
		checkRow.appendChild(updateCheckBtn);
		group.appendChild(checkRow);

		const updateCheckStatus = this.createStatusLine();
		group.appendChild(updateCheckStatus);

		// Only shown when a newer release exists
		const updateCallout = this.createRow('ut-settings-row-note');
		updateCallout.style.display = 'none';
		group.appendChild(updateCallout);

		const { row: autoRow, input: updateAutoToggle } = this.createSwitch(localize('settings.update_auto'), localize('settings.update_auto_short'), async (checked) => {
			try {
				if (installToggle) installToggle.disabled = !checked;
				await sendBackgroundMessage({ type: 'setAutoUpdateCheck', value: checked });
			} catch (e) {
				await Log('warn', 'Settings: Failed to save automatic update check toggle:', e);
			}
		});
		autoRow.title = localize('settings.update_auto_hint');
		group.appendChild(autoRow);

		// A browser extension cannot install its own updates.
		let installToggle = null;
		if (isElectron) {
			const { row, input } = this.createSwitch(localize('settings.auto_install'), localize('settings.auto_install_hint'), async (checked) => {
				try {
					await sendBackgroundMessage({ type: 'setAutoInstall', value: checked });
				} catch (e) {
					await Log('warn', 'Settings: Failed to save automatic install toggle:', e);
				}
			});
			installToggle = input;
			group.appendChild(row);
		}

		return { container, updateInfo, updateCallout, updateAutoToggle, installToggle, updateCheckBtn, updateCheckStatus };
	}

	renderUpdateStatus(currentVersion, status) {
		const { updateInfo, updateCallout, headerVersion } = this.elements;
		// The version lives in the header; the row itself only says where things stand.
		headerVersion.textContent = currentVersion ? `Version ${currentVersion}` : '';
		headerVersion.title = localize('settings.update_version', { version: currentVersion || '?' });

		let stateText = null;
		let stateColor = '';
		if (status?.updateAvailable && status.latestVersion) {
			stateText = localize('settings.update_available');
			stateColor = BLUE_HIGHLIGHT;
		} else if (status?.error) {
			stateText = localize('settings.update_error');
			stateColor = RED_WARNING;
		} else if (status?.latestVersion) {
			stateText = localize('settings.update_up_to_date');
		}
		if (currentVersion && stateText) headerVersion.textContent += ', ' + stateText.replace(/^[✓✗]\s*/, '').replace(/^./, c => c.toLowerCase());
		if (!updateInfo) return;
		updateInfo.textContent = '';
		updateCallout.textContent = '';
		updateCallout.style.display = 'none';
		this.updateAction = null;
		this.lastStatus = status;
		if (currentVersion) updateInfo.appendChild(this.el('div', '', localize('settings.update_version_short', { version: currentVersion })));
		const stateLine = this.el('small', '', (stateText || localize('settings.update_never')).replace(/^[✓✗]\s*/, ''));
		if (stateColor) stateLine.style.color = stateColor;
		stateLine.title = status?.checkedAt
			? localize('settings.update_checked_at', { time: formatRelativeTime(status.checkedAt) }) + (status.error ? ` — ${status.error}` : '')
			: localize('settings.update_never');
		updateInfo.appendChild(stateLine);

		if (!(status?.updateAvailable && status.latestVersion)) return;

		this.lastStatus = status;
		const callout = this.el('div', 'ut-settings-update-callout');
		const versions = this.el('div', 'ut-settings-update-versions text-text-100');
		versions.appendChild(this.el('span', 'text-text-400', currentVersion));
		versions.appendChild(this.el('span', 'ut-settings-update-arrow', '→'));
		versions.appendChild(this.el('span', 'ut-settings-update-latest', status.latestVersion));
		callout.appendChild(versions);
		if (status.notes) {
			callout.appendChild(this.el('div', 'ut-settings-update-notes text-text-300', status.notes));
		}

		if (isElectron || status.extension) {
			const action = this.el('div', 'ut-settings-update-action');
			const updateNowBtn = this.createButton(localize('settings.update_now'), 'primary', () => this.startUpdate());
			const progress = this.el('div', 'ut-settings-update-progress');
			progress.style.display = 'none';
			const progressBar = this.el('div', 'ut-settings-update-progress-bar');
			const progressFill = this.el('div', 'ut-settings-update-progress-fill');
			progressBar.appendChild(progressFill);
			const progressText = this.el('div', 'ut-settings-update-progress-text text-text-300');
			progressText.setAttribute('role', 'status');
			progress.appendChild(progressBar);
			progress.appendChild(progressText);
			action.appendChild(updateNowBtn);
			action.appendChild(progress);
			callout.appendChild(action);
			this.updateAction = { button: updateNowBtn, progress, fill: progressFill, text: progressText };
			if (this.updateProgress) this.renderUpdateProgress(this.updateProgress);
		} else {
			this.updateAction = null;
			callout.appendChild(this.el('div', 'ut-settings-hint text-text-300', localize(`settings.update_how_${detectInstallPlatform()}`)));
		}

		const links = this.el('div', 'ut-settings-update-links');
		const downloadUrl = isSafeReleaseUrl(status.downloadUrl) ? status.downloadUrl : status.releaseUrl;
		if (isSafeReleaseUrl(downloadUrl)) {
			const label = downloadUrl === status.releaseUrl ? 'settings.update_manual_installers' : 'settings.update_manual_installer';
			links.appendChild(this.createLink(localize(label), downloadUrl, 'ut-settings-link'));
		}
		if (isSafeReleaseUrl(status.releaseUrl) && status.releaseUrl !== downloadUrl) {
			links.appendChild(this.createLink(localize('settings.update_release_notes'), status.releaseUrl, 'ut-settings-link'));
		}
		callout.appendChild(links);
		updateCallout.appendChild(callout);
		updateCallout.style.display = '';
	}

	// Progress events come from the main process as `ccuUpdateState` window events (see
	// wrapper-runtime.js). Rendered into the callout created by renderUpdateStatus().
	renderUpdateProgress(detail) {
		if (!this.updateProgress && detail.phase !== 'starting') return;
		this.updateProgress = detail;
		if (detail.phase !== 'starting') clearTimeout(this.updateBridgeTimeout);
		const action = this.updateAction;
		if (!action || !this.elements) return;
		const { button, progress, fill, text } = action;
		const phase = detail.phase || '';
		progress.style.display = 'block';

		if (phase === 'error') {
			fill.style.width = '0%';
			fill.classList.remove('is-active');
			text.textContent = localize('settings.update_failed') + (detail.message ? ` (${detail.message})` : '');
			text.style.color = RED_WARNING;
			button.disabled = false;
			button.textContent = localize('settings.update_retry');
			if (this.elements.updateCheckBtn) this.elements.updateCheckBtn.disabled = false;
			return;
		}

		text.style.color = '';
		button.disabled = true;
		if (this.elements.updateCheckBtn) this.elements.updateCheckBtn.disabled = true;
		const percent = Math.max(0, Math.min(100, Number(detail.percent) || 0));
		fill.style.width = percent + '%';

		if (phase === 'checking') {
			text.textContent = localize('settings.update_checking');
			button.textContent = localize('settings.update_in_progress');
		} else if (phase === 'downloading') {
			text.textContent = localize('settings.update_downloading', { percent });
			button.textContent = localize('settings.update_in_progress');
		} else if (phase === 'verifying') {
			text.textContent = localize('settings.update_verifying');
			button.textContent = localize('settings.update_in_progress');
		} else if (phase === 'installing') {
			text.textContent = localize('settings.update_installing');
			button.textContent = localize('settings.update_in_progress');
		} else if (phase === 'restarting') {
			const seconds = Number(detail.secondsLeft) || 0;
			text.textContent = localize('settings.update_restarting', { seconds });
			button.textContent = localize('settings.update_in_progress');
		} else if (phase === 'starting') {
			text.textContent = localize('settings.update_starting');
			button.textContent = localize('settings.update_in_progress');
		}
	}

	async startUpdate() {
		const action = this.updateAction;
		if (!action || action.button.disabled) return;
		action.button.disabled = true;
		if (this.elements?.updateCheckBtn) this.elements.updateCheckBtn.disabled = true;
		this.renderUpdateProgress({ phase: 'starting', percent: 0 });
		clearTimeout(this.updateBridgeTimeout);
		this.updateBridgeTimeout = setTimeout(() => {
			this.renderUpdateProgress({ phase: 'error', message: localize('settings.update_bridge_unavailable') });
		}, 8000);

		try {
			const result = await sendBackgroundMessage({ type: 'applyUpdate', version: this.lastStatus?.latestVersion });
			if (!result || !result.ok) {
				this.renderUpdateProgress({
					phase: 'error',
					message: result?.message || localize(result?.error === 'no-package' ? 'settings.update_no_package' : 'settings.update_bridge_unavailable')
				});
			}
			// On success the main process sends progress events, then restarts Claude.
		} catch (error) {
			await Log('warn', 'Settings: Failed to start the update:', error);
			this.renderUpdateProgress({ phase: 'error', message: String(error?.message || error) });
		}
	}

	createLink(text, href, className) {
		const link = this.el('a', 'ut-button ' + className + ' text-xs', text);
		link.href = href;
		link.target = '_blank';
		link.rel = 'noopener noreferrer';
		return link;
	}

	// Same disable / status / cooldown pattern as refreshUsage(). Deliberately works with the
	// automatic check turned off: the background's checkForUpdatesNow handler ignores the toggle.
	async checkForUpdatesNow() {
		const btn = this.elements?.updateCheckBtn;
		const status = this.elements?.updateCheckStatus;
		if (!btn || btn.disabled) return;

		btn.disabled = true;
		status.style.display = 'block';
		status.style.color = BLUE_HIGHLIGHT;
		status.textContent = localize('settings.update_checking');

		try {
			const result = await sendBackgroundMessage({ type: 'checkForUpdatesNow' });
			if (result && !result.error) {
				// The result itself (up to date / update available) is rendered in the info block.
				status.style.display = 'none';
				status.textContent = '';
			} else {
				status.style.color = RED_WARNING;
				status.textContent = localize('settings.update_error') + (result?.error ? ` (${result.error})` : '');
			}
			if (result) this.renderUpdateStatus(result.currentVersion, result);
		} catch (err) {
			status.style.color = RED_WARNING;
			status.textContent = localize('settings.update_error');
			await Log('warn', 'Settings: Manual update check failed:', err);
		} finally {
			// Cooldown to prevent spam-clicking (GitHub rate-limits unauthenticated requests)
			setTimeout(() => {
				if (btn) btn.disabled = false;
			}, 2000);
		}
	}

	// ── 4. More ──────────────────────────────────────────────────────────────

	createMoreSection() {
		const container = this.el('div');
		const { container: language, group } = this.createSection('settings.section_language');
		const help = this.createSection('settings.section_help');
		container.append(language, help.container);

		const row = this.createRow('ut-settings-row-split');
		row.appendChild(this.createLabel(localize('settings.language_label')));
		const languageSelect = document.createElement('select');
		languageSelect.className = 'ut-settings-input ut-settings-select bg-bg-100 text-text-100 text-xs';
		const auto = this.el('option', '', localize('settings.language_auto'));
		auto.value = '';
		languageSelect.appendChild(auto);
		for (const [code, name] of Object.entries(LANGUAGE_NAMES)) {
			const option = this.el('option', '', name);
			option.value = code;
			languageSelect.appendChild(option);
		}
		languageSelect.addEventListener('change', () => this.saveLanguage());
		row.appendChild(languageSelect);
		group.appendChild(row);

		// Shown after a change: the card re-renders immediately, the rest of the UI on reload.
		const languageReloadRow = this.createRow('ut-settings-row-split');
		languageReloadRow.style.display = 'none';
		languageReloadRow.appendChild(this.el('span', 'ut-settings-hint text-text-400', localize('settings.language_reload_hint')));
		languageReloadRow.appendChild(this.createButton(localize('settings.language_reload'), 'secondary', () => window.location.reload()));
		group.appendChild(languageReloadRow);

		const debug = this.createDebugRows();
		help.group.append(...debug.rows);

		return { container, languageSelect, languageRow: row, languageReloadRow, ...debug.elements };
	}

	async saveLanguage() {
		const value = this.elements.languageSelect.value || null;
		try {
			await sendBackgroundMessage({ type: 'setLanguageOverride', value });
			await applyLocale();
			this.pendingLanguageReload = true;
			await this.rebuild();
		} catch (e) {
			await Log('warn', 'Settings: Failed to save language override:', e);
		}
	}

	createDebugRows() {
		const reportRow = this.createRow('ut-settings-row-split');
		const debugStatus = this.el('span', 'ut-settings-status text-xs');
		debugStatus.setAttribute('role', 'status');
		reportRow.appendChild(this.createLabel(localize('settings.report_label'), localize('settings.report_hint')));
		reportRow.appendChild(debugStatus);
		reportRow.appendChild(this.createButton(localize('settings.report_copy'), 'secondary', () => this.copyReport()));

		const advancedBtn = this.el('button', 'ut-settings-row ut-settings-row-split ut-settings-more');
		advancedBtn.type = 'button';
		advancedBtn.setAttribute('aria-expanded', 'false');
		advancedBtn.appendChild(this.createLabel(localize('settings.advanced'), localize('settings.advanced_hint')));
		advancedBtn.insertAdjacentHTML?.('beforeend', '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M9 6l6 6-6 6"></path></svg>');

		const row = this.createRow('ut-settings-row-stack');
		row.hidden = true;
		advancedBtn.addEventListener('click', () => {
			row.hidden = !row.hidden;
			advancedBtn.setAttribute('aria-expanded', String(!row.hidden));
			if (!row.hidden) row.scrollIntoView({ block: 'nearest' });
		});
		const debugToggleBtn = this.createButton(localize('settings.debug_show'), 'secondary', () => this.toggleDebugLogs());
		row.appendChild(debugToggleBtn);
		const debugLogView = this.el('pre', 'ut-settings-log-view bg-bg-100 text-text-300');
		debugLogView.style.display = 'none';
		row.appendChild(debugLogView);
		const debugClearRow = this.createButton(localize('settings.clear'), 'secondary', () => this.clearDebugLogs());
		debugClearRow.style.display = 'none';
		row.appendChild(debugClearRow);

		row.appendChild(this.createButton('Toggle network diagnostics', 'secondary', async () => {
			const enabled = localStorage.getItem('claude_usage_debug_net') !== '1';
			localStorage.setItem('claude_usage_debug_net', enabled ? '1' : '0');
			await browser.storage.local.set({ debug_mode_until: enabled ? Date.now() + 86400000 : 0 });
			location.reload();
		}));
		row.appendChild(this.createButton('Copy network diagnostics', 'secondary', () => this.copyText(networkDiagnosticsText)));
		row.appendChild(this.createButton('Copy layout diagnostics', 'secondary', () =>
			this.copyText(() => JSON.stringify(collectLayoutDiagnostics(document, window), null, 2))));

		return { rows: [reportRow, advancedBtn, row], elements: { debugStatus, debugToggleBtn, debugLogView, debugClearRow } };
	}

	async readDebugLogText(limit) {
		const result = await browser.storage.local.get('debug_logs');
		const logs = Array.isArray(result.debug_logs) ? result.debug_logs.filter(entry => entry.safeFormat === 1) : [];
		return logs.slice(limit ? -limit : 0)
			.map(entry => `${entry.timestamp} [${entry.level || 'debug'}] ${entry.sender}: ${entry.message}`)
			.join('\n');
	}

	// Log lines carry only a time of day, so a pasted log can't otherwise say which version or
	// platform produced it, or on what date.
	debugLogHeader() {
		const version = browser.runtime.getManifest().version;
		const client = isElectron ? 'Claude Desktop' : 'Browser';
		const d = pageDiagnostics;
		const injections = Object.entries(d.injections).map(([file, state]) => `${file.split('/').pop()}=${state}`).join(', ') || 'none';
		const list = (items) => items.length ? `${items.length} (${items.join('; ')})` : '0';
		return [
			`Claude Count Usage ${version} | ${client} | ${navigator.userAgent} | copied ${new Date().toString()}`,
			`This page since load: injected ${injections}`
				+ ` | watcher ${d.watcherInstalledAt ? `installed ${d.watcherInstalledAt}, wrapped native fetch: ${d.watcherWrappedNativeFetch}` : 'not installed'}`
				+ ` | message streams seen by watcher: ${list(d.watcherCompletions)}`
				+ ` | streams received: ${d.streamsReceived} (with usage: ${d.streamsWithUsage})`
				+ ` | message sends recorded by browser: ${list(d.browserCompletions)}`
		].join('\n');
	}

	async toggleDebugLogs() {
		const { debugLogView, debugToggleBtn, debugClearRow } = this.elements;
		const show = debugLogView.style.display === 'none';
		debugLogView.style.display = show ? 'block' : 'none';
		debugClearRow.style.display = show ? '' : 'none';
		debugToggleBtn.textContent = localize(show ? 'settings.debug_hide' : 'settings.debug_show');
		if (show) await this.renderDebugLogs();
	}

	async renderDebugLogs() {
		const view = this.elements.debugLogView;
		try {
			// The newest 200 lines keep the view responsive; Copy takes everything.
			view.textContent = (await this.readDebugLogText(200)) || localize('settings.debug_empty');
			view.scrollTop = view.scrollHeight;
		} catch (e) {
			view.textContent = String(e);
		}
	}

	async copyText(build) {
		const status = this.elements.debugStatus;
		try {
			await navigator.clipboard.writeText(await build());
			status.style.color = '';
			status.textContent = localize('settings.debug_copied');
		} catch (e) {
			status.style.color = RED_WARNING;
			status.textContent = '✗';
			await Log('warn', 'Settings: Copying diagnostics failed:', e);
		}
		setTimeout(() => { status.textContent = ''; }, 2000);
	}

	// Everything a bug report needs, in one paste.
	copyReport() {
		return this.copyText(async () => [
			this.debugLogHeader(),
			await this.readDebugLogText() || localize('settings.debug_empty'),
			networkDiagnosticsText(),
			JSON.stringify(collectLayoutDiagnostics(document, window))
		].join('\n\n'));
	}

	async clearDebugLogs() {
		try {
			await browser.storage.local.set({ debug_logs: [] });
			if (this.elements.debugLogView.style.display !== 'none') await this.renderDebugLogs();
		} catch (e) {
			await Log('warn', 'Settings: Clearing debug logs failed:', e);
		}
	}

	// ── State ────────────────────────────────────────────────────────────────

	async loadCurrentState() {
		try {
			this.resetEnabled = await sendBackgroundMessage({ type: 'getResetNotifEnabled' });
			this.syncControls();
		} catch (e) {
			await Log('warn', 'Settings: Failed to load notifications:', e);
		}

		try {
			const info = await sendBackgroundMessage({ type: 'getUpdateStatus' });
			this.updateInfo = info;
			if (this.elements.updateAutoToggle) this.syncUpdateToggles();
			this.renderUpdateStatus(info?.currentVersion, info?.status);
		} catch (e) {
			await Log('warn', 'Settings: Failed to load update status:', e);
		}

	}

	syncUpdateToggles() {
		const { updateAutoToggle, installToggle } = this.elements;
		updateAutoToggle.checked = this.updateInfo?.autoCheck !== false;
		if (!installToggle) return;
		installToggle.checked = this.updateInfo?.autoInstall !== false;
		installToggle.disabled = !updateAutoToggle.checked;
	}

	async loadAdvancedState() {
		this.syncUpdateToggles();
		try {
			const override = await sendBackgroundMessage({ type: 'getLanguageOverride' });
			this.elements.languageSelect.value = override && LANGUAGE_NAMES[override] ? override : '';
			this.elements.languageReloadRow.style.display = this.pendingLanguageReload ? '' : 'none';
		} catch (e) {
			await Log('warn', 'Settings: Failed to load language override:', e);
		}
	}
}

// Self-initialize
const settingsCard = new SettingsCard();
