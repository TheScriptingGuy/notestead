// The Data API client (ADR-0004 R-M4 §1, ADR-0013, ADR-0003 A14 §9). One transport: every request is made here, with the
// `ApiAccess` of the call that asks (a base URL and the token valid for that call). The client keeps neither between calls.
//   - A JSON body goes out through toAsciiJson, as application/json; a multipart upload goes out unchanged.
//   - The token travels as the one `token` query parameter (the Data API's way), and is never logged: log lines hold the method,
//     the path and the status only, never a query, and an error names the method and path only.
import { randomBytes } from 'node:crypto';
import { toAsciiJson } from './asciiJson.ts';

export { toAsciiJson };
export { decodeHtmlReferences, normaliseRound, normaliseText, normaliserRounds } from './urlNormaliser.ts';
export type { Normalised } from './urlNormaliser.ts';

export interface ApiAccess {
	baseUrl: string;
	token: string;
}

export interface DataApiResponse {
	status: number;
	json?: unknown;
	text: string;
}

export interface MultipartFile {
	name: string;
	mime: string;
	data: Uint8Array;
}

export type Query = Record<string, string | number>;

export interface DataApiClient {
	get: (access: ApiAccess, path: string, query?: Query) => Promise<DataApiResponse>;
	post: (access: ApiAccess, path: string, json: unknown, query?: Query) => Promise<DataApiResponse>;
	put: (access: ApiAccess, path: string, json: unknown, query?: Query) => Promise<DataApiResponse>;
	delete: (access: ApiAccess, path: string, query?: Query) => Promise<DataApiResponse>;
	postMultipart: (access: ApiAccess, path: string, parts: { props: Record<string, unknown>; file: MultipartFile }) => Promise<DataApiResponse>;
	// The raw bytes of a response (an attachment's file); the body is not decoded.
	getBytes: (access: ApiAccess, path: string) => Promise<{ status: number; bytes: Uint8Array }>;
	// One JSON-RPC message (or batch) to upstream's `/mcp` (ADR-0004 Decision 2).
	mcp: (access: ApiAccess, message: unknown) => Promise<DataApiResponse>;
}

export type FetchLike = (url: string, init?: { method?: string; headers?: Record<string, string>; body?: string | Uint8Array; signal?: AbortSignal }) => Promise<Response>;

export interface DataApiClientOptions {
	fetch?: FetchLike;
	// One line per request: `Data API <METHOD> <path> -> <status>`; never a query or a token.
	log?: (line: string) => void;
	// ADR-0006 R-M5-S7 §3: a request whose headers and body have not both arrived within this many milliseconds is aborted and rejects with a
	// DataApiTimeoutError. No default: absent, a request waits as long as the server does (in-process callers are bounded by the gate).
	timeoutMs?: number;
}

// A failure that never carries the URL (it holds the token): the method, the path and the error's own name.
export class DataApiError extends Error {}

// The Data API did not answer at all (the connection failed): nothing about the server's own words.
export class DataApiUnreachableError extends DataApiError {}

// The request got no complete answer within the client's `timeoutMs` (ADR-0006 R-M5-S7 §3). The message names the method, the path (never the query) and the timeout.
export class DataApiTimeoutError extends DataApiUnreachableError {
	public readonly timeoutMs: number;

	public constructor(method: string, path: string, timeoutMs: number) {
		super(`Data API ${method} ${path} did not answer within ${timeoutMs} ms`);
		this.timeoutMs = timeoutMs;
	}
}

// The Data API answered with a status the caller does not accept. `error` is the JSON body's `error` string when it has one;
// the message holds the method, the path and the status only.
export class DataApiHttpError extends DataApiError {
	public readonly status: number;
	public readonly error: string | undefined;

	public constructor(method: string, path: string, status: number, error?: string) {
		super(`Data API ${method} ${path} -> ${status}`);
		this.status = status;
		this.error = error;
	}
}

// M4-AC8 (ADR-0008): `POST /notes` copies `file:` and `http(s):` images named in these fields into the profile (upstream's route), so the client
// never sends it any of them, whoever asks. A note's body goes by `PUT /notes/:id`, which never downloads. The message names the field, never its value.
export class PostNotesBodyError extends DataApiError {
	public readonly field: string;

	public constructor(field: string) {
		super(`Data API POST /notes: the client does not send "${field}" with POST /notes (that route downloads the files it names); create the note without it, then set it with PUT /notes/:id`);
		this.field = field;
	}
}

const postNotesForbidden = ['body', 'body_html', 'image_data_url', 'base_url'] as const;
const isNotesPath = (path: string): boolean => path === '/notes' || path.startsWith('/notes/');

// Throws before anything is sent when `json` (an object) has one of the forbidden keys, whatever its value.
const refuseNoteBody = (path: string, json: unknown): void => {
	if (!isNotesPath(path) || typeof json !== 'object' || json === null) return;
	for (const field of postNotesForbidden) if (Object.hasOwn(json, field)) throw new PostNotesBodyError(field);
};

// The `error` string of a response that carries one, else undefined.
export const errorOf = (response: DataApiResponse): string | undefined => {
	const error = (response.json as { error?: unknown } | undefined)?.error;
	return typeof error === 'string' ? error : undefined;
};

const safePath = /^\/(?!\/)[^?#\s\\]*$/;
// A base URL's path prefix (ADR-0004 R-S1b §6): empty, or `/seg` repeated, each segment of URL-unreserved characters and not a dot segment.
const prefixShape = /^(?:\/[A-Za-z0-9._~-]+)*$/;

// A dot segment in any spelling (`.`, `..`, `%2e`, `%2E`, `.%2e`, ...), or an escaped slash or backslash that a server may decode into one.
const hasEscape = (path: string): boolean => /%(?:2f|5c)/i.test(path) || path.split('/').some(segment => /^\.{1,2}$/.test(segment.replace(/%2e/gi, '.')));

// Joined as text: `<origin><prefix><path>`, never `new URL(relative, base)` (which resolves dot segments and `//host`). The query follows, `token` last.
const buildUrl = (access: ApiAccess, path: string, query: Query = {}): string => {
	if (!safePath.test(path)) throw new DataApiError('Data API: the path must start with one "/" and hold no query, fragment or space');
	if (hasEscape(path)) throw new DataApiError('Data API: the path must not hold a dot segment or an escaped slash');
	const base = new URL(access.baseUrl);
	if (base.protocol !== 'http:' && base.protocol !== 'https:') throw new DataApiError('Data API: the base URL must be http or https');
	const rawPrefix = access.baseUrl.replace(/^[a-z][a-z0-9+.-]*:\/\/[^/?#]*/i, '').replace(/\/$/, '');
	if (rawPrefix !== base.pathname.replace(/\/$/, '') || !prefixShape.test(rawPrefix) || hasEscape(rawPrefix) || base.search !== '' || base.hash !== '') {
		throw new DataApiError('Data API: the base URL must be scheme://host[:port] with an optional plain path prefix');
	}
	const url = new URL(`${base.origin}${rawPrefix}${path}`);
	if (url.origin !== base.origin || !url.pathname.startsWith(`${rawPrefix}/`)) throw new DataApiError('Data API: the path leaves the base URL');
	for (const [name, value] of Object.entries(query)) {
		if (name === 'token') throw new DataApiError('Data API: a query may not set the token');
		url.searchParams.append(name, String(value));
	}
	url.searchParams.append('token', access.token);
	return url.href;
};

export const createDataApiClient = (options: DataApiClientOptions = {}): DataApiClient => {
	const send: FetchLike = options.fetch ?? ((url, init) => fetch(url, init));
	const log = options.log ?? (() => undefined);
	const { timeoutMs } = options;

	// Runs `work` under the client's timeout, which covers the headers and the body. The signal is aborted when it fires, and the race ends the wait even
	// for a fetch that ignores its signal. Without `timeoutMs` the work runs as it always did.
	const withDeadline = async <T>(method: string, path: string, work: (signal: AbortSignal | undefined) => Promise<T>): Promise<T> => {
		if (timeoutMs === undefined) return work(undefined);
		const controller = new AbortController();
		let timer: ReturnType<typeof setTimeout> | undefined;
		const expired = new Promise<never>((_resolve, reject) => {
			timer = setTimeout(() => {
				log(`Data API ${method} ${path} timed out`);
				controller.abort();
				reject(new DataApiTimeoutError(method, path, timeoutMs));
			}, timeoutMs);
		});
		const running = work(controller.signal);
		// If the timeout wins, the work's own rejection (an abort) is expected and must not surface.
		running.catch(() => undefined);
		try {
			return await Promise.race([running, expired]);
		} finally {
			clearTimeout(timer);
		}
	};

	const request = async (access: ApiAccess, method: string, path: string, query: Query | undefined, body?: string | Uint8Array, contentType?: string): Promise<DataApiResponse> => {
		const url = buildUrl(access, path, query);
		const headers: Record<string, string> = {};
		if (contentType) headers['Content-Type'] = contentType;
		return withDeadline(method, path, async signal => {
			let response: Response;
			try {
				response = await send(url, { method, headers, ...(body === undefined ? {} : { body }), ...(signal ? { signal } : {}) });
			} catch (error) {
				// The error's text may name the URL; it is not relayed.
				log(`Data API ${method} ${path} failed (${error instanceof Error ? error.name : 'error'})`);
				throw new DataApiUnreachableError(`Data API ${method} ${path} did not answer`);
			}
			const text = await response.text();
			log(`Data API ${method} ${path} -> ${response.status}`);
			let json: unknown;
			try {
				json = JSON.parse(text);
			} catch {
				json = undefined;
			}
			return { status: response.status, ...(json === undefined ? {} : { json }), text };
		});
	};

	const requestBytes = async (access: ApiAccess, path: string): Promise<{ status: number; bytes: Uint8Array }> => {
		const url = buildUrl(access, path);
		return withDeadline('GET', path, async signal => {
			let response: Response;
			try {
				response = await send(url, { method: 'GET', headers: {}, ...(signal ? { signal } : {}) });
			} catch (error) {
				log(`Data API GET ${path} failed (${error instanceof Error ? error.name : 'error'})`);
				throw new DataApiUnreachableError(`Data API GET ${path} did not answer`);
			}
			const bytes = new Uint8Array(await response.arrayBuffer());
			log(`Data API GET ${path} -> ${response.status}`);
			return { status: response.status, bytes };
		});
	};

	const jsonBody = (value: unknown): string => toAsciiJson(value);
	return {
		get: (access, path, query) => request(access, 'GET', path, query),
		post: async (access, path, json, query) => {
			refuseNoteBody(path, json);
			return request(access, 'POST', path, query, jsonBody(json), 'application/json');
		},
		put: (access, path, json, query) => request(access, 'PUT', path, query, jsonBody(json), 'application/json'),
		delete: (access, path, query) => request(access, 'DELETE', path, query),
		postMultipart: async (access, path, parts) => {
			refuseNoteBody(path, parts.props);
			// Built by hand so the file part's Content-Type is exactly the one given (a FormData Blob lower-cases it). Same shapes as fetch's FormData.
			const boundary = `----notestead${randomBytes(16).toString('hex')}`;
			const quoted = (value: string): string => value.replace(/\r/g, '%0D').replace(/\n/g, '%0A').replace(/"/g, '%22');
			const head = (disposition: string, type?: string): Buffer => Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; ${disposition}\r\n${type === undefined ? '' : `Content-Type: ${type}\r\n`}\r\n`, 'utf8');
			const body = Buffer.concat([
				head('name="props"'), Buffer.from(jsonBody(parts.props), 'utf8'), Buffer.from('\r\n'),
				head(`name="data"; filename="${quoted(parts.file.name)}"`, parts.file.mime.replace(/[\r\n]/g, '')), Buffer.from(parts.file.data), Buffer.from(`\r\n--${boundary}--\r\n`),
			]);
			return request(access, 'POST', path, undefined, body, `multipart/form-data; boundary=${boundary}`);
		},
		getBytes: requestBytes,
		mcp: (access, message) => request(access, 'POST', '/mcp', undefined, jsonBody(message), 'application/json'),
	};
};
