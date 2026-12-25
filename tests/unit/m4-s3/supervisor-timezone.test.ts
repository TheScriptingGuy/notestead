// M4-S3 R-S3 §1 in the REAL supervisor (runSupervisor under the M3-S2 harness with the scripted FakeCli, MCP on through the `mcp_token`
// secret; tests/unit/m4-s6/support.ts bootMcp). docs/test-plans/M4-S3.md §RED2.
//   sz01 the start log names the zone in effect and where it came from: `timezone: Europe/Amsterdam (MCP_TIMEZONE)`.
//   sz02 with MCP_TIMEZONE unset, and with it empty, the line is `timezone: <the process's zone> (process)`.
//   sz03 an invalid MCP_TIMEZONE (`Mars/Olympus`, `CEST`, a trailing space) stops the start: exit 64, one line naming MCP_TIMEZONE, no CLI command.
import { afterEach, describe, expect, jest, test } from '@jest/globals';
import { newToken } from '../m4-s1a/support.ts';
import { bootMcp, makeMcpHarness } from '../m4-s6/support.ts';

jest.setTimeout(120_000);

const g = makeMcpHarness('m4s3-tz');
const zoneLines = (lines: string[]): string[] => lines.filter(l => /\btimezone: /.test(l)).map(l => (/timezone: [^\s"]+ \((?:MCP_TIMEZONE|process)\)/.exec(l) ?? [l])[0]);

describe('M4-S3 MCP_TIMEZONE in the supervisor (unit, fake CLI)', () => {
	afterEach(async () => {
		await g.cleanup();
	});

	test('sz01 the start log names the zone and its source: "timezone: Europe/Amsterdam (MCP_TIMEZONE)"', async () => {
		const m = await bootMcp(g, { env: { MCP_TIMEZONE: 'Europe/Amsterdam' } });
		expect(zoneLines(m.ctx.lines)).toEqual(['timezone: Europe/Amsterdam (MCP_TIMEZONE)']);
	});

	for (const [label, env] of [['unset', {}], ['empty', { MCP_TIMEZONE: '' }]] as [string, Record<string, string>][]) {
		test(`sz02 MCP_TIMEZONE ${label}: "timezone: <the process's zone> (process)"`, async () => {
			const m = await bootMcp(g, { env });
			expect(zoneLines(m.ctx.lines)).toEqual([`timezone: ${Intl.DateTimeFormat().resolvedOptions().timeZone} (process)`]);
		});
	}

	test('sz03 an invalid MCP_TIMEZONE: exit 64, one line naming MCP_TIMEZONE, no CLI command', async () => {
		const out: Record<string, unknown>[] = [];
		for (const value of ['Mars/Olympus', 'CEST', 'Europe/Amsterdam ', 'EST']) {
			const r = await g.h.bootRefused({ MCP_TIMEZONE: value }, undefined, { mcp_token: `${newToken()}\n` });
			out.push({ value, exits: r.exits, cliStarts: r.cliStarts, naming: r.lines.filter(l => l.includes('MCP_TIMEZONE')).length });
			await g.cleanup();
		}
		expect(out).toEqual(['Mars/Olympus', 'CEST', 'Europe/Amsterdam ', 'EST'].map(value => ({ value, exits: [64], cliStarts: 0, naming: 1 })));
	});
});
