// ADR-0003 A2 (M3-AC1 contract case, docs/test-plans/M3-S1.md §Rulings applied): the session probe that runs before every
// `joplin sync`. `POST <JOPLIN_SERVER_URL>/api/sessions` {email, password}, JSON headers, 15 s timeout,
// `redirect: 'manual'`; it passes only on HTTP 200 with a JSON body whose `id` is a non-empty string. The session id is
// discarded; `detail` is one of `unreachable:<code>`, `http:<status>`, `auth:403`, `rate-limited:<retry-after s>`.
// Unit layer: a scripted fetch, no network. The expected export is declared here and the module is cast to it, so a
// missing seam fails each test with a message.
import { describe, expect, test } from '@jest/globals';
import * as probes from '../../../packages/headless/src/probes.ts';

interface Probe {
	ok: boolean;
	detail: string;
}

interface FetchInit {
	signal: AbortSignal;
	method?: string;
	headers?: Record<string, string>;
	body?: string;
	redirect?: string;
}

interface FakeResponse {
	status: number;
	text: () => Promise<string>;
	headers: { get: (name: string) => string | null };
}

type FetchLike = (url: string, init: FetchInit) => Promise<FakeResponse>;
type ProbeSession = (serverUrl: string, credentials: { email: string; password: string }, fetchImpl?: FetchLike, timeoutMs?: number) => Promise<Probe>;

const probeSession = (...args: Parameters<ProbeSession>): Promise<Probe> => {
	const fn = (probes as unknown as { probeSession?: ProbeSession }).probeSession;
	if (typeof fn !== 'function') {
		throw new Error('Seam missing (ADR-0003 A2; docs/test-plans/M3-S1.md §Seams): packages/headless/src/probes.ts does not export probeSession(serverUrl, {email, password}, fetchImpl?, timeoutMs?)');
	}
	return fn(...args);
};

const serverUrl = 'http://web:8089/joplin-server';
// A planted marker in the password and in the session id: neither may appear in what the probe returns.
const password = 'nstm3s1PWMARKER Δ$x!';
const sessionId = 'nstm3s1SESSIONIDMARKER';
const credentials = { email: 'm3s1@example.com', password };

const respond = (status: number, body: string, headers: Record<string, string> = {}): FakeResponse => ({
	status,
	text: async () => body,
	headers: { get: (name: string) => headers[name.toLowerCase()] ?? null },
});

// A fetch that records its calls and answers with `answer`.
const scripted = (answer: (url: string, init: FetchInit) => Promise<FakeResponse>): { fetch: FetchLike; calls: { url: string; init: FetchInit }[] } => {
	const calls: { url: string; init: FetchInit }[] = [];
	return { calls, fetch: async (url, init) => {
		calls.push({ url, init });
		return answer(url, init);
	} };
};

const networkError = (code: string): Error => Object.assign(new TypeError('fetch failed'), { cause: Object.assign(new Error(code), { code }) });

const expectNoSecret = (result: Probe): void => {
	const text = JSON.stringify(result);
	expect(text.includes('PWMARKER')).toBe(false);
	expect(text.includes('SESSIONIDMARKER')).toBe(false);
};

describe('ADR-0003 A2 session probe (probeSession)', () => {
	test('s01: 200 with a non-empty string id passes; the request is POST /api/sessions with the JSON credentials, JSON headers and redirect manual', async () => {
		const f = scripted(async () => respond(200, JSON.stringify({ id: sessionId, user_id: 'u1' })));
		const result = await probeSession(serverUrl, credentials, f.fetch);
		expect(result.ok).toBe(true);
		expect(f.calls).toHaveLength(1);
		const [{ url, init }] = f.calls;
		expect(url).toBe(`${serverUrl}/api/sessions`);
		expect(init.method).toBe('POST');
		expect(init.redirect).toBe('manual');
		expect(init.signal).toBeInstanceOf(AbortSignal);
		const headers = Object.fromEntries(Object.entries(init.headers ?? {}).map(([k, v]) => [k.toLowerCase(), v]));
		expect(headers['content-type']).toMatch(/^application\/json/);
		expect(headers.accept).toMatch(/application\/json/);
		expect(JSON.parse(init.body ?? '')).toEqual({ email: credentials.email, password });
		expectNoSecret(result);
	});

	test.each([
		['no id', JSON.stringify({ user_id: 'u1' })],
		['an empty id', JSON.stringify({ id: '', user_id: 'u1' })],
		['a non-string id', JSON.stringify({ id: 42 })],
		['a body that is not JSON', '<html>login</html>'],
	])('s02: 200 with %s fails as http:200', async (_label, body) => {
		const result = await probeSession(serverUrl, credentials, scripted(async () => respond(200, body)).fetch);
		expect(result).toEqual({ ok: false, detail: 'http:200' });
	});

	test('s03: 403 (wrong email or password) fails as auth:403', async () => {
		const result = await probeSession(serverUrl, credentials, scripted(async () => respond(403, JSON.stringify({ error: 'Invalid email or password' }))).fetch);
		expect(result).toEqual({ ok: false, detail: 'auth:403' });
		expectNoSecret(result);
	});

	test('s04: 429 with Retry-After fails as rate-limited:<seconds>', async () => {
		const result = await probeSession(serverUrl, credentials, scripted(async () => respond(429, JSON.stringify({ error: 'Too many login attempts. Please try again in 37 seconds.' }), { 'retry-after': '37' })).fetch);
		expect(result).toEqual({ ok: false, detail: 'rate-limited:37' });
	});

	test('s05: a redirect is not followed and fails as http:<status>', async () => {
		const f = scripted(async () => respond(302, '', { location: 'https://login.example.test/' }));
		const result = await probeSession(serverUrl, credentials, f.fetch);
		expect(result).toEqual({ ok: false, detail: 'http:302' });
		expect(f.calls).toHaveLength(1);
		expect(f.calls[0].init.redirect).toBe('manual');
	});

	test('s06: 5xx fails as http:<status>', async () => {
		const result = await probeSession(serverUrl, credentials, scripted(async () => respond(502, 'Bad Gateway')).fetch);
		expect(result).toEqual({ ok: false, detail: 'http:502' });
	});

	test.each(['ECONNRESET', 'ECONNREFUSED', 'EAI_AGAIN'])('s07: a network error (%s) fails as unreachable:<code>', async code => {
		const result = await probeSession(serverUrl, credentials, scripted(async () => {
			throw networkError(code);
		}).fetch);
		expect(result).toEqual({ ok: false, detail: `unreachable:${code}` });
	});

	test('s08: a server that never answers is cut off by the timeout and fails as unreachable:<…>', async () => {
		const f = scripted((_url, init) => new Promise<FakeResponse>((_resolve, reject) => {
			init.signal.addEventListener('abort', () => reject(init.signal.reason ?? new DOMException('timed out', 'TimeoutError')), { once: true });
		}));
		const t0 = Date.now();
		const result = await probeSession(serverUrl, credentials, f.fetch, 200);
		expect(Date.now() - t0).toBeLessThan(5_000);
		expect(result.ok).toBe(false);
		expect(result.detail).toMatch(/^unreachable:/);
	});

	test('s09 NEG: the planted password and session id markers appear in no result, in any branch (control: they are in the request and the response)', async () => {
		const answers: (() => Promise<FakeResponse>)[] = [
			async () => respond(200, JSON.stringify({ id: sessionId })),
			async () => respond(200, JSON.stringify({ token: sessionId })),
			async () => respond(403, JSON.stringify({ error: `Invalid email or password ${password}` })),
			async () => respond(500, `stack trace with ${password} and ${sessionId}`),
			async () => {
				throw networkError('ECONNRESET');
			},
		];
		for (const answer of answers) {
			const f = scripted(answer);
			const result = await probeSession(serverUrl, credentials, f.fetch);
			expect(f.calls[0].init.body).toContain('PWMARKER'); // control: the needle is the one sent
			expectNoSecret(result);
		}
	});
});
