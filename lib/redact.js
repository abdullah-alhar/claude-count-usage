// BEGIN generated log labels (node scripts/build-log-labels.js)
var redactLabels = new Set([
  "API or orgId not provided, cannot fetch Google Drive document",
  "API: Requesting information for conversation:",
  "Account language change detected in PUT body:",
  "Account language changed to",
  "Alarm triggered:",
  "Background received message:",
  "Base64 length:",
  "Branch switch detected — fetching fresh data for:",
  "Cache miss for sync source:",
  "CacheV2: Fast path — cache active, boundary at",
  "CacheV2: Found",
  "CacheV2: Slow path — active anchor at",
  "CacheV2: Slow path — checking",
  "CacheV2: Trunk has",
  "Calibration load failed:",
  "Calibration log error:",
  "Config received...",
  "Could not extract document UUID from URL or metadata",
  "Could not find matching model, returning default",
  "Could not get conversation data, exiting...",
  "Done initializing.",
  "Download error:",
  "Error checking reset status:",
  "Error fetching Google Drive document:",
  "Error processing GitHub sync source:",
  "Failed to arm periodic alarms:",
  "Failed to create reset notification:",
  "Failed to fetch Google Drive document:",
  "Failed to fetch account locale:",
  "Failed to fetch account settings:",
  "Failed to fetch org info:",
  "Failed to fetch pre-message usage snapshot:",
  "Failed to fetch profile tokens:",
  "Failed to initialize Chat Token Counter:",
  "Failed to load tracker styles:",
  "Failed to report stream completion:",
  "Fetch failed:",
  "Fetched account settings for:",
  "Fetched org info for:",
  "Fetching Google Drive document content:",
  "Got intercepted request",
  "Got intercepted response",
  "Hit cache boundary at message:",
  "Hit the billing page, let's make sure we get the updated subscription tier in case it was changed...",
  "Incognito mode: skipping sidebar anchor wait",
  "Incomplete GitHub sync config",
  "Initialization complete. Ready to track tokens.",
  "Instance already running, stopping",
  "Intercepted request:",
  "Invalidated account settings cache for:",
  "Invalidated profile tokens cache for:",
  "LengthUI: Conversation changed, requesting data",
  "LengthUI: Ignoring stale conversation update for",
  "LengthUI: Initializing...",
  "LengthUI: Model changed, recalculating displays",
  "LengthUI: Not ready, queueing conversation update",
  "LengthUI: Not ready, queueing usage update",
  "LengthUI: Ready",
  "LengthUI: renderAll - detected:",
  "Login screen detected, waiting before retry...",
  "Manual usage refresh failed:",
  "Model from request:",
  "No sidebar anchor found and no login screen detected, proceeding anyway",
  "No turn_message_uuids.assistant_message_uuid in the completion body —",
  "Org info missing capabilities; not caching:",
  "Post-stream refetch already deferred - coalescing",
  "Post-stream usage refresh failed:",
  "Processing sync source:",
  "Processing sync:",
  "Request sent - URL:",
  "Reset notification sent",
  "Reset refresh alarm fired but no claude.ai tab open",
  "Reset refresh completed for org:",
  "Reset refresh failed:",
  "Resource timing unavailable:",
  "Retrieved Google Drive document content successfully:",
  "Running authoritative pass for",
  "SSE partial usage listener failed:",
  "SSE stream received:",
  "SSE usage:",
  "Script already running, stopping duplicate",
  "Sending message to tab:",
  "Sent update messages to tab",
  "Setting:",
  "Settings: Clearing debug logs failed:",
  "Settings: Copying diagnostics failed:",
  "Settings: Failed to load language override:",
  "Settings: Failed to load notifications:",
  "Settings: Failed to load update status:",
  "Settings: Failed to save automatic install toggle:",
  "Settings: Failed to save automatic update check toggle:",
  "Settings: Failed to save language override:",
  "Settings: Failed to start the update:",
  "Settings: Manual update check failed:",
  "Settings: Manual usage refresh failed:",
  "Stream completion: no baseline for",
  "Stream completion: provisional length",
  "Task processing failed:",
  "Tree GET for",
  "Update check failed:",
  "Update check:",
  "Updating all tabs with usage data",
  "Updating tab with conversation metrics:",
  "Usage delta recorded",
  "Usage fetch through tab returned HTTP",
  "Usage settings failed to open:",
  "UsageUI: Initializing...",
  "UsageUI: Not ready, queueing update",
  "UsageUI: Ready",
  "UsageUI: Refresh request after a usage load failure failed:",
  "UsageUI: Retrying missing usage windows",
  "Using cached sync data for:",
  "activeOrgForTab (content script) failed:",
  "app ready",
  "authoritative pass: modelVersion -",
  "authoritative pass: modelVersion final:",
  "background",
  "child-process-gone",
  "claude-api",
  "claude.ai dom-ready",
  "claude.ai load failed",
  "claude.ai loaded",
  "claude.ai navigation",
  "container",
  "error",
  "extension load failed",
  "extension loaded",
  "getUsageData failed:",
  "onBeforeRequest: storing modelVersion:",
  "processes",
  "render-process-gone",
  "runtime loaded",
  "startup",
  "tokenManagement",
  "utils",
  "warn",
  "window created",
  "window responsive again",
  "window unresponsive"
]);
// END generated log labels

// Keep only diagnostic vocabulary. Arbitrary strings can be chat text even when
// they contain no recognizable secret, identifier or header.
function redact(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'boolean' || value == null) return value;
  if (Array.isArray(value)) return value.map(redact);
  // Errors keep their type, code and HTTP status. The message must pass like any other string.
  if (typeof value === 'object' && typeof value.stack === 'string' && typeof value.message === 'string') {
    const name = /^(?:[A-Z][A-Za-z]{0,30})?Error$/.test(value.name) ? value.name : 'Error';
    const code = /^E[A-Z_]{2,30}$/.test(value.code) ? ' ' + value.code : '';
    const status = Number.isInteger(value.status) ? ' HTTP ' + value.status : '';
    return name + code + status + ': ' + redact(value.message);
  }
  if (typeof value !== 'string') return '[redacted]';
  if (redactLabels.has(value)) return value;
  const prefixed = value.match(/^((?:[A-Z][A-Za-z]{0,30})?Error): (.*)$/);
  if (prefixed) return prefixed[1] + ': ' + redact(prefixed[2]);
  // Fixed-shape details: numbers and Electron/Chromium vocabulary only.
  const shapes = [
    /^Failed to fetch$/,
    /^HTTP \d{3} when fetching usage limits$/,
    /^GitHub responded \d{3}$/,
    /^Update download failed with HTTP \d{3}$/,
    /^\d+\.\d+\.\d+ in \d+ms from (?:extension|extension\.old|injected-extension)$/,
    /^(?:(?:GPU|Utility|Zygote|Sandbox helper|Pepper Plugin|Unknown) )?reason=[a-z-]{1,30} exit=-?\d+$/,
    /^-?\d+ ERR_[A-Z_]+$/,
    /^(?:(?:Browser|Tab|Utility|GPU|Zygote)@\+\d+ms ?)+$/
  ];
  if (shapes.some(shape => shape.test(value))) return value;
  const safe = /^(?:before|completed|fetch|xhr|xmlhttprequest|POST|GET|PUT|PATCH|DELETE|OPTIONS|HEAD|page|iframe|worker|unknown|main|renderer|https:\/\/claude\.ai|text\/event-stream|application\/(?:json|connect\+proto|connect\+json)|known endpoint|stream candidate|composer candidate|mainFrame|subFrame|other|background|content|startup|debug|warn|error|tracker|Diagnostic event|Waiting for tracker to start…|SSE stream received:|SSE usage:|Got intercepted request|Got intercepted response|Update check:|Manual usage refresh failed:)$/;
  if (safe.test(value)) return value;
  if (value.startsWith('/')) {
    const pathname = value.split(/[?#]/)[0];
    return pathname.split('/').map(segment =>
      /^(?:|api|organizations|chat_conversations|completion2?|retry_completion2?|usage|settings|chat|v1|sessions|events)$/.test(segment)
        ? segment : '[redacted]').join('/');
  }
  return '[redacted]';
}
if (typeof module !== 'undefined' && module.exports) module.exports = redact;
else globalThis.redact = redact;
