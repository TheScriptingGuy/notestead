// Static checks for the nightly characterisation step of .github/workflows/e2e.yml (docs/test-plans/CC-CHAR.md D1 to D5, rules C1 to C7).
// Erasable TypeScript only: Node runs this file through built-in type stripping.
//
// User decision 2026-12-16: the @characterisation specs run in the scheduled nightly. They run in their own step, never in the gated
// `e2e` step, so the gated run keeps its 60-minute budget and stays the same run on every event (D2):
//   C1 each job with the gated `e2e` step has exactly one step with id `e2e-characterisation`, which runs exactly
//      `corepack yarn playwright test --grep @characterisation` (one command, no other argument);
//   C2 its if: has the top-level && terms github.event_name == 'schedule', !cancelled(), and the success of setup, bundle-check, podman
//      and browser (the gated step's preconditions; it does not depend on the gated step's outcome);
//   C3 its env: NOTESTEAD_CHARACTERISATION_TESTS '1', NOTESTEAD_E2E_OUT test-results/e2e-characterisation (its own results directory),
//      and the gated step's NOTESTEAD_WEB_ARTIFACT;
//   C4 no continue-on-error: a failure turns the nightly red (H-SWU-01 asserts user-facing invariants, FL1-C01 its controls; D5);
//   C5 it comes after the gated `e2e` step and before the upload gate;
//   C6 it has a numeric timeout-minutes (CI-T-02 bounds it against ciGlobalTimeoutMs);
//   C7 nothing else in the workflow sets NOTESTEAD_CHARACTERISATION_TESTS to anything but '0' (workflow env, job env, any other step),
//      so the gated run never picks the characterisation specs up (the shape of d40a8f8 is rejected).
// The Firefox rules (firefoxGate.mts F2) and the job budget (F8) apply to the step as to any gated Playwright step.
import { parse } from 'yaml';
import { topLevelConjuncts } from './browserGate.mts';
import type { GateJob, GateStep } from './browserGate.mts';

export const nightlyCharacterisationId = 'e2e-characterisation';
export const nightlyCharacterisationOut = 'test-results/e2e-characterisation';
export const nightlyCharacterisationRun = 'corepack yarn playwright test --grep @characterisation';
const variable = 'NOTESTEAD_CHARACTERISATION_TESTS';

// The step's Playwright arguments are exactly the characterisation selection (also used by M1-S8-E02's narrowing rule).
export const isNightlyCharacterisation = (id: string | undefined, args: string[]): boolean =>
	id === nightlyCharacterisationId && args.length === 2 && args[0] === '--grep' && args[1] === '@characterisation';

const isE2eStep = (s: GateStep): boolean => /\bplaywright\s+test\b/.test(s.run ?? '');
const isGate = (s: GateStep): boolean => /\bnode\s+tests\/harness\/upload-gate\.ts\b/.test(s.run ?? '');
const where = (job: GateJob, s: GateStep): string => `${job.id} step ${s.index + 1} (${s.id ?? s.name ?? '?'})`;
const commands = (run: string | undefined): string[] => (run ?? '').replace(/\\\n\s*/g, ' ').split('\n').map(l => l.trim()).filter(l => l !== '' && !l.startsWith('#'));
const success = (id: string): RegExp => new RegExp(`^steps\\.${id.replace(/-/g, '\\-')}\\.outcome\\s*==\\s*'success'$`);
const schedule = /^github\.event_name\s*==\s*'schedule'$/;

type Dict = Record<string, unknown>;
const isDict = (v: unknown): v is Dict => v !== null && typeof v === 'object' && !Array.isArray(v);

// C7 at the workflow and job level (GateJob carries only the steps' env).
export const outerEnvFindings = (yamlText: string): string[] => {
	const doc = parse(yamlText) as Dict;
	const out: string[] = [];
	const check = (env: unknown, label: string): void => {
		if (isDict(env) && env[variable] !== undefined && String(env[variable]) !== '0') out.push(`C7: ${label} sets ${variable} (${JSON.stringify(env[variable])}): only the ${nightlyCharacterisationId} step may enable it`);
	};
	check(doc.env, 'the workflow env');
	for (const [id, job] of Object.entries(isDict(doc.jobs) ? doc.jobs : {})) if (isDict(job)) check(job.env, `job ${id} env`);
	return out;
};

export const nightlyFindings = (jobs: GateJob[]): string[] => jobs.flatMap(job => {
	const gated = job.steps.filter(s => s.id === 'e2e');
	if (gated.length === 0) return [];
	const out: string[] = [];
	const e2e = gated[0];
	// C7: no other step enables the variable
	for (const s of job.steps) {
		if (s.id === nightlyCharacterisationId) continue;
		const value = s.env[variable];
		if (value !== undefined && value !== '0') out.push(`C7: ${where(job, s)} sets ${variable} to ${JSON.stringify(value)}: only the ${nightlyCharacterisationId} step may enable it (the gated run stays the same run on every event)`);
	}
	// C1: the step and its command
	const steps = job.steps.filter(s => s.id === nightlyCharacterisationId);
	if (steps.length !== 1) {
		out.push(`C1: ${job.id}: expected exactly one step with id ${nightlyCharacterisationId}, found ${steps.length}`);
		return out;
	}
	const c = steps[0];
	const cmds = commands(c.run);
	if (cmds.length !== 1 || cmds[0].replace(/\s+/g, ' ') !== nightlyCharacterisationRun) out.push(`C1: ${where(job, c)}: must run exactly \`${nightlyCharacterisationRun}\` (found ${JSON.stringify(c.run ?? null)})`);
	// C2: when it runs
	const terms = c.if === undefined ? undefined : topLevelConjuncts(c.if);
	if (!terms) out.push(`C2: ${where(job, c)}: its if: needs top-level && terms (none under ||)`);
	else {
		const need: [string, RegExp | string][] = [['github.event_name == \'schedule\'', schedule], ['!cancelled()', '!cancelled()'], ...['setup', 'bundle-check', 'podman', 'browser'].map((id): [string, RegExp] => [id, success(id)])];
		for (const [what, pattern] of need) if (!terms.some(t => (typeof pattern === 'string' ? t === pattern : pattern.test(t)))) out.push(`C2: ${where(job, c)}: its if: lacks the top-level && term for ${what}`);
		if (terms.some(t => /steps\.e2e\.outcome/.test(t))) out.push(`C2: ${where(job, c)}: its if: must not depend on the gated e2e step's outcome`);
	}
	// C3: env
	if (c.env[variable] !== '1') out.push(`C3: ${where(job, c)}: ${variable} must be '1' (found ${JSON.stringify(c.env[variable] ?? null)})`);
	if (c.env.NOTESTEAD_E2E_OUT !== nightlyCharacterisationOut) out.push(`C3: ${where(job, c)}: NOTESTEAD_E2E_OUT must be ${nightlyCharacterisationOut} (its own results directory)`);
	if ((c.env.NOTESTEAD_WEB_ARTIFACT ?? '') === '' || c.env.NOTESTEAD_WEB_ARTIFACT !== e2e.env.NOTESTEAD_WEB_ARTIFACT) out.push(`C3: ${where(job, c)}: NOTESTEAD_WEB_ARTIFACT must be the gated step's (${JSON.stringify(e2e.env.NOTESTEAD_WEB_ARTIFACT ?? null)})`);
	// C4
	if (c.continueOnError) out.push(`C4: ${where(job, c)}: must not have continue-on-error (a failure turns the nightly red, CC-CHAR D5)`);
	// C5: order
	const gate = job.steps.find(isGate);
	const lastE2e = Math.max(...job.steps.filter(s => isE2eStep(s) && s.id === 'e2e').map(s => s.index));
	if (c.index < lastE2e) out.push(`C5: ${where(job, c)}: must come after the gated e2e step`);
	if (!gate) out.push(`C5: ${job.id}: no upload gate step (node tests/harness/upload-gate.ts)`);
	else if (c.index > gate.index) out.push(`C5: ${where(job, c)}: must come before the upload gate`);
	// C6
	const minutes = Number(c.timeoutMinutes);
	if (!Number.isFinite(minutes) || minutes <= 0) out.push(`C6: ${where(job, c)}: needs a numeric timeout-minutes (found ${JSON.stringify(c.timeoutMinutes ?? null)})`);
	return out;
});
