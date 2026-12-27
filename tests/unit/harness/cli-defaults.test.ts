// M5-H1 C-H1-1 (docs/test-plans/M5-H1.md round 4): the harness default tests/support/cliDefaults.ts and its guard.
//   cd00  the guard on inline files: covered TS (direct and through a support module) and a covered in-container launcher pass.
//   cd-n1 NEG a TS file that runs `mknote` through a CLI helper without the default fails G1.
//   cd-n2 NEG an in-container launcher with no mirror line fails G2; cd-n3 a mirror with trackLocation true fails G2; cd-n4 a mirror
//         that is never spread fails G2; cd-n5 a note-making module no launcher runs fails G2.
//   cd01  every file under tests/ passes (the real repository).
//   cd02  seedCliProfile writes the defaults into settings.json, keeping what is there, mode 0600.
//   cd03  a registered exemption (M5-S4 ac22-n1 pattern): the row's marked note-making lines pass without the default; cd04 every
//         registered exemption names a file that exists and has a reason.
//   cd-n6 NEG the registered file without the marker fails G1 and E2; cd-n7 a marker that is not registered fails E1 and G1; cd-n8 a
//         marker on a line that makes no notes fails E3 (and the real line G1); cd-n9 a registered row no test carries fails E4; cd-n10
//         a second, unmarked note-making line in the exempt file fails G1; cd-n11 `mknote` after an escaped newline in a printf
//         string (no word boundary) still counts as making notes.
import { describe, expect, test } from '@jest/globals';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { cliSettingDefaults, seedCliProfile } from '../../support/cliDefaults.ts';
import { cliDefaultExemptions, cliDefaultFindings } from '../../support/cliDefaultsGuard.ts';
import type { SourceFile } from '../../support/cliDefaultsGuard.ts';
import { findRepoRoot } from '../../support/repoRoot.ts';

const root = findRepoRoot();
const literal = `{ ${Object.entries(cliSettingDefaults).map(([k, v]) => `${k}: ${String(v)}`).join(', ')} }`;
const mirrorLine = `const cliSettingDefaults = ${literal}; // mirrors tests/support/cliDefaults.ts`;
const launcher = (mirror: string | null, spread = true): string => [
	"import { spawn } from 'node:child_process';",
	"import { deviceBatch } from './batch.mjs';",
	...(mirror === null ? [] : [mirror]),
	`const joplin = args => spawn('joplin', args);`,
	`await joplin(['config', '--import'], JSON.stringify({ 'sync.target': 9${spread ? ', ...cliSettingDefaults' : ''} }));`,
	'await joplin(["batch", deviceBatch()]);',
].join('\n');
const base = (): SourceFile[] => [
	{ path: 'tests/integration/x/a.test.ts', text: "import { seedCliProfile } from '../../support/cliDefaults.ts';\nconst b = realBatch(p, ['mknote \"n\"']);" },
	{ path: 'tests/contract/y/support.ts', text: "import { seedCliProfile } from '../../support/cliDefaults.ts';\nexport const hostProfile = () => { seedCliProfile(d); };" },
	{ path: 'tests/contract/y/b.test.ts', text: "import { hostProfile } from './support.ts';\ndev.cli(['mknote', 't']);" },
	{ path: 'tests/fixtures/z/batch.mjs', text: 'export const deviceBatch = () => [`mknote "a"`];' },
	{ path: 'tests/fixtures/z/device.mjs', text: launcher(mirrorLine) },
	{ path: 'tests/acceptance/q/batch-rules.test.mts', text: "import { deviceBatch } from '../../fixtures/z/batch.mjs';\nexpect(deviceBatch()).toContain('mknote \"a\"');" },
];
const change = (path: string, text: string): SourceFile[] => base().map(f => (f.path === path ? { path, text } : f));
const rules = (f: string[]): string[] => [...new Set(f.map(x => x.slice(0, x.indexOf(':'))))];

const exRow = 'xr-1';
const exPath = 'tests/contract/w/c.test.ts';
const exemptions = [{ path: exPath, row: exRow, reason: 'tests the product default' }];
const marker = ` // cli-defaults-exempt: ${exRow}`;
const exFile = (opts: { mark?: boolean; markOn?: 'note' | 'other'; title?: string; extra?: boolean } = {}): SourceFile => ({
	path: exPath,
	text: [
		"import { spawnSync } from 'node:child_process';",
		`test('${opts.title ?? exRow} the product default', () => {`,
		`\tconst cmd = 'echo start';${opts.mark !== false && opts.markOn === 'other' ? marker : ''}`,
		`\tconst batch = 'printf \\'use b\\\\nmknote "x"\\\\n\\' > f';${opts.mark !== false && opts.markOn !== 'other' ? marker : ''}`,
		...(opts.extra ? ["\tconst again = 'mktodo \"y\"';"] : []),
		'\tspawnSync(\'sh\', [\'-c\', `${cmd}; ${batch}`]);',
		'});',
	].join('\n'),
});
const ruleSet = (f: string[]): string[] => rules(f).sort();

const walk = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap(e => {
	const p = join(dir, e.name);
	if (e.isDirectory()) return e.name === 'node_modules' ? [] : walk(p);
	return /\.(ts|mts|mjs)$/.test(e.name) ? [p] : [];
});

describe('M5-H1 C-H1-1 the harness CLI profile default and its guard (unit)', () => {
	test('cd00 covered files pass the guard', () => {
		expect(cliDefaultFindings(base())).toEqual([]);
	});

	test.each([
		['cd-n1 NEG a TS file making notes through a CLI helper without the default', change('tests/integration/x/a.test.ts', "const b = realBatch(p, ['mknote \"n\"']);"), 'G1', /a\.test\.ts/],
		['cd-n2 NEG a launcher without the mirror line', change('tests/fixtures/z/device.mjs', launcher(null)), 'G2', /no mirror line/],
		['cd-n3 NEG a mirror with trackLocation true', change('tests/fixtures/z/device.mjs', launcher(mirrorLine.replace('false', 'true'))), 'G2', /is not/],
		['cd-n4 NEG a mirror that is never spread', change('tests/fixtures/z/device.mjs', launcher(mirrorLine, false)), 'G2', /does not spread/],
		['cd-n5 NEG a note-making module no launcher runs', change('tests/fixtures/z/device.mjs', 'console.log(1);'), 'G2', /no launcher/],
	] as [string, SourceFile[], string, RegExp][])('%s', (_what, files, rule, names) => {
		const f = cliDefaultFindings(files);
		expect({ rules: rules(f), named: f.some(x => names.test(x)), f: f.some(x => names.test(x)) ? [] : f }).toEqual({ rules: [rule], named: true, f: [] });
	});

	test('cd03 a registered exemption passes on its marked lines only', () => {
		expect(cliDefaultFindings([...base(), exFile()], exemptions)).toEqual([]);
	});

	test.each([
		['cd-n6 NEG the registered file without its marker', exFile({ mark: false }), exemptions, ['E2', 'G1']],
		['cd-n7 NEG a marker that is not registered', exFile(), [], ['E1', 'G1']],
		['cd-n8 NEG a marker on a line that makes no notes', exFile({ markOn: 'other' }), exemptions, ['E3', 'G1']],
		['cd-n9 NEG a registered row that no test carries', exFile({ title: 'xr-2' }), exemptions, ['E4']],
		['cd-n10 NEG a second, unmarked note-making line in the exempt file', exFile({ extra: true }), exemptions, ['G1']],
		['cd-n11 NEG mknote after an escaped newline, nothing registered', exFile({ mark: false }), [], ['G1']],
	] as [string, SourceFile, typeof exemptions, string[]][])('%s', (_what, file, ex, expected) => {
		expect(ruleSet(cliDefaultFindings([...base(), file], ex))).toEqual(expected);
	});

	test('cd04 every registered exemption names an existing file and gives a reason', () => {
		expect(cliDefaultExemptions.map(e => ({ path: e.path, exists: existsSync(join(root, e.path)), reason: e.reason.length > 20 })))
			.toEqual(cliDefaultExemptions.map(e => ({ path: e.path, exists: true, reason: true })));
	});

	test('cd01 every file under tests/ goes through the default', () => {
		const files = walk(join(root, 'tests')).map(p => ({ path: relative(root, p), text: readFileSync(p, 'utf8') }))
			.filter(f => !/^tests\/(support\/cliDefaults(Guard)?\.ts|unit\/harness\/cli-defaults\.test\.ts)$/.test(f.path));
		expect(cliDefaultFindings(files)).toEqual([]);
	});

	test('cd02 seedCliProfile writes the defaults into settings.json, keeping other keys, mode 0600', () => {
		const dir = mkdtempSync(join(tmpdir(), 'nst-cd02-'));
		try {
			const fresh = join(dir, 'fresh');
			seedCliProfile(fresh);
			const kept = join(dir, 'kept');
			seedCliProfile(kept);
			writeFileSync(join(kept, 'settings.json'), JSON.stringify({ 'sync.target': 2, trackLocation: true }));
			seedCliProfile(kept);
			expect({
				fresh: JSON.parse(readFileSync(join(fresh, 'settings.json'), 'utf8')),
				kept: JSON.parse(readFileSync(join(kept, 'settings.json'), 'utf8')),
				mode: (statSync(join(fresh, 'settings.json')).mode & 0o777).toString(8),
			}).toEqual({ fresh: { trackLocation: false }, kept: { 'sync.target': 2, trackLocation: false }, mode: '600' });
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});
});
