// SEARCH-1 M2-AC35 (docs/test-plans/SEARCH-1.md D8, WO-T): the tally of the search-index timelines that M2-AC6 records in every e2e run.
//   node tests/harness/tools/search-timeline-tally.ts [--runner <name>] [--out <json>] <dir or timeline file>...
// It reads every `search-index-timeline.json` under the given paths (the runner comes from the `test-results-e2e-<runner>` folder name, or
// --runner) and prints a table per runner x verdict x pass/fail, D8's two counts (the story's literal rule: a pass with overlap; the applied
// rule: a failure with no-overlap) and the headless-cycle lengths of the overlap attempts. It prints counts and durations only, never a line.
import { mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { walkFiles } from '../../support/dnsTimelineInputs.ts';

interface TimelineFile { verdict: string; passed: boolean | null; headlessCycleMs: number | null }

export interface Cell { pass: number; fail: number; unknown?: number }
export interface Tally {
	cells: Record<string, Record<string, Cell>>;
	literalPassWithOverlap: number;
	failWithNoOverlap: number;
	headlessCyclesOfOverlap: Record<string, number[]>;
	table: string;
}

export const runnerOfFile = (path: string, fallback = 'unknown'): string => /test-results-e2e-([^/]+)/.exec(path)?.[1] ?? fallback;

export const tallyTimelines = (files: string[], options: { runner?: string } = {}): Tally => {
	const cells: Tally['cells'] = {};
	const cycles: Tally['headlessCyclesOfOverlap'] = {};
	let literal = 0;
	let failNo = 0;
	for (const file of files) {
		const t = JSON.parse(readFileSync(file, 'utf8')) as TimelineFile;
		const runner = runnerOfFile(file, options.runner);
		const cell = ((cells[runner] ??= {})[t.verdict] ??= { pass: 0, fail: 0 });
		if (t.passed === true) cell.pass++;
		else if (t.passed === false) cell.fail++;
		else cell.unknown = (cell.unknown ?? 0) + 1;
		if (t.verdict === 'overlap' && t.passed === true) literal++;
		if (t.verdict === 'no-overlap' && t.passed === false) failNo++;
		if (t.verdict === 'overlap' && t.headlessCycleMs !== null) (cycles[runner] ??= []).push(t.headlessCycleMs);
	}
	const rows = ['runner | verdict | pass | fail | unknown'];
	for (const runner of Object.keys(cells).sort()) {
		for (const verdict of Object.keys(cells[runner]).sort()) {
			const c = cells[runner][verdict];
			rows.push(`${runner} | ${verdict} | ${c.pass} | ${c.fail} | ${c.unknown ?? 0}`);
		}
	}
	rows.push(`pass with overlap (story rule): ${literal}`);
	rows.push(`fail with no-overlap (applied rule): ${failNo}`);
	for (const runner of Object.keys(cycles).sort()) rows.push(`headless cycle ms of overlap attempts, ${runner}: ${cycles[runner].join(', ')}`);
	return { cells, literalPassWithOverlap: literal, failWithNoOverlap: failNo, headlessCyclesOfOverlap: cycles, table: `${rows.join('\n')}\n` };
};

const main = (): void => {
	const args = process.argv.slice(2);
	const take = (flag: string): string | undefined => {
		const i = args.indexOf(flag);
		if (i < 0) return undefined;
		const value = args[i + 1];
		args.splice(i, 2);
		return value;
	};
	const runner = take('--runner');
	const out = take('--out');
	if (args.length === 0 || args.some(a => a.startsWith('-'))) {
		process.stderr.write('usage: search-timeline-tally.ts [--runner name] [--out file] <dir or timeline file>...\n');
		process.exit(2);
	}
	const files = args.flatMap(p => (statSync(p).isDirectory() ? [...walkFiles(p)].filter(f => f.endsWith('/search-index-timeline.json')) : [p]));
	const tally = tallyTimelines(files, runner ? { runner } : {});
	process.stdout.write(`${files.length} timeline(s)\n${tally.table}`);
	if (out) {
		mkdirSync(dirname(out), { recursive: true });
		writeFileSync(out, `${JSON.stringify({ files: files.length, ...tally }, null, 2)}\n`);
	}
};

if (/search-timeline-tally\.ts$/.test(process.argv[1] ?? '')) main();
