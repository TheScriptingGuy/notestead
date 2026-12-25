// M4-AC5's due date (docs/test-plans/M4-S3.md; ADR-0004 Decision 3: "`due` is ISO-8601 with an offset, or epoch ms. Without an offset it
// is resolved in MCP_TIMEZONE"). Seam T1: packages/mcp/src/due.ts parseDue(due, timeZone) → epoch ms, throwing on a refused value.
//   du01 the table (tests/support/m4s3TodoTools.ts dueRows): wall-clock times resolved in the given zone (winter, summer, seconds,
//        milliseconds, other zones, half-hour zones, the DST change days), explicit offsets and Z honoured whatever the zone, epoch ms as
//        is; every malformed value refused (no roll-over of 30 February, no hour 24, no date without a time, no negative or fractional
//        number). Rows marked q depend on an open question (Q3 the DST gap and overlap, Q4 a date without a time).
//   du02 GUARD the harness's own zone arithmetic (zonedEpoch) agrees with the table's literal values for every unambiguous row, so a
//        failure of du01 is the code's, not the table's.
//   du03 the zone is a parameter, not the process's: the same wall-clock time in two zones gives two instants 5 h 30 min apart, and
//        neither depends on process.env.TZ.
//   du04 (R-S3 §4) a date without a time is refused with the hint `due "2027-01-15" has no time; give one, for example 2027-01-15T09:00`.
import { describe, expect, test } from '@jest/globals';
import { dueRows, noTimeHint, zonedEpoch } from '../../support/m4s3TodoTools.ts';
import { loadParseDue, outcome } from './support.ts';

describe('M4-AC5 parseDue: ISO-8601 with or without an offset, or epoch ms (unit, table-driven)', () => {
	test.each(dueRows.map(r => [`${r.id}${r.q ? ` (${r.q})` : ''} ${r.what}: ${JSON.stringify(r.due)} in ${r.zone}`, r] as const))('du01 %s', async (_name, r) => {
		const parse = await loadParseDue();
		expect(outcome(parse, r.due, r.zone)).toBe(r.expect);
	});

	test('du02 GUARD the harness\'s zone arithmetic agrees with the literal rows (no offset, minutes only, no open question)', () => {
		const plain = dueRows.filter(r => typeof r.due === 'string' && r.expect !== 'refused' && r.q === undefined && /^\d{4}-\d\d-\d\dT\d\d:\d\d$/.test(r.due));
		expect(plain.length).toBeGreaterThanOrEqual(7);
		const seen = plain.map(r => {
			const m = /^(\d+)-(\d+)-(\d+)T(\d+):(\d+)$/.exec(String(r.due)) as RegExpExecArray;
			return { id: r.id, epoch: zonedEpoch(Number(m[1]), Number(m[2]), Number(m[3]), Number(m[4]), Number(m[5]), r.zone) };
		});
		expect(seen).toEqual(plain.map(r => ({ id: r.id, epoch: r.expect })));
	});

	test('du04 (R-S3 §4) a date without a time is refused with the hint naming it and the fix', async () => {
		const parse = await loadParseDue();
		let message = 'not refused';
		try {
			parse('2027-01-15', 'Europe/Amsterdam');
		} catch (error) {
			message = error instanceof Error ? error.message : String(error);
		}
		expect(message).toBe(noTimeHint('2027-01-15'));
	});

	test('du03 the zone is the parameter: 09:00 in Asia/Kolkata and in UTC are 5 h 30 min apart, with process.env.TZ set to a third zone', async () => {
		const parse = await loadParseDue();
		const before = process.env.TZ;
		process.env.TZ = 'America/Los_Angeles';
		try {
			const kolkata = outcome(parse, '2027-01-15T09:00', 'Asia/Kolkata');
			const utc = outcome(parse, '2027-01-15T09:00', 'UTC');
			expect({ kolkata, utc }).toEqual({ kolkata: Date.UTC(2027, 0, 15, 3, 30), utc: Date.UTC(2027, 0, 15, 9, 0) });
		} finally {
			if (before === undefined) delete process.env.TZ;
			else process.env.TZ = before;
		}
	});
});
