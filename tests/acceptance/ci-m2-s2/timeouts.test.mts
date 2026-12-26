// CI run 39663284028, Diagnosis B and D (docs/test-plans/CI-M2-S2-x64-arm64.md Decisions B): no Playwright action was
// bounded, so a click on an element that never became actionable hung an arm64 test for 23 minutes, the 45-minute step
// limit killed Playwright before its reporters finished, and the upload gate (correctly) removed the unredacted output.
// These checks read the real config, the specs and e2e.yml, and tie the bounds together: every action and navigation
// has a timeout, every spec is bounded, a test plus its CI retry fits the run's global timeout, and the global timeout
// ends Playwright at least four minutes before the E2E step does.
// CI-T-01: playwright.config.ts uses the constants of tests/e2e/support/timeouts.ts. CI-T-02: the global timeout fits the
// step limit of e2e.yml (the gated `e2e` step, and the nightly's `e2e-characterisation` step, CC-CHAR D2). CI-T-03: no spec sets a timeout above longSpecTimeoutMs (a describe's, a `setTimeout`'s, and also a per-test
// `{ timeout }` option, review CI-M2-S2-r1 C4); the M2-S2 specs use it. Only an exact (file, expression) pair of a spec that CI never
// runs may exceed it (tests/acceptance/support/characterisationTimeouts.mts, conditions E1 to E4; CI-T-03a checks them on the repo,
// CI-T-03b shows each one withdraws the exemption; docs/test-plans/SEARCH-1.md, "CI-T-03 ruling", revised by docs/test-plans/CC-CHAR.md D4). CI-T-04: two
// attempts of the longest spec fit the global timeout.
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, it } from 'node:test';
import { pathToFileURL } from 'node:url';
import { parse } from 'yaml';
import { declaredTests, exemptionProblems, findExemption, timeoutExemptions } from '../support/characterisationTimeouts.mts';
import type { ExemptionInputs, TimeoutExemption } from '../support/characterisationTimeouts.mts';
import { repoRoot } from '../support/repo.mts';

const plan = 'docs/test-plans/CI-M2-S2-x64-arm64.md';
const e2eDir = join(repoRoot, 'tests', 'e2e');
const configPath = join(repoRoot, 'playwright.config.ts');
const e2eWorkflow = join(repoRoot, '.github', 'workflows', 'e2e.yml');
const marginMinutes = 4;

interface Timeouts { actionTimeoutMs: number; navigationTimeoutMs: number; ciGlobalTimeoutMs: number; longSpecTimeoutMs: number; headlessUpTimeoutMs: number }

// Loaded inside each test, so a missing module fails each of them with its own message.
const loadTimeouts = async (): Promise<Timeouts> => {
	const path = join(e2eDir, 'support', 'timeouts.ts');
	assert.ok(existsSync(path), `${plan} Decisions B: tests/e2e/support/timeouts.ts does not exist`);
	return (await import(pathToFileURL(path).href)) as Timeouts;
};

interface LoadedConfig { globalTimeout?: number; grepInvert?: unknown; use?: { actionTimeout?: number; navigationTimeout?: number } }

// The config as Playwright would see it, evaluated with CI set or not (it reads process.env when it is loaded), with every
// opt-in variable unset, whatever the shell running this suite has; or, with optIn, with each of them at '1': the most a
// workflow can enable (CI-T-03a, E3; CC-CHAR D4).
const optInVariables = ['NOTESTEAD_CHARACTERISATION_TESTS', 'NOTESTEAD_NETWORK_TESTS', 'NOTESTEAD_PLUGIN_DRIFT', 'NOTESTEAD_FIREFOX'];
const loadConfig = async (ci: boolean, optIn = false): Promise<LoadedConfig> => {
	const names = ['CI', ...optInVariables];
	const saved = new Map(names.map(n => [n, process.env[n]]));
	for (const n of names) delete process.env[n];
	if (ci) process.env.CI = '1';
	if (optIn) for (const n of optInVariables) process.env[n] = '1';
	try {
		const module = (await import(`${pathToFileURL(configPath).href}?ci=${ci}&optIn=${optIn}`)) as { default: LoadedConfig };
		return module.default;
	} finally {
		for (const [n, v] of saved) {
			if (v === undefined) delete process.env[n];
			else process.env[n] = v;
		}
	}
};

const specFiles = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap(e => {
	const path = join(dir, e.name);
	if (e.isDirectory()) return specFiles(path);
	return e.name.endsWith('.spec.ts') ? [path] : [];
});

// The timeout-minutes of each step of .github/workflows/e2e.yml with this id (the gated `e2e` step; the nightly's `e2e-characterisation`).
const stepMinutes = (id: string): number[] => {
	const doc = parse(readFileSync(e2eWorkflow, 'utf8')) as { jobs?: Record<string, { steps?: { id?: string; 'timeout-minutes'?: unknown }[] }> };
	const steps = Object.values(doc.jobs ?? {}).flatMap(j => j.steps ?? []).filter(s => s.id === id);
	return steps.map(s => {
		assert.equal(typeof s['timeout-minutes'], 'number', `the ${id} step has a numeric timeout-minutes`);
		return s['timeout-minutes'] as number;
	});
};
const e2eStepMinutes = (): number => {
	const minutes = stepMinutes('e2e');
	assert.equal(minutes.length, 1, 'e2e.yml has exactly one step with id: e2e');
	return minutes[0];
};

// A timeout expression in a spec: a number, `longSpecTimeoutMs`, or a product/sum of them.
// CI-T-05: the headlessService fixture's call. headlessUpTimeoutMs is the fourth argument, alone; an optional fifth argument (the
// options object, M4-S8) is one expression with no top-level comma and no call in it.
const upHeadlessCall = /upHeadless\(\s*stack\s*,\s*e2eeAccount\s*,\s*shortId\(testInfo\)\s*,\s*headlessUpTimeoutMs\s*(?:,\s*[^,()]+?\s*)?\)/;

const evaluate = (expression: string, file: string, longSpecTimeoutMs: number): number => {
	const text = expression.replace(/\blongSpecTimeoutMs\b/g, String(longSpecTimeoutMs)).replace(/_/g, '');
	assert.match(text, /^[0-9\s*+]+$/, `${file}: cannot evaluate the timeout expression "${expression}"`);
	return text.split('+').reduce((sum, term) => sum + term.split('*').reduce((product, factor) => product * Number(factor.trim()), 1), 0);
};

// The argument of each `.setTimeout(` call, up to its matching parenthesis (an argument may itself contain calls, SEARCH-1).
const setTimeoutArguments = (source: string): string[] => [...source.matchAll(/\.setTimeout\(/g)].map(m => {
	const start = (m.index ?? 0) + m[0].length;
	let depth = 1;
	let i = start;
	for (; i < source.length && depth > 0; i++) {
		if (source[i] === '(') depth++;
		else if (source[i] === ')') depth--;
	}
	return source.slice(start, i - 1).trim();
});

// The inputs of an exemption's conditions, read from the repo (CI-T-03, CI-T-03a).
const githubFiles = (dir: string): string[] => existsSync(dir) ? readdirSync(dir, { withFileTypes: true }).flatMap(e => e.isDirectory() ? githubFiles(join(dir, e.name)) : [join(dir, e.name)]) : [];
const exemptionInputs = async (exemption: TimeoutExemption): Promise<ExemptionInputs> => {
	const path = join(repoRoot, exemption.file);
	const scripts = (JSON.parse(readFileSync(join(repoRoot, 'package.json'), 'utf8')) as { scripts?: Record<string, string> }).scripts ?? {};
	return {
		exemption,
		source: existsSync(path) ? readFileSync(path, 'utf8') : undefined,
		grepInvertLocal: (await loadConfig(false)).grepInvert,
		grepInvertCi: (await loadConfig(true)).grepInvert,
		grepInvertCiOptIn: (await loadConfig(true, true)).grepInvert,
		ciTexts: [
			...githubFiles(join(repoRoot, '.github')).map((f): [string, string] => [relative(repoRoot, f), readFileSync(f, 'utf8')]),
			...Object.entries(scripts).map(([name, text]): [string, string] => [`package.json scripts.${name}`, text]),
		],
	};
};

// Every timeout a spec sets. A listed exemption whose conditions all hold is reported apart and not evaluated.
const specTimeouts = async (longSpecTimeoutMs: number): Promise<{ checked: { file: string; expression: string; ms: number }[]; exempt: { file: string; expression: string }[] }> => {
	const checked: { file: string; expression: string; ms: number }[] = [];
	const exempt: { file: string; expression: string }[] = [];
	for (const path of specFiles(e2eDir)) {
		const file = relative(repoRoot, path).split('\\').join('/');
		const source = readFileSync(path, 'utf8');
		assert.doesNotMatch(source, /\bslow\(\)/, `${file}: test.slow() would triple the timeout`);
		const expressions: string[] = [];
		for (const m of source.matchAll(/describe\.configure\(\{[^}]*?\btimeout:\s*([^,}]+?)\s*[,}]/g)) expressions.push(m[1]);
		expressions.push(...setTimeoutArguments(source));
		// A per-test options object after a string title. The title may contain commas, so the literal is matched.
		const titled = /\btest(?:\.\w+)?\(\s*(?:'(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*"|`(?:[^`\\]|\\.)*`)\s*,\s*\{([^}]*)\}/g;
		for (const m of source.matchAll(titled)) {
			const t = /\btimeout:\s*([^,}]+?)\s*(?:,|$)/.exec(m[1]);
			if (t) expressions.push(t[1]);
		}
		for (const expression of expressions) {
			const exemption = findExemption(file, expression);
			if (exemption && exemptionProblems(await exemptionInputs(exemption)).length === 0) exempt.push({ file, expression });
			else checked.push({ file, expression, ms: evaluate(expression, file, longSpecTimeoutMs) });
		}
	}
	return { checked, exempt };
};

describe('CI-M2-S2 bounded actions, specs and run (CI 39663284028 B, D)', () => {
	it('CI-T-01 playwright.config.ts bounds every action and navigation, and the CI run', async () => {
		const t = await loadTimeouts();
		const source = readFileSync(configPath, 'utf8');
		for (const name of ['actionTimeoutMs', 'navigationTimeoutMs', 'ciGlobalTimeoutMs']) {
			assert.match(source, new RegExp(`\\b${name}\\b`), `playwright.config.ts uses ${name} from tests/e2e/support/timeouts.ts`);
		}
		const local = await loadConfig(false);
		const ci = await loadConfig(true);
		assert.equal(local.use?.actionTimeout, t.actionTimeoutMs, 'use.actionTimeout is actionTimeoutMs (default 0 = none)');
		assert.equal(local.use?.navigationTimeout, t.navigationTimeoutMs, 'use.navigationTimeout is navigationTimeoutMs (default 0 = none)');
		assert.equal(ci.use?.actionTimeout, t.actionTimeoutMs, 'the same in CI');
		assert.equal(ci.globalTimeout, t.ciGlobalTimeoutMs, 'in CI the whole run is bounded');
		assert.ok(!local.globalTimeout, 'locally the run is not bounded by the CI limit');
		assert.ok(t.actionTimeoutMs > 0 && t.actionTimeoutMs <= 60_000, `an action fails within a minute (${t.actionTimeoutMs} ms)`);
		assert.ok(t.navigationTimeoutMs > 0 && t.navigationTimeoutMs <= 120_000, `a navigation fails within two minutes (${t.navigationTimeoutMs} ms)`);
	});

	it('CI-T-02 the CI global timeout ends Playwright at least four minutes before the E2E step (and the nightly characterisation step) does', async () => {
		const t = await loadTimeouts();
		const steps: [string, number][] = [['e2e', e2eStepMinutes()], ...stepMinutes('e2e-characterisation').map((m): [string, number] => ['e2e-characterisation', m])];
		for (const [id, minutes] of steps) {
			const limit = (minutes - marginMinutes) * 60_000;
			assert.ok(t.ciGlobalTimeoutMs <= limit, `${id}: ciGlobalTimeoutMs ${t.ciGlobalTimeoutMs / 60_000} min must be at most ${minutes - marginMinutes} min: the step has ${minutes} min and ${marginMinutes} min cover the reporters' onEnd/onExit and the upload gate (the global deadline also bounds globalTeardown; F-B1) (${plan} Budget; docs/test-plans/CC-CHAR.md D2)`);
		}
	});

	it('CI-T-03 no spec sets a timeout above longSpecTimeoutMs, and the three M2-S2 specs use it', async () => {
		const t = await loadTimeouts();
		const { checked: all } = await specTimeouts(t.longSpecTimeoutMs);
		for (const e of all) assert.ok(e.ms <= t.longSpecTimeoutMs, `${e.file}: timeout ${e.expression} = ${e.ms / 60_000} min is above longSpecTimeoutMs (${t.longSpecTimeoutMs / 60_000} min)`);
		for (const spec of ['notes.spec.ts', 'notebooks-tags.spec.ts', 'todos.spec.ts']) {
			const source = readFileSync(join(e2eDir, 'm2-s2', spec), 'utf8');
			assert.match(source, /describe\.configure\(\{ timeout: longSpecTimeoutMs \}\)/, `tests/e2e/m2-s2/${spec} sets test.describe.configure({ timeout: longSpecTimeoutMs })`);
		}
	});

	it('CI-T-03a every timeout exemption is used, and holds: exact expression, only @pi-campaign tests, excluded locally by default and always with CI set, never bypassed by a workflow', async () => {
		for (const e of timeoutExemptions) {
			const problems = exemptionProblems(await exemptionInputs(e));
			assert.deepEqual(problems, [], `${e.file}: the CI-T-03 exemption (${e.reason}) does not hold:\n${problems.join('\n')}`);
		}
		const t = await loadTimeouts();
		const { exempt } = await specTimeouts(t.longSpecTimeoutMs);
		for (const e of timeoutExemptions) {
			assert.ok(exempt.some(x => x.file === e.file && x.expression === e.expression), `${e.file}: the exemption for ${e.expression} is listed but CI-T-03 never met that timeout; remove it`);
		}
		assert.equal(exempt.length, timeoutExemptions.length, 'each listed exemption covers exactly one timeout');
	});

	// CI-T-03b: the negative controls of the exemption (docs/test-plans/SEARCH-1.md, "CI-T-03 ruling"; CC-CHAR D4). Synthetic inputs,
	// so each condition is shown to withdraw the exemption without editing the repo.
	it('CI-T-03b a Pi-campaign timeout exemption is withdrawn when any of its conditions fails (negative controls)', () => {
		const exemption: TimeoutExemption = { file: 'tests/e2e/x/long.spec.ts', expression: 'longMs()', reason: 'control' };
		const tagged = (title: string): string => `test('${title}, with a comma', { tag: ['@characterisation', '@pi-campaign', '@x'] }, run);`;
		const good = `const run = async () => { test.setTimeout(longMs()); };\ntest.describe('d', () => {\n${tagged('A')}\n${tagged('B')}\n});\n`;
		// The nightly's characterisation step (CC-CHAR D2) is allowed: it sets NOTESTEAD_CHARACTERISATION_TESTS and greps @characterisation.
		const nightly = "      - id: e2e-characterisation\n        env:\n          NOTESTEAD_CHARACTERISATION_TESTS: '1'\n        run: corepack yarn playwright test --grep @characterisation";
		const base: ExemptionInputs = { exemption, source: good, grepInvertLocal: /@network|@characterisation|@pi-campaign/, grepInvertCi: /@characterisation|@pi-campaign/, grepInvertCiOptIn: /@pi-campaign/, ciTexts: [['.github/workflows/e2e.yml', nightly], ['package.json scripts.test:contract', 'jest -c jest.contract.config.js'], ['.github/actions/setup/action.yml', '    description: >-\n      Node.js major for CI: 22 LTS']] };
		assert.deepEqual(exemptionProblems(base), [], 'the control case itself holds (the nightly characterisation step, a jest -c script and prose that says "for CI:" included)');
		assert.deepEqual(declaredTests(good), { total: 2, piCampaign: 2 });
		const cases: [string, Partial<ExemptionInputs>, RegExp][] = [
			['the spec is gone', { source: undefined }, /^E1 .* does not exist/],
			['the expression was edited', { source: good.replace('longMs()', 'longMs() * 2') }, /^E1 .* no longer sets/],
			['a CI-run test in the file (no tag)', { source: `${good}test('C', async () => {});\n` }, /^E2 .*1 of 3 tests are not tagged @pi-campaign/],
			['a nightly-run test in the file (@characterisation only)', { source: `${good}test('C', { tag: '@characterisation' }, run);\n` }, /^E2 .*1 of 3 tests are not tagged @pi-campaign/],
			['a CI-run test in the file (another tag)', { source: `${good}test('C', { tag: '@network' }, run);\n` }, /^E2 .*1 of 3 tests/],
			['a test.only without the tag', { source: `${good}test.only('C', run);\n` }, /^E2 .*1 of 3 tests/],
			['no test at all', { source: 'test.setTimeout(longMs());\n' }, /^E2 .* declares no test/],
			['the config runs Pi campaigns locally by default', { grepInvertLocal: /@network/ }, /^E3 .*\(locally\)/],
			['the config has no exclusion with CI set', { grepInvertCi: undefined }, /^E3 .*\(with CI set\)/],
			['the config runs Pi campaigns on CI once the opt-in variables are set', { grepInvertCiOptIn: /@network/ }, /^E3 .*every opt-in variable/],
			['a workflow selects the tag', { ciTexts: [['.github/workflows/nightly.yml', 'run: corepack yarn playwright test --grep @pi-campaign']] }, /^E4 \.github\/workflows\/nightly\.yml mentions pi-campaign/],
			['a workflow replaces the exclusion', { ciTexts: [['.github/workflows/e2e.yml', 'run: corepack yarn playwright test --grep-invert @network']] }, /^E4 .* mentions --grep-invert/],
			['a workflow loads another config', { ciTexts: [['.github/workflows/e2e.yml', 'run: corepack yarn playwright test --config campaign.config.ts']] }, /^E4 .* mentions .*--config/],
			['a workflow loads another config (-c)', { ciTexts: [['.github/workflows/e2e.yml', 'run: corepack yarn playwright test -c campaign.config.ts']] }, /^E4 .* mentions .*-c/],
			['a workflow clears CI', { ciTexts: [['.github/workflows/e2e.yml', "        env:\n          CI: ''\n        run: corepack yarn playwright test"]] }, /^E4 .* mentions CI:/],
			['a package.json script clears CI', { ciTexts: [['package.json scripts.e2e', 'CI= playwright test']] }, /^E4 package\.json .* mentions CI=/],
			['a workflow unsets CI', { ciTexts: [['.github/workflows/e2e.yml', 'run: env -u CI corepack yarn playwright test']] }, /^E4 .* mentions -u CI/],
			['a workflow unsets CI (unset)', { ciTexts: [['.github/workflows/e2e.yml', 'run: |\n  unset CI\n  corepack yarn playwright test']] }, /^E4 .* mentions unset CI/],
			['a package.json script replaces the exclusion', { ciTexts: [['package.json scripts.e2e', 'playwright test --grep-invert x']] }, /^E4 package\.json/],
		];
		for (const [name, change, expected] of cases) {
			const problems = exemptionProblems({ ...base, ...change });
			assert.ok(problems.some(p => expected.test(p)), `${name}: expected a problem matching ${expected}, got ${JSON.stringify(problems)}`);
		}
		// The exemption is an exact (file, expression) pair: the same expression elsewhere, or another expression in the
		// exempt file, is not exempt (CI-T-03 then evaluates it as usual and rejects it).
		const real = timeoutExemptions[0];
		assert.ok(findExemption(real.file, real.expression), 'the listed pair is found');
		assert.equal(findExemption('tests/e2e/m2-s3/search.spec.ts', real.expression), undefined, 'the same expression in another spec is not exempt');
		assert.equal(findExemption(real.file, '90 * 60_000'), undefined, 'another expression in the exempt spec is not exempt');
		assert.ok(evaluate('90 * 60_000', real.file, 25 * 60_000) > 25 * 60_000, 'an unlisted long number in the exempt spec is evaluated and is over the bound');
		assert.throws(() => evaluate("numbers('X', [1])[0] * 60_000", real.file, 25 * 60_000), /cannot evaluate/, 'an unlisted expression that cannot be evaluated still fails');
	});

	it('CI-T-04 a test and its CI retry fit inside the global timeout', async () => {
		const t = await loadTimeouts();
		assert.ok(2 * t.longSpecTimeoutMs < t.ciGlobalTimeoutMs, `2 x ${t.longSpecTimeoutMs / 60_000} min must stay below the ${t.ciGlobalTimeoutMs / 60_000} min global timeout`);
	});

	// CI run 39957733152 G: the per-test headless fixture waited as long as the test itself (10 min), so the test timeout
	// killed it during setup and no log was written. The fixture must give up first.
	it('CI-T-05 the headless fixture gives up at least two minutes before the test timeout, and passes its bound to upHeadless', async () => {
		const t = await loadTimeouts();
		assert.equal(typeof t.headlessUpTimeoutMs, 'number', `${plan} G: tests/e2e/support/timeouts.ts exports headlessUpTimeoutMs`);
		const config = readFileSync(configPath, 'utf8');
		const m = /\btimeout:\s*([0-9_ *]+?)\s*,/.exec(config);
		assert.ok(m, 'playwright.config.ts sets a top-level test timeout');
		const testTimeoutMs = m[1].replace(/_/g, '').split('*').reduce((p, f) => p * Number(f.trim()), 1);
		assert.ok(t.headlessUpTimeoutMs > 0 && t.headlessUpTimeoutMs <= testTimeoutMs - 2 * 60_000, `headlessUpTimeoutMs ${t.headlessUpTimeoutMs / 60_000} min must be at most ${(testTimeoutMs - 120_000) / 60_000} min (test timeout ${testTimeoutMs / 60_000} min minus 2)`);
		const fixtures = readFileSync(join(e2eDir, 'support', 'fixtures.ts'), 'utf8');
		assert.match(fixtures, upHeadlessCall, 'the headlessService fixture passes headlessUpTimeoutMs to upHeadless');
	});

	// M4-S8 (docs/test-plans/M4-S8.md D2): the guard's pattern allows upHeadless's optional fifth argument (the options object,
	// `{ mcp }`) and nothing else: headlessUpTimeoutMs must still be the fourth argument, alone.
	it('CI-T-05 NEG the guard\'s pattern refuses a call whose fourth argument is not headlessUpTimeoutMs alone', () => {
		const accepted = [
			'upHeadless(stack, e2eeAccount, shortId(testInfo), headlessUpTimeoutMs)',
			'upHeadless(stack, e2eeAccount, shortId(testInfo), headlessUpTimeoutMs, headlessMcp ? { mcp: headlessMcp } : {})',
			'upHeadless(\n\tstack,\n\te2eeAccount,\n\tshortId(testInfo),\n\theadlessUpTimeoutMs,\n\t{ mcp: headlessMcp }\n)',
		];
		const refused = [
			'upHeadless(stack, e2eeAccount, shortId(testInfo))',
			'upHeadless(stack, e2eeAccount, shortId(testInfo), 10 * 60_000)',
			'upHeadless(stack, e2eeAccount, shortId(testInfo), headlessUpTimeoutMs * 2)',
			'upHeadless(stack, e2eeAccount, shortId(testInfo), 10 * 60_000, headlessUpTimeoutMs)',
			'upHeadless(stack, e2eeAccount, shortId(testInfo), headlessUpTimeoutMs, {}, extra)',
			'upHeadless(stack, e2eeAccount, shortId(testInfo), headlessUpTimeoutMs, f(x))',
		];
		for (const call of accepted) assert.match(call, upHeadlessCall, `accepted: ${call}`);
		for (const call of refused) assert.doesNotMatch(call, upHeadlessCall, `refused: ${call}`);
	});
});
