// M5-H2 (docs/test-plans/M5-H2.md; H-S7-1 in docs/test-plans/M4-S7.md): the process watcher (tests/fixtures/m1-s5/in-container/proc-watch.mjs)
// when a /proc read blocks. In the `m3-s2` ac20 run the watcher sat in kernel state D on `path_openat`, `watcher.stop()` never returned and the
// container stayed in Stopping. Here the watcher runs on the host (its /proc), and the test seam `stallOn` makes one read open a FIFO that has no
// writer, which blocks the sampler thread in open() the same way. Rows:
//   pw-01 control: no stall; the watcher reports, finds a planted needle in a sleeping child's argv, and reports no stall
//   pw-02 NEG: a read that never returns is printed as `STUCK` naming the pid and file; after stdin closes the watcher prints an
//         `incomplete` report naming /proc/<pid>/<file> within `stopMs` and ends; the test side (`parseWatchReport`) fails naming it
//   pw-03 a read that blocks and then returns: sampling resumes, the report is complete and lists the stall
//   pw-04 a zombie's cmdline/environ are not read (state Z), and the report says so
//   pw-05 (M5-H2 r2, ci contract c 51989923891: `ac19-healthz-cycles` got a REPORT cut at about 64 KiB) a report larger than a pipe's buffer
//         reaches the reader whole: the watcher does not exit before stdout has drained
import { spawn, spawnSync } from 'node:child_process';
import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import { closeSync, existsSync, mkdtempSync, open, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, test } from '@jest/globals';
import { parseWatchReport } from '../../contract/support/headless.ts';
import type { WatchReport } from '../../contract/support/headless.ts';
import { waitFor } from '../../support/poll.ts';

const watcherPath = join(__dirname, '..', '..', 'fixtures', 'm1-s5', 'in-container', 'proc-watch.mjs');
const cleanup: (() => void)[] = [];

const scratch = (): string => {
	const dir = mkdtempSync(join(tmpdir(), 'nst-procwatch-'));
	cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
	return dir;
};

const child = (argv: string[]): ChildProcessWithoutNullStreams => {
	// its own process group, killed as a whole: a shell's `sleep` would otherwise outlive it and hold the pipes open
	const c = spawn(argv[0], argv.slice(1), { stdio: ['pipe', 'pipe', 'pipe'], detached: true });
	cleanup.push(() => {
		try {
			process.kill(-c.pid!, 'SIGKILL');
		} catch {
			// the group has ended already
		}
	});
	return c;
};

const startWatcher = (config: object): { w: ChildProcessWithoutNullStreams; out: () => string; exited: Promise<{ code: number | null; signal: string | null }> } => {
	const w = child(['node', watcherPath]);
	let out = '';
	w.stdout.on('data', (d: Buffer) => { out += d.toString('utf8'); });
	const exited = new Promise<{ code: number | null; signal: string | null }>(resolve => w.on('exit', (code, signal) => resolve({ code, signal })));
	w.stdin.write(`${JSON.stringify(config)}\n`);
	return { w, out: () => out, exited };
};

const lineOf = (out: string, prefix: string): string | undefined => out.split('\n').find(l => l.startsWith(prefix));

// each row starts real processes and the watcher (a Node start on the Pi takes about a second)
const rowTimeoutMs = 60_000;

describe('proc-watch.mjs when a /proc read blocks (M5-H2)', () => {
	afterEach(() => {
		for (const c of cleanup.splice(0)) c();
	});

	test('pw-01 control: without a stall the watcher reports, finds a needle in a child\'s argv, and lists no stall', async () => {
		const dir = scratch();
		// the marker is the shell's $0, so it stays in that process's argv while `sleep` runs
		const sleeper = child(['sh', '-c', 'sleep 60; true', 'nst-pw01-marker']);
		const { w, out, exited } = startWatcher({ needles: [{ label: 'marker', value: 'nst-pw01-marker' }], readyFile: join(dir, 'ready'), intervalMs: 20, stuckMs: 2_000 });
		await waitFor('WATCHING', async () => (out().includes('WATCHING') ? true : undefined), { timeoutMs: 20_000, intervalMs: 50 });
		w.stdin.end();
		expect(await exited).toEqual({ code: 0, signal: null });
		const report = parseWatchReport(out(), 'host', 'exit 0', '');
		expect(report.hits).toContainEqual({ label: 'marker', pid: sleeper.pid, where: 'cmdline' });
		expect(report.stalls).toEqual([]);
		expect(out()).not.toContain('STUCK ');
	}, rowTimeoutMs);

	test('pw-02 NEG: a read that never returns is named live and in an incomplete report within stopMs, and the test side fails on it', async () => {
		const dir = scratch();
		const fifo = join(dir, 'fifo');
		spawnSync('mkfifo', [fifo], { timeout: 10_000, killSignal: 'SIGKILL' });
		const target = child(['sleep', '60']);
		const { w, out, exited } = startWatcher({ needles: [], readyFile: join(dir, 'ready'), intervalMs: 20, stuckMs: 300, stopMs: 1_000, stallOn: { pid: target.pid, file: 'environ', path: fifo, atSample: 2 } });
		await waitFor('WATCHING', async () => (out().includes('WATCHING') ? true : undefined), { timeoutMs: 20_000, intervalMs: 50 });
		const stuck = await waitFor('a STUCK line', async () => lineOf(out(), 'STUCK '), { timeoutMs: 10_000, intervalMs: 50 });
		expect(JSON.parse(stuck.slice('STUCK '.length))).toEqual({ pid: target.pid, file: 'environ', path: `/proc/${target.pid}/environ`, forMs: expect.any(Number) });
		const closedAt = Date.now();
		w.stdin.end();
		const end = await exited;
		// the watcher ends within stopMs (1 s) plus slack
		expect(Date.now() - closedAt).toBeLessThan(10_000);
		expect(end.signal).toBe('SIGKILL');
		const report = JSON.parse(lineOf(out(), 'REPORT ')!.slice('REPORT '.length)) as { incomplete: string; stuck: { path: string } };
		expect(report.incomplete).toMatch(new RegExp(`^the sampler is stuck reading /proc/${target.pid}/environ \\(open for \\d+ ms\\); no report within 1000 ms after stdin closed$`));
		expect(() => parseWatchReport(out(), 'nst-test', 'report printed', '')).toThrow(new RegExp(`^the process watcher in nst-test is incomplete: the sampler is stuck reading /proc/${target.pid}/environ .*; STUCK \\{"pid":${target.pid},"file":"environ"`));
		expect(existsSync(fifo)).toBe(true);
	}, rowTimeoutMs);

	test('pw-03 a read that blocks and then returns: sampling resumes and the complete report lists the stall', async () => {
		const dir = scratch();
		const fifo = join(dir, 'fifo');
		spawnSync('mkfifo', [fifo], { timeout: 10_000, killSignal: 'SIGKILL' });
		const target = child(['sleep', '60']);
		const { w, out, exited } = startWatcher({ needles: [], readyFile: join(dir, 'ready'), intervalMs: 20, stuckMs: 300, stopMs: 5_000, stallOn: { pid: target.pid, file: 'cmdline', path: fifo, atSample: 2 } });
		await waitFor('a STUCK line', async () => lineOf(out(), 'STUCK '), { timeoutMs: 20_000, intervalMs: 50 });
		// a writer opens and closes the FIFO: the blocked open() returns and the read gets end-of-file
		await new Promise<void>((resolve, reject) => open(fifo, 'w', (error, fd) => {
			if (error) {
				reject(error);
				return;
			}
			closeSync(fd);
			resolve();
		}));
		w.stdin.end();
		expect(await exited).toEqual({ code: 0, signal: null });
		const report: WatchReport = parseWatchReport(out(), 'host', 'exit 0', '');
		expect(report.stalls).toEqual([{ pid: target.pid, file: 'cmdline', ms: expect.any(Number) }]);
		expect(report.stalls![0].ms).toBeGreaterThanOrEqual(300);
		// sampling went on after the stall
		expect(report.samples).toBeGreaterThan(3);
	}, rowTimeoutMs);

	test('pw-04 a zombie\'s cmdline and environ are not read; the report counts the skips and lists the process', async () => {
		const dir = scratch();
		// `sleep 0.2` ends while its parent has become `sleep 60` (exec), which never reaps it: a zombie for the rest of the row
		const parent = child(['sh', '-c', 'sleep 0.2 & echo $!; exec sleep 60']);
		let printed = '';
		parent.stdout.on('data', (d: Buffer) => { printed += d.toString('utf8'); });
		const zombie = Number(await waitFor('the zombie\'s pid', async () => (/^\d+\n/.test(printed) ? printed.trim() : undefined), { timeoutMs: 10_000, intervalMs: 20 }));
		await waitFor('the child to be a zombie', async () => {
			const stat = spawnSync('cat', [`/proc/${zombie}/stat`], { encoding: 'utf8', timeout: 5_000, killSignal: 'SIGKILL' }).stdout;
			return stat.slice(stat.lastIndexOf(')') + 2).startsWith('Z') ? true : undefined;
		}, { timeoutMs: 10_000, intervalMs: 50 });
		const { w, out, exited } = startWatcher({ needles: [], readyFile: join(dir, 'ready'), intervalMs: 20, stuckMs: 2_000 });
		await waitFor('WATCHING', async () => (out().includes('WATCHING') ? true : undefined), { timeoutMs: 20_000, intervalMs: 50 });
		w.stdin.end();
		expect(await exited).toEqual({ code: 0, signal: null });
		const report = parseWatchReport(out(), 'host', 'exit 0', '');
		// the watcher's process records carry `read` and `skippedByState` too (not in the WatchedProcess type the contract tests use)
		const z = report.processes.find(p => p.pid === zombie) as (WatchReport['processes'][number] & { read: { cmdline: boolean; environ: boolean }; skippedByState: number }) | undefined;
		expect(z?.states).toEqual(['Z']);
		expect(z?.read).toEqual({ cmdline: false, environ: false });
		expect(z?.skippedByState).toBe(report.samples);
		expect(report.unreadByState).toContainEqual({ pid: zombie, states: ['Z'] });
		expect(report.skippedReads).toBeGreaterThanOrEqual(2 * report.samples);
	}, rowTimeoutMs);

	test('pw-05 a report larger than a pipe buffer (64 KiB) reaches the reader whole, the last byte included', async () => {
		const dir = scratch();
		// a 100 000-character argument (under the kernel's 128 KiB per-argument limit) puts more than 64 KiB in the report by itself
		const big = `nst-pw05-${'x'.repeat(100_000)}`;
		const holder = child(['sh', '-c', 'sleep 60; true', big]);
		const { w, out, exited } = startWatcher({ needles: [], readyFile: join(dir, 'ready'), intervalMs: 20, stuckMs: 2_000 });
		await waitFor('WATCHING', async () => (out().includes('WATCHING') ? true : undefined), { timeoutMs: 20_000, intervalMs: 50 });
		w.stdin.end();
		expect(await exited).toEqual({ code: 0, signal: null });
		await waitFor('the watcher\'s stdout to close', async () => (w.stdout.readableEnded ? true : undefined), { timeoutMs: 10_000, intervalMs: 50 });
		const line = lineOf(out(), 'REPORT ')!;
		expect(line.length).toBeGreaterThan(100_000);
		const report = parseWatchReport(out(), 'host', 'exit 0', '');
		expect(report.processes.find(p => p.pid === holder.pid)?.argv).toEqual(['sh', '-c', 'sleep 60; true', big]);
	}, rowTimeoutMs);
});
