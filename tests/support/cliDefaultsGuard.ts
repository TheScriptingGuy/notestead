// The static guard of tests/support/cliDefaults.ts (M5-H1 C-H1-1): every test file that makes notes through the real CLI goes through
// the harness default. Pure over {path, text} pairs, so tests/unit/harness/cli-defaults.test.ts proves it on inline NEGs first.
//   G1 a TS/MTS file that makes notes (`mknote`/`mktodo` in a string) and drives a CLI (spawn, `.cli(`, `cliOk(`, `batch(`,
//      `realBatch(`) imports tests/support/cliDefaults.ts, or imports a relative module that does.
//   G2 an in-container fixture (.mjs under tests/fixtures/) that makes notes is itself a launcher, or is imported by one in its directory;
//      each such launcher has the mirror line `const cliSettingDefaults = <object literal>; // mirrors tests/support/cliDefaults.ts` equal to
//      cliSettingDefaults, and spreads it (`...cliSettingDefaults`) into what it imports into the profile.
//   Exemptions: a row that tests the *product's* own CLI default must not be seeded by the harness. Such a row is registered in
//      cliDefaultExemptions (path, row ID, reason), and each of its note-making lines ends with `// cli-defaults-exempt: <row>`. Only
//      those lines are ignored; every other line of the file is still checked. E1 a marker whose (path, row) is not registered; E2 a
//      registered exemption with no marker in its file; E3 a marker on a line that makes no notes; E4 a registered row ID that no
//      `test('<row> …` in its file carries.
import { dirname, join, normalize } from 'node:path';
import { cliSettingDefaults } from './cliDefaults.ts';

export interface SourceFile { path: string; text: string }
export interface CliDefaultExemption { path: string; row: string; reason: string }

export const cliDefaultExemptions: readonly CliDefaultExemption[] = Object.freeze([
	{
		path: 'tests/contract/m5-s4/deploy-stack.test.ts',
		row: 'ac22-n1',
		reason: 'M5-AC22: the row runs mknote on the supervisor\'s own profile to prove the product turns trackLocation off; seeding the harness default there would hide the bug the row is for (docs/test-plans/M5-S4.md, cliDefaults exemption).',
	},
]);
const exemptMarker = /\/\/ cli-defaults-exempt: (\S+)\s*$/;

// A command right after an escaped newline in a shell string (`printf '…\\nmknote …'`) has no word boundary before it, hence (?<=\\n).
const makesNotes = (t: string): boolean => /['"`][^'"`\n]*(?:\b|(?<=\\n))mk(?:note|todo)\b/.test(t);
const drivesCli = (t: string): boolean => /\bspawn(?:Sync)?\(|\.cli\(|\bcliOk\(|\bbatch\(|\brealBatch\(|\bjoplin\(/.test(t);
const importsOf = (t: string): string[] => [...t.matchAll(/from\s+['"](\.{1,2}\/[^'"]+)['"]/g)].map(m => m[1]);
const importsDefaults = (t: string): boolean => importsOf(t).some(i => /(^|\/)cliDefaults\.ts$/.test(i));
const mirror = /^const cliSettingDefaults = (\{.*\}); \/\/ mirrors tests\/support\/cliDefaults\.ts$/m;

const withoutExempt = (file: SourceFile, exemptions: readonly CliDefaultExemption[], f: string[]): SourceFile => {
	const rows = exemptions.filter(e => normalize(e.path) === normalize(file.path)).map(e => e.row);
	const marked = new Set<string>();
	const kept = file.text.split('\n').filter(line => {
		const m = exemptMarker.exec(line);
		if (!m) return true;
		if (!rows.includes(m[1])) {
			f.push(`E1: ${file.path} marks a line exempt for ${m[1]}, which cliDefaultExemptions does not register for this file`);
			return true;
		}
		if (!makesNotes(line)) f.push(`E3: ${file.path} marks a line exempt for ${m[1]} that makes no notes`);
		marked.add(m[1]);
		return false;
	});
	for (const row of rows) {
		if (!marked.has(row)) f.push(`E2: cliDefaultExemptions registers ${row} in ${file.path}, but no line there carries its marker`);
		if (!new RegExp(`\\btest(?:\\.each\\([^)]*\\))?\\(\\s*['"\`]${row.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s`).test(file.text)) f.push(`E4: cliDefaultExemptions registers ${row}, but ${file.path} has no test of that ID`);
	}
	return { path: file.path, text: kept.join('\n') };
};

export const cliDefaultFindings = (files: SourceFile[], exemptions: readonly CliDefaultExemption[] = cliDefaultExemptions): string[] => {
	const f: string[] = [];
	files = files.map(file => withoutExempt(file, exemptions, f));
	const byPath = new Map(files.map(x => [normalize(x.path), x]));
	const resolve = (from: string, rel: string): SourceFile | undefined => byPath.get(normalize(join(dirname(from), rel)));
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
