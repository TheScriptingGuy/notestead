// The opt-in Data API gateway (ADR-0003 Decision 5 and A14, ADR-0008; M3-AC11, M3-AC13). With DATA_API_GATEWAY=true the supervisor's
// endpoint serves `/api` and `/api/*`: a request that presents the gateway token is forwarded to the CLI's Data API with the internal
// token, through `withApi`, so the cycle queue, the search hold and the attachment hold apply. Per request, in A14's order:
//   1. authenticate (403), 2. route (404), 3. queue (`withApi`), 4. forward, 5. relay, 6. one log line.
// The internal token (`api.token`) is only ever put on the request to the CLI. It is in no response, no log line and no error text: an
// error from the connection is mapped to a fixed body and its own text is dropped. The write-hygiene steps of M3-S6b (body cap,
// the `file:` guard, the re-escaping) belong between steps 2 and 3 and are not here.
import { createHash, timingSafeEqual } from 'node:crypto';
import { request as httpRequest } from 'node:http';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { unescape as unescapeQuery } from 'node:querystring';
import { ShuttingDownError, SyncingError } from './apiQueue.ts';
import type { ApiAccess, SyncStrategy } from './syncStrategy.ts';

export const gatewayPrefix = '/api';
// A14 §4: the documented Data API routes. Anything else (the CLI's own `auth`, `master_keys`, `services`, `mcp`, ...) is not published.
export const allowedRoutes: readonly string[] = ['ping', 'notes', 'folders', 'tags', 'resources', 'search', 'events', 'revisions'];
export const forbiddenBody = '{"error":"Invalid or missing gateway token"}';
export const notFoundBody = '{"error":"Not Found"}';
const maxLoggedPathChars = 200;

export interface GatewayOptions {
	// The gateway token (config.gatewayToken).
	token: string;
	withApi: SyncStrategy['withApi'];
	// The supervisor's logger: adds the time and redacts known secrets.
	log: (line: string) => void;
}

export const isGatewayPath = (target: string): boolean => {
	const path = target.split('?')[0];
	return path === gatewayPrefix || path.startsWith(`${gatewayPrefix}/`);
};

const digest = (value: string): Buffer => createHash('sha256').update(value, 'utf8').digest();

// Equal digests, compared in constant time (A14 §3): the length of a presented value tells nothing either.
export const tokenMatches = (presented: string, expected: string): boolean => timingSafeEqual(digest(presented), digest(expected));

// A query string's pieces as written; `name` is the decoded parameter name.
const queryPieces = (rawQuery: string): { raw: string; name: string; value: string }[] => (rawQuery === '' ? [] : rawQuery.split('&').map(raw => {
	const eq = raw.indexOf('=');
	return { raw, name: unescapeQuery(eq < 0 ? raw : raw.slice(0, eq)), value: unescapeQuery(eq < 0 ? '' : raw.slice(eq + 1)) };
}));

// Every credential the client presented (A14 §3): each `Authorization: Bearer ...` header line (Node's `headers` keeps only the first, so
// `rawHeaders` is read) and each query parameter that decodes to `token`. `Basic` and other schemes are not credentials.
export const presentedCredentials = (rawHeaders: string[], rawQuery: string): string[] => {
	const credentials: string[] = [];
	for (let i = 0; i + 1 < rawHeaders.length; i += 2) {
		if (rawHeaders[i].toLowerCase() !== 'authorization') continue;
		const value = rawHeaders[i + 1];
		if (/^bearer(?:[ \t]|$)/i.test(value)) credentials.push(value.slice('bearer'.length).replace(/^[ \t]+/, ''));
	}
	for (const piece of queryPieces(rawQuery)) if (piece.name === 'token') credentials.push(piece.value);
	return credentials;
};

export const authorized = (credentials: string[], token: string): boolean => credentials.length > 0 && credentials.every(c => tokenMatches(c, token));

// A14 §4: decided on the exact string that is forwarded (never normalised or decoded), and a `\` is never forwarded.
export const routeSegments = (rest: string): string[] | null => {
	if (rest.includes('\\')) return null;
	const segments = rest.replace(/^\/+/, '').split('/');
	return allowedRoutes.includes(segments[0]) ? segments : null;
};

// The logged path (A14 §9): with its `/api` prefix, no query, bytes outside printable ASCII percent-encoded, cut at 200 characters.
export const loggedPath = (target: string): string => {
	const path = target.split('?')[0];
	const cut = path.length > maxLoggedPathChars ? `${path.slice(0, maxLoggedPathChars)}…` : path;
	return cut.replace(/[^\x21-\x7e…]/g, c => Array.from(Buffer.from(c, 'utf8'), b => `%${b.toString(16).toUpperCase().padStart(2, '0')}`).join(''));
};

const sendJson = (res: ServerResponse, status: number, text: string, headers: Record<string, string> = {}): void => {
	res.writeHead(status, {
		'Content-Type': 'application/json; charset=utf-8',
		'Content-Length': Buffer.byteLength(text),
		...headers,
	});
	res.end(res.req.method === 'HEAD' ? undefined : text);
};

// The CLI could not be reached or broke the connection (a connection error; its text is dropped, it may name the URL).
class UpstreamError extends Error {
	public readonly headersSent: boolean;

	public constructor(headersSent: boolean) {
		super('the Data API did not answer');
		this.headersSent = headersSent;
	}
}

// Runs the request against the CLI: only Content-Type and Content-Length go out, only Content-Type, Content-Disposition and
// Content-Length come back (A14 §5). The body streams both ways.
// A client that has gone (the response is closed or its socket is destroyed): nothing is sent to the CLI for it.
const clientGone = (req: IncomingMessage, res: ServerResponse): boolean => res.destroyed || res.closed || Boolean(req.socket?.destroyed) || req.errored !== null;

const forward = (api: ApiAccess, req: IncomingMessage, res: ServerResponse, path: string): Promise<void> => new Promise<void>((resolve, reject) => {
	// The client may have left while the call was queued (a cycle): a write is not executed for it, and the call must settle.
	if (clientGone(req, res)) {
		resolve();
		return;
	}
	const base = new URL(api.baseUrl);
	const headers: Record<string, string> = {};
	if (req.headers['content-type']) headers['Content-Type'] = req.headers['content-type'];
	if (req.headers['content-length']) headers['Content-Length'] = req.headers['content-length'];
	let relaying = false;
	const out = httpRequest({ host: base.hostname, port: base.port, method: req.method, path, headers, agent: false }, answer => {
		relaying = true;
		const relayed: Record<string, string | number> = {};
		for (const name of ['content-type', 'content-disposition', 'content-length']) {
			const value = answer.headers[name];
			if (typeof value === 'string') relayed[name] = value;
		}
		res.writeHead(answer.statusCode ?? 502, relayed);
		answer.on('error', () => reject(new UpstreamError(true)));
		answer.on('aborted', () => reject(new UpstreamError(true)));
		answer.on('end', resolve);
		answer.pipe(res);
	});
	out.on('error', () => reject(new UpstreamError(relaying)));
	// A client that goes away takes the CLI request with it.
	res.once('close', () => {
		if (res.writableFinished) return;
		out.destroy();
		resolve();
	});
	req.on('error', () => {
		out.destroy();
		resolve();
	});
	req.pipe(out);
});

export const createGateway = (options: GatewayOptions) => (req: IncomingMessage, res: ServerResponse): void => {
	const started = Date.now();
	const target = req.url ?? '/';
	const method = req.method ?? 'GET';
	// One line per request, whatever the outcome (A14 §9), written when the answer is over (or the client has gone).
	// A client that left before the answer was complete is logged as 499 ("client closed request"), not as the default 200.
	res.once('close', () => options.log(`gateway ${method} ${loggedPath(target)} ${res.writableFinished ? res.statusCode : 499} ${Date.now() - started} ms`));

	const queryAt = target.indexOf('?');
	const rawPath = queryAt < 0 ? target : target.slice(0, queryAt);
	const rawQuery = queryAt < 0 ? '' : target.slice(queryAt + 1);

	// 1. Authenticate, before the route is looked at and without reading the body.
	if (!authorized(presentedCredentials(req.rawHeaders, rawQuery), options.token)) {
		sendJson(res, 403, forbiddenBody, { Connection: 'close' });
		return;
	}
	// 2. Route.
	const rest = rawPath.slice(gatewayPrefix.length);
	const segments = routeSegments(rest);
	if (!segments) {
		sendJson(res, 404, notFoundBody);
		return;
	}
	// 3. Queue (A7 §4, A9): the call runs when the Data API is up, the index is ready and the blob is decrypted.
	const get = method === 'GET';
	const resourceId = get && segments[0] === 'resources' && segments.length === 3 && segments[2] === 'file' && /^[0-9a-f]{32}$/.test(segments[1]) ? segments[1] : undefined;
	const clientQuery = queryPieces(rawQuery).filter(piece => piece.name !== 'token').map(piece => piece.raw);
	if (clientGone(req, res)) return;
	options.withApi(
		api => forward(api, req, res, `${rest}?${[...clientQuery, `token=${api.token}`].join('&')}`),
		{ write: !['GET', 'HEAD', 'OPTIONS'].includes(method), search: get && segments[0] === 'search', ...(resourceId ? { resource: resourceId } : {}) },
	).catch((error: unknown) => {
		if (res.headersSent) {
			res.destroy();
		} else if (error instanceof SyncingError) {
			sendJson(res, error.status, JSON.stringify(error.body), { 'Retry-After': String(error.retryAfter) });
		} else if (error instanceof UpstreamError) {
			sendJson(res, 502, '{"error":"The Data API did not answer"}');
		} else if (error instanceof ShuttingDownError) {
			sendJson(res, 503, '{"error":"Notestead is shutting down"}');
		} else {
			// Ours, not the CLI's: a fixed body for the client, the error for the log (the supervisor's logger redacts it).
			options.log(`Data API gateway: unexpected error on ${method} ${loggedPath(target)}: ${error instanceof Error ? `${error.name}: ${error.message}` : String(error)}`);
			sendJson(res, 500, '{"error":"Internal error"}');
		}
	});
};
