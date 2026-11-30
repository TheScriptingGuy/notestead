// DNS-2 static guards under ADR-0012 (docs/test-plans/DNS-2.md "Replan under ADR-0012", rows dns2-g1 to g3). Pure functions
// over file text, and the NEG cases (a copy of a valid snapshot with one edit each). Erasable TypeScript only.
//   g1  deploy/web/Caddyfile: the proxy keeps `dial_timeout 10s` and no lb_try_* / lb_retries anywhere (ADR-0012 §4, the bound stays)
//   g2  e2e.yml: the `test` job runs on exactly [ubuntu-26.04, ubuntu-26.04-arm], `bundle` on ubuntu-24.04; ci.yml and
//       web-bundle.yml start no container (ADR-0012 §1)
//   g3  package.json and yarn.lock: @playwright/test pinned exactly to 1.61.1 and playwright, playwright-core resolved to it
import { join } from 'node:path';
import { parse } from 'yaml';
import { fixturesDir } from './repo.mts';

export interface GuardViolation {
	rule: string;
	line: number;
	text: string;
}

export const describeGuard = (violations: GuardViolation[]): string => violations.map(v => `[${v.rule}] line ${v.line}: ${v.text}`).join('\n');

// ---- g1 ----

// The block `{ … }` that starts at the first `{` at or after `from`, by brace counting (comments stripped first).
const block = (text: string, from: number): { start: number; end: number } | undefined => {
	const open = text.indexOf('{', from);
	if (open < 0) return undefined;
	let depth = 0;
	for (let i = open; i < text.length; i++) {
		if (text[i] === '{') depth++;
		else if (text[i] === '}' && --depth === 0) return { start: open, end: i };
	}
	return undefined;
};

// comment lines out, and Caddy placeholders (`{$ENV}`, `{client_ip}`) neutralised so that their braces are not read as blocks
const stripComments = (text: string): string => text.split('\n').map(l => (l.trim().startsWith('#') ? '' : l.replace(/\{\$?[\w.>-]+\}/g, 'PLACEHOLDER'))).join('\n');

export const requiredDialTimeout = '10s';

export const checkCaddyfileBounds = (caddyfile: string): GuardViolation[] => {
	const violations: GuardViolation[] = [];
	const text = stripComments(caddyfile);
	const lines = text.split('\n');
	lines.forEach((l, i) => {
		if (/^\s*(lb_try_duration|lb_try_interval|lb_retries)\b/.test(l)) violations.push({ rule: 'lb-directive', line: i + 1, text: l.trim() });
	});
	const snippetAt = text.indexOf('(joplin_server_proxy)');
	const snippet = snippetAt >= 0 ? block(text, snippetAt) : undefined;
	const proxyAt = snippet ? text.indexOf('reverse_proxy', snippet.start) : -1;
	const proxy = snippet && proxyAt >= 0 && proxyAt < snippet.end ? block(text, proxyAt) : undefined;
	if (!snippet || !proxy) {
		violations.push({ rule: 'dial-timeout', line: 0, text: 'the (joplin_server_proxy) snippet has no reverse_proxy block' });
		return violations;
	}
	const inside = text.slice(proxy.start, proxy.end);
	const transport = /transport\s+http\s*\{/.exec(inside);
	const transportBlock = transport ? block(inside, transport.index) : undefined;
	const dial = transportBlock ? /^\s*dial_timeout\s+(\S+)\s*$/m.exec(inside.slice(transportBlock.start, transportBlock.end)) : undefined;
	if (!dial) violations.push({ rule: 'dial-timeout', line: 0, text: 'the reverse_proxy transport http block has no dial_timeout' });
	else if (dial[1] !== requiredDialTimeout) violations.push({ rule: 'dial-timeout', line: text.slice(0, text.indexOf(dial[0], proxy.start)).split('\n').length, text: `dial_timeout ${dial[1]}, not ${requiredDialTimeout}` });
	return violations;
};

// ---- g2 ----

export const testRunners = ['ubuntu-26.04', 'ubuntu-26.04-arm'];
export const bundleRunner = 'ubuntu-24.04';

type Dict = Record<string, unknown>;
const isDict = (v: unknown): v is Dict => v !== null && typeof v === 'object' && !Array.isArray(v);

const jobsOf = (text: string): Dict => {
	const doc = parse(text) as unknown;
	return isDict(doc) && isDict(doc.jobs) ? doc.jobs : {};
};

export const checkTestMatrix = (e2e: string, others: { name: string; text: string }[] = []): GuardViolation[] => {
	const violations: GuardViolation[] = [];
	const jobs = jobsOf(e2e);
	const test = jobs.test;
	if (!isDict(test)) violations.push({ rule: 'matrix', line: 0, text: 'e2e.yml has no job `test`' });
	else {
		if (test['runs-on'] !== '${{ matrix.runner }}') violations.push({ rule: 'runs-on', line: 0, text: `job test has runs-on ${JSON.stringify(test['runs-on'])}, not the matrix` });
		const strategy = isDict(test.strategy) ? test.strategy : {};
		const matrix = isDict(strategy.matrix) ? strategy.matrix : {};
		const runner = Array.isArray(matrix.runner) ? matrix.runner.map(String) : [];
		const extraKeys = Object.keys(matrix).filter(k => k !== 'runner');
		if (JSON.stringify(runner) !== JSON.stringify(testRunners) || extraKeys.length > 0) {
			violations.push({ rule: 'matrix', line: 0, text: `the test matrix is ${JSON.stringify(runner)}${extraKeys.length > 0 ? ` plus ${extraKeys.join(', ')}` : ''}, not exactly ${JSON.stringify(testRunners)}` });
		}
	}
	const bundle = jobs.bundle;
	if (!isDict(bundle) || bundle['runs-on'] !== bundleRunner) violations.push({ rule: 'bundle-runner', line: 0, text: `job bundle must run on ${bundleRunner}, it runs on ${isDict(bundle) ? JSON.stringify(bundle['runs-on']) : 'nothing'}` });
	for (const other of others) {
		for (const [id, job] of Object.entries(jobsOf(other.text))) {
			const steps = isDict(job) && Array.isArray(job.steps) ? job.steps.filter(isDict) : [];
			for (const step of steps) {
				const text = `${typeof step.run === 'string' ? step.run : ''} ${typeof step.uses === 'string' ? step.uses : ''}`;
				if (/\bpodman\b/.test(text)) violations.push({ rule: 'container-outside-e2e', line: 0, text: `${other.name} job ${id} starts a container (podman)` });
			}
		}
	}
	return violations;
};

// ---- g3 ----

export const playwrightPin = '1.61.1';
const playwrightPackages = ['@playwright/test', 'playwright', 'playwright-core'];

export const checkPlaywrightPin = (packageJson: string, yarnLock: string): GuardViolation[] => {
	const violations: GuardViolation[] = [];
	const pkg = JSON.parse(packageJson) as { devDependencies?: Record<string, string>; dependencies?: Record<string, string> };
	const range = pkg.devDependencies?.['@playwright/test'] ?? pkg.dependencies?.['@playwright/test'];
	if (range !== playwrightPin) violations.push({ rule: 'pin-range', line: 0, text: `@playwright/test is ${JSON.stringify(range)}, not exactly ${playwrightPin}` });
	const resolved: Record<string, string[]> = {};
	let current: string[] | undefined;
	yarnLock.split('\n').forEach((l, i) => {
		if (/^\S.*:$/.test(l) && !l.startsWith('#')) {
			const names = [...l.matchAll(/"?(@[^@"\s/]+\/[^@"\s]+|[^@"\s,]+)@npm:/g)].map(m => m[1]);
			current = names.filter(n => playwrightPackages.includes(n));
			for (const n of current) resolved[n] ??= [];
			return;
		}
		const version = /^\s+version:\s*(\S+)\s*$/.exec(l);
		if (version && current && current.length > 0) {
			for (const n of current) {
				resolved[n].push(version[1]);
				if (version[1] !== playwrightPin) violations.push({ rule: 'lock-version', line: i + 1, text: `${n} resolves to ${version[1]}, not ${playwrightPin}` });
			}
			current = undefined;
		}
	});
	for (const n of playwrightPackages) if (!resolved[n] || resolved[n].length === 0) violations.push({ rule: 'lock-version', line: 0, text: `${n} has no entry in yarn.lock` });
	return violations;
};

// ---- the NEG cases (one edit each, on a valid snapshot) ----

export const guardFixtures = join(fixturesDir, 'dns-2', 'guards');
export type Edit = [from: string, to: string];

export interface GuardCase {
	guard: 'g1' | 'g2' | 'g3';
	// the committed file under tests/fixtures/dns-2/guards/<guard>/ and the valid snapshot it derives from
	file: string;
	base: string;
	edits: Edit[];
	rule: string;
	needle: string;
	why: string;
}

export const applyGuardEdits = (text: string, edits: Edit[]): string => {
	let out = text;
	for (const [from, to] of edits) {
		const at = out.indexOf(from);
		if (at < 0 || out.indexOf(from, at + 1) >= 0) throw new Error(`edit source must occur exactly once: ${JSON.stringify(from.slice(0, 80))}`);
		out = out.slice(0, at) + to + out.slice(at + from.length);
	}
	return out;
};

export const guardCases: GuardCase[] = [
	{ guard: 'g1', file: 'n01-lb-try-duration.Caddyfile.fixture', base: 'Caddyfile.fixture', edits: [['\t\tflush_interval -1\n', '\t\tflush_interval -1\n\t\tlb_try_duration 20s\n']], rule: 'lb-directive', needle: 'lb_try_duration 20s', why: 'a retry window would stretch the 502 past the bound' },
	{ guard: 'g1', file: 'n02-dial-timeout-15s.Caddyfile.fixture', base: 'Caddyfile.fixture', edits: [['\t\t\tdial_timeout 10s\n', '\t\t\tdial_timeout 15s\n']], rule: 'dial-timeout', needle: 'dial_timeout 15s', why: 'the dial timeout is 10 s, not the 15 s cap' },
	{ guard: 'g1', file: 'n03-lb-retries.Caddyfile.fixture', base: 'Caddyfile.fixture', edits: [['\t\tflush_interval -1\n', '\t\tflush_interval -1\n\t\tlb_retries 2\n']], rule: 'lb-directive', needle: 'lb_retries 2', why: 'a proxy retry is a product mitigation ADR-0012 rejected' },
	{ guard: 'g2', file: 'n01-matrix-24.04-left.yml.fixture', base: 'e2e.yml.fixture', edits: [['runner: [ubuntu-26.04, ubuntu-26.04-arm]', 'runner: [ubuntu-26.04, ubuntu-24.04-arm]']], rule: 'matrix', needle: 'ubuntu-24.04-arm', why: 'a 24.04 entry left in the test matrix' },
	{ guard: 'g2', file: 'n02-matrix-third-runner.yml.fixture', base: 'e2e.yml.fixture', edits: [['runner: [ubuntu-26.04, ubuntu-26.04-arm]', 'runner: [ubuntu-26.04, ubuntu-26.04-arm, ubuntu-24.04]']], rule: 'matrix', needle: 'ubuntu-24.04', why: 'a third runner in the matrix' },
	{ guard: 'g2', file: 'n03-bundle-on-26.04.yml.fixture', base: 'e2e.yml.fixture', edits: [['    runs-on: ubuntu-24.04\n    timeout-minutes: 120\n', '    runs-on: ubuntu-26.04\n    timeout-minutes: 120\n']], rule: 'bundle-runner', needle: 'job bundle', why: 'the bundle build moved to 26.04' },
	{ guard: 'g3', file: 'n01-range.package.json.fixture', base: 'package.json.fixture', edits: [['"@playwright/test": "1.61.1"', '"@playwright/test": "^1.61.1"']], rule: 'pin-range', needle: '^1.61.1', why: 'a range is not an exact pin' },
	{ guard: 'g3', file: 'n02-lock-1.59.1.yarn.lock.fixture', base: 'yarn.lock.fixture', edits: [['"playwright-core@npm:1.61.1":\n  version: 1.61.1', '"playwright-core@npm:1.61.1":\n  version: 1.59.1']], rule: 'lock-version', needle: 'playwright-core resolves to 1.59.1', why: 'a lockfile entry left at 1.59.1' },
];
