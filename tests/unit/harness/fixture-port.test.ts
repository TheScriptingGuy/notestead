// M4-H2 (docs/test-plans/M4-closeout.md §"Harness defects"; docs/test-plans/M4-S1a.md §"CI on `df13159`" 2; the host-side twin of
// M3-F4, ADR-0003 A12): a port an integration test picks for a child to bind later must lie outside the kernel's ephemeral range, in
// a block of its own per Jest worker. Inside the range, the gap between picking and binding lets another worker's listen(0) or any
// loopback client's source port (then 60 s of TIME_WAIT) take it: sb06's EADDRINUSE on 41123 in ci 51442099967.
//   fp01 tests/support/fixturePort.ts `fixturePort()` returns a port below the ephemeral range read from
//        /proc/sys/net/ipv4/ip_local_port_range, inside this worker's block (`fixturePortBlock(JEST_WORKER_ID)`), and bindable on
//        127.0.0.1; 20 calls give 20 different ports. Blocks of workers 1..8 don't overlap and all end below the range.
//   fp02 characterisation (the reason, and the row's control): 50 listen(0) on 127.0.0.1 all get ports inside the ephemeral range, so
//        a port below it is never handed out by listen(0) (nor as a source port, which comes from the same range).
//   fp03 a port in the block that is taken is skipped: with the next candidate held by a listener, fixturePort() returns another one.
//   fp04 (static) no file under tests/integration picks a child's port with a bind-0 helper: none defines `freePort` or imports it,
//        and every file that passes a `dataApiPort` or `healthPort` it picked uses fixturePort(). Control: the scan sees the files that
//        set those ports.
import { describe, expect, test } from '@jest/globals';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { createServer } from 'node:net';
import type { AddressInfo, Server } from 'node:net';
import { join, relative } from 'node:path';
import { findRepoRoot } from '../../support/repoRoot.ts';

const repo = findRepoRoot();
const helperPath = join(repo, 'tests', 'support', 'fixturePort.ts');

interface FixturePortModule {
	fixturePort: () => Promise<number>;
	fixturePortBlock: (workerId: number) => { low: number; high: number };
	ephemeralRange: () => { low: number; high: number };
}

const loadHelper = async (): Promise<FixturePortModule> => {
	if (!existsSync(helperPath)) throw new Error('Missing harness helper (M4-H2): tests/support/fixturePort.ts does not exist');
	return await import(helperPath) as FixturePortModule;
};

const procRange = (): { low: number; high: number } => {
	const [low, high] = readFileSync('/proc/sys/net/ipv4/ip_local_port_range', 'utf8').trim().split(/\s+/).map(Number);
	return { low, high };
};

const listen = (port: number): Promise<Server> => new Promise((resolve, reject) => {
	const s = createServer();
	s.once('error', reject);
	s.listen(port, '127.0.0.1', () => resolve(s));
});
const close = (s: Server): Promise<void> => new Promise(resolve => s.close(() => resolve()));

const tsFilesUnder = (dir: string): string[] => (existsSync(dir) ? readdirSync(dir).flatMap(name => {
	const path = join(dir, name);
	if (statSync(path).isDirectory()) return tsFilesUnder(path);
	return name.endsWith('.ts') ? [path] : [];
}) : []);

describe('M4-H2 integration fixtures take their ports below the ephemeral range', () => {
	test('fp01 fixturePort() is below the ephemeral range, in this worker\'s block, bindable and distinct; worker blocks are disjoint', async () => {
		const h = await loadHelper();
		const range = procRange();
		expect(h.ephemeralRange()).toEqual(range);
		const worker = Number(process.env.JEST_WORKER_ID ?? '1');
		const block = h.fixturePortBlock(worker);
		const ports: number[] = [];
		for (let i = 0; i < 20; i++) ports.push(await h.fixturePort());
		expect(new Set(ports).size).toBe(20);
		expect(ports.filter(p => p >= range.low || p < block.low || p > block.high)).toEqual([]);
		for (const p of ports.slice(0, 3)) await close(await listen(p));
		const blocks = Array.from({ length: 8 }, (_, i) => h.fixturePortBlock(i + 1));
		const overlaps = blocks.flatMap((a, i) => blocks.slice(i + 1).filter(b => a.low <= b.high && b.low <= a.high).map(b => `${a.low}-${a.high}/${b.low}-${b.high}`));
		expect({ overlaps, allBelow: blocks.every(b => b.high < range.low && b.low > 1024) }).toEqual({ overlaps: [], allBelow: true });
	});

	test('fp02 characterisation: 50 listen(0) all get ports inside the ephemeral range (so a port below it is never handed out)', async () => {
		const range = procRange();
		const servers: Server[] = [];
		for (let i = 0; i < 50; i++) servers.push(await listen(0));
		const ports = servers.map(s => (s.address() as AddressInfo).port);
		await Promise.all(servers.map(close));
		expect(ports.filter(p => p < range.low || p > range.high)).toEqual([]);
	});

	test('fp03 a taken port in the block is skipped', async () => {
		const h = await loadHelper();
		const first = await h.fixturePort();
		const held = await listen(first + 1).catch(() => undefined);
		try {
			const next = await h.fixturePort();
			expect(next).not.toBe(first);
			if (held) expect(next).not.toBe(first + 1);
			await close(await listen(next));
		} finally {
			if (held) await close(held);
		}
	});

	test('fp04 (static) no integration file picks a child\'s port with a bind-0 helper; control: the port setters are seen', () => {
		const files = tsFilesUnder(join(repo, 'tests', 'integration'));
		const text = new Map(files.map(f => [relative(repo, f), readFileSync(f, 'utf8')]));
		const setters = [...text].filter(([, t]) => /\b(?:dataApiPort|healthPort)\s*[:=]\s*await\b|\bport\s*=\s*await\b/.test(t)).map(([f]) => f);
		expect(setters).toEqual(expect.arrayContaining(['tests/integration/m3-s2/serve-back.test.ts', 'tests/integration/m3-s5/pin-refusal.test.ts']));
		const bindZero = [...text].filter(([, t]) => /\bfreePort\b/.test(t)).map(([f]) => f);
		expect(bindZero).toEqual([]);
		const notFixture = setters.filter(f => !/\bfixturePort\(\)/.test(text.get(f) ?? '') && !/from '\.\/support\.ts'/.test(text.get(f) ?? ''));
		expect(notFixture).toEqual([]);
	});
});
