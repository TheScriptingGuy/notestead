// M3-AC2, in-process part (docs/backlog/M3.md §M3-S1; docs/test-plans/M3-S1.md): the real supervisor (runSupervisor with
// its own CliRunner) drives REAL child processes, the fixture CLI tests/fixtures/m3-s1/fixture-cli.mjs, on a temp
// profile. Real timers. Linux /proc is the witness for leftovers and zombies (state Z).
//   i01 (AC2 NEG): cycles against fixture children that exit immediately complete in under 10 s each and don't hang in
//       "stop"; no child of a finished cycle is left running or as a zombie.
//   i02 (AC2 NEG): the server child has already exited on its own when a cycle is requested; the cycle still completes
//       and exactly one server runs afterwards.
//   i03, i04 (AC1/AC2 graceful shutdown): shutdown → exit 0 in under 10 s with no fixture process left, also when the
//       server ignores SIGTERM.
// The container part of M3-AC2 (podman SIGTERM, the image's init, `joplin version` on the next start) is
// tests/contract/m3-s1/shutdown.test.ts.
import { afterEach, beforeEach, describe, expect, jest, test } from '@jest/globals';
import type { Server } from 'node:http';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as supervisorModule from '../../../packages/headless/src/supervisor.ts';
import { waitFor, withTimeout } from '../../support/poll.ts';
import { findRepoRoot } from '../../support/repoRoot.ts';

jest.setTimeout(90_000);

interface ExpectedSupervisor {
	strategy: { status(): { state: string }; requestSync?: (reason: 'timer' | 'write' | 'manual') => Promise<unknown> };
	started: Promise<void>;
	shutdown: (code?: number) => Promise<void>;
	health: Server;
}

const runSupervisor = supervisorModule.runSupervisor as unknown as (options: Record<string, unknown>) => Promise<ExpectedSupervisor | null>;
const fixtureCli = join(findRepoRoot(), 'tests', 'fixtures', 'm3-s1', 'fixture-cli.mjs');

const freePort = (): Promise<number> => new Promise((resolve, reject) => {
	const srv = createServer();
	srv.once('error', reject);
	srv.listen(0, '127.0.0.1', () => {
		const address = srv.address();
		srv.close(() => (typeof address === 'object' && address ? resolve(address.port) : reject(new Error('no port'))));
	});
});

// 'gone' | 'zombie' | 'alive' for a pid, from /proc/<pid>/stat.
const procState = (pid: number): 'gone' | 'zombie' | 'alive' => {
	try {
		const stat = readFileSync(`/proc/${pid}/stat`, 'utf8');
		return stat.slice(stat.lastIndexOf(')') + 2).split(' ')[0] === 'Z' ? 'zombie' : 'alive';
	} catch {
		return 'gone';
	}
};

// Runs `promise` with a deadline (a hang fails with a message) and measures it.
const withinMs = async <T>(what: string, ms: number, promise: Promise<T>): Promise<{ value: T; ms: number }> => {
	const t0 = Date.now();
	const value = await withTimeout(`${what} (it hangs)`, promise, ms);
	return { value, ms: Date.now() - t0 };
};

describe('M3-AC2 supervisor with real fixture children (integration)', () => {
	let dir: string;
	let profileDir: string;
	let secretsDir: string;
	let lines: string[];
	let exits: { code: number; t: number }[];
	let sup: ExpectedSupervisor | null;

	beforeEach(() => {
		dir = mkdtempSync(join(tmpdir(), 'm3s1-int-'));
		profileDir = join(dir, 'data', 'profile');
		secretsDir = join(dir, 'secrets');
		mkdirSync(secretsDir);
		mkdirSync(profileDir, { recursive: true, mode: 0o700 });
		writeFileSync(join(secretsDir, 'joplin_password'), 'nstm3s1syncpw Δ$x!\n');
		writeFileSync(join(secretsDir, 'e2ee_master_password'), 'nstm3s1masterpw Δ$x!');
		lines = [];
		exits = [];
		sup = null;
	});

	afterEach(async () => {
		if (sup && exits.length === 0) await withinMs('cleanup shutdown', 20_000, sup.shutdown(0)).catch(() => undefined);
		// Never leave a fixture process behind, whatever the supervisor did.
		for (const { pid } of pids()) {
			if (procState(pid) === 'alive') {
				try {
					process.kill(pid, 'SIGKILL');
				} catch {
					// already gone
				}
			}
		}
		rmSync(dir, { recursive: true, force: true });
	});

	const pids = (): { pid: number; command: string; t: number }[] => {
		const file = join(profileDir, 'pids.jsonl');
		if (!existsSync(file)) return [];
		return readFileSync(file, 'utf8').trim().split('\n').filter(l => l !== '').map(l => JSON.parse(l) as { pid: number; command: string; t: number });
	};
	const liveServers = (): number[] => pids().filter(p => p.command === 'server start' && procState(p.pid) === 'alive').map(p => p.pid);
	const leftovers = (except: number[] = []): { pid: number; command: string; state: string }[] => pids()
		.filter(p => !except.includes(p.pid))
		.map(p => ({ pid: p.pid, command: p.command, state: procState(p.pid) }))
		.filter(p => p.state !== 'gone');

	const boot = async (control: Record<string, unknown> = {}): Promise<ExpectedSupervisor> => {
		writeFileSync(join(profileDir, 'control.json'), JSON.stringify(control));
		const s = await runSupervisor({
			env: { JOPLIN_SERVER_URL: 'http://web:8089/joplin-server', JOPLIN_USERNAME: 'm3s1@example.com', PATH: process.env.PATH },
			cliBinPath: fixtureCli,
			secretsDir,
			profileDir,
			healthHost: '127.0.0.1',
			healthPort: 0,
			dataApiPort: await freePort(),
			pid: 4242,
			pingTarget: async () => ({ ok: true, detail: 'ok' }),
			write: (line: string) => lines.push(line),
			exit: (code: number) => exits.push({ code, t: Date.now() }),
		});
		if (!s) throw new Error(`runSupervisor returned null; log:\n${lines.join('\n')}`);
		sup = s;
		await waitFor('the supervisor serving the fixture Data API', async () => (s.strategy.status().state === 'serving' ? true : undefined), {
			timeoutMs: 30_000,
			intervalMs: 50,
			failFast: () => (exits.length > 0 ? `the supervisor exited ${exits[0].code}; log:\n${lines.join('\n')}` : undefined),
		}).catch(error => {
			throw new Error(`${(error as Error).message}; state ${s.strategy.status().state}; log tail:\n${lines.slice(-15).join('\n')}`);
		});
		return s;
	};

	const cycle = (s: ExpectedSupervisor): Promise<unknown> => {
		if (typeof s.strategy.requestSync !== 'function') {
			throw new Error('Missing feature (ADR-0003 Decision 2; test plan §Seams): strategy.requestSync(reason) does not exist, so no cycle can be run');
		}
		return s.strategy.requestSync('manual');
	};

	test('i01 NEG: cycles against children that exit immediately complete in under 10 s each, back to serving, no leftover or zombie', async () => {
		const s = await boot();
		for (let i = 1; i <= 3; i++) {
			const before = liveServers();
			expect(before).toHaveLength(1);
			const { ms } = await withinMs(`cycle ${i}`, 10_000, cycle(s));
			expect(ms).toBeLessThan(10_000);
			expect(s.strategy.status().state).toBe('serving');
			const now = liveServers();
			expect(now).toHaveLength(1);
			expect(now[0]).not.toBe(before[0]);
			expect(leftovers(now)).toEqual([]);
		}
		expect(exits).toEqual([]);
	});

	test('i02 NEG: the server has already exited on its own when the cycle is requested → the cycle completes, one server runs again', async () => {
		const s = await boot();
		const [old] = liveServers();
		writeFileSync(join(profileDir, 'server-exit-now'), '');
		await waitFor('the fixture server to exit on its own', async () => (procState(old) === 'gone' ? true : undefined), { timeoutMs: 10_000, intervalMs: 20 });
		await withinMs('the cycle after the server died', 10_000, cycle(s));
		await waitFor('serving with one server', async () => (s.strategy.status().state === 'serving' && liveServers().length === 1 ? true : undefined), { timeoutMs: 15_000, intervalMs: 50 })
			.catch(error => {
				throw new Error(`${(error as Error).message}; state ${s.strategy.status().state}, live servers ${JSON.stringify(liveServers())}; log tail:\n${lines.slice(-15).join('\n')}`);
			});
		expect(leftovers(liveServers())).toEqual([]);
		expect(exits).toEqual([]);
	});

	test('i03: shutdown while serving → exit 0 in under 10 s, no fixture process left (running or zombie)', async () => {
		const s = await boot();
		const t0 = Date.now();
		await withinMs('shutdown', 15_000, s.shutdown(0));
		expect(exits.map(e => e.code)).toEqual([0]);
		expect(exits[0].t - t0).toBeLessThan(10_000);
		expect(leftovers()).toEqual([]);
	});

	test('i04: shutdown while serving, server ignores SIGTERM → still exit 0 in under 10 s, the server is gone (SIGKILL)', async () => {
		const s = await boot({ serverIgnoresSigterm: true });
		const t0 = Date.now();
		await withinMs('shutdown', 20_000, s.shutdown(0));
		expect(exits.map(e => e.code)).toEqual([0]);
		expect(exits[0].t - t0).toBeLessThan(10_000);
		expect(leftovers()).toEqual([]);
	});
});
