// M3-S3 M3-AC5/M3-AC21 unit cases for ADR-0003 A9 §4-§5 (docs/test-plans/M3-S3.md): the E2EE classification table, run
// through the real supervisor with the scripted CLI under fake timers (black-box: the rows, not a function signature).
// `sync` "prints the line" = its output carries `/!\ Your password is needed to decrypt some of your data. …`.
//   e2ee01a secret set, no line, decrypt exit 0 → serving (control).  e2ee01b set, line, decrypt exit 0 → serving (decrypt decides).
//   e2ee02  set, line, decrypt exit 1 → degraded e2ee-password at the first occurrence, label e2ee:password, then one attempt
//           per ≥ 60 s, never an exit.
//   e2ee03  set, no line, decrypt exit 1 → degraded e2ee-decrypt, label e2ee:decrypt, attempts ≥ 60 s apart.
//   e2ee04  decrypt killed by a signal, then exit 2 (with the line printed) → crashes as today: crash:decrypt:SIGKILL,
//           retried after the 1 s backoff, not degraded after one; then crash:decrypt:exit-2.
//   e2ee05a secret absent, no line → serving, `config --import` sets encryption.masterPassword to "", no decrypt child, also
//           in a later cycle.  e2ee05b secret absent, line → degraded e2ee-password, no decrypt child, label e2ee:password.
//   e2ee06  after the first success, a cycle that ends in e2ee-password serves back without a decrypt: exactly one decrypt per
//           attempt, the Data API up again, /healthz reason e2ee-password.
//   e2ee07  NEG (M3-AC21): an empty e2ee_master_password file is still refused at start (exit 64, names the file, no CLI child).
import { afterEach, describe, expect, test } from '@jest/globals';
import { advance, expectSpacedAtLeast, healthy, makeHarness, syncCompleted } from '../m3-s2/support/harness.ts';
import type { Behaviour, Ctx } from '../m3-s2/support/harness.ts';
import { passwordLine, quiet, untilApiUp } from './support.ts';

const h = makeHarness('m3s3-e2ee');

const withLine = [...syncCompleted, passwordLine];

const script = (opts: { line?: boolean; decrypt?: (n: number) => Behaviour; firstSyncs?: number }) => (name: string, n: number): Behaviour => {
	if (name === 'sync') return { kind: 'exit', code: 0, output: opts.line && n > (opts.firstSyncs ?? 0) ? withLine : syncCompleted };
	if (name === 'e2ee decrypt' && opts.decrypt) return opts.decrypt(n);
	return healthy(name);
};

const decryptStarts = (ctx: Ctx): number[] => ctx.cli.starts('e2ee decrypt').map(e => e.t);

const statusOf = async (ctx: Ctx): Promise<{ healthz: number; state: unknown; reason: unknown; error: unknown }> => {
	const hz = await ctx.healthz();
	const st = await ctx.status();
	return { healthz: hz.status, state: hz.body.state, reason: hz.body.reason, error: (st.body.lastSync as { error?: unknown } | undefined)?.error };
};

describe('M3-AC5/AC21 E2EE classification (ADR-0003 A9 §4-§5; fake timers, scripted CLI)', () => {
	afterEach(async () => {
		await h.cleanup();
	});

	test('e2ee01a secret set, no line, decrypt exit 0 → serving (control)', async () => {
		const ctx = await h.boot({ env: quiet });
		await ctx.untilState('serving', 30_000);
		expect(decryptStarts(ctx)).toHaveLength(1);
	});

	test('e2ee01b secret set, line printed, decrypt exit 0 → serving (decrypt decides)', async () => {
		const ctx = await h.boot({ env: quiet, script: script({ line: true }) });
		await ctx.untilState('serving', 30_000);
	});

	test('e2ee02 secret set, line, decrypt exit 1 → degraded e2ee-password at the first occurrence, label e2ee:password, attempts ≥ 60 s apart, no exit', async () => {
		const ctx = await h.boot({ env: quiet, script: script({ line: true, decrypt: () => ({ kind: 'exit', code: 1, output: ['Master key is not loaded: 0123'] }) }) });
		for (let i = 0; i < 200 && decryptStarts(ctx).length === 0; i++) await advance(50);
		for (let i = 0; i < 40 && ctx.cli.processes.some(p => p.name === 'e2ee decrypt' && p.running); i++) await advance(50);
		await advance(200);
		const first = await statusOf(ctx);
		await advance(190_000);
		expect(first).toEqual({ healthz: 503, state: 'degraded', reason: 'e2ee-password', error: 'e2ee:password' });
		expect(await statusOf(ctx)).toEqual(first);
		expect(decryptStarts(ctx).length).toBeGreaterThanOrEqual(3);
		expectSpacedAtLeast(decryptStarts(ctx), 60_000);
		expect(ctx.exits).toEqual([]);
	});

	test('e2ee03 secret set, no line, decrypt exit 1 → degraded e2ee-decrypt, label e2ee:decrypt, attempts ≥ 60 s apart', async () => {
		const ctx = await h.boot({ env: quiet, script: script({ decrypt: () => ({ kind: 'exit', code: 1, output: ['DecryptionWorker: cannot start because no master key is currently loaded.'] }) }) });
		for (let i = 0; i < 200 && decryptStarts(ctx).length === 0; i++) await advance(50);
		await advance(500);
		const first = await statusOf(ctx);
		await advance(130_000);
		expect(first).toEqual({ healthz: 503, state: 'degraded', reason: 'e2ee-decrypt', error: 'e2ee:decrypt' });
		expectSpacedAtLeast(decryptStarts(ctx), 60_000);
		expect(ctx.exits).toEqual([]);
	});

	test('e2ee04 decrypt killed by a signal, then exit 2 (line printed) → crashes as today, retried after the backoff', async () => {
		const ctx = await h.boot({ env: quiet, script: script({ line: true, decrypt: n => (n === 1 ? { kind: 'exit', signal: 'SIGKILL' } : n === 2 ? { kind: 'exit', code: 2 } : { kind: 'exit', code: 0 }) }) });
		for (let i = 0; i < 200 && decryptStarts(ctx).length === 0; i++) await advance(50);
		await advance(100);
		const afterFirst = await statusOf(ctx);
		for (let i = 0; i < 200 && decryptStarts(ctx).length < 2; i++) await advance(50);
		await advance(100);
		const afterSecond = await statusOf(ctx);
		expect({ state: afterFirst.state, error: afterFirst.error }).toEqual({ state: 'starting', error: 'crash:decrypt:SIGKILL' });
		expect(afterSecond.error).toBe('crash:decrypt:exit-2');
		const d = decryptStarts(ctx);
		expect(d[1] - d[0]).toBeLessThan(5_000);
		await ctx.untilState('serving', 30_000);
	});

	test('e2ee05a secret absent, no line → serving, encryption.masterPassword imported as "", no decrypt child (initial and a cycle)', async () => {
		const ctx = await h.boot({ env: quiet, masterSecret: null });
		await ctx.untilState('serving', 30_000);
		await advance(40_000);
		await ctx.sup.strategy.requestSync('manual');
		await untilApiUp(ctx);
		const imported = ctx.cli.processes.filter(p => p.name === 'config').map(p => (JSON.parse(p.input ?? '{}') as Record<string, unknown>)['encryption.masterPassword']);
		expect({ decrypts: decryptStarts(ctx).length, syncs: ctx.cli.starts('sync').length, imported: [...new Set(imported)] }).toEqual({ decrypts: 0, syncs: 2, imported: [''] });
	});

	test('e2ee05b secret absent, line → degraded e2ee-password, no decrypt child, label e2ee:password', async () => {
		const ctx = await h.boot({ env: quiet, masterSecret: null, script: script({ line: true }) });
		for (let i = 0; i < 200 && ctx.cli.starts('sync').length === 0; i++) await advance(50);
		await advance(500);
		expect(await statusOf(ctx)).toEqual({ healthz: 503, state: 'degraded', reason: 'e2ee-password', error: 'e2ee:password' });
		await advance(130_000);
		expect(decryptStarts(ctx)).toEqual([]);
		expect(ctx.exits).toEqual([]);
	});

	test('e2ee06 after the first success, a cycle ending in e2ee-password serves back without a decrypt: one decrypt per attempt, the Data API up again', async () => {
		const ctx = await h.boot({ env: quiet, script: script({ line: true, firstSyncs: 1, decrypt: n => (n === 1 ? { kind: 'exit', code: 0 } : { kind: 'exit', code: 1 }) }) });
		await ctx.untilState('serving', 30_000);
		await advance(40_000);
		void ctx.sup.strategy.requestSync('manual');
		for (let i = 0; i < 400 && decryptStarts(ctx).length < 2; i++) await advance(50);
		await untilApiUp(ctx);
		await advance(150_000);
		await untilApiUp(ctx);
		const syncsAfter = ctx.cli.starts('sync').length - 1;
		const decryptsAfter = decryptStarts(ctx).length - 1;
		const s = await statusOf(ctx);
		expect({ syncsAfter: syncsAfter >= 2, perAttempt: decryptsAfter === syncsAfter, reason: s.reason, error: s.error, apiUp: (await ctx.status()).body.apiUp })
			.toEqual({ syncsAfter: true, perAttempt: true, reason: 'e2ee-password', error: 'e2ee:password', apiUp: true });
	});

	test('e2ee07 NEG an empty e2ee_master_password file is still refused at start: exit 64, names the file, no CLI child', async () => {
		const r = await h.bootRefused(quiet, '');
		expect({ exits: r.exits, cliStarts: r.cliStarts, named: r.lines.some(l => l.includes('e2ee_master_password')) }).toEqual({ exits: [64], cliStarts: 0, named: true });
	});
});
