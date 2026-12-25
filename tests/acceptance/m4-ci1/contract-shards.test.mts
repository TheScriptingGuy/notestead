// M4-CI1 (docs/backlog/M4.md §M4-CI1; docs/test-plans/M4-CI1.md): the contract layer runs as shards whose file sets are disjoint and
// together cover every contract file, and a check fails the workflow when a file is in no shard or in two.
// The seams (the plan's §Seams) are the ci-cd-specialist's to build:
//   S1 the shard map .github/contract-shards.json: { "shards": [{ "name": "<id>", "paths": ["tests/contract/<dir>/" | "tests/contract/<…>.test.ts"] }] }
//   S2 .github/scripts/contract-shards.ts: contractFiles(root), loadShardMap(file), shardProblems(files, map), shardFiles(files, map, name),
//      and the CLI `check [--root <dir>]` (exit 0, or 1 printing each problem) and `files <name> [--root <dir>]` (one path per line)
//   W1–W7 the workflow rules (tests/acceptance/support/contractShards.mts), applied to .github/workflows/e2e.yml
// Rows:
//   CS-00 the script exists and exports the S2 functions.
//   CS-01 shardProblems on inline maps: positive control []; NEG a file in no shard, in two shards, a stale entry, one shard only, a
//         duplicate name, an empty shard, an invalid entry; each gives exactly its message.
//   CS-02 a directory entry covers its own directory only: `tests/contract/m3-s6/` does not cover `tests/contract/m3-s6c/…`.
//   CS-03 contractFiles(repo) equals Jest's own contract set (`jest -c jest.contract.config.js --listTests`).
//   CS-04 the committed map has no problems against the real set, with at least two shards.
//   CS-05 NEG (M4-CI1-AC1): a fixture contract file left out of the committed map fails the check: as data (exactly one problem,
//         naming it) and through the CLI on a temporary tree (control: the same tree without it exits 0).
//   CS-06 each shard's files, as `files <name>` prints them, are exactly what Jest runs for them (`--listTests --runTestsByPath`);
//         the shards are pairwise disjoint and their union is the whole set.
//   CS-07 the W rules on inline workflows: a compliant sharded workflow passes; each NEG is flagged with its rule.
//   CS-08 the W rules hold for .github/workflows/e2e.yml with the committed shard names.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, sep } from 'node:path';
import { after, describe, it } from 'node:test';
import { pathToFileURL } from 'node:url';
import { shardWorkflowFindings } from '../support/contractShards.mts';
import { ensureInstalled, repoRoot } from '../support/repo.mts';

const plan = 'docs/test-plans/M4-CI1.md §Seams';
const minute = 60_000;
const scriptPath = join(repoRoot, '.github', 'scripts', 'contract-shards.ts');
const mapPath = join(repoRoot, '.github', 'contract-shards.json');

interface Shard { name: string; paths: string[] }
interface ShardMap { shards: Shard[] }
interface ShardScript {
	contractFiles: (root: string) => string[];
	loadShardMap: (file: string) => ShardMap;
	shardProblems: (files: string[], map: ShardMap) => string[];
	shardFiles: (files: string[], map: ShardMap, name: string) => string[];
}

// Loaded inside each test, so a missing module fails each row with the seam's name.
const load = async (): Promise<ShardScript> => {
	assert.ok(existsSync(scriptPath), `${plan} S2: .github/scripts/contract-shards.ts does not exist`);
	const m = (await import(pathToFileURL(scriptPath).href)) as Partial<ShardScript>;
	for (const name of ['contractFiles', 'loadShardMap', 'shardProblems', 'shardFiles'] as const) assert.equal(typeof m[name], 'function', `${plan} S2: contract-shards.ts exports no ${name}()`);
	return m as ShardScript;
};
const committedMap = async (s: ShardScript): Promise<ShardMap> => {
	assert.ok(existsSync(mapPath), `${plan} S1: .github/contract-shards.json does not exist`);
	return s.loadShardMap(mapPath);
};
const cli = (args: string[]): { code: number | null; out: string } => {
	const r = spawnSync(process.execPath, [scriptPath, ...args], { cwd: repoRoot, encoding: 'utf8', timeout: 2 * minute, killSignal: 'SIGKILL' });
	return { code: r.status, out: `${r.stdout}${r.stderr}` };
};
const posix = (p: string): string => p.split(sep).join('/');
const jestList = (args: string[]): string[] => {
	ensureInstalled('m4-ci1');
	const r = spawnSync(process.execPath, [join(repoRoot, 'node_modules', 'jest', 'bin', 'jest.js'), '-c', 'jest.contract.config.js', '--listTests', ...args], { cwd: repoRoot, encoding: 'utf8', timeout: 5 * minute, killSignal: 'SIGKILL' });
	assert.equal(r.status, 0, `jest --listTests exited ${r.status}: ${r.stderr.slice(-1000)}`);
	return r.stdout.split('\n').map(l => l.trim()).filter(l => l.endsWith('.test.ts')).map(l => posix(relative(repoRoot, l))).sort();
};

const temps: string[] = [];
after(() => temps.forEach(d => rmSync(d, { recursive: true, force: true })));

const files = ['tests/contract/a1/one.test.ts', 'tests/contract/a1/two.test.ts', 'tests/contract/b2/three.test.ts', 'tests/contract/b2/deep/four.test.ts'];
const map = (shards: Shard[]): ShardMap => ({ shards });

describe('M4-CI1 the contract shard check (S1, S2)', () => {
	it('CS-00 contract-shards.ts exists and exports contractFiles, loadShardMap, shardProblems and shardFiles', async () => {
		await load();
	});

	it('CS-01 shardProblems: a covering disjoint map passes; each fault gives exactly its message', async () => {
		const { shardProblems, shardFiles } = await load();
		const good = map([{ name: 'a', paths: ['tests/contract/a1/'] }, { name: 'b', paths: ['tests/contract/b2/'] }]);
		assert.deepEqual(shardProblems(files, good), [], 'positive control');
		assert.deepEqual(shardFiles(files, good, 'b'), ['tests/contract/b2/deep/four.test.ts', 'tests/contract/b2/three.test.ts']);
		const cases: [string, ShardMap, string[]][] = [
			['no shard', map([{ name: 'a', paths: ['tests/contract/a1/'] }, { name: 'b', paths: ['tests/contract/b2/three.test.ts'] }]), ['in no shard: tests/contract/b2/deep/four.test.ts']],
			['two shards', map([{ name: 'a', paths: ['tests/contract/a1/', 'tests/contract/b2/three.test.ts'] }, { name: 'b', paths: ['tests/contract/b2/'] }]), ['in more than one shard (a, b): tests/contract/b2/three.test.ts']],
			['stale entry', map([{ name: 'a', paths: ['tests/contract/a1/', 'tests/contract/gone/'] }, { name: 'b', paths: ['tests/contract/b2/'] }]), ['entry matches no contract file: a: tests/contract/gone/']],
			['one shard', map([{ name: 'a', paths: ['tests/contract/a1/', 'tests/contract/b2/'] }]), ['fewer than two shards: 1']],
			['duplicate name', map([{ name: 'a', paths: ['tests/contract/a1/'] }, { name: 'a', paths: ['tests/contract/b2/'] }, { name: 'c', paths: ['tests/contract/b2/deep/four.test.ts'] }]),
				['duplicate shard name: a', 'in more than one shard (a, c): tests/contract/b2/deep/four.test.ts']],
			['empty shard', map([{ name: 'a', paths: ['tests/contract/a1/', 'tests/contract/b2/'] }, { name: 'b', paths: [] }]), ['shard has no files: b']],
			['invalid entry', map([{ name: 'a', paths: ['tests/contract/a1/'] }, { name: 'b', paths: ['tests/contract/b2', 'tests/contract/b2/'] }]),
				['invalid entry (a directory ending in / or a .test.ts file under tests/contract/): b: tests/contract/b2']],
		];
		for (const [what, m, want] of cases) assert.deepEqual([...shardProblems(files, m)].sort(), [...want].sort(), what);
	});

	it('CS-02 a directory entry covers its own directory only (m3-s6/ is not m3-s6c/)', async () => {
		const { shardProblems } = await load();
		const near = ['tests/contract/m3-s6/gateway.test.ts', 'tests/contract/m3-s6c/lan-only.test.ts'];
		assert.deepEqual(shardProblems(near, map([{ name: 'a', paths: ['tests/contract/m3-s6/'] }, { name: 'b', paths: ['tests/contract/m3-s6c/'] }])), []);
		assert.deepEqual(shardProblems(near, map([{ name: 'a', paths: ['tests/contract/m3-s6/'] }, { name: 'b', paths: ['tests/contract/m3-s6/gateway.test.ts'] }])),
			['in more than one shard (a, b): tests/contract/m3-s6/gateway.test.ts', 'in no shard: tests/contract/m3-s6c/lan-only.test.ts'].sort());
	});

	it('CS-03 contractFiles(repo) is exactly Jest\'s own contract set', { timeout: 6 * minute }, async () => {
		const { contractFiles } = await load();
		const ours = contractFiles(repoRoot);
		assert.ok(ours.length >= 40, `at least the 47 contract files of e2e 51681036958 (found ${ours.length})`);
		assert.deepEqual(ours, jestList([]));
	});

	it('CS-04 the committed shard map covers every contract file exactly once, with at least two shards', async () => {
		const s = await load();
		const m = await committedMap(s);
		assert.ok(m.shards.length >= 2, 'at least two shards');
		assert.deepEqual(s.shardProblems(s.contractFiles(repoRoot), m), []);
	});

	it('CS-05 NEG a contract file left out of the shard map fails the check, as data and through the CLI; control: the same tree without it exits 0', { timeout: 4 * minute }, async () => {
		const s = await load();
		const m = await committedMap(s);
		const left = 'tests/contract/zz-m4ci1-neg/left-out.test.ts';
		assert.deepEqual(s.shardProblems([...s.contractFiles(repoRoot), left], m), [`in no shard: ${left}`]);
		// A temporary tree: the committed map and an empty stand-in for every contract file (contractFiles reads names only).
		const root = mkdtempSync(join(tmpdir(), 'nst-m4ci1-'));
		temps.push(root);
		mkdirSync(join(root, '.github'), { recursive: true });
		cpSync(mapPath, join(root, '.github', 'contract-shards.json'));
		for (const f of s.contractFiles(repoRoot)) {
			mkdirSync(join(root, dirname(f)), { recursive: true });
			writeFileSync(join(root, f), '');
		}
		const control = cli(['check', '--root', root]);
		assert.equal(control.code, 0, `control: the check passes on the copied tree: ${control.out}`);
		mkdirSync(join(root, dirname(left)), { recursive: true });
		writeFileSync(join(root, left), '');
		const neg = cli(['check', '--root', root]);
		assert.equal(neg.code, 1, `NEG: the check fails: ${neg.out}`);
		assert.match(neg.out, /in no shard: tests\/contract\/zz-m4ci1-neg\/left-out\.test\.ts/);
	});

	it('CS-06 each shard\'s files are exactly what Jest runs for them; the shards are disjoint and cover the set', { timeout: 10 * minute }, async () => {
		const s = await load();
		const m = await committedMap(s);
		const all = s.contractFiles(repoRoot);
		const seen = new Map<string, string>();
		for (const shard of m.shards) {
			const printed = cli(['files', shard.name]);
			assert.equal(printed.code, 0, `files ${shard.name}: ${printed.out}`);
			const listed = printed.out.split('\n').map(l => l.trim()).filter(Boolean).sort();
			assert.deepEqual(listed, s.shardFiles(all, m, shard.name), `files ${shard.name} prints shardFiles()`);
			assert.deepEqual(jestList(['--runTestsByPath', ...listed]), listed, `Jest runs exactly shard ${shard.name}'s files`);
			for (const f of listed) {
				assert.equal(seen.get(f), undefined, `${f} is in ${seen.get(f) ?? ''} and ${shard.name}`);
				seen.set(f, shard.name);
			}
		}
		assert.deepEqual([...seen.keys()].sort(), all);
		const unknown = cli(['files', 'nst-no-such-shard']);
		assert.equal(unknown.code, 1, 'an unknown shard name is an error, never an empty list');
	});
});

const sharded = (o: { shards?: string; runners?: string; check?: string; contractRun?: string; timeout?: number; artifact?: string; e2eIf?: string; e2eJob?: boolean } = {}): string => `on: push
jobs:
  contract:
    strategy:
      matrix:
        runner: ${o.runners ?? '[ubuntu-26.04, ubuntu-26.04-arm]'}
        shard: ${o.shards ?? '[a, b]'}
    runs-on: \${{ matrix.runner }}
    steps:
${o.check ?? '      - id: contract-shards\n        run: node .github/scripts/contract-shards.ts check\n'}      - id: contract
        timeout-minutes: ${o.timeout ?? 60}
        run: ${o.contractRun ?? 'corepack yarn test:contract --verbose --runTestsByPath $(node .github/scripts/contract-shards.ts files "${{ matrix.shard }}")'}
      - uses: actions/upload-artifact@0000000000000000000000000000000000000000
        with:
          name: ${o.artifact ?? 'test-results-contract-${{ matrix.runner }}-${{ matrix.shard }}'}
${o.e2eIf !== undefined ? `      - id: e2e\n        if: ${o.e2eIf}\n        run: corepack yarn playwright test\n` : ''}${o.e2eJob === false ? '' : `  test:
    strategy:
      matrix:
        runner: [ubuntu-26.04, ubuntu-26.04-arm]
    runs-on: \${{ matrix.runner }}
    steps:
      - id: e2e
        run: corepack yarn playwright test
`}`;

describe('M4-CI1 the workflow rules W1–W7 (inline workflows, then e2e.yml)', () => {
	it('CS-07 a compliant sharded workflow passes; each NEG is flagged with its rule', () => {
		const names = ['a', 'b'];
		assert.deepEqual(shardWorkflowFindings(sharded(), names), [], 'positive control: a separate E2E job');
		assert.deepEqual(shardWorkflowFindings(sharded({ e2eJob: false, e2eIf: "${{ !cancelled() && matrix.shard == 'a' }}" }), names), [], 'positive control: E2E pinned to one shard');
		const negs: [string, string, RegExp][] = [
			['W1 shard names differ', sharded({ shards: '[a]' }), /^W1: .*matrix\.shard/],
			['W1 one runner', sharded({ runners: '[ubuntu-26.04]' }), /^W1: .*matrix\.runner/],
			['W2 whole layer', sharded({ contractRun: 'corepack yarn test:contract --verbose' }), /^W2: .*contract-shards\.ts files/],
			['W2 regex patterns', sharded({ contractRun: 'corepack yarn test:contract $(node .github/scripts/contract-shards.ts files "${{ matrix.shard }}")' }), /^W2: .*--runTestsByPath/],
			['W3 no check', sharded({ check: '' }), /^W3: .*no `contract-shards\.ts check`/],
			['W3 masked check', sharded({ check: '      - id: contract-shards\n        continue-on-error: true\n        run: node .github/scripts/contract-shards.ts check\n' }), /^W3: .*continue-on-error/],
			['W3 skippable check', sharded({ check: "      - id: contract-shards\n        if: ${{ github.event_name == 'schedule' }}\n        run: node .github/scripts/contract-shards.ts check\n" }), /^W3: .*if:/],
			['W3 exit status masked', sharded({ check: '      - id: contract-shards\n        run: node .github/scripts/contract-shards.ts check || true\n' }), /^W3: .*masks/],
			['W4 E2E in every shard', sharded({ e2eJob: false, e2eIf: '${{ !cancelled() }}' }), /^W4: .*runs in every shard/],
			['W5 artifact name', sharded({ artifact: 'test-results-e2e-${{ matrix.runner }}' }), /^W5: /],
			['W6 step limit', sharded({ timeout: 120 }), /^W6: .*above 80/],
		];
		for (const [what, yamlText, rule] of negs) {
			const found = shardWorkflowFindings(yamlText, names);
			assert.ok(found.some(f => rule.test(f)), `${what}: expected a finding matching ${String(rule)}, got ${JSON.stringify(found)}`);
		}
		const unsharded = 'on: push\njobs:\n  test:\n    strategy:\n      matrix:\n        runner: [ubuntu-26.04, ubuntu-26.04-arm]\n    steps:\n      - id: contract\n        timeout-minutes: 120\n        run: corepack yarn test:contract --verbose\n      - id: e2e\n        run: corepack yarn playwright test\n';
		assert.ok(shardWorkflowFindings(unsharded, names).some(f => /^W7: /.test(f)), 'W7: today\'s unsharded layout is flagged');
	});

	it('CS-08 .github/workflows/e2e.yml runs the committed shards on both runners under the W rules', async () => {
		const s = await load();
		const m = await committedMap(s);
		const text = readFileSync(join(repoRoot, '.github', 'workflows', 'e2e.yml'), 'utf8');
		assert.deepEqual(shardWorkflowFindings(text, m.shards.map(x => x.name)), []);
	});
});
