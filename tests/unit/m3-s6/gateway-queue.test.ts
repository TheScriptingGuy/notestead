// M3-AC11 during a cycle, and the search and attachment holds through the gateway (docs/test-plans/M3-S6.md; ADR-0003 A6 §4,
// A7 §4, A9 §1-§3, O16 = A). Fake clock; the cycle's `sync` takes 20 s (FakeCli), so the Data API is down for that long.
//   qu01 CYCLE_QUEUE_TIMEOUT=1: a gateway request made while the Data API is down is answered 503 after 1 s (≤ 1.5 s), with
//        `Retry-After: N` (integer in [5, 60]), `Content-Type: application/json` and exactly
//        `{"error":"Notestead is syncing with the Joplin Server; retry in N s"}`; the CLI never sees it, not even after the cycle.
//        **Control:** the same request after the cycle is answered 200 with the CLI's answer.
//   qu02 default CYCLE_QUEUE_TIMEOUT (60 s): the same request made during the cycle waits and is answered 200 once the new server
//        answers; the CLI receives it after the new `server start`, with the new token.
//   qu03 `GET /api/search` right after a cycle is held for the index (searchReady, A9 §2-§3): with CYCLE_QUEUE_TIMEOUT=1 it is
//        answered 503 (the A6 §4 shape, its text about the search index) and never reaches the CLI. **Control:** a `GET /api/notes`
//        made at the same instant is forwarded at once.
//   qu04 the same search with the default timeout waits for the index and is forwarded once searchReady is true (≥ 11 s after the
//        new server's /ping, A9 §2's floor), answered 200, with no client retry.
//   qu05 `GET /api/resources/:id/file` of an attachment whose blob is still encrypted (A9 §1) is held: with CYCLE_QUEUE_TIMEOUT=1 it
//        is answered 503 whose text says the attachment is still being downloaded; never forwarded. **Controls:** the same
//        resource's metadata (`GET /api/resources/:id`) and another resource's file are forwarded at once.
//   qu06 with the default timeout the held file read is forwarded as soon as the blob reads decrypted, and the bytes arrive.
import { afterEach, describe, expect, test } from '@jest/globals';
import { advance, bootServing, call, expect503, expectGateway, makeGatewayHarness, marker, send, settle } from './support.ts';
import type { GatewayBoot } from './support.ts';
import { healthy, syncCompleted } from '../m3-s2/support/harness.ts';
import type { Behaviour } from '../m3-s2/support/harness.ts';
import { untilApiUp } from '../m3-s3/support.ts';

const g = makeGatewayHarness('m3s6-queue');

const syncMs = 20_000;
// The initial sync is quick; every later sync takes 20 s.
const slowCycles = (name: string, n: number): Behaviour => (name === 'sync' && n >= 2 ? { kind: 'exit', code: 0, afterMs: syncMs, output: syncCompleted } : healthy(name));
const bearer = (b: GatewayBoot): Record<string, string> => ({ Authorization: `Bearer ${b.token}` });
const syncingBody = (n: number): string => JSON.stringify({ error: `Notestead is syncing with the Joplin Server; retry in ${n} s` });

// Requests a cycle and steps the clock until /status.apiUp is false (the server was stopped); returns that instant.
const untilOutage = async (b: GatewayBoot): Promise<number> => {
	void b.ctx.sup.strategy.requestSync('manual');
	for (let waited = 0; waited <= 10_000; waited += 10) {
		if ((await b.ctx.status()).body.apiUp === false) return Date.now();
		await advance(10);
	}
	throw new Error(`the requested cycle did not take the Data API down within 10 s (fake clock); state ${b.ctx.state()}`);
};

describe('M3-S6 the gateway during a cycle, and the search and attachment holds (M3-AC11)', () => {
	afterEach(async () => {
		await g.cleanup();
	});

	test('qu01 CYCLE_QUEUE_TIMEOUT=1: 503 after 1 s with Retry-After and the exact body; never forwarded. Control: 200 after the cycle', async () => {
		const b = await bootServing(g, { script: slowCycles, env: { CYCLE_QUEUE_TIMEOUT: '1' } });
		const m = marker('qu01');
		await untilOutage(b);
		const sent = Date.now();
		const r = await settle(send(b.ctx.sup.health, { path: `/api/notes?fields=id&${m}=during`, headers: bearer(b) }), { fakeMs: 5_000 });
		expectGateway(r);
		const n = expect503(r, /^Notestead is syncing with the Joplin Server; retry in \d+ s$/);
		expect(r.text).toBe(syncingBody(n));
		expect(r.at - sent).toBeGreaterThanOrEqual(1_000);
		expect(r.at - sent).toBeLessThanOrEqual(1_500);
		await untilApiUp(b.ctx, 60_000);
		expect(b.stub.with(m)).toEqual([]);
		const control = await call(b.ctx, { path: `/api/notes?fields=id&${m}=after`, headers: bearer(b) });
		expect(control.status).toBe(200);
		expect(b.stub.with(m).map(s => s.query.get(m))).toEqual(['after']);
	});

	test('qu02 default timeout: a request made during the cycle waits and is answered 200 by the new server, with the new token', async () => {
		const b = await bootServing(g, { script: slowCycles });
		const m = marker('qu02');
		const before = b.internal();
		await untilOutage(b);
		const sent = Date.now();
		const r = await settle(send(b.ctx.sup.health, { path: `/api/notes?fields=id&${m}=during`, headers: bearer(b) }), { fakeMs: 40_000, stepMs: 50 });
		expectGateway(r);
		expect(r.status).toBe(200);
		expect(r.at - sent).toBeGreaterThanOrEqual(syncMs - 1_000);
		const seen = b.stub.with(m);
		expect(seen).toHaveLength(1);
		expect(seen[0].query.get('token')).toBe(b.internal());
		expect(b.internal()).not.toBe(before);
		const lastServerStart = b.ctx.cli.starts('server start').pop();
		expect(seen[0].t).toBeGreaterThanOrEqual(lastServerStart?.t ?? Number.POSITIVE_INFINITY);
	});
	test('qu03 CYCLE_QUEUE_TIMEOUT=1: GET /api/search right after a cycle is held for the index → 503, never forwarded. Control: /api/notes at once', async () => {
		const b = await bootServing(g, { script: slowCycles, env: { CYCLE_QUEUE_TIMEOUT: '1' } });
		const m = marker('qu03');
		await untilOutage(b);
		await untilApiUp(b.ctx, 60_000);
		const sent = Date.now();
		const search = send(b.ctx.sup.health, { path: `/api/search?query=zebracorn&${m}=search`, headers: bearer(b) });
		const notes = await call(b.ctx, { path: `/api/notes?${m}=notes`, headers: bearer(b) });
		expectGateway(notes);
		expect(notes.status).toBe(200);
		const r = await settle(search, { fakeMs: 5_000 });
		const n = expect503(r, /search index/);
		expect(r.at - sent).toBeGreaterThanOrEqual(1_000);
		expect(r.at - sent).toBeLessThanOrEqual(1_500);
		expect(n).toBeGreaterThanOrEqual(5);
		expect(b.stub.with(m).map(s => s.query.get(m))).toEqual(['notes']);
	});

	test('qu04 default timeout: the search waits for the index (≥ 11 s after /ping) and is answered 200, no client retry', async () => {
		const b = await bootServing(g, { script: slowCycles });
		const m = marker('qu04');
		await untilOutage(b);
		const pingAt = await untilApiUp(b.ctx, 60_000);
		const r = await settle(send(b.ctx.sup.health, { path: `/api/search?query=zebracorn&${m}=1`, headers: bearer(b) }), { fakeMs: 40_000, stepMs: 50 });
		expectGateway(r);
		expect(r.status).toBe(200);
		const seen = b.stub.with(m);
		expect(seen).toHaveLength(1);
		expect(seen[0].path).toBe('/search');
		expect(seen[0].t - pingAt).toBeGreaterThanOrEqual(11_000 - 100);
	});

	const encryptedUntil = (id: string, until: () => number): { probeResource: (api: unknown, rid: string) => Promise<{ encryption_applied: number; encryption_blob_encrypted: number }> } => ({
		probeResource: async (_api, rid) => ({ encryption_applied: 0, encryption_blob_encrypted: rid === id && Date.now() < until() ? 1 : 0 }),
	});

	test('qu05 CYCLE_QUEUE_TIMEOUT=1: a file read of a still-encrypted blob → 503 "attachment is still being downloaded", never forwarded. Controls', async () => {
		const id = '0123456789abcdef0123456789abcdef';
		const other = 'fedcba9876543210fedcba9876543210';
		const b = await bootServing(g, { env: { CYCLE_QUEUE_TIMEOUT: '1' }, options: encryptedUntil(id, () => Number.POSITIVE_INFINITY) });
		const m = marker('qu05');
		const sent = Date.now();
		const held = send(b.ctx.sup.health, { path: `/api/resources/${id}/file?${m}=held`, headers: bearer(b) });
		const meta = await call(b.ctx, { path: `/api/resources/${id}?${m}=meta`, headers: bearer(b) });
		const otherFile = await call(b.ctx, { path: `/api/resources/${other}/file?${m}=other`, headers: bearer(b) });
		expectGateway(meta);
		expect([meta.status, otherFile.status]).toEqual([200, 200]);
		const r = await settle(held, { fakeMs: 5_000 });
		expect503(r, /attachment is still being downloaded/);
		expect(r.at - sent).toBeGreaterThanOrEqual(1_000);
		expect(r.at - sent).toBeLessThanOrEqual(2_100);
		expect(b.stub.with(m).map(s => s.query.get(m))).toEqual(['meta', 'other']);
	});

	test('qu06 default timeout: the held file read is forwarded once the blob reads decrypted; the bytes arrive', async () => {
		const id = '0123456789abcdef0123456789abcdef';
		let until = Number.POSITIVE_INFINITY;
		const b = await bootServing(g, { options: encryptedUntil(id, () => until) });
		const m = marker('qu06');
		const bytes = Buffer.from(Array.from({ length: 1024 }, (_, i) => (i * 13) % 256));
		b.stub.respond(r => (r.url.includes(m) ? { status: 200, headers: { 'Content-Type': 'application/octet-stream' }, body: bytes } : undefined));
		until = Date.now() + 5_000;
		const sent = Date.now();
		const r = await settle(send(b.ctx.sup.health, { path: `/api/resources/${id}/file?${m}=1`, headers: bearer(b) }), { fakeMs: 20_000, stepMs: 50 });
		expectGateway(r);
		expect(r.status).toBe(200);
		expect(r.body.equals(bytes)).toBe(true);
		const seen = b.stub.with(m);
		expect(seen).toHaveLength(1);
		expect(seen[0].t - sent).toBeGreaterThanOrEqual(5_000);
		expect(seen[0].t - sent).toBeLessThanOrEqual(7_000);
	});
});
