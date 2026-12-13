// M2-AC23/M2-AC24 the CLI over the library (docs/test-plans/M2-S12a.md D5, M2-AC23-I01…I04): a real process on real files, GNU
// tar as the independent reader. `node packages/plugin-repack/bin/plugin-repack.ts <in.jpl> --out <out.jpl> [--json]`; exit 0
// written, 3 refused (nothing written: the output goes through a temp file and a rename), 2 usage, 1 internal error.
import { afterEach, beforeEach, describe, expect, test } from '@jest/globals';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildCanaryJpl } from '../../e2e/support/pluginCanary.ts';
import { findRepoRoot } from '../../support/repoRoot.ts';
import { fixturePlugin } from '../../unit/plugin-repack/fixtures.ts';

const root = findRepoRoot();
const cli = join(root, 'packages', 'plugin-repack', 'bin', 'plugin-repack.ts');

const run = (args: string[]): { status: number | null; stdout: string; stderr: string } => {
	if (!existsSync(cli)) throw new Error(`the CLI ${cli.slice(root.length + 1)} does not exist (docs/test-plans/M2-S12a.md D5)`);
	const r = spawnSync(process.execPath, [cli, ...args], { cwd: root, encoding: 'utf8', timeout: 120_000, killSignal: 'SIGKILL' });
	return { status: r.status, stdout: r.stdout, stderr: r.stderr };
};
const tar = (args: string[]): string => {
	const r = spawnSync('tar', args, { encoding: 'utf8' });
	if (r.status !== 0) throw new Error(`tar ${args.join(' ')} exited ${r.status}: ${r.stderr}`);
	return r.stdout;
};
// `tar -tvf` lines as "mode size name" (owner and date dropped).
const listing = (file: string): string[] => tar(['-tvf', file]).trim().split('\n').map(l => {
	const parts = l.split(/\s+/);
	return `${parts[0]} ${parts[2]} ${parts.slice(5).join(' ')}`;
});

describe('M2-AC23 the plugin-repack CLI (integration)', () => {
	let dir = '';
	beforeEach(() => {
		dir = mkdtempSync(join(tmpdir(), 'nst-rpk-cli-'));
	});
	afterEach(() => {
		rmSync(dir, { recursive: true, force: true });
	});

	test('m2-ac23-i01 a desktop-only plugin is written: exit 0, the same entries in order with the same modes and sizes, manifest.json changed', () => {
		const c = buildCanaryJpl({ variant: 'no-platforms', run: 'unit', dir });
		const out = join(dir, 'out.jpl');
		const r = run([c.path, '--out', out]);
		expect({ status: r.status, stderr: r.stderr }).toEqual({ status: 0, stderr: '' });
		const before = listing(c.path);
		const after = listing(out);
		expect(after.map(l => l.split(' ').slice(-1)[0])).toEqual(before.map(l => l.split(' ').slice(-1)[0]));
		for (let i = 0; i < before.length; i++) {
			if (before[i].endsWith(' manifest.json')) expect(after[i].split(' ')[0]).toBe(before[i].split(' ')[0]);
			else expect(after[i]).toBe(before[i]);
		}
		const manifest = JSON.parse(tar(['-xOf', out, 'manifest.json'])) as Record<string, unknown>;
		expect(manifest.platforms).toEqual(['desktop', 'mobile']);
		expect(manifest.notestead_repack).toMatchObject({ input_sha256: c.sha256, changes: ['platforms'] });
		expect(readdirSync(dir).sort()).toEqual([`${c.id}.jpl`, 'out.jpl']);
	});

	test('m2-ac23-i02 a refusal exits 3 with the reason and writes nothing; a file already at --out is left unchanged', () => {
		const mobile = buildCanaryJpl({ variant: 'mobile', run: 'unit', dir });
		const out = join(dir, 'out.jpl');
		const r = run([mobile.path, '--out', out]);
		expect(r.status).toBe(3);
		expect(r.stderr).toContain('already compatible');
		expect(existsSync(out)).toBe(false);

		const blocked = join(dir, 'blocked.jpl');
		writeFileSync(blocked, fixturePlugin('cli-blocked', { 'index.js': 'require("child_process");\n' }));
		writeFileSync(out, 'pre-existing');
		const b = run([blocked, '--out', out]);
		expect(b.status).toBe(3);
		expect(b.stderr).toContain('child_process');
		expect(b.stderr).toContain('index.js');
		expect(readFileSync(out, 'utf8')).toBe('pre-existing');
		expect(readdirSync(dir).sort()).toEqual(['blocked.jpl', `${mobile.id}.jpl`, 'out.jpl']);
	});

	test('m2-ac23-i03 --json prints the result: the same warnings and changes as the library (M2-AC24-U05)', () => {
		const input = join(dir, 'warn.jpl');
		writeFileSync(input, fixturePlugin('cli-warn', { 'index.js': 'const fs = require(\'fs\');\njoplin.views.noteList.registerRenderer({});\n' }));
		const r = run([input, '--out', join(dir, 'out.jpl'), '--json']);
		expect(r.status).toBe(0);
		const result = JSON.parse(r.stdout) as { status: string; warnings: { feature: string; entry: string }[]; changes: { key: string }[] };
		expect(result.status).toBe('ok');
		expect(result.warnings.map(w => `${w.feature} ${w.entry}`).sort()).toEqual(['fs index.js', 'views.noteList index.js']);
		expect(result.changes.map(c => c.key)).toEqual(['platforms', 'name', 'notestead_repack']);
		expect(result).not.toHaveProperty('output');
	});

	test('m2-ac23-i04 usage errors exit 2 and write nothing (no input, no --out, an unknown option)', () => {
		const c = buildCanaryJpl({ variant: 'no-platforms', run: 'unit', dir });
		for (const args of [[], [c.path], [c.path, '--out'], [c.path, '--out', join(dir, 'o.jpl'), '--bogus']]) {
			const r = run(args);
			expect({ args: args.map(a => a.replace(dir, '<dir>')), status: r.status }).toEqual({ args: args.map(a => a.replace(dir, '<dir>')), status: 2 });
		}
		expect(existsSync(join(dir, 'o.jpl'))).toBe(false);
	});
});
