// CI-T-03's exemption for long-running characterisation specs (docs/test-plans/SEARCH-1.md, "CI-T-03 ruling").
// Erasable TypeScript only: Node runs this file through built-in type stripping.
//
// CI-T-03 bounds every spec timeout by longSpecTimeoutMs, because a test and its CI retry must fit CI's global timeout
// (CI-T-04). A characterisation campaign that CI never runs does not need that bound, but it must never become a way
// round it. So an exemption is granted only to an exact (file, expression) pair listed here, and only while all of
// these hold (checked by CI-T-03a on the repo, and by CI-T-03b's negative controls on synthetic inputs):
//   E1 the expression occurs in the file exactly as listed (an edit to it, or any other timeout in the file, is checked
//      as usual);
//   E2 every test declared in the file carries the @characterisation tag, and the file declares at least one test;
//   E3 playwright.config.ts excludes @characterisation by default (grepInvert matches it with
//      NOTESTEAD_CHARACTERISATION_TESTS unset, locally and with CI set);
//   E4 nothing under .github/ and no package.json script enables characterisation tests or overrides the exclusion
//      (NOTESTEAD_CHARACTERISATION_TESTS, --grep-invert, grepInvert).
// If CI ever runs these specs (SEARCH-1 Asks A5), E4 fails and the planner must give them a CI budget instead.

export interface TimeoutExemption {
	// Repo-relative path of the spec, with forward slashes.
	file: string;
	// The timeout expression exactly as CI-T-03 extracts it (the text inside `.setTimeout( … )`).
	expression: string;
	// Why the spec needs more than longSpecTimeoutMs, and where the planner decided it.
	reason: string;
}

export const timeoutExemptions: TimeoutExemption[] = [
	{
		file: 'tests/e2e/search-1/search-index-overlap.spec.ts',
		expression: "numbers('S1_37_TEST_TIMEOUT_MIN', [cells.length * 4 + 10])[0] * 60_000",
		reason: 'SEARCH-1 M2-AC37 campaign: 25 attempts of 1.5 to 2.6 min per run, capped at 65 to 90 min by the campaign grid; Pi only, never on CI (SEARCH-1 D9, Campaign grid, CI-T-03 ruling)',
	},
];

export const findExemption = (file: string, expression: string, list: TimeoutExemption[] = timeoutExemptions): TimeoutExemption | undefined =>
	list.find(e => e.file === file && e.expression === expression);

// Every test declaration: `test(` or `test.only|skip|fixme|fail(` followed by a string title. Not `test.describe(`,
// `test.step(`, `test.use(`, `test.extend(` or `test.setTimeout(`.
const testDeclaration = /\btest(?:\.(?:only|skip|fixme|fail))?\(\s*(?:'(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*"|`(?:[^`\\]|\\.)*`)\s*,\s*/g;
// The options literal right after the title, when there is one, and its tag (a string or an array of strings).
const tagOption = /^\{[^{}]*?\btag:\s*(\[[^\]]*\]|'[^']*'|"[^"]*")/;

export interface DeclaredTests { total: number; characterisation: number }

export const declaredTests = (source: string): DeclaredTests => {
	let total = 0;
	let characterisation = 0;
	for (const m of source.matchAll(testDeclaration)) {
		total++;
		const rest = source.slice((m.index ?? 0) + m[0].length);
		const tag = tagOption.exec(rest);
		if (tag && /['"]@characterisation['"]/.test(tag[1])) characterisation++;
	}
	return { total, characterisation };
};

// The text that would enable characterisation tests, or replace the config's exclusion, in a workflow or a script.
export const enablingPattern = /NOTESTEAD_CHARACTERISATION_TESTS|--grep-invert|grepInvert/;

export interface ExemptionInputs {
	exemption: TimeoutExemption;
	// The spec's source (undefined: the file does not exist).
	source: string | undefined;
	// The config's grepInvert as loaded without NOTESTEAD_CHARACTERISATION_TESTS, locally and with CI set.
	grepInvertLocal: unknown;
	grepInvertCi: unknown;
	// Every file under .github/ and the package.json scripts, as [label, text].
	ciTexts: [string, string][];
}

const excludes = (grepInvert: unknown): boolean => {
	const list = Array.isArray(grepInvert) ? grepInvert : [grepInvert];
	return list.some(r => r instanceof RegExp && r.test('@characterisation'));
};

// The reasons the exemption does not hold; empty when it does.
export const exemptionProblems = (inputs: ExemptionInputs): string[] => {
	const { exemption: e, source } = inputs;
	const problems: string[] = [];
	if (source === undefined) return [`E1 ${e.file} does not exist`];
	if (!source.includes(`.setTimeout(${e.expression})`)) problems.push(`E1 ${e.file} no longer sets .setTimeout(${e.expression}); an edited timeout needs a new planner ruling`);
	const tests = declaredTests(source);
	if (tests.total === 0) problems.push(`E2 ${e.file} declares no test`);
	if (tests.characterisation !== tests.total) problems.push(`E2 ${e.file}: ${tests.total - tests.characterisation} of ${tests.total} tests are not tagged @characterisation, so CI would run them with this timeout`);
	if (!excludes(inputs.grepInvertLocal)) problems.push('E3 playwright.config.ts does not exclude @characterisation by default (locally)');
	if (!excludes(inputs.grepInvertCi)) problems.push('E3 playwright.config.ts does not exclude @characterisation by default (with CI set)');
	for (const [label, text] of inputs.ciTexts) {
		const hit = enablingPattern.exec(text);
		if (hit) problems.push(`E4 ${label} mentions ${hit[0]}: CI may run characterisation tests, so ${e.file} needs a CI budget, not an exemption`);
	}
	return problems;
};
