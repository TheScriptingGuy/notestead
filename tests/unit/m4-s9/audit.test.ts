// M4-S9 the audit log at the unit layer (docs/test-plans/M4-S9.md §Seams A1; M4-AC17 "The audit log records each write without content"; ADR-0008
// "Audit log: one line per write call with the tool, ids and result. No note content or arguments are logged."). The S2 registry under a real
// node:http server against the stub Data API (tests/unit/m4-s5/support.ts start, its seeded store), in both modes. The server's `log` is what the
// supervisor writes (its logger adds the ISO time; here the line is judged with a time prefixed, as the supervisor writes it).
//   au01-<mode>  every write tool called once with good arguments: one audit line each, the tool's name, result=ok, the 32-hex id arguments (and
//                the created id where the fallback returns one); no content (the call's marker) in any line.
//   au02-<mode>  refused and failed writes (delete_tag without MCP_ALLOW_PERMANENT_DELETE; a file: image body (create and update); delete_notebook permanent
//                without the flag; a notebook id that does not exist; a non-id note id): one line each, result refused or error, no content.
//   au03-<mode>  NEG read tools and the sync tools write no audit line; the access line of each call is written (the log is captured).
import { afterEach, describe, expect, test } from '@jest/globals';
import { tool } from '../m4-s2/support.ts';
import type { S2UnderTest } from '../m4-s2/support.ts';
import { f1, firstJson, isError, modes, nA, nB, nTr1, resPng, start } from '../m4-s5/support.ts';
import { auditProblems, marker, tinyPngBase64 } from '../../support/m4s9Hostile.ts';

const sync = { status: () => ({ state: 'serving' }), syncNow: async () => ({ state: 'done' }), nextSyncEta: () => null };
const timed = (lines: string[]): string[] => lines.map(l => `2026-12-26T00:00:00.000Z ${l}`);

interface Planned {
	name: string;
	args: Record<string, unknown>;
	write: boolean;
}

const run = async (s: S2UnderTest, planned: Planned[], label: string): Promise<{ problems: string[]; errors: string[] }> => {
	const problems: string[] = [];
	const errors: string[] = [];
	for (const p of planned) {
		const mark = s.lines.length;
		const a = await tool(s, p.name, p.args);
		const ok = a.result !== undefined && !isError(a);
		const created = firstJson(a).id;
		problems.push(...auditProblems(`${label} ${p.name}`, { tool: p.name, write: p.write, ok, args: p.args, ...(typeof created === 'string' && p.name.startsWith('create_') ? { createdId: created } : {}), content: [String(p.args.title ?? p.args.marker ?? '')].filter(x => x.startsWith('nstinj')) }, timed(s.lines.slice(mark))));
		errors.push(`${p.name}:${ok ? 'ok' : 'not-ok'}`);
	}
	return { problems, errors };
};

describe('M4-S9 the audit log (unit, stub Data API, both modes)', () => {
	let s: S2UnderTest | undefined;
	afterEach(async () => {
		await s?.close();
		s = undefined;
	});

	for (const mode of modes) {
		test(`au01-${mode} every write tool's successful call writes one audit line: tool, result=ok, ids; no content`, async () => {
			s = await start(mode, { sync });
			const m = marker('au01');
			const planned: Planned[] = [
				{ name: 'create_note', args: { title: m, notebook_id: f1 }, write: true },
				{ name: 'update_note', args: { id: nA, title: m }, write: true },
				{ name: 'create_notebook', args: { title: m, parent_id: f1 }, write: true },
				{ name: 'create_todo', args: { title: m, notebook_id: f1 }, write: true },
				{ name: 'rename_notebook', args: { notebook_id: f1, title: m }, write: true },
				{ name: 'attach_file', args: { note_id: nA, filename: 'a.png', mime: 'image/png', content_base64: tinyPngBase64 }, write: true },
				{ name: 'restore_from_trash', args: { id: nTr1 }, write: true },
				{ name: 'delete_note', args: { id: nB }, write: true },
			];
			const { problems, errors } = await run(s, planned, mode);
			expect({ errors, problems }).toEqual({ errors: planned.map(p => `${p.name}:ok`), problems: [] });
		});

		test(`au02-${mode} refused and failed writes each write one audit line with result refused or error, without content`, async () => {
			s = await start(mode, { sync });
			const m = marker('au02');
			const planned: Planned[] = [
				{ name: 'delete_tag', args: { tag_id: 'ab'.repeat(16), marker: m }, write: true },
				{ name: 'create_note', args: { title: m, body: '![](file:///data/profile/database.sqlite)', notebook_id: f1 }, write: true },
				{ name: 'delete_notebook', args: { notebook_id: f1, permanent: true, marker: m }, write: true },
				{ name: 'update_note', args: { id: nA, title: m, body: '<img src="file:///data/profile/database.sqlite">' }, write: true },
				{ name: 'rename_notebook', args: { notebook_id: 'ffffffffffffffffffffffffffff9999', title: m }, write: true },
				{ name: 'set_todo_completed', args: { note_id: `${m} not an id`, completed: true }, write: true },
			];
			const { problems, errors } = await run(s, planned, mode);
			expect({ errors, problems }).toEqual({ errors: planned.map(p => `${p.name}:not-ok`), problems: [] });
		});

		test(`au03-${mode} NEG read tools and the sync tools write no audit line; each call's access line is there`, async () => {
			s = await start(mode, { sync });
			const planned: Planned[] = [
				{ name: 'read_note', args: { id: nA }, write: false },
				{ name: 'list_notebooks', args: {}, write: false },
				{ name: 'read_image', args: { id: resPng }, write: false },
				{ name: 'list_trash', args: {}, write: false },
				{ name: 'list_all_tags', args: {}, write: false },
				{ name: 'sync_status', args: {}, write: false },
				{ name: 'sync_now', args: { wait: false }, write: false },
			];
			const mark = s.lines.length;
			const { problems } = await run(s, planned, mode);
			const access = s.lines.slice(mark).filter(l => l === 'MCP POST tools/call -> 200').length;
			expect({ problems, access }).toEqual({ problems: [], access: planned.length });
		});
	}
});
