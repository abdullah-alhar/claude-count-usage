// The single boundary for how the background reaches claude.ai on behalf of a tab. Claude Desktop
// has one cookie store, so this is a plain background fetch; the rest of the codebase goes through
// getStrategy() so it never has to care about transport.

import { RawLog, sendTabMessage } from './utils.js';
import { ClaudeAPI } from './claude-api.js';

async function Log(...args) {
	await RawLog("container", ...args);
}

class ContainerStrategy {
	async fetch(url, options = {}, tabId) {
		// Only replay reads. HTTP errors are responses and return immediately.
		const delays = [1000, 3000, 8000];
		for (let attempt = 0; ; attempt++) {
			try {
				return await fetch(url, options);
			} catch (error) {
				if (error.name !== 'TypeError' || error.message !== 'Failed to fetch' ||
					(options.method || 'GET') !== 'GET' || options.signal?.aborted) throw error;
				if (attempt === delays.length) {
					if (tabId != null && /^https:\/\/claude\.ai\/api\/organizations\/[\w-]+\/usage$/.test(url)) {
						const reply = await sendTabMessage(tabId, { action: 'fetchInPage', url });
						if (reply) {
							await Log('Usage fetch through tab returned HTTP', reply.status);
							return new Response(JSON.stringify(reply.data), { status: reply.status });
						}
					}
					throw error;
				}
				await new Promise(resolve => setTimeout(resolve, delays[attempt]));
			}
		}
	}

	async activeOrgForTab(tab) {
		try {
			const response = await sendTabMessage(tab.id, { action: "getOrgID" });
			return response?.orgId || null;
		} catch (e) {
			await Log("error", "activeOrgForTab (content script) failed:", e);
			return null;
		}
	}

	apiFor(_ctx, orgId) {
		return new ClaudeAPI(orgId, (url, options) => this.fetch(url, options));
	}

	apiForTab(tab, orgId) {
		return new ClaudeAPI(orgId, (url, options) => this.fetch(url, options, tab?.id));
	}

	apiForRequest(details, orgId) {
		return this.apiForTab({ id: details.tabId }, orgId);
	}
}

const strategy = new ContainerStrategy();

function getStrategy() {
	return strategy;
}

export { getStrategy };
