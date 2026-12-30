// The judge's side of the M5-S3 release workflow rows (docs/test-plans/M5-S3.md; M5.md M5-AC6, M5-AC7, M5-AC21, M5-AC12; channels.md
// §8 "release.yml job graph"). It reads a workflow as data and decides, per scenario, which jobs and steps GitHub would run, then
// checks the release rules on that outcome, so "nothing publishes in a dry run" is proven by evaluating the real `if:` conditions
// (tests/support/ghaExpr.ts), not by matching their text.
//   - Scenario: an event (push, workflow_dispatch, pull_request), a ref, dispatch inputs, and the outputs the release-please step
//     gives when it runs. Outside the positive scenario those outputs are adversarial (a release was "created"), so a gate that
//     trusts release_created alone is caught.
//   - Trigger: `on:` keys and push branch/tag filters (globs `*`, `**`, `!`); a `paths` filter is assumed to match (conservative).
//   - Jobs run in `needs` order. A job runs when its `if:` holds. An `if:` without a status function gets GitHub's implicit
//     `success() &&`; success() is true only when every job it needs, directly or transitively, succeeded, and failure() when one
//     of them failed (M5-S3a: run 52718516105 skipped build-images, pack-mcp and prepublish-gate in a dispatched dry run because
//     release-please, two levels up, was skipped). A skipped job's outputs are empty, so a dependent's `needs.x.outputs.y` is null.
//     A scenario may name jobs that fail when they run (`fail`); a failed job keeps its outputs (adversarial: only its result
//     tells that it failed).
//   - Steps: the release-please step's outputs come from the scenario. Every other step that runs gets a placeholder for each
//     output the workflow references (`steps.<id>.outputs.<k>`), and a reusable-workflow job for each `needs.<id>.outputs.<k>`.
//     A gate must therefore be expressible from the event, the ref, the inputs and release-please's outputs (seam R2 of the plan).
//   - Matrix: literal arrays and `include` are expanded; an expression matrix is evaluated once with matrix = null.
// The rules return findings (`<rule>: <where>: <what>`), so the rows on release.yml and the fixture self-tests (hx-rs) call the same
// functions. Shared by Jest (CommonJS through ts-jest): no __dirname, no import.meta.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { evaluate, runsIf } from './ghaExpr.ts';
import type { Status, Value } from './ghaExpr.ts';
import { findRepoRoot } from './repoRoot.ts';

export const root = findRepoRoot();
export const workflowsDir = join(root, '.github', 'workflows');
export const releasePath = join(workflowsDir, 'release.yml');

export interface Step {
	id?: string;
	name?: string;
	uses?: string;
	run?: string;
	if?: unknown;
	with?: Record<string, unknown>;
	env?: Record<string, unknown>;
}
export interface Job {
	name?: string;
	'runs-on'?: unknown;
	needs?: string | string[];
	uses?: string;
	with?: Record<string, unknown>;
	secrets?: unknown;
	if?: unknown;
	permissions?: Record<string, string> | string;
	environment?: unknown;
	outputs?: Record<string, string>;
	strategy?: { matrix?: unknown };
	steps?: Step[];
	env?: Record<string, unknown>;
}
export interface Workflow {
	on?: unknown;
	permissions?: unknown;
	concurrency?: unknown;
	env?: Record<string, unknown>;
	jobs?: Record<string, Job>;
}

export const parseWorkflow = (text: string): Workflow => parse(text) as Workflow;
export const loadWorkflow = (path: string): Workflow => parseWorkflow(readFileSync(path, 'utf8'));
export const loadRelease = (): Workflow => {
	if (!existsSync(releasePath)) throw new Error('Missing feature (M5-AC6): .github/workflows/release.yml does not exist');
	return loadWorkflow(releasePath);
};
// A local reusable workflow (`uses: ./.github/workflows/x.yml`) as the job graph sees it.
export const loadCallee = (uses: string): Workflow | undefined => {
	const m = /^\.\/(\.github\/workflows\/[^@]+\.ya?ml)$/.exec(uses);
	if (!m) return undefined;
	const path = join(root, m[1]);
	return existsSync(path) ? loadWorkflow(path) : undefined;
};

export const jobs = (w: Workflow): [string, Job][] => Object.entries(w.jobs ?? {});
export const needsOf = (j: Job): string[] => (j.needs === undefined ? [] : Array.isArray(j.needs) ? j.needs : [j.needs]);
export const environmentOf = (j: Job): string | undefined => {
	const e = j.environment;
	if (typeof e === 'string') return e;
	if (e && typeof e === 'object' && typeof (e as { name?: unknown }).name === 'string') return (e as { name: string }).name;
	return undefined;
};
export const permissionsOf = (j: Job): Record<string, string> => (typeof j.permissions === 'object' && j.permissions ? j.permissions : {});
export const writePermissions = (j: Job): string[] => {
	if (j.permissions === 'write-all') return ['write-all'];
	return Object.entries(permissionsOf(j)).filter(([, v]) => v === 'write').map(([k]) => k).sort();
};
export const stepText = (st: Step): string => [st.name ?? '', st.uses ?? '', st.run ?? '', JSON.stringify(st.with ?? {}), JSON.stringify(st.env ?? {})].join('\n');
export const jobText = (j: Job): string => [JSON.stringify(j.strategy ?? {}), JSON.stringify(j.env ?? {}), JSON.stringify(j.with ?? {}), ...(j.steps ?? []).map(stepText)].join('\n');
export const isReleasePleaseStep = (st: Step): boolean => /^googleapis\/release-please-action@/.test(st.uses ?? '');
export const runs = (st: Step): string => st.run ?? '';

// ---- the publishing scanner: what in a step writes outside the runner ----

const publishingChecks: [RegExp, string][] = [
	[/\bnpm\s+publish\b(?![^\n]*--dry-run)/, 'npm publish'],
	[/\byarn\s+npm\s+publish\b(?![^\n]*--dry-run)/, 'yarn npm publish'],
	[/\bgh\s+release\s+(create|upload|edit|delete)\b/, 'gh release'],
	[/\bgh\s+api\b[^\n]*(-X|--method)\s*(POST|PATCH|PUT|DELETE)\b/i, 'gh api write'],
	[/\bgh\s+api\b[^\n]*\s(-f|-F|--field|--raw-field|--input)\s/, 'gh api write'],
	[/\bmcp-publisher\s+(publish|login)\b/, 'mcp-publisher'],
	[/\brelease-please(@\S+)?\s+(release-pr|github-release|bootstrap)\b(?![^\n]*--dry-run)/, 'release-please CLI (opens PRs, creates releases)'],
	[/\bcosign\s+(sign|attest)\b/, 'cosign sign/attest'],
	[/\b(docker|podman)\s+(image\s+)?push\b/, 'image push'],
	[/\bbuildx\b[^\n]*--push\b/, 'image push'],
	[/\bimagetools\s+create\b/, 'image push'],
	[/\b(oras|crane)\s+(push|copy|cp|tag)\b/, 'image push'],
	[/\bregctl\s+(image\s+copy|index\s+create|tag)\b/, 'image push'],
	[/\b(docker|podman|helm|skopeo|oras|crane)\s+login\b/, 'registry login'],
	[/\bgit\s+push\b/, 'git push'],
	[/\bgit\s+tag\b/, 'git tag'],
];
const publishingActions: [RegExp, string][] = [
	[/^googleapis\/release-please-action@/, 'release-please (opens PRs, creates releases and tags)'],
	[/^actions\/attest(-build-provenance|-sbom)?@/, 'attestation'],
	[/^docker\/login-action@/, 'registry login'],
	[/^docker\/build-push-action@/, 'image build-push'],
	[/^(softprops\/action-gh-release|ncipollo\/release-action|actions\/create-release|actions\/upload-release-asset)@/, 'GitHub release'],
	[/^actions\/github-script@/, 'github-script (API writes)'],
	[/^JS-DevTools\/npm-publish@/, 'npm publish'],
];

// A shell script's logical lines (backslash continuations joined).
export const logicalLines = (script: string): string[] => script.replace(/\\\n/g, ' ').split('\n');
// The last shell word of a line; an expression `${{ ... }}` (substituted by GitHub before the shell runs) is one word.
export const lastWord = (line: string): string => line.replace(/\$\{\{[\s\S]*?\}\}/g, m => m.replace(/\s+/g, '')).trim().split(/\s+/).pop() ?? '';
// `skopeo copy [flags] <src> <dest>` pushes when <dest>, the last argument, is a docker:// reference (a docker:// source is a pull).
export const skopeoPushLines = (script: string): string[] => logicalLines(script).filter(l => {
	if (!/\bskopeo\s+copy\b/.test(l)) return false;
	return /^["']?docker:\/\//.test(lastWord(l));
});

export const publishingReasons = (st: Step): string[] => {
	const out: string[] = [];
	if (skopeoPushLines(st.run ?? '').length > 0) out.push('image push');
	for (const [re, what] of publishingActions) if (re.test(st.uses ?? '')) out.push(what);
	const body = `${st.run ?? ''}`;
	for (const [re, what] of publishingChecks) if (re.test(body)) out.push(what);
	const w = JSON.stringify(st.with ?? {});
	if (/"push":\s*(true|"true")/.test(w)) out.push('push: true');
	return [...new Set(out)];
};
const callPublishes = (callee: Workflow | undefined): string[] => {
	if (!callee) return [];
	const out: string[] = [];
	for (const [id, j] of jobs(callee)) {
		for (const p of writePermissions(j)) out.push(`${id}: permissions ${p}: write`);
		for (const st of j.steps ?? []) for (const r of publishingReasons(st)) out.push(`${id}: ${r}`);
	}
	return out;
};

// ---- scenarios and the simulation ----

export interface Scenario {
	name: string;
	event: 'push' | 'workflow_dispatch' | 'pull_request' | 'schedule';
	ref: string;
	inputs?: Record<string, string | boolean>;
	// The outputs of the release-please step when it runs.
	releasePlease: Record<string, string>;
	// Repository variables (R-M5-S3 §0: NOTESTEAD_RELEASES=on is set with approval A6).
	vars: Record<string, string>;
	// Jobs that fail when they run (M5-S3a, rw-fail).
	fail?: string[];
}
export const releasesOn: Record<string, string> = { NOTESTEAD_RELEASES: 'on' };
// ci-cd's second switch (M5-S3 worklog; O22): npm is published only once NOTESTEAD_NPM is `on` (after A13/A14), so the rc (A9) is GitHub
// Releases and GHCR only. The positive scenario has both on; rw-npm checks the npm step with NOTESTEAD_NPM unset.
export const npmOn: Record<string, string> = { NOTESTEAD_NPM: 'on' };

export const mainRef = 'refs/heads/main';
export const branchRef = 'refs/heads/feat/M5-S3-release-workflow';
const sha40 = 'c0ffee0000000000000000000000000000000001';
export const releaseCreated = (version = '0.3.1'): Record<string, string> => {
	const [major, minor, patch] = version.split(/[.-]/);
	const base: Record<string, string> = { release_created: 'true', releases_created: 'true', tag_name: `v${version}`, version, major, minor, patch, sha: sha40, upload_url: 'https://uploads.github.com/repos/o/r/releases/1/assets{?name,label}', html_url: `https://github.com/o/r/releases/tag/v${version}`, prs_created: 'false', paths_released: '["."]' };
	return { ...base, ...Object.fromEntries(Object.entries(base).map(([k, v]) => [`.--${k}`, v])) };
};
// A push to main that only opens or updates the release PR.
export const releasePrOnly: Record<string, string> = { releases_created: 'false', prs_created: 'true', pr: '{"number":1}', paths_released: '[]' };

export const positive: Scenario = { name: 'push to main, NOTESTEAD_RELEASES=on, NOTESTEAD_NPM=on, release-please created v0.3.1', event: 'push', ref: mainRef, releasePlease: releaseCreated(), vars: { ...releasesOn, ...npmOn } };
// The rc (A9, O22): releases on, npm off.
export const rcNoNpm: Scenario = { name: 'push to main, NOTESTEAD_RELEASES=on, NOTESTEAD_NPM unset, release-please created v0.1.0-rc.1', event: 'push', ref: mainRef, releasePlease: releaseCreated('0.1.0-rc.1'), vars: releasesOn };
export const releasePr: Scenario = { name: 'push to main, NOTESTEAD_RELEASES=on, release-please updated the release PR only', event: 'push', ref: mainRef, releasePlease: releasePrOnly, vars: releasesOn };
// R-M5-S3 §0: before approval A6 the variable is unset, and a push to main (the merge of release.yml) runs neither release-please nor
// the release job. The control is `positive`, the same push with the variable on.
export const releasesUnset: Scenario[] = [
	{ name: 'push to main, NOTESTEAD_RELEASES unset (release-please outputs forged)', event: 'push', ref: mainRef, releasePlease: releaseCreated(), vars: {} },
	{ name: 'push to main, NOTESTEAD_RELEASES=off (release-please outputs forged)', event: 'push', ref: mainRef, releasePlease: releaseCreated(), vars: { NOTESTEAD_RELEASES: 'off' } },
];
// The dry runs: dispatched with dry_run true or left at its default, on main and on a story branch.
export const dryRuns: Scenario[] = [
	{ name: 'dispatch on main, dry_run: true', event: 'workflow_dispatch', ref: mainRef, inputs: { dry_run: true }, releasePlease: releaseCreated(), vars: releasesOn },
	{ name: 'dispatch on main, inputs left at their defaults', event: 'workflow_dispatch', ref: mainRef, inputs: {}, releasePlease: releaseCreated(), vars: releasesOn },
	{ name: 'dispatch on a story branch, dry_run: true', event: 'workflow_dispatch', ref: branchRef, inputs: { dry_run: true }, releasePlease: releaseCreated(), vars: releasesOn },
];
// Not dry runs, and still never a publish.
export const neverPublish: Scenario[] = [
	{ name: 'dispatch on a story branch, dry_run: false', event: 'workflow_dispatch', ref: branchRef, inputs: { dry_run: false }, releasePlease: releaseCreated(), vars: releasesOn },
	{ name: 'push to a story branch (release-please outputs forged)', event: 'push', ref: branchRef, releasePlease: releaseCreated(), vars: releasesOn },
	{ name: 'push of a tag v0.3.1', event: 'push', ref: 'refs/tags/v0.3.1', releasePlease: releaseCreated(), vars: releasesOn },
	{ name: 'pull request', event: 'pull_request', ref: 'refs/pull/1/merge', releasePlease: releaseCreated(), vars: releasesOn },
];

const triggerMap = (w: Workflow): Record<string, unknown> => {
	const on = w.on;
	if (typeof on === 'string') return { [on]: null };
	if (Array.isArray(on)) return Object.fromEntries(on.map(e => [String(e), null]));
	return (on ?? {}) as Record<string, unknown>;
};
export const triggerNames = (w: Workflow): string[] => Object.keys(triggerMap(w));

const globToRegExp = (glob: string): RegExp => {
	let re = '';
	for (let i = 0; i < glob.length; i++) {
		const c = glob[i];
		if (c === '*' && glob[i + 1] === '*') { re += '.*'; i++; } else if (c === '*') re += '[^/]*';
		else if (c === '?') re += '[^/]';
		else re += c.replace(/[.+^${}()|[\]\\]/g, '\\$&');
	}
	return new RegExp(`^${re}$`);
};
const filterMatches = (patterns: unknown, name: string): boolean => {
	const list = (Array.isArray(patterns) ? patterns : [patterns]).map(String);
	let matched = false;
	for (const p of list) {
		if (p.startsWith('!')) { if (globToRegExp(p.slice(1)).test(name)) matched = false; } else if (globToRegExp(p).test(name)) matched = true;
	}
	return matched;
};

export const triggered = (w: Workflow, sc: Scenario): boolean => {
	const map = triggerMap(w);
	if (!Object.prototype.hasOwnProperty.call(map, sc.event)) return false;
	if (sc.event !== 'push') return true;
	const cfg = (map.push ?? {}) as Record<string, unknown>;
	const isTag = sc.ref.startsWith('refs/tags/');
	const name = sc.ref.replace(/^refs\/(heads|tags)\//, '');
	const branchFilter = cfg.branches !== undefined || cfg['branches-ignore'] !== undefined;
	const tagFilter = cfg.tags !== undefined || cfg['tags-ignore'] !== undefined;
	if (isTag) {
		if (!tagFilter) return !branchFilter;
		if (cfg.tags !== undefined) return filterMatches(cfg.tags, name);
		return !filterMatches(cfg['tags-ignore'], name);
	}
	if (!branchFilter) return !tagFilter;
	if (cfg.branches !== undefined) return filterMatches(cfg.branches, name);
	return !filterMatches(cfg['branches-ignore'], name);
};

export interface DispatchInput { type?: string; default?: unknown; required?: boolean; options?: unknown }
export const dispatchInputs = (w: Workflow): Record<string, DispatchInput> => {
	const d = triggerMap(w).workflow_dispatch;
	return (d && typeof d === 'object' ? ((d as { inputs?: Record<string, DispatchInput> }).inputs ?? {}) : {});
};

const inputContexts = (w: Workflow, sc: Scenario): { inputs: Value; eventInputs: Value } => {
	if (sc.event !== 'workflow_dispatch') return { inputs: {}, eventInputs: null };
	const typed: Record<string, Value> = {};
	const strings: Record<string, Value> = {};
	for (const [name, spec] of Object.entries(dispatchInputs(w))) {
		const given = sc.inputs?.[name];
		const raw = given !== undefined ? given : spec.default;
		if (spec.type === 'boolean') {
			const b = raw === true || raw === 'true';
			typed[name] = b;
			strings[name] = String(b);
		} else {
			typed[name] = raw === undefined || raw === null ? '' : String(raw);
			strings[name] = typed[name];
		}
	}
	for (const [name, v] of Object.entries(sc.inputs ?? {})) if (!(name in typed)) { typed[name] = v; strings[name] = String(v); }
	return { inputs: typed, eventInputs: strings };
};

const interpolate = (text: string, ctx: Record<string, Value>): string => text.replace(/\$\{\{([\s\S]*?)\}\}/g, (_m, e: string) => {
	const v = evaluate(e, ctx);
	return v === null ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v);
});

const referencedOutputs = (text: string, re: RegExp): Map<string, Set<string>> => {
	const out = new Map<string, Set<string>>();
	for (const m of text.matchAll(re)) {
		const set = out.get(m[1]) ?? new Set<string>();
		set.add(m[2]);
		out.set(m[1], set);
	}
	return out;
};

const matrixCombos = (j: Job): Value[] => {
	const m = j.strategy?.matrix;
	if (m === undefined) return [null];
	if (typeof m !== 'object' || m === null || Array.isArray(m)) return [null];
	const entries = Object.entries(m as Record<string, unknown>).filter(([k]) => k !== 'include' && k !== 'exclude');
	if (entries.some(([, v]) => !Array.isArray(v))) return [null];
	let combos: Record<string, Value>[] = [{}];
	for (const [k, vs] of entries) combos = combos.flatMap(c => (vs as Value[]).map(v => ({ ...c, [k]: v })));
	const include = (m as { include?: unknown }).include;
	if (Array.isArray(include)) {
		for (const inc of include as Record<string, Value>[]) {
			const matching = combos.filter(c => Object.entries(inc).every(([k, v]) => !(k in c) || JSON.stringify(c[k]) === JSON.stringify(v)) && Object.keys(inc).some(k => k in c));
			if (matching.length > 0 && entries.length > 0) for (const c of matching) Object.assign(c, inc);
			else combos.push({ ...inc });
		}
	}
	if (entries.length === 0 && combos.length > 1) combos = combos.slice(1);
	return combos.length === 0 ? [null] : combos;
};

export interface StepRun { job: string; index: number; step: Step; ran: boolean; matrix: Value }
export interface JobRun { id: string; ran: boolean; result: 'success' | 'skipped' | 'failure' }
export interface Simulation { scenario: Scenario; triggered: boolean; jobs: Map<string, JobRun>; steps: StepRun[] }

const topo = (w: Workflow): string[] => {
	const all = jobs(w);
	const ids = all.map(([id]) => id);
	const done = new Set<string>();
	const order: string[] = [];
	while (order.length < ids.length) {
		const ready = all.find(([id, j]) => !done.has(id) && needsOf(j).every(n => done.has(n) || !ids.includes(n)));
		if (!ready) throw new Error(`the job graph has a cycle among ${ids.filter(i => !done.has(i)).join(', ')}`);
		done.add(ready[0]);
		order.push(ready[0]);
	}
	return order;
};

// Every job a job needs, directly or transitively.
const ancestors = (w: Workflow, id: string, seen = new Set<string>()): Set<string> => {
	for (const n of needsOf((w.jobs ?? {})[id] ?? {})) if (!seen.has(n)) { seen.add(n); ancestors(w, n, seen); }
	return seen;
};

export const simulate = (w: Workflow, sc: Scenario): Simulation => {
	const text = JSON.stringify(w);
	const stepRefs = referencedOutputs(text, /steps\.([A-Za-z_][\w-]*)\.outputs\.([A-Za-z_][\w.-]*)/g);
	const needRefs = referencedOutputs(text, /needs\.([A-Za-z_][\w-]*)\.outputs\.([A-Za-z_][\w.-]*)/g);
	const { inputs, eventInputs } = inputContexts(w, sc);
	const github: Value = {
		event_name: sc.event, ref: sc.ref, ref_name: sc.ref.replace(/^refs\/(heads|tags)\//, ''), ref_type: sc.ref.startsWith('refs/tags/') ? 'tag' : 'branch',
		repository: 'TheScriptingGuy/notestead', repository_owner: 'TheScriptingGuy', sha: sha40, actor: 'TheScriptingGuy', workflow: 'release',
		event: { inputs: eventInputs, ref: sc.ref },
	};
	const result: Simulation = { scenario: sc, triggered: triggered(w, sc), jobs: new Map(), steps: [] };
	const needsCtx: Record<string, Value> = {};
	const resultOf = (n: string): string => (needsCtx[n] as { result?: string } | undefined)?.result ?? 'skipped';
	for (const id of topo(w)) {
		const j = (w.jobs ?? {})[id];
		const needs = needsOf(j);
		const above = [...ancestors(w, id)];
		const status: Status = { success: above.every(n => resultOf(n) === 'success'), failure: above.some(n => resultOf(n) === 'failure'), cancelled: false };
		const ctx: Record<string, Value> = { github, inputs, needs: Object.fromEntries(needs.map(n => [n, needsCtx[n] ?? { result: 'skipped', outputs: {} }])), vars: sc.vars, secrets: {} };
		const ran = result.triggered && runsIf(j.if, ctx, status);
		const outputs: Record<string, Value> = {};
		if (ran && j.uses) for (const k of needRefs.get(id) ?? []) outputs[k] = `placeholder-${id}-${k}`;
		for (const matrix of matrixCombos(j)) {
			const steps: Record<string, Value> = {};
			(j.steps ?? []).forEach((st, index) => {
				const sctx: Record<string, Value> = { ...ctx, matrix, steps, env: {}, job: { status: 'success' }, runner: { os: 'Linux', arch: 'X64', temp: '/tmp' } };
				const sran = ran && runsIf(st.if, sctx);
				result.steps.push({ job: id, index, step: st, ran: sran, matrix });
				if (st.id) {
					let out: Record<string, Value> = {};
					if (sran && isReleasePleaseStep(st)) out = { ...sc.releasePlease };
					else if (sran) for (const k of stepRefs.get(st.id) ?? []) out[k] = `placeholder-${st.id}-${k}`;
					steps[st.id] = { outputs: out, outcome: sran ? 'success' : 'skipped', conclusion: sran ? 'success' : 'skipped' };
				}
			});
			if (ran && j.outputs) {
				const octx: Record<string, Value> = { ...ctx, matrix, steps };
				for (const [k, expr] of Object.entries(j.outputs)) {
					const v = interpolate(String(expr), octx);
					if (v !== '' || outputs[k] === undefined) outputs[k] = v;
				}
			}
		}
		const res = !ran ? 'skipped' : (sc.fail ?? []).includes(id) ? 'failure' : 'success';
		needsCtx[id] = { result: res, outputs };
		result.jobs.set(id, { id, ran, result: res });
	}
	return result;
};

// ---- the rules ----

export type Findings = string[];
const where = (id: string, st?: Step, index?: number): string => (st ? `${id} step ${index ?? '?'} (${st.name ?? st.uses ?? st.run?.split('\n')[0] ?? ''})` : id);
const rpJobIds = (w: Workflow): Set<string> => new Set(jobs(w).filter(([, j]) => (j.steps ?? []).some(isReleasePleaseStep)).map(([id]) => id));

// rw-on: push to main and workflow_dispatch only; dry_run is a boolean input that defaults to true.
export const triggerFindings = (w: Workflow): Findings => {
	const out: Findings = [];
	const names = triggerNames(w);
	for (const n of names) if (!['push', 'workflow_dispatch'].includes(n)) out.push(`rw-on: trigger ${n} (release.yml runs on push and workflow_dispatch only)`);
	if (!names.includes('push')) out.push('rw-on: no push trigger (release-please runs on push to main)');
	if (!triggered(w, positive)) out.push('rw-on: a push to main does not start the workflow');
	if (!names.includes('workflow_dispatch')) out.push('rw-on: no workflow_dispatch trigger (the dry run)');
	const dr = dispatchInputs(w).dry_run;
	if (!dr) out.push('rw-on: workflow_dispatch has no dry_run input');
	else {
		if (dr.type !== 'boolean') out.push(`rw-on: dry_run is ${JSON.stringify(dr.type)}, not a boolean input`);
		if (dr.default !== true) out.push(`rw-on: dry_run defaults to ${JSON.stringify(dr.default)}, not true`);
	}
	return out;
};

// rw-perm: top-level permissions {}, every job its own; publishing permissions only in the release environment.
export const permissionFindings = (w: Workflow): Findings => {
	const out: Findings = [];
	const top = w.permissions;
	if (!(top && typeof top === 'object' && !Array.isArray(top) && Object.keys(top).length === 0)) out.push(`rw-perm: top-level permissions are ${JSON.stringify(top ?? null)}, not {}`);
	const rp = rpJobIds(w);
	for (const [id, j] of jobs(w)) {
		if (j.permissions === undefined) out.push(`rw-perm: ${id} declares no permissions`);
		const inRelease = environmentOf(j) === 'release';
		for (const p of writePermissions(j)) {
			if (p === 'write-all') out.push(`rw-perm: ${id} has write-all`);
			else if (['id-token', 'packages', 'attestations'].includes(p) && !inRelease) out.push(`rw-perm: ${id} has ${p}: write outside the release environment`);
			else if (p === 'pull-requests' && !rp.has(id)) out.push(`rw-perm: ${id} has pull-requests: write but runs no release-please step`);
			else if (p === 'contents' && !inRelease && !rp.has(id)) out.push(`rw-perm: ${id} has contents: write outside the release environment and the release-please job`);
			else if (!['id-token', 'packages', 'attestations', 'pull-requests', 'contents'].includes(p)) out.push(`rw-perm: ${id} has ${p}: write`);
		}
		if (rp.has(id)) for (const p of ['id-token', 'packages', 'attestations']) if (permissionsOf(j)[p] === 'write') out.push(`rw-perm: the release-please job ${id} has ${p}: write`);
	}
	return out;
};

// rw-env: every publishing step (other than release-please's own) sits in a job in the `release` environment, named literally.
export const environmentFindings = (w: Workflow): Findings => {
	const out: Findings = [];
	for (const [id, j] of jobs(w)) {
		const env = j.environment;
		if (env !== undefined) {
			const name = environmentOf(j);
			if (name !== 'release') out.push(`rw-env: ${id} uses environment ${JSON.stringify(env)}, not "release"`);
		}
		(j.steps ?? []).forEach((st, i) => {
			if (isReleasePleaseStep(st)) return;
			const r = publishingReasons(st);
			if (r.length > 0 && environmentOf(j) !== 'release') out.push(`rw-env: ${where(id, st, i)} publishes (${r.join(', ')}) outside the release environment`);
		});
		if (j.uses) {
			const callee = loadCallee(j.uses);
			if (j.uses.startsWith('./') && !callee) out.push(`rw-env: ${id} calls ${j.uses}, which does not exist`);
			for (const r of callPublishes(callee)) out.push(`rw-env: ${id} calls ${j.uses}, which publishes or holds a write permission (${r}); a called workflow cannot be in the release environment`);
			if (j.secrets === 'inherit') out.push(`rw-env: ${id} passes secrets: inherit to ${j.uses}`);
		}
	}
	return out;
};

// rw-dr: per scenario, which publishing steps and release-environment jobs run.
export interface Outcome { publishingSteps: string[]; releaseJobs: string[]; writeJobs: string[]; releasePleaseSteps: string[]; ranJobs: string[] }
export const outcome = (w: Workflow, sc: Scenario): Outcome => {
	const sim = simulate(w, sc);
	const o: Outcome = { publishingSteps: [], releaseJobs: [], writeJobs: [], releasePleaseSteps: [], ranJobs: [] };
	for (const [id, jr] of sim.jobs) {
		if (!jr.ran) continue;
		const j = (w.jobs ?? {})[id];
		o.ranJobs.push(id);
		if (environmentOf(j) !== undefined) o.releaseJobs.push(id);
		if (writePermissions(j).length > 0) o.writeJobs.push(id);
	}
	for (const sr of sim.steps) {
		if (!sr.ran) continue;
		if (isReleasePleaseStep(sr.step)) o.releasePleaseSteps.push(where(sr.job, sr.step, sr.index));
		else if (publishingReasons(sr.step).length > 0) o.publishingSteps.push(`${where(sr.job, sr.step, sr.index)}: ${publishingReasons(sr.step).join(', ')}`);
	}
	return o;
};

export const dryRunFindings = (w: Workflow): Findings => {
	const out: Findings = [];
	for (const sc of dryRuns) {
		const o = outcome(w, sc);
		for (const s of o.publishingSteps) out.push(`rw-dr1: [${sc.name}] runs ${s}`);
		for (const j of o.releaseJobs) out.push(`rw-dr1: [${sc.name}] runs ${j}, a job in an environment (it would wait for approval or publish)`);
		for (const j of o.writeJobs) out.push(`rw-dr1: [${sc.name}] runs ${j} with write permissions ${writePermissions((w.jobs ?? {})[j]).join(', ')}`);
		for (const s of o.releasePleaseSteps) out.push(`rw-dr1: [${sc.name}] runs release-please (${s}), which opens PRs and creates releases`);
	}
	for (const sc of neverPublish) {
		const o = outcome(w, sc);
		for (const s of o.publishingSteps) out.push(`rw-dr1: [${sc.name}] runs ${s}`);
		for (const j of o.releaseJobs) out.push(`rw-dr1: [${sc.name}] runs ${j}, a job in an environment`);
		for (const s of o.releasePleaseSteps) out.push(`rw-dr1: [${sc.name}] runs release-please (${s})`);
	}
	{
		const o = outcome(w, releasePr);
		for (const s of o.publishingSteps) out.push(`rw-dr1: [${releasePr.name}] runs ${s}`);
		for (const j of o.releaseJobs) out.push(`rw-dr1: [${releasePr.name}] runs ${j}, a job in an environment`);
	}
	return out;
};

// rw-gate (R-M5-S3 §0): with NOTESTEAD_RELEASES unset or not 'on', a push to main runs no release-please step, no environment job
// and no publishing step. And each writing job carries the gate itself: its own `if:`, with every need succeeded and the outputs
// it reads forged to "release created", is false without the variable and true with it.
const forgedNeeds = (w: Workflow, j: Job): Record<string, Value> => {
	const text = JSON.stringify(j);
	const refs = referencedOutputs(text, /needs\.([A-Za-z_][\w-]*)\.outputs\.([A-Za-z_][\w.-]*)/g);
	const created = releaseCreated();
	return Object.fromEntries(needsOf(j).map(n => [n, { result: 'success', outputs: Object.fromEntries([...(refs.get(n) ?? [])].map(k => [k, created[k] ?? `placeholder-${n}-${k}`])) }]));
};
export const releaseGateFindings = (w: Workflow): Findings => {
	const out: Findings = [];
	for (const sc of releasesUnset) {
		const o = outcome(w, sc);
		for (const s of o.releasePleaseSteps) out.push(`rw-gate: [${sc.name}] runs release-please (${s})`);
		for (const j of o.releaseJobs) out.push(`rw-gate: [${sc.name}] runs ${j}, a job in an environment`);
		for (const s of o.publishingSteps) out.push(`rw-gate: [${sc.name}] runs ${s}`);
	}
	const rp = rpJobIds(w);
	for (const [id, j] of jobs(w)) {
		if (!rp.has(id) && environmentOf(j) === undefined) continue;
		const github: Value = { event_name: 'push', ref: mainRef, ref_name: 'main', event: { inputs: null } };
		const status: Status = { success: true, failure: false, cancelled: false };
		const ctx = (vars: Record<string, string>): Record<string, Value> => ({ github, inputs: {}, needs: forgedNeeds(w, j), vars, secrets: {} });
		if (runsIf(j.if, ctx({}), status)) out.push(`rw-gate: ${id} writes but its own if: holds without vars.NOTESTEAD_RELEASES == 'on'`);
		if (!runsIf(j.if, ctx(releasesOn), status)) out.push(`rw-gate: control: ${id}'s own if: is false on a push to main with NOTESTEAD_RELEASES=on and a created release`);
	}
	return out;
};

export const bootstrapSecret = 'NPM_BOOTSTRAP_TOKEN';
// A step env value, evaluated with the bootstrap secret set to a sentinel: does the step's environment hold the token?
const tokenSentinel = 'npm_sentinel_token_m5s3';
export const tokenIn = (value: string, vars: Record<string, string>): boolean => {
	const ctx: Record<string, Value> = { github: { event_name: 'push', ref: mainRef, ref_name: 'main' }, inputs: {}, needs: {}, env: {}, vars, secrets: { [bootstrapSecret]: tokenSentinel } };
	return interpolate(value, ctx).includes(tokenSentinel);
};
export const npmOffVars: [string, Record<string, string>][] = [['unset', { ...releasesOn }], ["'off'", { ...releasesOn, NOTESTEAD_NPM: 'off' }], ["''", { ...releasesOn, NOTESTEAD_NPM: '' }]];

// rw-npm: with NOTESTEAD_NPM unset, nothing reaches npm. Either the npm publish step does not run (its own `if:`, evaluated), or its
// script tests the variable first: an env key mapped from vars.NOTESTEAD_NPM, and a line before the first `npm publish` that exits 0
// unless it is `on`. Its control is rw-dr2 (both switches on: the npm publish step runs).
const npmPublishLine = /\bnpm\s+publish\b(?![^\n]*--dry-run)/;
export const npmSwitchFindings = (w: Workflow): Findings => {
	const out: Findings = [];
	const sim = simulate(w, rcNoNpm);
	const steps = sim.steps.filter(sr => sr.ran && npmPublishLine.test(runs(sr.step)));
	for (const sr of steps) {
		const keys = Object.entries(sr.step.env ?? {}).filter(([, v]) => /^\s*\$\{\{\s*vars\.NOTESTEAD_NPM\s*\}\}\s*$/.test(String(v))).map(([k]) => k);
		const lines = logicalLines(runs(sr.step));
		const first = lines.findIndex(l => npmPublishLine.test(l));
		const guard = lines.slice(0, first).some(l => keys.some(k => new RegExp(`if\\s+\\[\\[?\\s*"?\\$\\{?${k}\\}?"?\\s*!=\\s*"?on"?\\s*\\]\\]?\\s*;\\s*then\\b.*\\bexit\\s+0\\b`).test(l)));
		if (keys.length === 0) out.push(`rw-npm: [${rcNoNpm.name}] ${where(sr.job, sr.step, sr.index)} runs and does not read vars.NOTESTEAD_NPM`);
		else if (!guard) out.push(`rw-npm: [${rcNoNpm.name}] ${where(sr.job, sr.step, sr.index)} runs and does not exit before npm publish unless ${keys.join('/')} is on`);
	}
	// C2: no step that runs while NOTESTEAD_NPM is unset holds the bootstrap token in its environment (step env and job env, evaluated).
	for (const sr of sim.steps.filter(x => x.ran)) {
		const env = { ...((w.jobs ?? {})[sr.job].env ?? {}), ...(sr.step.env ?? {}) } as Record<string, unknown>;
		for (const [k, v] of Object.entries(env)) if (tokenIn(String(v), rcNoNpm.vars)) out.push(`rw-npm: [${rcNoNpm.name}] ${where(sr.job, sr.step, sr.index)} runs with secrets.${bootstrapSecret} in ${k}`);
	}
	return out;
};

// rw-dr2: the positive control. On a push to main where release-please created the release, the release-environment job runs and
// its signing, npm publish and un-draft steps run, so the gates above are not "never".
const undraft = (st: Step): boolean => /--draft=false\b|--draft\s+false\b|["']?draft["']?\s*:\s*false\b/.test(stepText(st));
export const positiveFindings = (w: Workflow): Findings => {
	const out: Findings = [];
	const sim = simulate(w, positive);
	if (!sim.triggered) return ['rw-dr2: the positive scenario does not trigger the workflow'];
	const releaseJobIds = jobs(w).filter(([, j]) => environmentOf(j) === 'release').map(([id]) => id);
	if (releaseJobIds.length === 0) out.push('rw-dr2: no job is in the release environment');
	for (const id of releaseJobIds) if (!sim.jobs.get(id)?.ran) out.push(`rw-dr2: [${positive.name}] the release job ${id} does not run`);
	const ran = sim.steps.filter(s => s.ran);
	if (!ran.some(s => isReleasePleaseStep(s.step))) out.push(`rw-dr2: [${positive.name}] no release-please step runs`);
	const need: [string, (st: Step) => boolean][] = [
		['cosign sign', st => /\bcosign\s+sign\b/.test(runs(st))],
		['npm publish', st => /\bnpm\s+publish\b(?![^\n]*--dry-run)/.test(runs(st))],
		['un-draft the release', undraft],
	];
	for (const [what, f] of need) if (!ran.some(s => f(s.step) && releaseJobIds.includes(s.job))) out.push(`rw-dr2: [${positive.name}] no ${what} step runs in the release job`);
	return out;
};

// rw-dr4 (M5-S3a, run 52718516105): a dispatched dry run runs the jobs that prove the pipeline, under GitHub's job-status rules
// (a job without a status function is skipped when any job above it was skipped). The run was dispatched before A6, so each dry
// run is checked with NOTESTEAD_RELEASES on and unset. A push to main that only updates the release PR builds nothing.
export const dryRunJobs = ['plan', 'release-pr-dry-run', 'build-images', 'pack-mcp', 'prepublish-gate'];
export const dryRunSkipped = ['release-please', 'publish'];
export const dryRunJobFindings = (w: Workflow): Findings => {
	const out: Findings = [];
	const scenarios = dryRuns.flatMap(sc => [sc, { ...sc, name: `${sc.name}, NOTESTEAD_RELEASES unset`, vars: {} }]);
	for (const sc of scenarios) {
		const sim = simulate(w, sc);
		if (!sim.triggered) { out.push(`rw-dr4: [${sc.name}] does not trigger the workflow`); continue; }
		for (const id of dryRunJobs) {
			const jr = sim.jobs.get(id);
			if (!jr) out.push(`rw-dr4: [${sc.name}] there is no job ${id}`);
			else if (!jr.ran) out.push(`rw-dr4: [${sc.name}] ${id} is skipped (a job above it was skipped, or its own if: is false)`);
		}
		for (const id of dryRunSkipped) if (sim.jobs.get(id)?.ran) out.push(`rw-dr4: [${sc.name}] ${id} runs`);
	}
	const pr = simulate(w, releasePr);
	for (const id of dryRunJobs.filter(x => x !== 'release-pr-dry-run')) if (pr.jobs.get(id)?.ran) out.push(`rw-dr4: [${releasePr.name}] ${id} runs (a build on a push that releases nothing)`);
	return out;
};

// rw-fail (M5-S3a): a failure stops the release. On the positive push, each job that runs above the release job is made to fail in
// turn (keeping its outputs, so only its result shows the failure); the release job must then not run. This is what an `always()`
// added to unskip the dry-run jobs must not lose: a gate that reads only outputs would publish after a failed build or gate.
export const failureFindings = (w: Workflow): Findings => {
	const out: Findings = [];
	const releaseIds = jobs(w).filter(([, j]) => environmentOf(j) === 'release').map(([id]) => id);
	const pos = simulate(w, positive);
	for (const r of releaseIds) {
		const above = [...ancestors(w, r)].filter(id => pos.jobs.get(id)?.ran);
		for (const f of above) {
			const sim = simulate(w, { ...positive, name: `${positive.name}, ${f} fails`, fail: [f] });
			if (sim.jobs.get(r)?.ran) out.push(`rw-fail: [${positive.name}] ${r} still runs when ${f} fails`);
		}
	}
	return out;
};

// rw-dr3: a dry run exercises the pipeline: it packs the npm tarball, runs the pre-publish gate, computes the tags, the assets and
// the npm SBOM, and builds the images.
export const dryRunCoverageFindings = (w: Workflow): Findings => {
	const out: Findings = [];
	const want: [string, (st: Step) => boolean][] = [
		['corepack yarn pack (the npm tarball)', st => /\byarn\b[^\n]*\bpack\b/.test(runs(st))],
		['npm publish --dry-run (or npm pack --dry-run)', st => /\bnpm\s+(publish|pack)\b[^\n]*--dry-run\b/.test(runs(st))],
		['check:prepublish', st => /\bcheck:prepublish\b/.test(runs(st))],
		['release:tags', st => /\brelease:tags\b/.test(runs(st))],
		['release:assets', st => /\brelease:assets\b/.test(runs(st))],
		['release:npm-sbom', st => /\brelease:npm-sbom\b/.test(runs(st))],
		['release:notes', st => /\brelease:notes\b/.test(runs(st))],
		['release-please release-pr --dry-run (R-M5-S3 §2)', st => /\brelease-please(@\S+)?\s+release-pr\b[^\n]*--dry-run\b/.test(runs(st))],
	];
	for (const sc of dryRuns.slice(0, 1)) {
		const sim = simulate(w, sc);
		const ran = sim.steps.filter(s => s.ran);
		for (const [what, f] of want) if (!ran.some(s => f(s.step))) out.push(`rw-dr3: [${sc.name}] no step runs ${what}`);
		for (const sr of ran.filter(x => /\brelease-please(@\S+)?\s+release-pr\b[^\n]*--dry-run\b/.test(runs(x.step)))) {
			const t = runs(sr.step);
			const j = (w.jobs ?? {})[sr.job];
			if (!/\brelease-please@\d+\.\d+\.\d+\b/.test(t)) out.push(`rw-dr3: ${where(sr.job, sr.step, sr.index)} runs release-please without an exact version (release-please@X.Y.Z)`);
			if (!/GITHUB_STEP_SUMMARY/.test(t)) out.push(`rw-dr3: ${where(sr.job, sr.step, sr.index)} does not write the computed release notes to $GITHUB_STEP_SUMMARY`);
			if (!/github\.token|secrets\.GITHUB_TOKEN/.test(stepText(sr.step))) out.push(`rw-dr3: ${where(sr.job, sr.step, sr.index)} is not given the job's GITHUB_TOKEN`);
			const perms = permissionsOf(j);
			if (perms.contents !== 'read' || perms['pull-requests'] !== 'read') out.push(`rw-dr3: ${sr.job} runs the release-please dry run without exactly contents: read and pull-requests: read (got ${JSON.stringify(j.permissions ?? null)})`);
		}
		const imageJobs = jobs(w).filter(([, j]) => j.uses === './.github/workflows/images.yml').map(([id]) => id);
		if (imageJobs.length === 0) out.push('rw-dr3: no job calls ./.github/workflows/images.yml');
		for (const id of imageJobs) if (!sim.jobs.get(id)?.ran) out.push(`rw-dr3: [${sc.name}] the image build ${id} does not run`);
	}
	return out;
};

// rw-conc: one release at a time, never cancelled half-way.
export const concurrencyFindings = (w: Workflow): Findings => {
	const c = w.concurrency;
	const group = typeof c === 'string' ? c : c && typeof c === 'object' ? (c as { group?: unknown }).group : undefined;
	const cancel = c && typeof c === 'object' ? (c as { 'cancel-in-progress'?: unknown })['cancel-in-progress'] : undefined;
	const out: Findings = [];
	if (typeof group !== 'string' || group !== 'release') out.push(`rw-conc: top-level concurrency group is ${JSON.stringify(group ?? null)}, not "release"`);
	if (cancel !== undefined && cancel !== false) out.push(`rw-conc: cancel-in-progress is ${JSON.stringify(cancel)}; a half-done publish must never be cancelled`);
	return out;
};

// rw-sec (R-M5-S3 §3): no secret but GITHUB_TOKEN, except the npm bootstrap token: secrets.NPM_BOOTSTRAP_TOKEN appears exactly once,
// in the env of the one npm publish step of the release job (not the job's env), and the step uses it only if it is set (a shell
// test of the variable it is mapped to).
export const secretFindings = (w: Workflow): Findings => {
	const out: Findings = [];
	const text = JSON.stringify(w);
	const names = [...text.matchAll(/secrets\.([A-Za-z_][A-Za-z0-9_]*)/g)].map(m => m[1]).concat([...text.matchAll(/secrets\[\s*\\?['"]([^'"\\]+)\\?['"]\s*\]/g)].map(m => m[1]));
	for (const n of new Set(names)) if (n !== 'GITHUB_TOKEN' && n !== bootstrapSecret) out.push(`rw-sec: references secrets.${n}`);
	const count = names.filter(n => n === bootstrapSecret).length;
	if (count !== 1) out.push(`rw-sec: secrets.${bootstrapSecret} appears ${count} times, not exactly once`);
	if (/\$\{\{\s*secrets\s*\}\}|toJSON\(\s*secrets\s*\)|secrets\s*:\s*inherit/i.test(text)) out.push('rw-sec: the whole secrets context is used');
	const holders: string[] = [];
	for (const [id, j] of jobs(w)) {
		if (JSON.stringify(j.env ?? {}).includes(bootstrapSecret)) out.push(`rw-sec: ${id} puts secrets.${bootstrapSecret} in the job env (every step would see it)`);
		if (JSON.stringify(j.with ?? {}).includes(bootstrapSecret) || JSON.stringify(j.secrets ?? {}).includes(bootstrapSecret)) out.push(`rw-sec: ${id} passes secrets.${bootstrapSecret} to a called workflow`);
		(j.steps ?? []).forEach((st, i) => {
			const inEnv = Object.entries(st.env ?? {}).filter(([, v]) => String(v).includes(bootstrapSecret)).map(([k]) => k);
			const elsewhere = `${st.run ?? ''}${JSON.stringify(st.with ?? {})}${String(st.if ?? '')}`.includes(bootstrapSecret);
			if (inEnv.length === 0 && !elsewhere) return;
			holders.push(where(id, st, i));
			if (elsewhere) out.push(`rw-sec: ${where(id, st, i)} uses secrets.${bootstrapSecret} outside the step env (in run, with or if)`);
			if (environmentOf(j) !== 'release') out.push(`rw-sec: ${where(id, st, i)} holds secrets.${bootstrapSecret} outside the release job`);
			if (!/\bnpm\s+publish\b(?![^\n]*--dry-run)/.test(st.run ?? '')) out.push(`rw-sec: ${where(id, st, i)} holds secrets.${bootstrapSecret} but is not the npm publish step`);
			for (const k of inEnv) {
				const tested = new RegExp(`(-[nz]\\s+"?\\$\\{?${k}\\}?"?)|\\$\\{${k}:[-+]`).test(st.run ?? '');
				if (!tested) out.push(`rw-sec: ${where(id, st, i)} maps the token to ${k} but never tests whether it is set (-n/-z "$${k}" or \${${k}:+…})`);
				// C2 (review M5-S3-r1): the value is evaluated. It holds the secret only when vars.NOTESTEAD_NPM == 'on', so with the npm
				// switch off the step's environment never carries the token, whatever the script does.
				const v = String((st.env ?? {})[k]);
				for (const [label, vars] of npmOffVars) if (tokenIn(v, vars)) out.push(`rw-sec: ${where(id, st, i)} gives ${k} the token while vars.NOTESTEAD_NPM is ${label} (want \${{ vars.NOTESTEAD_NPM == 'on' && secrets.${bootstrapSecret} || '' }})`);
				if (!tokenIn(v, { ...releasesOn, ...npmOn })) out.push(`rw-sec: control: ${where(id, st, i)} does not give ${k} the token when vars.NOTESTEAD_NPM is on`);
			}
		});
	}
	if (count === 1 && holders.length === 0) out.push(`rw-sec: secrets.${bootstrapSecret} is not in any step's env`);
	return out;
};

const releaseSteps = (w: Workflow): { id: string; index: number; step: Step }[] =>
	jobs(w).filter(([, j]) => environmentOf(j) === 'release').flatMap(([id, j]) => (j.steps ?? []).map((step, index) => ({ id, index, step })));

// sg (M5-AC21): keyless cosign signatures and GitHub attestations on the pushed digests of both images, in the release job.
export const signingFindings = (w: Workflow, pinnedTools: Record<string, unknown>): Findings => {
	const out: Findings = [];
	const rs = releaseSteps(w);
	const relText = rs.map(s => stepText(s.step)).join('\n') + jobs(w).filter(([, j]) => environmentOf(j) === 'release').map(([, j]) => JSON.stringify(j.strategy ?? {}) + JSON.stringify(j.env ?? {})).join('\n');
	const signs = rs.filter(s => /\bcosign\s+sign\b/.test(runs(s.step)));
	if (signs.length === 0) out.push('sg01: no cosign sign step in the release job');
	for (const s of signs) {
		for (const line of runs(s.step).split('\n').filter(l => /\bcosign\s+sign\b/.test(l))) {
			if (/--key\b/.test(line)) out.push(`sg01: ${where(s.id, s.step, s.index)} signs with a key, not keyless: ${line.trim()}`);
			if (!/--yes\b|\s-y\b/.test(line)) out.push(`sg01: ${where(s.id, s.step, s.index)} cosign sign without --yes: ${line.trim()}`);
			const refs = line.split(/\s+/).filter(t => /ghcr\.io\/|\$\{?\{?\s*(env|matrix|steps|needs)\.|^"?\$[A-Za-z_]/.test(t) && !t.startsWith('-'));
			if (refs.length === 0) out.push(`sg01: ${where(s.id, s.step, s.index)} names no image reference: ${line.trim()}`);
			for (const r of refs) if (!/@sha256:|@\$\{\{|@\$[A-Za-z_{]/.test(r)) out.push(`sg01: ${where(s.id, s.step, s.index)} signs ${r}, not a digest reference (@sha256:...)`);
		}
	}
	for (const img of ['notestead-web', 'notestead-headless']) if (!relText.includes(img)) out.push(`sg02: the release job never names ${img}`);
	// R-M5-S3 §7: each image's pushed index digest is signed (the index holds the per-arch images and BuildKit's attestation manifests).
	// Seam R10: the index digest is named as such (a variable or output whose name contains "index"), or a literal sha256.
	const signLines = signs.flatMap(s => logicalLines(runs(s.step)).filter(l => /\bcosign\s+sign\b/.test(l)));
	for (const img of ['notestead-web', 'notestead-headless']) {
		const onIndex = signLines.some(l => new RegExp(`${img}@(sha256:[0-9a-f]{64}|[^\\s"']*index[^\\s"']*)`, 'i').test(l));
		if (!onIndex) out.push(`sg02: no cosign sign on ${img}'s index digest (a ${img}@<index digest> reference; seam R10)`);
	}
	const attests = rs.filter(s => /^actions\/attest(-build-provenance)?@/.test(s.step.uses ?? ''));
	if (attests.length === 0) out.push('sg03: no actions/attest-build-provenance step in the release job');
	for (const s of attests) {
		const wth = s.step.with ?? {};
		if (!('subject-digest' in wth)) out.push(`sg03: ${where(s.id, s.step, s.index)} has no subject-digest`);
		if (String(wth['push-to-registry']) !== 'true') out.push(`sg03: ${where(s.id, s.step, s.index)} does not push the attestation to the registry (push-to-registry: true)`);
	}
	for (const s of rs) {
		for (const line of skopeoPushLines(runs(s.step))) {
			if (!/--all\b|--multi-arch[ =]all\b/.test(line)) out.push(`sg04: ${where(s.id, s.step, s.index)} copies only one platform (no --all / --multi-arch all), dropping the attestation manifests: ${line.trim()}`);
			if (!/--preserve-digests\b/.test(line)) out.push(`sg04: ${where(s.id, s.step, s.index)} may change the digest it pushes (no --preserve-digests): ${line.trim()}`);
		}
	}
	if (!rs.some(s => publishingReasons(s.step).includes('image push'))) out.push('sg04: the release job pushes no image');
	const installer = rs.find(s => /^sigstore\/cosign-installer@/.test(s.step.uses ?? ''));
	const pinnedCosign = pinnedTools.cosign as { version?: string; assets?: Record<string, { sha256?: string }> } | undefined;
	const pinnedOk = pinnedCosign && /^\d+\.\d+\.\d+$/.test(pinnedCosign.version ?? '') && ['x64', 'arm64'].every(a => /^[0-9a-f]{64}$/.test(pinnedCosign.assets?.[a]?.sha256 ?? ''));
	if (installer) {
		if (!/^v\d+\.\d+\.\d+$/.test(String(installer.step.with?.['cosign-release'] ?? ''))) out.push(`sg05: ${where(installer.id, installer.step, installer.index)} does not pin cosign-release to an exact vX.Y.Z`);
	} else if (!pinnedOk) out.push('sg05: cosign is neither installed by sigstore/cosign-installer with an exact cosign-release nor pinned in .github/scripts/pinned-tools.json (version and sha256 per arch)');
	return out;
};

// ---- C3 and C4 (review M5-S3-r1): the order inside the release job ----
// A line of a release-job step, with its position (step index, then line index) so lines of different steps compare in run order.
interface JobLine { id: string; index: number; step: Step; line: string; at: number; script: string; lineNo: number }
const jobLines = (w: Workflow, id: string): JobLine[] => ((w.jobs ?? {})[id].steps ?? []).flatMap((step, index) => {
	const script = runs(step);
	return logicalLines(script).map((line, lineNo) => ({ id, index, step, line, at: index * 100000 + lineNo, script, lineNo }));
});
const releaseJobIds = (w: Workflow): string[] => jobs(w).filter(([, j]) => environmentOf(j) === 'release').map(([id]) => id);
const imageNames = ['notestead-web', 'notestead-headless'];
// The images a line names: notestead-web / notestead-headless literally, or notestead-${v} where an earlier `for v in ...` lists them.
const imagesNamed = (line: string, script: string): string[] => {
	const out = imageNames.filter(n => new RegExp(`${n}(?![\\w-])`).test(line));
	for (const m of line.matchAll(/notestead-\$\{?([A-Za-z_]\w*)\}?/g)) {
		const loop = logicalLines(script).find(l => new RegExp(`\\bfor\\s+${m[1]}\\s+in\\b`).test(l));
		const list = loop ? loop.replace(/^.*?\bin\b/, '') : '';
		for (const n of ['web', 'headless']) if (new RegExp(`(^|[\\s"'])${n}([\\s"';]|$)`).test(list)) out.push(`notestead-${n}`);
	}
	return [...new Set(out)];
};
const unquote = (t: string): string => t.trim().replace(/^["']|["']$/g, '');
// The exact version tag, provably: $VERSION / ${VERSION}, env.VERSION or a job output named version, or a literal X.Y.Z(-rc.N).
// Anything else (a loop over the computed tags, latest, X.Y, joplinX.Y, an unknown variable) counts as floating: fail closed.
const exactTag = /^(\$\{?VERSION\}?|\$\{\{\s*(env\.VERSION|needs\.[\w-]+\.outputs\.version)\s*\}\}|\d+\.\d+\.\d+(-rc\.\d+)?)$/i;
const tagKind = (jl: JobLine, w: Workflow): 'exact' | 'floating' => {
	const dest = unquote(lastWord(jl.line));
	const name = dest.replace(/^docker:\/\//, '').split('/').pop() ?? '';
	if (name.includes('@') && !name.includes(':')) return 'exact';
	const tag = unquote(name.slice(name.indexOf(':') + 1));
	if (exactTag.test(tag)) return 'exact';
	const v = /^\$\{?([A-Za-z_]\w*)\}?$/.exec(tag);
	if (!v) return 'floating';
	const before = logicalLines(jl.script).slice(0, jl.lineNo);
	if (before.some(l => new RegExp(`\\bfor\\s+${v[1]}\\s+in\\b`).test(l))) return 'floating';
	const assigned = [...before].reverse().map(l => new RegExp(`^\\s*(?:export\\s+|local\\s+|readonly\\s+)?${v[1]}=(.*)$`).exec(l)).find(m => m);
	if (assigned) return exactTag.test(unquote(assigned[1])) ? 'exact' : 'floating';
	const env = { ...((w.jobs ?? {})[jl.id].env ?? {}), ...(jl.step.env ?? {}) } as Record<string, unknown>;
	if (typeof env[v[1]] === 'string') return exactTag.test(unquote(env[v[1]] as string)) ? 'exact' : 'floating';
	return 'floating';
};
const signLine = /\bcosign\s+sign(?![-\w])/;

// rw-ftag (C3): per image, the exact version tag is pushed first, then the index digest is signed, and only then are the floating tags
// (latest, X.Y, joplinX.Y, X) pushed, so a floating tag never points at an unsigned image. A push whose tag is not provably the exact
// version counts as floating. Its control: the floating tags are pushed at all (after signing).
export const floatingTagFindings = (w: Workflow): Findings => {
	const out: Findings = [];
	for (const id of releaseJobIds(w)) {
		const lines = jobLines(w, id);
		const pushes = lines.filter(jl => skopeoPushLines(jl.line).length > 0 || /\b(crane|oras)\s+(copy|cp|tag|push)\b|\bregctl\s+(image\s+copy|tag)\b|\b(docker|podman)\s+(image\s+)?push\b/.test(jl.line));
		for (const img of imageNames) {
			const signs = lines.filter(jl => signLine.test(jl.line) && imagesNamed(jl.line, jl.script).includes(img)).map(jl => jl.at);
			if (signs.length === 0) continue;
			const mine = pushes.filter(jl => imagesNamed(jl.line, jl.script).includes(img)).map(jl => ({ jl, kind: tagKind(jl, w) }));
			const firstSign = Math.min(...signs);
			const lastSign = Math.max(...signs);
			if (!mine.some(p => p.kind === 'exact' && p.jl.at < firstSign)) out.push(`rw-ftag: ${id}: no push of ${img}'s exact version tag before it is signed`);
			for (const p of mine.filter(x => x.kind === 'floating' && x.jl.at < lastSign)) out.push(`rw-ftag: ${where(id, p.jl.step, p.jl.index)} pushes ${img} under a floating tag (or one not provably the exact version) before ${img} is signed: ${p.jl.line.trim()}`);
			if (!mine.some(p => p.kind === 'floating' && p.jl.at > lastSign)) out.push(`rw-ftag: control: ${id} never pushes ${img}'s floating tags after signing`);
		}
	}
	return out;
};

// rw-vfy (C4): before the un-draft step, and after signing and attesting, the release job verifies what it published, per image, on the
// index digest: `cosign verify` with this repository's release.yml as the keyless identity and GitHub's OIDC issuer, and
// `gh attestation verify oci://...` bound to this repository. Each fails the run on error: a plain command line (no ||, &&, ;, &, if),
// no continue-on-error, no `set +e`, no shell without -e, a pipe only under pipefail, no --insecure-* flag. Seam R10: the digest is
// named as an index digest (a variable or output with "index" in its name) or a literal sha256.
export const releaseIssuer = 'https://token.actions.githubusercontent.com';
const repoRef = (v: string): boolean => /thescriptingguy\/(notestead|joplin-web-app)(?![\w-])/i.test(v) || /\$\{?GITHUB_REPOSITORY\}?|\$\{\{\s*github\.repository\s*\}\}/.test(v);
const flagValue = (line: string, flags: string): string[] =>
	[...line.matchAll(new RegExp(`(?:^|\\s)(?:${flags})(?:=|\\s+)("[^"]*"|'[^']*'|\\S+)`, 'g'))].map(m => unquote(m[1]));
const onIndex = (line: string): boolean => /notestead-[^\s"'@]*@(sha256:[0-9a-f]{64}|[^\s"']*index[^\s"']*)/i.test(line);
const failsClosed = (w: Workflow, jl: JobLine, verb: RegExp): string[] => {
	const out: string[] = [];
	const t = jl.line.trim();
	const j = (w.jobs ?? {})[jl.id] as Job & { 'continue-on-error'?: unknown };
	const st = jl.step as Step & { 'continue-on-error'?: unknown; shell?: unknown };
	if (!new RegExp(`^${verb.source}`).test(t)) out.push('is not a plain command line (it starts with something else: if, !, a variable, a subshell)');
	if (/\|\||&&|;|&\s*$/.test(t)) out.push('is joined with ||, &&, ; or & (its failure does not stop the step)');
	if (/(^|[^|])\|([^|]|$)/.test(t) && !/\bpipefail\b/.test(jl.script) && !/pipefail/.test(String(st.shell ?? ''))) out.push('is piped without pipefail');
	if (logicalLines(jl.script).slice(0, jl.lineNo).some(l => /\bset\s+\+\w*e/.test(l))) out.push('follows set +e');
	if (st.shell !== undefined && /\{0\}/.test(String(st.shell)) && !/(^|\s)-\w*e/.test(String(st.shell)) && !/\bset\s+-\w*e/.test(jl.script)) out.push(`runs in shell ${JSON.stringify(st.shell)} without -e`);
	if (st['continue-on-error'] !== undefined && st['continue-on-error'] !== false) out.push('is in a step with continue-on-error');
	if (j['continue-on-error'] !== undefined && j['continue-on-error'] !== false) out.push('is in a job with continue-on-error');
	if (/--insecure-|--allow-insecure/.test(t)) out.push('uses an --insecure-* flag');
	return out;
};
export const verifyFindings = (w: Workflow): Findings => {
	const out: Findings = [];
	const ran = new Set(simulate(w, positive).steps.filter(s => s.ran).map(s => `${s.job}#${s.index}`));
	for (const id of releaseJobIds(w)) {
		const lines = jobLines(w, id);
		const steps = (w.jobs ?? {})[id].steps ?? [];
		const und = steps.map((st, i) => (undraft(st) ? i : -1)).filter(i => i >= 0);
		const firstUndraft = und.length > 0 ? Math.min(...und) : Number.POSITIVE_INFINITY;
		for (const img of imageNames) {
			const signs = lines.filter(jl => signLine.test(jl.line) && imagesNamed(jl.line, jl.script).includes(img)).map(jl => jl.at);
			const attests = steps.map((st, i) => (/^actions\/attest(-build-provenance)?@/.test(st.uses ?? '') && String(st.with?.['subject-name'] ?? '').includes(img) ? i * 100000 : -1)).filter(i => i >= 0);
			const after = Math.max(-1, ...signs, ...attests);
			const kinds: [string, RegExp, (l: string) => string[]][] = [
				['cosign verify', /cosign\s+verify(?![-\w])/, l => {
					const p: string[] = [];
					const ids = flagValue(l, '--certificate-identity|--certificate-identity-regexp').map(v => v.replace(/\\/g, ''));
					if (!ids.some(v => /\/\.github\/workflows\/release\.yml/.test(v) && repoRef(v))) p.push('has no --certificate-identity(-regexp) naming this repository\'s .github/workflows/release.yml');
					if (!flagValue(l, '--certificate-oidc-issuer').includes(releaseIssuer)) p.push(`has no --certificate-oidc-issuer ${releaseIssuer}`);
					return p;
				}],
				['gh attestation verify', /gh\s+attestation\s+verify\b/, l => {
					const p: string[] = [];
					if (!/oci:\/\/ghcr\.io\//.test(l)) p.push('does not verify an oci://ghcr.io/ reference');
					if (!flagValue(l, '-R|--repo').some(repoRef)) p.push('is not bound to this repository (-R/--repo)');
					return p;
				}],
			];
			for (const [what, verb, checks] of kinds) {
				const found = lines.filter(jl => verb.test(jl.line) && imagesNamed(jl.line, jl.script).includes(img) && onIndex(jl.line));
				if (found.length === 0) { out.push(`rw-vfy: ${id}: no ${what} of ${img}'s index digest`); continue; }
				for (const jl of found) {
					const w0 = `rw-vfy: ${where(id, jl.step, jl.index)}: ${what} of ${img}`;
					for (const p of [...checks(jl.line), ...failsClosed(w, jl, verb)]) out.push(`${w0} ${p}`);
					if (jl.at < after) out.push(`${w0} runs before ${img} is signed and attested`);
					if (jl.index >= firstUndraft) out.push(`${w0} runs at or after the un-draft step (step ${firstUndraft})`);
					if (!ran.has(`${id}#${jl.index}`)) out.push(`${w0} does not run in [${positive.name}]`);
				}
			}
		}
	}
	return out;
};

// np (M5-AC7): npm trusted publishing with provenance, of the tarball the gate checked.
const semverAtLeast = (v: string, min: [number, number, number]): boolean => {
	const p = v.split('.').map(Number);
	for (let i = 0; i < 3; i++) if (p[i] !== min[i]) return p[i] > min[i];
	return true;
};
export const npmFindings = (w: Workflow): Findings => {
	const out: Findings = [];
	const rs = releaseSteps(w);
	const pubs = rs.filter(s => /\bnpm\s+publish\b(?![^\n]*--dry-run)/.test(runs(s.step)));
	if (pubs.length === 0) out.push('np01: no npm publish step in the release job');
	for (const s of pubs) {
		const env = { ...((w.jobs ?? {})[s.id].env ?? {}), ...(s.step.env ?? {}) } as Record<string, unknown>;
		for (const line of runs(s.step).split('\n').filter(l => /\bnpm\s+publish\b/.test(l))) {
			const provenance = /--provenance\b/.test(line) || String(env.NPM_CONFIG_PROVENANCE) === 'true';
			if (!provenance) out.push(`np01: ${where(s.id, s.step, s.index)} publishes without provenance: ${line.trim()}`);
			if (!/--access[ =]public\b/.test(line)) out.push(`np01: ${where(s.id, s.step, s.index)} has no --access public: ${line.trim()}`);
			if (!/--tag[ =]\S*\$/.test(line)) out.push(`np01: ${where(s.id, s.step, s.index)} does not set --tag from the computed npm dist-tag: ${line.trim()}`);
			if (!/\.tgz\b|\$\{?[A-Za-z_]*(TGZ|TARBALL)/i.test(line)) out.push(`np02: ${where(s.id, s.step, s.index)} does not publish a packed .tgz: ${line.trim()}`);
		}
	}
	const npmPins = rs.flatMap(s => [...runs(s.step).matchAll(/\bnpm@(\d+\.\d+\.\d+)\b/g)].map(m => m[1]));
	if (npmPins.length === 0) out.push('np03: the release job does not install an exact npm (npm@X.Y.Z, >= 11.5.1 for trusted publishing)');
	for (const v of npmPins) if (!semverAtLeast(v, [11, 5, 1])) out.push(`np03: npm@${v} is older than 11.5.1 (trusted publishing)`);
	// The tarball the gate checked is the one published: the pack job's uploaded artifact is downloaded by the gate and the release job.
	const uploads = new Map<string, string>();
	const downloads = new Map<string, Set<string>>();
	for (const [id, j] of jobs(w)) {
		for (const st of j.steps ?? []) {
			const name = st.with?.name;
			if (/^actions\/upload-artifact@/.test(st.uses ?? '') && typeof name === 'string') uploads.set(name, id);
			if (/^actions\/download-artifact@/.test(st.uses ?? '') && typeof name === 'string') downloads.set(name, (downloads.get(name) ?? new Set()).add(id));
		}
	}
	const packJob = jobs(w).find(([, j]) => (j.steps ?? []).some(st => /\byarn\b[^\n]*\bpack\b/.test(runs(st))));
	if (!packJob) out.push('np04: no job runs corepack yarn pack');
	else {
		const art = [...uploads].find(([, id]) => id === packJob[0])?.[0];
		if (!art) out.push(`np04: the pack job ${packJob[0]} uploads no artifact`);
		else {
			const users = downloads.get(art) ?? new Set();
			const gateJobs = jobs(w).filter(([, j]) => (j.steps ?? []).some(st => /\bcheck:prepublish\s+npm\b/.test(runs(st)))).map(([id]) => id);
			if (gateJobs.length === 0) out.push('np04: no job runs check:prepublish npm');
			for (const g of gateJobs) if (g !== packJob[0] && !users.has(g)) out.push(`np04: the gate job ${g} does not download the packed artifact ${art}`);
			for (const id of new Set(pubs.map(p => p.id))) if (!users.has(id)) out.push(`np04: the release job ${id} does not download the packed artifact ${art}`);
		}
	}
	return out;
};

const jobsRunning = (w: Workflow, re: RegExp): string[] => jobs(w).filter(([, j]) => (j.steps ?? []).some(st => re.test(runs(st)))).map(([id]) => id);

// rw-ver (M5-S1 lead M1), rw-tags, rw-sbom, rw-assets: the release passes its version everywhere and checks before it publishes.
export const pipelineFindings = (w: Workflow, images: Workflow): Findings => {
	const out: Findings = [];
	const releaseIds = jobs(w).filter(([, j]) => environmentOf(j) === 'release').map(([id]) => id);
	const before = new Set(releaseIds.flatMap(id => [...ancestors(w, id)]));
	const upstreamOfRelease = (what: string, ids: string[]): void => {
		if (ids.length === 0) out.push(`${what}: no job runs it`);
		for (const r of releaseIds) if (!ids.some(i => before.has(i) || i === r)) out.push(`${what}: the release job ${r} does not need (directly or not) a job that runs it`);
	};
	// images.yml takes the release version and passes it to build-image.ts --version.
	const call = (triggerMap(images).workflow_call ?? {}) as { inputs?: Record<string, unknown> };
	if (!call.inputs || !('version' in call.inputs)) out.push('rw-ver: images.yml declares no workflow_call input `version`');
	const buildLines = jobs(images).flatMap(([, j]) => (j.steps ?? []).flatMap(st => runs(st).split('\n').filter(l => /packaging\/images\/build-image\.ts\b/.test(l))));
	if (buildLines.length === 0) out.push('rw-ver: images.yml never runs packaging/images/build-image.ts');
	const imagesText = JSON.stringify(images);
	if (!buildLines.some(l => /--version\b/.test(l)) && !/"--version"/.test(imagesText)) out.push('rw-ver: images.yml runs build-image.ts without --version');
	if (!/inputs\.version/.test(imagesText)) out.push('rw-ver: images.yml never reads inputs.version');
	for (const [id, j] of jobs(w).filter(([, j]) => j.uses === './.github/workflows/images.yml')) {
		const v = j.with?.version;
		if (typeof v !== 'string' || !/\$\{\{\s*needs\.[\w-]+\.outputs\.[\w.-]+\s*\}\}/.test(v)) out.push(`rw-ver: ${id} calls images.yml without with.version from a job output (got ${JSON.stringify(v ?? null)})`);
	}
	const gateLines = jobs(w).flatMap(([id, j]) => (j.steps ?? []).flatMap(st => runs(st).split('\n').filter(l => /\bcheck:prepublish\b/.test(l)).map(l => [id, l] as const)));
	for (const kind of ['npm', 'bundle', 'web-image', 'headless-image']) if (!gateLines.some(([, l]) => new RegExp(`check:prepublish\\s+["']?${kind}\\b`).test(l))) out.push(`rw-ver: check:prepublish ${kind} never runs`);
	for (const [id, l] of gateLines) if (!/--release-version[ =]/.test(l)) out.push(`rw-ver: ${id} runs check:prepublish without --release-version: ${l.trim()}`);
	upstreamOfRelease('rw-ver (check:prepublish)', jobsRunning(w, /\bcheck:prepublish\b/));
	const tagJobs = jobsRunning(w, /\brelease:tags\b/);
	upstreamOfRelease('rw-tags (release:tags)', tagJobs);
	const tagLines = jobs(w).flatMap(([, j]) => (j.steps ?? []).flatMap(st => runs(st).split('\n').filter(l => /\brelease:tags\b/.test(l))));
	if (tagLines.length > 0 && !tagLines.some(l => /--previous-minor\b/.test(l) && /--previous-version\b/.test(l))) out.push('rw-tags: release:tags never runs with --previous-version and --previous-minor (the D7 bump check needs the previous release)');
	upstreamOfRelease('rw-sbom (release:npm-sbom)', jobsRunning(w, /\brelease:npm-sbom\b/));
	const sbomCheck = jobsRunning(w, /\bcheck:image\s+sbom\b[^\n]*--workspace[ =]notestead-mcp\b/);
	upstreamOfRelease('rw-sbom (check:image sbom --workspace notestead-mcp)', sbomCheck);
	upstreamOfRelease('rw-assets (release:assets)', [...jobsRunning(w, /\brelease:assets\b/)]);
	const notes = jobsRunning(w, /\brelease:notes\b/);
	if (notes.length === 0) out.push('rw-notes: no job runs release:notes');
	for (const id of notes) if (!releaseIds.includes(id) && !releaseIds.some(r => ancestors(w, r).has(id))) out.push(`rw-notes: ${id} runs release:notes but the release job does not use it`);
	if (!jobs(w).some(([, j]) => (j.steps ?? []).some(st => /\brelease:notes\b[^\n]*--digest\b/.test(runs(st))))) out.push('rw-notes: release:notes never gets the pushed digests (--digest)');
	// The release job uploads assets to the draft and un-drafts last.
	for (const r of releaseIds) {
		const steps = (w.jobs ?? {})[r].steps ?? [];
		const pubIdx = steps.map((st, i) => [st, i] as const).filter(([st]) => publishingReasons(st).length > 0).map(([, i]) => i);
		const und = steps.map((st, i) => [st, i] as const).filter(([st]) => undraft(st)).map(([, i]) => i);
		if (!steps.some(st => /\bgh\s+release\s+upload\b/.test(runs(st)))) out.push(`rw-assets: ${r} uploads no asset to the draft release (gh release upload)`);
		if (und.length !== 1) out.push(`rw-assets: ${r} has ${und.length} un-draft steps, not exactly one`);
		else if (pubIdx.some(i => i > und[0])) out.push(`rw-assets: ${r} publishes after the release is un-drafted (step ${Math.max(...pubIdx)} after ${und[0]}); immutable releases need draft → upload → publish`);
	}
	return out;
};
