// The static guard of tests/support/cliDefaults.ts (M5-H1 C-H1-1): every test file that makes notes through the real CLI goes through
// the harness default. Pure over {path, text} pairs, so tests/unit/harness/cli-defaults.test.ts proves it on inline NEGs first.
//   G1 a TS/MTS file that makes notes (`mknote`/`mktodo` in a string) and drives a CLI (spawn, `.cli(`, `cliOk(`, `batch(`,
//      `realBatch(`) imports tests/support/cliDefaults.ts, or imports a relative module that does.
//   G2 an in-container fixture (.mjs under tests/fixtures/) that makes notes is itself a launcher, or is imported by one in its directory;
//      each such launcher has the mirror line `const cliSettingDefaults = <object literal>; // mirrors tests/support/cliDefaults.ts` equal to
//      cliSettingDefaults, and spreads it (`...cliSettingDefaults`) into what it imports into the profile.
import { dirname, join, normalize } from 'node:path';
import { cliSettingDefaults } from './cliDefaults.ts';

export interface SourceFile { path: string; text: string }

const makesNotes = (t: string): boolean => /['"`][^'"`\n]*\bmk(?:note|todo)\b/.test(t);
const drivesCli = (t: string): boolean => /\bspawn(?:Sync)?\(|\.cli\(|\bcliOk\(|\bbatch\(|\brealBatch\(|\bjoplin\(/.test(t);
const importsOf = (t: string): string[] => [...t.matchAll(/from\s+['"](\.{1,2}\/[^'"]+)['"]/g)].map(m => m[1]);
const importsDefaults = (t: string): boolean => importsOf(t).some(i => /(^|\/)cliDefaults\.ts$/.test(i));
const mirror = /^const cliSettingDefaults = (\{.*\}); \/\/ mirrors tests\/support\/cliDefaults\.ts$/m;

export const cliDefaultFindings = (files: SourceFile[]): string[] => {
	const byPath = new Map(files.map(f => [normalize(f.path), f]));
	const resolve = (from: string, rel: string): SourceFile | undefined => byPath.get(normalize(join(dirname(from), rel)));
	const f: string[] = [];
	for (const file of files) {
		if (!makesNotes(file.text)) continue;
		if (/\.(ts|mts)$/.test(file.path)) {
			if (!drivesCli(file.text)) continue;
			const covered = importsDefaults(file.text) || importsOf(file.text).some(i => {
				const target = resolve(file.path, i);
				return target !== undefined && importsDefaults(target.text);
			});
			if (!covered) f.push(`G1: ${file.path} makes notes through the CLI without tests/support/cliDefaults.ts (directly or through a support module)`);
		} else if (/\.mjs$/.test(file.path) && /(^|\/)tests\/fixtures\//.test(file.path)) {
			const base = file.path.slice(file.path.lastIndexOf('/') + 1);
			const launchers = drivesCli(file.text) ? [file] : files.filter(o => o !== file && dirname(o.path) === dirname(file.path) && drivesCli(o.text) && importsOf(o.text).some(i => i === `./${base}`));
			if (launchers.length === 0) f.push(`G2: ${file.path} makes notes but no launcher in its directory runs it`);
			for (const l of launchers) {
				const m = mirror.exec(l.text);
				if (!m) {
					f.push(`G2: ${l.path} has no mirror line of tests/support/cliDefaults.ts`);
					continue;
				}
				let value: unknown;
				try {
					// The mirror is an object literal in the fixtures' lint style ({ trackLocation: false }); quote its keys to read it as JSON.
					value = JSON.parse(m[1].replace(/'/g, '"').replace(/([{,]\s*)([A-Za-z_][\w.]*)\s*:/g, '$1"$2":'));
				} catch {
					value = undefined;
				}
				if (JSON.stringify(value) !== JSON.stringify(cliSettingDefaults)) f.push(`G2: ${l.path}'s mirror ${m[1]} is not ${JSON.stringify(cliSettingDefaults)}`);
				if (!/\.\.\.cliSettingDefaults\b/.test(l.text)) f.push(`G2: ${l.path} does not spread cliSettingDefaults into the profile settings it imports`);
			}
		}
	}
	return [...new Set(f)];
};
