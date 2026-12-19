// M3-F4 F4-AC4 unit tests (docs/test-plans/M3-F4.md; ADR-0003 A12 §3): the supervisor's startup check of the Data API port
// against the container's `ip_local_port_range` and `ip_local_reserved_ports`.
// The check is a pure function (test plan §Seams), in packages/headless/src/portCheck.ts:
//   ephemeralPortWarning(port: number, portRange: string | undefined, reservedPorts: string | undefined): string | undefined
// `portRange` and `reservedPorts` are the raw contents of /proc/sys/net/ipv4/ip_local_port_range ("32768\t60999\n") and
// /proc/sys/net/ipv4/ip_local_reserved_ports ("8091,9000-9010\n", or "\n" when empty); `undefined` = the file could not be
// read. It returns the one warning line when the port is inside the range and not reserved, otherwise undefined (also for
// unreadable or unparsable contents). The supervisor gets the seam `sysctlDir` (runSupervisor option; default
// /proc/sys/net/ipv4), reads the two files from it once at start, before the first `config --import`, and logs the line.
//   pc01 inside the range, nothing reserved → one line; the range's boundaries are inclusive
//   pc02 outside the range (8091 in the default range, the two ports next to the boundaries) → nothing
//   pc03 the reserved list: a single port, a list, a `lo-hi` entry covering the port, `lo-hi` entries that stop one short
//   pc04 empty reserved list ("" and "\n") → the line
//   pc05 unreadable (undefined) or unparsable contents → nothing
//   pc06 the line: one line, names the port, both remedies (range override, reserve sysctl and compose `sysctls:`), EADDRINUSE
//   pc07 the supervisor: with a widened range the start logs the line exactly once (initial start + two cycles), no secret in
//        it, and reaches `serving` / 200 ready like the control boots; controls pc08 (default range) and pc09 (widened +
//        reserved) and pc10 (files missing) log no such line.
import { afterEach, describe, expect, test } from '@jest/globals';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { advance, makeHarness } from '../m3-s2/support/harness.ts';
import type { Ctx } from '../m3-s2/support/harness.ts';

type Check = (port: number, portRange: string | undefined, reservedPorts: string | undefined) => string | undefined;

// Loaded at call time so that a missing module fails each test with the reason instead of the type check (RED).
const modulePath = ['..', '..', '..', 'packages', 'headless', 'src', 'portCheck.ts'].join('/');
const check: Check = (port, portRange, reservedPorts) => {
	let mod: Record<string, unknown>;
	try {
		mod = require(modulePath) as Record<string, unknown>;
	} catch (error) {
		throw new Error(`Missing feature (ADR-0003 A12 §3; M3-F4 test plan §Seams): packages/headless/src/portCheck.ts does not load (${(error as Error).message.split('\n')[0]})`);
	}
	if (typeof mod.ephemeralPortWarning !== 'function') throw new Error('Missing feature (ADR-0003 A12 §3): portCheck.ts exports no function ephemeralPortWarning(port, portRange, reservedPorts)');
	return (mod.ephemeralPortWarning as Check)(port, portRange, reservedPorts);
};

const defaultRange = '32768\t60999\n';
const widened = '1024\t60999\n';
const none = '\n';

describe('M3-F4 F4-AC4 the startup port check', () => {

	describe('the pure check', () => {
		test('pc01: a port inside the range with nothing reserved gives one line; both boundaries are inside', () => {
			expect(check(8091, widened, none)).toEqual(expect.any(String));
			expect(check(41184, defaultRange, none)).toEqual(expect.any(String));
			expect(check(1024, widened, none)).toEqual(expect.any(String));
			expect(check(60999, widened, none)).toEqual(expect.any(String));
			expect(check(8091, '8091 8091\n', none)).toEqual(expect.any(String));
		});

		test('pc02: a port outside the range gives nothing (8091 in the default range; one below lo, one above hi)', () => {
			expect(check(8091, defaultRange, none)).toBeUndefined();
			expect(check(32767, defaultRange, none)).toBeUndefined();
			expect(check(61000, defaultRange, none)).toBeUndefined();
			expect(check(1023, widened, none)).toBeUndefined();
		});

		test('pc03: a reserved port gives nothing: single, in a list, inside or at either end of a lo-hi entry; entries that stop one short do not count', () => {
			expect(check(8091, widened, '8091\n')).toBeUndefined();
			expect(check(8091, widened, '1,8091,9000\n')).toBeUndefined();
			expect(check(8091, widened, '8000-8100\n')).toBeUndefined();
			expect(check(8091, widened, '8091-8095\n')).toBeUndefined();
			expect(check(8091, widened, '8085-8091\n')).toBeUndefined();
			expect(check(8091, widened, '22,8085-8090,8092-8100\n')).toEqual(expect.any(String));
			expect(check(8091, widened, '8090\n')).toEqual(expect.any(String));
		});

		test('pc04: an empty reserved list ("" or "\\n") gives the line', () => {
			expect(check(8091, widened, '')).toEqual(expect.any(String));
			expect(check(8091, widened, '\n')).toEqual(expect.any(String));
		});

		test('pc05: unreadable or unparsable contents give nothing', () => {
			expect(check(8091, undefined, none)).toBeUndefined();
			expect(check(8091, widened, undefined)).toBeUndefined();
			expect(check(8091, undefined, undefined)).toBeUndefined();
			expect(check(8091, '', none)).toBeUndefined();
			expect(check(8091, 'garbage\n', none)).toBeUndefined();
			expect(check(8091, '1024\n', none)).toBeUndefined();
			expect(check(8091, widened, 'eighty,ninety\n')).toBeUndefined();
			expect(check(8091, widened, '8000-\n')).toBeUndefined();
		});

		test('pc06: the line is one line naming the port, EADDRINUSE, and both remedies (the range override; the reserve sysctl, also as compose sysctls:)', () => {
			for (const port of [8091, 41184]) {
				const line = check(port, port === 8091 ? widened : defaultRange, none) ?? '';
				expect(line).not.toMatch(/[\r\n]/);
				expect(line).toContain(String(port));
				expect(line).toContain('EADDRINUSE');
				expect(line).toContain('ip_local_port_range');
				expect(line).toContain(`net.ipv4.ip_local_reserved_ports=${port}`);
				expect(line).toContain('sysctls');
			}
		});
	});

	describe('the supervisor logs the check once at start', () => {
		const harness = makeHarness('m3f4-pc');
		let sysctlDir = '';
		afterEach(async () => {
			await harness.cleanup();
			if (sysctlDir) rmSync(sysctlDir, { recursive: true, force: true });
			sysctlDir = '';
		});

		const sysctls = (files: { range?: string; reserved?: string }): string => {
			sysctlDir = mkdtempSync(join(tmpdir(), 'm3f4-sysctl-'));
			if (files.range !== undefined) writeFileSync(join(sysctlDir, 'ip_local_port_range'), files.range);
			if (files.reserved !== undefined) writeFileSync(join(sysctlDir, 'ip_local_reserved_ports'), files.reserved);
			return sysctlDir;
		};
		const warnings = (ctx: Ctx): string[] => ctx.lines.filter(l => /ip_local_port_range|ip_local_reserved_ports/.test(l));

		// The initial start and two requested cycles; the state and /healthz as any healthy start.
		const runTwoCycles = async (dir: string): Promise<{ ctx: Ctx; healthz: { status: number; body: unknown } }> => {
			const ctx = await harness.boot({ options: { dataApiPort: 8091, sysctlDir: dir } });
			await ctx.untilState('serving', 60_000);
			for (let i = 0; i < 2; i++) {
				const m = ctx.mark();
				let settled = false;
				void ctx.sup.strategy.requestSync('manual').then(() => {
					settled = true;
				});
				for (let waited = 0; !settled && waited < 60_000; waited += 100) await advance(100);
				expect(settled).toBe(true);
				expect(ctx.startsSince(m).map(e => e.name)).toContain('server start');
			}
			const answer = await ctx.healthz();
			return { ctx, healthz: { status: answer.status, body: answer.body } };
		};

		test('pc07: a widened range covering the port: exactly one warning line across the start and two cycles, no secret in it, serving and 200 ready', async () => {
			const { ctx, healthz } = await runTwoCycles(sysctls({ range: widened, reserved: none }));
			const lines = warnings(ctx);
			expect(lines).toHaveLength(1);
			expect(lines[0]).toContain('net.ipv4.ip_local_reserved_ports=8091');
			expect(lines[0]).not.toContain(ctx.secretValues.syncPassword);
			if (ctx.secretValues.masterPassword) expect(lines[0]).not.toContain(ctx.secretValues.masterPassword);
			for (const token of ctx.importedTokens()) expect(lines[0]).not.toContain(token);
			expect(ctx.state()).toBe('serving');
			expect(healthz).toEqual({ status: 200, body: expect.objectContaining({ state: 'ready' }) as unknown });
			// The CLI runs as in any healthy start: no crash, no retry (one import, sync, decrypt, server start per attempt).
			expect(ctx.cli.starts().filter(p => p.name === 'server start')).toHaveLength(3);
		});

		test('pc08 (control): the default range: no warning line; the same starts, serving and 200 ready', async () => {
			const { ctx, healthz } = await runTwoCycles(sysctls({ range: defaultRange, reserved: none }));
			expect(warnings(ctx)).toEqual([]);
			expect(ctx.state()).toBe('serving');
			expect(healthz).toEqual({ status: 200, body: expect.objectContaining({ state: 'ready' }) as unknown });
			expect(ctx.cli.starts().filter(p => p.name === 'server start')).toHaveLength(3);
		});

		test('pc09 (control): the widened range with the port reserved: no warning line', async () => {
			const { ctx } = await runTwoCycles(sysctls({ range: widened, reserved: '8091\n' }));
			expect(warnings(ctx)).toEqual([]);
		});

		test('pc10 (control): the files cannot be read: no warning line, and the start goes on', async () => {
			const { ctx, healthz } = await runTwoCycles(sysctls({}));
			expect(warnings(ctx)).toEqual([]);
			expect(healthz.status).toBe(200);
		});
	});

});
