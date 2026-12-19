// HTTP readiness probes on public interfaces only:
// - the sync target's `GET <JOPLIN_SERVER_URL>/api/ping` (Joplin Server API: `{"status":"ok",…}`);
// - the CLI Data API's `GET /ping` on 127.0.0.1 (REST Data API: the text `JoplinClipperServer`).
// Waiting is always for a condition (a successful probe), with a deadline; never a fixed sleep. Timers are the global
// setTimeout (not node:timers/promises) so that fake timers drive them in tests.

export interface ProbeResult {
	ok: boolean;
	// What was seen, for the log: "ok", "HTTP 502", "ECONNREFUSED", … Never a URL with a query or a secret.
	detail: string;
}

export interface FetchInit {
	signal: AbortSignal;
	method?: string;
	headers?: Record<string, string>;
	body?: string;
	redirect?: 'follow' | 'manual' | 'error';
}

export interface FetchResponse {
	status: number;
	text: () => Promise<string>;
	headers?: { get: (name: string) => string | null };
}

export type FetchLike = (url: string, init: FetchInit) => Promise<FetchResponse>;

const describeError = (error: unknown): string => {
	const e = error as { name?: string; message?: string; cause?: { code?: string; message?: string } };
	if (e?.name === 'TimeoutError' || e?.name === 'AbortError') return 'timed out';
	return e?.cause?.code ?? e?.cause?.message ?? e?.message ?? String(error);
};

export const pingSyncTarget = async (serverUrl: string, fetchImpl: FetchLike = fetch, timeoutMs = 15_000): Promise<ProbeResult> => {
	try {
		const res = await fetchImpl(`${serverUrl}/api/ping`, { signal: AbortSignal.timeout(timeoutMs), headers: { Accept: 'application/json' } });
		const text = await res.text();
		if (res.status !== 200) return { ok: false, detail: `HTTP ${res.status}` };
		let status: unknown;
		try {
			status = (JSON.parse(text) as { status?: unknown }).status;
		} catch {
			return { ok: false, detail: 'not a Joplin Server ping response' };
		}
		return status === 'ok' ? { ok: true, detail: 'ok' } : { ok: false, detail: `status ${JSON.stringify(status)}` };
	} catch (error) {
		return { ok: false, detail: describeError(error) };
	}
};

// ADR-0003 A2: the session probe that runs before every `joplin sync`. It is the request upstream's client sends first
// (`POST /api/sessions`), so it travels the same route as the sync. It passes only on HTTP 200 with a JSON body whose
// `id` is a non-empty string. The session id and the response body are discarded, and `detail` is only a
// classification (`unreachable:<code>`, `http:<status>`, `auth:403`, `rate-limited:<seconds>`): neither the password nor
// the id can reach a log through the result.
// ADR-0003 A11 §2: Joplin Server's own refusal is a JSON object with a string `error` field. Any other 403 (a proxy's HTML
// page, plain text, other JSON) is an ordinary failure. The body is read here only and never logged or kept.
const isJoplinServerError = (text: string): boolean => {
	try {
		const body = JSON.parse(text) as unknown;
		return typeof body === 'object' && body !== null && !Array.isArray(body) && typeof (body as { error?: unknown }).error === 'string';
	} catch {
		return false;
	}
};

export const probeSession = async (serverUrl: string, credentials: { email: string; password: string }, fetchImpl: FetchLike = fetch, timeoutMs = 15_000): Promise<ProbeResult> => {
	let res: FetchResponse;
	let text: string;
	try {
		res = await fetchImpl(`${serverUrl}/api/sessions`, {
			method: 'POST',
			signal: AbortSignal.timeout(timeoutMs),
			redirect: 'manual',
			headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
			body: JSON.stringify({ email: credentials.email, password: credentials.password }),
		});
		text = await res.text();
	} catch (error) {
		const e = error as { name?: string; message?: string; cause?: { code?: string; message?: string } };
		const timedOut = e?.name === 'TimeoutError' || e?.name === 'AbortError';
		const code = timedOut ? 'timeout' : (e?.cause?.code ?? 'error');
		return { ok: false, detail: `unreachable:${code}` };
	}
	if (res.status === 200) {
		try {
			const id = (JSON.parse(text) as { id?: unknown } | null)?.id;
			if (typeof id === 'string' && id !== '') return { ok: true, detail: 'ok' };
		} catch {
			// not JSON: classified below
		}
		return { ok: false, detail: 'http:200' };
	}
	if (res.status === 403) return { ok: false, detail: isJoplinServerError(text) ? 'auth:403' : 'http:403' };
	if (res.status === 429) {
		const seconds = Number.parseInt(res.headers?.get('retry-after') ?? '', 10);
		return { ok: false, detail: Number.isFinite(seconds) && seconds >= 0 ? `rate-limited:${seconds}` : 'http:429' };
	}
	return { ok: false, detail: `http:${res.status}` };
};

export const dataApiPingText = 'JoplinClipperServer';

export const pingDataApi = async (port: number, fetchImpl: FetchLike = fetch, timeoutMs = 5_000): Promise<ProbeResult> => {
	try {
		const res = await fetchImpl(`http://127.0.0.1:${port}/ping`, { signal: AbortSignal.timeout(timeoutMs) });
		const text = await res.text();
		if (res.status === 200 && text === dataApiPingText) return { ok: true, detail: 'ok' };
		return { ok: false, detail: `HTTP ${res.status}` };
	} catch (error) {
		return { ok: false, detail: describeError(error) };
	}
};

export interface WaitOptions {
	timeoutMs: number;
	intervalMs?: number;
	// Stops waiting early (for example: the process that should answer has exited).
	abortIf?: () => string | undefined;
}

// Polls `probe` until it succeeds. Rejects with the last detail when the deadline passes or `abortIf` names a reason.
export const waitUntilReady = async (probe: () => Promise<ProbeResult>, options: WaitOptions): Promise<void> => {
	const deadline = Date.now() + options.timeoutMs;
	let last: ProbeResult = { ok: false, detail: 'not probed' };
	for (;;) {
		const reason = options.abortIf?.();
		if (reason) throw new Error(reason);
		last = await probe();
		if (last.ok) return;
		if (Date.now() >= deadline) throw new Error(`not ready after ${options.timeoutMs} ms (last: ${last.detail})`);
		await new Promise<void>(resolve => setTimeout(resolve, options.intervalMs ?? 250));
	}
};
