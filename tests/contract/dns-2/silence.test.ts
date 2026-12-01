// DNS-2 AC5 under ADR-0012 (docs/test-plans/DNS-2.md "Replan under ADR-0012", rows dns2-c5a to c5d): the proxy's bounds against a
// planted silence of `web`'s only nameserver (F-STALL, tests/fixtures/dns-2/udp-stall.mjs): a stall shorter than the bounds is
// survived, a longer one fails fast and cleanly at the 10 s dial timeout, with nothing applied twice. No product change is
// tested for: these are the guards that the bounds stay as ADR-0012 §4 keeps them (10 s dial timeout, 15 s cap).
// Each case starts a FRESH `web` (Caddy keeps upstream connections alive) and arms the silence just before its request. Every wait is
// a bounded `waitFor`; the bounds (9 s, 4 s floor, 10 s +/- 0.5 s) are planner-owned. A failure with the fixture shown working
// (the dropped-query self-check passes and the post-silence 200 holds) is a product finding for the planner, never a changed bound.
import { afterAll, beforeAll, describe, expect, test } from '@jest/globals';
import { randomBytes, randomUUID } from 'node:crypto';
import { baseResolvConf, timedRequest } from '../support/dns.ts';
import { startDnsWatch, waitForSamples } from '../support/dnsWatch.ts';
import { request } from '../support/http.ts';
import { compareUploadedItem, parseJoplinItem } from '../support/joplinItem.ts';
import { containerLogs, createStack, ipOf, teardownStack, waitFor, webImageInfo } from '../support/podman.ts';
import type { Stack } from '../support/podman.ts';
import { direct, startJoplinServer, startWeb, user1, webEnvFor } from '../support/services.ts';
import type { JoplinServer, Web } from '../support/services.ts';
import { sessionFor } from '../support/headless.ts';
import { arm, quietEnds, startStall, stallLog, stallOnlyResolv } from '../support/stall.ts';
import type { Stall } from '../support/stall.ts';

// A note item in Joplin's sync format (as tests/contract/dns-1/proxy-dns.test.ts).
const noteItem = (id: string, title: string, body: string): string => [
	title, '', body, '',
	`id: ${id}`, 'parent_id: ', 'created_time: 2026-10-05T00:00:00.000Z', 'updated_time: 2026-10-05T00:00:00.000Z',
	'is_conflict: 0', 'latitude: 0.00000000', 'longitude: 0.00000000', 'altitude: 0.0000', 'author: ', 'source_url: ',
	'is_todo: 0', 'todo_due: 0', 'todo_completed: 0', 'source: joplin', 'source_application: net.cozic.joplin-desktop',
	'application_data: ', 'order: 0', 'user_created_time: 2026-10-05T00:00:00.000Z', 'user_updated_time: 2026-10-05T00:00:00.000Z',
	'encryption_cipher_text: ', 'encryption_applied: 0', 'markup_language: 1', 'is_shared: 0', 'share_id: ',
	'conflict_original_id: ', 'master_key_id: ', 'user_data: ', 'deleted_time: 0', 'type_: 1',
].join('\n');

const json = (text: string): Record<string, unknown> => {
	try {
		return JSON.parse(text) as Record<string, unknown>;
	} catch {
		return {};
	}
};

const lookupTimeout = /lookup server\b[^"]*i\/o timeout/;
const count = (text: string, prefix: string): number => text.split('\n').filter(l => l.startsWith(prefix)).length;

describe('DNS2-AC5 the proxy against a silent nameserver (F-STALL)', () => {
	let stack: Stack;
	let server: JoplinServer;
	let stall: Stall;
	let resolv: string;
	let session: string;
	let nextHost = 60;

	beforeAll(async () => {
		webImageInfo();
		stack = createStack('silence', 'dns-2');
		server = await startJoplinServer(stack, { role: 'server', host: 30, testing: true, aliases: ['server'] });
		stall = await startStall(stack);
		resolv = stallOnlyResolv(stack, baseResolvConf(stack), stall.ip);
		session = await sessionFor(server, user1.email, user1.password);
	});

	afterAll(() => teardownStack(stack));

	// A fresh web whose only nameserver is F-STALL, and its mounted file as a self-check.
	const freshWeb = async (role: string): Promise<Web> => startWeb(stack, { role, host: nextHost++, env: webEnvFor('http://server:22300'), resolvConf: resolv });

	const itemNames = async (): Promise<string[]> => {
		const res = await direct(server, '/api/items/root:/:/children', { headers: { 'X-API-AUTH': session } });
		expect(res.status).toBe(200);
		return ((json(res.text).items ?? []) as { name: string }[]).map(i => i.name).sort();
	};

	// the silence has ended: the fixture logged one more `quiet-end`
	const quiet = (before: number): Promise<number> => waitFor('the fixture\'s quiet-end', async () => (quietEnds(stall) > before ? quietEnds(stall) : undefined), { timeoutMs: 60_000 });

	const put = (web: Web, name: string, body: string) => timedRequest({
		port: web.port, path: `/joplin-server/api/items/root:/${name}:/content`, method: 'PUT',
		headers: { 'X-API-AUTH': session, 'Content-Type': 'application/octet-stream' }, body, timeoutMs: 60_000,
	});

	const newItem = (): { id: string; name: string; body: string } => {
		const id = randomBytes(16).toString('hex');
		return { id, name: `${id}.md`, body: noteItem(id, `DNS-2 c5 ${randomUUID()}`, `DNS-2 c5 body ${randomUUID()}`) };
	};

	// 502 at the 10 s dial timeout: Go asks the only nameserver twice (5 s each) and Caddy's dial ends at 10 s
	const expectDialTimeout = (status: number, elapsedMs: number): void => {
		expect(status).toBe(502);
		expect(elapsedMs).toBeGreaterThanOrEqual(9500);
		expect(elapsedMs).toBeLessThanOrEqual(10_500);
	};

	test('dns2-c5a a silence of 3 s is survived: the first proxied request of a fresh web is 200 within 9 s and not before 4 s', async () => {
		const web = await freshWeb('web-c5a');
		const quietBefore = quietEnds(stall);
		const dropsBefore = count(stallLog(stall), 'drop ');
		await arm(stall, 3000);
		const { res, elapsedMs } = await timedRequest({ port: web.port, path: '/joplin-server/api/ping', timeoutMs: 60_000 });
		expect({ status: res.status, text: json(res.text).status }).toEqual({ status: 200, text: 'ok' });
		// Go's second attempt, at about 5 s, is the first one answered: not before the silence's own 4 s floor
		expect(elapsedMs).toBeGreaterThanOrEqual(4000);
		expect(elapsedMs).toBeLessThan(9000);
		// self-checks: the fault was on the path (a dropped query, then a forwarded one), and web saw no lookup failure
		const log = stallLog(stall);
		expect(count(log, 'drop ')).toBeGreaterThan(dropsBefore);
		const lines = log.split('\n');
		const lastDrop = lines.map((l, i) => (l.startsWith('drop ') ? i : -1)).reduce((a, b) => Math.max(a, b), -1);
		expect(lines.slice(lastDrop + 1).some(l => l.startsWith('fwd '))).toBe(true);
		expect(containerLogs(web.name)).not.toMatch(lookupTimeout);
		await quiet(quietBefore);
	});

	test('dns2-c5b a silence of 12 s: the first request of a fresh web, a PUT, is 502 at 10 s and applied 0 times; after the silence a fresh web applies it exactly once', async () => {
		const item = newItem();
		const web = await freshWeb('web-c5b');
		const itemsBefore = await itemNames();
		const quietBefore = quietEnds(stall);
		const dropsBefore = count(stallLog(stall), 'drop ');
		await arm(stall, 12_000);
		const { res, elapsedMs } = await put(web, item.name, item.body);
		expectDialTimeout(res.status, elapsedMs);
		expect(count(stallLog(stall), 'drop ')).toBeGreaterThan(dropsBefore);
		await waitFor(`the lookup timeout line in ${web.name}'s log`, async () => (lookupTimeout.test(containerLogs(web.name)) ? true : undefined), { timeoutMs: 30_000 });
		// applied 0 times: read directly on the server
		expect(await itemNames()).toEqual(itemsBefore);
		expect((await direct(server, `/api/items/root:/${item.name}:/content`, { headers: { 'X-API-AUTH': session } })).status).not.toBe(200);
		await quiet(quietBefore);
		// the post-silence 200 (the fixture recovers, so the 502 was the silence), and exactly once with the exact bytes
		const second = await freshWeb('web-c5b2');
		const again = await put(second, item.name, item.body);
		expect(again.res.status).toBe(200);
		const names = await itemNames();
		expect(names.filter(n => n === item.name)).toEqual([item.name]);
		const stored = await direct(server, `/api/items/root:/${item.name}:/content`, { headers: { 'X-API-AUTH': session } });
		expect(stored.status).toBe(200);
		expect(compareUploadedItem(parseJoplinItem(item.body), parseJoplinItem(stored.text)).differences).toEqual([]);
	});

	test('dns2-c5c a silence of 30 s: the first request and a second one on the same web are each 502 at 10 s (no hang, no late 200); after the silence a fresh web is 200', async () => {
		const web = await freshWeb('web-c5c');
		const quietBefore = quietEnds(stall);
		await arm(stall, 30_000);
		const first = await timedRequest({ port: web.port, path: '/joplin-server/api/ping', timeoutMs: 60_000 });
		expectDialTimeout(first.res.status, first.elapsedMs);
		// started while the silence lasts (it has about 19 s left)
		const second = await timedRequest({ port: web.port, path: '/joplin-server/api/ping', timeoutMs: 60_000 });
		expectDialTimeout(second.res.status, second.elapsedMs);
		await quiet(quietBefore);
		const fresh = await freshWeb('web-c5c2');
		const after = await timedRequest({ port: fresh.port, path: '/joplin-server/api/ping', timeoutMs: 60_000 });
		expect({ status: after.res.status, text: json(after.res.text).status }).toEqual({ status: 200, text: 'ok' });
	});

	test('dns2-c5d the same silence for web\'s own address only: web gets the 502 at 10 s and applies nothing, while a witness on the same network resolves server through F-STALL', async () => {
		const item = newItem();
		const web = await freshWeb('web-c5d');
		const witness = startDnsWatch(stack, { role: 'witness', host: 70, networks: [stack.net], resolvConf: resolv });
		const witnessSeries = `ns=${stall.ip},q=ip`;
		await waitForSamples(witness, witnessSeries, 4, { timeoutMs: 60_000 });
		const itemsBefore = await itemNames();
		const quietBefore = quietEnds(stall);
		await arm(stall, 12_000, web.ip);
		const armedAt = Date.now();
		const { res, elapsedMs } = await put(web, item.name, item.body);
		expectDialTimeout(res.status, elapsedMs);
		expect(await itemNames()).toEqual(itemsBefore);
		// the per-client fault, proven by the witness: its lookups through F-STALL during the silence are all answered
		const log = await waitForSamples(witness, witnessSeries, 4, { timeoutMs: 60_000 });
		const during = log.samples.filter(s => s.s === witnessSeries && s.t >= armedAt && s.t <= armedAt + 9000);
		expect(during.length).toBeGreaterThanOrEqual(8);
		expect(during.filter(s => !s.ok || s.n < 1).map(s => ({ error: s.error, n: s.n }))).toEqual([]);
		// the fixture's log is cumulative over the earlier cases: only the lines after this case's own `armed … <web>` line count
		const all = stallLog(stall).split('\n');
		const stalled = all.slice(all.lastIndexOf(`armed 12000 ${web.ip}`) + 1);
		expect(all.includes(`armed 12000 ${web.ip}`)).toBe(true);
		const drops = stalled.filter(l => l.startsWith('drop '));
		expect(drops.length).toBeGreaterThan(0);
		expect(drops.every(l => l.includes(` from ${web.ip}:`))).toBe(true);
		expect(stalled.some(l => l.startsWith('fwd ') && l.includes(` from ${ipOf(stack, 70)}:`))).toBe(true);
		await quiet(quietBefore);
		const second = await freshWeb('web-c5d2');
		expect((await put(second, item.name, item.body)).res.status).toBe(200);
		expect((await itemNames()).filter(n => n === item.name)).toEqual([item.name]);
	});

	// a request that bypasses web proves the server itself was fine during every silence above
	test('dns2-c5-server the server answers directly (the silence is on web\'s name lookup, not on the server)', async () => {
		const res = await request({ port: server.port, path: '/api/ping', headers: { Host: 'joplin.example.test' } });
		expect(res.status).toBe(200);
	});
});
