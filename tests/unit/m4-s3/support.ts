// Unit harness for M4-S3 (docs/test-plans/M4-S3.md §Seams). The seams are loaded at run time, so a missing one is one clear "Missing seam"
// failure and the sources type-check before the code exists:
//   T1 packages/mcp/src/due.ts exports parseDue(due: unknown, timeZone: string): number (epoch ms; throws on a value it refuses);
//   T2 createMcpServer's config takes timezone?: string (tests/unit/m4-s2/support.ts passes it through as S2Options.timezone);
//   T3 packages/headless loadConfig returns mcpTimezone: string (MCP_TIMEZONE);
//   T4 packages/mcp stdioConfig's loadStdioConfig returns timezone: string (NOTESTEAD_TIMEZONE).
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { findRepoRoot } from '../../support/repoRoot.ts';

export const repo = findRepoRoot();

export type ParseDue = (due: unknown, timeZone: string) => number;
export const duePath = join(repo, 'packages', 'mcp', 'src', 'due.ts');

export const loadParseDue = async (): Promise<ParseDue> => {
	if (!existsSync(duePath)) throw new Error('Missing seam (docs/test-plans/M4-S3.md §Seams T1): packages/mcp/src/due.ts does not exist');
	const mod = await import(duePath) as { parseDue?: unknown };
	if (typeof mod.parseDue !== 'function') throw new Error('Missing seam (M4-S3 §Seams T1): packages/mcp/src/due.ts exports no parseDue(due, timeZone): number');
	return mod.parseDue as ParseDue;
};

// One parse, as a value the table can compare: the epoch ms, or 'refused' when parseDue threw.
export const outcome = (parse: ParseDue, due: unknown, zone: string): number | 'refused' | string => {
	try {
		const v = parse(due, zone);
		return typeof v === 'number' ? v : `not a number: ${JSON.stringify(v)}`;
	} catch {
		return 'refused';
	}
};
