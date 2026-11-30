// The R-3 and AC4 gate of DNS-2 (docs/test-plans/DNS-2.md "Replan under ADR-0012", P3), read-only:
//   node tests/harness/tools/dns2-gate.ts --mode r3|ac4 [--expect <runner>,<runner>] [--out <file>]
//        --job-log <runner>=<file> ... <artifact dir>...
// The artifact dirs are the unzipped `test-results-e2e-<runner>` folders of a run (the runner comes from that name); the job logs give
// the AC1 block and the flaky list. Per runner it evaluates tests/support/dns2Gate.ts over the AC1 block, the AC4 scan of the web and
// device logs, the timeline of the compose stacks (RU-D6) and the Jest JSON and JUnit results, and prints one JSON verdict with every
// reason. The expected runners are those with a job log or an artifact dir, plus --expect. Exit 0 GO, 3 NO-GO, 1 unreadable input,
// 2 usage. It prints counts, versions, durations and paths, never a log line.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { evaluateRun, evaluateRunner } from '../../support/dns2Gate.ts';
import type { GateRunnerInput } from '../../support/dns2Gate.ts';
import { buildReport, runnerOfPath } from '../../support/dnsTimeline.ts';
import { collectTimelineInputs, walkFiles } from '../../support/dnsTimelineInputs.ts';
import { logKindOf, scanAc4 } from '../../support/proxyDnsScan.ts';
import type { Ac4File } from '../../support/proxyDnsScan.ts';

const usage = 'usage: dns2-gate.ts --mode r3|ac4 [--expect a,b] [--out file] --job-log <runner>=<file>... <artifact dir>...\n';
const args = process.argv.slice(2);
const take = (flag: string): string[] => {
	const values: string[] = [];
	for (let i = args.indexOf(flag); i >= 0; i = args.indexOf(flag)) {
		if (i + 1 >= args.length) {
			process.stderr.write(usage);
			process.exit(2);
		}
		values.push(args.splice(i, 2)[1]);
	}
	return values;
};
const mode = take('--mode')[0];
const jobLogArgs = take('--job-log');
const expectArg = take('--expect')[0];
const out = take('--out')[0];
const dirs = args;
if ((mode !== 'r3' && mode !== 'ac4') || dirs.length === 0 || dirs.some(d => d.startsWith('-')) || jobLogArgs.some(a => !a.includes('='))) {
	process.stderr.write(usage);
	process.exit(2);
}

try {
	const jobLogs = new Map<string, string>();
	for (const a of jobLogArgs) jobLogs.set(a.slice(0, a.indexOf('=')), readFileSync(a.slice(a.indexOf('=') + 1), 'utf8'));
	const files = dirs.flatMap(d => [...walkFiles(d)]);
	const runners = new Set<string>([...jobLogs.keys(), ...(expectArg ? expectArg.split(',') : []), ...files.map(f => runnerOfPath(f)).filter(r => r !== 'local')]);
	const report = buildReport(collectTimelineInputs(dirs)).runners;
	const verdicts = [...runners].sort().map(runner => {
		const mine = files.filter(f => runnerOfPath(f) === runner);
		const scanFiles: Ac4File[] = mine.filter(f => logKindOf(f) !== undefined).map(path => ({ path, text: readFileSync(path, 'utf8') }));
		const jest = mine.find(f => f.endsWith('/jest-results.json'));
		const junit = mine.find(f => f.endsWith('/junit.xml'));
		const compose = report[runner]?.stacks;
		const input: GateRunnerInput = {
			runner,
			...(jobLogs.has(runner) ? { jobLog: jobLogs.get(runner) } : {}),
			...(compose ? { timeline: { samples: compose.reduce((a, s) => a + s.samples, 0), episodes: compose.reduce((a, s) => a + s.episodes.length, 0) } } : {}),
			...(mine.length > 0 ? { scan: scanAc4(scanFiles) } : {}),
			...(jest ? { jest: readFileSync(jest, 'utf8') } : {}),
			...(junit ? { junit: readFileSync(junit, 'utf8') } : {}),
		};
		return evaluateRunner(input, mode);
	});
	const run = evaluateRun(verdicts, [...runners]);
	const text = `${JSON.stringify({ mode, ...run }, null, 2)}\n`;
	if (out) {
		mkdirSync(dirname(out), { recursive: true });
		writeFileSync(out, text);
	}
	process.stdout.write(text);
	process.exit(run.verdict === 'GO' ? 0 : 3);
} catch (error) {
	process.stderr.write(`dns2-gate: cannot read the input: ${(error as Error).message}\n`);
	process.exit(1);
}
