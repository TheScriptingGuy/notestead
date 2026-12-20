// M3-AC9, values that don't exist yet (docs/backlog/M3.md §M3-S5; docs/test-plans/M3-S5.md; ADR-0003 A13 §2, the ruling on
// Q-S5-2): every key M3-AC9 writes without `?` is always present, and `null` until its value exists, never 0, "" or absent.
// `reason`, `outageSince` and `lastSync.error` are absent when they don't apply.
//   nl01 before the first attempt has ended (the initial sync runs): all M3-AC9 keys, no `reason`, no `outageSince`; lastSync,
//        lastSuccessAt, nextSyncAt (an attempt runs, A13 §3), outageMsP50 and outageMsP95 are null; queuedRequests 0;
//        cliVersion and syncVersion are set.
//   nl02 between a failed initial attempt and its retry: the same keys; lastSync the failed attempt (with its label);
//        lastSuccessAt and the percentiles null; nextSyncAt a timestamp (the retry, ns02); no `reason`, no `outageSince`.
//   nl03 after the first success with no cycle yet: the percentiles are still null (the initial attempt is never measured, A13 §5);
//        lastSync ok has no `error` key; after one measured cycle both are integers.
import { afterEach, describe, expect, test } from '@jest/globals';
import { alwaysKeys, installedCliVersion, isoUtc, readPin } from '../../support/statusContract.ts';
import { advance, healthy, makeHarness, syncCompleted } from '../m3-s2/support/harness.ts';
import type { Ctx } from '../m3-s2/support/harness.ts';
import { keysOf, lastSyncOf, quiet, until } from './support.ts';

const h = makeHarness('m3s5-null');

const nullable = (body: Record<string, unknown>): Record<string, unknown> => ({
	lastSync: body.lastSync === null ? null : typeof body.lastSync,
	lastSuccessAt: body.lastSuccessAt === null ? null : typeof body.lastSuccessAt,
	nextSyncAt: body.nextSyncAt === null ? null : typeof body.nextSyncAt,
	outageMsP50: body.outageMsP50 === null ? null : typeof body.outageMsP50,
	outageMsP95: body.outageMsP95 === null ? null : typeof body.outageMsP95,
});

const cycleNow = async (ctx: Ctx): Promise<void> => {
	let settled = false;
	void ctx.sup.strategy.requestSync('manual').then(() => {
		settled = true;
	});
	for (let i = 0; i < 400 && !settled; i++) await advance(50);
	if (!settled) throw new Error(`the requested cycle did not end within 20 s (fake clock); log tail:\n${ctx.lines.slice(-10).join('\n')}`);
};

describe('M3-AC9 null until known, absent when not applicable (ADR-0003 A13 §2; fake timers, scripted CLI)', () => {
	afterEach(async () => {
		await h.cleanup();
	});

	test('nl01 before the first attempt has ended: every key present; lastSync, lastSuccessAt, nextSyncAt and the percentiles null', async () => {
		const ctx = await h.boot({ env: quiet, script: (name, n) => (name === 'sync' && n === 1 ? { kind: 'exit', code: 0, afterMs: 5_000, output: syncCompleted } : healthy(name)) });
		await advance(1_000);
		const body = (await ctx.status()).body;
		expect({ keys: keysOf(body), state: body.state, apiUp: body.apiUp, queuedRequests: body.queuedRequests, cliVersion: body.cliVersion, syncVersion: body.syncVersion, ...nullable(body) }).toEqual({
			keys: [...alwaysKeys].sort(),
			state: 'starting',
			apiUp: false,
			queuedRequests: 0,
			cliVersion: installedCliVersion(),
			syncVersion: readPin().syncVersion,
			lastSync: null,
			lastSuccessAt: null,
			nextSyncAt: null,
			outageMsP50: null,
			outageMsP95: null,
		});
	});

	test('nl02 between a failed initial attempt and its retry: lastSync the failure, lastSuccessAt and the percentiles null, nextSyncAt set; no reason, no outageSince', async () => {
		const ctx = await h.boot({ env: quiet, script: (name, n) => (name === 'sync' && n === 1 ? { kind: 'exit', code: 0, afterMs: 2_000, output: ['Starting synchronisation...'] } : healthy(name)) });
		const b = await until(ctx, 'the failed initial attempt recorded', x => lastSyncOf(x)?.result === 'failed', 10_000);
		const body = b.status.body;
		expect({ keys: keysOf(body), state: body.state, error: lastSyncOf(b)?.error, ...nullable(body), nextIso: isoUtc.test(String(body.nextSyncAt)) }).toEqual({
			keys: [...alwaysKeys].sort(),
			state: 'starting',
			error: 'verdict:no-completed',
			lastSync: 'object',
			lastSuccessAt: null,
			nextSyncAt: 'string',
			outageMsP50: null,
			outageMsP95: null,
			nextIso: true,
		});
	});

	test('nl03 after the first success the percentiles stay null until a cycle is measured; then integers; lastSync ok has no error key', async () => {
		const ctx = await h.boot({ env: quiet, script: (name, n) => (name === 'sync' && n === 2 ? { kind: 'exit', code: 0, afterMs: 7_003, output: syncCompleted } : healthy(name)) });
		await ctx.untilState('serving', 30_000);
		const first = (await ctx.status()).body;
		const firstLast = first.lastSync as Record<string, unknown> | null;
		await advance(40_000);
		await cycleNow(ctx);
		const measured = (await ctx.status()).body;
		expect({
			first: { p50: first.outageMsP50, p95: first.outageMsP95, lastSyncHasError: firstLast !== null && typeof firstLast === 'object' && 'error' in firstLast, result: firstLast?.result },
			measured: { p50: Number.isInteger(measured.outageMsP50), p95: Number.isInteger(measured.outageMsP95) },
		}).toEqual({
			first: { p50: null, p95: null, lastSyncHasError: false, result: 'ok' },
			measured: { p50: true, p95: true },
		});
	});
});
