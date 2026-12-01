// The podman events log of the test harness (docs/test-plans/DNS-2.md D4). aardvark-dns is one process for every network,
// so any container start or network connect on the host may trigger a stall: the log is host-wide. It keeps only
// `{t, type, status, name, network?, test}`: a name survives only for a test container (the test label in the event's
// attributes, or this harness's `nst-` name prefix) or a test network; every other name becomes `other`, so the
// user's own containers on the Pi are never named. A line that does not parse becomes `{"unparsed":true,"keys":[…]}`
// (top-level keys only), so a format change is visible without leaking values. The raw stream lives in a work dir,
// never in the logs dir, and is deleted after normalisation.
//   podman 5.4.2: `time` (epoch s) and `timeNano`; podman 4.9.3 (CI runners): `Time`, an RFC 3339 string (libpod/events
//   at tag v4.9.3). A network event carries `network` and the container's ID but no name and no labels.
import { spawn } from 'node:child_process';
import { closeSync, mkdirSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { PodmanEvent } from '../support/dnsTimeline.ts';
import { waitFor } from '../support/poll.ts';
import { testLabel } from './guard.ts';

export interface UnparsedEvent {
	unparsed: true;
	keys: string[];
}

export type NormalisedEvent = PodmanEvent | UnparsedEvent;

const other = 'other';

const timeOf = (line: string, o: Record<string, unknown>): number | undefined => {
	// the nanosecond count is read from the text: a JSON number above 2^53 loses its last digits
	const digits = /"timeNano"\s*:\s*(\d+)/.exec(line)?.[1];
	if (digits) return Number(BigInt(digits) / 1_000_000n);
	if (typeof o.timeNano === 'number') return Math.floor(o.timeNano / 1e6);
	if (typeof o.time === 'number') return o.time * 1000;
	if (typeof o.Time === 'string' && !Number.isNaN(Date.parse(o.Time))) return Date.parse(o.Time);
	return undefined;
};

export const normaliseEventLine = (line: string, isTestName: (name: string) => boolean, ids: Map<string, string> = new Map()): NormalisedEvent => {
	let o: Record<string, unknown>;
	try {
		const value = JSON.parse(line) as unknown;
		if (typeof value !== 'object' || value === null || Array.isArray(value)) return { unparsed: true, keys: [] };
		o = value as Record<string, unknown>;
	} catch {
		return { unparsed: true, keys: [] };
	}
	const unparsed: UnparsedEvent = { unparsed: true, keys: Object.keys(o).sort() };
	const t = timeOf(line, o);
	if (t === undefined || typeof o.Status !== 'string' || typeof o.Type !== 'string') return unparsed;
	const id = typeof o.ID === 'string' ? o.ID : undefined;
	if (o.Type === 'network') {
		if (typeof o.network !== 'string') return unparsed;
		const container = id ? ids.get(id) ?? other : other;
		const network = isTestName(o.network) ? o.network : other;
		return { t, type: 'network', status: o.Status, name: container, network, test: container !== other || network !== other };
	}
	if (typeof o.Name !== 'string') return unparsed;
	const attributes = typeof o.Attributes === 'object' && o.Attributes !== null ? o.Attributes as Record<string, unknown> : {};
	const test = testLabel in attributes || isTestName(o.Name);
	if (test && id) ids.set(id, o.Name);
	return { t, type: o.Type, status: o.Status, name: test ? o.Name : other, test };
};

export const normaliseEventStream = (text: string, isTestName: (name: string) => boolean): NormalisedEvent[] => {
	const ids = new Map<string, string>();
	return text.split('\n').filter(l => l.trim() !== '').map(l => normaliseEventLine(l, isTestName, ids));
};

export const isHarnessName = (name: string): boolean => name.startsWith('nst-');

export interface StopOptions {
	until?: (events: NormalisedEvent[]) => boolean;
	timeoutMs?: number;
}

export interface EventLog {
	// Stops the stream, writes <logsDir>/podman-events.jsonl, deletes the raw file and returns the normalised file's path.
	// With `until`, first waits (waitFor, bounded by timeoutMs, default 15 s) until the stream satisfies it; if it never does, the
	// file ends with the {"tail":"incomplete"} marker and the stop goes on (teardown never fails on this).
	stop(opts?: StopOptions): Promise<string>;
	// The same, synchronously (podman writes each event straight to the raw file, so SIGTERM loses nothing); for teardown code.
	stopSync(): string;
	// The events logged so far (non-destructive): the journal delivers events with a delay, so a test that needs one waits for it here.
	read(): NormalisedEvent[];
}

const backstopSeconds = 3 * 3600;

export const startEventLog = (logsDir: string, opts: { workDir?: string } = {}): EventLog => {
	mkdirSync(logsDir, { recursive: true });
	const workDir = opts.workDir ?? mkdtempSync(join(tmpdir(), 'nst-events-'));
	mkdirSync(workDir, { recursive: true });
	const raw = join(workDir, 'podman-events.raw');
	const fd = openSync(raw, 'w');
	const now = Math.floor(Date.now() / 1000);
	// --since replays from just before the start, so the first events cannot fall between the spawn and the first read.
	const child = spawn('podman', ['events', '--format', 'json', '--filter', 'type=container', '--filter', 'type=network',
		'--since', String(now - 2), '--until', String(now + backstopSeconds)], { stdio: ['ignore', fd, 'ignore'] });
	let exit: number | null | undefined;
	let failure = false;
	child.on('error', () => {
		failure = true;
	});
	child.on('close', code => {
		exit = code;
	});
	let file: string | undefined;
	let tailIncomplete = false;
	const stopSync = (): string => {
		if (file) return file;
		if (exit === undefined && !failure) child.kill('SIGTERM');
		closeSync(fd);
		const rows: NormalisedEvent[] = normaliseEventStream(readFileSync(raw, 'utf8'), isHarnessName);
		// A stream that died on its own (not by our SIGTERM) is visible, value-free.
		if (failure || (exit !== null && exit !== undefined && exit !== 0)) rows.push({ unparsed: true, keys: [`podman-events-exit-${failure ? 'error' : String(exit)}`] });
		const lines = rows.map(r => JSON.stringify(r));
		if (tailIncomplete) lines.push(JSON.stringify({ tail: 'incomplete' }));
		file = join(logsDir, 'podman-events.jsonl');
		writeFileSync(file, lines.join('\n') + (lines.length > 0 ? '\n' : ''));
		rmSync(raw, { force: true });
		if (!opts.workDir) rmSync(workDir, { recursive: true, force: true });
		return file;
	};
	const read = (): NormalisedEvent[] => normaliseEventStream(readFileSync(raw, 'utf8'), isHarnessName);
	const stop = async (stopOpts: StopOptions = {}): Promise<string> => {
		if (stopOpts.until && !file) {
			const { until } = stopOpts;
			try {
				await waitFor('the end of the stack in the events stream', async () => (until(read()) ? true : undefined), { timeoutMs: stopOpts.timeoutMs ?? 15_000, intervalMs: 250 });
			} catch {
				tailIncomplete = true;
			}
		}
		return stopSync();
	};
	return { stopSync, read, stop };
};
