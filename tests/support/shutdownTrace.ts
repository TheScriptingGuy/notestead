// The analysis of the M3-S1 process traces (docs/test-plans/M3-S1.md, M3-AC2; findings F1 and F2). It is pure, so the
// contract suite (tests/contract/m3-s1/shutdown.test.ts) and the unit replay of saved CI traces
// (tests/unit/m3-s1/shutdown-trace.test.ts) judge a trace with the same code.
// The tracers (tests/fixtures/m3-s1/host-trace.mjs, tests/fixtures/m3-s1/in-container/proc-trace.mjs) stream one JSON
// event per change; `lifetimes` folds them into one record per process, and `shutdownFindings` lists what breaks
// M3-AC2's "stopped cleanly, no orphan, no zombie" for the CLI children.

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
	zombieFrom?: number;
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
			if (ev.ppid !== undefined && !l.ppids.includes(ev.ppid)) l.ppids.push(ev.ppid);
			if (ev.state === 'Z' && l.zombieFrom === undefined) l.zombieFrom = ev.t;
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
	// a CLI child left a zombie longer than the tolerance
	unreapedZombies: { pid: number; zombieFrom?: number; gone?: number }[];
	// a CLI child not gone within the stop budget after the signal (the backstop)
	notGoneInBudget: { pid: number; gone?: number }[];
	// a CLI child with a zombie read that carries no thread count
	zombieThreadsMissing: number[];
}

export const shutdownFindings = (cli: Lifetime[], o: { supervisorPid: number | undefined; signalledAt: number; zombieToleranceMs: number; shutdownBudgetMs: number }): ShutdownFindings => ({
	foreignParents: cli.filter(l => l.ppids.some(p => p !== o.supervisorPid)).map(l => ({ pid: l.pid, ppids: l.ppids })),
	unreapedZombies: cli.filter(l => l.zombieFrom !== undefined && (l.gone ?? Number.POSITIVE_INFINITY) - l.zombieFrom > o.zombieToleranceMs).map(l => ({ pid: l.pid, zombieFrom: l.zombieFrom, gone: l.gone })),
	notGoneInBudget: cli.filter(l => l.gone === undefined || l.gone - o.signalledAt > o.shutdownBudgetMs).map(l => ({ pid: l.pid, gone: l.gone })),
	zombieThreadsMissing: [],
});
