// M3-AC25, integration (docs/backlog/M3.md §M3-S6d; docs/test-plans/M3-S6d.md; ADR-0003 A15 §4 (a)): the CLI's temp files live on
// the data volume and are removed every cycle. The real supervisor (runSupervisor with its own CliRunner) drives REAL child
// processes: the fixture CLI (tests/fixtures/m3-s1/fixture-cli.mjs), which records every child's TMPDIR and what was in it when the
// child started, and keeps upstream's leak (its `server start` writes each POST /resources body to os.tmpdir() and never removes it).
// The supervisor is given a data directory of the test's own through the seam `cliTmpDir` (§Seams 2; the image's default is
// /data/cli-tmp, checked by the contract layer), and its own TMPDIR is a directory of the test's own (`sup-tmp`), standing for the
// container's memory-backed /tmp. Real timers.
//   ac25-i0  the upstream premise, at the pin: the real pinned CLI's `server start`, given TMPDIR=<dir>, leaves a file of exactly the
//            uploaded size in <dir> after a multipart POST /resources of a 3 000 000-byte file, and still after the answer (the leak
//            A15 §4 names). Passes before the feature: if it fails at an unchanged pin, report it; at a pin bump upstream may have
//            fixed the leak (the architect amends M3-AC25 first).
//   ac25-i1  the supervisor creates cliTmpDir with mode 0700 (it did not exist); every CLI child it starts (boot and two cycles) has
//            TMPDIR = cliTmpDir; the supervisor's own TMPDIR (its env object and process.env) is unchanged.
//   ac25-i2  CONTROL of the start-up removal: a file, a dot file, a non-empty subdirectory and a symlink to a file outside, planted in
//            cliTmpDir before the supervisor starts, are gone once /healthz reads `ready`; the first CLI child saw an empty
//            directory; the symlink's target outside is untouched.
//   ac25-i4  (ADR-0003 A18 §2) an existing cliTmpDir with mode 0755 (planted, with an entry) reads 0700 at ready.
//   ac25-i5  NEG (A18 §2): a cliTmpDir that is a symlink to a directory holding a marker: the supervisor logs
//            `cannot create the CLI temp directory <cliTmpDir> (not a directory)` and exits 73 before any CLI child starts; it never
//            follows the link: the marker is still there with its content and mode, and the target directory's mode is unchanged.
//            Control: the same boot with cliTmpDir absent starts CLI children (ac25-i1).
//   ac25-i3  after a POST /resources of a 3 000 000-byte marker file, sup-tmp holds no file of that size and cliTmpDir holds one
//            (NEG: upstream's leak, made visible where we put it); it is still there while the server runs. After the next cycle
//            cliTmpDir is empty, the cycle's first CLI child (started after the old server had ended) saw it empty, and the
//            resource still reads back with a sha256 equal to the original. A second upload and cycle: the same.
import { afterEach, beforeEach, describe, expect, jest, test } from '@jest/globals';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import type { Server } from 'node:http';
import { get } from 'node:http';
import { createServer } from 'node:net';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as supervisorModule from '../../../packages/headless/src/supervisor.ts';
import { waitFor, withTimeout } from '../../support/poll.ts';
import { findRepoRoot } from '../../support/repoRoot.ts';

jest.setTimeout(120_000);

interface Api {
	baseUrl: string;
	token: string;
}

interface ExpectedSupervisor {
	strategy: {
		status(): { state: string };
		requestSync(reason: 'timer' | 'write' | 'manual'): Promise<unknown>;
		withApi: <T>(fn: (api: Api) => Promise<T>, options?: { write?: boolean }) => Promise<T>;
	};
	health: Server;
	shutdown: (code?: number) => Promise<void>;
}

interface Rec {
	pid: number;
	command: string;
	t: number;
	tmpdir?: string | null;
	tmpEntries?: string[] | null | 'missing';
	code?: number | null;
	signal?: string | null;
}

const runSupervisor = supervisorModule.runSupervisor as unknown as (options: Record<string, unknown>) => Promise<ExpectedSupervisor | null>;
const fixtureCli = join(findRepoRoot(), 'tests', 'fixtures', 'm3-s1', 'fixture-cli.mjs');
const realCli = join(findRepoRoot(), 'packages', 'headless', 'node_modules', 'joplin', 'main.js');
const markerSize = 3_000_000;
const sha = (b: Buffer): string => createHash('sha256').update(b).digest('hex');

// A 3 000 000-byte file whose bytes are this run's own (a random head, then a pattern), never note content.
const markerFile = (): Buffer => {
	const b = Buffer.alloc(markerSize, 0x6e);
	randomBytes(64).copy(b);
	return b;
};

const freePort = (): Promise<number> => new Promise((resolve, reject) => {
	const srv = createServer();
	srv.once('error', reject);
	srv.listen(0, '127.0.0.1', () => {
		const { port } = srv.address() as AddressInfo;
		srv.close(() => resolve(port));
	});
});

const procAlive = (pid: number): boolean => {
	try {
		const stat = readFileSync(`/proc/${pid}/stat`, 'utf8');
		return stat.slice(stat.lastIndexOf(')') + 2).split(' ')[0] !== 'Z';
	} catch {
		return false;
	}
};

// Every regular file under `dir` (recursively) with its size.
const filesUnder = (dir: string): { path: string; size: number }[] => {
	if (!existsSync(dir)) return [];
	const out: { path: string; size: number }[] = [];
	for (const name of readdirSync(dir)) {
		const p = join(dir, name);
		const st = lstatSync(p);
		if (st.isDirectory()) out.push(...filesUnder(p));
		else if (st.isFile()) out.push({ path: p, size: st.size });
	}
	return out;
};

const getJson = (port: number, path: string): Promise<{ status: number; body: Record<string, unknown> }> => new Promise((resolve, reject) => {
	const req = get({ host: '127.0.0.1', port, path, agent: false }, res => {
		let text = '';
		res.setEncoding('utf8');
		res.on('data', chunk => {
			text += chunk;
		});
		res.on('end', () => {
			try {
				resolve({ status: res.statusCode ?? 0, body: JSON.parse(text) as Record<string, unknown> });
			} catch (error) {
				reject(error);
			}
		});
	});
	req.on('error', reject);
});

const multipartBody = (file: Buffer, boundary: string, props: Record<string, unknown>): Buffer => Buffer.concat([
	Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="props"\r\n\r\n${JSON.stringify(props)}\r\n`),
	Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="data"; filename="nstm3s6d.bin"\r\nContent-Type: application/octet-stream\r\n\r\n`),
	file,
	Buffer.from(`\r\n--${boundary}--\r\n`),
]);

describe('M3-S6d the CLI\'s temp files live on the data volume and are removed every cycle (M3-AC25)', () => {
	let dir: string;
	let profileDir: string;
	let secretsDir: string;
	let supTmp: string;
	let cliTmp: string;
	let lines: string[];
	let exits: number[];
	let sup: ExpectedSupervisor | undefined;
	let env: Record<string, string | undefined>;
	let real: ChildProcess | undefined;

	beforeEach(() => {
		dir = mkdtempSync(join(tmpdir(), 'nst-m3s6d-'));
		profileDir = join(dir, 'data', 'profile');
		cliTmp = join(dir, 'data', 'cli-tmp');
		supTmp = join(dir, 'sup-tmp');
		secretsDir = join(dir, 'secrets');
		mkdirSync(join(dir, 'data'), { mode: 0o700 });
		mkdirSync(profileDir, { mode: 0o700 });
		mkdirSync(supTmp);
		mkdirSync(secretsDir);
		writeFileSync(join(secretsDir, 'joplin_password'), 'nstm3s6dsyncpw\n');
		writeFileSync(join(secretsDir, 'e2ee_master_password'), 'nstm3s6dmasterpw');
		lines = [];
		exits = [];
		sup = undefined;
		real = undefined;
		env = { JOPLIN_SERVER_URL: 'http://web:8089/joplin-server', JOPLIN_USERNAME: 'm3s6d@example.com', PATH: process.env.PATH, TMPDIR: supTmp };
	});

	afterEach(async () => {
		if (sup && exits.length === 0) await withTimeout('cleanup shutdown', sup.shutdown(0), 20_000).catch(() => undefined);
		for (const { pid } of records('pids.jsonl')) {
			if (procAlive(pid)) {
				try {
					process.kill(pid, 'SIGKILL');
				} catch {
					// already gone
				}
			}
		}
		if (real && real.exitCode === null) {
			const exited = new Promise(resolve => real?.once('exit', resolve));
			real.kill('SIGKILL');
			await exited;
		}
		rmSync(dir, { recursive: true, force: true });
	});

	const records = (file: 'pids.jsonl' | 'ends.jsonl'): Rec[] => {
		const p = join(profileDir, file);
		if (!existsSync(p)) return [];
		return readFileSync(p, 'utf8').trim().split('\n').filter(l => l !== '').map(l => JSON.parse(l) as Rec);
	};

	const start = async (): Promise<ExpectedSupervisor | null> => {
		writeFileSync(join(profileDir, 'control.json'), '{}');
		return runSupervisor({
			env,
			cliBinPath: fixtureCli,
			secretsDir,
			profileDir,
			// §Seams 2: where the CLI's temp files go (default /data/cli-tmp).
			cliTmpDir: cliTmp,
			healthHost: '127.0.0.1',
			healthPort: 0,
			dataApiPort: await freePort(),
			pid: 4242,
			pingTarget: async () => ({ ok: true, detail: 'ok' }),
			write: (line: string) => lines.push(line),
			exit: (code: number) => exits.push(code),
		});
	};

	const boot = async (): Promise<ExpectedSupervisor> => {
		const s = await start();
		if (!s) throw new Error(`runSupervisor returned null; log:\n${lines.join('\n')}`);
		sup = s;
		const { port } = s.health.address() as AddressInfo;
		await waitFor('/healthz to read ready', async () => {
			const r = await getJson(port, '/healthz');
			return r.status === 200 && r.body.state === 'ready' ? true : undefined;
		}, {
			timeoutMs: 30_000,
			intervalMs: 50,
			failFast: () => (exits.length > 0 ? `the supervisor exited ${exits[0]}; log:\n${lines.join('\n')}` : undefined),
		});
		return s;
	};

	const upload = (s: ExpectedSupervisor, file: Buffer): Promise<string> => s.strategy.withApi(async api => {
		const res = await fetch(`${api.baseUrl}/resources?token=${api.token}`, { method: 'POST', body: file, headers: { 'Content-Type': 'application/octet-stream' }, signal: AbortSignal.timeout(60_000) });
		const body = await res.json() as { id?: string };
		if (res.status !== 200 || !body.id) throw new Error(`POST /resources answered ${res.status}`);
		return body.id;
	}, { write: true });

	const readBack = (s: ExpectedSupervisor, id: string): Promise<Buffer> => s.strategy.withApi(async api => {
		const res = await fetch(`${api.baseUrl}/resources/${id}/file?token=${api.token}`, { signal: AbortSignal.timeout(60_000) });
		if (res.status !== 200) throw new Error(`GET /resources/${id}/file answered ${res.status}`);
		return Buffer.from(await res.arrayBuffer());
	});

	test('ac25-i0 the upstream premise: the pinned CLI leaves a multipart upload of 3 000 000 bytes in its TMPDIR after answering', async () => {
		const profile = join(dir, 'real-profile');
		const tmp = join(dir, 'real-tmp');
		mkdirSync(profile);
		mkdirSync(tmp);
		const port = await freePort();
		const token = randomBytes(16).toString('hex');
		for (const [key, value] of [['api.token', token], ['api.port', String(port)]]) {
			const r = spawnSync(process.execPath, [realCli, '--profile', profile, 'config', key, value], { encoding: 'utf8', timeout: 60_000, killSignal: 'SIGKILL', env: { PATH: process.env.PATH, HOME: dir, TMPDIR: tmp } });
			if (r.status !== 0) throw new Error(`joplin config ${key} exited ${r.status}`);
		}
		// Its output is not kept: the request lines carry the token.
		real = spawn(process.execPath, [realCli, '--profile', profile, 'server', 'start'], { stdio: 'ignore', env: { PATH: process.env.PATH, HOME: dir, TMPDIR: tmp } });
		await waitFor('the CLI Data API to answer /ping', async () => {
			try {
				const res = await fetch(`http://127.0.0.1:${port}/ping`, { signal: AbortSignal.timeout(2_000) });
				return (await res.text()) === 'JoplinClipperServer' ? true : undefined;
			} catch {
				return undefined;
			}
		}, { timeoutMs: 60_000, intervalMs: 250 });
		const before = filesUnder(tmp).filter(f => f.size === markerSize);
		const file = markerFile();
		const boundary = `nstm3s6d${randomBytes(8).toString('hex')}`;
		const res = await fetch(`http://127.0.0.1:${port}/resources?token=${token}`, {
			method: 'POST', body: multipartBody(file, boundary, { title: 'nstm3s6d i0' }), headers: { 'Content-Type': `multipart/form-data; boundary=${boundary}` }, signal: AbortSignal.timeout(60_000),
		});
		const created = await res.json() as { id?: string };
		expect({ status: res.status, id: typeof created.id }).toEqual({ status: 200, id: 'string' });
		const leaked = filesUnder(tmp).filter(f => f.size === markerSize);
		expect({ before: before.length, after: leaked.length }).toEqual({ before: 0, after: 1 });
		expect(sha(readFileSync(leaked[0].path))).toBe(sha(file));
		const back = await fetch(`http://127.0.0.1:${port}/resources/${String(created.id)}/file?token=${token}`, { signal: AbortSignal.timeout(60_000) });
		expect(sha(Buffer.from(await back.arrayBuffer()))).toBe(sha(file));
	});

	test('ac25-i1 cliTmpDir is created 0700; every CLI child has TMPDIR = cliTmpDir; the supervisor\'s own TMPDIR is unchanged', async () => {
		const processTmp = process.env.TMPDIR;
		expect(existsSync(cliTmp)).toBe(false);
		const s = await boot();
		await s.strategy.requestSync('manual');
		await s.strategy.requestSync('manual');
		expect({ exists: existsSync(cliTmp), directory: existsSync(cliTmp) && statSync(cliTmp).isDirectory() }).toEqual({ exists: true, directory: true });
		expect((statSync(cliTmp).mode & 0o777).toString(8)).toBe('700');
		const children = records('pids.jsonl');
		const commands = new Set(children.map(c => c.command));
		// Every kind of child the supervisor starts in a boot and a cycle (non-vacuous: they were all seen).
		for (const c of ['config', 'sync', 'server start']) expect({ child: c, seen: commands.has(c) }).toEqual({ child: c, seen: true });
		expect(children.filter(c => c.tmpdir !== cliTmp).map(c => ({ command: c.command, tmpdir: c.tmpdir }))).toEqual([]);
		expect({ envTMPDIR: env.TMPDIR, processTMPDIR: process.env.TMPDIR }).toEqual({ envTMPDIR: supTmp, processTMPDIR: processTmp });
	});

	test('ac25-i2 CONTROL entries planted in cliTmpDir before the start are gone once /healthz reads ready; the first child saw it empty; a symlink\'s target is untouched', async () => {
		const outside = join(dir, 'outside');
		mkdirSync(outside);
		writeFileSync(join(outside, 'keep.txt'), 'nstm3s6d keep');
		mkdirSync(cliTmp, { mode: 0o700 });
		writeFileSync(join(cliTmp, 'upload_planted'), Buffer.alloc(1024, 0x70));
		writeFileSync(join(cliTmp, '.planted-dot'), 'x');
		mkdirSync(join(cliTmp, 'planted-dir', 'nested'), { recursive: true });
		writeFileSync(join(cliTmp, 'planted-dir', 'nested', 'f'), 'x');
		symlinkSync(join(outside, 'keep.txt'), join(cliTmp, 'planted-link'));
		expect(readdirSync(cliTmp).sort()).toEqual(['.planted-dot', 'planted-dir', 'planted-link', 'upload_planted']);
		await boot();
		expect({ cliTmpEntriesAtReady: readdirSync(cliTmp) }).toEqual({ cliTmpEntriesAtReady: [] });
		const first = records('pids.jsonl')[0];
		expect({ firstChild: first?.command, sawEntries: first?.tmpEntries }).toEqual({ firstChild: first?.command, sawEntries: [] });
		expect(readFileSync(join(outside, 'keep.txt'), 'utf8')).toBe('nstm3s6d keep');
	});

	test('ac25-i3 an upload leaves its temp file in cliTmpDir, not in the supervisor\'s TMPDIR (NEG); the next cycle removes it; the resource reads back intact', async () => {
		const s = await boot();
		for (const round of [1, 2]) {
			const file = markerFile();
			const id = await upload(s, file);
			const ofSize = (d: string) => filesUnder(d).filter(f => f.size === markerSize);
			expect({ round, inSupervisorTmp: ofSize(supTmp).length, inCliTmp: ofSize(cliTmp).length }).toEqual({ round, inSupervisorTmp: 0, inCliTmp: 1 });
			expect(sha(readFileSync(ofSize(cliTmp)[0].path))).toBe(sha(file));
			// Not removed while a CLI process runs.
			expect(s.strategy.status().state).toBe('serving');
			const oldServer = records('pids.jsonl').filter(r => r.command === 'server start').pop();
			const childrenBefore = records('pids.jsonl').length;
			await s.strategy.requestSync('manual');
			expect({ round, cliTmpAfterTheCycle: readdirSync(cliTmp) }).toEqual({ round, cliTmpAfterTheCycle: [] });
			// The cycle's first child started after the old server had ended, and saw an empty directory.
			const oldEnd = records('ends.jsonl').find(r => r.pid === oldServer?.pid);
			const firstOfCycle = records('pids.jsonl')[childrenBefore];
			expect({ round, oldServerEnded: oldEnd !== undefined, startedAfterIt: oldEnd !== undefined && firstOfCycle !== undefined && firstOfCycle.t >= oldEnd.t, sawEntries: firstOfCycle?.tmpEntries })
				.toEqual({ round, oldServerEnded: true, startedAfterIt: true, sawEntries: [] });
			expect(sha(await readBack(s, id))).toBe(sha(file));
		}
	});

	test('ac25-i4 an existing cliTmpDir with mode 0755 reads 0700 at ready', async () => {
		mkdirSync(cliTmp);
		chmodSync(cliTmp, 0o755);
		writeFileSync(join(cliTmp, 'upload_planted'), 'x');
		expect((statSync(cliTmp).mode & 0o777).toString(8)).toBe('755');
		await boot();
		expect({ mode: (statSync(cliTmp).mode & 0o777).toString(8), realDirectory: lstatSync(cliTmp).isDirectory(), entries: readdirSync(cliTmp) }).toEqual({ mode: '700', realDirectory: true, entries: [] });
	});

	test('ac25-i5 NEG a cliTmpDir that is a symlink to a directory: exit 73 with the line, before any CLI child; the link is never followed', async () => {
		const target = join(dir, 'link-target');
		mkdirSync(target);
		chmodSync(target, 0o755);
		writeFileSync(join(target, 'marker'), 'nstm3s6d marker');
		chmodSync(join(target, 'marker'), 0o644);
		symlinkSync(target, cliTmp);
		const s = await start();
		if (s) sup = s;
		await waitFor('the supervisor to exit', async () => (exits.length > 0 ? true : undefined), { timeoutMs: 30_000, intervalMs: 50, failFast: () => (exits.length === 0 && records('pids.jsonl').length > 0 ? 'a CLI child started' : undefined) })
			.catch(error => {
				throw new Error(`${(error as Error).message}: it did not refuse the symlinked cliTmpDir (exits ${JSON.stringify(exits)}; CLI children ${records('pids.jsonl').length}; log tail:\n${lines.slice(-10).join('\n')})`);
			});
		const line = `cannot create the CLI temp directory ${cliTmp} (not a directory)`;
		expect({ exits, refusalLines: lines.filter(l => l.endsWith(line)).length, cliChildren: records('pids.jsonl') }).toEqual({ exits: [73], refusalLines: 1, cliChildren: [] });
		expect({
			stillALink: lstatSync(cliTmp).isSymbolicLink(),
			targetEntries: readdirSync(target),
			marker: readFileSync(join(target, 'marker'), 'utf8'),
			markerMode: (statSync(join(target, 'marker')).mode & 0o777).toString(8),
			targetMode: (statSync(target).mode & 0o777).toString(8),
		}).toEqual({ stillALink: true, targetEntries: ['marker'], marker: 'nstm3s6d marker', markerMode: '644', targetMode: '755' });
	});
});
