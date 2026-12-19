// M3-F4 evidence: who holds the Data API port when `server start` fails with EADDRINUSE (docs/test-plans/M3-F4.md).
// Built from the in-container watcher's report (proc-watch.mjs with `ports`: processes with ppid, sockets on the port)
// and the container's log (its ISO timestamps). Nothing here reads a payload or a URL; the caller scrubs the JSON with the
// run's secrets before it writes it (and `scrub` redacts `token=` values) like every other artifact.
import { cliCommand, isCli } from './headless.ts';
import type { WatchedProcess, WatchedSocket, WatchReport } from './headless.ts';

// Linux's default net.ipv4.ip_local_port_range in a new network namespace (include/net/ip.h, inet_init_net).
export const linuxDefaultEphemeralRange: [number, number] = [32768, 60999];

export interface ServerStart {
	pid: number;
	ppid: number | undefined;
	firstSeen: number;
	lastSeen: number;
}

export const serverStarts = (processes: WatchedProcess[]): ServerStart[] => processes
	.filter(p => isCli(p) && cliCommand(p).filter(a => !a.startsWith('-')).slice(0, 2).join(' ') === 'server start')
	.map(p => ({ pid: p.pid, ppid: p.ppid, firstSeen: p.firstSeen, lastSeen: p.lastSeen }))
	.sort((a, b) => a.firstSeen - b.firstSeen);

// Pairs of `server start` processes alive at the same time (a process stays in /proc until it is reaped, zombie included,
// so "reaped before the next one starts" is exactly "no overlap").
export const overlappingServerStarts = (starts: ServerStart[]): [ServerStart, ServerStart][] => {
	const out: [ServerStart, ServerStart][] = [];
	for (let i = 0; i < starts.length; i++) {
		for (let j = i + 1; j < starts.length; j++) {
			if (starts[j].firstSeen <= starts[i].lastSeen) out.push([starts[i], starts[j]]);
		}
	}
	return out;
};

// The times (ms) of `listen EADDRINUSE` errors in a supervisor log (`<ISO> [joplin server start] Error: listen EADDRINUSE …`).
export const eaddrinuseTimes = (log: string): number[] => log.split('\n')
	.filter(l => /Error: listen EADDRINUSE/.test(l))
	.map(l => Date.parse(l.slice(0, l.indexOf(' '))))
	.filter(t => Number.isFinite(t));

export const readyLines = (log: string): string[] => log.split('\n').filter(l => / ready: Data API up on /.test(l));
export const crashLines = (log: string): string[] => log.split('\n').filter(l => / (initial cycle|cycle) crashed: /.test(l) || / degraded: /.test(l));

// "Could the kernel give this port to a client socket that connects without binding?" (autobind: connect()).
export const parseReservedPorts = (text: string): Set<number> => {
	const out = new Set<number>();
	for (const part of text.trim().split(',').map(p => p.trim()).filter(p => p !== '')) {
		const [from, to] = part.split('-').map(Number);
		for (let p = from; p <= (to ?? from); p++) out.add(p);
	}
	return out;
};
export const autobindable = (port: number, range: [number, number], reserved: Set<number>): boolean => port >= range[0] && port <= range[1] && !reserved.has(port);

const stateNames: Record<string, string> = { '01': 'ESTABLISHED', '02': 'SYN_SENT', '03': 'SYN_RECV', '04': 'FIN_WAIT1', '05': 'FIN_WAIT2', '06': 'TIME_WAIT', '07': 'CLOSE', '08': 'CLOSE_WAIT', '09': 'LAST_ACK', '0A': 'LISTEN', '0B': 'CLOSING' };

export interface SocketEvidence extends WatchedSocket {
	stateNames: string[];
	// listener: a LISTEN socket; self-connect: local == remote (a client that connected to the port from the port);
	// client-or-accepted: anything else on the port (with no listener alive, a client socket the kernel bound to it).
	kind: 'listener' | 'self-connect' | 'client-or-accepted';
	owners: { pid: number; ppid?: number; argv: string[] }[];
}

export const describeSocket = (s: WatchedSocket, processes: WatchedProcess[]): SocketEvidence => ({
	...s,
	stateNames: s.states.map(st => stateNames[st] ?? st),
	kind: s.states.includes('0A') ? 'listener' : s.local === s.remote ? 'self-connect' : 'client-or-accepted',
	owners: s.pids.map(pid => {
		const p = processes.find(q => q.pid === pid && q.firstSeen <= s.lastSeen && q.lastSeen >= s.firstSeen);
		return { pid, ppid: p?.ppid, argv: p?.argv ?? [] };
	}),
});

// The watcher samples every 10 ms; a socket seen in the sample before or after `t` counts as alive at `t`.
const sampleSlackMs = 100;

export interface PortEvidence {
	port: number;
	serverStarts: ServerStart[];
	overlaps: [ServerStart, ServerStart][];
	// LISTEN sockets on the port not held by a `server start` the watcher saw (none may exist: between a stop and the next
	// `server start` nothing listens, and each listener lives no longer than its `server start`).
	strayListeners: SocketEvidence[];
	eaddrinuse: { t: number; iso: string; holders: SocketEvidence[] }[];
	sockets: SocketEvidence[];
	socketsTruncated: boolean;
}

export const portEvidence = (port: number, report: WatchReport, log: string): PortEvidence => {
	const starts = serverStarts(report.processes);
	const sockets = (report.sockets ?? []).filter(s => s.localPort === port).map(s => describeSocket(s, report.processes));
	const times = eaddrinuseTimes(log);
	return {
		port,
		serverStarts: starts,
		overlaps: overlappingServerStarts(starts),
		strayListeners: sockets.filter(s => s.kind === 'listener' && !starts.some(st => s.pids.includes(st.pid) && st.firstSeen <= s.firstSeen && s.lastSeen <= st.lastSeen)),
		eaddrinuse: times.map(t => ({
			t,
			iso: new Date(t).toISOString(),
			holders: sockets.filter(s => s.firstSeen - sampleSlackMs <= t && t <= s.lastSeen + sampleSlackMs),
		})),
		sockets: sockets.slice(0, 2_000),
		socketsTruncated: sockets.length > 2_000,
	};
};
