// The R-3 and AC4 gate of DNS-2 (docs/test-plans/DNS-2.md "Replan under ADR-0012", P3; ADR-0012 "R-3" and "AC4"). Pure functions:
// the verdict of each runner of a run and of the run. R-3 mode (a pre-check) needs all of: the AC1 block shows podman 5.x and
// aardvark-dns >= 1.14; 0 `lookup server` lines; 0 probe episodes of any scope over at least 10 000 compose-stack samples;
// no failed test. AC4 mode (the user's rule) is the AC4 scan rule plus qualification; episodes are listed and routed to the
// architect but never change the verdict. A runner missing from the inputs is NO-GO. Nothing here decides a flaky test.
import { scanAc4 } from './proxyDnsScan.ts';
import type { Ac4Report } from './proxyDnsScan.ts';

export const minSamples = 10_000;
export const minPodmanMajor = 5;
export const minAardvark: [number, number] = [1, 14];

export interface Ac1Block {
	present: boolean;
	podman: string | null;
	aardvark: string | null;
	netavark: string | null;
	// the fallback lines (`<command> exit <n>`) the block printed
	fallbacks: string[];
}

const withoutPrefix = (line: string): string => line.replace(/^\ufeff?\d{4}-\d\d-\d\dT[\d:.]+Z /, '');

export const parseAc1Block = (jobLog: string): Ac1Block => {
	const lines = jobLog.split('\n').map(withoutPrefix);
	const start = lines.findIndex(l => l.startsWith('### Runner DNS evidence'));
	const empty: Ac1Block = { present: false, podman: null, aardvark: null, netavark: null, fallbacks: [] };
	if (start < 0) return empty;
	let open = -1;
	let end = lines.length;
	for (let i = start + 1; i < lines.length; i++) {
		if (lines[i].trim() !== '```') continue;
		if (open < 0) open = i;
		else {
			end = i;
			break;
		}
	}
	const block = lines.slice(open < 0 ? start + 1 : open + 1, end);
	const dpkg = (name: string): string | null => {
		const hit = block.map(l => new RegExp(`^${name}\\t(\\S+)`).exec(l)?.[1]).find(v => v !== undefined);
		return hit ?? null;
	};
	const clientVersion = block.map(l => /^Version:\s+(\S+)/.exec(l)?.[1]).find(v => v !== undefined);
	const podmanDpkg = dpkg('podman');
	return {
		present: true,
		podman: clientVersion ?? (podmanDpkg ? podmanDpkg.replace(/[+~-].*$/, '') : null),
		aardvark: dpkg('aardvark-dns'),
		netavark: dpkg('netavark'),
		fallbacks: block.filter(l => /^.+ exit \d+$/.test(l.trim())).map(l => l.trim()),
	};
};

const numeric = (version: string): number[] => (/^(\d+)\.(\d+)/.exec(version)?.slice(1, 3) ?? []).map(Number);

export const qualify = (block: Ac1Block): { qualified: boolean; reasons: string[] } => {
	if (!block.present) return { qualified: false, reasons: ['AC1 block missing from the job log'] };
	const reasons: string[] = [];
	for (const fb of block.fallbacks.filter(f => /^(podman version|dpkg-query) exit/.test(f))) reasons.push(`AC1 fallback line: ${fb}`);
	if (!block.podman || !block.aardvark) reasons.push(`AC1 block incomplete (podman ${block.podman ?? '?'}, aardvark-dns ${block.aardvark ?? '?'})`);
	else {
		const [major] = numeric(block.podman);
		const [aMajor, aMinor] = numeric(block.aardvark);
		const ok = major >= minPodmanMajor && (aMajor > minAardvark[0] || (aMajor === minAardvark[0] && aMinor >= minAardvark[1]));
		if (!ok) reasons.push(`podman ${block.podman}, aardvark-dns ${block.aardvark} not qualified (need podman ${minPodmanMajor}.x and aardvark-dns >= ${minAardvark.join('.')})`);
	}
	return { qualified: reasons.length === 0, reasons };
};

// The flaky tests Playwright's list reporter prints after `N flaky`.
export const parseFlaky = (jobLog: string): string[] => {
	const lines = jobLog.split('\n').map(withoutPrefix);
	const at = lines.findIndex(l => /^\s+\d+ flaky\s*$/.test(l));
	if (at < 0) return [];
	const out: string[] = [];
	for (let i = at + 1; i < lines.length && /^\s{4}\S/.test(lines[i]); i++) out.push(lines[i].trim());
	return out;
};

export const jestFailures = (json: string): string[] => {
	const parsed = JSON.parse(json) as { numFailedTests?: number; testResults?: { assertionResults?: { status?: string; fullName?: string }[] }[] };
	const names = (parsed.testResults ?? []).flatMap(f => (f.assertionResults ?? []).filter(a => a.status === 'failed').map(a => a.fullName ?? 'a failed test'));
	const extra = Math.max(0, (parsed.numFailedTests ?? 0) - names.length);
	return [...names, ...Array.from({ length: extra }, () => 'a failed test (no name in the JSON)')];
};

export const junitFailures = (xml: string): string[] => xml.split('<testcase').slice(1)
	.map(chunk => chunk.slice(0, chunk.indexOf('</testcase>') < 0 ? chunk.length : chunk.indexOf('</testcase>')))
	.filter(chunk => /<(failure|error)\b/.test(chunk))
	.map(chunk => /name="([^"]*)"/.exec(chunk)?.[1] ?? 'a failed test');

export interface GateRunnerInput {
	runner: string;
	jobLog?: string;
	// compose-stack figures of the timeline report (RU-D6)
	timeline?: { samples: number; episodes: number };
	scan?: Ac4Report;
	jest?: string;
	junit?: string;
}

export interface RunnerVerdict {
	runner: string;
	verdict: 'GO' | 'NO-GO';
	qualified: boolean;
	reasons: string[];
	notes: string[];
	figures: { podman: string | null; aardvark: string | null; samples: number | null; episodes: number | null; lookupLines: number | null; failedTests: number };
}

export const evaluateRunner = (input: GateRunnerInput, mode: 'r3' | 'ac4'): RunnerVerdict => {
	const reasons: string[] = [];
	const notes: string[] = [];
	const block = parseAc1Block(input.jobLog ?? '');
	const q = qualify(block);
	reasons.push(...q.reasons);
	const plural = (n: number, word: string): string => `${n} ${word}${n === 1 ? '' : 's'}`;

	const scan = input.scan ?? scanAc4([]);
	if (!input.scan) reasons.push('no scan of the logs');
	const lookups = scan.lookups.length;
	if (lookups > 0) reasons.push(`${plural(lookups, 'lookup server line')} (${scan.lookups.map(l => (l.durationS === null ? 'no duration' : `${l.durationS} s`)).join(', ')})`);
	// the rest of the AC4 rule: the decision in AC4 mode, a note in R-3 mode
	const otherScan = scan.reasons.filter(r => !/lookup server/.test(r));
	if (mode === 'ac4') reasons.push(...otherScan);
	else if (otherScan.length > 0) notes.push(`AC4 scan rule, not an R-3 item: ${otherScan.join('; ')}`);

	const failed = [...(input.jest ? jestFailures(input.jest) : []), ...(input.junit ? junitFailures(input.junit) : [])];
	const episodes = input.timeline?.episodes ?? null;
	if (mode === 'r3') {
		if (!input.timeline) reasons.push('no timeline report of the compose stacks');
		else {
			if (input.timeline.samples < minSamples) reasons.push(`only ${input.timeline.samples} compose-stack samples (need ${minSamples})`);
			if (input.timeline.episodes > 0) reasons.push(`${plural(input.timeline.episodes, 'probe episode')} of any scope`);
		}
		if (failed.length > 0) reasons.push(`${plural(failed.length, 'failed test')}: ${failed.slice(0, 5).join('; ')}`);
	} else if (episodes !== null && episodes > 0) {
		notes.push(`route to the architect: ${plural(episodes, 'probe episode')} (they do not change the AC4 verdict)`);
	}
	for (const f of parseFlaky(input.jobLog ?? '')) notes.push(`flaky (listed for the planner, T4a): ${f}`);
	return {
		runner: input.runner,
		verdict: reasons.length === 0 ? 'GO' : 'NO-GO',
		qualified: q.qualified,
		reasons,
		notes,
		figures: { podman: block.podman, aardvark: block.aardvark, samples: input.timeline?.samples ?? null, episodes, lookupLines: input.scan ? lookups : null, failedTests: failed.length },
	};
};

export const evaluateRun = (verdicts: RunnerVerdict[], expected: string[]): { verdict: 'GO' | 'NO-GO'; reasons: string[]; runners: RunnerVerdict[] } => {
	const reasons: string[] = [];
	for (const runner of expected) {
		const v = verdicts.find(x => x.runner === runner);
		if (!v) reasons.push(`runner ${runner} missing from the inputs`);
		else if (v.verdict === 'NO-GO') reasons.push(`runner ${runner}: ${v.reasons.join('; ')}`);
	}
	return { verdict: reasons.length === 0 && expected.length > 0 ? 'GO' : 'NO-GO', reasons, runners: verdicts };
};
