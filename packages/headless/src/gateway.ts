// The opt-in Data API gateway (ADR-0003 Decision 5 and A14, ADR-0008; M3-AC11, M3-AC13). With DATA_API_GATEWAY=true the supervisor's
// endpoint serves `/api` and `/api/*`: a request that presents the gateway token is forwarded to the CLI's Data API with the internal
// token, through `withApi`, so the cycle queue, the search hold and the attachment hold apply. Per request, in A14's order:
//   1. authenticate (403), 2. route (404), 3. queue (`withApi`), 4. forward, 5. relay, 6. one log line.
// The internal token (`api.token`) is only ever put on the request to the CLI. It is in no response, no log line and no error text: an
// error from the connection is mapped to a fixed body and its own text is dropped. The write-hygiene steps of M3-S6b (body cap,
// the `file:` guard, the re-escaping) belong between steps 2 and 3 and are not here.
import { createHash, timingSafeEqual } from 'node:crypto';
import { decodeHTML } from 'entities';
import { request as httpRequest } from 'node:http';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { unescape as unescapeQuery } from 'node:querystring';
import { ShuttingDownError, SyncingError } from './apiQueue.ts';
import type { InFlightBudget } from './gatewayBudget.ts';
import type { ApiAccess, SyncStrategy } from './syncStrategy.ts';

export const gatewayPrefix = '/api';
// A14 §4: the documented Data API routes. Anything else (the CLI's own `auth`, `master_keys`, `services`, `mcp`, ...) is not published.
export const allowedRoutes: readonly string[] = ['ping', 'notes', 'folders', 'tags', 'resources', 'search', 'events', 'revisions'];
export const forbiddenBody = '{"error":"Invalid or missing gateway token"}';
export const notFoundBody = '{"error":"Not Found"}';
const maxLoggedPathChars = 200;
// A14 §6: the cap on a client's body, counted on its bytes before escaping. Multipart bodies outside the notes route may be larger (attachments).
export const gatewayMaxBodyBytes = 10 * 1024 * 1024;
export const gatewayMaxUploadBytes = 100 * 1024 * 1024;
// A15 §4 (b): the bodies the gateway holds in memory at once, as reservations (an upload counts 1 x, a re-escaped JSON body 4 x).
export const gatewayInFlightBudgetBytes = 160 * 1024 * 1024;
const busyBody = '{"error":"The gateway is busy with other large requests; retry in 5 s"}';
// A14 §7: the fields of `POST /notes` that upstream downloads `file:` and `http(s):` URLs from, in the order they are checked.
const guardedFields = ['body', 'body_html', 'image_data_url', 'base_url'] as const;

export interface GatewayOptions {
	// The gateway token (config.gatewayToken).
	token: string;
	withApi: SyncStrategy['withApi'];
	// The supervisor's logger: adds the time and redacts known secrets.
	log: (line: string) => void;
	// GATEWAY_ALLOW_FILE_URLS=true turns the `file:` guard of `POST /notes` off (A14 §7).
	allowFileUrls?: boolean;
	// The supervisor's one in-flight budget (R-M4 §6), shared with the MCP endpoint.
	budget: InFlightBudget;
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

// A14 §6 (ADR-0013 Decision 3, L27): the CLI's body parser mangles raw non-ASCII bytes, so a JSON body goes out ASCII-only. The body is
// decoded once as UTF-8 and every UTF-16 code unit from U+0080 is written as `\uXXXX`, lexically: nothing is parsed or re-serialised.
// A non-ASCII character right after an odd run of backslashes is left as it is: escaping it would turn an invalid `\é` into the valid
// `\\u00e9` and change what the body means.
export const escapeJsonBody = (body: Buffer): Buffer => Buffer.from(
	body.toString('utf8').replace(/(\\*)([\u0080-\uffff])/g, (match, slashes: string, c: string) => (slashes.length % 2 === 1 ? match : `${slashes}\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`)),
	'utf8',
);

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

const isMultipart = (req: IncomingMessage): boolean => (req.headers['content-type'] ?? '').startsWith('multipart/form-data');

const tooLargeBody = (cap: number): string => JSON.stringify({ error: `Request body too large: the gateway accepts at most ${cap} bytes` });

const guardError = (field: string): string => JSON.stringify({ error: `POST /notes: ${field} contains "file:"; the gateway refuses it because POST /notes copies file: URLs into the note. Create the note without ${field}, then set it with PUT /notes/:id, which never downloads files (or set GATEWAY_ALLOW_FILE_URLS=true)` });
const unreadableError = (field: string): string => JSON.stringify({ error: `POST /notes: the gateway cannot check ${field} for "file:" (too deeply nested); create the note without ${field}, then set it with PUT /notes/:id` });
const multipartNoteError = '{"error":"POST /notes through the gateway takes a JSON body"}';

const guardRounds = 16;

// ADR-0003 A16 §2: one round removes what some upstream stage may delete (backslashes, whitespace, control and format characters),
// decodes HTML character references, percent-decodes (never throws: invalid UTF-8 becomes U+FFFD), and removes again.
const removeDeletable = (text: string): string => text.replace(/[\\\s\p{Cc}\p{Cf}]/gu, '');
const percentDecode = (text: string): string => text.replace(/(?:%[0-9a-fA-F]{2})+/g, run => Buffer.from(run.replace(/%/g, ''), 'hex').toString('utf8'));
const guardRound = (text: string): string => removeDeletable(percentDecode(decodeHTML(removeDeletable(text))));

type TextCheck = 'clean' | 'file' | 'unreadable';

// A16 §2: rounds until the text stops changing; `file:` (ASCII case-insensitive) in any round's result refuses. A text that still changes in
// the 16th round can't be shown clean.
const checkText = (text: string): TextCheck => {
	let current = text;
	for (let round = 1; round <= guardRounds; round++) {
		const next = guardRound(current);
		if (next.toLowerCase().includes('file:')) return 'file';
		if (next === current) return 'clean';
		current = next;
	}
	return 'unreadable';
};

// A14 §7, A16 §3: the first guarded field that can form `file:` (or can't be checked), as the answer's body; undefined when none can or the
// body is not a JSON object (it is then forwarded). A non-string value is checked as its JSON text and as its String() text.
const fileGuardRefusal = (body: Buffer): string | undefined => {
	let parsed: unknown;
	try {
		parsed = JSON.parse(body.toString('utf8'));
	} catch {
		return undefined;
	}
	if (typeof parsed !== 'object' || parsed === null) return undefined;
	const record = parsed as Record<string, unknown>;
	for (const field of guardedFields) {
		const value = record[field];
		if (value === undefined) continue;
		const texts: string[] = [];
		try {
			if (typeof value === 'string') texts.push(value);
			else texts.push(JSON.stringify(value), String(value));
		} catch {
			// Fail closed: a value that can't be turned into text is refused, whatever it holds.
			return unreadableError(field);
		}
		for (const text of texts) {
			const result = checkText(text);
			if (result === 'file') return guardError(field);
			if (result === 'unreadable') return unreadableError(field);
		}
	}
	return undefined;
};

type Buffered = { body: Buffer } | { gone: true } | { tooLarge: true };

// A14 §6: the whole body, counted as it arrives. A client that leaves first, or goes over the cap, ends it.
const readBody = (req: IncomingMessage, res: ServerResponse, cap: number): Promise<Buffered> => new Promise<Buffered>(resolve => {
	const chunks: Buffer[] = [];
	let size = 0;
	let settled = false;
	const settle = (result: Buffered): void => {
		if (settled) return;
		settled = true;
		req.off('data', onData);
		resolve(result);
	};
	const onData = (chunk: Buffer): void => {
		size += chunk.length;
		if (size > cap) settle({ tooLarge: true });
		else chunks.push(chunk);
	};
	req.on('data', onData);
	req.once('end', () => settle({ body: Buffer.concat(chunks) }));
	req.once('error', () => settle({ gone: true }));
	req.once('aborted', () => settle({ gone: true }));
	res.once('close', () => settle({ gone: true }));
});

// Runs the request against the CLI: only Content-Type and Content-Length go out, only Content-Type, Content-Disposition and
// Content-Length come back (A14 §5). The request body was buffered before the call was queued (A14 §6); the answer streams.
// A client that has gone (the response is closed or its socket is destroyed): nothing is sent to the CLI for it.
const clientGone = (req: IncomingMessage, res: ServerResponse): boolean => res.destroyed || res.closed || Boolean(req.socket?.destroyed) || req.errored !== null;

const forward = (api: ApiAccess, req: IncomingMessage, res: ServerResponse, path: string, body: Buffer): Promise<void> => new Promise<void>((resolve, reject) => {
	// The client may have left while the call was queued (a cycle): a write is not executed for it, and the call must settle.
	if (clientGone(req, res)) {
		resolve();
		return;
	}
	const base = new URL(api.baseUrl);
	const headers: Record<string, string> = {};
	if (req.headers['content-type']) headers['Content-Type'] = req.headers['content-type'];
	// The client sent a body (Content-Length or chunked): it goes out with the length of the buffered (and maybe escaped) bytes.
	const hasBody = req.headers['content-length'] !== undefined || req.headers['transfer-encoding'] !== undefined;
	if (hasBody) headers['Content-Length'] = String(body.length);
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
	out.end(body);
});

export const createGateway = (options: GatewayOptions): ((req: IncomingMessage, res: ServerResponse) => void) => {
	const { budget } = options;
	return (req, res) => {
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
		// Ours, not the CLI's: a fixed body for the client, the error for the log (the supervisor's logger redacts it). Never body text.
		const internalError = (error: unknown): void => {
			options.log(`Data API gateway: unexpected error on ${method} ${loggedPath(target)}: ${error instanceof Error ? `${error.name}: ${error.message}` : String(error)}`);
			if (res.headersSent) res.destroy();
			else sendJson(res, 500, '{"error":"Internal error"}');
		};

		// Queue (A7 §4, A9): the call runs when the Data API is up, the index is ready and the blob is decrypted.
		const queue = (body: Buffer): Promise<void> => {
			const get = method === 'GET';
			const resourceId = get && segments[0] === 'resources' && segments.length === 3 && segments[2] === 'file' && /^[0-9a-f]{32}$/.test(segments[1]) ? segments[1] : undefined;
			const clientQuery = queryPieces(rawQuery).filter(piece => piece.name !== 'token').map(piece => piece.raw);
			if (clientGone(req, res)) return Promise.resolve();
			return options.withApi(
				api => forward(api, req, res, `${rest}?${[...clientQuery, `token=${api.token}`].join('&')}`, body),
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
					internalError(error);
				}
			});
		};

		// 3. The body (A14 §6): the cap, then the whole body in memory, before anything is queued.
		const cap = segments[0] === 'notes' || !isMultipart(req) ? gatewayMaxBodyBytes : gatewayMaxUploadBytes;
		const refuseTooLarge = (): void => sendJson(res, 413, tooLargeBody(cap), { Connection: 'close' });
		if (Number(req.headers['content-length']) > cap) {
			refuseTooLarge();
			return;
		}
		// The reservation (A15 §4 (b)): fixed here, before the body is read. 0 without a body; 4 x for a re-escaped JSON POST/PUT; else 1 x. The
		// size is the Content-Length, or the cap for a chunked body.
		const chunked = req.headers['transfer-encoding'] !== undefined;
		const size = chunked ? cap : Number(req.headers['content-length'] ?? 0);
		const reservation = size > 0 ? size * ((method === 'POST' || method === 'PUT') && !isMultipart(req) ? 4 : 1) : 0;
		if (!budget.tryReserve(reservation)) {
			sendJson(res, 503, busyBody, { 'Retry-After': '5', Connection: 'close' });
			return;
		}
		// Released once, when the exchange with the client is over and the gateway's own handling has settled (A18 §4).
		let exchangeOver = false;
		let handled = false;
		let released = false;
		const maybeRelease = (): void => {
			if (released || !exchangeOver || !handled) return;
			released = true;
			budget.release(reservation);
		};
		if (res.closed) exchangeOver = true;
		else {
			res.once('close', () => {
				exchangeOver = true;
				maybeRelease();
			});
		}
		void readBody(req, res, cap).then(buffered => {
			if ('tooLarge' in buffered) {
				refuseTooLarge();
				return;
			}
			// A client that left while its body arrived (or while the last bytes were read): nothing is queued for it.
			if ('gone' in buffered || clientGone(req, res)) return;
			let body = buffered.body;
			// 4. `POST /notes` copies `file:` URLs into the note, so the gateway refuses them (A14 §7) unless the operator allows it.
			if (method === 'POST' && segments[0] === 'notes' && !options.allowFileUrls) {
				if (isMultipart(req)) {
					sendJson(res, 400, multipartNoteError);
					return;
				}
				const refusal = fileGuardRefusal(body);
				if (refusal) {
					sendJson(res, 400, refusal);
					return;
				}
			}
			// 5. A JSON body goes out ASCII-only (ADR-0013); multipart is forwarded byte for byte.
			if ((method === 'POST' || method === 'PUT') && !isMultipart(req)) body = escapeJsonBody(body);
			return queue(body);
		}).catch((error: unknown) => internalError(error)).finally(() => {
			handled = true;
			maybeRelease();
		});
	};
};
