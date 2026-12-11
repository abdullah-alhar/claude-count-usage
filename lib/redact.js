// Keep only diagnostic vocabulary. Arbitrary strings can be chat text even when
// they contain no recognizable secret, identifier or header.
function redact(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'boolean' || value == null) return value;
  if (Array.isArray(value)) return value.map(redact);
  if (typeof value !== 'string') return '[redacted]';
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
