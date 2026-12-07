// The request lines of a `web` container's access log, as Caddy wrote them (FLAKE-2 F2-4). Unlike tests/e2e/support/accessLog.ts,
// the raw `request.uri` is kept, query included, so a caller can match the exact request it sent. Only the value of a `token`
// query parameter is replaced (defence in depth: Caddy already redacts it, and the Data API token must never reach a report). A key
// is matched the way a server reads it: percent-decoded and without case (`TOKEN`, `%74oken`); the key is kept as written, and a key
// that does not decode is left alone (FLAKE-2 minor, FL1-U05).
export interface AccessRequest { method: string; uri: string; ts: number }

const isTokenKey = (key: string): boolean => {
	try {
		return decodeURIComponent(key).toLowerCase() === 'token';
	} catch {
		return false;
	}
};

const redactToken = (uri: string): string => {
	const q = uri.indexOf('?');
	if (q < 0) return uri;
	const hash = uri.indexOf('#', q);
	const end = hash < 0 ? uri.length : hash;
	const query = uri.slice(q + 1, end).split('&').map(pair => {
		const eq = pair.indexOf('=');
		return eq >= 0 && isTokenKey(pair.slice(0, eq)) ? `${pair.slice(0, eq)}=***` : pair;
	}).join('&');
	return `${uri.slice(0, q + 1)}${query}${uri.slice(end)}`;
};

export const parseAccessRequests = (text: string): AccessRequest[] => {
	const out: AccessRequest[] = [];
	for (const line of text.split('\n')) {
		if (!line.startsWith('{')) continue;
		let parsed: { logger?: unknown; ts?: unknown; request?: { method?: unknown; uri?: unknown } };
		try {
			parsed = JSON.parse(line) as typeof parsed;
		} catch {
			continue;
		}
		if (typeof parsed.logger !== 'string' || !parsed.logger.startsWith('http.log.access')) continue;
		const { method, uri } = parsed.request ?? {};
		if (typeof method !== 'string' || typeof uri !== 'string' || typeof parsed.ts !== 'number') continue;
		out.push({ method, uri: redactToken(uri), ts: Math.round(parsed.ts * 1000) });
	}
	return out;
};
