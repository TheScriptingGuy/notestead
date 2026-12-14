// M2-AC29 the CLI's --menus flag (docs/test-plans/M2-S12b.md §M2-AC29, I-b2): a real process on real files, GNU tar as the independent
// reader. With --menus the root index.js is MENU_PRELUDE + "\n" + the original; --json reports menusOffered and the five change keys.
// NEG (I06): on a plugin without menu APIs, --menus writes the same bytes as no flag and says so in one stderr line.
import { afterEach, beforeEach, describe, expect, test } from '@jest/globals';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildCanaryJpl } from '../../e2e/support/pluginCanary.ts';
import { findRepoRoot } from '../../support/repoRoot.ts';
import { menusApi } from '../../unit/plugin-repack/api.ts';
import { fixturePlugin } from '../../unit/plugin-repack/fixtures.ts';

const root = findRepoRoot();
const cli = join(root, 'packages', 'plugin-repack', 'bin', 'plugin-repack.ts');
const sha256 = (b: Buffer): string => createHash('sha256').update(b).digest('hex');

const run = (args: string[]): { status: number | null; stdout: string; stderr: string } => {
	if (!existsSync(cli)) throw new Error(`the CLI ${cli.slice(root.length + 1)} does not exist`);
	const r = spawnSync(process.execPath, [cli, ...args], { cwd: root, encoding: 'utf8', timeout: 120_000, killSignal: 'SIGKILL' });
	return { status: r.status, stdout: r.stdout, stderr: r.stderr };
};
const tarEntry = (file: string, name: string): Buffer => {
	const r = spawnSync('tar', ['-xOf', file, name]);
	if (r.status !== 0) throw new Error(`tar -xOf ${name} exited ${r.status}: ${r.stderr.toString()}`);
	return r.stdout;
};

describe('M2-AC29 the plugin-repack CLI with --menus (integration)', () => {
	let dir = '';
	beforeEach(() => {
		dir = mkdtempSync(join(tmpdir(), 'nst-rpk-cli-menus-'));
	});
	afterEach(() => {
		rmSync(dir, { recursive: true, force: true });
	});

	test('m2-ac29-i05 --menus on the canary: exit 0; GNU tar reads index.js as MENU_PRELUDE + "\\n" + the original; --json has menusOffered true and the five change keys', () => {
		const c = buildCanaryJpl({ variant: 'no-platforms', run: 'unit', dir });
		const out = join(dir, 'out.jpl');
		const r = run([c.path, '--out', out, '--menus']);
		expect({ status: r.status, stderr: r.stderr }).toEqual({ status: 0, stderr: '' });
		const original = tarEntry(c.path, 'index.js');
		const expected = Buffer.concat([Buffer.from(menusApi().MENU_PRELUDE, 'utf8'), Buffer.from('\n'), original]);
		expect(sha256(tarEntry(out, 'index.js'))).toBe(sha256(expected));
		const manifest = JSON.parse(tarEntry(out, 'manifest.json').toString('utf8')) as { notestead_repack?: { changes?: unknown } };
		expect(manifest.notestead_repack?.changes).toEqual(['platforms', 'menus-prelude', 'os-stub']);

		const json = run([c.path, '--out', join(dir, 'out2.jpl'), '--menus', '--json']);
		expect(json.status).toBe(0);
		const result = JSON.parse(json.stdout) as { status: string; menusOffered?: unknown; changes: { key: string }[] };
		expect({ status: result.status, menusOffered: result.menusOffered, keys: result.changes.map(x => x.key) }).toEqual({ status: 'ok', menusOffered: true, keys: ['platforms', 'name', 'notestead_repack', 'menus-prelude', 'os-stub'] });
		expect(sha256(readFileSync(join(dir, 'out2.jpl')))).toBe(sha256(readFileSync(out)));
	});

	test('m2-ac29-i06 NEG --menus on a plugin without menu APIs: exit 0, the same bytes as without the flag, one stderr line saying no menu API was found', () => {
		const input = join(dir, 'clean.jpl');
		writeFileSync(input, fixturePlugin('cli-menus-clean'));
		const plain = run([input, '--out', join(dir, 'plain.jpl')]);
		expect({ status: plain.status, stderr: plain.stderr }).toEqual({ status: 0, stderr: '' });
		const withFlag = run([input, '--out', join(dir, 'flag.jpl'), '--menus']);
		expect(withFlag.status).toBe(0);
		expect(sha256(readFileSync(join(dir, 'flag.jpl')))).toBe(sha256(readFileSync(join(dir, 'plain.jpl'))));
		const lines = withFlag.stderr.split('\n').filter(l => l.trim() !== '');
		expect(lines).toHaveLength(1);
		expect(lines[0]).toMatch(/no menu API/i);
	});
});
