// M4-CI1 (docs/backlog/M4.md §M4-CI1; ADR-0007 A7; docs/test-plans/M4-CI1.md): the contract layer runs as shards whose file sets
// are disjoint and together cover every contract file; a check fails the workflow when a file is in no shard or in two; E2E has its
// own job; one aggregating job reads every result artifact and fails when one is missing.
// The seams (the plan's §Seams) are the ci-cd-specialist's to build:
//   S1 the shard map .github/contract-shards.json: { "runners": [...], "shards": [{ "name", "paths" }] }
//   S2 .github/scripts/contract-shards.ts: contractFiles, loadShardMap, shardProblems, shardFiles, expectedArtifacts, resultProblems,
//      and the CLI `check`, `files <name>`, `results --dir <dir>` (each with [--root <dir>])
//   W1–W9 the workflow rules (tests/acceptance/support/contractShards.mts), applied to .github/workflows/e2e.yml
// Rows:
//   CS-00 the script exists and exports the S2 functions.
//   CS-01 shardProblems on inline maps: positive control []; NEG a file in no shard, in two shards, a stale entry, one shard only, a
//         duplicate name, an empty shard, an invalid entry; each gives exactly its message.
//   CS-02 a directory entry covers its own directory only: `tests/contract/m3-s6/` does not cover `tests/contract/m3-s6c/…`.
//   CS-03 contractFiles(repo) equals Jest's own contract set (`jest -c jest.contract.config.js --listTests`).
//   CS-04 the committed map has no problems against the real set, with at least two shards, and runs on both test runners.
//   CS-05 NEG (M4-CI1-AC1): a fixture contract file left out of the committed map fails the check: as data (exactly one problem,
//         naming it) and through the CLI on a temporary tree (control: the same tree without it exits 0).
//   CS-06 each shard's files, as `files <name>` prints them, are exactly what Jest runs for them (`--listTests --runTestsByPath`);
//         the shards are pairwise disjoint and their union is the whole set.
//   CS-07 the W rules on inline workflows: a compliant A7 layout passes (also with the bundle-skipped early exit); each NEG is
//         flagged with its rule (VERIFY added W8's early-exit NEGs).
//   CS-08 the W rules hold for .github/workflows/e2e.yml with the committed shard names.
//   CS-09 expectedArtifacts and resultProblems on inline maps and temporary download trees: control []; NEG a missing shard
//         artifact, a missing E2E artifact, an artifact without its result file, an empty Jest result, an unexpected artifact.
//   CS-10 NEG through the CLI with the committed map: `results --dir` exits 0 on a complete download tree, 1 naming the missing one.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, sep } from 'node:path';
import { after, describe, it } from 'node:test';
import { pathToFileURL } from 'node:url';
import { parse, stringify } from 'yaml';
import { e2eJobId, runners, shardWorkflowFindings } from '../support/contractShards.mts';
import { testRunners } from '../support/dns2Guards.mts';
import { ensureInstalled, repoRoot } from '../support/repo.mts';
import { validDns2Fixture } from '../support/runnerEvidenceCases.mts';

const plan = 'docs/test-plans/M4-CI1.md §Seams';
const minute = 60_000;
const scriptPath = join(repoRoot, '.github', 'scripts', 'contract-shards.ts');
const mapPath = join(repoRoot, '.github', 'contract-shards.json');

interface Shard { name: string; paths: string[] }
interface ShardMap { runners: string[]; shards: Shard[] }
interface ShardScript {
	contractFiles: (root: string) => string[];
	loadShardMap: (file: string) => ShardMap;
	shardProblems: (files: string[], map: ShardMap) => string[];
	shardFiles: (files: string[], map: ShardMap, name: string) => string[];
	expectedArtifacts: (map: ShardMap) => string[];
	resultProblems: (dir: string, map: ShardMap) => string[];
}
const exported = ['contractFiles', 'loadShardMap', 'shardProblems', 'shardFiles', 'expectedArtifacts', 'resultProblems'] as const;

// Loaded inside each test, so a missing module fails each row with the seam's name.
const load = async (): Promise<ShardScript> => {
	assert.ok(existsSync(scriptPath), `${plan} S2: .github/scripts/contract-shards.ts does not exist`);
	const m = (await import(pathToFileURL(scriptPath).href)) as Partial<ShardScript>;
	for (const name of exported) assert.equal(typeof m[name], 'function', `${plan} S2: contract-shards.ts exports no ${name}()`);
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
const tempDir = (): string => {
	const d = mkdtempSync(join(tmpdir(), 'nst-m4ci1-'));
	temps.push(d);
	return d;
};
const put = (root: string, rel: string, content: string): void => {
	mkdirSync(join(root, dirname(rel)), { recursive: true });
	writeFileSync(join(root, rel), content);
};

const files = ['tests/contract/a1/one.test.ts', 'tests/contract/a1/two.test.ts', 'tests/contract/b2/three.test.ts', 'tests/contract/b2/deep/four.test.ts'];
const map = (shards: Shard[]): ShardMap => ({ runners, shards });

describe('M4-CI1 the contract shard check (S1, S2)', () => {
	it('CS-00 contract-shards.ts exists and exports contractFiles, loadShardMap, shardProblems, shardFiles, expectedArtifacts and resultProblems', async () => {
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
		assert.deepEqual([...shardProblems(near, map([{ name: 'a', paths: ['tests/contract/m3-s6/'] }, { name: 'b', paths: ['tests/contract/m3-s6/gateway.test.ts'] }]))].sort(),
			['in more than one shard (a, b): tests/contract/m3-s6/gateway.test.ts', 'in no shard: tests/contract/m3-s6c/lan-only.test.ts'].sort());
	});

	it('CS-03 contractFiles(repo) is exactly Jest\'s own contract set', { timeout: 6 * minute }, async () => {
		const { contractFiles } = await load();
		const ours = contractFiles(repoRoot);
		assert.ok(ours.length >= 40, `at least the 47 contract files of e2e 51681036958 (found ${ours.length})`);
		assert.deepEqual(ours, jestList([]));
	});

	it('CS-04 the committed shard map covers every contract file exactly once, with at least two shards, on both test runners', async () => {
		const s = await load();
		const m = await committedMap(s);
		assert.ok(m.shards.length >= 2, 'at least two shards');
		assert.deepEqual(s.shardProblems(s.contractFiles(repoRoot), m), []);
		assert.deepEqual(m.runners, runners, 'runners: the ADR-0012 test runners, in order');
		assert.deepEqual(runners, testRunners, 'the same runners DNS-2 g2 requires of job test');
	});

	it('CS-05 NEG a contract file left out of the shard map fails the check, as data and through the CLI; control: the same tree without it exits 0', { timeout: 4 * minute }, async () => {
		const s = await load();
		const m = await committedMap(s);
		const left = 'tests/contract/zz-m4ci1-neg/left-out.test.ts';
		assert.deepEqual(s.shardProblems([...s.contractFiles(repoRoot), left], m), [`in no shard: ${left}`]);
		// A temporary tree: the committed map and an empty stand-in for every contract file (contractFiles reads names only).
		const root = tempDir();
		mkdirSync(join(root, '.github'), { recursive: true });
		cpSync(mapPath, join(root, '.github', 'contract-shards.json'));
		for (const f of s.contractFiles(repoRoot)) put(root, f, '');
		const control = cli(['check', '--root', root]);
		assert.equal(control.code, 0, `control: the check passes on the copied tree: ${control.out}`);
		put(root, left, '');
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

// ---- inline A7 workflows for CS-07, built as objects. The DNS-2 steps come from the committed DNS-2 valid fixture. ----
type Obj = Record<string, unknown>;
const dnsSteps = ((parse(readFileSync(validDns2Fixture, 'utf8')) as { jobs: { test: { steps: Obj[] } } }).jobs.test.steps);
const dns = (id: string): Obj => {
	const step = dnsSteps.find(s => s.id === id);
	assert.ok(step, `the DNS-2 valid fixture has the step ${id}`);
	return step;
};
const both = ['ubuntu-26.04', 'ubuntu-26.04-arm'];
const check = (): Obj => ({ id: 'contract-shards', run: 'node .github/scripts/contract-shards.ts check' });
// W10 (C-C1, M5-S4): the list in a variable, checked non-empty, then given to Jest.
const shardList = 'files=$(node .github/scripts/contract-shards.ts files "${{ matrix.shard }}")';
const shardGuard = '[ -n "$files" ] || { echo "shard ${{ matrix.shard }} has no files"; exit 1; }';
const contractRun = (jest = 'corepack yarn test:contract --verbose --runTestsByPath $files', guard: string | null = shardGuard): string => [shardList, ...(guard === null ? [] : [guard]), jest].join('\n');
const contractStep = (): Obj => ({ id: 'contract', 'timeout-minutes': 90, run: contractRun() });
const upload = (name: string): Obj => ({ uses: 'actions/upload-artifact@0000000000000000000000000000000000000000', if: "always() && steps.gate.outcome == 'success'", with: { name, path: 'test-results/' } });
const shardJob = (steps?: Obj[]): Obj => ({
	strategy: { matrix: { runner: both, shard: ['a', 'b'] } },
	'runs-on': '${{ matrix.runner }}',
	steps: steps ?? [dns('podman'), dns('runner-dns-evidence'), check(), contractStep(), dns('gate'), dns('dns-timeline'), dns('aardvark-journal'), upload('test-results-contract-${{ matrix.shard }}-${{ matrix.runner }}')],
});
const e2eJob = (steps?: Obj[]): Obj => ({
	strategy: { matrix: { runner: both } },
	'runs-on': '${{ matrix.runner }}',
	steps: steps ?? [dns('podman'), dns('runner-dns-evidence'), { id: 'e2e', run: 'corepack yarn playwright test' }, dns('gate'), dns('dns-timeline'), dns('aardvark-journal'), upload('test-results-e2e-${{ matrix.runner }}')],
});
const download = (extra: Obj = {}): Obj => ({ uses: 'actions/download-artifact@0000000000000000000000000000000000000000', with: { path: 'results', ...extra } });
const results = (run = 'node .github/scripts/contract-shards.ts results --dir results'): Obj => ({ id: 'results', run });
const summary = (): Obj => ({ run: 'node .github/scripts/e2e-summary.ts "Contract and E2E" --dir results >> "$GITHUB_STEP_SUMMARY"' });
const aggJob = (o: { needs?: string[]; if?: string | null; steps?: Obj[]; strategy?: boolean } = {}): Obj => ({
	needs: o.needs ?? ['contract', 'test'],
	...(o.if === null ? {} : { if: o.if ?? '${{ !cancelled() }}' }),
	...(o.strategy ? { strategy: { matrix: { runner: both } } } : {}),
	'runs-on': 'ubuntu-24.04',
	steps: o.steps ?? [download(), results(), summary()],
});
const wf = (jobs: Obj): string => stringify({ on: 'push', jobs });
const layout = (o: { contract?: Obj; test?: Obj; results?: Obj | null } = {}): string => wf({
	contract: o.contract ?? shardJob(),
	test: o.test ?? e2eJob(),
	...(o.results === null ? {} : { results: o.results ?? aggJob() }),
});
const replaceStep = (steps: Obj[], id: string, by: Obj | null): Obj[] => steps.flatMap(s => (s.id === id ? (by ? [by] : []) : [s]));
const defaultShardSteps = (): Obj[] => shardJob().steps as Obj[];
const defaultE2eSteps = (): Obj[] => e2eJob().steps as Obj[];

describe('M4-CI1 the workflow rules W1–W9 (inline workflows, then e2e.yml)', () => {
	it('CS-07 a compliant A7 layout passes; each NEG is flagged with its rule', () => {
		const names = ['a', 'b'];
		assert.equal(e2eJobId, 'test');
		assert.deepEqual(shardWorkflowFindings(layout(), names), [], 'positive control: shard jobs, the E2E job `test`, one aggregating job');
		assert.deepEqual(shardWorkflowFindings(layout({ results: aggJob({ steps: [download({ pattern: 'test-results-*' }), results('node .github/scripts/contract-shards.ts results --dir "results"'), summary()] }) }), names), [], 'positive control: a pattern download and a quoted --dir');
		const skipped = { id: 'results', env: { BUNDLE_RESULT: '${{ needs.bundle.result }}' }, run: 'if [ "$BUNDLE_RESULT" = skipped ]; then echo "The bundle job was skipped."; exit 0; fi\nnode .github/scripts/contract-shards.ts results --dir results' };
		assert.deepEqual(shardWorkflowFindings(layout({ results: aggJob({ steps: [download(), skipped, summary()] }) }), names), [], 'positive control: the bundle-skipped early exit (M4-CI1 VERIFY)');
		const ifGuard = 'if [ -z "$files" ]; then\n  echo "no files"\n  exit 1\nfi';
		assert.deepEqual(shardWorkflowFindings(layout({ contract: shardJob(replaceStep(defaultShardSteps(), 'contract', { ...contractStep(), run: contractRun(undefined, ifGuard) })) }), names), [], 'positive control: W10 with an if/-z guard');
		const e2eInShard = [...defaultShardSteps().slice(0, 4), { id: 'e2e', if: "${{ !cancelled() && matrix.shard == 'a' }}", run: 'corepack yarn playwright test' }, ...defaultShardSteps().slice(4)];
		const negs: [string, string, RegExp][] = [
			['W1 shard names differ', layout({ contract: { ...shardJob(), strategy: { matrix: { runner: both, shard: ['a'] } } } }), /^W1: .*matrix\.shard/],
			['W1 one runner', layout({ contract: { ...shardJob(), strategy: { matrix: { runner: ['ubuntu-26.04'], shard: ['a', 'b'] } } } }), /^W1: .*matrix\.runner/],
			['W1 an extra matrix key', layout({ contract: { ...shardJob(), strategy: { matrix: { runner: both, shard: ['a', 'b'], node: [24] } } } }), /^W1: .*more than runner and shard/],
			['W2 whole layer', layout({ contract: shardJob(replaceStep(defaultShardSteps(), 'contract', { id: 'contract', 'timeout-minutes': 90, run: 'corepack yarn test:contract --verbose' })) }), /^W2: .*contract-shards\.ts files/],
			['W2 regex patterns', layout({ contract: shardJob(replaceStep(defaultShardSteps(), 'contract', { id: 'contract', 'timeout-minutes': 90, run: 'corepack yarn test:contract $(node .github/scripts/contract-shards.ts files "${{ matrix.shard }}")' })) }), /^W2: .*--runTestsByPath/],
			['W3 no check', layout({ contract: shardJob(replaceStep(defaultShardSteps(), 'contract-shards', null)) }), /^W3: .*no `contract-shards\.ts check`/],
			['W3 masked check', layout({ contract: shardJob(replaceStep(defaultShardSteps(), 'contract-shards', { ...check(), 'continue-on-error': true })) }), /^W3: .*continue-on-error/],
			['W3 skippable check', layout({ contract: shardJob(replaceStep(defaultShardSteps(), 'contract-shards', { ...check(), if: "${{ github.event_name == 'schedule' }}" })) }), /^W3: .*if:/],
			['W3 exit status masked', layout({ contract: shardJob(replaceStep(defaultShardSteps(), 'contract-shards', { ...check(), run: 'node .github/scripts/contract-shards.ts check || true' })) }), /^W3: .*masks/],
			['W4 E2E pinned inside a shard job (A7 §1)', layout({ contract: shardJob(e2eInShard), test: { ...e2eJob(), steps: replaceStep(defaultE2eSteps(), 'e2e', { id: 'e2e-other', run: 'true' }) } }), /^W4: .*inside the shard job/],
			['W4 no E2E job', layout({ test: e2eJob(replaceStep(defaultE2eSteps(), 'e2e', null)) }), /^W4: (0 steps|job test does not)/],
			['W4 E2E job with a shard dimension', layout({ test: { ...e2eJob(), strategy: { matrix: { runner: both, shard: ['a'] } } } }), /^W4: job test: the matrix must be runner only/],
			['W4 contract layer in the E2E job', layout({ test: e2eJob([...defaultE2eSteps().slice(0, 2), contractStep(), ...defaultE2eSteps().slice(2)]) }), /^W4: job test also runs the contract layer/],
			['W5 shard artifact name', layout({ contract: shardJob(defaultShardSteps().map(s => (s.uses ? upload('test-results-e2e-${{ matrix.runner }}') : s))) }), /^W5: job contract /],
			['W5 E2E artifact name', layout({ test: e2eJob(defaultE2eSteps().map(s => (s.uses ? upload('results-${{ matrix.runner }}') : s))) }), /^W5: job test /],
			['W6 step limit above 90', layout({ contract: shardJob(replaceStep(defaultShardSteps(), 'contract', { ...contractStep(), 'timeout-minutes': 120 })) }), /^W6: .*120/],
			['W10 the list inline in the Jest command (the pre-C-C1 form)', layout({ contract: shardJob(replaceStep(defaultShardSteps(), 'contract', { ...contractStep(), run: 'corepack yarn test:contract --verbose --runTestsByPath $(node .github/scripts/contract-shards.ts files "${{ matrix.shard }}")' })) }), /^W10: .*inline/],
			['W10 no emptiness check', layout({ contract: shardJob(replaceStep(defaultShardSteps(), 'contract', { ...contractStep(), run: contractRun(undefined, null) })) }), /^W10: .*non-empty/],
			['W10 a check that does not stop the step', layout({ contract: shardJob(replaceStep(defaultShardSteps(), 'contract', { ...contractStep(), run: contractRun(undefined, '[ -n "$files" ] || echo "no files"') })) }), /^W10: .*non-empty/],
			['W10 Jest is not given the variable', layout({ contract: shardJob(replaceStep(defaultShardSteps(), 'contract', { ...contractStep(), run: contractRun('corepack yarn test:contract --verbose --runTestsByPath tests/contract') })) }), /^W10: .*to --runTestsByPath/],
			['W6 no step limit', layout({ contract: shardJob(replaceStep(defaultShardSteps(), 'contract', { id: 'contract', run: contractStep().run })) }), /^W6: .*undefined/],
			['W7 an unsharded contract job', wf({ contract: shardJob(), whole: { 'runs-on': 'ubuntu-26.04', steps: [{ id: 'contract-all', 'timeout-minutes': 90, run: 'corepack yarn test:contract' }] }, test: e2eJob(), results: aggJob({ needs: ['contract', 'test', 'whole'] }) }), /^W7: /],
			['W8 no aggregating job', layout({ results: null }), /^W8: 0 jobs/],
			['W8 needs misses the E2E job', layout({ results: aggJob({ needs: ['contract'] }) }), /^W8: job results does not need: test/],
			['W8 needs misses the shard job', layout({ results: aggJob({ needs: ['test'] }) }), /^W8: job results does not need: contract/],
			['W8 default if: (skipped when a shard failed)', layout({ results: aggJob({ if: null }) }), /^W8: job results has if: undefined/],
			['W8 if: success()', layout({ results: aggJob({ if: '${{ success() }}' }) }), /^W8: job results has if:/],
			['W8 a matrix aggregate', layout({ results: aggJob({ strategy: true }) }), /^W8: job results has a strategy/],
			['W8 no download', layout({ results: aggJob({ steps: [results(), summary()] }) }), /^W8: .*no actions\/download-artifact/],
			['W8 download path differs', layout({ results: aggJob({ steps: [download({ path: 'elsewhere' }), results(), summary()] }) }), /^W8: .*no actions\/download-artifact/],
			['W8 one artifact only', layout({ results: aggJob({ steps: [download({ name: 'test-results-e2e-ubuntu-26.04' }), results(), summary()] }) }), /^W8: .*must download every result artifact/],
			['W8 merged download', layout({ results: aggJob({ steps: [download({ 'merge-multiple': true }), results(), summary()] }) }), /^W8: .*merge-multiple/],
			['W8 no --dir', layout({ results: aggJob({ steps: [download(), results('node .github/scripts/contract-shards.ts results'), summary()] }) }), /^W8: .*no --dir/],
			['W8 masked results', layout({ results: aggJob({ steps: [download(), results('node .github/scripts/contract-shards.ts results --dir results || true'), summary()] }) }), /^W8: .*masks/],
			['W8 continue-on-error results', layout({ results: aggJob({ steps: [download(), { ...results(), 'continue-on-error': true }, summary()] }) }), /^W8: .*continue-on-error/],
			['W8 conditional results', layout({ results: aggJob({ steps: [download(), { ...results(), if: "${{ github.ref == 'refs/heads/main' }}" }, summary()] }) }), /^W8: .*conditional if:/],
			['W8 an unconditional early exit', layout({ results: aggJob({ steps: [download(), results('exit 0\nnode .github/scripts/contract-shards.ts results --dir results'), summary()] }) }), /^W8: .*can exit before the check: exit 0/],
			['W8 an early exit on another condition', layout({ results: aggJob({ steps: [download(), { ...skipped, env: { BUNDLE_RESULT: '${{ needs.shard.result }}' } }, summary()] }) }), /^W8: .*can exit before the check/],
			['W8 an early exit on another value', layout({ results: aggJob({ steps: [download(), { ...skipped, run: String(skipped.run).replace('= skipped', '= failure') }, summary()] }) }), /^W8: .*can exit before the check/],
			['W8 no summary', layout({ results: aggJob({ steps: [download(), results()] }) }), /^W8: .*no summary/],
			['W8 the aggregate uploads', layout({ results: aggJob({ steps: [download(), results(), summary(), upload('test-results-all')] }) }), /^W8: .*uploads an artifact/],
			['W9 a shard job without the DNS-2 evidence', layout({ contract: shardJob(replaceStep(defaultShardSteps(), 'runner-dns-evidence', null)) }), /^W9: job contract: \[step-count\] .*runner-dns-evidence/],
			['W9 a shard job without the DNS timeline', layout({ contract: shardJob(replaceStep(defaultShardSteps(), 'dns-timeline', null)) }), /^W9: job contract: \[step-count\] .*dns-timeline/],
			['W9 evidence after the contract step', layout({ contract: shardJob([dns('podman'), check(), contractStep(), dns('runner-dns-evidence'), dns('gate'), dns('dns-timeline'), dns('aardvark-journal'), upload('test-results-contract-${{ matrix.shard }}-${{ matrix.runner }}')]) }), /^W9: job contract: \[step-order\]/],
		];
		for (const [what, yamlText, rule] of negs) {
			const found = shardWorkflowFindings(yamlText, names);
			assert.ok(found.some(f => rule.test(f)), `${what}: expected a finding matching ${String(rule)}, got ${JSON.stringify(found)}`);
		}
		const unsharded = 'on: push\njobs:\n  test:\n    strategy:\n      matrix:\n        runner: [ubuntu-26.04, ubuntu-26.04-arm]\n    steps:\n      - id: contract\n        timeout-minutes: 120\n        run: corepack yarn test:contract --verbose\n      - id: e2e\n        run: corepack yarn playwright test\n';
		const found = shardWorkflowFindings(unsharded, names);
		for (const rule of [/^W1: no job/, /^W4: job test also runs/, /^W7: /, /^W8: 0 jobs/]) assert.ok(found.some(f => rule.test(f)), `today's unsharded layout: ${String(rule)} in ${JSON.stringify(found)}`);
	});

	it('CS-08 .github/workflows/e2e.yml runs the committed shards on both runners under the W rules', async () => {
		const s = await load();
		const m = await committedMap(s);
		const text = readFileSync(join(repoRoot, '.github', 'workflows', 'e2e.yml'), 'utf8');
		assert.deepEqual(shardWorkflowFindings(text, m.shards.map(x => x.name)), []);
	});
});

// A download tree as actions/download-artifact writes it without a name: one directory per artifact. Each artifact keeps the
// upload's least common ancestor, so the result file is found by its path suffix (contract/jest-results.json, e2e/junit.xml).
const jestResult = JSON.stringify({ numTotalTests: 3, numFailedTests: 0, success: true, testResults: [] });
const junit = '<?xml version="1.0"?>\n<testsuites tests="2"><testsuite name="x" tests="2"></testsuite></testsuites>\n';
const downloadTree = (names: string[], skip: string[] = []): string => {
	const dir = tempDir();
	for (const n of names.filter(x => !skip.includes(x))) {
		if (n.startsWith('test-results-contract-')) put(dir, `${n}/contract/jest-results.json`, jestResult);
		else put(dir, `${n}/test-results/e2e/junit.xml`, junit);
	}
	put(dir, 'web-bundle/SHA256SUMS', '');
	return dir;
};

describe('M4-CI1 the aggregating job\'s result check (S2 results, A7 §1)', () => {
	it('CS-09 expectedArtifacts names every shard × runner and E2E × runner; resultProblems: a complete tree passes, each fault gives its message', async () => {
		const { expectedArtifacts, resultProblems } = await load();
		const m = map([{ name: 'a', paths: ['tests/contract/a1/'] }, { name: 'b', paths: ['tests/contract/b2/'] }]);
		const names = [
			'test-results-contract-a-ubuntu-26.04', 'test-results-contract-a-ubuntu-26.04-arm', 'test-results-contract-b-ubuntu-26.04', 'test-results-contract-b-ubuntu-26.04-arm',
			'test-results-e2e-ubuntu-26.04', 'test-results-e2e-ubuntu-26.04-arm',
		];
		assert.deepEqual([...expectedArtifacts(m)].sort(), names.sort());
		assert.deepEqual(resultProblems(downloadTree(names), m), [], 'positive control (a web-bundle artifact beside them is ignored)');
		const flat = downloadTree(names.filter(n => n !== 'test-results-contract-a-ubuntu-26.04'));
		put(flat, 'test-results-contract-a-ubuntu-26.04/test-results/contract/jest-results.json', jestResult);
		assert.deepEqual(resultProblems(flat, m), [], 'positive control: the result file under a deeper common ancestor');

		assert.deepEqual(resultProblems(downloadTree(names, ['test-results-contract-b-ubuntu-26.04-arm']), m), ['missing result artifact: test-results-contract-b-ubuntu-26.04-arm'], 'NEG a shard that never uploaded');
		assert.deepEqual(resultProblems(downloadTree(names, ['test-results-e2e-ubuntu-26.04']), m), ['missing result artifact: test-results-e2e-ubuntu-26.04'], 'NEG an E2E job that never uploaded');

		const noResult = downloadTree(names, ['test-results-contract-a-ubuntu-26.04-arm']);
		put(noResult, 'test-results-contract-a-ubuntu-26.04-arm/contract/stack.log', 'a shard that crashed before Jest wrote its result');
		assert.deepEqual(resultProblems(noResult, m), ['no contract/jest-results.json with at least one test in artifact: test-results-contract-a-ubuntu-26.04-arm'], 'NEG an artifact without its Jest result');

		const empty = downloadTree(names, ['test-results-contract-a-ubuntu-26.04']);
		put(empty, 'test-results-contract-a-ubuntu-26.04/contract/jest-results.json', JSON.stringify({ numTotalTests: 0, testResults: [] }));
		assert.deepEqual(resultProblems(empty, m), ['no contract/jest-results.json with at least one test in artifact: test-results-contract-a-ubuntu-26.04'], 'NEG a Jest result with no test');

		const broken = downloadTree(names, ['test-results-contract-b-ubuntu-26.04']);
		put(broken, 'test-results-contract-b-ubuntu-26.04/contract/jest-results.json', '{"numTotalTests": 3, "testRes');
		assert.deepEqual(resultProblems(broken, m), ['no contract/jest-results.json with at least one test in artifact: test-results-contract-b-ubuntu-26.04'], 'NEG a truncated Jest result');

		const noJunit = downloadTree(names, ['test-results-e2e-ubuntu-26.04-arm']);
		put(noJunit, 'test-results-e2e-ubuntu-26.04-arm/test-results/e2e-firefox/junit.xml', junit);
		assert.deepEqual(resultProblems(noJunit, m), ['no e2e/junit.xml with a <testsuite> in artifact: test-results-e2e-ubuntu-26.04-arm'], 'NEG an E2E artifact with only the Firefox JUnit');

		const stale = downloadTree([...names, 'test-results-contract-c-ubuntu-26.04']);
		assert.deepEqual(resultProblems(stale, m), ['unexpected result artifact: test-results-contract-c-ubuntu-26.04'], 'NEG a result artifact of a shard not in the map');
	});

	it('CS-10 NEG through the CLI with the committed map: `results --dir` exits 0 on a complete tree and 1 naming the missing artifact', async () => {
		const s = await load();
		const m = await committedMap(s);
		const names = s.expectedArtifacts(m);
		assert.equal(names.length, (m.shards.length + 1) * m.runners.length, 'one artifact per shard and runner, plus one E2E artifact per runner');
		const complete = cli(['results', '--dir', downloadTree(names)]);
		assert.equal(complete.code, 0, `control: a complete download tree passes: ${complete.out}`);
		const gone = names.find(n => n.startsWith('test-results-contract-')) ?? '';
		const neg = cli(['results', '--dir', downloadTree(names, [gone])]);
		assert.equal(neg.code, 1, `NEG: a missing shard artifact fails the job: ${neg.out}`);
		assert.ok(neg.out.includes(`missing result artifact: ${gone}`), neg.out);
	});
});
