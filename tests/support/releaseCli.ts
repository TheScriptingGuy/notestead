// Runs the M5-S3 release helpers as the workflow does (`corepack yarn release:<name> …`, seams R3-R6 of docs/test-plans/M5-S3.md;
// ci-cd's code under packaging/release/). A helper that does not exist yet fails as a missing feature, naming the script, never as
// a harness error. Output is kept whole for the row to judge; no helper here reads or prints a secret.
// Shared by Jest (CommonJS through ts-jest): no __dirname, no import.meta.
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { findRepoRoot } from './repoRoot.ts';

export const repo = findRepoRoot();

export interface CliRun { status: number | null; stdout: string; stderr: string; output: string }

export const requireScript = (name: string, ac: string): void => {
	const scripts = (JSON.parse(readFileSync(join(repo, 'package.json'), 'utf8')) as { scripts?: Record<string, string> }).scripts ?? {};
	if (scripts[name] === undefined) throw new Error(`Missing feature (${ac}): package.json has no script ${JSON.stringify(name)} (seam of docs/test-plans/M5-S3.md)`);
};

export const runRelease = (name: string, ac: string, args: string[], opts: { cwd?: string; env?: Record<string, string> } = {}): CliRun => {
	requireScript(name, ac);
	const r = spawnSync('corepack', ['yarn', name, ...args], {
		cwd: opts.cwd ?? repo,
		encoding: 'utf8',
		env: { ...process.env, FORCE_COLOR: '0', COREPACK_ENABLE_DOWNLOAD_PROMPT: '0', ...(opts.env ?? {}) },
		timeout: 5 * 60_000,
		killSignal: 'SIGKILL',
		maxBuffer: 64 * 1024 * 1024,
	});
	if (r.error) throw r.error;
	return { status: r.status, stdout: r.stdout, stderr: r.stderr, output: `${r.stdout}\n${r.stderr}` };
};

// The row's view of a run: the exit status and the output when it is not what the row expects, so a failure shows why.
export const shown = (r: CliRun, expected: number): { status: number | null; output?: string } => (r.status === expected ? { status: r.status } : { status: r.status, output: r.output.slice(-4000) });
