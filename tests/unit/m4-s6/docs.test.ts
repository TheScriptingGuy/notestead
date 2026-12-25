// M4-S6 documentation (docs/test-plans/M4-S6.md; Definition of done: docs updated). The operator setting and the two tools are
// documented where M4-S2 documented its own (packages/headless/README.md §Run's table, packages/mcp/README.md §Tools), and the new
// /status key in §Endpoints (doc-s6c; M3-S5's doc02 also lists it now, through alwaysKeys).
//   doc-s6a packages/headless/README.md §Run: a table row for MCP_SYNC_WAIT_MAX naming its default and maximum (90) and its minimum (1).
//   doc-s6b packages/mcp/README.md §Tools: names sync_now and sync_status, says they are served by the supervisor only (not stdio), and
//           names the write results' `synced` and `next_sync_eta`.
//   doc-s6c packages/headless/README.md §Endpoints names the `/status` key `cycle` in backticks (M3-S5's doc02 matches the bare word,
//           which the section already holds in prose, so it can't tell).
import { describe, expect, test } from '@jest/globals';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { findRepoRoot } from '../../support/repoRoot.ts';

const read = (pkg: string): string => readFileSync(join(findRepoRoot(), 'packages', pkg, 'README.md'), 'utf8');

// The text of `## <title>` up to the next `## ` heading, with whitespace runs (line breaks) collapsed.
const section = (text: string, title: string): string => {
	const start = text.indexOf(`\n## ${title}\n`);
	if (start < 0) throw new Error(`README has no "## ${title}" section`);
	const rest = text.slice(start + title.length + 5);
	const end = rest.search(/\n## /);
	return (end < 0 ? rest : rest.slice(0, end)).replace(/\s+/g, ' ');
};

describe('M4-S6 documentation', () => {
	test('doc-s6a headless README §Run has an MCP_SYNC_WAIT_MAX row with 90 (default and maximum) and 1 (minimum)', () => {
		const rows = read('headless').split('\n').filter(l => l.startsWith('|') && l.includes('`MCP_SYNC_WAIT_MAX`'));
		expect({ rows: rows.length, in90: rows.some(r => /\b90\b/.test(r)), in1: rows.some(r => /\b1\b/.test(r)), inRun: section(read('headless'), 'Run').includes('MCP_SYNC_WAIT_MAX') })
			.toEqual({ rows: 1, in90: true, in1: true, inRun: true });
	});

	test('doc-s6b mcp README §Tools names sync_now, sync_status (supervisor only, not stdio), synced and next_sync_eta', () => {
		const tools = section(read('mcp'), 'Tools');
		expect({ syncNow: tools.includes('sync_now'), syncStatus: tools.includes('sync_status'), stdio: /stdio/.test(tools), synced: tools.includes('synced'), eta: tools.includes('next_sync_eta') })
			.toEqual({ syncNow: true, syncStatus: true, stdio: true, synced: true, eta: true });
	});

	test('doc-s6c headless README §Endpoints names the /status key `cycle`', () => {
		expect(section(read('headless'), 'Endpoints').includes('`cycle`')).toBe(true);
	});
});
