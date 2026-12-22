// The CLI's temp directory (ADR-0003 A15 §4 (a), A18 §2-§3). Upstream's `server start` writes every multipart upload to
// `os.tmpdir()` and never deletes it, and `/tmp` in the container is memory. Every CLI child therefore gets `TMPDIR=<this directory>`
// on the data volume, and the supervisor empties it whenever no CLI process is running.
import { chmodSync, lstatSync, mkdirSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';

const errorCode = (error: unknown): string => (error as NodeJS.ErrnoException).code ?? 'error';

// Creates the directory (0700) or sets an existing one to 0700. A path that is not a real directory (a file, or a symlink even to a
// directory) is refused and never followed. Returns the reason on failure (a code or "not a directory", never file content).
export const prepareCliTmpDir = (dir: string): { ok: true } | { ok: false; reason: string } => {
	try {
		let stat;
		try {
			stat = lstatSync(dir);
		} catch (error) {
			if (errorCode(error) !== 'ENOENT') throw error;
		}
		if (stat && !stat.isDirectory()) return { ok: false, reason: 'not a directory' };
		if (!stat) mkdirSync(dir, { recursive: true, mode: 0o700 });
		chmodSync(dir, 0o700);
		return { ok: true };
	} catch (error) {
		return { ok: false, reason: errorCode(error) };
	}
};

// Removes every entry: a symlink is unlinked, never followed; a subdirectory goes with its contents, without following links inside it.
// A failure is logged once with its code and the number of entries left, never their names; the next emptying retries.
export const emptyCliTmpDir = (dir: string, log: (line: string) => void): void => {
	let names: string[];
	try {
		names = readdirSync(dir);
	} catch (error) {
		log(`cannot empty the CLI temp directory (${errorCode(error)})`);
		return;
	}
	let left = 0;
	let code = '';
	for (const name of names) {
		try {
			rmSync(join(dir, name), { recursive: true, force: true });
		} catch (error) {
			left++;
			code = errorCode(error);
		}
	}
	if (left > 0) log(`cannot empty the CLI temp directory (${code}): ${left} entries left`);
};
