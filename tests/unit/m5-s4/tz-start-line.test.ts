// M5-AC19 (docs/test-plans/M5-S4.md; R-M5 §2, C-P1): when TZ names no known zone, the supervisor's start log says so, once, with the
// exact text `TZ "<value>" is not a known time zone; using UTC`, and the start goes on. The REAL supervisor (runSupervisor) under
// the M3-S2 harness with the scripted fake CLI, through tests/unit/m4-s6/support.ts bootMcp (as M4-S3's sz01–sz03).
// Seam (SE): the supervisor reads TZ from the environment it is given, as it does MCP_TIMEZONE (config.ts).
//   tz01  TZ=Mars/Olympus: exactly one such line; the supervisor reaches `serving`.
//   tz02  NEG (controls): TZ=Europe/Amsterdam, TZ=UTC, TZ unset and TZ empty give no such line.
import { afterEach, describe, expect, jest, test } from '@jest/globals';
import { bootMcp, makeMcpHarness } from '../m4-s6/support.ts';

jest.setTimeout(120_000);

const g = makeMcpHarness('m5s4-tz');
const tzLines = (lines: string[]): string[] => lines.filter(l => /is not a known time zone/.test(l)).map(l => (/TZ "[^"]*" is not a known time zone; using UTC/.exec(l) ?? [l])[0]);

describe('M5-AC19 the supervisor names an unknown TZ at start (unit, fake CLI)', () => {
	afterEach(async () => {
		await g.cleanup();
	});

	test('tz01 TZ=Mars/Olympus: one line `TZ "Mars/Olympus" is not a known time zone; using UTC`, and the start goes on', async () => {
		const m = await bootMcp(g, { env: { TZ: 'Mars/Olympus' } });
		expect(tzLines(m.ctx.lines)).toEqual(['TZ "Mars/Olympus" is not a known time zone; using UTC']);
	});

	test('tz02 NEG known, unset or empty TZ: no such line', async () => {
		const out: Record<string, unknown>[] = [];
		for (const [label, env] of [['Europe/Amsterdam', { TZ: 'Europe/Amsterdam' }], ['UTC', { TZ: 'UTC' }], ['unset', {}], ['empty', { TZ: '' }]] as [string, Record<string, string>][]) {
			const m = await bootMcp(g, { env });
			out.push({ label, lines: tzLines(m.ctx.lines) });
			await g.cleanup();
		}
		expect(out).toEqual(['Europe/Amsterdam', 'UTC', 'unset', 'empty'].map(label => ({ label, lines: [] })));
	});
});
