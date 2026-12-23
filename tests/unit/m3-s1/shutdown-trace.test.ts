// M3-S1 finding F2 (docs/test-plans/M3-S1.md): the shutdown-trace analysis replayed on the two saved CI traces that
// failed `ac2-sigterm-syncing` on x64, and on mutations of them that must still fail.
//   - ci 51320423126: the `sync` child read `Z` for 179.5 ms (the thread-group leader, its other threads still exiting);
//   - ci 50783072839: one read gave the `sync` child ppid 0 (the kernel's value while the task is being released).
// Both supervisors reaped their children by the suite's two proofs (see the plan). The saved files are the suite's own
// reports (tests/fixtures/m3-s1/traces/), one record per CLI process; `eventsOf` turns a record back into the tracer
// events it summarises. These traces predate the thread count, so their zombie reads carry none.
import { describe, expect, test } from '@jest/globals';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { findRepoRoot } from '../../support/repoRoot.ts';
import { lifetimes, shutdownFindings } from '../../support/shutdownTrace.ts';
import type { TraceEvent } from '../../support/shutdownTrace.ts';

interface SavedCli {
	pid: number;
	command: string;
	ppids: number[];
	first: number;
	gone?: number;
	zombieFrom?: number;
}

interface SavedTrace {
	signalledAt: number;
	supervisorPid: number;
	initPid: number;
	cli: SavedCli[];
}

const traces = join(findRepoRoot(), 'tests', 'fixtures', 'm3-s1', 'traces');
const load = (name: string): SavedTrace => JSON.parse(readFileSync(join(traces, name), 'utf8')) as SavedTrace;
const syncing51320423126 = load('ci-51320423126-x64-ac2-syncing-trace.json');
const syncing50783072839 = load('ci-50783072839-x64-ac2-syncing-trace.json');

const limits = { zombieToleranceMs: 100, shutdownBudgetMs: 10_000 };

// The events a saved record summarises: the first read (its first parent), the first zombie read, any later parent read
// (placed between the zombie read and the end: the record keeps the value, not its time), and the end.
const eventsOf = (c: SavedCli, zombieThreads?: number): TraceEvent[] => {
	const argv = ['node', '/app/node_modules/.bin/joplin', '--profile', '/data/profile', ...c.command.split(' ')];
	const out: TraceEvent[] = [{ e: 'P', t: c.first, pid: c.pid, ppid: c.ppids[0], state: 'S', argv, threads: 11 }];
	if (c.zombieFrom !== undefined) out.push({ e: 'P', t: c.zombieFrom, pid: c.pid, ppid: c.ppids[0], state: 'Z', argv: [], ...(zombieThreads === undefined ? {} : { threads: zombieThreads }) });
	const end = c.gone ?? c.first + 60_000;
	const lateFrom = c.zombieFrom ?? c.first;
	c.ppids.slice(1).forEach((ppid, i) => out.push({ e: 'P', t: lateFrom + ((end - lateFrom) * (i + 1)) / (c.ppids.length + 1), pid: c.pid, ppid, state: 'Z', argv: [] }));
	if (c.gone !== undefined) out.push({ e: 'G', t: c.gone, pid: c.pid });
	return out;
};

const judge = (trace: SavedTrace, events: TraceEvent[]) => shutdownFindings(lifetimes(events.sort((a, b) => a.t - b.t)), { supervisorPid: trace.supervisorPid, signalledAt: trace.signalledAt, ...limits });

describe('M3-S1 F2: the shutdown-trace analysis on saved CI traces', () => {
	describe('the two real x64 traces pass the three shutdown checks', () => {
		test('st-01 ci 51320423126: the 179.5 ms `Z` read of the `sync` leader carries no thread count, so no zombie clock starts; no foreign parent; every child gone within the budget', () => {
			const f = judge(syncing51320423126, syncing51320423126.cli.flatMap(c => eventsOf(c)));
			expect({ foreignParents: f.foreignParents, unreapedZombies: f.unreapedZombies, notGoneInBudget: f.notGoneInBudget }).toEqual({ foreignParents: [], unreapedZombies: [], notGoneInBudget: [] });
			// These traces predate the thread count: the live suite refuses such a read (st-09), the replay names it.
			expect(f.zombieThreadsMissing).toEqual([21215]);
		});

		test('st-02 ci 50783072839: the ppid 0 read is the release instant, not a parent; the 13.7 ms zombie and every end are in bounds', () => {
			const f = judge(syncing50783072839, syncing50783072839.cli.flatMap(c => eventsOf(c)));
			expect({ foreignParents: f.foreignParents, unreapedZombies: f.unreapedZombies, notGoneInBudget: f.notGoneInBudget }).toEqual({ foreignParents: [], unreapedZombies: [], notGoneInBudget: [] });
			expect(f.zombieThreadsMissing).toEqual([8269, 8287]);
		});
	});

	describe('mutations of them still fail', () => {
		const sync = syncing51320423126.cli.find(c => c.command === 'sync') as SavedCli;
		const others = syncing51320423126.cli.filter(c => c !== sync).flatMap(c => eventsOf(c));

		test('st-03 the same 179.5 ms, read as a one-thread (reapable) zombie: an unreaped zombie', () => {
			const f = judge(syncing51320423126, [...others, ...eventsOf(sync, 1)]);
			expect(f.unreapedZombies).toEqual([{ pid: sync.pid, zombieFrom: sync.zombieFrom, gone: sync.gone }]);
		});

		test('st-04 a one-thread zombie that is never reaped: an unreaped zombie, and not gone within the budget', () => {
			const f = judge(syncing51320423126, [...others, ...eventsOf({ ...sync, gone: undefined }, 1)]);
			expect({ zombies: f.unreapedZombies.map(z => z.pid), notGone: f.notGoneInBudget.map(z => z.pid) }).toEqual({ zombies: [sync.pid], notGone: [sync.pid] });
		});

		test('st-05 a leader stuck at `Z` with live threads, never gone: the zombie clock never starts, so the stop-budget backstop catches it', () => {
			const f = judge(syncing51320423126, [...others, ...eventsOf({ ...sync, gone: undefined }, 4)]);
			expect({ zombies: f.unreapedZombies, notGone: f.notGoneInBudget.map(z => z.pid) }).toEqual({ zombies: [], notGone: [sync.pid] });
		});

		test('st-06 an orphan re-parented to the init: a foreign parent', () => {
			const f = judge(syncing50783072839, syncing50783072839.cli.flatMap(c => eventsOf(c.command === 'sync' ? { ...c, ppids: [syncing50783072839.supervisorPid, syncing50783072839.initPid] } : c)));
			expect(f.foreignParents).toEqual([{ pid: 8287, ppids: [8211, 8209] }]);
		});
	});

	describe('the new-format reads', () => {
		const t0 = 1_000_000;
		const p = (t: number, extra: Partial<TraceEvent>): TraceEvent => ({ e: 'P', t: t0 + t, pid: 42, ppid: 7, argv: [], ...extra });
		const run = (events: TraceEvent[]) => shutdownFindings(lifetimes(events), { supervisorPid: 7, signalledAt: t0, ...limits });

		test('st-07 the mechanism of F2: `Z` with 5 threads for 170 ms, then 1 thread, reaped 5 ms later: no unreaped zombie', () => {
			const f = run([p(0, { state: 'S', threads: 11 }), p(40, { state: 'Z', threads: 5 }), p(210, { state: 'Z', threads: 1 }), { e: 'G', t: t0 + 215, pid: 42 }]);
			expect({ zombies: f.unreapedZombies, missing: f.zombieThreadsMissing }).toEqual({ zombies: [], missing: [] });
		});

		test('st-08 `Z` with 1 thread for 150 ms before the reap: an unreaped zombie (the 100 ms tolerance is unchanged)', () => {
			const f = run([p(0, { state: 'S', threads: 11 }), p(40, { state: 'Z', threads: 5 }), p(60, { state: 'Z', threads: 1 }), { e: 'G', t: t0 + 210, pid: 42 }]);
			expect(f.unreapedZombies).toEqual([{ pid: 42, zombieFrom: t0 + 60, gone: t0 + 210 }]);
		});

		test('st-09 a zombie read without a thread count is named (the live suite requires none)', () => {
			const f = run([p(0, { state: 'S', threads: 11 }), p(40, { state: 'Z' }), { e: 'G', t: t0 + 60, pid: 42 }]);
			expect(f.zombieThreadsMissing).toEqual([42]);
		});

		test('st-10 a ppid 0 read on a live process is not a release: it counts as a foreign parent', () => {
			const f = run([p(0, { state: 'S', threads: 11 }), p(20, { state: 'S', threads: 11, ppid: 0 }), { e: 'G', t: t0 + 60, pid: 42 }]);
			expect(f.foreignParents).toEqual([{ pid: 42, ppids: [7, 0] }]);
		});
	});
});
