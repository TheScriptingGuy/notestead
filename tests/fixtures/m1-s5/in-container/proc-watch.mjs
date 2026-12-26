// Process watcher for the M1-S5 contract suite (docs/test-plans/M1-S5.md, M1-AC14/AC15). It runs INSIDE the headless
// container under test (`podman exec -i <c> node /opt/notestead-test/proc-watch.mjs`, this directory mounted
// read-only), so it sees the container's PID namespace.
// stdin line 1: {"needles":[{"label","value"}],"readyFile":"/tmp/.nst-watch-ready","intervalMs":10}. The needles come
// on stdin, never argv or env, so the watcher cannot find its own copy. The watcher then samples /proc until stdin is
// closed and prints one line `REPORT <json>`:
//   processes: every process seen (pid, starttime, argv with needle values and token= redacted, firstSeen, lastSeen,
//     fd0 for processes that carry `--import`), hits: [{label, pid, where: 'cmdline'|'environ'}] (labels only, never
//     values), unreadable: [{pid, file, argv}] for processes whose cmdline/environ no sample could read (EACCES/EPERM).
// Optional (M3-S4, M3-AC7): "tokenFile": "/data/profile/settings.json". Each sample then also reads `api.token` from that file
// and adds every new value as a needle labelled `api.token#<n>` (the supervisor rotates it on every CLI start, so the values
// can't be known up front). The report then carries `tokens` (the values, in order) for the test's own log scan; the test
// removes them before it writes the report as an artifact.
// Optional (M3-F4): "ports": [8091]. Each sample then also reads /proc/net/tcp and /proc/net/tcp6 (this container's network
// namespace) and records every socket whose LOCAL port is one of them: the listener, its accepted connections, and any client
// socket the kernel bound to that port (the F4 holder). Each record: local, remote (hex address:port as the kernel prints it,
// plus decoded `localPort`/`remotePort`), the TCP states seen (hex: 0A LISTEN, 01 ESTABLISHED, 06 TIME_WAIT, …), the inode
// and the pids whose /proc/<pid>/fd holds that inode (TIME_WAIT sockets have inode 0 and no owner), firstSeen and lastSeen.
// The report then carries `sockets`. No payload, no URL: nothing secret can be in it.
// Every process record carries `ppid` (M3-F4: which process started each `server start`).
// It writes readyFile after its first complete sample (the test's start gate waits for it) and prints `WATCHING`;
// while running it prints `GONE <json>` (pid, argv, firstSeen, lastSeen) for every process that ends.
// M5-H2 (docs/test-plans/M5-H2.md; H-S7-1 in docs/test-plans/M4-S7.md): a /proc read can block in the kernel (the watcher of an
// `m3-s2` ac20 container sat in state D on `path_openat`, `watcher.stop()` never returned, and the container stayed in Stopping). So:
//   - the sampler runs in a worker thread and the main thread only talks to stdin/stdout and watches it: before every read the
//     sampler puts (sequence, pid, file) into shared memory, and a read still open after `stuckMs` (default 5000) is printed at once
//     as `STUCK {"pid","file","forMs"}`;
//   - `cmdline`/`environ` (and fd links) are not read for a process whose `stat` state is D, Z or X (it is being torn down, or is in
//     an uninterruptible wait such as an exec): those reads are the ones that can block. The next sample reads them; the report counts
//     the skips (`skippedReads`) and lists the processes whose cmdline no sample could read for that reason (`unreadByState`);
//   - every read that took longer than `stuckMs` is in the report's `stalls` (pid, file, ms);
//   - when stdin closes and the sampler does not hand over its report within `stopMs` (default 15000), the main thread prints
//     `REPORT {"incomplete": "<the stuck read>", "stuck": {...}, "samples": n}` and kills itself (SIGKILL: a normal exit would join the
//     stuck thread). The test side fails on `incomplete`, naming the file.
// Test seam (QA only, tests/unit/harness/procWatch.test.ts): "stallOn": {"pid": n, "file": "environ", "path": "<a FIFO>",
// "atSample": k} reads that path instead of /proc/<pid>/<file> in sample k (0 is the first); opening a FIFO with no writer blocks the thread in open(), as the kernel's D state did.
import { readdirSync, readFileSync, readlinkSync, writeFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';

// Shared memory between the threads: the read in progress and the control flags.
const SEQ = 0; // incremented before every read
const PID = 1; // the pid being read (0: a file that is not a process's)
const FILE = 2; // index into fileNames
const READING = 3; // 1 while a read is open
const STOP = 4; // set by the main thread when stdin closes
const SAMPLES = 5; // samples completed
const fileNames = ['stat', 'cmdline', 'environ', 'fd/0', 'fd', 'fd link', '/proc', '/proc/net/tcp', '/proc/net/tcp6', 'tokenFile'];

if (isMainThread) {
	const lines = createInterface({ input: process.stdin });
	const firstLine = new Promise(resolve => lines.once('line', resolve));
	// listened to before the first await: stdin may close right after the config line
	const stdinClosed = new Promise(resolve => lines.once('close', resolve));
	const config = JSON.parse(await firstLine);
	const stuckMs = config.stuckMs ?? 5_000;
	const stopMs = config.stopMs ?? 15_000;
	const ctl = new Int32Array(new SharedArrayBuffer(8 * Int32Array.BYTES_PER_ELEMENT));
	const worker = new Worker(new URL(import.meta.url), { workerData: { config, ctl } });
	const describe = () => {
		const pid = Atomics.load(ctl, PID);
		const file = fileNames[Atomics.load(ctl, FILE)] ?? 'unknown';
		return { pid, file, path: pid > 0 ? `/proc/${pid}/${file}` : file };
	};
	// The watchdog: the read open now, since when it was first seen open.
	let open = { seq: -1, since: 0, reported: false };
	const watch = () => {
		const seq = Atomics.load(ctl, SEQ);
		if (Atomics.load(ctl, READING) !== 1) {
			open = { seq: -1, since: 0, reported: false };
			return undefined;
		}
		if (seq !== open.seq) open = { seq, since: Date.now(), reported: false };
		const forMs = Date.now() - open.since;
		if (forMs >= stuckMs && !open.reported) {
			open.reported = true;
			process.stdout.write(`STUCK ${JSON.stringify({ ...describe(), forMs })}\n`);
		}
		return forMs >= stuckMs ? { ...describe(), forMs } : undefined;
	};
	const watchdog = setInterval(watch, Math.min(250, stuckMs));
	const finish = code => {
		clearInterval(watchdog);
		process.exit(code);
	};
	worker.on('message', message => {
		if (message.type === 'watching') process.stdout.write('WATCHING\n');
		else if (message.type === 'gone') process.stdout.write(`GONE ${JSON.stringify(message.record)}\n`);
		else if (message.type === 'report') {
			// exit only once stdout has taken the whole line: a report larger than the pipe's buffer is written in parts, and an exit
			// before the callback drops the rest (M5-H2 r2: ac19-healthz-cycles got a REPORT cut at about 64 KiB; pw-05)
			process.stdout.write(`REPORT ${JSON.stringify(message.report)}\n`, () => finish(0));
		}
	});
	worker.on('error', error => {
		process.stderr.write(`proc-watch sampler failed: ${error?.stack ?? error}\n`);
		finish(2);
	});
	void stdinClosed.then(() => {
		Atomics.store(ctl, STOP, 1);
		setTimeout(() => {
			const stuck = watch() ?? { ...describe(), forMs: Date.now() - (open.since || Date.now()) };
			const what = Atomics.load(ctl, READING) === 1 ? `the sampler is stuck reading ${stuck.path} (open for ${stuck.forMs} ms)` : 'the sampler did not hand over its report';
			// not process.exit: a normal exit joins the worker thread, which may never come back from its read; the kill waits for stdout
			process.stdout.write(`REPORT ${JSON.stringify({ incomplete: `${what}; no report within ${stopMs} ms after stdin closed`, stuck, samples: Atomics.load(ctl, SAMPLES) })}\n`, () => process.kill(process.pid, 'SIGKILL'));
		}, stopMs);
	});
} else {
	const { config, ctl } = workerData;
	const stuckMs = config.stuckMs ?? 5_000;
	const stalls = [];
	let skippedReads = 0;
	// Every read of the sampler goes through here: the watchdog sees what is being read, and a slow read is recorded.
	const guarded = (pid, file, read) => {
		Atomics.add(ctl, SEQ, 1);
		Atomics.store(ctl, PID, pid);
		Atomics.store(ctl, FILE, fileNames.indexOf(file));
		Atomics.store(ctl, READING, 1);
		const t0 = Date.now();
		try {
			return read();
		} finally {
			Atomics.store(ctl, READING, 0);
			const ms = Date.now() - t0;
			if (ms >= stuckMs) stalls.push({ pid, file, ms });
		}
	};
	const stall = config.stallOn;
	const procPath = (pid, file) => (stall && stall.pid === pid && stall.file === file && samples === (stall.atSample ?? 0) ? stall.path : `/proc/${pid}/${file}`);

	const ports = new Set((config.ports ?? []).map(Number));
	const needles = config.needles.map(n => ({ label: n.label, value: n.value, bytes: Buffer.from(n.value, 'utf8') }));
	const tokens = [];
	const trackToken = () => {
		if (!config.tokenFile) return;
		let token;
		try {
			token = JSON.parse(guarded(0, 'tokenFile', () => readFileSync(config.tokenFile, 'utf8')))['api.token'];
		} catch {
			return; // not there yet, or caught mid-write: the next sample reads it
		}
		if (typeof token !== 'string' || token === '' || tokens.includes(token)) return;
		tokens.push(token);
		needles.push({ label: `api.token#${tokens.length}`, value: token, bytes: Buffer.from(token, 'utf8') });
	};

	const redact = text => {
		let out = text;
		for (const n of needles) out = out.split(n.value).join(`[${n.label}]`);
		return out.replace(/([?&]token=)[^&\s"']+/gi, '$1[REDACTED]');
	};

	const processes = new Map();
	const hits = [];
	const hitKeys = new Set();
	let samples = 0;

	// null when the file is gone; 'denied' on EACCES/EPERM (also transient: during an exec the target is briefly not
	// dumpable, so a process counts as unreadable only if no sample of its lifetime could read the file).
	const readProc = (pid, file) => {
		try {
			return guarded(pid, file, () => readFileSync(procPath(pid, file)));
		} catch (error) {
			return error.code === 'EACCES' || error.code === 'EPERM' ? 'denied' : null;
		}
	};

	// M3-F4: sockets on the watched local ports, keyed by local|remote|inode (a TIME_WAIT socket is a new key: inode 0).
	const sockets = new Map();
	const hexPort = text => Number.parseInt(text.split(':')[1], 16);
	const readNetTcp = file => {
		try {
			return guarded(0, file, () => readFileSync(file, 'utf8')).split('\n').slice(1).filter(Boolean).map(line => line.trim().split(/\s+/));
		} catch {
			return [];
		}
	};
	// The states whose cmdline/environ/fd reads are skipped (see the header).
	const skipStates = new Set(['D', 'Z', 'X', 'x']);
	const stateOf = pid => {
		const stat = readProc(pid, 'stat');
		if (!stat || stat === 'denied') return undefined;
		const text = stat.toString('utf8');
		return text.slice(text.lastIndexOf(')') + 2).split(' ')[0];
	};
	// inode → pids, by reading every process's fd links (only when a socket with an unknown owner shows up).
	const ownersOf = inode => {
		const owners = [];
		const target = `socket:[${inode}]`;
		for (const entry of guarded(0, '/proc', () => readdirSync('/proc'))) {
			if (!/^\d+$/.test(entry) || Number(entry) === process.pid) continue;
			const pid = Number(entry);
			const state = stateOf(pid);
			if (state === undefined) continue;
			if (skipStates.has(state)) {
				skippedReads++;
				continue;
			}
			let fds;
			try {
				fds = guarded(pid, 'fd', () => readdirSync(`/proc/${entry}/fd`));
			} catch {
				continue;
			}
			for (const fd of fds) {
				try {
					if (guarded(pid, 'fd link', () => readlinkSync(`/proc/${entry}/fd/${fd}`)) === target) {
						owners.push(pid);
						break;
					}
				} catch {
					// closed meanwhile
				}
			}
		}
		return owners;
	};
	const sampleSockets = now => {
		if (ports.size === 0) return;
		for (const [family, file] of [['tcp', '/proc/net/tcp'], ['tcp6', '/proc/net/tcp6']]) {
			for (const fields of readNetTcp(file)) {
				const [, local, remote, st] = fields;
				const inode = fields[9];
				const localPort = hexPort(local);
				if (!ports.has(localPort)) continue;
				const key = `${family}|${local}|${remote}|${inode}`;
				let record = sockets.get(key);
				if (!record) {
					record = { family, local, remote, localPort, remotePort: hexPort(remote), inode: Number(inode), states: [], pids: [], firstSeen: now, lastSeen: now, ownerScans: 0 };
					sockets.set(key, record);
				}
				// An owner we can't see (another uid) is looked for three times, not on every 10 ms sample.
				if (record.inode !== 0 && record.pids.length === 0 && record.ownerScans < 3) {
					record.ownerScans++;
					record.pids = ownersOf(inode);
				}
				if (!record.states.includes(st)) record.states.push(st);
				record.lastSeen = now;
			}
		}
	};

	const sample = () => {
		trackToken();
		const now = Date.now();
		for (const entry of guarded(0, '/proc', () => readdirSync('/proc'))) {
			if (!/^\d+$/.test(entry)) continue;
			const pid = Number(entry);
			if (pid === process.pid) continue;
			const stat = readProc(pid, 'stat');
			if (!stat || stat === 'denied') continue;
			const statText = stat.toString('utf8');
			const fields = statText.slice(statText.lastIndexOf(')') + 2).split(' ');
			const state = fields[0];
			const ppid = Number(fields[1]);
			const starttime = fields[19];
			const key = `${pid}:${starttime}`;
			const skip = skipStates.has(state);
			if (skip) skippedReads += 2;
			const cmdline = skip ? null : readProc(pid, 'cmdline');
			const environ = skip ? null : readProc(pid, 'environ');
			for (const [where, buffer] of [['cmdline', cmdline], ['environ', environ]]) {
				if (!buffer || buffer === 'denied') continue;
				for (const n of needles) {
					if (buffer.indexOf(n.bytes) < 0) continue;
					const hitKey = `${n.label}/${key}/${where}`;
					if (hitKeys.has(hitKey)) continue;
					hitKeys.add(hitKey);
					hits.push({ label: n.label, pid, where });
				}
			}
			let record = processes.get(key);
			if (!record) {
				record = { pid, ppid, starttime, argv: [], firstSeen: now, lastSeen: now, states: [], read: { cmdline: false, environ: false }, denied: { cmdline: false, environ: false }, skippedByState: 0 };
				processes.set(key, record);
			}
			if (skip) record.skippedByState++;
			if (cmdline && cmdline !== 'denied') {
				const argv = cmdline.toString('utf8').split('\0').filter((a, i, all) => i < all.length - 1 || a !== '').map(redact);
				// keep the latest argv: a process that exec()s (sh → the supervisor) shows its final command
				if (argv.length > 0) record.argv = argv;
				if (argv.includes('--import') && record.fd0 === undefined) {
					try {
						record.fd0 = guarded(pid, 'fd/0', () => readlinkSync(`/proc/${pid}/fd/0`));
					} catch (error) {
						record.fd0 = `unreadable: ${error.code}`;
					}
				}
			}
			for (const [file, value] of [['cmdline', cmdline], ['environ', environ]]) {
				if (value === 'denied') record.denied[file] = true;
				else if (value) record.read[file] = true;
			}
			record.lastSeen = now;
			if (!record.states.includes(state)) record.states.push(state);
		}
		// Live events: a process seen before but not in this sample has ended.
		for (const record of processes.values()) {
			if (record.lastSeen === now || record.gone !== undefined) continue;
			record.gone = now;
			parentPort.postMessage({ type: 'gone', record: { pid: record.pid, ppid: record.ppid, argv: record.argv, firstSeen: record.firstSeen, lastSeen: record.lastSeen } });
		}
		sampleSockets(now);
		samples++;
		Atomics.store(ctl, SAMPLES, samples);
	};

	sample();
	writeFileSync(config.readyFile, 'ready\n');
	parentPort.postMessage({ type: 'watching' });
	const started = Date.now();
	while (Atomics.load(ctl, STOP) !== 1) {
		sample();
		await new Promise(resolve => setTimeout(resolve, config.intervalMs ?? 10));
	}
	sample();
	const all = [...processes.values()];
	const unreadable = all.flatMap(p => ['cmdline', 'environ'].filter(f => p.denied[f] && !p.read[f]).map(file => ({ pid: p.pid, file, argv: p.argv })));
	const unreadByState = all.filter(p => p.skippedByState > 0 && !p.read.cmdline).map(p => ({ pid: p.pid, states: p.states }));
	const report = { samples, durationMs: Date.now() - started, processes: all, hits, unreadable, skippedReads, unreadByState, stalls, ...(config.tokenFile ? { tokens } : {}), ...(ports.size > 0 ? { sockets: [...sockets.values()] } : {}) };
	parentPort.postMessage({ type: 'report', report });
}
