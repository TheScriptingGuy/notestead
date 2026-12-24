// M4-S1b, ADR-0004 R-S1b §6 (QA finding F1; docs/test-plans/M4-S1b.md §"R-S1b §6: the URL path prefix"): NOTESTEAD_DATA_API_URL may
// carry a path prefix P, so stdio reaches the gateway at http://<web>:8080/api. P is empty or segments `/<seg>`, each
// [A-Za-z0-9._~-]+ and not `.` or `..`; no percent-encoding, no `//`, no `\`; one trailing `/` removed. data-api-client joins
// `<origin><P>` + path as text, refuses `.`/`..` segments in any spelling, and checks the built pathname starts with `<P>/`.
// The bin and the client are the packages' own (packages/mcp/src/stdioConfig.ts, packages/mcp/bin/notestead-mcp.ts,
// packages/data-api-client/src/index.ts); the client's transport is a jest.fn `fetch` that records what would go on the wire.
//   up01 `http://h:8080/api` and `…/api/` give the same base `http://h:8080/api`; a deeper prefix of allowed characters is kept.
//   up02 on that base, GET /notes with a query requests exactly `http://h:8080/api/notes?fields=id&limit=1&token=<T>`, token last;
//        the same through loadStdioConfig's result (the bin's path end to end, without a process).
//   up03 GUARD a base without a path is unchanged: `http://127.0.0.1:41184` (and with a trailing `/`) → the same; /notes →
//        `http://127.0.0.1:41184/notes?…&token=<T>`.
//   up04 GUARD the bin exits 64 for `…/api/../x`, `…/a%2Fb`, `…//api`, `…/./api`, `…/api\x` (stdin open, nothing written): one
//        stderr line names NOTESTEAD_DATA_API_URL, nothing on stdout, the value not echoed. parseDataApiUrl refuses each too.
//        Passes before §6 (the old rule refused every path); with up01 it proves the new rule is a prefix rule, not "any path".
//   up05 NEG on an /api base the client refuses route paths that leave the prefix (`/../mcp`, `/%2e%2e/mcp`, `/%2E%2E/mcp`,
//        `/.%2e/mcp`, `/notes/../../mcp`, `/./notes`) with a DataApiError, and sends no request. Control: up02 on the same base.
//   up06 NEG (QA decision at VERIFY, beyond §6's text): an escaped slash or backslash in a route path (`/notes%2f..%2fmcp`,
//        `/notes%2F..%2Fmcp`, `/notes%5c..%5cmcp`) is refused and nothing is sent. No route the client offers has free text in its
//        path (route names and 32-hex ids only), and a server that decodes before routing would turn it into a `/` or `\`.
//        Control: free text in the query (`/`, `%2f`, `\`, `..`) is sent, under /api/search, as the exact query value, token last.
import { describe, expect, jest, test } from '@jest/globals';
import { spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { waitFor } from '../../support/poll.ts';
import { loadClientModule } from '../m4-s1a/support.ts';
import type { DataApiClient, FetchLike } from '../m4-s1a/support.ts';
import { findRepoRoot } from '../../support/repoRoot.ts';

const repo = findRepoRoot();
const mcpDir = join(repo, 'packages', 'mcp');
const token = 'a1b2c3d4e5f60718293a4b5c6d7e8f90';
const urlVar = 'NOTESTEAD_DATA_API_URL';

interface StdioConfigModule {
	parseDataApiUrl: (raw: string | undefined) => string;
	loadStdioConfig: (env: Record<string, string | undefined>, readFile?: (path: string) => string) => { dataApiUrl: string; token: string };
}

const loadStdioConfigModule = async (): Promise<StdioConfigModule> => (await import(join(mcpDir, 'src', 'stdioConfig.ts'))) as StdioConfigModule;

const binPath = (): string => {
	const pkg = JSON.parse(readFileSync(join(mcpDir, 'package.json'), 'utf8')) as { bin?: Record<string, string> };
	const file = join(mcpDir, pkg.bin?.['notestead-mcp'] ?? 'missing');
	if (!existsSync(file)) throw new Error('the notestead-mcp bin is missing (M4-S1b st01)');
	return file;
};

// What the client would send: each fetch call's URL, as a string.
const recordingClient = async (): Promise<{ client: DataApiClient; urls: () => string[]; fetchMock: jest.Mock<FetchLike> }> => {
	const mod = await loadClientModule();
	const fetchMock = jest.fn<FetchLike>(async () => new Response('{"items":[]}', { status: 200, headers: { 'Content-Type': 'application/json' } }));
	return { client: mod.createDataApiClient({ fetch: fetchMock }), urls: () => fetchMock.mock.calls.map(([u]) => String(u)), fetchMock };
};

const lastParam = (url: string): string | undefined => [...new URL(url).searchParams.keys()].pop();

describe('M4-S1b R-S1b §6: the Data API URL path prefix (stdio config and data-api-client)', () => {
	test('up01 `http://h:8080/api` and `http://h:8080/api/` give the same base; a deeper prefix of allowed characters is kept', async () => {
		const { parseDataApiUrl } = await loadStdioConfigModule();
		const parsed = (raw: string): string => {
			try {
				return parseDataApiUrl(raw);
			} catch (error) {
				return `refused: ${(error as Error).message}`;
			}
		};
		expect([parsed('http://h:8080/api'), parsed('http://h:8080/api/'), parsed('https://notes.example.test/a/b-c_d~e.f/')])
			.toEqual(['http://h:8080/api', 'http://h:8080/api', 'https://notes.example.test/a/b-c_d~e.f']);
	});

	test('up02 on an /api base, GET /notes requests http://h:8080/api/notes?fields=id&limit=1&token=<T>, token last (direct and via loadStdioConfig)', async () => {
		const { client, urls } = await recordingClient();
		await client.get({ baseUrl: 'http://h:8080/api', token }, '/notes', { fields: 'id', limit: 1 });
		let viaConfig = '';
		try {
			const { loadStdioConfig } = await loadStdioConfigModule();
			viaConfig = loadStdioConfig({ [urlVar]: 'http://h:8080/api/', NOTESTEAD_DATA_API_TOKEN: token }).dataApiUrl;
		} catch (error) {
			viaConfig = `refused: ${(error as Error).message}`;
		}
		if (viaConfig.startsWith('http')) await client.get({ baseUrl: viaConfig, token }, '/notes', { fields: 'id', limit: 1 });
		const want = `http://h:8080/api/notes?fields=id&limit=1&token=${token}`;
		expect({ viaConfig, sent: urls(), tokenLast: urls().map(lastParam) }).toEqual({ viaConfig: 'http://h:8080/api', sent: [want, want], tokenLast: ['token', 'token'] });
	});

	test('up03 GUARD a base without a path is unchanged, and /notes goes to <origin>/notes with the token last', async () => {
		const { parseDataApiUrl } = await loadStdioConfigModule();
		expect([parseDataApiUrl('http://127.0.0.1:41184'), parseDataApiUrl('http://127.0.0.1:41184/')]).toEqual(['http://127.0.0.1:41184', 'http://127.0.0.1:41184']);
		const { client, urls } = await recordingClient();
		await client.get({ baseUrl: 'http://127.0.0.1:41184', token }, '/notes', { fields: 'id' });
		expect(urls()).toEqual([`http://127.0.0.1:41184/notes?fields=id&token=${token}`]);
	});

	describe('bad prefixes', () => {
		const bad = ['http://h:8080/api/../x', 'http://h:8080/a%2Fb', 'http://h:8080//api', 'http://h:8080/./api', 'http://h:8080/api\\x'];

		test('up04 GUARD parseDataApiUrl refuses each bad prefix, naming the variable and never the value', async () => {
			const { parseDataApiUrl } = await loadStdioConfigModule();
			const outcome = (raw: string): Record<string, unknown> => {
				try {
					return { raw, returned: parseDataApiUrl(raw) };
				} catch (error) {
					const message = (error as Error).message;
					return { raw, named: message.includes(urlVar), echoed: message.includes(raw) || message.includes(raw.slice('http://h:8080'.length)) };
				}
			};
			expect(bad.map(outcome)).toEqual(bad.map(raw => ({ raw, named: true, echoed: false })));
		});

		test('up04 GUARD the bin exits 64 for each bad prefix before reading stdin: one stderr line names the variable, empty stdout', async () => {
			const bin = binPath();
			const results: Record<string, unknown>[] = [];
			for (const raw of bad) {
				const child = spawn(process.execPath, [bin], { cwd: mcpDir, env: { PATH: process.env.PATH ?? '/usr/bin:/bin', [urlVar]: raw, NOTESTEAD_DATA_API_TOKEN: token }, stdio: ['pipe', 'pipe', 'pipe'] });
				let stdout = '';
				let stderr = '';
				child.stdout.on('data', c => {
					stdout += String(c);
				});
				child.stderr.on('data', c => {
					stderr += String(c);
				});
				const exited = new Promise<number | null>(resolve => child.once('exit', code => resolve(code)));
				try {
					await waitFor(`the bin to refuse ${urlVar}`, async () => (child.exitCode !== null || child.signalCode !== null ? true : undefined), { timeoutMs: 30_000, intervalMs: 50 });
				} finally {
					if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
					child.stdin.destroy();
				}
				const code = await exited;
				results.push({ raw, code, stdout, named: stderr.split('\n').filter(l => l.includes(urlVar)).length, leaked: stderr.includes(token) });
			}
			expect(results).toEqual(bad.map(raw => ({ raw, code: 64, stdout: '', named: 1, leaked: false })));
		}, 120_000);
	});

	test('up05 NEG on an /api base, route paths that leave the prefix are refused with a DataApiError and no request is sent', async () => {
		const { client, fetchMock } = await recordingClient();
		const escapes = ['/../mcp', '/%2e%2e/mcp', '/%2E%2E/mcp', '/.%2e/mcp', '/notes/../../mcp', '/./notes'];
		const outcomes: Record<string, unknown>[] = [];
		for (const path of escapes) {
			const before = fetchMock.mock.calls.length;
			let refused = '';
			try {
				await client.get({ baseUrl: 'http://h:8080/api', token }, path);
			} catch (error) {
				refused = (error as Error).constructor.name;
			}
			outcomes.push({ path, refused, sent: fetchMock.mock.calls.slice(before).map(([u]) => new URL(String(u)).pathname) });
		}
		expect(outcomes).toEqual(escapes.map(path => ({ path, refused: 'DataApiError', sent: [] })));
	});

	test('up06 NEG an escaped slash or backslash in a route path is refused and not sent; control: the same characters in the query are sent intact', async () => {
		const { client, fetchMock, urls } = await recordingClient();
		const escapes = ['/notes%2f..%2fmcp', '/notes%2F..%2Fmcp', '/notes%5c..%5cmcp', '/notes%5C..%5Cmcp'];
		const outcomes: Record<string, unknown>[] = [];
		for (const path of escapes) {
			const before = fetchMock.mock.calls.length;
			let refused = '';
			try {
				await client.get({ baseUrl: 'http://h:8080/api', token }, path);
			} catch (error) {
				refused = (error as Error).constructor.name;
			}
			outcomes.push({ path, refused, sent: fetchMock.mock.calls.length - before });
		}
		expect(outcomes).toEqual(escapes.map(path => ({ path, refused: 'DataApiError', sent: 0 })));
		const text = 'a/b %2f c\\d ../x';
		await client.get({ baseUrl: 'http://h:8080/api', token }, '/search', { query: text, fields: 'id' });
		const sent = new URL(urls().pop() ?? 'http://invalid/');
		expect({ path: sent.pathname, query: sent.searchParams.get('query'), last: [...sent.searchParams.keys()].pop() }).toEqual({ path: '/api/search', query: text, last: 'token' });
	});
});
