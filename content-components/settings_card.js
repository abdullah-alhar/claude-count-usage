/* global sendBackgroundMessage, Log, BLUE_HIGHLIGHT, SUCCESS_GREEN, RED_WARNING,
   SIDEBAR_DISPLAY_KEY, getSidebarDisplayPrefs, isSidebarItemVisible, setSidebarDisplayPref,
   localize, localeForIntl, applyLocale, usageUI, isElectron */
'use strict';

// Settings floating card — opened by the ⚙️ gear button in the sidebar header. Kept short on
// purpose; explanations live in tooltips rather than on the card.
//   1. Usage          — manual refresh, visible bars
//   2. Notifications  — reset notification toggle (+ threshold while it's on)
//   3. Updates        — version / status line, manual check, automatic check toggle
//   4. More           — language override, debug logs
//
// Everything is backed by message handlers in background.js; this file only renders and relays.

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
		this.lastPosition = null;
		this.lastStatus = null;
		this.updateAction = null;
		this.updateProgress = null;
		this._onUpdateState = (event) => this.renderUpdateProgress(event.detail || {});
		if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
			window.addEventListener('ccuUpdateState', this._onUpdateState);
		}
		this._onEsc = (e) => { if (e.key === 'Escape') this.close(); };
		this._onClickOutside = (e) => {
			if (this.elements && !e.composedPath().includes(this.elements.card)) this.close();
		};

		document.addEventListener('ut:toggleSettings', (e) => {
			if (this.isOpen) {
				this.close();
			} else {
				this.open(e.detail?.position);
			}
		});
	}

	async open(position) {
		if (this.isOpen) return;
		this.isOpen = true;

		if (!this.elements) {
			this.elements = this.createElement();
			this.host = document.createElement('div');
			this.host.className = 'ut-sheet-host';
			const root = this.host.attachShadow({ mode: 'open' });
			const css = document.createElement('link');
			css.rel = 'stylesheet';
			css.href = browser.runtime.getURL('tracker-styles.css');
			root.append(css, this.elements.card);
			document.body.appendChild(this.host);
		}

		this.syncTheme();

		// Position near the gear button
		const card = this.elements.card;
		card.style.display = 'flex';
		if (position) this.lastPosition = position;

		const fitToWindow = () => {
			const { top = 8, left = 8 } = this.lastPosition || {};
			card.style.top = `${Math.max(8, Math.min(top, window.innerHeight - card.offsetHeight - 8))}px`;
			card.style.left = `${Math.max(8, Math.min(left, window.innerWidth - card.offsetWidth - 8))}px`;
		};
		fitToWindow();
		this.sizeObserver = new ResizeObserver(fitToWindow);
		this.sizeObserver.observe(card);
		window.addEventListener('resize', fitToWindow);
		this.onWindowResize = fitToWindow;

		// Load current values
		this.elements.selectTab(0);
		this.elements.closeBtn.focus();
		await this.loadCurrentState();

		setTimeout(() => {
			if (!this.isOpen) return;
			document.addEventListener('keydown', this._onEsc);
			document.addEventListener('mousedown', this._onClickOutside);
		}, 50);
	}

	close() {
		if (!this.isOpen) return;
		this.isOpen = false;
		this.sizeObserver.disconnect();
		window.removeEventListener('resize', this.onWindowResize);

		if (this.elements) {
			this.elements.card.style.display = 'none';
		}

		document.removeEventListener('keydown', this._onEsc);
		document.removeEventListener('mousedown', this._onClickOutside);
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
		container.appendChild(this.el('h4', 'ut-settings-section-title text-text-500', localize(titleKey)));
		const group = this.el('div', 'ut-settings-group');
		container.appendChild(group);
		return { container, group };
	}

	createRow(extraClass) {
		return this.el('div', 'ut-settings-row' + (extraClass ? ' ' + extraClass : ''));
	}

	createSwitch(labelText, onChange) {
		const row = this.el('label', 'ut-settings-row ut-settings-switch-row');
		const text = this.el('span', 'ut-settings-row-label text-text-100', labelText);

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

	// The card is appended to document.body, but Claude's design tokens (--cds-*) live on
	// .cds-root inside the app. Tag the card with the same class and copy the current mode
	// attributes so its glass surface and text colors follow the light/dark theme instead of
	// falling back to a fixed color. Mirrors getTooltipPortal() in content_utils.js.
	syncTheme() {
		const card = this.elements?.card;
		if (!card) return;
		const reference = [...document.querySelectorAll('.cds-root')]
			.find((node) => node !== card);
		for (const attr of ['data-density', 'data-mode', 'data-platform', 'data-font']) {
			const value = reference?.getAttribute(attr);
			if (value) card.setAttribute(attr, value);
			else card.removeAttribute(attr);
		}
	}

	createElement() {
		const card = this.el('div', 'ut-settings-card cds-root bg-bg-100 text-text-100');
		card.style.display = 'none';
		card.setAttribute('role', 'dialog');
		card.setAttribute('aria-label', localize('settings.title'));

		const header = this.el('div', 'ut-settings-header');
		const title = this.el('h3', 'ut-settings-title text-text-100', 'Usage Counter');
		const version = this.el('span', 'ut-settings-version text-text-500');
		const closeBtn = this.el('button', 'ut-button ut-settings-close text-text-400');
		closeBtn.type = 'button';
		closeBtn.setAttribute('aria-label', localize('settings.close'));
		closeBtn.innerHTML = '<svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.25" stroke-linecap="round"><path d="M18 6 6 18M6 6l12 12"/></svg>';
		closeBtn.addEventListener('click', () => this.close());
		const heading = this.el('div', 'ut-sheet-heading');
		heading.append(title, version);
		header.appendChild(heading);
		header.appendChild(closeBtn);
		card.appendChild(header);

		const body = this.el('div', 'ut-settings-body');

		const usage = this.createUsageSection();
		const notifications = this.createNotificationsSection();
		const updates = this.createUpdatesSection();
		const more = this.createMoreSection();
		const tabs = this.el('div', 'ut-sheet-tabs');
		const tabsLabels = [localize('sheet.general'), localize('sheet.alerts'), localize('sheet.advanced')];
		const panels = tabsLabels.map(() => this.el('div', 'ut-sheet-panel'));
		const buttons = panels.map((_, i) => {
			const button = this.createButton(tabsLabels[i], 'tab', () => selectTab(i));
			tabs.appendChild(button);
			return button;
		});
		const selectTab = index => panels.forEach((panel, i) => {
			panel.hidden = index !== i;
			buttons[i].setAttribute('aria-pressed', String(index === i));
		});
		selectTab(0);
		card.append(tabs, body);
		body.append(...panels);
		const placements = this.el('div', 'ut-sheet-placements');
		const placementButtons = {};
		const selectPlacement = choice => Object.entries(placementButtons).forEach(([key, button]) =>
			button.setAttribute('aria-pressed', String(key === choice)));
		for (const [key, label] of Object.entries({ header: localize('sheet.header'), sidebar: localize('sheet.sidebar'), composer: localize('sheet.composer') })) {
			const button = this.createButton(label, 'placement', async () => {
				await browser.storage.local.set({ usagePlacement: key });
				selectPlacement(key);
			});
			placementButtons[key] = button;
			placements.appendChild(button);
		}
		const peak = this.createSwitch(localize('sheet.peak'), value => browser.storage.local.set({ showPeakBadge: value }));
		const extras = this.el('div', 'ut-settings-group');
		extras.append(peak.row, more.languageRow, more.languageReloadRow);
		panels[0].append(this.el('h4', 'ut-sheet-label', localize('sheet.placement')), placements,
			this.el('h4', 'ut-sheet-label', localize('sheet.meters')), usage.checkboxList,
			this.el('h4', 'ut-sheet-label', localize('sheet.extras')), extras);
		panels[1].append(notifications.container);
		panels[2].append(usage.refreshGroup, updates.container, more.container);
		const footer = this.el('div', 'ut-sheet-footer');
		footer.append(this.createButton(localize('settings.update_check_now'), 'secondary', () => {
			selectTab(2);
			this.checkForUpdatesNow();
		}), this.createButton(localize('sheet.done'), 'done', () => this.close()));
		card.appendChild(footer);
		return { card, headerVersion: version, closeBtn, selectTab, selectPlacement, peak: peak.input,
			...usage, ...notifications, ...updates, ...more };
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

	async rebuildDisplayToggles() {
		const checkboxList = this.elements.checkboxList;
		checkboxList.textContent = '';

		// Get the available limit keys from the usage UI
		// The usageUI instance exposes availableLimitKeys()
		const limitKeys = typeof usageUI !== 'undefined' ? usageUI.availableLimitKeys() : ['session', 'weekly', 'extraUsage'];
		const prefs = await getSidebarDisplayPrefs();

		const labelKeys = {
			session: 'usage.label_session',
			weekly: 'usage.label_weekly',
			sonnetWeekly: 'usage.label_sonnet_weekly',
			opusWeekly: 'usage.label_opus_weekly',
			fableWeekly: 'usage.label_fable_weekly',
			extraUsage: 'usage.label_extra'
		};

		for (const key of limitKeys) {
			const label = (labelKeys[key] ? localize(labelKeys[key]) : key).replace(/\s*[:：]\s*$/, '');
			const { row, input } = this.createSwitch(label, value => setSidebarDisplayPref(key, value));
			input.checked = isSidebarItemVisible(prefs, key);
			row.setAttribute('data-meter', key);
			checkboxList.appendChild(row);
		}
	}

	// ── 2. Notifications ─────────────────────────────────────────────────────

	createNotificationsSection() {
		const { container, group } = this.createSection('settings.section_notifications');

		const { row: toggleRow, input: notifToggle } = this.createSwitch(localize('settings.notif_toggle'), async (checked) => {
			notifThreshold.disabled = !checked;
			thresholdRow.style.display = checked ? '' : 'none';
			try {
				await sendBackgroundMessage({ type: 'setResetNotifEnabled', value: checked });
			} catch (e) {
				await Log('warn', 'Settings: Failed to save reset notification toggle:', e);
			}
		});
		group.appendChild(toggleRow);

		const thresholdRow = this.createRow('ut-settings-row-split');
		thresholdRow.appendChild(this.el('span', 'ut-settings-row-label text-text-300', localize('settings.notif_threshold')));
		const inputWrap = this.el('span', 'ut-settings-number-wrap');
		const notifThreshold = document.createElement('input');
		notifThreshold.type = 'number';
		notifThreshold.min = '1';
		notifThreshold.max = '100';
		notifThreshold.step = '1';
		notifThreshold.className = 'ut-settings-input ut-settings-number bg-bg-100 text-text-100 text-xs';
		notifThreshold.addEventListener('change', () => this.saveNotifThreshold());
		inputWrap.appendChild(notifThreshold);
		inputWrap.appendChild(this.el('span', 'text-text-400 text-xs', '%'));
		thresholdRow.appendChild(inputWrap);
		group.appendChild(thresholdRow);

		return { container, notifToggle, notifThreshold, notifThresholdRow: thresholdRow };
	}

	async saveNotifThreshold() {
		const input = this.elements.notifThreshold;
		try {
			await sendBackgroundMessage({ type: 'setResetNotifThreshold', value: input.value });
			// The background clamps to 1-100; show what was actually stored.
			input.value = String(await sendBackgroundMessage({ type: 'getResetNotifThreshold' }));
		} catch (e) {
			await Log('warn', 'Settings: Failed to save reset notification threshold:', e);
		}
	}

	// ── 3. Updates ───────────────────────────────────────────────────────────

	createUpdatesSection() {
		const { container, group } = this.createSection('settings.section_updates');

		// Version + status line and the check button; filled by renderUpdateStatus()
		const checkRow = this.createRow('ut-settings-row-split');
		const updateInfo = this.el('div', 'ut-settings-update-line');
		const updateCheckBtn = this.createButton(localize('settings.update_check_now'), 'secondary', () => this.checkForUpdatesNow());
		checkRow.appendChild(updateInfo);
		checkRow.appendChild(updateCheckBtn);
		group.appendChild(checkRow);

		const updateCheckStatus = this.createStatusLine();
		group.appendChild(updateCheckStatus);

		// Only shown when a newer release exists
		const updateCallout = this.createRow('ut-settings-row-note');
		updateCallout.style.display = 'none';
		group.appendChild(updateCallout);

		const { row: autoRow, input: updateAutoToggle } = this.createSwitch(localize('settings.update_auto'), async (checked) => {
			try {
				await sendBackgroundMessage({ type: 'setAutoUpdateCheck', value: checked });
			} catch (e) {
				await Log('warn', 'Settings: Failed to save automatic update check toggle:', e);
			}
		});
		autoRow.title = localize('settings.update_auto_hint');
		group.appendChild(autoRow);

		return { container, updateInfo, updateCallout, updateAutoToggle, updateCheckBtn, updateCheckStatus };
	}

	renderUpdateStatus(currentVersion, status) {
		const { updateInfo, updateCallout, headerVersion } = this.elements;
		updateInfo.textContent = '';
		updateCallout.textContent = '';
		updateCallout.style.display = 'none';
		this.updateAction = null;
		this.lastStatus = status;
		// The version lives in the header; the row itself only says where things stand.
		headerVersion.textContent = currentVersion ? `v${currentVersion}` : '';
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
			stateColor = SUCCESS_GREEN;
		}
		if (currentVersion && stateText) headerVersion.textContent += ' · ' + stateText;
		const stateLine = this.el('div', 'ut-settings-row-label text-text-300', stateText || localize('settings.update_never'));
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
		const { container, group } = this.createSection('settings.section_more');

		const row = this.createRow('ut-settings-row-split');
		row.appendChild(this.el('span', 'ut-settings-row-label text-text-100', localize('settings.language_label')));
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
		group.appendChild(debug.row);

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
		const row = this.createRow('ut-settings-row-stack');
		const head = this.el('div', 'ut-settings-action-row');
		const label = this.el('span', 'ut-settings-row-label text-text-100', localize('common.debug_logs'));
		label.title = localize('settings.debug_hint');
		const debugStatus = this.el('span', 'ut-settings-status text-xs');
		const debugToggleBtn = this.createButton(localize('settings.debug_show'), 'secondary', () => this.toggleDebugLogs());
		const debugCopyBtn = this.createButton(localize('settings.debug_copy'), 'secondary', () => this.copyDebugLogs());
		debugCopyBtn.title = localize('settings.debug_hint');
		head.appendChild(label);
		head.appendChild(debugStatus);
		head.appendChild(debugToggleBtn);
		head.appendChild(debugCopyBtn);
		row.appendChild(head);
		row.appendChild(this.createButton('Toggle network diagnostics', 'secondary', async () => {
			const enabled = localStorage.getItem('claude_usage_debug_net') !== '1';
			localStorage.setItem('claude_usage_debug_net', enabled ? '1' : '0');
			await browser.storage.local.set({ debug_mode_until: enabled ? Date.now() + 86400000 : 0 });
			location.reload();
		}));
		row.appendChild(this.createButton('Copy network diagnostics', 'secondary', async () => {
			try {
				await navigator.clipboard.writeText(networkDiagnosticsText());
				debugStatus.textContent = localize('settings.debug_copied');
			} catch {
				debugStatus.textContent = 'Clipboard unavailable';
			}
		}));

		const debugLogView = this.el('pre', 'ut-settings-log-view bg-bg-100 text-text-300');
		debugLogView.style.display = 'none';
		row.appendChild(debugLogView);

		const debugClearRow = this.el('div', 'ut-settings-action-row ut-settings-log-actions');
		debugClearRow.style.display = 'none';
		debugClearRow.appendChild(this.createButton(localize('settings.clear'), 'secondary', () => this.clearDebugLogs()));
		row.appendChild(debugClearRow);

		return { row, elements: { debugStatus, debugToggleBtn, debugLogView, debugClearRow } };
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

	async copyDebugLogs() {
		const status = this.elements.debugStatus;
		try {
			const text = await this.readDebugLogText();
			await navigator.clipboard.writeText(`${this.debugLogHeader()}\n${text || localize('settings.debug_empty')}`);
			status.style.color = SUCCESS_GREEN;
			status.textContent = localize('settings.debug_copied');
		} catch (e) {
			status.style.color = RED_WARNING;
			status.textContent = '✗';
			await Log('warn', 'Settings: Copying debug logs failed:', e);
		}
		setTimeout(() => { status.textContent = ''; }, 2000);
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
		const prefs = await browser.storage.local.get(['usagePlacement', 'showPeakBadge']);
		this.elements.selectPlacement(prefs.usagePlacement || 'sidebar');
		this.elements.peak.checked = prefs.showPeakBadge !== false;
		try {
			const [enabled, threshold] = await Promise.all([
				sendBackgroundMessage({ type: 'getResetNotifEnabled' }),
				sendBackgroundMessage({ type: 'getResetNotifThreshold' })
			]);
			this.elements.notifToggle.checked = !!enabled;
			this.elements.notifThreshold.value = String(threshold ?? 100);
			this.elements.notifThreshold.disabled = !enabled;
			this.elements.notifThresholdRow.style.display = enabled ? '' : 'none';
		} catch (e) {
			await Log('warn', 'Settings: Failed to load notification settings:', e);
		}

		try {
			const override = await sendBackgroundMessage({ type: 'getLanguageOverride' });
			this.elements.languageSelect.value = override && LANGUAGE_NAMES[override] ? override : '';
			this.elements.languageReloadRow.style.display = this.pendingLanguageReload ? '' : 'none';
		} catch (e) {
			await Log('warn', 'Settings: Failed to load language override:', e);
		}

		try {
			const info = await sendBackgroundMessage({ type: 'getUpdateStatus' });
			this.elements.updateAutoToggle.checked = info?.autoCheck !== false;
			this.renderUpdateStatus(info?.currentVersion, info?.status);
		} catch (e) {
			await Log('warn', 'Settings: Failed to load update status:', e);
		}

		// Build display toggle checkboxes
		await this.rebuildDisplayToggles();
	}
}

// Self-initialize
const settingsCard = new SettingsCard();
