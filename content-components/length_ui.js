/* global CONFIG, trackerStartupFailed, Log, setupTooltip, getTooltipPortal, getResetTimeHTML, sleep, sendBackgroundMessage, getActiveOrgId,
   isMobileView, isCodePage, UsageData, ConversationData, getConversationId, getCurrentModel,
   getCurrentModelVersion, SUCCESS_GREEN, getSeverityColorForLimit, getSeverityColorForRemaining, SELECTORS,
   LayoutManager, mountToAnchor, localize, fmtNum, onSsePartialUsage, shouldApplySseSession */
'use strict';

// Length UI actor - handles all conversation-related displays
function renderStat(element, prefix, value, color, suffix = '') {
	const span = document.createElement('span');
	span.textContent = value;
	if (color) span.style.color = color;
	element.replaceChildren(prefix, span, suffix);
	return span;
}

class LengthUI {
	constructor() {
		// State
		this.state = {
			usageData: null,
			conversationData: null,
			currentModel: null,
			currentModelVersion: null,
			nextMessageCost: null,
			cachedUntilTimestamp: null,
		};

		// Element references
		this.elements = {
			titleArea: null,
			tooltips: null,
		};

		// Update loop timing
		this.lastHighUpdate = 0;
		this.highUpdateFrequency = 750;

		this.uiReady = false;
		this.pendingUpdates = { usage: null, conversation: null };

		this.setupMessageListeners();
		this.init();
	}

	// ========== SETUP ==========

	setupMessageListeners() {
		browser.runtime.onMessage.addListener((message) => {
			const myOrgId = getActiveOrgId();
			if (message.type === 'updateUsage') {
				const msgOrgId = message.data.usageData?.orgId;
				if (msgOrgId && myOrgId && msgOrgId !== myOrgId) return;
				this.handleUsageUpdate(message.data.usageData);
			}
			if (message.type === 'updateConversationData') {
				const msgOrgId = message.data.conversationData?.orgId;
				if (msgOrgId && myOrgId && msgOrgId !== myOrgId) return;
				this.handleConversationUpdate(message.data.conversationData);
			}
		});

	}

	async init() {
		await Log('LengthUI: Initializing...');

		while (!CONFIG) {
			if (trackerStartupFailed) return;
			await sleep(100);
		}

		this.elements.titleArea = this.createTitleAreaElements();
		this.elements.tooltips = this.createTooltips();
		this.attachTooltips();

		this.uiReady = true;
		await Log('LengthUI: Ready');

		// Process pending updates (only most recent matters)
		if (this.pendingUpdates.usage) {
			this.state.usageData = UsageData.fromJSON(this.pendingUpdates.usage);
			this.pendingUpdates.usage = null;
		}
		if (this.pendingUpdates.conversation) {
			const currentConvoId = getConversationId();
			if (!this.pendingUpdates.conversation.conversationId || !currentConvoId ||
				this.pendingUpdates.conversation.conversationId === currentConvoId) {
				this.state.conversationData = ConversationData.fromJSON(this.pendingUpdates.conversation);
				await this.renderAll();
			}
			this.pendingUpdates.conversation = null;
		}

		this.startUpdateLoop();
	}

	// ========== CREATE (pure DOM construction) ==========

	createTitleAreaElements() {
		const container = document.createElement('div');
		container.className = 'text-text-500 text-xs ut-select-none ut-title-stats';
		container.style.marginTop = '2px';
		container.style.flexBasis = '100%'; // Force onto its own line

		const length = document.createElement('span');
		const cost = document.createElement('span');
		const cached = document.createElement('span');

		return { container, length, cost, cached };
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

		return {
			length: create(localize('length.tooltip_length')),
			cost: create(localize('length.tooltip_cost')),
			cached: create(localize('length.tooltip_cached')),
		};
	}

	attachTooltips() {
		setupTooltip(this.elements.titleArea.length, this.elements.tooltips.length);
		setupTooltip(this.elements.titleArea.cost, this.elements.tooltips.cost);
		setupTooltip(this.elements.titleArea.cached, this.elements.tooltips.cached);
	}

	// ========== MOUNT (attach to page) ==========

	mountTitleArea() {
		const anchor = LayoutManager.getAnchor('titleArea');
		if (!anchor) return false;
		return mountToAnchor(this.elements.titleArea.container, anchor);
	}

	// ========== RENDER (state → DOM) ==========

	async renderAll() {
		const tier = this.state.usageData?.subscriptionTier;
		const conversationModel = this.state.conversationData?.modelVersion || null;
		this.state.currentModel = await getCurrentModel(200, tier, conversationModel);
		this.state.currentModelVersion = await getCurrentModelVersion(200, tier, conversationModel);
		await Log('LengthUI: renderAll - detected:', this.state.currentModelVersion,
			'| stored on conversation:', this.state.conversationData?.modelVersion,
			'| isCurrentlyCached:', this.state.conversationData?.isCurrentlyCached(this.state.currentModelVersion));
		this.renderCostAndLength();
	}

	renderCostAndLength() {
		const { conversationData, currentModel, currentModelVersion } = this.state;
		const { length, cost, cached, container } = this.elements.titleArea;

		if (!conversationData) {
			renderStat(length, localize('length.label') + ': ', localize('common.na'), null, ' ' + localize('common.unit_tokens'));
			cost.textContent = '';
			cached.textContent = '';
			this.renderTitleContainer();
			return;
		}

		// Length
		const lengthColor = getSeverityColorForLimit(conversationData.length, CONFIG.WARNING.LENGTH);
		const lengthLabel = conversationData.lengthIsEstimate ? localize('length.label_estimate') : localize('length.label');
		renderStat(length, lengthLabel + ': ', fmtNum(conversationData.length), lengthColor, ' ' + localize('common.unit_tokens'));
		if (conversationData.lengthIsEstimate) {
			const badge = document.createElement('span');
			badge.className = 'ut-estimate-badge';
			badge.title = localize('length.tooltip_length_note') || 'Estimated';
			badge.textContent = '~est';
			length.append(' ', badge);
		}

		// Update length tooltip based on estimate status
		const baseTooltip = localize('length.tooltip_length');
		this.elements.tooltips.length.textContent = conversationData.lengthIsEstimate
			? baseTooltip + '\n\n' + localize('length.tooltip_length_note')
			: baseTooltip;

		// Cost
		const weightedCost = conversationData.getWeightedFutureCost(currentModel, currentModelVersion);
		this.state.nextMessageCost = weightedCost;

		let costColor;
		if (conversationData.isCurrentlyCached(currentModelVersion)) {
			costColor = SUCCESS_GREEN;
		} else {
			costColor = getSeverityColorForLimit(conversationData.cost, CONFIG.WARNING.COST);
		}

		// If we're spending credits rather than plan usage, display in dollars instead of credits
		const { usageData } = this.state;

		if (usageData?.isSpendingCredits(currentModel)) {
			const dollars = this.extraUsageDollars(conversationData, currentModel, currentModelVersion);
			renderStat(cost, localize('length.cost') + ': ', '$' + dollars.toFixed(2), costColor);
		} else {
			renderStat(cost, localize('length.cost') + ': ', fmtNum(weightedCost), costColor, ' ' + localize('common.unit_credits'));
		}

		// Cached
		if (conversationData.isCurrentlyCached(currentModelVersion)) {
			this.state.cachedUntilTimestamp = conversationData.conversationIsCachedUntil;
			const timeInfo = conversationData.getTimeUntilCacheExpires();
			const time = renderStat(cached, localize('length.cached_prefix') + ' ', localize('time.m', { m: timeInfo.minutes }), SUCCESS_GREEN);
			time.className = 'ut-cached-time';
		} else {
			this.state.cachedUntilTimestamp = null;
			cached.textContent = '';
		}

		this.renderTitleContainer();
	}

	// Dollar cost of the next message when it's billed against credits.
	// During extra usage, cache reads cost 10% of input (not free), so interpolate between the
	// cached (free) and uncached (full price) costs. This is technically not entirely accurate,
	// but it's accurate enough and doesn't require reworking half the codebase.
	extraUsageDollars(conversationData, currentModel, currentModelVersion) {
		const weight = CONFIG.MODEL_WEIGHTS[currentModel] ?? CONFIG.FALLBACK_MODEL_WEIGHT;
		const baseFutureCost = conversationData.isCurrentlyCached(currentModelVersion) ? conversationData.futureCost : conversationData.uncachedFutureCost;
		const interpolatedFutureCost = baseFutureCost +
			CONFIG.EXTRA_USAGE_CACHING_MULTIPLIER * (conversationData.uncachedFutureCost - baseFutureCost);
		return Math.round(interpolatedFutureCost * weight) / 1_000_000;
	}

	renderTitleContainer() {
		const { length, cost, cached, container } = this.elements.titleArea;
		container.textContent = '';

		let elements;
		if (isMobileView()) {
			elements = [length, cached].filter(el => el.textContent);
		} else {
			elements = [length, cost, cached].filter(el => el.textContent);
		}

		const separator = ' | ';

		elements.forEach((element, index) => {
			container.appendChild(element);
			if (index < elements.length - 1) {
				const sep = document.createElement('span');
				sep.textContent = separator;
				container.appendChild(sep);
			}
		});
	}

	renderCachedTime() {
		const { cachedUntilTimestamp } = this.state;
		if (!cachedUntilTimestamp) return false;

		const now = Date.now();
		const diff = cachedUntilTimestamp - now;

		if (diff <= 0) {
			this.state.cachedUntilTimestamp = null;
			this.elements.titleArea.cached.textContent = '';
			this.renderTitleContainer();
			return true; // Cache expired
		}

		const timeSpan = this.elements.titleArea.cached.querySelector('.ut-cached-time');
		if (timeSpan) {
			const minutes = Math.ceil(diff / (1000 * 60));
			timeSpan.textContent = localize('time.m', { m: minutes });
		}

		return false;
	}

	// ========== MESSAGE HANDLERS ==========

	handleUsageUpdate(usageDataJSON) {
		if (!this.uiReady) {
			Log('LengthUI: Not ready, queueing usage update');
			this.pendingUpdates.usage = usageDataJSON;
			return;
		}

		this.state.usageData = UsageData.fromJSON(usageDataJSON);
		// Re-render cost display too — it depends on usageData for the credits/dollars switch
		if (this.state.conversationData) {
			this.renderCostAndLength();
		}
	}

	handleConversationUpdate(conversationDataJSON) {
		if (!this.uiReady) {
			Log('LengthUI: Not ready, queueing conversation update');
			this.pendingUpdates.conversation = conversationDataJSON;
			return;
		}

		// Ignore updates for a different conversation (stale responses from rapid switching)
		const currentConvoId = getConversationId();
		if (conversationDataJSON.conversationId && currentConvoId &&
			conversationDataJSON.conversationId !== currentConvoId) {
			Log('LengthUI: Ignoring stale conversation update for', conversationDataJSON.conversationId);
			return;
		}

		this.state.conversationData = ConversationData.fromJSON(conversationDataJSON);
		this.renderAll();
	}

	// ========== UPDATE LOOP ==========

	startUpdateLoop() {
		const update = async (timestamp) => {
			if (timestamp - this.lastHighUpdate >= this.highUpdateFrequency) {
				this.lastHighUpdate = timestamp;

				await this.checkConversationChange();
				await this.checkModelChange();
				const cacheExpired = this.renderCachedTime();
				if (cacheExpired && this.state.conversationData?.conversationId) {
					// Request fresh data since futureCost needs recalculating without cache
					sendBackgroundMessage({
						type: 'requestData',
						conversationId: this.state.conversationData.conversationId
					});
				}
				this.mountTitleArea();
			}

			requestAnimationFrame(update);
		};
		requestAnimationFrame(update);
	}

	async checkConversationChange() {
		const newConversation = getConversationId();
		const isHomePage = newConversation === null;

		if (this.state.conversationData?.conversationId != newConversation && !isHomePage
			&& this.state.requestedConversationId !== newConversation) {
			await Log('LengthUI: Conversation changed, requesting data');
			// Guard against re-sending every animation frame while the reply is in flight (a slow
			// transport — e.g. the Brave content-script proxy — would otherwise cause a request storm).
			this.state.requestedConversationId = newConversation;
			sendBackgroundMessage({
				type: 'requestData',
				conversationId: newConversation
			});
			this.state.conversationData = null;
			// Clear old data to avoid showing wrong info
			this.renderCostAndLength();
		}

		if (isHomePage && this.state.conversationData !== null) {
			this.state.conversationData = null;
			this.renderCostAndLength();
		}
	}

	async checkModelChange() {
		const tier = this.state.usageData?.subscriptionTier;
		const conversationModel = this.state.conversationData?.modelVersion || null;
		const newModel = await getCurrentModel(200, tier, conversationModel);
		const newModelVersion = await getCurrentModelVersion(200, tier, conversationModel);
		if ((newModel && newModel !== this.state.currentModel) ||
			(newModelVersion && newModelVersion !== this.state.currentModelVersion)) {
			await Log('LengthUI: Model changed, recalculating displays');
			this.state.currentModel = newModel;
			this.state.currentModelVersion = newModelVersion;
			if (this.state.conversationData) {
				this.renderCostAndLength();
			}
		}
	}
}

// Self-initialize
const lengthUI = new LengthUI();