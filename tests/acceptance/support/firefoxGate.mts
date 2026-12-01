// Static checks for Firefox in .github/workflows/e2e.yml (docs/test-plans/M2-S7.md D5 and D6, M2-AC18-03). Pure functions over a
// parsed workflow job, so the acceptance test can prove each rule on small inline workflows (positive and negative controls)
// before applying it to the real file, the way browserGate.mts does for Chromium.
import { isBrowserInstall, neutralisesSources, topLevelConjuncts } from './browserGate.mts';
import type { GateJob, GateStep } from './browserGate.mts';

export const isFirefoxInstall = (s: GateStep): boolean => /\bplaywright\s+install\b[^\n]*\bfirefox\b/.test(s.run ?? '');
const isE2eStep = (s: GateStep): boolean => /\bplaywright\s+test\b/.test(s.run ?? '');
const isContractStep = (s: GateStep): boolean => /\btest:contract\b|jest\.contract\.config/.test(s.run ?? '');

const where = (job: GateJob, s: GateStep): string => `${job.id} step ${s.index + 1} (${s.id ?? s.name ?? '?'})`;

// What a value of NOTESTEAD_FIREFOX can be: a literal, or an expression that names the literals it can yield ('1' and/or '0').
const canYield = (value: string, literal: '0' | '1'): boolean => (value.includes('${{') ? new RegExp(`'${literal}'`).test(value) : value.trim() === literal);

export const firefoxFindings = (jobs: GateJob[]): string[] => jobs.flatMap(job => {
	const e2eSteps = job.steps.filter(isE2eStep);
	if (e2eSteps.length === 0) return [];
	const out: string[] = [];
	const chromium = job.steps.find(isBrowserInstall);
	const installs = job.steps.filter(isFirefoxInstall);
	for (const s of job.steps) if (s.env.NOTESTEAD_CHROMIUM !== undefined) out.push(`${where(job, s)}: sets NOTESTEAD_CHROMIUM`);
	if (chromium && /\b(firefox|webkit)\b/.test(chromium.run ?? '')) out.push(`${where(job, chromium)}: the Chromium step must install Chromium only`);
	if (installs.length !== 1) {
		out.push(`${job.id}: expected exactly one \`corepack yarn playwright install --with-deps firefox\` step, found ${installs.length}`);
		return out;
	}
	const install = installs[0];
	const run = install.run ?? '';
	if (!/\bcorepack\s+yarn\s+playwright\s+install\b/.test(run) || /\bnpx\b|@playwright\/test@|playwright@/.test(run)) out.push(`${where(job, install)}: must use the repo's pinned Playwright (corepack yarn playwright install)`);
	if (!/--with-deps\b/.test(run)) out.push(`${where(job, install)}: needs --with-deps (Firefox's system libraries)`);
	if (/\b(chromium|webkit)\b/.test(run)) out.push(`${where(job, install)}: must install Firefox only`);
	if (!install.id) out.push(`${where(job, install)}: needs an id, so the E2E step can require its outcome`);
	if (install.continueOnError || /\|\|\s*(true|:)\b/.test(run)) out.push(`${where(job, install)}: must fail visibly (no continue-on-error, no \`|| true\`)`);
	if (chromium && install.index < chromium.index) out.push(`${where(job, install)}: must come after the Chromium install`);
	const guard = job.steps.find(neutralisesSources);
	if (guard && install.index < guard.index) out.push(`${where(job, install)}: must come after the apt-source step (${where(job, guard)}): --with-deps runs apt-get update`);
	for (const s of job.steps.filter(isContractStep)) {
		if (install.id && (s.if ?? '').includes(`steps.${install.id}.`)) out.push(`${where(job, s)}: the contract layer does not depend on Firefox`);
	}
	for (const e2e of e2eSteps) {
		const value = e2e.env.NOTESTEAD_FIREFOX;
		if (value === undefined || value.trim() === '') {
			out.push(`${where(job, e2e)}: must set NOTESTEAD_FIREFOX ('1', or '0' together with NOTESTEAD_FIREFOX_OFF_REASON)`);
			continue;
		}
		const one = canYield(value, '1');
		const zero = canYield(value, '0');
		if (!one && !zero) out.push(`${where(job, e2e)}: NOTESTEAD_FIREFOX is ${JSON.stringify(value)}, not '1' or '0'`);
		if (zero && (e2e.env.NOTESTEAD_FIREFOX_OFF_REASON ?? '').trim() === '') out.push(`${where(job, e2e)}: NOTESTEAD_FIREFOX can be '0' but NOTESTEAD_FIREFOX_OFF_REASON is not set (an off browser needs a recorded reason)`);
		if (one) {
			const terms = e2e.if === undefined ? undefined : topLevelConjuncts(e2e.if);
			const required = install.id ? new RegExp(`^steps\\.${install.id.replace(/-/g, '\\-')}\\.outcome\\s*==\\s*'success'$`) : undefined;
			if (!terms || !required || !terms.some(t => required.test(t))) {
				out.push(`${where(job, e2e)}: NOTESTEAD_FIREFOX can be '1' but its if: does not require steps.${install.id ?? '<id>'}.outcome == 'success' as a top-level && term (if: ${e2e.if ?? '(none)'})`);
			}
		}
	}
	return out;
});
