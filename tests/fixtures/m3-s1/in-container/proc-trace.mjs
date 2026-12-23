// Process tracer for the M3-S1 contract suite (docs/test-plans/M3-S1.md, M3-AC2). It runs INSIDE the headless container
// (`podman exec -i <c> node /opt/notestead-m3s1/proc-trace.mjs`, this directory mounted read-only), samples /proc every
// `intervalMs` and STREAMS events, one JSON line each, so that what it saw survives the container's end (a pipe write
// is synchronous on Linux):
//   {"e":"P","t","pid","ppid","state","threads","argv"}  a process seen for the first time, or its state or parent changed,
//                                               or, while it is a zombie, its thread count (finding F2: a thread-group
//                                               leader reads Z while its other threads still exit; it is reapable once
//                                               `threads` is 1);
//   {"e":"G","t","pid"}                         a process seen before is gone;
//   {"e":"S","t","n"}                           every 100th sample (liveness of the tracer itself).
// argv has `token=` values redacted. stdin line 1: {"readyFile": "<path>"|null, "intervalMs": 10}. After its first
// sample it writes readyFile (the start gate of tests/contract/support/headless.ts) and prints WATCHING.
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createInterface } from 'node:readline';

const lines = createInterface({ input: process.stdin });
const config = JSON.parse(await new Promise(resolve => lines.once('line', resolve)));
let stopped = false;
lines.on('close', () => {
	stopped = true;
});

const known = new Map();
const emit = event => process.stdout.write(`${JSON.stringify(event)}\n`);
let n = 0;

const sample = () => {
	const t = Date.now();
	const seen = new Set();
	for (const entry of readdirSync('/proc')) {
		if (!/^\d+$/.test(entry)) continue;
		const pid = Number(entry);
		if (pid === process.pid) continue;
		let stat;
		try {
			stat = readFileSync(`/proc/${pid}/stat`, 'utf8');
		} catch {
			continue;
		}
		const fields = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
		const state = fields[0];
		const ppid = Number(fields[1]);
		// field 20 of proc(5), num_threads
		const threads = Number(fields[17]);
		const key = `${pid}:${fields[19]}`;
		seen.add(key);
		const before = known.get(key);
		if (before && before.state === state && before.ppid === ppid && (state !== 'Z' || before.threads === threads)) continue;
		let argv = before?.argv ?? [];
		try {
			const raw = readFileSync(`/proc/${pid}/cmdline`, 'utf8').split('\0').filter((a, i, all) => i < all.length - 1 || a !== '');
			if (raw.length > 0) argv = raw.map(a => a.replace(/([?&]?token=)[^&\s"']+/gi, '$1[REDACTED]'));
		} catch {
			// a zombie has no cmdline; keep the last one
		}
		known.set(key, { pid, state, ppid, threads, argv });
		emit({ e: 'P', t, pid, ppid, state, threads, argv });
	}
	for (const [key, record] of known) {
		if (seen.has(key)) continue;
		known.delete(key);
		emit({ e: 'G', t, pid: record.pid });
	}
	n++;
	if (n % 100 === 0) emit({ e: 'S', t, n });
};

sample();
if (config.readyFile) writeFileSync(config.readyFile, 'ready\n');
process.stdout.write('WATCHING\n');
while (!stopped) {
	sample();
	await new Promise(resolve => setTimeout(resolve, config.intervalMs ?? 10));
}
