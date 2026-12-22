// Runs tests/harness/tools/upstream-file-oracle.ts (upstream's own POST /notes media path at the pin, in plain Node) for a list of
// request notes: which files the pinned CLI would copy from the disk for each. See that file's header.
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { findRepoRoot } from '../../support/repoRoot.ts';

export interface OracleAnswer {
	libVersion: string;
	// Per note: the paths upstream copies, or the error upstream throws before any download.
	results: (string[] | { error: string })[];
}

export const upstreamCopies = (notes: Record<string, unknown>[]): OracleAnswer => {
	const root = findRepoRoot();
	const r = spawnSync(process.execPath, [join(root, 'tests', 'harness', 'tools', 'upstream-file-oracle.ts')], { cwd: root, input: JSON.stringify(notes), encoding: 'utf8', timeout: 120_000, killSignal: 'SIGKILL' });
	if (r.status !== 0) throw new Error(`the upstream oracle failed (status ${String(r.status)}, signal ${String(r.signal)}): ${(r.stderr ?? '').slice(0, 2000)}`);
	return JSON.parse(r.stdout) as OracleAnswer;
};
