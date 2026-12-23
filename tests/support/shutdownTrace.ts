// The analysis of the M3-S1 process traces (docs/test-plans/M3-S1.md, M3-AC2; findings F1 and F2). It is pure, so the
// contract suite (tests/contract/m3-s1/shutdown.test.ts) and the unit replay of saved CI traces
// (tests/unit/m3-s1/shutdown-trace.test.ts) judge a trace with the same code.
// The tracers (tests/fixtures/m3-s1/host-trace.mjs, tests/fixtures/m3-s1/in-container/proc-trace.mjs) stream one JSON
// event per change; `lifetimes` folds them into one record per process, and `shutdownFindings` lists what breaks
// M3-AC2's "stopped cleanly, no orphan, no zombie" for the CLI children.
// Finding F2 (two x64 CI failures, both with the supervisor proven to have reaped its child):
//   - a multi-threaded child's thread-group leader reads `Z` as soon as its main thread exits, but the parent is
//     notified, and can reap it, only once every other thread has exited. So the zombie clock starts at the first `Z`
//     read with a thread count of 1 (`reapableFrom`), not at the first `Z` read. A never-reaped zombie reads `Z` with
//     1 thread, so it still starts the clock;
//   - the kernel reports ppid 0 only while the task is being released (`pid_alive()` false, fs/proc/array.c), so a
//     ppid 0 read in a dead state (`Z` or `X`) is the release instant (`releasedAt`), not a parent. A ppid 0 read on a
//     live process still counts as a foreign parent;
//   - a child that never becomes a reapable zombie never starts the clock, so the stop-budget backstop
//     (`notGoneInBudget`) stays: every CLI child must be gone within the budget.

export interface TraceEvent {
	e: 'P' | 'G' | 'S' | 'E' | 'F';
	t: number;
	pid: number;
	ppid?: number;
	state?: string;
	argv?: string[];
	// on "P": the process's thread count (/proc/<pid>/stat field 20, num_threads)
	threads?: number;
	// host tracer, on "G": the last read that found the process running (not a zombie)
	lastAlive?: number;
	// host tracer, on "G", from the process's last read (CPU ticks): its own and its reaped children's (cpu), its reaped
	// children's only (ccpu), and ccpu when the shutdown mode began (ccpuAtFast)
	cpu?: number;
	ccpu?: number;
	ccpuAtFast?: number;
}

export interface Lifetime {
	pid: number;
	argv: string[];
	ppids: number[];
	first: number;
	gone?: number;
	// the first `Z` read (reported, not judged)
	zombieFrom?: number;
	// the first `Z` read with a thread count of 1: from then on only the parent's reap is missing
	reapableFrom?: number;
	// a `Z` read carried no thread count (a trace from before F2's tracer change)
	zombieThreadsMissing?: boolean;
	// a ppid 0 read in a dead state: the task was being released
	releasedAt?: number;
	lastAlive?: number;
	cpu?: number;
	ccpu?: number;
	ccpuAtFast?: number;
}

export const lifetimes = (events: TraceEvent[]): Lifetime[] => {
	const all: Lifetime[] = [];
	const live = new Map<number, Lifetime>();
	for (const ev of events) {
		if (ev.e === 'P') {
			let l = live.get(ev.pid);
			if (!l) {
				l = { pid: ev.pid, argv: ev.argv ?? [], ppids: [], first: ev.t };
				live.set(ev.pid, l);
				all.push(l);
			}
			if ((ev.argv ?? []).length > 0) l.argv = ev.argv ?? l.argv;
			const dead = ev.state === 'Z' || ev.state === 'X';
			if (ev.ppid === 0 && dead) l.releasedAt ??= ev.t;
			else if (ev.ppid !== undefined && !l.ppids.includes(ev.ppid)) l.ppids.push(ev.ppid);
			if (ev.state === 'Z') {
				l.zombieFrom ??= ev.t;
				if (ev.threads === undefined) l.zombieThreadsMissing = true;
				else if (ev.threads === 1) l.reapableFrom ??= ev.t;
			}
		} else if (ev.e === 'G') {
			const l = live.get(ev.pid);
			if (l) {
				l.gone = ev.t;
				l.lastAlive = ev.lastAlive;
				l.cpu = ev.cpu;
				l.ccpu = ev.ccpu;
				l.ccpuAtFast = ev.ccpuAtFast;
				live.delete(ev.pid);
			}
		}
	}
	return all;
};

export interface ShutdownFindings {
	// a CLI child with a parent other than the supervisor (an orphan re-parented to the init)
	foreignParents: { pid: number; ppids: number[] }[];
	// a CLI child left a reapable zombie (one thread) longer than the tolerance; `zombieFrom` is when it became reapable
	unreapedZombies: { pid: number; zombieFrom?: number; gone?: number }[];
	// a CLI child not gone within the stop budget after the signal (the backstop)
	notGoneInBudget: { pid: number; gone?: number }[];
	// a CLI child with a zombie read that carries no thread count
	zombieThreadsMissing: number[];
}

export const shutdownFindings = (cli: Lifetime[], o: { supervisorPid: number | undefined; signalledAt: number; zombieToleranceMs: number; shutdownBudgetMs: number }): ShutdownFindings => ({
	foreignParents: cli.filter(l => l.ppids.some(p => p !== o.supervisorPid)).map(l => ({ pid: l.pid, ppids: l.ppids })),
	unreapedZombies: cli.filter(l => l.reapableFrom !== undefined && (l.gone ?? Number.POSITIVE_INFINITY) - l.reapableFrom > o.zombieToleranceMs).map(l => ({ pid: l.pid, zombieFrom: l.reapableFrom, gone: l.gone })),
	notGoneInBudget: cli.filter(l => l.gone === undefined || l.gone - o.signalledAt > o.shutdownBudgetMs).map(l => ({ pid: l.pid, gone: l.gone })),
	zombieThreadsMissing: cli.filter(l => l.zombieThreadsMissing === true).map(l => l.pid),
});
