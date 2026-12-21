(function () {
	// Get patterns from the script element's data attribute
	const script = document.currentScript;
	const patterns = JSON.parse(script.dataset.patterns);

	if (!patterns) return;

	const originalFetch = window.fetch;

	// Derive counts in the caller's world. Neither the request body nor prompt crosses the bridge.
	function summarize(body) {
		if (typeof body !== 'string') return {};
		let data;
		try { data = JSON.parse(body); } catch { return { locale: new URLSearchParams(body).get('locale') }; }
		if (!data) return {};
		const count = text => text && window.GPTTokenizer_o200k_base ? window.GPTTokenizer_o200k_base.countTokens(text) : 0;
		const tools = Array.isArray(data.tools) ? data.tools : [];
		return { model: data.model, locale: data.locale, turn_message_uuids: {
			assistant_message_uuid: data.turn_message_uuids?.assistant_message_uuid
		}, promptCount: count(data.prompt), hasAttachments: !!(data.attachments?.length || data.files?.length),
			toolCounts: tools.filter(t => t?.name && !['artifacts_v0', 'repl_v0'].includes(t.type))
				.map(t => count(t.name + ' ' + (t.description || '') + ' ' + JSON.stringify(t.input_schema || {}))) };
	}

	window.fetch = async (...args) => {
		const [input, config] = args;

		// A Request passed between frames belongs to a different constructor.
		let url;
		try {
			url = new URL(input?.url ?? input, window.location.href).href;
		} catch {
			return originalFetch(...args);
		}

		const details = {
			url: url,
			method: config?.method || input?.method || 'GET'
		};

		if (patterns.onBeforeRequest.regexes.some(pattern => new RegExp(pattern).test(url))) {
			let summary = {};
			try { summary = summarize(config?.body); } catch {}
			window.dispatchEvent(new CustomEvent('interceptedRequest', { detail: { ...details, summary } }));
		}

		const response = await originalFetch(...args);

		if (patterns.onCompleted.regexes.some(pattern => new RegExp(pattern).test(url))) {
			window.dispatchEvent(new CustomEvent('interceptedResponse', {
				detail: {
					...details,
					status: response.status,
					statusText: response.statusText
				}
			}));
		}

		return response;
	};
})();