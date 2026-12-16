// CI-T-03's exemption for long-running Pi campaigns (docs/test-plans/SEARCH-1.md, "CI-T-03 ruling"; revised by docs/test-plans/CC-CHAR.md D4).
// Erasable TypeScript only: Node runs this file through built-in type stripping.
//
// CI-T-03 bounds every spec timeout by longSpecTimeoutMs, because a test and its CI retry must fit CI's global timeout
// (CI-T-04). A campaign that CI can never run does not need that bound, but it must never become a way round it. So an
// exemption is granted only to an exact (file, expression) pair listed here, and only while all of these hold (checked by
// CI-T-03a on the repo, and by CI-T-03b's negative controls on synthetic inputs):
//   E1 the expression occurs in the file exactly as listed (an edit to it, or any other timeout in the file, is checked
//      as usual);
//   E2 every test declared in the file carries the @pi-campaign tag, and the file declares at least one test;
//   E3 playwright.config.ts excludes @pi-campaign: locally by default, with CI set, and with CI set and every opt-in variable
//      at '1' (NOTESTEAD_CHARACTERISATION_TESTS, NOTESTEAD_NETWORK_TESTS, NOTESTEAD_PLUGIN_DRIFT, NOTESTEAD_FIREFOX: the most a
//      workflow can enable);
//   E4 nothing under .github/ and no package.json script can bypass that exclusion: no mention of the tag (pi-campaign), no
//      --grep-invert or grepInvert (which replace the config's exclusion), no `playwright test --config`/`-c` (another config),
//      and no CI variable set or unset (a YAML `CI:` key, `CI=`, `unset CI`, `env -u CI` would let the config treat the run as local).
// CC-CHAR D4: before, E2 required @characterisation and E4 forbade any mention of NOTESTEAD_CHARACTERISATION_TESTS, so the day
// the nightly ran characterisation tests every exemption fell. Now the nightly may run @characterisation tests (in a CI budget:
// longSpecTimeoutMs, CI-T-03/04), and only @pi-campaign specs, which CI can never select, may exceed it.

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
		reason: 'SEARCH-1 M2-AC37 campaign: 25 attempts of 1.5 to 2.6 min per run, capped at 65 to 90 min by the campaign grid; Pi only, never on CI (SEARCH-1 D9, Campaign grid, CI-T-03 ruling; CC-CHAR D3, D4)',
	},
];

export const findExemption = (file: string, expression: string, list: TimeoutExemption[] = timeoutExemptions): TimeoutExemption | undefined =>
	list.find(e => e.file === file && e.expression === expression);

// Every test declaration: `test(` or `test.only|skip|fixme|fail(` followed by a string title. Not `test.describe(`,
// `test.step(`, `test.use(`, `test.extend(` or `test.setTimeout(`.
const testDeclaration = /\btest(?:\.(?:only|skip|fixme|fail))?\(\s*(?:'(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*"|`(?:[^`\\]|\\.)*`)\s*,\s*/g;
// The options literal right after the title, when there is one, and its tag (a string or an array of strings).
const tagOption = /^\{[^{}]*?\btag:\s*(\[[^\]]*\]|'[^']*'|"[^"]*")/;

// The tag that marks a spec CI can never run (CC-CHAR D3).
export const piCampaignTag = '@pi-campaign';

export interface DeclaredTests { total: number; piCampaign: number }

export const declaredTests = (source: string): DeclaredTests => {
	let total = 0;
	let piCampaign = 0;
	for (const m of source.matchAll(testDeclaration)) {
		total++;
		const rest = source.slice((m.index ?? 0) + m[0].length);
		const tag = tagOption.exec(rest);
		if (tag && /['"]@pi-campaign['"]/.test(tag[1])) piCampaign++;
	}
	return { total, piCampaign };
};

// The text that would select @pi-campaign tests, replace the config's exclusion, load another config, or make the config
// treat a CI run as local, in a workflow or a script (E4). NOTESTEAD_CHARACTERISATION_TESTS is not in it: with CI set it never
// enables @pi-campaign (E3).
export const bypassPatterns: RegExp[] = [/pi-campaign/, /--grep-invert/, /grepInvert/, /playwright\s+test\b[^\n]*\s(?:--config\b|-c\s)/, /^\s*CI\s*:|(?:^|[\s;&|])(?:export\s+)?CI=|\bunset\s+CI\b|\s-u\s+CI\b/m];

export interface ExemptionInputs {
	exemption: TimeoutExemption;
	// The spec's source (undefined: the file does not exist).
	source: string | undefined;
	// The config's grepInvert as loaded without any opt-in variable, locally and with CI set, and with CI set and every
	// opt-in variable at '1' (E3).
	grepInvertLocal: unknown;
	grepInvertCi: unknown;
	grepInvertCiOptIn: unknown;
	// Every file under .github/ and the package.json scripts, as [label, text].
	ciTexts: [string, string][];
}

const excludes = (grepInvert: unknown): boolean => {
	const list = Array.isArray(grepInvert) ? grepInvert : [grepInvert];
	return list.some(r => r instanceof RegExp && r.test(piCampaignTag));
};

// The reasons the exemption does not hold; empty when it does.
export const exemptionProblems = (inputs: ExemptionInputs): string[] => {
	const { exemption: e, source } = inputs;
	const problems: string[] = [];
	if (source === undefined) return [`E1 ${e.file} does not exist`];
	if (!source.includes(`.setTimeout(${e.expression})`)) problems.push(`E1 ${e.file} no longer sets .setTimeout(${e.expression}); an edited timeout needs a new planner ruling`);
	const tests = declaredTests(source);
	if (tests.total === 0) problems.push(`E2 ${e.file} declares no test`);
	if (tests.piCampaign !== tests.total) problems.push(`E2 ${e.file}: ${tests.total - tests.piCampaign} of ${tests.total} tests are not tagged ${piCampaignTag}, so CI may run them with this timeout`);
	if (!excludes(inputs.grepInvertLocal)) problems.push(`E3 playwright.config.ts does not exclude ${piCampaignTag} by default (locally)`);
	if (!excludes(inputs.grepInvertCi)) problems.push(`E3 playwright.config.ts does not exclude ${piCampaignTag} by default (with CI set)`);
	if (!excludes(inputs.grepInvertCiOptIn)) problems.push(`E3 playwright.config.ts does not exclude ${piCampaignTag} with CI set and every opt-in variable at '1' (the nightly)`);
	for (const [label, text] of inputs.ciTexts) {
		for (const pattern of bypassPatterns) {
			const hit = pattern.exec(text);
			if (hit) problems.push(`E4 ${label} mentions ${hit[0].trim()}: CI may run ${piCampaignTag} tests, so ${e.file} needs a CI budget, not an exemption`);
		}
	}
	return problems;
};
