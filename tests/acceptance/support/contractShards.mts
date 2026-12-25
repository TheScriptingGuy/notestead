// Static checks for the sharded contract layer (docs/test-plans/M4-CI1.md §Seams W1–W7). Pure functions over a workflow's YAML
// text, so the acceptance test proves each rule on small inline workflows (positive and negative controls) before applying it to
// .github/workflows/e2e.yml, as the CI-BG and DNS-2 guards do.
import { parse } from 'yaml';

type Dict = Record<string, unknown>;
const isDict = (v: unknown): v is Dict => v !== null && typeof v === 'object' && !Array.isArray(v);
const str = (v: unknown): string | undefined => (typeof v === 'string' ? v : typeof v === 'number' || typeof v === 'boolean' ? String(v) : undefined);

export const runners = ['ubuntu-26.04', 'ubuntu-26.04-arm'];

interface Step { index: number; id?: string; run: string; uses?: string; if?: string; continueOnError: boolean; timeoutMinutes?: number; with: Dict }
interface Job { id: string; matrix: Dict; steps: Step[] }

const jobs = (yamlText: string): Job[] => {
	const doc = parse(yamlText) as Dict;
	return Object.entries(isDict(doc.jobs) ? doc.jobs : {}).filter(([, j]) => isDict(j)).map(([id, j]) => {
		const job = j as Dict;
		const strategy = isDict(job.strategy) ? job.strategy : {};
		return {
			id,
			matrix: isDict(strategy.matrix) ? strategy.matrix : {},
			steps: (Array.isArray(job.steps) ? job.steps as unknown[] : []).filter(isDict).map((s, index) => ({
				index,
				id: str(s.id),
				run: str(s.run) ?? '',
				uses: str(s.uses),
				if: str(s.if),
				continueOnError: s['continue-on-error'] === true || s['continue-on-error'] === 'true',
				timeoutMinutes: typeof s['timeout-minutes'] === 'number' ? s['timeout-minutes'] : undefined,
				with: isDict(s.with) ? s.with : {},
			})),
		};
	});
};

const list = (v: unknown): string[] => (Array.isArray(v) ? v.map(x => str(x) ?? '').filter(Boolean) : []);
const label = (job: Job, step: Step): string => `${job.id} step ${step.index + 1} (${step.id ?? '?'})`;
const runsContract = (s: Step): boolean => /\btest:contract\b|jest\.contract\.config/.test(s.run);
const runsCheck = (s: Step): boolean => /contract-shards\.ts\s+check\b/.test(s.run);
const runsE2e = (s: Step): boolean => s.id === 'e2e';

// Every finding of the W rules for a workflow whose committed shard names are `shardNames`; [] when the workflow complies.
export const shardWorkflowFindings = (yamlText: string, shardNames: string[], maxShardMinutes = 80): string[] => {
	const findings: string[] = [];
	const all = jobs(yamlText);
	const contractJobs = all.filter(j => j.steps.some(runsContract));
	if (contractJobs.length === 0) findings.push('W1: no job runs the contract layer');
	for (const job of contractJobs) {
		// W1: a runner × shard matrix with exactly the committed shard names and both runners.
		const shards = list(job.matrix.shard).sort();
		if (JSON.stringify(shards) !== JSON.stringify([...shardNames].sort())) findings.push(`W1: job ${job.id}: matrix.shard is [${shards.join(', ')}], not the shard map's [${[...shardNames].sort().join(', ')}]`);
		const jobRunners = list(job.matrix.runner).sort();
		if (JSON.stringify(jobRunners) !== JSON.stringify([...runners].sort())) findings.push(`W1: job ${job.id}: matrix.runner is [${jobRunners.join(', ')}], not both runners`);
		for (const step of job.steps.filter(runsContract)) {
			// W2: the shard's own files, exactly as the script lists them, by path (no Jest regex matching).
			if (!/contract-shards\.ts\s+files\b/.test(step.run) || !/matrix\.shard/.test(step.run)) findings.push(`W2: ${label(job, step)} does not run the files of \`contract-shards.ts files <matrix.shard>\``);
			if (!/--runTestsByPath\b/.test(step.run)) findings.push(`W2: ${label(job, step)} does not pass --runTestsByPath`);
			// W3: the check runs earlier in the same job, unconditionally and not masked.
			const check = job.steps.find(s => runsCheck(s) && s.index < step.index);
			if (!check) findings.push(`W3: ${label(job, step)}: no \`contract-shards.ts check\` step before it in job ${job.id}`);
			else {
				if (check.continueOnError) findings.push(`W3: ${label(job, check)} has continue-on-error`);
				if (check.if !== undefined && check.if.replace(/\s+/g, '') !== '${{!cancelled()}}') findings.push(`W3: ${label(job, check)} has an if: other than \${{ !cancelled() }}: ${check.if}`);
				if (/\|\|\s*true\b|;\s*true\s*$|\|\|\s*:/.test(check.run)) findings.push(`W3: ${label(job, check)} masks the check's exit status`);
			}
			// W6: the shard's step limit bounds AC2's 80 minutes.
			if (step.timeoutMinutes === undefined || step.timeoutMinutes > maxShardMinutes) findings.push(`W6: ${label(job, step)} timeout-minutes is ${String(step.timeoutMinutes)}, above ${maxShardMinutes}`);
		}
		// W5: artifact names are unique per shard (upload-artifact refuses a second artifact of the same name in one run).
		for (const step of job.steps.filter(s => /actions\/upload-artifact@/.test(s.uses ?? ''))) {
			const name = str(step.with.name) ?? '';
			if (!/matrix\.shard/.test(name)) findings.push(`W5: ${label(job, step)} uploads "${name}", which does not name matrix.shard`);
		}
	}
	// W4: the E2E layer runs once per runner: in a job without a shard dimension, or guarded to one shard.
	const e2eSteps = all.flatMap(j => j.steps.filter(runsE2e).map(s => ({ j, s })));
	if (e2eSteps.length !== 1) findings.push(`W4: ${e2eSteps.length} steps with id e2e, not exactly one`);
	for (const { j, s } of e2eSteps) {
		if (list(j.matrix.shard).length > 0) {
			const guard = /matrix\.shard\s*==\s*'([^']+)'/.exec(s.if ?? '');
			if (!guard || !shardNames.includes(guard[1])) findings.push(`W4: ${label(j, s)} runs in every shard of job ${j.id} (its if: must pin one shard: matrix.shard == '<name>')`);
		}
	}
	// W7: nothing runs the whole contract layer unsharded.
	for (const job of all) {
		for (const step of job.steps.filter(runsContract)) {
			if (!contractJobs.includes(job) || list(job.matrix.shard).length === 0) findings.push(`W7: ${label(job, step)} runs the contract layer outside the shard matrix`);
		}
	}
	return [...new Set(findings)];
};
