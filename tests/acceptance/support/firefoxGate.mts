// Static checks for Firefox in .github/workflows/e2e.yml (docs/test-plans/M2-S7.md D6' and D10 to D12, M2-AC18-03; ADR-0007 A6).
// Firefox is a non-gating characterisation: the gated E2E steps run Chromium only, one `firefox-characterisation` step runs the Firefox
// smoke into its own results directory with continue-on-error, and a report step writes the record. Pure functions over a parsed
// workflow job, so the acceptance test can prove each rule on small inline workflows (positive and negative controls) before
// applying it to the real file, the way browserGate.mts does for Chromium. Findings start with the rule's name (F1 to F8).
import { isBrowserInstall, neutralisesSources, topLevelConjuncts } from './browserGate.mts';
import type { GateJob, GateStep } from './browserGate.mts';
import { nightlyCharacterisationId } from './nightlyCharacterisation.mts';

export const isFirefoxInstall = (s: GateStep): boolean => /\bplaywright\s+install\b[^\n]*\bfirefox\b/.test(s.run ?? '');
const isE2eStep = (s: GateStep): boolean => /\bplaywright\s+test\b/.test(s.run ?? '');
const isContractStep = (s: GateStep): boolean => /\btest:contract\b|jest\.contract\.config/.test(s.run ?? '');
const isGate = (s: GateStep): boolean => /\bnode\s+tests\/harness\/upload-gate\.ts\b/.test(s.run ?? '');
const projectsOf = (s: GateStep): string[] => [...(s.run ?? '').matchAll(/--project(?:=|\s+)(\S+)/g)].map(m => m[1]);
const runsFirefoxOnly = (s: GateStep): boolean => isE2eStep(s) && projectsOf(s).includes('firefox-smoke');

export const characterisationId = 'firefox-characterisation';
export const characterisationTool = 'node tests/harness/tools/firefox-characterisation.ts';
const where = (job: GateJob, s: GateStep): string => `${job.id} step ${s.index + 1} (${s.id ?? s.name ?? '?'})`;
const asConjunct = (id: string | undefined, outcome: string): RegExp => new RegExp(`^steps\\.${(id ?? '').replace(/-/g, '\\-')}\\.outcome\\s*==\\s*'${outcome}'$`);
const hasTerm = (s: GateStep, pattern: RegExp | string): boolean => {
	const terms = s.if === undefined ? undefined : topLevelConjuncts(s.if);
	return !!terms && terms.some(t => (typeof pattern === 'string' ? t === pattern : pattern.test(t)));
};

export const firefoxFindings = (jobs: GateJob[]): string[] => jobs.flatMap(job => {
	const e2eSteps = job.steps.filter(isE2eStep);
	if (e2eSteps.length === 0) return [];
	const out: string[] = [];
	const chromium = job.steps.find(isBrowserInstall);
	const installs = job.steps.filter(isFirefoxInstall);
	for (const s of job.steps) if (s.env.NOTESTEAD_CHROMIUM !== undefined) out.push(`F7: ${where(job, s)}: sets NOTESTEAD_CHROMIUM`);
	if (chromium && /\b(firefox|webkit)\b/.test(chromium.run ?? '')) out.push(`F1: ${where(job, chromium)}: the Chromium step must install Chromium only`);

	// F1: the install step
	if (installs.length !== 1) {
		out.push(`F1: ${job.id}: expected exactly one \`corepack yarn playwright install --with-deps firefox\` step, found ${installs.length}`);
		return out;
	}
	const install = installs[0];
	const run = install.run ?? '';
	if (!/\bcorepack\s+yarn\s+playwright\s+install\b/.test(run) || /\bnpx\b|@playwright\/test@|playwright@/.test(run)) out.push(`F1: ${where(job, install)}: must use the repo's pinned Playwright (corepack yarn playwright install)`);
	if (!/--with-deps\b/.test(run)) out.push(`F1: ${where(job, install)}: needs --with-deps (Firefox's system libraries)`);
	if (/\b(chromium|webkit)\b/.test(run)) out.push(`F1: ${where(job, install)}: must install Firefox only`);
	if (!install.id) out.push(`F1: ${where(job, install)}: needs an id, so later steps can require its outcome`);
	if (install.continueOnError || /\|\|\s*(true|:)\b/.test(run)) out.push(`F1: ${where(job, install)}: must fail visibly (no continue-on-error, no \`|| true\`)`);
	if (chromium && install.index < chromium.index) out.push(`F1: ${where(job, install)}: must come after the Chromium install`);
	const guard = job.steps.find(neutralisesSources);
	if (guard && install.index < guard.index) out.push(`F1: ${where(job, install)}: must come after the apt-source step (${where(job, guard)}): --with-deps runs apt-get update`);

	// F2: the gated E2E steps (every Playwright test step that does not run the Firefox project)
	const gated = e2eSteps.filter(s => !runsFirefoxOnly(s));
	if (gated.length === 0) out.push(`F2: ${job.id}: no gated E2E step (a \`playwright test\` step without --project firefox-smoke)`);
	for (const s of gated) {
		if (s.env.NOTESTEAD_FIREFOX !== '0') out.push(`F2: ${where(job, s)}: the gated E2E step must set NOTESTEAD_FIREFOX to '0' (found ${JSON.stringify(s.env.NOTESTEAD_FIREFOX ?? null)}): Firefox does not decide the job (ADR-0007 A6)`);
		const reason = (s.env.NOTESTEAD_FIREFOX_OFF_REASON ?? '').trim();
		if (reason === '' || !reason.includes('ADR-0007 A6')) out.push(`F2: ${where(job, s)}: NOTESTEAD_FIREFOX_OFF_REASON must be set and name ADR-0007 A6 (found ${JSON.stringify(reason)})`);
		if (install.id && (s.if ?? '').includes(`steps.${install.id}.`)) out.push(`F2: ${where(job, s)}: its if: must not depend on the Firefox install step`);
		if (s.continueOnError) out.push(`F2: ${where(job, s)}: the gated E2E step must not have continue-on-error`);
		// The nightly characterisation step writes its own directory (docs/test-plans/CC-CHAR.md D2; its value is rule C3 of nightlyCharacterisation.mts).
		if (s.env.NOTESTEAD_E2E_OUT !== undefined && s.id !== nightlyCharacterisationId) out.push(`F2: ${where(job, s)}: the gated E2E step must not set NOTESTEAD_E2E_OUT (it writes the default results directory)`);
	}

	// F3: the characterisation step
	const chars = job.steps.filter(s => s.id === characterisationId);
	if (chars.length !== 1) {
		out.push(`F3: ${job.id}: expected exactly one step with id ${characterisationId}, found ${chars.length}`);
	} else {
		const c = chars[0];
		if (!isE2eStep(c) || projectsOf(c).length !== 1 || projectsOf(c)[0] !== 'firefox-smoke') out.push(`F3: ${where(job, c)}: must run \`playwright test --project firefox-smoke\` and no other project (found ${JSON.stringify(c.run ?? null)})`);
		if (c.env.NOTESTEAD_FIREFOX !== '1') out.push(`F3: ${where(job, c)}: NOTESTEAD_FIREFOX must be '1'`);
		if (c.env.NOTESTEAD_E2E_OUT !== 'test-results/e2e-firefox') out.push(`F3: ${where(job, c)}: NOTESTEAD_E2E_OUT must be test-results/e2e-firefox (its own results directory)`);
		if (!c.continueOnError) out.push(`F3: ${where(job, c)}: must have continue-on-error: true (non-gating)`);
		if (!c.timeoutMinutes) out.push(`F3: ${where(job, c)}: needs a timeout-minutes`);
		const terms = c.if === undefined ? undefined : topLevelConjuncts(c.if);
		if (!terms) out.push(`F3: ${where(job, c)}: its if: needs top-level && terms (none under ||)`);
		else {
			const need: [string, RegExp | string][] = [['!cancelled()', '!cancelled()'], ['setup', asConjunct('setup', 'success')], ['bundle-check', asConjunct('bundle-check', 'success')], ['podman', asConjunct('podman', 'success')], [`${install.id ?? 'firefox'} (the install)`, asConjunct(install.id, 'success')]];
			for (const [what, pattern] of need) if (!hasTerm(c, pattern)) out.push(`F3: ${where(job, c)}: its if: lacks the top-level && term for ${what}`);
		}
		// F4: order
		const lastGated = Math.max(...gated.map(s => s.index), -1);
		const gate = job.steps.find(isGate);
		if (c.index < lastGated) out.push(`F4: ${where(job, c)}: must come after every gated E2E step`);
		if (!gate) out.push(`F4: ${job.id}: no upload gate step (node tests/harness/upload-gate.ts)`);
		else if (c.index > gate.index) out.push(`F4: ${where(job, c)}: must come before the upload gate`);
	}

	// F5: only the characterisation step may continue on error among the test steps
	for (const s of job.steps.filter(x => (isE2eStep(x) || isContractStep(x)) && x.continueOnError && x.id !== characterisationId)) out.push(`F5: ${where(job, s)}: a test step with continue-on-error (only ${characterisationId} may)`);

	// F6: the report step
	const reports = job.steps.filter(s => (s.run ?? '').includes(characterisationTool));
	const gateStep = job.steps.find(isGate);
	const upload = job.steps.find(s => (s.uses ?? '').startsWith('actions/upload-artifact'));
	if (reports.length !== 1) out.push(`F6: ${job.id}: expected exactly one step that runs \`${characterisationTool}\`, found ${reports.length}`);
	else {
		const r = reports[0];
		const text = [r.run ?? '', ...Object.values(r.env)].join('\n');
		const terms = r.if === undefined ? undefined : topLevelConjuncts(r.if);
		if (!terms || terms.length !== 1 || terms[0] !== 'always()') out.push(`F6: ${where(job, r)}: its if: must be always() (found ${JSON.stringify(r.if ?? null)})`);
		if (!r.continueOnError) out.push(`F6: ${where(job, r)}: must have continue-on-error: true (a report step never blocks)`);
		if (gateStep && r.index < gateStep.index) out.push(`F6: ${where(job, r)}: must come after the upload gate`);
		if (upload && r.index > upload.index) out.push(`F6: ${where(job, r)}: must come before the upload step, so the record is in the artifact`);
		if (!upload) out.push(`F6: ${job.id}: no upload-artifact step`);
		for (const need of [`steps.${install.id}.outcome`, `steps.${characterisationId}.outcome`, 'matrix.runner']) if (!text.includes(need)) out.push(`F6: ${where(job, r)}: its command or env must carry ${need}`);
		// RU-19: GitHub sets RUNNER_* and GITHUB_* itself and overrides a step's value of that name (the record said "GitHub Actions 1000001044").
		const runnerArg = /--runner\s+("?)(\$\{\{\s*env\.(\w+)\s*\}\}|\$\{?(\w+)\}?)\1/.exec(r.run ?? '');
		const source = runnerArg?.[3] ?? runnerArg?.[4];
		if (source && /^(RUNNER_|GITHUB_)/.test(source)) out.push(`F6: ${where(job, r)}: --runner takes its value from ${source}, a name GitHub sets itself and overrides; pass the matrix label under another name (for example NOTESTEAD_RUNNER: \${{ matrix.runner }})`);
		if (!/--out\s+test-results\/e2e\/firefox-characterisation\.json\b/.test(r.run ?? '')) out.push(`F6: ${where(job, r)}: must write --out test-results/e2e/firefox-characterisation.json`);
		if (!/>>\s*"?\$GITHUB_STEP_SUMMARY"?/.test(r.run ?? '')) out.push(`F6: ${where(job, r)}: must append its Markdown to $GITHUB_STEP_SUMMARY`);
	}

	// F8 (RU-20): the job's timeout covers its test steps' ceilings plus 20 minutes for setup and the report steps; a job cut by its timeout
	// skips the always() upload and loses the evidence.
	const ceilingSteps = job.steps.filter(x => isContractStep(x) || isE2eStep(x));
	const ceilings = ceilingSteps.map(x => ({ step: x, minutes: Number(x.timeoutMinutes) }));
	for (const c of ceilings) if (!Number.isFinite(c.minutes) || c.minutes <= 0) out.push(`F8: ${where(job, c.step)}: needs a numeric timeout-minutes (found ${JSON.stringify(c.step.timeoutMinutes ?? null)})`);
	const jobMinutes = Number(job.timeoutMinutes);
	if (!Number.isFinite(jobMinutes) || jobMinutes <= 0) out.push(`F8: ${job.id}: needs a numeric job timeout-minutes (found ${JSON.stringify(job.timeoutMinutes ?? null)})`);
	else if (ceilings.every(c => Number.isFinite(c.minutes) && c.minutes > 0)) {
		const sum = ceilings.reduce((n, c) => n + c.minutes, 0);
		if (jobMinutes < sum + 20) out.push(`F8: ${job.id}: timeout-minutes ${jobMinutes} is below the step ceilings ${ceilings.map(c => c.minutes).join(' + ')} = ${sum} plus 20 = ${sum + 20}`);
	}

	// F7: the contract step
	for (const s of job.steps.filter(isContractStep)) {
		if (install.id && (s.if ?? '').includes(`steps.${install.id}.`)) out.push(`F7: ${where(job, s)}: the contract layer does not depend on Firefox`);
		for (const name of ['NOTESTEAD_FIREFOX', 'NST_SELFTEST_OUT']) if (s.env[name] !== undefined) out.push(`F7: ${where(job, s)}: the contract step must not set ${name}`);
	}
	return out;
});
