// M3-AC14 (docs/backlog/M3.md §M3-S7; docs/test-plans/M3-S7.md; ADR-0005 §4): when the CLI version differs from the one recorded in
// /data/profile-version.json, the supervisor writes /data/snapshots/profile-<old>-<ts>.tar.zst before starting, and keeps the last 3.
// Restoring a snapshot with the documented command gives a profile that the old image opens and syncs.
// The real supervisor with its own CliRunner drives REAL child processes of the fixture CLI (tests/fixtures/m3-s1/fixture-cli.mjs).
// "The CLI version" is the installed `joplin` manifest's version (A13 §1, readCliVersion), steered through the existing seam
// `cliPackageDir` with fixture package trees (tests/support/cliPackageFixture.ts): only the version string differs between "images".
// "The old image" in ac14-i05 is the REAL pinned CLI (3.7.1), on a profile it created itself, syncing to a filesystem sync target (a
// real sync, no server); the "newer image" is a fixture package claiming 3.7.2 whose fixture CLI breaks the database the way a one-way
// migration would (the pinned CLI then refuses it, SQLITE_NOTADB).
// The data directory is the test's own: profile <data>/profile, so (R-S7 §2) the record is <data>/profile-version.json and the
// snapshots <data>/snapshots. Real timers. ADR-0005 R-S7 (2026-12-22) rules the details asserted below: the record {"cliVersion"} 0600,
// written after the snapshot and before the first CLI child; names profile-<old>-YYYYMMDDTHHMMSSZ[-n].tar.zst; `.partial-` then rename;
// failures exit 73; the member tree profile/… without the top-level log*.txt and tmp/; snapshots 0700, snapshot files 0600; the
// documented block moves the live profile aside and writes the record.
//   ac14-i01 first boot of an empty profile: no snapshot; after ready the record is {"cliVersion":"3.7.1"} with mode 0600.
//   ac14-i02 NEG same version on the next boot: no snapshot is written, the record still names it.
//   ac14-i03 a different version (3.7.1 → 3.7.2): exactly one new file `profile-3.7.1-<ts>.tar.zst` in snapshots, zstd framed, already
//            there when the first CLI child of that boot started; afterwards the record names 3.7.2. A downgrade (3.7.2 → 3.7.1) also
//            differs: `profile-3.7.2-<ts>.tar.zst`. The snapshots directory is 0700 and the new snapshot 0600.
//   ac14-i04 the last 3 by <ts>: next to three planted older snapshots, a version change keeps the new one and the two newest planted;
//            an operator's `profile-3.7.0-copy.tar.zst` and `notes.txt` are not snapshots and stay. ac14-i04b: planted snapshots stamped
//            2099 (a clock gone backwards): the new one is still kept, and the oldest of the others goes (R-S7 §3).
//   ac14-i05 restore: NEG first, the live profile after the "newer" boot does not open with the pinned CLI (no note listed). Then the
//            documented command (packages/headless/README.md, the fenced block `sh restore-snapshot`, §Seams, Q-S7-1) restores the
//            snapshot; the pinned CLI opens it (the note created before the upgrade is listed), database.sqlite and resources/ are
//            byte-identical to the pre-upgrade profile, and it syncs both ways with a second device on the same target. The record names
//            3.7.1 again; exactly one profile.before-restore-* holds the upgraded database.sqlite; restore.tmp is gone.
//   ac14-i06 a profile with a database.sqlite (made by the real CLI) and no record → one profile-unknown-<ts>.tar.zst at the first boot,
//            and the record names the CLI version. ac14-i06b: a record that is `{` → the same, with the one line
//            `profile-version.json unreadable; snapshot as unknown`.
//   ac14-i06c a recorded version that would leave snapshots/ (`../../nstm3s7-escape`) is named `unknown` (VERIFY addition: the SE's
//            path-safety rule, accepted): one profile-unknown-<ts>.tar.zst, nothing written outside snapshots/.
//   ac14-i07 the crash loop: after a 3.7.1 boot, three 3.7.2 boots of which the first crashes its `server start` (never ready, stopped
//            by the test) leave exactly one profile-3.7.1-*. NEG: the record names 3.7.2 already after the crashed boot.
//   ac14-i08 NEG failures: (a) `snapshots` is a regular file → exit 73 with `cannot create the snapshot directory <path> (not a
//            directory)`, record unchanged, no CLI child; (b) a `tar` on PATH that exits 2 → exit 73 with the line `cannot write the
//            profile snapshot (…`, no `.partial-` left, no new snapshot, record unchanged, no CLI child; (c) a `.partial-` planted
//            before a normal start is gone at ready.
//   ac14-i09 what the tar holds: planted log-clipper.txt (a marker), log.txt, log-database.txt and tmp/x are not in it; every member is
//            under profile/; no marker's bytes are anywhere in the decompressed tar. Control: profile/database.sqlite and a planted
//            profile/resources/<file> are.
//   ac14-i11 NEG the documented block refuses an archive without profile/ before it moves anything (lead r1 M1): exit non-zero, the
//            live profile in place byte for byte, no profile.before-restore-*, the record unchanged, no restore.tmp left.
//   ac14-i10 R-S7 §10's done line: exactly one `profile snapshot written: <name> (<n> bytes, <s> s)` naming the new file and its size.
//            NEG: none on a boot with the same version.
import { afterEach, beforeEach, describe, expect, jest, test } from '@jest/globals';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import type { Server } from 'node:http';
import { get } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { zstdDecompressSync } from 'node:zlib';
import * as supervisorModule from '../../../packages/headless/src/supervisor.ts';
import { makeCliPackage } from '../../support/cliPackageFixture.ts';
import { documentedRestore } from '../../support/restoreSnapshotBlock.ts';
import { waitFor, withTimeout } from '../../support/poll.ts';
import { findRepoRoot } from '../../support/repoRoot.ts';
import { fixturePort } from '../../support/fixturePort.ts';
import { expectBatchOk } from '../../support/batchFailure.ts';
import { seedCliProfile } from '../../support/cliDefaults.ts';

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
	// ends.jsonl only: the child's exit code.
	code?: number | null;
}

const runSupervisor = supervisorModule.runSupervisor as unknown as (options: Record<string, unknown>) => Promise<ExpectedSupervisor | null>;
const repoRoot = findRepoRoot();
const fixtureCli = join(repoRoot, 'tests', 'fixtures', 'm3-s1', 'fixture-cli.mjs');
const realCli = join(repoRoot, 'packages', 'headless', 'node_modules', 'joplin', 'main.js');
const zstdMagic = Buffer.from([0x28, 0xb5, 0x2f, 0xfd]);
// R-S7 §3: profile-<old>-<UTC YYYYMMDDTHHMMSSZ>[-n].tar.zst.
const snapshotName = (old: string): RegExp => new RegExp(`^profile-${old.replace(/\./g, '\\.')}-\\d{8}T\\d{6}Z(-\\d+)?\\.tar\\.zst$`);
const anySnapshot = /^profile-.+-\d{8}T\d{6}Z(-\d+)?\.tar\.zst$/;
const mode = (p: string): string => (statSync(p).mode & 0o777).toString(8);

// The member names of a tar (ustar, with GNU long names `L` and pax `path`), enough to list a snapshot.
const tarMembers = (tar: Buffer): string[] => {
	const names: string[] = [];
	let longName: string | undefined;
	for (let at = 0; at + 512 <= tar.length;) {
		const header = tar.subarray(at, at + 512);
		if (header.every(b => b === 0)) break;
		const field = (from: number, len: number): string => header.subarray(from, from + len).toString('utf8').replace(/\0.*$/s, '');
		const size = Number.parseInt(field(124, 12).trim() || '0', 8);
		const type = String.fromCharCode(header[156] || 0x30);
		const body = tar.subarray(at + 512, at + 512 + size);
		let name = field(0, 100);
		const prefix = field(345, 155);
		if (prefix) name = `${prefix}/${name}`;
		if (type === 'L') longName = body.toString('utf8').replace(/\0.*$/s, '');
		else if (type === 'x') {
			const path = /\d+ path=([^\n]*)\n/.exec(body.toString('utf8'));
			if (path) longName = path[1];
		} else if (type !== 'g') {
			names.push(longName ?? name);
			longName = undefined;
		}
		at += 512 + Math.ceil(size / 512) * 512;
	}
	return names;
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
	const listSnapshots = (): string[] => (existsSync(snapshots) && statSync(snapshots).isDirectory() ? readdirSync(snapshots).filter(n => anySnapshot.test(n)).sort() : []);
	const listAll = (): string[] => (existsSync(snapshots) && statSync(snapshots).isDirectory() ? readdirSync(snapshots).sort() : []);

	// One "image": boots the supervisor with a fixture `joplin` package of `version`, waits for /healthz ready, shuts down cleanly.
	// `until`: stop the boot (shutdown) once this holds instead of waiting for ready (a boot that never gets ready, ac14-i07).
	// `refused`: expect an exit (73) instead; returns without waiting for ready. `path`: the supervisor's PATH (ac14-i08's tar shim).
	interface RunOptions {
		control?: Record<string, unknown>;
		until?: () => boolean;
		refused?: boolean;
		path?: string;
	}
	const runImage = async (version: string, control: Record<string, unknown> = {}, o: RunOptions = {}): Promise<{ firstChild: Rec | undefined; children: Rec[] }> => {
		mkdirSync(profileDir, { recursive: true, mode: 0o700 });
		writeFileSync(join(profileDir, 'control.json'), JSON.stringify({ watchDir: snapshots, ...control }));
		const before = records().length;
		const pkg = makeCliPackage(join(dir, `pkg-${version}-${before}-${lines.length}`), { version });
		const s = await runSupervisor({
			env: { JOPLIN_SERVER_URL: 'http://web:8089/joplin-server', JOPLIN_USERNAME: 'm3s7@example.com', PATH: o.path ?? process.env.PATH },
			cliBinPath: fixtureCli,
			cliPackageDir: pkg.dir,
			secretsDir,
			profileDir,
			healthHost: '127.0.0.1',
			healthPort: 0,
			dataApiPort: await fixturePort(),
			pid: 4242,
			pingTarget: async () => ({ ok: true, detail: 'ok' }),
			write: (line: string) => lines.push(line),
			exit: (code: number) => exits.push(code),
		});
		if (o.refused) {
			if (s) sup = s;
			await waitFor(`the supervisor (CLI ${version}) to exit`, async () => (exits.length > 0 ? true : undefined), {
				timeoutMs: 30_000,
				intervalMs: 50,
				failFast: () => (exits.length === 0 && records().length > before ? `a CLI child started (${records()[before].command}); log:\n${lines.slice(-10).join('\n')}` : undefined),
			});
			// The exits the supervisor itself reported; a cleanup shutdown must not add to them.
			const reported = [...exits];
			if (s) await withTimeout(`shutdown after the refusal (CLI ${version})`, s.shutdown(exits[0]), 20_000).catch(() => undefined);
			exits = reported;
			sup = undefined;
			return { firstChild: records()[before], children: records().slice(before) };
		}
		if (!s) throw new Error(`runSupervisor (CLI ${version}) returned null; exits ${JSON.stringify(exits)}; log:\n${lines.slice(-15).join('\n')}`);
		sup = s;
		if (o.until) {
			const until = o.until;
			await waitFor(`the condition of the boot (CLI ${version})`, async () => (until() ? true : undefined), { timeoutMs: 30_000, intervalMs: 50, failFast: () => (exits.length > 0 ? `the supervisor exited ${exits[0]}` : undefined) });
			await withTimeout(`shutdown (CLI ${version})`, s.shutdown(0), 20_000);
			sup = undefined;
			exits = [];
			return { firstChild: records()[before], children: records().slice(before) };
		}
		const { port } = s.health.address() as AddressInfo;
		await waitFor(`/healthz ready (CLI ${version})`, async () => {
			const r = await getJson(port, '/healthz');
			return r.status === 200 && r.body.state === 'ready' ? true : undefined;
		}, { timeoutMs: 30_000, intervalMs: 50, failFast: () => (exits.length > 0 ? `the supervisor exited ${exits[0]}; log:\n${lines.slice(-15).join('\n')}` : undefined) });
		await withTimeout(`shutdown (CLI ${version})`, s.shutdown(0), 20_000);
		sup = undefined;
		expect({ version, exits }).toEqual({ version, exits: [0] });
		exits = [];
		return { firstChild: records()[before], children: records().slice(before) };
	};

	const recordText = (): string => (existsSync(record) ? readFileSync(record, 'utf8') : '<no record>');
	// R-S7 §4: {"cliVersion":"<v>"}; undefined when absent or not that shape.
	const recorded = (): string | undefined => {
		try {
			const v = (JSON.parse(recordText()) as { cliVersion?: unknown }).cliVersion;
			return typeof v === 'string' ? v : undefined;
		} catch {
			return undefined;
		}
	};

	// The real pinned CLI on a profile: `batch` with the given commands. Its output stays in memory; a row that needs success checks it
	// with expectBatchOk, which on a non-zero exit puts the scrubbed last 20 lines in the failure (M5-H1, C-Q1). The run holds no
	// secret of ours (the sync target is a local directory), but the CLI's own token is scrubbed all the same.
	const realBatch = (profile: string, commands: string[]): { code: number | null; out: string } => {
		const file = join(dir, `batch-${Date.now()}-${Math.random().toString(16).slice(2)}.txt`);
		writeFileSync(file, `${commands.join('\n')}\n`);
		const r = spawnSync(process.execPath, [realCli, '--profile', profile, 'batch', file], { encoding: 'utf8', timeout: 120_000, killSignal: 'SIGKILL', env: cliEnv });
		return { code: r.status, out: `${r.stdout}${r.stderr}` };
	};

	test('ac14-i01 first boot of an empty profile: no snapshot; the record is {"cliVersion":"3.7.1"}, mode 0600', async () => {
		await runImage('3.7.1');
		expect({ snapshots: listAll(), record: recorded(), recordMode: existsSync(record) ? mode(record) : 'absent' }).toEqual({ snapshots: [], record: '3.7.1', recordMode: '600' });
	});

	test('ac14-i02 NEG the same version on the next boot: no snapshot is written; the record still names it', async () => {
		await runImage('3.7.1');
		const before = listSnapshots();
		await runImage('3.7.1');
		expect({ newSnapshots: listAll().filter(n => !before.includes(n)), record: recorded() }).toEqual({ newSnapshots: [], record: '3.7.1' });
	});

	test('ac14-i03 a different version: one profile-<old>-<ts>.tar.zst (0600, in a 0700 directory), zstd framed, there before the first CLI child; the record names the new version; a downgrade too', async () => {
		await runImage('3.7.1');
		for (const [from, to] of [['3.7.1', '3.7.2'], ['3.7.2', '3.7.1']]) {
			const before = listSnapshots();
			const { firstChild } = await runImage(to);
			const added = listSnapshots().filter(n => !before.includes(n));
			expect({ from, to, added: added.map(n => snapshotName(from).test(n)) }).toEqual({ from, to, added: [true] });
			const head = readFileSync(join(snapshots, added[0])).subarray(0, 4);
			expect({ from, to, zstdFrame: head.equals(zstdMagic) }).toEqual({ from, to, zstdFrame: true });
			expect({ from, to, firstChild: firstChild?.command, snapshotThereAtItsStart: (firstChild?.watched ?? []).includes(added[0]) }).toEqual({ from, to, firstChild: firstChild?.command, snapshotThereAtItsStart: true });
			expect({ from, to, record: recorded(), directoryMode: mode(snapshots), snapshotMode: mode(join(snapshots, added[0])) }).toEqual({ from, to, record: to, directoryMode: '700', snapshotMode: '600' });
		}
	});

	// Planted snapshots with known timestamps (R-S7 §3's names): five boots within one second would share a <ts>, and "the last 3" are
	// ordered by <ts>, so the order is set by the names rather than by how fast the boots run.
	const plant = (names: string[]): void => {
		mkdirSync(snapshots, { recursive: true, mode: 0o700 });
		for (const n of names) writeFileSync(join(snapshots, n), 'nst-m3s7 planted');
	};

	test('ac14-i04 the last 3 by <ts>: a new snapshot next to three older ones keeps itself and the two newest; files that are not snapshots are left alone', async () => {
		await runImage('3.7.1');
		const older = ['profile-3.7.0-20261201T000000Z.tar.zst', 'profile-3.7.0-20261202T000000Z.tar.zst', 'profile-3.7.0-20261203T000000Z.tar.zst'];
		const others = ['profile-3.7.0-copy.tar.zst', 'notes.txt'];
		plant([...older, ...others]);
		await runImage('3.7.2');
		const kept = listSnapshots();
		const fresh = kept.filter(n => snapshotName('3.7.1').test(n));
		expect({ fresh: fresh.length, keptOlder: kept.filter(n => older.includes(n)), count: kept.length }).toEqual({ fresh: 1, keptOlder: older.slice(1), count: 3 });
		expect({ untouched: others.filter(n => existsSync(join(snapshots, n))) }).toEqual({ untouched: others });
	});

	test('ac14-i04b a clock gone backwards: next to three snapshots stamped in 2099 the new one (sorting oldest) is still kept, and the oldest of the others goes', async () => {
		await runImage('3.7.1');
		const future = ['profile-3.7.0-20990101T000000Z.tar.zst', 'profile-3.7.0-20990102T000000Z.tar.zst', 'profile-3.7.0-20990103T000000Z.tar.zst'];
		plant(future);
		await runImage('3.7.2');
		const kept = listSnapshots();
		expect({ fresh: kept.filter(n => snapshotName('3.7.1').test(n)).length, keptFuture: kept.filter(n => future.includes(n)), count: kept.length }).toEqual({ fresh: 1, keptFuture: future.slice(1), count: 3 });
	});

	// The items on a filesystem sync target, as the pinned CLI serializes them (title on the first line, `key: value` metadata at the
	// end): what another device's first sync can fetch from it. Sorted by type, then title.
	const targetItems = (target: string): { type: string; title: string; parentIsFolder?: boolean }[] => {
		const items = readdirSync(target).filter(n => /^[0-9a-f]{32}\.md$/.test(n)).map(n => {
			const text = readFileSync(join(target, n), 'utf8');
			const meta = Object.fromEntries(text.split('\n').map(l => /^([a-z_]+): (.*)$/.exec(l)).filter((m): m is RegExpExecArray => m !== null).map(m => [m[1], m[2]]));
			return { id: meta.id ?? '', type: meta.type_ ?? '?', title: text.split('\n')[0], parent: meta.parent_id ?? '' };
		});
		const folders = new Set(items.filter(i => i.type === '2').map(i => i.id));
		return items.map(i => ({ type: i.type, title: i.title, ...(i.type === '1' ? { parentIsFolder: folders.has(i.parent) } : {}) }))
			.sort((a, b) => a.type.localeCompare(b.type) || a.title.localeCompare(b.title));
	};

	// The pinned CLI's `mknote` starts an un-awaited geolocation lookup (upstream Note.updateGeolocation: https://ipwho.is/ when
	// `trackLocation` is on, its default) and saves the note again when the answer comes. If that lands while the same batch's `sync`
	// uploads, upstream's upload loop meets the note twice and ends the sync silently (`changedDuringSync`: an info line, no report
	// error, exit 0) before it uploads the notebook (notes go first). The rows below must never call out, and must not race. Returns the
	// profile log's geolocation lines; the log must exist, so an empty answer is not vacuous.
	const geolocationLines = (profile: string): string[] | 'no log.txt' => {
		const log = join(profile, 'log.txt');
		if (!existsSync(log)) return 'no log.txt';
		return readFileSync(log, 'utf8').split('\n').filter(l => /geolocation|lat\/long/i.test(l)).map(l => l.replace(/^[\d-]+ [\d:]+: /, ''));
	};

	test('ac14-i05 the documented restore gives a profile the old (pinned, real) CLI opens and syncs both ways; NEG: the upgraded profile does not open', async () => {
		const target = join(dir, 'sync-target');
		mkdirSync(target);
		mkdirSync(profileDir, { mode: 0o700 });
		// The harness default (M5-H1 C-H1-1) first: no geolocation call from mknote, so nothing saves a note again during the batch's sync
		// (see geolocationLines). It is in settings.json, so the snapshot and the restored profile keep it.
		seedCliProfile(profileDir);
		const syncConfig = ['config sync.target 2', `config sync.2.path ${target}`];
		// The old image's profile, made by the pinned CLI: a notebook, note A, synced.
		const made = realBatch(profileDir, [...syncConfig, 'mkbook nstm3s7', 'use nstm3s7', 'mknote "nstm3s7 note A"', 'sync']);
		expectBatchOk('ac14-i05 the old image makes its profile', made, []);
		expect({ madeGeolocation: geolocationLines(profileDir) }).toEqual({ madeGeolocation: [] });
		// The precondition of "syncs both ways" (data level): the target holds the notebook and note A in it. The CLI exits 0 even when
		// its sync recorded an error (upstream's report keeps it as `Last error:`), so the exit code alone does not prove the upload.
		// The duration is upstream's Synchronizer.completionTime: `<n>ms`, or `<n>s` once a sync takes over a second (under load).
		expect({ target: targetItems(target), report: made.out.split('\n').filter(l => /Completed:|Last error/.test(l)).map(l => l.replace(/\d{2}\/\d{2}\/\d{4} \d{2}:\d{2} \(\d+m?s\)/, '<time>')) })
			.toEqual({ target: [{ type: '1', title: 'nstm3s7 note A', parentIsFolder: true }, { type: '2', title: 'nstm3s7' }], report: ['Created remote items: 2. Fetched items: 2/2. Completed: <time>'] });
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

		const upgradedDb = shaTree(profileDir)['database.sqlite'];
		// The documented restore (the container is stopped: the supervisor has shut down).
		const restore = spawnSync('sh', ['-eu', '-c', documentedRestore()], { cwd: data, encoding: 'utf8', timeout: 120_000, killSignal: 'SIGKILL', env: { PATH: process.env.PATH, SNAPSHOT: join(snapshots, added[0]), DATA: data } });
		expect({ restoreExit: restore.status, stderr: restore.status === 0 ? '' : restore.stderr.slice(-500) }).toEqual({ restoreExit: 0, stderr: '' });
		expect({ db: shaTree(profileDir)['database.sqlite'], resources: shaTree(join(profileDir, 'resources')) }).toEqual(preUpgrade);
		// R-S7 §1: the record names the snapshot's <old>; the live profile was moved aside (never deleted); restore.tmp is gone.
		const aside = readdirSync(data).filter(n => n.startsWith('profile.before-restore-'));
		expect({ record: recorded(), movedAside: aside.length, restoreTmp: existsSync(join(data, 'restore.tmp')) }).toEqual({ record: '3.7.1', movedAside: 1, restoreTmp: false });
		expect({ asideDb: shaTree(join(data, aside[0]))['database.sqlite'] }).toEqual({ asideDb: upgradedDb });

		// The old CLI opens it: note A is there.
		const opened = realBatch(profileDir, ['use nstm3s7', 'ls']);
		expectBatchOk('ac14-i05 the old CLI opens the restored profile', opened, []);
		expect({ noteA: opened.out.includes('nstm3s7 note A') }).toEqual({ noteA: true });
		// …and syncs both ways with a second device on the same target.
		const other = join(dir, 'other-device');
		mkdirSync(other, { mode: 0o700 });
		seedCliProfile(other);
		// Still there when the other device syncs (nothing between made and here may touch the target).
		expect({ beforeOtherDevice: targetItems(target) }).toEqual({ beforeOtherDevice: [{ type: '1', title: 'nstm3s7 note A', parentIsFolder: true }, { type: '2', title: 'nstm3s7' }] });
		const b = realBatch(other, [...syncConfig, 'sync', 'use nstm3s7', 'mknote "nstm3s7 note B"', 'sync']);
		expectBatchOk('ac14-i05 the other device syncs and adds note B', b, []);
		expect({ otherGeolocation: geolocationLines(other) }).toEqual({ otherGeolocation: [] });
		const pulled = realBatch(profileDir, ['sync', 'use nstm3s7', 'ls', 'mknote "nstm3s7 note C"', 'sync']);
		expectBatchOk('ac14-i05 the restored profile pulls note B and adds note C', pulled, []);
		expect({ noteB: pulled.out.includes('nstm3s7 note B') }).toEqual({ noteB: true });
		const back = realBatch(other, ['sync', 'use nstm3s7', 'ls']);
		expectBatchOk('ac14-i05 the other device pulls note C', back, []);
		expect({ noteC: back.out.includes('nstm3s7 note C') }).toEqual({ noteC: true });
	});

	// A profile with a real database (the pinned CLI makes it) and no record.
	const realProfile = (): void => {
		mkdirSync(profileDir, { recursive: true, mode: 0o700 });
		const made = realBatch(profileDir, ['mkbook nstm3s7']);
		expectBatchOk('realProfile: the pinned CLI makes a database', made, []);
		expect({ database: existsSync(join(profileDir, 'database.sqlite')) }).toEqual({ database: true });
	};

	test('ac14-i06 a database.sqlite and no record: one profile-unknown-<ts>.tar.zst at the first boot; the record names the CLI version', async () => {
		realProfile();
		expect(existsSync(record)).toBe(false);
		await runImage('3.7.1');
		expect({ snapshots: listSnapshots().map(n => snapshotName('unknown').test(n)), record: recorded() }).toEqual({ snapshots: [true], record: '3.7.1' });
	});

	test('ac14-i06b a record that can\'t be parsed (`{`) counts as none: profile-unknown-<ts>.tar.zst, one line saying so, the record rewritten', async () => {
		realProfile();
		writeFileSync(record, '{');
		await runImage('3.7.1');
		const said = lines.filter(l => l.endsWith('profile-version.json unreadable; snapshot as unknown'));
		expect({ snapshots: listSnapshots().map(n => snapshotName('unknown').test(n)), record: recorded(), lines: said.length }).toEqual({ snapshots: [true], record: '3.7.1', lines: 1 });
	});

	test('ac14-i06c a recorded version that would leave snapshots/ is named unknown: one profile-unknown-<ts>.tar.zst, nothing outside snapshots/', async () => {
		realProfile();
		writeFileSync(record, '{"cliVersion":"../../nstm3s7-escape"}\n');
		const outside = (): string[] => [dir, data].flatMap(d => readdirSync(d).filter(n => n.includes('nstm3s7-escape')));
		await runImage('3.7.1');
		expect({ snapshots: listSnapshots().map(n => snapshotName('unknown').test(n)), entries: listAll().length, outside: outside(), record: recorded() }).toEqual({ snapshots: [true], entries: 1, outside: [], record: '3.7.1' });
	});

	test('ac14-i07 a crash-looping new image snapshots once: 3.7.1, then three 3.7.2 boots (the first crashing its server start) leave one profile-3.7.1-*; NEG: the record names 3.7.2 after the crash', async () => {
		await runImage('3.7.1');
		// The 3.7.1 boot made server start 1; the first 3.7.2 boot's server starts crash.
		const crashing = Array.from({ length: 40 }, (_, i) => i + 2);
		const ends = (): Rec[] => (existsSync(join(profileDir, 'ends.jsonl')) ? readFileSync(join(profileDir, 'ends.jsonl'), 'utf8').trim().split('\n').filter(l => l !== '').map(l => JSON.parse(l) as Rec) : []);
		const crashedBefore = ends().filter(e => e.command === 'server start' && e.code === 1).length;
		await runImage('3.7.2', { serverCrashStarts: crashing }, { until: () => ends().filter(e => e.command === 'server start' && e.code === 1).length > crashedBefore });
		expect({ afterTheCrashedBoot: recorded(), snapshotsOf371: listSnapshots().filter(n => snapshotName('3.7.1').test(n)).length }).toEqual({ afterTheCrashedBoot: '3.7.2', snapshotsOf371: 1 });
		// The next boots write a fresh control.json: no more crashes.
		await runImage('3.7.2');
		await runImage('3.7.2');
		expect({ all: listSnapshots().length, of371: listSnapshots().filter(n => snapshotName('3.7.1').test(n)).length, record: recorded() }).toEqual({ all: 1, of371: 1, record: '3.7.2' });
	});

	test('ac14-i08 NEG failures exit 73 before any CLI child: snapshots is a regular file; tar fails (a shim exiting 2), nothing partial left. Control: a planted .partial- is removed', async () => {
		await runImage('3.7.1');
		const recordBefore = recordText();
		// (a) snapshots is a regular file.
		rmSync(snapshots, { recursive: true, force: true });
		writeFileSync(snapshots, 'nst-m3s7 not a directory');
		const a = await runImage('3.7.2', {}, { refused: true });
		const lineA = `cannot create the snapshot directory ${snapshots} (not a directory)`;
		expect({ exits, line: lines.filter(l => l.endsWith(lineA)).length, children: a.children.length, record: recordText() === recordBefore }).toEqual({ exits: [73], line: 1, children: 0, record: true });
		exits = [];
		rmSync(snapshots, { force: true });
		// (b) tar fails: a `tar` shim on PATH that exits 2 (stands for ENOSPC or an I/O error).
		const shims = join(dir, 'shims');
		mkdirSync(shims);
		writeFileSync(join(shims, 'tar'), '#!/bin/sh\necho "nst-m3s7 tar shim" >&2\nexit 2\n');
		chmodSync(join(shims, 'tar'), 0o755);
		// §Seams 3: tar runs with the PATH of the env the supervisor was given (as its CLI children do).
		const b = await runImage('3.7.2', {}, { refused: true, path: `${shims}:${process.env.PATH ?? ''}` });
		const lineB = lines.filter(l => /cannot write the profile snapshot \(/.test(l));
		expect({ exits, line: lineB.length, children: b.children.length, record: recordText() === recordBefore, entries: listAll() }).toEqual({ exits: [73], line: 1, children: 0, record: true, entries: [] });
		exits = [];
		// (c) a leftover .partial- is removed at a normal start.
		const partial = '.partial-profile-3.7.1-20261222T000000Z.tar.zst';
		mkdirSync(snapshots, { recursive: true, mode: 0o700 });
		writeFileSync(join(snapshots, partial), 'nst-m3s7 partial');
		await runImage('3.7.1');
		expect({ partialLeft: listAll().includes(partial) }).toEqual({ partialLeft: false });
	});

	test('ac14-i09 the tar: member tree profile/…, without the top-level log*.txt and tmp/; no planted marker\'s bytes. Control: database.sqlite and resources/<file> are in it', async () => {
		await runImage('3.7.1');
		const markers = { clipper: `nstm3s7CLIPPER${Date.now().toString(16)}`, log: `nstm3s7LOGTXT${Date.now().toString(16)}`, dblog: `nstm3s7LOGDB${Date.now().toString(16)}`, tmp: `nstm3s7TMPX${Date.now().toString(16)}` };
		writeFileSync(join(profileDir, 'log-clipper.txt'), `2026-12-22: Request: GET /notes?token=${markers.clipper}\n`);
		writeFileSync(join(profileDir, 'log.txt'), `${markers.log}\n`);
		writeFileSync(join(profileDir, 'log-database.txt'), `${markers.dblog}\n`);
		mkdirSync(join(profileDir, 'tmp'), { recursive: true });
		writeFileSync(join(profileDir, 'tmp', 'x'), `${markers.tmp}\n`);
		writeFileSync(join(profileDir, 'database.sqlite'), 'nst-m3s7 database stand-in');
		mkdirSync(join(profileDir, 'resources'), { recursive: true });
		writeFileSync(join(profileDir, 'resources', '0123456789abcdef0123456789abcdef.bin'), 'nst-m3s7 attachment');
		await runImage('3.7.2');
		const added = listSnapshots().filter(n => snapshotName('3.7.1').test(n));
		expect(added).toHaveLength(1);
		const tar = zstdDecompressSync(readFileSync(join(snapshots, added[0])));
		const members = tarMembers(tar);
		const normal = members.map(m => m.replace(/\/$/, ''));
		expect({ outsideProfile: normal.filter(m => m !== 'profile' && !m.startsWith('profile/')) }).toEqual({ outsideProfile: [] });
		expect({ excluded: normal.filter(m => /^profile\/log[^/]*\.txt$/.test(m) || m === 'profile/tmp' || m.startsWith('profile/tmp/')) }).toEqual({ excluded: [] });
		expect(Object.fromEntries(Object.entries(markers).map(([k, v]) => [k, tar.includes(Buffer.from(v))]))).toEqual({ clipper: false, log: false, dblog: false, tmp: false });
		expect({ database: normal.includes('profile/database.sqlite'), resource: normal.includes('profile/resources/0123456789abcdef0123456789abcdef.bin') }).toEqual({ database: true, resource: true });
	});

	test('ac14-i10 the done line: one `profile snapshot written: <name> (<n> bytes, <s> s)` naming the new file and its size; NEG: none at the same version', async () => {
		await runImage('3.7.1');
		const done = (): string[] => lines.filter(l => l.includes('profile snapshot written'));
		expect({ firstBoot: done().length }).toEqual({ firstBoot: 0 });
		await runImage('3.7.1');
		expect({ sameVersion: done().length }).toEqual({ sameVersion: 0 });
		await runImage('3.7.2');
		const [name] = listSnapshots();
		const said = done().map(l => /profile snapshot written: (\S+) \((\d+) bytes, (\d+(?:\.\d+)?) s\)$/.exec(l));
		expect({ lines: said.length, name: said[0]?.[1], bytes: Number(said[0]?.[2]) }).toEqual({ lines: 1, name, bytes: statSync(join(snapshots, name)).size });
	});

	test('ac14-i11 NEG the documented block refuses an archive without profile/ before moving anything: the live profile stays in place, unchanged', async () => {
		await runImage('3.7.1');
		writeFileSync(join(profileDir, 'database.sqlite'), 'nst-m3s7 live database');
		mkdirSync(join(profileDir, 'resources'), { recursive: true });
		writeFileSync(join(profileDir, 'resources', 'live.bin'), 'nst-m3s7 live attachment');
		// A snapshot-shaped name whose archive holds `other/`, not `profile/` (not made by us, or a truncated one that still extracts).
		const staging = join(dir, 'staging');
		mkdirSync(join(staging, 'other'), { recursive: true });
		writeFileSync(join(staging, 'other', 'database.sqlite'), 'nst-m3s7 foreign');
		const archive = join(snapshots, 'profile-3.7.0-20261223T000000Z.tar.zst');
		const made = spawnSync('tar', ['--zstd', '-C', staging, '-cf', archive, 'other'], { encoding: 'utf8', timeout: 60_000, killSignal: 'SIGKILL' });
		expect({ made: made.status, stderr: made.stderr }).toEqual({ made: 0, stderr: '' });
		const before = { tree: shaTree(profileDir), record: recordText(), entries: readdirSync(data).sort() };
		const restore = spawnSync('sh', ['-eu', '-c', documentedRestore()], { cwd: data, encoding: 'utf8', timeout: 120_000, killSignal: 'SIGKILL', env: { PATH: process.env.PATH, SNAPSHOT: archive, DATA: data } });
		expect({ refused: restore.status !== 0 && restore.status !== null }).toEqual({ refused: true });
		expect({
			profileInPlace: existsSync(join(profileDir, 'database.sqlite')),
			tree: existsSync(profileDir) ? shaTree(profileDir) : {},
			movedAside: readdirSync(data).filter(n => n.startsWith('profile.before-restore-')),
			record: recordText(),
			entries: readdirSync(data).sort(),
		}).toEqual({ profileInPlace: true, tree: before.tree, movedAside: [], record: before.record, entries: before.entries });
	});
});

