// The syncVersion guard (ADR-0005 §2-§3, ADR-0003 A13 §1): the supervisor refuses to start when the installed CLI's sync
// version differs from the one in `upstream/joplin-version.json`, or when either cannot be confirmed.
// The CLI's value is read as TEXT from the `@joplin/lib` the `joplin` package itself loads (`models/Setting.js`): upstream code is
// never loaded and no child process runs. A drift oracle in the contract suite compares it with `joplin version`.
// Upstream-first note (U36): `joplin version --json` would replace this read.
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

const constantLine = /^\s*syncVersion:\s*(\d+),?\s*$/gm;

// The integer of the single `syncVersion: <n>,` line of `@joplin/lib/models/Setting.js`, where `@joplin/lib` is resolved from the
// `joplin` package directory. Throws (never with file content) on no lib, no file, no match or several.
export const readCliSyncVersion = (cliPackageDir: string): number => {
	let libManifest: string;
	try {
		libManifest = createRequire(join(cliPackageDir, 'package.json')).resolve('@joplin/lib/package.json');
	} catch {
		throw new Error('@joplin/lib cannot be resolved from the joplin package');
	}
	const settingJs = join(dirname(libManifest), 'models', 'Setting.js');
	let text: string;
	try {
		text = readFileSync(settingJs, 'utf8');
	} catch (error) {
		throw new Error(`${settingJs} cannot be read (${(error as NodeJS.ErrnoException).code ?? 'error'})`);
	}
	const matches = [...text.matchAll(constantLine)];
	if (matches.length !== 1) throw new Error(`${settingJs} has ${matches.length} lines that give the syncVersion constant, expected exactly 1`);
	return Number(matches[0][1]);
};

// The installed CLI package's version string (its manifest).
export const readCliVersion = (cliPackageDir: string): string => {
	const path = join(cliPackageDir, 'package.json');
	let version: unknown;
	try {
		version = (JSON.parse(readFileSync(path, 'utf8')) as { version?: unknown }).version;
	} catch (error) {
		throw new Error(`${path} cannot be read (${(error as NodeJS.ErrnoException).code ?? 'not valid JSON'})`);
	}
	if (typeof version !== 'string') throw new Error(`${path} has no version`);
	return version;
};

export const readPinSyncVersion = (pinFile: string): number => {
	let text: string;
	try {
		text = readFileSync(pinFile, 'utf8');
	} catch (error) {
		throw new Error(`the pin file ${pinFile} cannot be read (${(error as NodeJS.ErrnoException).code ?? 'error'})`);
	}
	let value: unknown;
	try {
		value = (JSON.parse(text) as { syncVersion?: unknown } | null)?.syncVersion;
	} catch {
		// Never the parser's message: it can quote the file.
		throw new Error(`the pin file ${pinFile} is not valid JSON`);
	}
	if (typeof value !== 'number' || !Number.isInteger(value) || value < 1) throw new Error(`the pin file ${pinFile} has no syncVersion that is a positive integer`);
	return value;
};

export type GuardResult = { ok: true; cliVersion: string; syncVersion: number } | { ok: false; line: string };

// One log line on refusal (it names `syncVersion`, the values or what could not be read, and the path; never file content).
export const checkSyncVersion = (options: { pinFile: string | undefined; cliPackageDir: string | undefined }): GuardResult => {
	const { pinFile, cliPackageDir } = options;
	if (pinFile === undefined || cliPackageDir === undefined) return { ok: false, line: 'syncVersion cannot be checked: the locations of the pin file and the CLI package are unknown; refusing to start' };
	let pinned: number;
	try {
		pinned = readPinSyncVersion(pinFile);
	} catch (error) {
		return { ok: false, line: `syncVersion cannot be confirmed: ${(error as Error).message}; refusing to start` };
	}
	let cli: number;
	let cliVersion: string;
	try {
		cli = readCliSyncVersion(cliPackageDir);
		cliVersion = readCliVersion(cliPackageDir);
	} catch (error) {
		return { ok: false, line: `syncVersion cannot be confirmed: the CLI's value could not be read from the joplin package at ${cliPackageDir}: ${(error as Error).message}; refusing to start` };
	}
	if (cli !== pinned) return { ok: false, line: `syncVersion mismatch: the installed CLI's syncVersion is ${cli} but the pin ${pinFile} says ${pinned}; refusing to start (use an image built for this CLI)` };
	return { ok: true, cliVersion, syncVersion: cli };
};
