// What the release helpers share (M5-S3; ADR-0006 R-M5-S3; docs/test-plans/M5-S3.md seams R3 to R8): the release version rule, the pin,
// flag parsing and the exit codes (0 pass, 1 findings, 64 a wrong call). Node's type stripping runs it: erasable syntax only.
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const root = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
export const canonicalRepo = 'https://github.com/TheScriptingGuy/notestead';
export const unofficialNotice = 'Notestead for Joplin (unofficial, not affiliated with Joplin or JOPLIN SAS)';
export const registryPrefix = 'ghcr.io/thescriptingguy/notestead-';

// Thrown for a wrong call (exit 64).
export class Usage extends Error {}
// Thrown for a finding that is not a wrong call (exit 1); the message is printed as is.
export class Finding extends Error {}

export interface Pin {
	minor: string;
	web: { repo: string; tag: string; commit: string };
	cli: { version: string };
	server: { image: string; tag: string };
	syncVersion: number;
}
export const readPin = (file: string = join(root, 'upstream', 'joplin-version.json')): Pin => {
	try {
		return JSON.parse(readFileSync(file, 'utf8')) as Pin;
	} catch (error) {
		throw new Usage(`cannot read the pin ${file}: ${(error as Error).message}`);
	}
};

// X.Y.Z or X.Y.Z-rc.N: never a dev version (0.0.0-dev.<sha>), never a v prefix (M5-S1 lead follow-up M1).
export const parseVersion = (v: string | undefined): { major: number; minor: number; patch: number; rc?: number; text: string } => {
	const m = /^(\d+)\.(\d+)\.(\d+)(?:-rc\.(\d+))?$/.exec(v ?? '');
	if (!m) throw new Usage(`--version ${JSON.stringify(v ?? '')} is not a release version (X.Y.Z or X.Y.Z-rc.N; a dev version or a v prefix is refused)`);
	return { major: Number(m[1]), minor: Number(m[2]), patch: Number(m[3]), ...(m[4] === undefined ? {} : { rc: Number(m[4]) }), text: v as string };
};

export interface Parsed { flags: Map<string, string[]>; positional: string[] }
// `multi` flags may repeat; the others may not. Unknown options are a wrong call.
export const parseArgs = (argv: string[], allowed: string[]): Parsed => {
	const flags = new Map<string, string[]>();
	const positional: string[] = [];
	for (let i = 0; i < argv.length; i++) {
		const a = argv[i];
		if (a.startsWith('--')) {
			if (!allowed.includes(a)) throw new Usage(`unknown option ${a}`);
			const value = argv[i + 1];
			if (value === undefined || (value.startsWith('--') && value.length > 2)) throw new Usage(`${a} needs a value`);
			flags.set(a, [...(flags.get(a) ?? []), value]);
			i++;
		} else positional.push(a);
	}
	return { flags, positional };
};
export const one = (p: Parsed, name: string, required = true): string | undefined => {
	const v = p.flags.get(name);
	if (v === undefined) {
		if (required) throw new Usage(`${name} is required`);
		return undefined;
	}
	if (v.length > 1) throw new Usage(`${name} given more than once`);
	return v[0];
};

// Runs a helper's main and sets the exit code: 0 pass, 1 a Finding, 64 a Usage error.
export const run = (name: string, main: () => string | void): void => {
	try {
		const out = main();
		if (typeof out === 'string') process.stdout.write(out.endsWith('\n') ? out : `${out}\n`);
		process.exitCode = 0;
	} catch (error) {
		if (error instanceof Usage) {
			process.stderr.write(`${name}: ${error.message}\n`);
			process.exitCode = 64;
		} else if (error instanceof Finding) {
			process.stderr.write(`${error.message}\n`);
			process.exitCode = 1;
		} else {
			process.stderr.write(`${name}: error: ${error instanceof Error ? error.stack ?? error.message : String(error)}\n`);
			process.exitCode = 1;
		}
	}
};
