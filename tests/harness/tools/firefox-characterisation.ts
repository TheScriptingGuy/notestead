// The record of the non-gating Firefox characterisation (docs/test-plans/M2-S7.md D11, ADR-0007 A6, M2-AC18-07):
//   node tests/harness/tools/firefox-characterisation.ts --runner <r> --install <outcome> --step <outcome> \
//     --junit test-results/e2e-firefox/junit.xml --browsers test-results/e2e-firefox/browsers.json \
//     --out test-results/e2e/firefox-characterisation.json
// Writes the JSON record to --out, prints the Markdown block (for $GITHUB_STEP_SUMMARY) on stdout and exits 0 in every outcome,
// except 1 when an input path exists and cannot be read. `characterise` and `markdown` are pure. The first error lines come from the
// JUnit the upload gate has inspected; query strings are removed and a line is cut to 300 characters. Nothing else of the run goes in.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

export const testIds = ['M2-AC18-01', 'M2-AC18-02'] as const;
export const flagLine = 'Firefox passes: review L11 and M2-AC18';

export interface CharacteriseInputs {
	runner: string;
	runId: string;
	// the outcomes of steps.firefox (the install) and steps.firefox-characterisation
	install: string;
	step: string;
	// the text of the characterisation run's junit.xml and browsers.json, when they exist
	junit?: string;
	browsers?: string;
}

export interface CharacterisedTest { id: string; status: 'passed' | 'failed' | 'skipped' | 'missing'; firstError: string | null }

export interface CharacterisationRecord {
	schema: 1;
	runner: string;
	runId: string;
	install: string;
	step: string;
	result: 'passed' | 'failed' | 'not-run';
	reason: string | null;
	firefox: string | null;
	tests: CharacterisedTest[];
	flag: string | null;
}

const maxLine = 300;

const cleanLine = (line: string): string => line.replace(/\?[^\s"')\]]*/g, '').trim().slice(0, maxLine);

const decode = (text: string): string => text.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');

// The first line of a failure that names an error (`TimeoutError: …`), else its first non-empty line.
const firstErrorLine = (body: string): string => {
	const lines = decode(body.replace(/<!\[CDATA\[/g, '').replace(/\]\]>/g, '')).split('\n').map(l => l.trim()).filter(l => l !== '');
	return cleanLine(lines.find(l => /^(?:\w+)?Error\b|\bError:/.test(l)) ?? lines[0] ?? '');
};

const testsFromJunit = (junit: string): CharacterisedTest[] => {
	const cases = [...junit.matchAll(/<testcase\b([^>]*?)(?:\/>|>([\s\S]*?)<\/testcase>)/g)];
	return testIds.map((id): CharacterisedTest => {
		const hit = cases.find(c => decode(/\bname="([^"]*)"/.exec(c[1])?.[1] ?? '').includes(id));
		if (!hit) return { id, status: 'missing', firstError: null };
		const inner = hit[2] ?? '';
		const failure = /<(failure|error)\b[^>]*?(?:\/>|>([\s\S]*?)<\/\1>)/.exec(inner);
		if (failure) return { id, status: 'failed', firstError: firstErrorLine(failure[2] ?? '') };
		if (/<skipped\b/.test(inner)) return { id, status: 'skipped', firstError: null };
		return { id, status: 'passed', firstError: null };
	});
};

const versionOf = (browsers: string | undefined): string | null => {
	if (browsers === undefined) return null;
	try {
		const firefox = (JSON.parse(browsers) as { firefox?: { version?: string | null; line?: string } }).firefox;
		if (typeof firefox?.version === 'string') return firefox.version;
		return /^Firefox: on \(([^)]+)\)/.exec(firefox?.line ?? '')?.[1] ?? null;
	} catch {
		return null;
	}
};

export const characterise = (inputs: CharacteriseInputs): CharacterisationRecord => {
	const tests = inputs.junit === undefined ? testIds.map((id): CharacterisedTest => ({ id, status: 'missing', firstError: null })) : testsFromJunit(inputs.junit);
	const record = (result: CharacterisationRecord['result'], reason: string | null): CharacterisationRecord => ({
		schema: 1, runner: inputs.runner, runId: inputs.runId, install: inputs.install, step: inputs.step, result, reason,
		firefox: versionOf(inputs.browsers), tests, flag: result === 'passed' ? flagLine : null,
	});
	if (inputs.install !== 'success') return record('not-run', `the Firefox install step did not succeed (${inputs.install})`);
	if (inputs.step === 'skipped' || inputs.step === 'cancelled') return record('not-run', `the characterisation step was ${inputs.step}`);
	if (inputs.junit === undefined) return record('not-run', 'the characterisation run left no junit.xml');
	const missing = tests.filter(t => t.status === 'missing').map(t => t.id);
	if (missing.length > 0) return record('not-run', `the junit.xml has no result for ${missing.join(', ')}`);
	const skipped = tests.filter(t => t.status === 'skipped').map(t => t.id);
	if (skipped.length > 0) return record('not-run', `${skipped.join(', ')} was skipped`);
	return record(tests.some(t => t.status === 'failed') ? 'failed' : 'passed', null);
};

export const markdown = (r: CharacterisationRecord): string => [
	`### Firefox characterisation, runner ${r.runner}`,
	'',
	`Result: **${r.result}**${r.reason ? ` (${r.reason})` : ''}. Firefox ${r.firefox ?? 'version unknown'}. Install: ${r.install}; step: ${r.step}. Non-gating (ADR-0007 A6).`,
	'',
	'| Test | Status | First error |',
	'|---|---|---|',
	...r.tests.map(t => `| ${t.id} | ${t.status} | ${(t.firstError ?? '').replace(/\|/g, '\\|')} |`),
	...(r.flag ? ['', `**${r.flag}**`] : []),
	'',
].join('\n');

const main = (): void => {
	const args = process.argv.slice(2);
	const arg = (name: string): string | undefined => {
		const i = args.indexOf(`--${name}`);
		return i >= 0 ? args[i + 1] : undefined;
	};
	const read = (path: string | undefined): string | undefined => {
		if (path === undefined || !existsSync(path)) return undefined;
		try {
			return readFileSync(path, 'utf8');
		} catch (error) {
			process.stderr.write(`firefox-characterisation: cannot read ${path}: ${(error as Error).message}\n`);
			process.exit(1);
		}
	};
	const record = characterise({
		runner: arg('runner') ?? process.env.NOTESTEAD_RUNNER ?? 'local',
		runId: process.env.GITHUB_RUN_ID ?? 'local',
		install: arg('install') ?? 'unknown',
		step: arg('step') ?? 'unknown',
		junit: read(arg('junit')),
		browsers: read(arg('browsers')),
	});
	const out = arg('out');
	if (out) {
		mkdirSync(dirname(out), { recursive: true });
		writeFileSync(out, `${JSON.stringify(record, null, 2)}\n`);
	}
	process.stdout.write(markdown(record));
};

// Run as a tool, not when a test imports the pure functions.
if (/firefox-characterisation\.ts$/.test(process.argv[1] ?? '')) main();
