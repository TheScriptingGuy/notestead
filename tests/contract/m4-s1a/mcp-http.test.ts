// M4-S1a contract suite (docs/test-plans/M4-S1a.md; ADR-0004 R-M4 §1, §6; ADR-0008; ADR-0013): the MCP endpoint the supervisor
// mounts in its own process at :8090/mcp, in the headless image as built, reached from the `back` network (web's /mcp route is
// M4-S1b). A throwaway joplin/server at the pin; the ADR-0006 topology (tests/contract/m3-s6/support.ts). The `mcp_token` secret
// is a podman secret file; MCP clients run in a node container on `back` with the official @modelcontextprotocol/sdk client
// (tests/fixtures/m4-s1a/mcp-client.mjs). One headless container at a time (the `headless` address):
//   main  a plain account, MCP_ALLOWED_ORIGINS=https://notes.example.test, the default rate limits.
//     ac1-http     the SDK client: initialize, tools/list and ping succeed over streamable HTTP with the bearer token. Raw:
//                  initialize → 200 application/json (not an SSE stream), no Mcp-Session-Id (stateless); tools/list → 200 JSON.
//     ht-sv-c      (C-S7-4, M5-S1) raw initialize reports serverInfo.version equal to packages/mcp/package.json's version.
//     ac2-auth     NEG no Authorization, a wrong token of the same length, a Basic credential and the token as ?token= → 401.
//                  Control (the AC's NEG): the correct token without Origin → 200.
//     ac2-origin   NEG Origin https://evil.example with the correct token → 403. Control: the allow-listed Origin → 200.
//     ac19-client  the M2-AC21 1 MiB multi-line non-ASCII body written through notestead-mcp/data-api-client in the image (POST /notes
//                  with metadata, then PUT /notes/:id with the body; tests/fixtures/m4-s1a/in-container/client-write.mjs) reads
//                  back from the CLI with a sha256 equal to the original. (Its NEG is QA's one-off sensitivity run, recorded in
//                  the plan; the `create_note` half is M4-S2's, Interpretation I5.)
//   rl    the same account, MCP_RATE_LIMIT_CALLS=3.
//     ac2-rate     three tools/call requests in a minute → 200 (control: calls under the limit), the fourth → 429 with a
//                  Retry-After of whole seconds.
//   ac2-scan     (M4-H1 in use) no raw log of either headless container holds the MCP token or any Data API token the suite read
//                (each registered the moment it was read), or an unredacted `token=` value; no client result holds either token.
//                Control: both logs have the supervisor's `ready:` line.
import { afterAll, beforeAll, describe, expect, test } from '@jest/globals';
import { createHash, randomBytes } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { largeBody } from '../../e2e/support/noteBodies.ts';
import { createBack, createUser, headlessImage, removeBack, scrub, startObserver, stopContainer, waitForReady } from '../support/headless.ts';
import type { Back, Headless, HeadlessStack, Secret, User } from '../support/headless.ts';
import { createStack, repoRoot, teardownStack } from '../support/podman.ts';
import type { Stack } from '../support/podman.ts';
import { readApiToken } from '../m3-s4/support.ts';
import { direct, directJson, makeGatewayToken, removeDir, startGatewayHeadless, startGatewayStack, stopKeepingLog, tempDir } from '../m3-s6/support.ts';
import type { GatewaySecret } from '../m3-s6/support.ts';
import {
	allowedOrigin, clientWrite, evilOrigin, expectMcp, headers, httpOnly, inContainerArgs, initializeParams, mcpClient, mcpMount, mcpUrl, rpc, step,
} from './support.ts';
import type { HttpResult, SdkResult } from './support.ts';

const minute = 60_000;
const tag = (): string => randomBytes(4).toString('hex');
const sha256 = (s: string): string => createHash('sha256').update(s, 'utf8').digest('hex');

describe('M4-S1a the MCP endpoint at headless:8090/mcp (contract)', () => {
	let stack: Stack | undefined;
	let back: Back | undefined;
	let hs: HeadlessStack;
	let dir = '';
	let mcpToken: GatewaySecret;
	let user: User;
	const scrubbed: Secret[] = [];
	const rawLogs = new Map<string, string>();
	// Every Data API token read during the run (M4-H1: readApiToken registers each one with the scrubber as it reads it).
	const apiTokens: string[] = [];
	const clientOutputs: string[] = [];

	const run = (steps: Parameters<typeof mcpClient>[1]): ReturnType<typeof mcpClient> => {
		const results = mcpClient(hs, steps);
		clientOutputs.push(JSON.stringify(results));
		return results;
	};

	const startMcpHeadless = async (label: string, env: Record<string, string>): Promise<{ h: Headless; observer: string }> => {
		const h = startGatewayHeadless(hs, {
			label, env: { JOPLIN_SERVER_URL: 'http://web:8089/joplin-server', JOPLIN_USERNAME: user.email, ...env }, password: user.password, master: null,
			gateway: null, extraArgs: [...mcpMount(mcpToken), ...inContainerArgs],
		});
		const observer = startObserver(hs, label);
		await waitForReady(observer, h);
		apiTokens.push(readApiToken(h));
		return { h, observer };
	};

	beforeAll(async () => {
		stack = createStack('m4s1amcp', 'm4-s1a');
		back = createBack(stack);
		hs = await startGatewayStack(stack, back);
		dir = tempDir();
		mcpToken = makeGatewayToken(dir, 'mcp_token');
		scrubbed.push(mcpToken);
		user = await createUser(hs.server);
		scrubbed.push(user.password);
		try {
			headlessImage();
		} catch {
			// re-thrown by startHeadless in each describe
		}
	}, 90 * minute);

	afterAll(() => {
		if (stack) {
			for (const [name, log] of rawLogs) writeFileSync(join(stack.logsDir, `${name}.raw-scrubbed.log`), scrub(log, [...scrubbed]));
			writeFileSync(join(stack.logsDir, 'mcp-client-results.json'), scrub(clientOutputs.join('\n'), [...scrubbed]));
		}
		teardownStack(stack);
		removeBack(back);
		removeDir(dir);
	});

	describe('main: MCP_ALLOWED_ORIGINS set, default limits', () => {
		let h: Headless | undefined;
		let observer: string | undefined;

		beforeAll(async () => {
			({ h, observer } = await startMcpHeadless('main', { MCP_ALLOWED_ORIGINS: allowedOrigin }));
		}, 30 * minute);

		afterAll(() => {
			stopContainer(hs, observer);
			stopKeepingLog(hs, h, rawLogs);
		});

		test('ac1-http: the SDK client initializes, lists tools and pings; raw initialize is 200 JSON without a session id', () => {
			const [raw, list, sdk] = run([
				step(hs, rpc('initialize', initializeParams), headers(mcpToken.value)),
				step(hs, rpc('tools/list'), headers(mcpToken.value)),
				{ op: 'sdk', url: mcpUrl(hs), headers: { Authorization: `Bearer ${mcpToken.value}` } },
			]) as [HttpResult, HttpResult, SdkResult];
			expectMcp(raw);
			expect({ status: raw.status, json: /^application\/json/i.test(raw.headers?.['content-type'] ?? ''), session: raw.headers?.['mcp-session-id'] }).toEqual({ status: 200, json: true, session: undefined });
			expect((JSON.parse(raw.body ?? '{}') as { result?: { protocolVersion?: unknown } }).result?.protocolVersion).toEqual(expect.any(String));
			expect({ status: list.status, json: /^application\/json/i.test(list.headers?.['content-type'] ?? ''), tools: Array.isArray((JSON.parse(list.body ?? '{}') as { result?: { tools?: unknown } }).result?.tools) }).toEqual({ status: 200, json: true, tools: true });
			expect({ ok: sdk.ok, error: sdk.error, tools: Array.isArray(sdk.tools), ping: sdk.ping }).toEqual({ ok: true, error: undefined, tools: true, ping: {} });
		}, 10 * minute);

		// C-S7-4 (M5-S7 O1; docs/test-plans/M5-S1.md): the image's entry point passes notestead-mcp's package.json to the supervisor
		// (R-M5-S7 §12, W8), and the HTTP MCP reports its version: in the image, not only under Jest (ht-sv01).
		test('ht-sv-c: initialize over the image\'s /mcp reports serverInfo.version equal to packages/mcp/package.json\'s version', () => {
			const expected = (JSON.parse(readFileSync(join(repoRoot, 'packages', 'mcp', 'package.json'), 'utf8')) as { version: string }).version;
			const [raw] = run([step(hs, rpc('initialize', initializeParams), headers(mcpToken.value))]) as [HttpResult];
			expectMcp(raw);
			const version = (JSON.parse(raw.body ?? '{}') as { result?: { serverInfo?: { version?: unknown } } }).result?.serverInfo?.version;
			expect({ status: raw.status, version }).toEqual({ status: 200, version: expected });
		}, 10 * minute);

		test('ac2-auth: NEG no, wrong, Basic and query tokens → 401; control: the correct token without Origin → 200', () => {
			const wrong = (mcpToken.value[0] === 'f' ? 'e' : 'f') + mcpToken.value.slice(1);
			const results = httpOnly(run([
				step(hs, rpc('tools/list'), headers(null)),
				step(hs, rpc('tools/list'), headers(null, { Authorization: `Bearer ${wrong}` })),
				step(hs, rpc('tools/list'), headers(null, { Authorization: `Basic ${Buffer.from(`x:${mcpToken.value}`).toString('base64')}` })),
				step(hs, rpc('tools/list'), headers(null), `/mcp?token=${mcpToken.value}`),
				step(hs, rpc('tools/list'), headers(mcpToken.value)),
			]));
			expectMcp(results[4]);
			expect(results.map(r => r.status)).toEqual([401, 401, 401, 401, 200]);
		}, 10 * minute);

		test('ac2-origin: NEG Origin https://evil.example → 403; control: the allow-listed Origin → 200', () => {
			const [evil, allowed] = httpOnly(run([
				step(hs, rpc('tools/list'), headers(mcpToken.value, { Origin: evilOrigin })),
				step(hs, rpc('tools/list'), headers(mcpToken.value, { Origin: allowedOrigin })),
			]));
			expectMcp(allowed);
			expect([evil.status, allowed.status]).toEqual([403, 200]);
		}, 10 * minute);

		test('ac19-client: the 1 MiB non-ASCII body written through notestead-mcp/data-api-client (POST metadata, PUT body) reads back with an equal sha256', () => {
			if (!h) throw new Error('the main headless container did not start');
			const run1 = tag();
			const big = largeBody(run1);
			expect(sha256(big.body)).toBe(big.sha256);
			const folder = direct(h, [{ method: 'POST', path: '/folders', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ title: `M4-S1a ac19 ${run1}` }) }]).responses[0];
			expect(folder.status).toBe(200);
			const w = clientWrite(h, { title: `M4-S1a ac19 ${run1} Grüße 中文 😀`, parentId: String(directJson(folder).id), body: big.body });
			expect({ error: w.error, post: w.postStatus, put: w.putStatus }).toEqual({ error: undefined, post: 200, put: 200 });
			const readBack = direct(h, [{ path: `/notes/${w.id}?fields=id,title,body`, digestField: 'body' }]).responses[0];
			expect(readBack.digest).toEqual({ bytes: big.bytes, lines: big.lines, sha256: big.sha256 });
			const title = direct(h, [{ path: `/notes/${w.id}?fields=id,title` }]).responses[0];
			expect(directJson(title).title).toBe(`M4-S1a ac19 ${run1} Grüße 中文 😀`);
		}, 15 * minute);
	});

	describe('rl: MCP_RATE_LIMIT_CALLS=3', () => {
		let h: Headless | undefined;
		let observer: string | undefined;

		beforeAll(async () => {
			({ h, observer } = await startMcpHeadless('rl', { MCP_ALLOWED_ORIGINS: allowedOrigin, MCP_RATE_LIMIT_CALLS: '3' }));
		}, 30 * minute);

		afterAll(() => {
			if (h) apiTokens.push(readApiToken(h));
			stopContainer(hs, observer);
			stopKeepingLog(hs, h, rawLogs);
		});

		test('ac2-rate: three tools/call in a minute → 200 (control), the fourth → 429 with Retry-After in whole seconds', () => {
			const call = (): ReturnType<typeof step> => step(hs, rpc('tools/call', { name: 'nst_no_such_tool', arguments: {} }), headers(mcpToken.value));
			const results = httpOnly(run([call(), call(), call(), call()]));
			expectMcp(results[0]);
			expect({ statuses: results.map(r => r.status), retryAfter: /^\d+$/.test(results[3].headers?.['retry-after'] ?? '') }).toEqual({ statuses: [200, 200, 200, 429], retryAfter: true });
		}, 10 * minute);
	});

	test('ac2-scan: no raw headless log or client result holds the MCP token or a Data API token the suite read; control: both logs say ready', () => {
		expect([...rawLogs.keys()].length).toBe(2);
		expect(apiTokens.length).toBeGreaterThanOrEqual(3);
		const secrets: [string, string][] = [['mcp_token', mcpToken.value], ...apiTokens.map((t, i): [string, string] => [`api.token#${i + 1}`, t])];
		const found: string[] = [];
		for (const [name, log] of rawLogs) {
			expect({ name, ready: /\bready: Data API up on 127\.0\.0\.1:\d+/.test(log) }).toEqual({ name, ready: true });
			for (const [label, value] of secrets) if (log.includes(value)) found.push(`${name}: ${label}`);
			for (const m of log.matchAll(/[?&]token=([^&\s"']+)/gi)) if (m[1] !== '[REDACTED]') found.push(`${name}: unredacted token= value`);
		}
		for (const [label, value] of secrets) if (clientOutputs.some(o => o.includes(value))) found.push(`client results: ${label}`);
		expect(found).toEqual([]);
	});
});
