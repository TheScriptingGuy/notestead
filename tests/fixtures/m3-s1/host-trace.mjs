// Host-side process tracer for the M3-S1 SIGTERM contract cases (docs/test-plans/M3-S1.md, M3-AC2, finding F1).
// It runs on the HOST, not in the container, so it outlives the container: when the container's init exits, the kernel
// kills everything left in the container's PID namespace, and an in-container tracer died with it before it could
// report the last exits (CI run 49859218560, arm64). From the host the whole end is visible: each CLI child's exit, the
// supervisor's exit, then the init's.
//
// It follows the container's init (`rootPid`, the host PID from `podman inspect {{.State.Pid}}`) and every descendant,
// and keeps following a process it has seen once until that process is gone, even after the process is re-parented
// out of the tree. Events are streamed, one JSON line each, with HOST PIDs:
//   {"e":"P","t","pid","ppid","state","threads","argv"}  a process seen for the first time, or its state or parent changed,
//                                               or, while it is a zombie, its thread count (finding F2: a thread-group
//                                               leader reads Z while its other threads still exit; it is reapable once
//                                               `threads` is 1);
//   {"e":"G","t","pid","lastAlive","cpu","ccpu","ccpuAtFast","lastRead"}
//                                               a process seen before is gone (or its PID now names another process);
//                                               lastAlive is the time of the last read that found it running (not a
//                                               zombie), if any; from its last read (at lastRead, running or zombie):
//                                               cpu = its own and its reaped children's CPU ticks (utime + stime +
//                                               cutime + cstime), ccpu = its reaped children's ticks (cutime + cstime);
//                                               ccpuAtFast = ccpu at the switch to the shutdown mode;
//   {"e":"F","t"}                               the first pass in the shutdown mode is done: every known process has
//                                               its ccpuAtFast (send the signal only after this);
//   {"e":"E","t"}                               the init and every process seen are gone; the tracer then exits.
// Times are wall-clock milliseconds with a fractional part, taken at each /proc read, so two events of one sample
// keep their order. Known processes are re-read deepest first (children before their parents): a child read as gone,
// then its parent read as still running, proves the parent outlived the child (and so reaped it, as no one else could).
// argv has `token=` values redacted.
// The reap record (F1 follow-up): when a parent reaps a child (wait), the kernel adds the child's CPU ticks to the
// parent's cutime/cstime, and a zombie's /proc/<pid>/stat still shows them. So a parent whose ccpu grew after the
// shutdown began by at least the CPU ticks of the children that were running then has reaped them, whatever the
// timing of the reads: no other process can make the parent's ccpu grow.
// stdin line 1: {"rootPid": <n>, "intervalMs": 10}. It prints WATCHING after its first sample.
// A later stdin line "fast" switches to the shutdown mode: the known processes are re-read in a tight loop (one pass
// every ~0.1-0.3 ms, yielding with setImmediate, no timer), and new descendants are looked for by a /proc scan cut into
// small steps, one step per pass, so no pass is blind for the several ms a whole scan takes. Finding F1 follow-up
// (docs/test-plans/M3-S1.md): on the CI runners the supervisor is read as running only 1.3-4.5 ms after its last child
// was read as gone (CI run 50284505336); with a 1 ms timer plus a blocking whole scan every 250 ms, that margin was
// about one pass, so a legitimate shutdown could be read in the wrong order.
import { readdirSync, readFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { performance } from 'node:perf_hooks';

const lines = createInterface({ input: process.stdin });
const config = JSON.parse(await new Promise(resolve => lines.once('line', resolve)));
const rootPid = Number(config.rootPid);
const intervalMs = config.intervalMs ?? 10;
// In the shutdown mode a pass reads at most this many /proc entries of the current scan (a whole scan takes several ms
// on the Pi, during which no known process would be re-read).
const fastScanStep = config.fastScanStep ?? 16;
let fast = false;
let stopped = false;
lines.on('line', line => {
	if (line.trim() === 'fast') fast = true;
});
lines.on('close', () => {
	stopped = true;
});

const emit = event => process.stdout.write(`${JSON.stringify(event)}\n`);
const now = () => performance.timeOrigin + performance.now();

// /proc/<pid>/stat → { state, ppid, threads, starttime, cpu, ccpu } or null when the process is gone.
const readStat = pid => {
	let stat;
	try {
		stat = readFileSync(`/proc/${pid}/stat`, 'utf8');
	} catch {
		return null;
	}
	const fields = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
	// fields[k] is stat field k + 3 (proc(5)): 14 utime, 15 stime, 16 cutime, 17 cstime, 20 num_threads, 22 starttime.
	const ccpu = Number(fields[13]) + Number(fields[14]);
	return { state: fields[0], ppid: Number(fields[1]), threads: Number(fields[17]), starttime: fields[19], cpu: Number(fields[11]) + Number(fields[12]) + ccpu, ccpu };
};

const readArgv = pid => {
	try {
		const raw = readFileSync(`/proc/${pid}/cmdline`, 'utf8').split('\0').filter((a, i, all) => i < all.length - 1 || a !== '');
		return raw.map(a => a.replace(/([?&]?token=)[^&\s"']+/gi, '$1[REDACTED]'));
	} catch {
		return [];
	}
};

// pid → { starttime, state, ppid, argv, lastAlive, cpu, ccpu, lastRead, ccpuAtFast }
const known = new Map();
let rootSeen = false;

const gone = (t, pid) => {
	const record = known.get(pid);
	known.delete(pid);
	emit({
		e: 'G', t, pid,
		...(record?.lastAlive !== undefined ? { lastAlive: record.lastAlive } : {}),
		...(record ? { cpu: record.cpu, ccpu: record.ccpu, lastRead: record.lastRead } : {}),
		...(record?.ccpuAtFast !== undefined ? { ccpuAtFast: record.ccpuAtFast } : {}),
	});
};

const observe = (t, pid, stat) => {
	const before = known.get(pid);
	if (before && before.starttime !== stat.starttime) {
		gone(t, pid);
		return observe(t, pid, stat);
	}
	const lastAlive = stat.state === 'Z' ? before?.lastAlive : t;
	if (before && before.state === stat.state && before.ppid === stat.ppid && (stat.state !== 'Z' || before.threads === stat.threads)) {
		Object.assign(before, { lastAlive, cpu: stat.cpu, ccpu: stat.ccpu, lastRead: t });
		if (fast && before.ccpuAtFast === undefined) before.ccpuAtFast = stat.ccpu;
		return;
	}
	const fresh = readArgv(pid);
	const argv = fresh.length > 0 ? fresh : (before?.argv ?? []); // a zombie has no cmdline; keep the last one
	const ccpuAtFast = before?.ccpuAtFast ?? (fast ? stat.ccpu : undefined);
	known.set(pid, { starttime: stat.starttime, state: stat.state, ppid: stat.ppid, threads: stat.threads, argv, lastAlive, cpu: stat.cpu, ccpu: stat.ccpu, lastRead: t, ccpuAtFast });
	emit({ e: 'P', t, pid, ppid: stat.ppid, state: stat.state, threads: stat.threads, argv });
};

// Depth in the known tree (the init is 0); deeper processes are re-read first.
const depthOf = pid => {
	let depth = 0;
	let at = known.get(pid);
	while (at && known.has(at.ppid) && depth < 64) {
		depth++;
		at = known.get(at.ppid);
	}
	return depth;
};

const recheckKnown = () => {
	const order = [...known.keys()].map(pid => ({ pid, depth: depthOf(pid) })).sort((a, b) => b.depth - a.depth);
	for (const { pid } of order) {
		const record = known.get(pid);
		if (!record) continue;
		const t = now();
		const stat = readStat(pid);
		if (stat === null || stat.starttime !== record.starttime) {
			gone(t, pid); // a new process with a recycled PID is picked up by the next scan if it descends
		} else {
			observe(t, pid, stat);
		}
	}
};

// Finds new descendants of the init, then re-reads every known process.
const fullScan = () => {
	const stats = new Map();
	for (const entry of readdirSync('/proc')) {
		if (!/^\d+$/.test(entry)) continue;
		const stat = readStat(Number(entry));
		if (stat) stats.set(Number(entry), stat);
	}
	const tree = new Set();
	if (stats.has(rootPid)) {
		tree.add(rootPid);
		let grew = true;
		while (grew) {
			grew = false;
			for (const [pid, stat] of stats) {
				if (!tree.has(pid) && tree.has(stat.ppid)) {
					tree.add(pid);
					grew = true;
				}
			}
		}
	}
	for (const pid of tree) if (!known.has(pid)) observe(now(), pid, stats.get(pid));
	if (tree.has(rootPid)) rootSeen = true;
	recheckKnown();
};

// The shutdown mode's scan, in steps: a process whose parent is known (or the init) and that isn't known yet is new.
// A grandchild whose parent is found later in the same listing is found by the next listing.
let pending = [];
const scanStep = () => {
	if (pending.length === 0) pending = readdirSync('/proc').filter(entry => /^\d+$/.test(entry)).map(Number);
	for (const pid of pending.splice(0, fastScanStep)) {
		if (known.has(pid)) continue;
		const stat = readStat(pid);
		if (stat && (pid === rootPid || known.has(stat.ppid))) observe(now(), pid, stat);
	}
};

let lastScan = 0;
const sample = () => {
	const t = now();
	if (fast) {
		scanStep();
		recheckKnown();
	} else if (t - lastScan >= intervalMs) {
		fullScan();
		lastScan = t;
	} else {
		recheckKnown();
	}
};

sample();
if (!rootSeen) {
	process.stderr.write(`no process ${rootPid} in /proc\n`);
	process.exit(2);
}
process.stdout.write('WATCHING\n');
let fastAnnounced = false;
while (!stopped) {
	const wasFast = fast;
	sample();
	if (wasFast && !fastAnnounced) {
		fastAnnounced = true;
		emit({ e: 'F', t: now() });
	}
	if (rootSeen && known.size === 0) {
		emit({ e: 'E', t: now() });
		break;
	}
	// The tight loop still yields, so the "fast" and end-of-input lines are read.
	await new Promise(resolve => (fast ? setImmediate(resolve) : setTimeout(resolve, intervalMs)));
}
process.exit(0);
