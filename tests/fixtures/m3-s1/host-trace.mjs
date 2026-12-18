// Host-side process tracer for the M3-S1 SIGTERM contract cases (docs/test-plans/M3-S1.md, M3-AC2, finding F1).
// It runs on the HOST, not in the container, so it outlives the container: when the container's init exits, the kernel
// kills everything left in the container's PID namespace, and an in-container tracer died with it before it could
// report the last exits (CI run 49859218560, arm64). From the host the whole end is visible: each CLI child's exit, the
// supervisor's exit, then the init's.
//
// It follows the container's init (`rootPid`, the host PID from `podman inspect {{.State.Pid}}`) and every descendant,
// and keeps following a process it has seen once until that process is gone, even after the process is re-parented
// out of the tree. Events are streamed, one JSON line each, with HOST PIDs:
//   {"e":"P","t","pid","ppid","state","argv"}  a process seen for the first time, or its state or parent changed;
//   {"e":"G","t","pid","lastAlive"}             a process seen before is gone (or its PID now names another process);
//                                               lastAlive is the time of the last read that found it running (not a
//                                               zombie), if any;
//   {"e":"E","t"}                               the init and every process seen are gone; the tracer then exits.
// Times are wall-clock milliseconds with a fractional part, taken at each /proc read, so two events of one sample
// keep their order. Known processes are re-read deepest first (children before their parents): a child read as gone,
// then its parent read as still running, proves the parent outlived the child (and so reaped it, as no one else could).
// argv has `token=` values redacted.
// stdin line 1: {"rootPid": <n>, "intervalMs": 10}. It prints WATCHING after its first sample.
// A later stdin line "fast" switches to the shutdown mode: every known process is re-read every millisecond, and the
// whole /proc is scanned (for new descendants) every `fastScanMs`.
import { readdirSync, readFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { performance } from 'node:perf_hooks';

const lines = createInterface({ input: process.stdin });
const config = JSON.parse(await new Promise(resolve => lines.once('line', resolve)));
const rootPid = Number(config.rootPid);
const intervalMs = config.intervalMs ?? 10;
// In the shutdown mode a whole-/proc scan (several ms on the Pi, during which no known process is re-read) runs only
// this often; the known processes are what the ordering proof needs, and the supervisor starts nothing after SIGTERM.
const fastScanMs = config.fastScanMs ?? 250;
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

// /proc/<pid>/stat → { state, ppid, starttime } or null when the process is gone.
const readStat = pid => {
	let stat;
	try {
		stat = readFileSync(`/proc/${pid}/stat`, 'utf8');
	} catch {
		return null;
	}
	const fields = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
	return { state: fields[0], ppid: Number(fields[1]), starttime: fields[19] };
};

const readArgv = pid => {
	try {
		const raw = readFileSync(`/proc/${pid}/cmdline`, 'utf8').split('\0').filter((a, i, all) => i < all.length - 1 || a !== '');
		return raw.map(a => a.replace(/([?&]?token=)[^&\s"']+/gi, '$1[REDACTED]'));
	} catch {
		return [];
	}
};

// pid → { starttime, state, ppid, argv, lastAlive }
const known = new Map();
let rootSeen = false;

const gone = (t, pid) => {
	const record = known.get(pid);
	known.delete(pid);
	emit({ e: 'G', t, pid, ...(record?.lastAlive !== undefined ? { lastAlive: record.lastAlive } : {}) });
};

const observe = (t, pid, stat) => {
	const before = known.get(pid);
	if (before && before.starttime !== stat.starttime) {
		gone(t, pid);
		return observe(t, pid, stat);
	}
	const lastAlive = stat.state === 'Z' ? before?.lastAlive : t;
	if (before && before.state === stat.state && before.ppid === stat.ppid) {
		before.lastAlive = lastAlive;
		return;
	}
	const fresh = readArgv(pid);
	const argv = fresh.length > 0 ? fresh : (before?.argv ?? []); // a zombie has no cmdline; keep the last one
	known.set(pid, { starttime: stat.starttime, state: stat.state, ppid: stat.ppid, argv, lastAlive });
	emit({ e: 'P', t, pid, ppid: stat.ppid, state: stat.state, argv });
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

let lastScan = 0;
const sample = () => {
	const t = now();
	if (t - lastScan >= (fast ? fastScanMs : intervalMs)) {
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
while (!stopped) {
	sample();
	if (rootSeen && known.size === 0) {
		emit({ e: 'E', t: now() });
		break;
	}
	await new Promise(resolve => setTimeout(resolve, fast ? 1 : intervalMs));
}
process.exit(0);
