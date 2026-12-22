// The pre-upgrade profile snapshot (ADR-0005 Decision 4 and amendment R-S7). When the installed CLI's version differs from the one
// recorded in `<data>/profile-version.json`, the profile is archived to `<data>/snapshots/profile-<old>-<ts>.tar.zst` before the first CLI
// child starts (the first start of a newer CLI may migrate the profile one way), and the last 3 snapshots are kept. The archive is
// streamed by `tar --zstd` into a `.partial-` file that is renamed when complete; nothing of it is held in memory.
import { spawn } from 'node:child_process';
import { chmodSync, closeSync, existsSync, fsyncSync, lstatSync, openSync, readdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { prepareCliTmpDir } from './cliTmp.ts';

const keepSnapshots = 3;
const partialPrefix = '.partial-';
// R-S7 §3: only names of this shape are snapshots; everything else in the directory is not ours to count or delete.
const snapshotPattern = /^profile-.+-(\d{8}T\d{6}Z)(?:-(\d+))?\.tar\.zst$/;
const safeVersion = /^[0-9A-Za-z][0-9A-Za-z._+-]*$/;

export const snapshotPaths = (profileDir: string): { dataDir: string; recordPath: string; snapshotsDir: string } => {
	const dataDir = dirname(profileDir);
	return { dataDir, recordPath: join(dataDir, 'profile-version.json'), snapshotsDir: join(dataDir, 'snapshots') };
};

const errorCode = (error: unknown): string => (error as NodeJS.ErrnoException).code ?? 'error';

// Creates `snapshots` (0700) or sets an existing one to 0700, refusing a path that is not a real directory (A18 §2's rule), and removes
// the `.partial-` files an earlier crash left. Returns the failure's reason.
export const prepareSnapshotsDir = (dir: string): { ok: true } | { ok: false; reason: string } => {
	const prepared = prepareCliTmpDir(dir);
	if (!prepared.ok) return prepared;
	try {
		for (const name of readdirSync(dir)) if (name.startsWith(partialPrefix)) unlinkSync(join(dir, name));
	} catch (error) {
		return { ok: false, reason: errorCode(error) };
	}
	return { ok: true };
};

export const utcStamp = (date: Date): string => date.toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');

const orderKey = (name: string): [string, number] | null => {
	const m = snapshotPattern.exec(name);
	return m ? [m[1], m[2] ? Number(m[2]) : 1] : null;
};

// R-S7 §3: keep the new snapshot and the newest others, ordered by the `<ts>` in the name and then the suffix. The one just written is never
// deleted (a clock that went backwards must not delete it).
const applyRetention = (dir: string, fresh: string): void => {
	const others = readdirSync(dir).filter(n => n !== fresh && orderKey(n) !== null).sort((a, b) => {
		const [ta, na] = orderKey(a) as [string, number];
		const [tb, nb] = orderKey(b) as [string, number];
		return ta === tb ? nb - na : tb < ta ? -1 : 1;
	});
	for (const name of others.slice(keepSnapshots - 1)) unlinkSync(join(dir, name));
};

// Streams `tar --zstd -c` of the profile into `fd`. Excludes the top-level `log*.txt` (log-clipper.txt holds the Data API token) and `tmp/`.
const runTar = (dataDir: string, profileName: string, fd: number, env: NodeJS.ProcessEnv): Promise<string | null> => new Promise(resolve => {
	const args = ['--zstd', '-c', '-f', '-', '--anchored', '--no-wildcards-match-slash', `--exclude=${profileName}/log*.txt`, `--exclude=${profileName}/tmp`, '-C', dataDir, profileName];
	const child = spawn('tar', args, { stdio: ['ignore', fd, 'ignore'], env: { ...(env.PATH === undefined ? {} : { PATH: env.PATH }), LC_ALL: 'C' } });
	child.once('error', error => resolve(errorCode(error)));
	child.once('close', (code, signal) => resolve(code === 0 ? null : `tar ${signal ?? `exit ${code}`}`));
});

export interface SnapshotOptions {
	profileDir: string;
	cliVersion: string;
	env: NodeJS.ProcessEnv;
	log: (line: string) => void;
	now?: () => Date;
}

export type SnapshotResult = { ok: true } | { ok: false; line: string };

const writeRecord = (recordPath: string, cliVersion: string): void => {
	const temp = `${recordPath}.tmp`;
	writeFileSync(temp, `${JSON.stringify({ cliVersion })}\n`, { mode: 0o600 });
	chmodSync(temp, 0o600);
	renameSync(temp, recordPath);
};

// Start sequence steps 5 and 6 (R-S7 §5): snapshot when the version changed (or is unknown while a database exists), then record the
// current version. The record is written before any CLI child starts, so a crash-looping image snapshots once.
export const snapshotAndRecord = async (options: SnapshotOptions): Promise<SnapshotResult> => {
	const { profileDir, cliVersion, log } = options;
	const { dataDir, recordPath, snapshotsDir } = snapshotPaths(profileDir);
	const failure = (what: string): SnapshotResult => ({ ok: false, line: `cannot write the profile snapshot (${what}); free space on the data volume, or move ${profileDir} away to re-sync from the server` });

	// The record: absent, unreadable (not parseable, no string cliVersion), or good.
	let recorded: string | undefined;
	let unknown = false;
	let raw: string | undefined;
	try {
		raw = readFileSync(recordPath, 'utf8');
	} catch (error) {
		if (errorCode(error) !== 'ENOENT') return { ok: false, line: `cannot read the profile version record (${errorCode(error)})` };
	}
	if (raw !== undefined) {
		try {
			const value = (JSON.parse(raw) as { cliVersion?: unknown } | null)?.cliVersion;
			if (typeof value === 'string' && value !== '') recorded = value;
			else unknown = true;
		} catch {
			unknown = true;
		}
		if (unknown) log('profile-version.json unreadable; snapshot as unknown');
	}

	let old: string | undefined;
	if (recorded !== undefined) {
		if (recorded !== cliVersion) old = safeVersion.test(recorded) ? recorded : 'unknown';
	} else if (existsSync(join(profileDir, 'database.sqlite'))) {
		old = 'unknown';
	}

	if (old !== undefined) {
		const started = Date.now();
		const ts = utcStamp((options.now ?? (() => new Date()))());
		let name = `profile-${old}-${ts}.tar.zst`;
		for (let n = 2; existsSync(join(snapshotsDir, name)); n++) name = `profile-${old}-${ts}-${n}.tar.zst`;
		const partial = join(snapshotsDir, `${partialPrefix}${name}`);
		let fd: number;
		try {
			fd = openSync(partial, 'wx', 0o600);
		} catch (error) {
			return failure(errorCode(error));
		}
		let reason: string | null = null;
		try {
			reason = await runTar(dataDir, basename(profileDir), fd, options.env);
			if (reason === null) fsyncSync(fd);
		} catch (error) {
			reason = errorCode(error);
		} finally {
			closeSync(fd);
		}
		try {
			if (reason === null) {
				renameSync(partial, join(snapshotsDir, name));
				const dirFd = openSync(snapshotsDir, 'r');
				try {
					fsyncSync(dirFd);
				} finally {
					closeSync(dirFd);
				}
			}
		} catch (error) {
			reason = errorCode(error);
		}
		if (reason !== null) {
			try {
				if (lstatSync(partial, { throwIfNoEntry: false })) unlinkSync(partial);
			} catch {
				// Nothing more can be done here; the next start removes `.partial-` files.
			}
			return failure(reason);
		}
		try {
			applyRetention(snapshotsDir, name);
		} catch (error) {
			log(`profile snapshot retention failed (${errorCode(error)})`);
		}
		log(`profile snapshot written: ${name} (${statSync(join(snapshotsDir, name)).size} bytes, ${((Date.now() - started) / 1000).toFixed(1)} s)`);
	}

	if (recorded !== cliVersion || unknown) {
		try {
			writeRecord(recordPath, cliVersion);
		} catch (error) {
			return { ok: false, line: `cannot write the profile version record (${errorCode(error)})` };
		}
	}
	return { ok: true };
};
