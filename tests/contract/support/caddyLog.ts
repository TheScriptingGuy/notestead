// Caddy's own error-logger lines in a container log (tests/unit/harness/caddy-error-log.test.ts). The access log also writes a 5xx answer
// at level "error" (logger http.log.access…), so a bare `"level":"error"` match is no proof that the proxy logged its failure.
export const proxyErrorLines = (log: string): string[] => log.split('\n').filter(l => {
	if (!l.startsWith('{')) return false;
	try {
		const e = JSON.parse(l) as { level?: unknown; logger?: unknown };
		return e.level === 'error' && typeof e.logger === 'string' && /^http\.log\.error(?:\.|$)/.test(e.logger);
	} catch {
		return false;
	}
});
