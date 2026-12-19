// M3-AC22, integration part (docs/backlog/M3.md §M3-S5; docs/test-plans/M3-S5.md; ADR-0003 A9 §4, A10 §4, A11 §4): /status carries
// `reason` exactly while `state` is `degraded`, equal to /healthz's 503 body at the same moment (I-S5-2: /healthz, /status, /healthz
// read back to back, kept only when both /healthz reads agree). Real supervisor, real CliRunner, fixture CLI, default target check
// against the stand-in.
//   st-reason01 sb09's shape (M3-S2/S3): after the first success a cycle's decrypt exits 1 without the password line → served back
//               without a decrypt; /status {state: "degraded", reason: "e2ee-decrypt", apiUp: true} = /healthz 503 body; the
//               Data API answers.
//   st-reason02 a crash loop (the initial `sync` crashes five times within 2 min) → /healthz 503 {"state":"degraded","reason":
//               "crash-loop"} and /status reason "crash-loop".
//   st-reason03 NEG: in ready (after the first success) and syncing (during a cycle's `sync`), /status has no `reason` key and its
//               state is /healthz's.
import { afterEach, beforeEach, describe, expect, jest, test } from '@jest/globals';
import { waitFor } from '../../support/poll.ts';
import { makeEnv } from './support.ts';
import type { Env } from './support.ts';

jest.setTimeout(120_000);

const view = (b: { healthz: { status: number; body: Record<string, unknown> }; status: { body: Record<string, unknown> } }): unknown => ({
	healthz: { status: b.healthz.status, body: b.healthz.body },
	status: { state: b.status.body.state, reason: b.status.body.reason, hasReason: 'reason' in b.status.body },
});

describe('M3-AC22 /status.reason with real fixture children (integration)', () => {
	let env: Env;

	beforeEach(async () => {
		env = await makeEnv('m3s5-reason');
	});

	afterEach(async () => {
		await env.cleanup();
	});

	const untilBoth = (what: string, cond: (b: NonNullable<Awaited<ReturnType<Env['both']>>>) => boolean, timeoutMs: number) =>
		waitFor(what, async () => {
			const b = await env.both();
			return b && cond(b) ? b : undefined;
		}, { timeoutMs, intervalMs: 50 }).catch(error => {
			throw new Error(`${(error as Error).message}; state ${env.sup().strategy.status().state}; log tail:\n${env.lines.slice(-15).join('\n')}`);
		});

	test('st-reason01 (sb09 shape) a cycle\'s decrypt exit 1 without the password line: /status {state: degraded, reason: e2ee-decrypt, apiUp: true} = /healthz; the Data API answers', async () => {
		await env.boot();
		env.control({ decrypt: 'exit-1' });
		void env.sup().strategy.requestSync('manual');
		const b = await untilBoth('/healthz degraded', x => x.healthz.body.state === 'degraded' && x.status.body.apiUp === true, 30_000);
		expect({ ...(view(b) as object), apiUp: b.status.body.apiUp }).toEqual({
			healthz: { status: 503, body: { state: 'degraded', reason: 'e2ee-decrypt' } },
			status: { state: 'degraded', reason: 'e2ee-decrypt', hasReason: true },
			apiUp: true,
		});
		expect(await env.pingOk()).toBe(true);
		expect(env.exits).toEqual([]);
	});

	test('st-reason02 a crash loop (five initial sync crashes): /healthz 503 {"state":"degraded","reason":"crash-loop"}, /status reason crash-loop', async () => {
		env.control({ sync: 'crash' });
		await env.boot({ untilServing: false });
		const b = await untilBoth('/healthz degraded', x => x.healthz.body.state === 'degraded', 60_000);
		expect(view(b)).toEqual({
			healthz: { status: 503, body: { state: 'degraded', reason: 'crash-loop' } },
			status: { state: 'degraded', reason: 'crash-loop', hasReason: true },
		});
		expect(env.records('ends.jsonl').filter(r => r.command === 'sync' && r.code === 1).length).toBeGreaterThanOrEqual(5);
		expect(env.exits).toEqual([]);
	});

	test('st-reason03 NEG: ready and syncing carry no reason key on /status; /status.state = /healthz state', async () => {
		await env.boot();
		const ready = await untilBoth('/healthz ready', x => x.healthz.body.state === 'ready', 10_000);
		env.control({ syncMs: 4_000 });
		void env.sup().strategy.requestSync('manual');
		const syncing = await untilBoth('/healthz syncing', x => x.healthz.body.state === 'syncing', 15_000);
		expect([ready, syncing].map(b => ({ healthz: b.healthz.body.state, status: b.status.body.state, hasReason: 'reason' in b.status.body })))
			.toEqual([{ healthz: 'ready', status: 'ready', hasReason: false }, { healthz: 'syncing', status: 'syncing', hasReason: false }]);
	});
});
