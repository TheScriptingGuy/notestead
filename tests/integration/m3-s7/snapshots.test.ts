// M3-AC14 (docs/backlog/M3.md §M3-S7; docs/test-plans/M3-S7.md; ADR-0005 §4): when the CLI version differs from the one recorded in
// /data/profile-version.json, the supervisor writes /data/snapshots/profile-<old>-<ts>.tar.zst before starting, and keeps the last 3.
// Restoring a snapshot with the documented command gives a profile that the old image opens and syncs.
// The real supervisor with its own CliRunner drives REAL child processes of the fixture CLI (tests/fixtures/m3-s1/fixture-cli.mjs).
// "The CLI version" is the installed `joplin` manifest's version (A13 §1, readCliVersion), steered through the existing seam
// `cliPackageDir` with fixture package trees (tests/support/cliPackageFixture.ts): only the version string differs between "images".
// "The old image" in ac14-i05 is the REAL pinned CLI (3.7.1), on a profile it created itself, syncing to a filesystem sync target (a
// real sync, no server); the "newer image" is a fixture package claiming 3.7.2 whose fixture CLI breaks the database the way a one-way
// migration would (the pinned CLI then refuses it, SQLITE_NOTADB).
// The data directory is the test's own: profile <data>/profile, so (§Seams, Q-S7-2) the record is <data>/profile-version.json and the
// snapshots <data>/snapshots. Real timers.
//   ac14-i01 first boot of an empty profile: after ready the record exists and names the CLI version. (Whether a snapshot is written
//            on a first boot is Q-S7-4; not asserted.)
//   ac14-i02 NEG same version on the next boot: no snapshot is written, the record still names it.
//   ac14-i03 a different version (3.7.1 → 3.7.2): exactly one new file `profile-3.7.1-<ts>.tar.zst` in snapshots, zstd framed, already
//            there when the first CLI child of that boot started; afterwards the record names 3.7.2. A downgrade (3.7.2 → 3.7.1) also
//            differs: `profile-3.7.2-<ts>.tar.zst`.
//   ac14-i04 the last 3 are kept: versions 3.7.1 → 3.7.2 → 3.7.3 → 3.7.4 → 3.7.5 leave exactly the snapshots of 3.7.2, 3.7.3, 3.7.4.
//   ac14-i05 restore: NEG first, the live profile after the "newer" boot does not open with the pinned CLI (no note listed). Then the
//            documented command (packages/headless/README.md, the fenced block `sh restore-snapshot`, §Seams, Q-S7-1) restores the
//            snapshot; the pinned CLI opens it (the note created before the upgrade is listed), database.sqlite and resources/ are
//            byte-identical to the pre-upgrade profile, and it syncs both ways with a second device on the same target.
import { afterEach, beforeEach, describe, expect, jest, test } from '@jest/globals';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import type { Server } from 'node:http';
import { get } from 'node:http';
import { createServer } from 'node:net';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import * as supervisorModule from '../../../packages/headless/src/supervisor.ts';
import { makeCliPackage } from '../../support/cliPackageFixture.ts';
import { waitFor, withTimeout } from '../../support/poll.ts';
import { findRepoRoot } from '../../support/repoRoot.ts';

jest.setTimeout(180_000);

interface ExpectedSupervisor {
	strategy: { status(): { state: string } };
	health: Server;
	shutdown: (code?: number) => Promise<void>;
}

interface Rec {
	pid: number;
	command: string;
	t: number;
	watched?: string[] | null;
}

const runSupervisor = supervisorModule.runSupervisor as unknown as (options: Record<string, unknown>) => Promise<ExpectedSupervisor | null>;
const repoRoot = findRepoRoot();
const fixtureCli = join(repoRoot, 'tests', 'fixtures', 'm3-s1', 'fixture-cli.mjs');
const realCli = join(repoRoot, 'packages', 'headless', 'node_modules', 'joplin', 'main.js');
const readme = join(repoRoot, 'packages', 'headless', 'README.md');
const zstdMagic = Buffer.from([0x28, 0xb5, 0x2f, 0xfd]);
const snapshotName = (old: string): RegExp => new RegExp(`^profile-${old.replace(/\./g, '\\.')}-(.+)\\.tar\\.zst$`);

const freePort = (): Promise<number> => new Promise((resolve, reject) => {
	const srv = createServer();
	srv.once('error', reject);
	srv.listen(0, '127.0.0.1', () => {
		const { port } = srv.address() as AddressInfo;
		srv.close(() => resolve(port));
	});
});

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

const procAlive = (pid: number): boolean => {
	try {
		const stat = readFileSync(`/proc/${pid}/stat`, 'utf8');
		return stat.slice(stat.lastIndexOf(')') + 2).split(' ')[0] !== 'Z';
	} catch {
		return false;
	}
};

// sha256 of every regular file under `root` (relative paths), for the parts of a profile the old CLI needs.
const shaTree = (root: string, under = root): Record<string, string> => {
	const out: Record<string, string> = {};
	if (!existsSync(under)) return out;
	for (const entry of readdirSync(under, { withFileTypes: true })) {
		const p = join(under, entry.name);
		if (entry.isDirectory()) Object.assign(out, shaTree(root, p));
		else if (entry.isFile()) out[relative(root, p)] = createHash('sha256').update(readFileSync(p)).digest('hex');
	}
	return out;
};

// The documented restore command (§Seams 1): the one fenced block with the info string `sh restore-snapshot` in packages/headless/README.md.
const documentedRestore = (): string => {
	const text = readFileSync(readme, 'utf8');
	const blocks = [...text.matchAll(/^```sh restore-snapshot[^\S\n]*\n([\s\S]*?)^```[^\S\n]*$/gm)].map(m => m[1]);
	if (blocks.length !== 1) throw new Error(`Missing feature (M3-AC14, docs/test-plans/M3-S7.md §Seams 1): packages/headless/README.md has ${blocks.length} fenced blocks \`sh restore-snapshot\`, expected exactly 1 (the documented restore command)`);
	return blocks[0];
};

describe('M3-S7 profile snapshots before a CLI version change (M3-AC14)', () => {
	let dir: string;
	let data: string;
	let profileDir: string;
	let snapshots: string;
	let record: string;
	let secretsDir: string;
	let lines: string[];
	let exits: number[];
	let sup: ExpectedSupervisor | undefined;
	let cliEnv: NodeJS.ProcessEnv;

	beforeEach(() => {
		dir = mkdtempSync(join(tmpdir(), 'nst-m3s7-'));
		data = join(dir, 'data');
		profileDir = join(data, 'profile');
		snapshots = join(data, 'snapshots');
		record = join(data, 'profile-version.json');
		secretsDir = join(dir, 'secrets');
		mkdirSync(data, { mode: 0o700 });
		mkdirSync(secretsDir);
		mkdirSync(join(dir, 'home'));
		mkdirSync(join(dir, 'tmp'));
		writeFileSync(join(secretsDir, 'joplin_password'), 'nstm3s7syncpw\n');
		writeFileSync(join(secretsDir, 'e2ee_master_password'), 'nstm3s7masterpw');
		lines = [];
		exits = [];
		sup = undefined;
		cliEnv = { PATH: process.env.PATH, HOME: join(dir, 'home'), TMPDIR: join(dir, 'tmp'), LANG: 'C.UTF-8', LC_ALL: 'C.UTF-8' };
	});

	afterEach(async () => {
		if (sup) await withTimeout('cleanup shutdown', sup.shutdown(0), 20_000).catch(() => undefined);
		for (const { pid } of records()) {
			if (procAlive(pid)) {
				try {
					process.kill(pid, 'SIGKILL');
				} catch {
					// already gone
				}
			}
		}
		rmSync(dir, { recursive: true, force: true });
	});

	const records = (): Rec[] => {
		const p = join(profileDir, 'pids.jsonl');
		if (!existsSync(p)) return [];
		return readFileSync(p, 'utf8').trim().split('\n').filter(l => l !== '').map(l => JSON.parse(l) as Rec);
	};
	const listSnapshots = (): string[] => (existsSync(snapshots) ? readdirSync(snapshots).sort() : []);

	// One "image": boots the supervisor with a fixture `joplin` package of `version`, waits for /healthz ready, shuts down cleanly.
	const runImage = async (version: string, control: Record<string, unknown> = {}): Promise<{ firstChild: Rec | undefined }> => {
		mkdirSync(profileDir, { recursive: true, mode: 0o700 });
		writeFileSync(join(profileDir, 'control.json'), JSON.stringify({ watchDir: snapshots, ...control }));
		const before = records().length;
		const pkg = makeCliPackage(join(dir, `pkg-${version}-${before}`), { version });
		const s = await runSupervisor({
			env: { JOPLIN_SERVER_URL: 'http://web:8089/joplin-server', JOPLIN_USERNAME: 'm3s7@example.com', PATH: process.env.PATH },
			cliBinPath: fixtureCli,
			cliPackageDir: pkg.dir,
			secretsDir,
			profileDir,
			healthHost: '127.0.0.1',
			healthPort: 0,
			dataApiPort: await freePort(),
			pid: 4242,
			pingTarget: async () => ({ ok: true, detail: 'ok' }),
			write: (line: string) => lines.push(line),
			exit: (code: number) => exits.push(code),
		});
		if (!s) throw new Error(`runSupervisor (CLI ${version}) returned null; exits ${JSON.stringify(exits)}; log:\n${lines.slice(-15).join('\n')}`);
		sup = s;
		const { port } = s.health.address() as AddressInfo;
		await waitFor(`/healthz ready (CLI ${version})`, async () => {
			const r = await getJson(port, '/healthz');
			return r.status === 200 && r.body.state === 'ready' ? true : undefined;
		}, { timeoutMs: 30_000, intervalMs: 50, failFast: () => (exits.length > 0 ? `the supervisor exited ${exits[0]}; log:\n${lines.slice(-15).join('\n')}` : undefined) });
		await withTimeout(`shutdown (CLI ${version})`, s.shutdown(0), 20_000);
		sup = undefined;
		expect({ version, exits }).toEqual({ version, exits: [0] });
		exits = [];
		return { firstChild: records()[before] };
	};

	const recordText = (): string => (existsSync(record) ? readFileSync(record, 'utf8') : '<no record>');

	// The real pinned CLI on a profile: `batch` with the given commands. Its output stays in memory (it holds no secret: no token, no
	// password; the sync target is a local directory).
	const realBatch = (profile: string, commands: string[]): { code: number | null; out: string } => {
		const file = join(dir, `batch-${Date.now()}-${Math.random().toString(16).slice(2)}.txt`);
		writeFileSync(file, `${commands.join('\n')}\n`);
		const r = spawnSync(process.execPath, [realCli, '--profile', profile, 'batch', file], { encoding: 'utf8', timeout: 120_000, killSignal: 'SIGKILL', env: cliEnv });
		return { code: r.status, out: `${r.stdout}${r.stderr}` };
	};

	test('ac14-i01 first boot of an empty profile: after ready the record exists and names the CLI version', async () => {
		await runImage('3.7.1');
		expect({ recordExists: existsSync(record), namesVersion: recordText().includes('3.7.1') }).toEqual({ recordExists: true, namesVersion: true });
	});

	test('ac14-i02 NEG the same version on the next boot: no snapshot is written; the record still names it', async () => {
		await runImage('3.7.1');
		const before = listSnapshots();
		await runImage('3.7.1');
		expect({ newSnapshots: listSnapshots().filter(n => !before.includes(n)), namesVersion: recordText().includes('3.7.1') }).toEqual({ newSnapshots: [], namesVersion: true });
	});

	test('ac14-i03 a different version: one profile-<old>-<ts>.tar.zst, zstd framed, there before the first CLI child; the record names the new version; a downgrade too', async () => {
		await runImage('3.7.1');
		for (const [from, to] of [['3.7.1', '3.7.2'], ['3.7.2', '3.7.1']]) {
			const before = listSnapshots();
			const { firstChild } = await runImage(to);
			const added = listSnapshots().filter(n => !before.includes(n));
			expect({ from, to, added: added.map(n => snapshotName(from).test(n)) }).toEqual({ from, to, added: [true] });
			const head = readFileSync(join(snapshots, added[0])).subarray(0, 4);
			expect({ from, to, zstdFrame: head.equals(zstdMagic) }).toEqual({ from, to, zstdFrame: true });
			expect({ from, to, firstChild: firstChild?.command, snapshotThereAtItsStart: (firstChild?.watched ?? []).includes(added[0]) }).toEqual({ from, to, firstChild: firstChild?.command, snapshotThereAtItsStart: true });
			expect({ from, to, recordNamesNew: recordText().includes(to) }).toEqual({ from, to, recordNamesNew: true });
		}
	});

	test('ac14-i04 the last 3 are kept: 3.7.1 → 3.7.2 → 3.7.3 → 3.7.4 → 3.7.5 leaves the snapshots of 3.7.2, 3.7.3 and 3.7.4', async () => {
		for (const v of ['3.7.1', '3.7.2', '3.7.3', '3.7.4', '3.7.5']) await runImage(v);
		const kept = listSnapshots();
		const olds = kept.map(n => /^profile-(\d+\.\d+\.\d+)-.+\.tar\.zst$/.exec(n)?.[1] ?? `unexpected:${n}`).sort();
		expect({ count: kept.length, olds }).toEqual({ count: 3, olds: ['3.7.2', '3.7.3', '3.7.4'] });
	});

	test('ac14-i05 the documented restore gives a profile the old (pinned, real) CLI opens and syncs both ways; NEG: the upgraded profile does not open', async () => {
		const target = join(dir, 'sync-target');
		mkdirSync(target);
		mkdirSync(profileDir, { mode: 0o700 });
		const syncConfig = ['config sync.target 2', `config sync.2.path ${target}`];
		// The old image's profile, made by the pinned CLI: a notebook, note A, synced.
		const made = realBatch(profileDir, [...syncConfig, 'mkbook nstm3s7', 'use nstm3s7', 'mknote "nstm3s7 note A"', 'sync']);
		expect({ made: made.code }).toEqual({ made: 0 });
		await runImage('3.7.1');
		const preUpgrade = { db: shaTree(profileDir)['database.sqlite'], resources: shaTree(join(profileDir, 'resources')) };
		expect(typeof preUpgrade.db).toBe('string');
		const before = listSnapshots();
		await runImage('3.7.2', { corruptDatabase: true });
		const added = listSnapshots().filter(n => snapshotName('3.7.1').test(n) && !before.includes(n));
		expect({ snapshotOf371: added.length }).toEqual({ snapshotOf371: 1 });

		// NEG: the upgraded (one-way migrated) profile does not open with the old CLI.
		const live = realBatch(profileDir, ['use nstm3s7', 'ls']);
		expect({ liveOpens: live.code === 0 && live.out.includes('nstm3s7 note A') }).toEqual({ liveOpens: false });

		// The documented restore (the container is stopped: the supervisor has shut down).
		const restore = spawnSync('sh', ['-eu', '-c', documentedRestore()], { cwd: data, encoding: 'utf8', timeout: 120_000, killSignal: 'SIGKILL', env: { PATH: process.env.PATH, SNAPSHOT: join(snapshots, added[0]), DATA: data } });
		expect({ restoreExit: restore.status, stderr: restore.status === 0 ? '' : restore.stderr.slice(-500) }).toEqual({ restoreExit: 0, stderr: '' });
		expect({ db: shaTree(profileDir)['database.sqlite'], resources: shaTree(join(profileDir, 'resources')) }).toEqual(preUpgrade);

		// The old CLI opens it: note A is there.
		const opened = realBatch(profileDir, ['use nstm3s7', 'ls']);
		expect({ code: opened.code, noteA: opened.out.includes('nstm3s7 note A') }).toEqual({ code: 0, noteA: true });
		// …and syncs both ways with a second device on the same target.
		const other = join(dir, 'other-device');
		mkdirSync(other, { mode: 0o700 });
		const b = realBatch(other, [...syncConfig, 'sync', 'use nstm3s7', 'mknote "nstm3s7 note B"', 'sync']);
		expect({ otherDevice: b.code }).toEqual({ otherDevice: 0 });
		const pulled = realBatch(profileDir, ['sync', 'use nstm3s7', 'ls', 'mknote "nstm3s7 note C"', 'sync']);
		expect({ code: pulled.code, noteB: pulled.out.includes('nstm3s7 note B') }).toEqual({ code: 0, noteB: true });
		const back = realBatch(other, ['sync', 'use nstm3s7', 'ls']);
		expect({ code: back.code, noteC: back.out.includes('nstm3s7 note C') }).toEqual({ code: 0, noteC: true });
	});
});
