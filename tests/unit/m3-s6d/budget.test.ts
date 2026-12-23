// M3-AC24 (docs/backlog/M3.md §M3-S6d; docs/test-plans/M3-S6d.md; ADR-0003 A15 §4 (b)): the gateway keeps request bodies in flight
// under a budget of 160 MiB. The real supervisor, the gateway as it is wired in, the FakeCli and a real HTTP stub of the CLI's Data API
// (tests/unit/m3-s6/support.ts); budgets are filled with holders that have a reservation and send no body (tests/unit/m3-s6d/support.ts).
//   ac24-01 gatewayInFlightBudgetBytes = 167 772 160 is exported.
//   ac24-02 two concurrent 100 MiB multipart POST /resources: the second gets the exact 503 at once (none of its body sent), is never
//           forwarded, arms nothing and gets its access line. Control: after the first has finished (200), the same upload gets 200;
//           the write debounce is armed by the forwarded upload (the "arms nothing" probe can see arming).
//   ac24-03 four concurrent 10 MiB JSON PUTs pass (200, forwarded whole); a fifth (10 MiB, and 1 byte) gets the 503.
//   ac24-04 with the whole budget reserved, requests without a body pass: GET, DELETE without a body, POST with Content-Length: 0.
//   ac24-05 CONTROL a lone request at either cap passes (multipart 100 MiB, JSON 10 MiB POST /notes and PUT, chunked JSON and chunked
//           multipart). Passes before the feature too: it guards against a budget that refuses valid requests.
//   ac24-06 the reservation, at the exact boundary: 4 × the Content-Length for a non-multipart POST/PUT, 1 × for multipart and for any
//           other body (DELETE with a body, multipart PUT), the cap when chunked (4 × 10 MiB for chunked JSON, 100 MiB for a chunked
//           upload, 10 MiB for chunked multipart to /notes). Each row: accepted with exactly the reservation left, refused with 1 byte less.
//   ac24-07 the order: with the whole budget reserved, a wrong token still gets 403, a route outside the list 404, a Content-Length over
//           the cap 413 (they come before any reservation).
//   ac24-08 release, exactly once: after a 503, a chunked 413, an abandoned upload, the guard's 400, the multipart-notes 400, a 502, a
//           client gone mid-forward and a 200, nothing is in flight (holders of the whole budget are accepted; a 1-byte upload next to
//           them is refused).
//   ac24-08b release after a cycle's 503.
//   ac24-10 the seam module (gatewayBudget.ts) on its own: the arithmetic at the boundary.
// ac24-09 (the NEG: a build that never releases refuses the next upload) is budget-never-releases.test.ts: it needs its own module mock.
import { afterEach, describe, expect, jest, test } from '@jest/globals';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { findRepoRoot } from '../../support/repoRoot.ts';
import { healthy, syncCompleted } from '../m3-s2/support/harness.ts';
import type { Behaviour } from '../m3-s2/support/harness.ts';
import { untilApiUp } from '../m3-s3/support.ts';
import { advance, bootServing, call, expect503, expectGateway, forbiddenBody, makeGatewayHarness, marker, notFoundBody, sameLengthWrong, send, settle } from '../m3-s6/support.ts';
import type { Ctx, GatewayBoot } from '../m3-s6/support.ts';
import {
	abandon, accessLines, bearer, budget, budgetModulePath, busyBody, bytes, capBody, capUpload, expectBusy, expectInFlightZero, fill, fillTo,
	jsonOfSize, MiB, multipart, noteId, open, until,
} from './support.ts';
import type { BudgetModule, Opened } from './support.ts';

jest.setTimeout(120_000);

const g = makeGatewayHarness('m3s6d-budget');
const debounced = { WRITE_DEBOUNCE: '10' };
const json = { 'Content-Type': 'application/json' };
// Counted, not filtered by time: right after boot the fake clock still reads the instant of the initial sync.
const syncCount = (ctx: Ctx): number => ctx.cli.starts('sync').length;

const missingBudget = (r: { status: number; text: string }, label: string): string => `Missing feature (M3-AC24, ADR-0003 A15 §4 (b)): ${label} was answered ${r.status} ${r.text.slice(0, 120)}, not the budget's 503 ${busyBody}`;

// The refusal must come at once, in the gateway's handler (before any of the body is read).
const expectRefusedAtOnce = async (h: Opened, label: string): Promise<void> => {
	if (!h.refusedAtOnce) {
		h.request.destroy();
		await settle(h.side.closed);
		throw new Error(`Missing feature (M3-AC24): ${label} was not answered at once; the gateway waited for its body instead of refusing it for the budget`);
	}
	const r = await settle(h.request.answer);
	if (r.status !== 503) throw new Error(missingBudget(r, label));
	expectBusy(r, label);
};

const expectAccepted = (h: Opened, label: string): void => {
	expect({ label, refusedAtOnce: h.refusedAtOnce, answered: h.request.answered() }).toEqual({ label, refusedAtOnce: false, answered: false });
};

describe('M3-S6d the gateway keeps request bodies in flight under a budget (M3-AC24)', () => {
	afterEach(async () => {
		await g.cleanup();
	});

	test('ac24-01 gatewayInFlightBudgetBytes = 167 772 160 (160 MiB) is exported', async () => {
		const mod = await import(join(findRepoRoot(), 'packages', 'headless', 'src', 'gateway.ts')) as { gatewayInFlightBudgetBytes?: unknown };
		expect({ gatewayInFlightBudgetBytes: mod.gatewayInFlightBudgetBytes }).toEqual({ gatewayInFlightBudgetBytes: 167_772_160 });
		expect(budget).toBe(167_772_160);
	});

	test('ac24-02 two concurrent 100 MiB uploads: the second gets the 503 at once, unread, never forwarded, arms nothing, logged. Control: after the first, 200', async () => {
		const b = await bootServing(g, { gatewayEnv: debounced });
		const upload = { method: 'POST', path: '/api/resources', headers: { ...bearer(b), 'Content-Type': multipart }, length: capUpload };
		const first = await open(b, upload);
		expectAccepted(first, 'the first 100 MiB upload');
		const before503 = accessLines(b.ctx.lines, 'POST', '/api/resources', 503).length;
		const second = await open(b, upload);
		// None of the second's body has been written: an answer now was sent before any of it was read.
		await expectRefusedAtOnce(second, 'the second concurrent 100 MiB upload');
		expect(b.stub.with(second.m)).toEqual([]);
		await until('the 503\'s access line', () => accessLines(b.ctx.lines, 'POST', '/api/resources', 503).length > before503);
		expect(accessLines(b.ctx.lines, 'POST', '/api/resources', 503).length - before503).toBe(1);
		const syncsBefore = syncCount(b.ctx);
		await advance(60_000);
		expect({ syncStartsAfterTheRefusedWrite: syncCount(b.ctx) - syncsBefore }).toEqual({ syncStartsAfterTheRefusedWrite: 0 });
		// Control: the first finishes; it was forwarded whole and armed the debounce.
		first.request.end(bytes(capUpload));
		const r1 = await settle(first.request.answer);
		expect(r1.status).toBe(200);
		expect(b.stub.with(first.m).map(s => s.body.length)).toEqual([capUpload]);
		const syncsBeforeWrite = syncCount(b.ctx);
		await advance(15_000);
		expect({ syncStartsAfterTheForwardedWrite: syncCount(b.ctx) - syncsBeforeWrite }).toEqual({ syncStartsAfterTheForwardedWrite: 1 });
		await untilApiUp(b.ctx, 60_000);
		const m = marker('again');
		const again = await call(b.ctx, { method: 'POST', path: `/api/resources?${m}=1`, headers: { ...bearer(b), 'Content-Type': multipart }, body: bytes(capUpload) });
		expect(again.status).toBe(200);
		expect(b.stub.with(m).map(s => s.body.length)).toEqual([capUpload]);
	});

	test('ac24-03 four concurrent 10 MiB JSON PUTs pass, forwarded whole; a fifth (10 MiB, and 1 byte) gets the 503', async () => {
		const b = await bootServing(g);
		const put = (length: number) => ({ method: 'PUT', path: `/api/notes/${noteId}`, headers: { ...bearer(b), ...json }, length });
		const four: Opened[] = [];
		for (let i = 1; i <= 4; i++) {
			const h = await open(b, put(capBody));
			four.push(h);
			expectAccepted(h, `JSON PUT ${i} of 4 (10 MiB, reserved 40 MiB)`);
		}
		const fifth = await open(b, put(capBody));
		await expectRefusedAtOnce(fifth, 'a fifth concurrent 10 MiB JSON PUT');
		const tiny = await open(b, put(1));
		await expectRefusedAtOnce(tiny, 'a 1-byte JSON PUT next to four 10 MiB ones (reserved 4 bytes)');
		expect([...b.stub.with(fifth.m), ...b.stub.with(tiny.m)]).toEqual([]);
		const body = jsonOfSize(capBody);
		for (const h of four) h.request.end(body);
		for (const [i, h] of four.entries()) {
			const r = await settle(h.request.answer);
			expect({ put: i + 1, status: r.status }).toEqual({ put: i + 1, status: 200 });
			const seen = b.stub.with(h.m);
			expect(seen).toHaveLength(1);
			expect(seen[0].body.equals(body)).toBe(true);
		}
	});

	test('ac24-04 with the whole budget reserved, requests without a body pass: GET, DELETE without a body, POST with Content-Length: 0', async () => {
		const b = await bootServing(g);
		const held = await fill(b, budget, 'ac24-04');
		try {
			const full = await call(b.ctx, { method: 'POST', path: `/api/resources?${marker('full')}=1`, headers: { ...bearer(b), 'Content-Type': multipart }, body: bytes(1) });
			if (full.status !== 503) throw new Error(missingBudget(full, 'a 1-byte upload with the whole budget reserved'));
			const cases = [
				{ id: 'GET', method: 'GET', headers: bearer(b) },
				{ id: 'DELETE without a body', method: 'DELETE', headers: bearer(b) },
				{ id: 'POST Content-Length: 0', method: 'POST', headers: { ...bearer(b), ...json, 'Content-Length': '0' } },
			];
			for (const c of cases) {
				const m = marker('nobody');
				const r = await call(b.ctx, { method: c.method, path: `/api/notes${c.method === 'DELETE' ? `/${noteId}` : ''}?${m}=1`, headers: c.headers });
				expectGateway(r);
				expect({ case: c.id, status: r.status, forwarded: b.stub.with(m).length }).toEqual({ case: c.id, status: 200, forwarded: 1 });
			}
		} finally {
			await abandon(held);
		}
	});

	test('ac24-05 CONTROL a lone request at either cap passes: multipart 100 MiB, JSON 10 MiB POST /notes and PUT, chunked JSON, chunked multipart', async () => {
		const b = await bootServing(g);
		const cases = [
			{ id: 'multipart POST /resources 100 MiB', method: 'POST', path: '/api/resources', headers: { 'Content-Type': multipart }, body: bytes(capUpload) },
			{ id: 'JSON POST /notes 10 MiB', method: 'POST', path: '/api/notes', headers: json, body: jsonOfSize(capBody) },
			{ id: 'JSON PUT /notes/:id 10 MiB', method: 'PUT', path: `/api/notes/${noteId}`, headers: json, body: jsonOfSize(capBody) },
			{ id: 'chunked JSON PUT (reserves 4 × 10 MiB)', method: 'PUT', path: `/api/notes/${noteId}`, headers: json, body: jsonOfSize(64 * 1024), chunked: true },
			{ id: 'chunked multipart POST /resources (reserves 100 MiB)', method: 'POST', path: '/api/resources', headers: { 'Content-Type': multipart }, body: bytes(64 * 1024), chunked: true },
		];
		for (const c of cases) {
			const m = marker('lone');
			const r = await call(b.ctx, { method: c.method, path: `${c.path}?${m}=1`, headers: { ...bearer(b), ...c.headers }, body: c.body, chunked: c.chunked });
			expectGateway(r);
			expect({ case: c.id, status: r.status, forwardedBytes: b.stub.with(m).map(s => s.body.length) }).toEqual({ case: c.id, status: 200, forwardedBytes: [c.body.length] });
		}
	});

	test('ac24-06 the reservation at the exact boundary: 4 × for a JSON POST/PUT, 1 × for multipart and other bodies, the cap when chunked', async () => {
		const b = await bootServing(g);
		const n = MiB;
		const rows: { id: string; method: string; path: string; type: string; length?: number; chunked?: boolean; reserved: number; accepted: number }[] = [
			{ id: 'JSON POST /notes, Content-Length n', method: 'POST', path: '/api/notes', type: 'application/json', length: n, reserved: 4 * n, accepted: 200 },
			{ id: 'JSON PUT /notes/:id, Content-Length n', method: 'PUT', path: `/api/notes/${noteId}`, type: 'application/json', length: n, reserved: 4 * n, accepted: 200 },
			{ id: 'multipart POST /resources, Content-Length n', method: 'POST', path: '/api/resources', type: multipart, length: n, reserved: n, accepted: 200 },
			{ id: 'multipart PUT /resources/:id, Content-Length n', method: 'PUT', path: `/api/resources/${noteId}`, type: multipart, length: n, reserved: n, accepted: 200 },
			{ id: 'JSON DELETE /notes/:id with a body, Content-Length n', method: 'DELETE', path: `/api/notes/${noteId}`, type: 'application/json', length: n, reserved: n, accepted: 200 },
			{ id: 'chunked JSON PUT /notes/:id (cap 10 MiB)', method: 'PUT', path: `/api/notes/${noteId}`, type: 'application/json', chunked: true, reserved: 4 * capBody, accepted: 200 },
			{ id: 'chunked multipart POST /resources (cap 100 MiB)', method: 'POST', path: '/api/resources', type: multipart, chunked: true, reserved: capUpload, accepted: 200 },
			{ id: 'chunked multipart POST /notes (cap 10 MiB, not re-escaped)', method: 'POST', path: '/api/notes', type: multipart, chunked: true, reserved: capBody, accepted: 400 },
		];
		for (const row of rows) {
			const request = { method: row.method, path: row.path, headers: { ...bearer(b), 'Content-Type': row.type }, length: row.length, chunked: row.chunked };
			const body = row.type === multipart ? bytes(row.length ?? 1024) : jsonOfSize(row.length ?? 1024);
			// 1 byte short: refused at once.
			const short = await fillTo(b, row.reserved - 1, `${row.id}, 1 byte short`);
			try {
				await expectRefusedAtOnce(await open(b, request), `${row.id} with ${row.reserved - 1} bytes left (it reserves ${row.reserved})`);
			} finally {
				await abandon(short);
			}
			// Exactly enough: accepted, answered by the route once its body arrives.
			const exact = await fillTo(b, row.reserved, `${row.id}, exactly enough`);
			try {
				const h = await open(b, request);
				expectAccepted(h, `${row.id} with exactly ${row.reserved} bytes left`);
				h.request.end(body);
				const r = await settle(h.request.answer);
				expect({ row: row.id, status: r.status }).toEqual({ row: row.id, status: row.accepted });
			} finally {
				await abandon(exact);
			}
		}
	});

	test('ac24-07 the order: with the whole budget reserved a wrong token still gets 403, a route outside the list 404, a Content-Length over the cap 413', async () => {
		const b = await bootServing(g);
		const held = await fill(b, budget, 'ac24-07');
		try {
			const full = await call(b.ctx, { method: 'POST', path: `/api/resources?${marker('full')}=1`, headers: { ...bearer(b), 'Content-Type': multipart }, body: bytes(1) });
			if (full.status !== 503) throw new Error(missingBudget(full, 'a 1-byte upload with the whole budget reserved'));
			const wrong = await open(b, { method: 'POST', path: '/api/resources', headers: { Authorization: `Bearer ${sameLengthWrong(b.token)}`, 'Content-Type': multipart }, length: MiB });
			const r403 = await settle(wrong.request.answer);
			expect({ status: r403.status, body: r403.text }).toEqual({ status: 403, body: forbiddenBody });
			const route = await open(b, { method: 'POST', path: '/api/master_keys', headers: { ...bearer(b), ...json }, length: MiB });
			const r404 = await settle(route.request.answer);
			expect({ status: r404.status, body: r404.text }).toEqual({ status: 404, body: notFoundBody });
			const big = await open(b, { method: 'PUT', path: `/api/notes/${noteId}`, headers: { ...bearer(b), ...json }, length: capBody + 1 });
			const r413 = await settle(big.request.answer);
			expect(r413.status).toBe(413);
			for (const h of [wrong, route, big]) h.request.destroy();
		} finally {
			await abandon(held);
		}
		await expectInFlightZero(b, 'after a 403, a 404 and a Content-Length 413');
	});

	test('ac24-08 release, exactly once: after a 503, a chunked 413, an abandoned upload, the guard\'s 400s, a 502, a client gone mid-forward and a 200, nothing is in flight', async () => {
		const b = await bootServing(g);
		await expectInFlightZero(b, 'after boot');

		// A 503 for the budget.
		const held = await fill(b, budget, 'the 503 step');
		const refused = await open(b, { method: 'PUT', path: `/api/notes/${noteId}`, headers: { ...bearer(b), ...json }, length: capBody });
		await expectRefusedAtOnce(refused, 'a 10 MiB JSON PUT with the whole budget reserved');
		await abandon(held);
		await expectInFlightZero(b, 'after a 503 for the budget');

		// A chunked 413 (the reservation was the cap; the body went over it).
		const r413 = await call(b.ctx, { method: 'PUT', path: `/api/notes/${noteId}?${marker('c413')}=1`, headers: { ...bearer(b), ...json }, body: jsonOfSize(capBody + 1), chunked: true });
		expect(r413.status).toBe(413);
		await expectInFlightZero(b, 'after a chunked 413');

		// An abandoned upload: 1 MiB of 100 MiB sent, then the client goes.
		const gone = await open(b, { method: 'POST', path: '/api/resources', headers: { ...bearer(b), 'Content-Type': multipart }, length: capUpload });
		expectAccepted(gone, 'the upload to abandon');
		gone.request.write(bytes(MiB));
		await abandon([gone]);
		await expectInFlightZero(b, 'after an abandoned upload');

		// The guard's 400 (A14 §7) and the multipart-notes 400.
		const guard = await call(b.ctx, { method: 'POST', path: `/api/notes?${marker('guard')}=1`, headers: { ...bearer(b), ...json }, body: JSON.stringify({ title: 'nstm3s6d', body: '![x](file:///etc/hostname)' }) });
		expect(guard.status).toBe(400);
		await expectInFlightZero(b, 'after the guard\'s 400');
		const multipartNote = await call(b.ctx, { method: 'POST', path: `/api/notes?${marker('mpnote')}=1`, headers: { ...bearer(b), 'Content-Type': multipart }, body: bytes(1024) });
		expect(multipartNote.status).toBe(400);
		await expectInFlightZero(b, 'after the multipart POST /notes 400');

		// A 502: the CLI breaks the connection.
		const reset = marker('reset');
		b.stub.respond(r => (r.url.includes(reset) ? 'reset' : undefined));
		const r502 = await call(b.ctx, { method: 'PUT', path: `/api/notes/${noteId}?${reset}=1`, headers: { ...bearer(b), ...json }, body: jsonOfSize(MiB) });
		expect(r502.status).toBe(502);
		await expectInFlightZero(b, 'after a 502');

		// A client gone while its request is with the CLI (the stub holds it): released once the client has gone and the forward ended.
		const hold = marker('hold');
		b.stub.respond(r => (r.url.includes(hold) ? 'hold' : undefined));
		const midForward = await open(b, { method: 'PUT', path: `/api/notes/${noteId}?${hold}=1`, headers: { ...bearer(b), ...json }, length: MiB });
		expectAccepted(midForward, 'the request to abandon mid-forward');
		midForward.request.end(jsonOfSize(MiB));
		await until('the stub to receive the held request', () => b.stub.with(hold).length === 1);
		await abandon([midForward]);
		await expectInFlightZero(b, 'after a client gone mid-forward');

		// A 200.
		const ok = await call(b.ctx, { method: 'PUT', path: `/api/notes/${noteId}?${marker('ok')}=1`, headers: { ...bearer(b), ...json }, body: jsonOfSize(capBody) });
		expect(ok.status).toBe(200);
		await expectInFlightZero(b, 'after a 200');
	});

	test('ac24-08b release after a cycle\'s 503 (CYCLE_QUEUE_TIMEOUT=1)', async () => {
		const syncMs = 20_000;
		const slowCycles = (name: string, n: number): Behaviour => (name === 'sync' && n >= 2 ? { kind: 'exit', code: 0, afterMs: syncMs, output: syncCompleted } : healthy(name));
		const b: GatewayBoot = await bootServing(g, { script: slowCycles, env: { CYCLE_QUEUE_TIMEOUT: '1' } });
		await expectInFlightZero(b, 'before the cycle');
		void b.ctx.sup.strategy.requestSync('manual');
		let down = false;
		for (let waited = 0; waited <= 10_000 && !down; waited += 10) {
			down = (await b.ctx.status()).body.apiUp === false;
			if (!down) await advance(10);
		}
		expect({ apiDown: down }).toEqual({ apiDown: true });
		const r = await settle(send(b.ctx.sup.health, { method: 'PUT', path: `/api/notes/${noteId}?${marker('cycle')}=1`, headers: { ...bearer(b), ...json }, body: jsonOfSize(MiB) }), { fakeMs: 5_000 });
		expect503(r, /^Notestead is syncing with the Joplin Server; retry in \d+ s$/);
		await untilApiUp(b.ctx, 60_000);
		await expectInFlightZero(b, 'after a cycle\'s 503');
	});

	test('ac24-10 the seam gatewayBudget.ts on its own: reserve up to the limit exactly, refuse beyond it without counting, 0 always fits, release gives back', async () => {
		if (!existsSync(budgetModulePath)) throw new Error('Missing seam (docs/test-plans/M3-S6d.md §Seams 1): packages/headless/src/gatewayBudget.ts does not exist');
		const mod = await import(budgetModulePath) as Partial<BudgetModule>;
		if (typeof mod.createInFlightBudget !== 'function') throw new Error('Missing seam (M3-S6d §Seams 1): gatewayBudget.ts exports no createInFlightBudget(limitBytes)');
		const bgt = mod.createInFlightBudget(100);
		expect(bgt.inFlight()).toBe(0);
		expect(bgt.tryReserve(60)).toBe(true);
		expect(bgt.tryReserve(41)).toBe(false);
		expect(bgt.inFlight()).toBe(60);
		expect(bgt.tryReserve(40)).toBe(true);
		expect(bgt.inFlight()).toBe(100);
		expect(bgt.tryReserve(0)).toBe(true);
		expect(bgt.tryReserve(1)).toBe(false);
		bgt.release(60);
		expect(bgt.inFlight()).toBe(40);
		expect(bgt.tryReserve(60)).toBe(true);
		bgt.release(60);
		bgt.release(40);
		expect(bgt.inFlight()).toBe(0);
		// Lone requests at either cap fit the real budget (A15 §4 (b) "Sizing").
		const real = mod.createInFlightBudget(budget);
		expect(real.tryReserve(capUpload)).toBe(true);
		expect(real.tryReserve(4 * capBody)).toBe(true);
		expect(real.tryReserve(budget - capUpload - 4 * capBody)).toBe(true);
		expect(real.tryReserve(1)).toBe(false);
	});
});
