// M3-S4 M3-AC7 and M3-AC8 unit cases (docs/test-plans/M3-S4.md; ADR-0008 "Assets"): secrets come from the secret files and
// reach the CLI only on the stdin of `config --import`; every CLI start runs with a fresh 32-byte `api.token`; no secret or token
// is in any CLI argv or log line; the profile directory is mode 0700 whatever it was before. Real supervisor with the scripted
// CLI under fake timers (tests/unit/m3-s2/support/harness.ts). Many of these hold since M1-S5/M3-S2: they are guards.
//   tk01 the initial start, five requested cycles and a serve-back (a cycle whose sync crashed): every `config --import` carries an
//        api.token of 32 bytes, all different, and every `server start` runs with the token imported just before it, never one
//        an earlier server had.
//   tk02 the secrets and every token travel on stdin only: no CLI argv element contains one; the import's stdin carries
//        sync.9.password (the file's content without its one trailing newline) and encryption.masterPassword (the file's content).
//   tk03 no supervisor log line contains a secret or a token (control: the log is not empty and names the sync target).
//   pm01 a profile directory that exists with mode 0755 is 0700 once the supervisor runs; pm02 a missing one is created 0700.
import { afterEach, describe, expect, test } from '@jest/globals';
import { chmodSync, mkdirSync, statSync } from 'node:fs';
import { advance, healthy, makeHarness } from '../m3-s2/support/harness.ts';
import type { Behaviour, Ctx } from '../m3-s2/support/harness.ts';

const h = makeHarness('m3s4-token');
const quiet = { SYNC_INTERVAL: '3600', WRITE_DEBOUNCE: '3600' };

const tokenBytes = (token: string): number | null => {
	if (/^[0-9a-f]{64}$/i.test(token)) return 32;
	if (/^[A-Za-z0-9_-]{43}$/.test(token)) return Buffer.from(token, 'base64url').length;
	return null;
};

// Requests a cycle and steps the clock until it has ended (the request's promise settled).
const cycle = async (ctx: Ctx): Promise<void> => {
	let done = false;
	void ctx.sup.strategy.requestSync('manual').then(() => {
		done = true;
	});
	for (let i = 0; i < 600 && !done; i++) await advance(100);
	if (!done) throw new Error(`the requested cycle did not end within 60 s (fake clock); state ${ctx.state()}`);
};

// The 7th `sync` (in the 6th cycle) crashes: that cycle ends with a serve-back, which imports a fresh token of its own.
const script = (name: string, n: number): Behaviour => (name === 'sync' && n === 7 ? { kind: 'exit', code: 1 } : healthy(name));

const imports = (ctx: Ctx): Record<string, unknown>[] => ctx.cli.processes.filter(p => p.name === 'config').map(p => JSON.parse(p.input ?? '{}') as Record<string, unknown>);

describe('M3-AC7/AC8 secrets on stdin, a fresh 32-byte token per CLI start, the profile mode (fake timers, scripted CLI)', () => {
	afterEach(async () => {
		await h.cleanup();
	});

	const runMany = async (): Promise<Ctx> => {
		const ctx = await h.boot({ env: quiet, script });
		await ctx.untilState('serving', 30_000);
		for (let i = 0; i < 6; i++) {
			await advance(31_000);
			await cycle(ctx);
		}
		// The crashed cycle backs off and its retry runs; let it finish.
		for (let i = 0; i < 300 && ctx.state() !== 'serving'; i++) await advance(100);
		await advance(5_000);
		return ctx;
	};

	test('tk01 every config --import carries a 32-byte api.token, all different; every server start runs with the token imported just before it, never an earlier one', async () => {
		const ctx = await runMany();
		const tokens = ctx.importedTokens();
		expect(tokens.length).toBeGreaterThanOrEqual(8); // initial + 6 cycles + the serve-back (+ the retry)
		expect(tokens.map(tokenBytes)).toEqual(tokens.map(() => 32));
		expect(new Set(tokens).size).toBe(tokens.length);
		const servers = ctx.serverTokens();
		expect(servers.length).toBeGreaterThanOrEqual(8);
		expect(new Set(servers).size).toBe(servers.length);
		for (const t of servers) expect(tokens).toContain(t);
	});

	test('tk02 secrets and tokens travel on stdin only: no CLI argv element contains one; the import stdin carries both secrets exactly', async () => {
		const ctx = await runMany();
		const { syncPassword, masterPassword } = ctx.secretValues;
		const values = [syncPassword, masterPassword ?? '', ...ctx.importedTokens()].filter(v => v !== '');
		const inArgv = ctx.cli.processes.flatMap(p => p.command.filter(a => values.some(v => a.includes(v))).map(() => p.name));
		expect(inArgv).toEqual([]);
		for (const settings of imports(ctx)) {
			expect({ password: settings['sync.9.password'] === syncPassword, master: settings['encryption.masterPassword'] === masterPassword })
				.toEqual({ password: true, master: true });
		}
	});

	test('tk03 no supervisor log line contains a secret or a token (control: the log names the sync target)', async () => {
		const ctx = await runMany();
		const { syncPassword, masterPassword } = ctx.secretValues;
		const log = ctx.lines.join('\n');
		expect(log).toContain('sync target');
		const values = { syncPassword, masterPassword: masterPassword ?? '', ...Object.fromEntries(ctx.importedTokens().map((t, i) => [`token#${i + 1}`, t])) };
		expect(Object.entries(values).filter(([, v]) => v !== '' && log.includes(v)).map(([k]) => k)).toEqual([]);
	});

	test('pm01 a profile directory that exists with mode 0755 is 0700 once the supervisor runs', async () => {
		const ctx = await h.boot({
			env: quiet,
			prepareProfile: dir => {
				mkdirSync(dir, { recursive: true });
				chmodSync(dir, 0o755);
				expect(statSync(dir).mode & 0o777).toBe(0o755); // control
			},
		});
		expect((statSync(ctx.profileDir).mode & 0o777).toString(8)).toBe('700');
	});

	test('pm02 a missing profile directory is created with mode 0700', async () => {
		const ctx = await h.boot({ env: quiet });
		expect((statSync(ctx.profileDir).mode & 0o777).toString(8)).toBe('700');
	});
});
