// Static checks for the sharded contract layer (docs/test-plans/M4-CI1.md §Seams W1–W9; ADR-0007 A7). Pure functions over a
// workflow's YAML text, so the acceptance test proves each rule on small inline workflows (positive and negative controls) before
// applying it to .github/workflows/e2e.yml, as the CI-BG and DNS-2 guards do.
import { parse } from 'yaml';
import { checkDnsWiring, checkRunnerEvidenceStep } from './runnerEvidence.mts';

type Dict = Record<string, unknown>;
const isDict = (v: unknown): v is Dict => v !== null && typeof v === 'object' && !Array.isArray(v);
const str = (v: unknown): string | undefined => (typeof v === 'string' ? v : typeof v === 'number' || typeof v === 'boolean' ? String(v) : undefined);

// The test runners of ADR-0012 (also DNS-2's g2); the shard map's `runners` must equal them (CS-04).
export const runners = ['ubuntu-26.04', 'ubuntu-26.04-arm'];
// The E2E job keeps the id `test`, so DNS-2 g2 (job test, matrix runner only) and the DNS-2 step rows keep reading it.
export const e2eJobId = 'test';
// W5: the result artifact names, exactly (whitespace inside ${{ }} is free). expectedArtifacts() in S2 builds the same names.
const contractArtifact = /^test-results-contract-\$\{\{\s*matrix\.shard\s*\}\}-\$\{\{\s*matrix\.runner\s*\}\}$/;
const e2eArtifact = /^test-results-e2e-\$\{\{\s*matrix\.runner\s*\}\}$/;
export const maxShardStepMinutes = 90;

interface Step { index: number; id?: string; run: string; uses?: string; if?: string; continueOnError: boolean; timeoutMinutes?: number; with: Dict; env: Dict }
interface Job { id: string; needs: string[]; if?: string; hasStrategy: boolean; matrix: Dict; steps: Step[] }

const list = (v: unknown): string[] => (Array.isArray(v) ? v.map(x => str(x) ?? '').filter(Boolean) : typeof v === 'string' ? [v] : []);

const jobs = (yamlText: string): Job[] => {
	const doc = parse(yamlText) as Dict;
	return Object.entries(isDict(doc.jobs) ? doc.jobs : {}).filter(([, j]) => isDict(j)).map(([id, j]) => {
		const job = j as Dict;
		const strategy = isDict(job.strategy) ? job.strategy : undefined;
		return {
			id,
			needs: list(job.needs),
			if: str(job.if),
			hasStrategy: strategy !== undefined,
			matrix: strategy && isDict(strategy.matrix) ? strategy.matrix : {},
			steps: (Array.isArray(job.steps) ? job.steps as unknown[] : []).filter(isDict).map((s, index) => ({
				index,
				id: str(s.id),
				run: str(s.run) ?? '',
				uses: str(s.uses),
				if: str(s.if),
				continueOnError: s['continue-on-error'] === true || s['continue-on-error'] === 'true',
				timeoutMinutes: typeof s['timeout-minutes'] === 'number' ? s['timeout-minutes'] : undefined,
				with: isDict(s.with) ? s.with : {},
				env: isDict(s.env) ? s.env : {},
			})),
		};
	});
};

const label = (job: Job, step: Step): string => `${job.id} step ${step.index + 1} (${step.id ?? '?'})`;
const sameSet = (a: string[], b: string[]): boolean => JSON.stringify([...a].sort()) === JSON.stringify([...b].sort());
const runsContract = (s: Step): boolean => /\btest:contract\b|jest\.contract\.config/.test(s.run);
const runsCheck = (s: Step): boolean => /contract-shards\.ts\s+check\b/.test(s.run);
const runsResults = (s: Step): boolean => /contract-shards\.ts\s+results\b/.test(s.run);
const isUpload = (s: Step): boolean => /actions\/upload-artifact@/.test(s.uses ?? '');
const isDownload = (s: Step): boolean => /actions\/download-artifact@/.test(s.uses ?? '');
// W10 (M4 close-out C-C1, F-CI1-1; M5-S4): the shard's file list goes into a variable first, `VAR=$(node … files "${{ matrix.shard }}")`
// (under the runner's `bash -e`, a failing `files` stops the step there), then an emptiness check that stops the step
// (`[ -n "$VAR" ] || … exit <n>`, or `if [ -z "$VAR" ]; then … exit <n>`), then Jest gets `--runTestsByPath $VAR`. An inline
// `$(… files …)` inside the Jest command that fails or prints nothing expands to no argument, and the shard then runs every file.
export const shardListAssignment = /^\s*([A-Za-z_][A-Za-z0-9_]*)=("?)\$\(\s*node\s+\.github\/scripts\/contract-shards\.ts\s+files\s+"?\$\{\{\s*matrix\.shard\s*\}\}"?\s*\)\2\s*$/m;
const inlineShardList = /\$\(\s*node\s+\.github\/scripts\/contract-shards\.ts\s+files\b/;
export const shardListFindings = (run: string, where: string): string[] => {
	const lines = run.replace(/\\\n\s*/g, ' ').split('\n');
	const jestAt = lines.findIndex(l => /\btest:contract\b|jest\.contract\.config/.test(l));
	if (jestAt < 0) return [];
	if (inlineShardList.test(lines[jestAt])) return [`W10: ${where} passes the shard's file list inline ($(… files …) in the Jest command); assign it to a variable and check it is non-empty first`];
	const assignAt = lines.findIndex(l => shardListAssignment.test(l));
	if (assignAt < 0 || assignAt > jestAt) return [`W10: ${where} does not assign the shard's file list to a variable before Jest`];
	const v = (shardListAssignment.exec(lines[assignAt]) as RegExpExecArray)[1];
	const ref = `"?\\$\\{?${v}\\}?"?`;
	const between = lines.slice(assignAt + 1, jestAt).join('\n');
	const guarded = new RegExp(`(\\[|test)\\s+-n\\s+${ref}\\s*\\]?\\s*\\|\\|[^\\n]*\\bexit\\s+[1-9]`).test(between)
		|| new RegExp(`(\\[|test)\\s+-z\\s+${ref}\\s*\\]?[^\\n]*(&&|then)[\\s\\S]*?\\bexit\\s+[1-9]`).test(between);
	const out: string[] = [];
	if (!guarded) out.push(`W10: ${where} does not check that $${v} is non-empty (and stop with a non-zero exit) before Jest`);
	if (!new RegExp(`--runTestsByPath\\s+${ref}(\\s|$)`).test(lines[jestAt])) out.push(`W10: ${where} does not pass $${v} to --runTestsByPath`);
	return out;
};
const masked = (run: string): boolean => /\|\|\s*(true|:)(\s|$)|;\s*true\s*$|\bset\s+\+e\b/m.test(run);
const notCancelled = (cond: string | undefined): boolean => (cond ?? '').replace(/\s+/g, '') === '${{!cancelled()}}';

// Every finding of W1–W9 for a workflow and the committed shard names; [] when the workflow complies.
export const shardWorkflowFindings = (yamlText: string, shardNames: string[]): string[] => {
	const findings: string[] = [];
	const all = jobs(yamlText);
	const contractJobs = all.filter(j => j.steps.some(runsContract));
	const shardJobs = contractJobs.filter(j => list(j.matrix.shard).length > 0);
	if (shardJobs.length === 0) findings.push('W1: no job runs the contract layer as a shard matrix');
	for (const job of shardJobs) {
		// W1: a runner × shard matrix with exactly the committed shard names and both runners, nothing else.
		const shards = list(job.matrix.shard);
		if (!sameSet(shards, shardNames)) findings.push(`W1: job ${job.id}: matrix.shard is [${shards.join(', ')}], not the shard map's [${[...shardNames].sort().join(', ')}]`);
		if (!sameSet(list(job.matrix.runner), runners)) findings.push(`W1: job ${job.id}: matrix.runner is [${list(job.matrix.runner).join(', ')}], not both runners`);
		const extra = Object.keys(job.matrix).filter(k => k !== 'runner' && k !== 'shard');
		if (extra.length > 0) findings.push(`W1: job ${job.id}: the matrix has more than runner and shard: ${extra.join(', ')}`);
		for (const step of job.steps.filter(runsContract)) {
			// W2: the shard's own files, exactly as the script lists them, by path (no Jest regex matching).
			if (!/contract-shards\.ts\s+files\b/.test(step.run) || !/matrix\.shard/.test(step.run)) findings.push(`W2: ${label(job, step)} does not run the files of \`contract-shards.ts files <matrix.shard>\``);
			if (!/--runTestsByPath\b/.test(step.run)) findings.push(`W2: ${label(job, step)} does not pass --runTestsByPath`);
			findings.push(...shardListFindings(step.run, label(job, step)));
			// W3: the check runs earlier in the same job, unconditionally and not masked.
			const check = job.steps.find(s => runsCheck(s) && s.index < step.index);
			if (!check) findings.push(`W3: ${label(job, step)}: no \`contract-shards.ts check\` step before it in job ${job.id}`);
			else {
				if (check.continueOnError) findings.push(`W3: ${label(job, check)} has continue-on-error`);
				if (check.if !== undefined && !notCancelled(check.if)) findings.push(`W3: ${label(job, check)} has an if: other than \${{ !cancelled() }}: ${check.if}`);
				if (masked(check.run)) findings.push(`W3: ${label(job, check)} masks the check's exit status`);
			}
			// W6 (A7 §2): a step limit, present and at most 90 minutes. AC2's 80 minutes is measured, not enforced here.
			if (step.timeoutMinutes === undefined || step.timeoutMinutes > maxShardStepMinutes) findings.push(`W6: ${label(job, step)} timeout-minutes is ${String(step.timeoutMinutes)}, not present and at most ${maxShardStepMinutes}`);
		}
		// W4: no E2E step inside a shard job (A7 §1: E2E pinned to one shard is rejected).
		for (const step of job.steps.filter(s => s.id === 'e2e')) findings.push(`W4: ${label(job, step)}: the E2E layer runs inside the shard job ${job.id} (A7 §1: it has its own job)`);
		// W5: the shard job's result artifact, exactly test-results-contract-${{ matrix.shard }}-${{ matrix.runner }}.
		const uploads = job.steps.filter(isUpload).map(s => str(s.with.name) ?? '');
		if (!uploads.some(n => contractArtifact.test(n))) findings.push(`W5: job ${job.id} uploads no artifact named test-results-contract-\${{ matrix.shard }}-\${{ matrix.runner }} (found [${uploads.join(', ')}])`);
		// W9: the DNS-2 evidence, timeline and journal steps in every shard job (each job is a fresh runner VM that starts containers).
		for (const v of [...checkRunnerEvidenceStep(yamlText, job.id), ...checkDnsWiring(yamlText, job.id)]) findings.push(`W9: job ${job.id}: [${v.rule}] ${v.text}`);
	}
	// W4: exactly one E2E step, in job `test`: a runner-only matrix over both runners, and no contract step in that job.
	const e2eSteps = all.flatMap(j => j.steps.filter(s => s.id === 'e2e').map(s => ({ j, s })));
	if (e2eSteps.length !== 1) findings.push(`W4: ${e2eSteps.length} steps with id e2e, not exactly one`);
	const e2eJob = all.find(j => j.id === e2eJobId);
	if (!e2eJob || !e2eJob.steps.some(s => s.id === 'e2e')) findings.push(`W4: job ${e2eJobId} does not run the E2E layer (id: e2e)`);
	else {
		if (Object.keys(e2eJob.matrix).some(k => k !== 'runner') || !sameSet(list(e2eJob.matrix.runner), runners)) findings.push(`W4: job ${e2eJobId}: the matrix must be runner only, over both runners`);
		if (e2eJob.steps.some(runsContract)) findings.push(`W4: job ${e2eJobId} also runs the contract layer`);
		const uploads = e2eJob.steps.filter(isUpload).map(s => str(s.with.name) ?? '');
		if (!uploads.some(n => e2eArtifact.test(n))) findings.push(`W5: job ${e2eJobId} uploads no artifact named test-results-e2e-\${{ matrix.runner }} (found [${uploads.join(', ')}])`);
	}
	// W7: nothing runs the contract layer outside the shard matrix.
	for (const job of contractJobs.filter(j => !shardJobs.includes(j))) {
		for (const step of job.steps.filter(runsContract)) findings.push(`W7: ${label(job, step)} runs the contract layer outside the shard matrix`);
	}
	// W8 (A7 §1): one aggregating job reads every result artifact and fails when one is missing.
	const aggregates = all.filter(j => j.steps.some(runsResults));
	if (aggregates.length !== 1) findings.push(`W8: ${aggregates.length} jobs run \`contract-shards.ts results\`, not exactly one aggregating job`);
	for (const agg of aggregates) {
		const producers = [...shardJobs.map(j => j.id), ...(e2eJob ? [e2eJob.id] : [])];
		const missingNeeds = producers.filter(p => !agg.needs.includes(p));
		if (missingNeeds.length > 0) findings.push(`W8: job ${agg.id} does not need: ${missingNeeds.join(', ')}`);
		if (!notCancelled(agg.if)) findings.push(`W8: job ${agg.id} has if: ${String(agg.if)}, not \${{ !cancelled() }} (it must run when a shard failed)`);
		if (agg.hasStrategy) findings.push(`W8: job ${agg.id} has a strategy (it is one job for the whole run)`);
		const results = agg.steps.filter(runsResults);
		if (results.length !== 1) findings.push(`W8: job ${agg.id} runs \`contract-shards.ts results\` ${results.length} times, not once`);
		const result = results[0];
		const dir = /--dir\s+["']?([^\s"']+)/.exec(result.run)?.[1];
		if (!dir) findings.push(`W8: ${label(agg, result)} passes no --dir <the download path>`);
		const download = agg.steps.find(s => isDownload(s) && s.index < result.index && (str(s.with.path) ?? '') === dir);
		if (!download) findings.push(`W8: ${label(agg, result)}: no actions/download-artifact step before it with path ${String(dir)}`);
		else {
			const pattern = str(download.with.pattern);
			if (str(download.with.name) !== undefined || (pattern !== undefined && pattern !== 'test-results-*')) findings.push(`W8: ${label(agg, download)} must download every result artifact (no name; pattern absent or test-results-*)`);
			if (str(download.with['merge-multiple']) === 'true') findings.push(`W8: ${label(agg, download)} has merge-multiple: true (one directory per artifact is how a missing one is seen)`);
			if (download.continueOnError) findings.push(`W8: ${label(agg, download)} has continue-on-error`);
		}
		if (result.continueOnError) findings.push(`W8: ${label(agg, result)} has continue-on-error`);
		if (result.if !== undefined && !notCancelled(result.if) && !/^\s*(\$\{\{\s*)?always\(\)(\s*\}\})?\s*$/.test(result.if)) findings.push(`W8: ${label(agg, result)} has a conditional if: ${result.if}`);
		if (masked(result.run)) findings.push(`W8: ${label(agg, result)} masks the exit status`);
		// The one allowed early exit (M4-CI1 VERIFY): nothing ran because the bundle job was skipped (a same-repo pull request, whose
		// push run is the test run). Any other `exit` before the check would make the aggregating job green without reading a result.
		const skipGuard = /^\s*if\s+\[\s+"\$BUNDLE_RESULT"\s+=\s+["']?skipped["']?\s+\];\s*then\b[^\n]*\bexit\s+0;?\s*fi\s*$/;
		const exits = result.run.split('\n').filter(l => /(^|[\s;&|])exit(\s|;|$)/.test(l.replace(/#.*$/, '')));
		for (const l of exits) {
			const guarded = skipGuard.test(l) && (str(result.env.BUNDLE_RESULT) ?? '').replace(/\s+/g, '') === '${{needs.bundle.result}}';
			if (!guarded) findings.push(`W8: ${label(agg, result)} can exit before the check: ${l.trim()}`);
		}
		const summary = agg.steps.find(s => /\.github\/scripts\/e2e-summary\.ts\b/.test(s.run) && /GITHUB_STEP_SUMMARY/.test(s.run));
		if (!summary || (download && summary.index < download.index)) findings.push(`W8: job ${agg.id} builds no summary with e2e-summary.ts (into $GITHUB_STEP_SUMMARY) after the download`);
		if (agg.steps.some(isUpload)) findings.push(`W8: job ${agg.id} uploads an artifact (it reads the gated artifacts only; each producing job keeps its own upload gate, M1-S8-E08)`);
	}
	return [...new Set(findings)];
};
