// M2-AC34: `corepack yarn workspace web-build dev-reoverlay <dist>` re-applies the overlay's CSS and regenerates source.html on an already
// overlaid dist, for development loops only (docs/backlog/M2.md §M2-S13, ADR-0010 F4):
//   - the real generator and template (the function `overlay` uses) with `git rev-parse HEAD`, and a development-build statement
//     (as notestead.dirty) unless the working tree is clean;
//   - a development marker in the dist that `package` refuses ("re-overlaid for development; run `build`"), clean tree or not;
//   - it refuses a dist `overlay` hasn't processed and leaves it unchanged;
//   - nothing on a release path invokes it (static check; the ci-cd-specialist confirms for the workflows).
// The X → Y cases run in a sandbox repository (tests/acceptance/support/sourceOfferChecks.mts) whose HEAD and clean/dirty state the test
// sets; the literal `corepack yarn workspace web-build dev-reoverlay` runs in this checkout (S13-D05, S13-D04).
// Test plan: docs/test-plans/M2-S13.md.
import assert from 'node:assert/strict';
import { cpSync, existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { basename, join, relative } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { assertExitNonZero, assertExitZero, describeRun, gitStatus, makeTempDir, readPin, removeDir, repoRoot } from '../support/repo.mts';
import type { Pin, RunResult } from '../support/repo.mts';
import {
	commitCssChange, contract, createSandbox, describeFindings, dispatchedReoverlay, exportedNames, ourCommitLinks, releasePathFindings,
	sandboxFileAt, sandboxHead, sandboxStatus, sandboxWebBuild, statesDevBuild, story, writePlanted,
} from '../support/sourceOfferChecks.mts';
import type { Sandbox } from '../support/sourceOfferChecks.mts';
import { artifactName, attempt, headCommit, materialize, readTree, requireWorkspaceScript, settled } from '../support/webBundle.mts';
import type { Attempt, Tree } from '../support/webBundle.mts';
import { overlaidServable, servableInputTree, upstreamArgs, webBuild } from '../support/webImport.mts';

const cssPath = 'packages/web-build/overlay/notestead-overlay.css';
const marker = /re-overlaid for development/i;
const runBuildHint = /run `?build`?/i;

interface Fixture {
	sb: Sandbox;
	x: string;
	y: string;
	// F3 overlaid in the sandbox at X (before the CSS change).
	distX: string;
	treeX: Tree;
	// F3 overlaid in the sandbox at Y with a clean tree: what `overlay` itself writes at Y.
	refY: Tree;
}

const temps: string[] = [];
after(() => temps.forEach(removeDir));
const tempDir = (prefix: string): string => {
	const dir = makeTempDir(`m2s13-${prefix}`);
	temps.push(dir);
	return dir;
};

const copyOf = (dir: string, label: string): string => {
	const to = join(tempDir(label), 'dist');
	cpSync(dir, to, { recursive: true });
	return to;
};

// The files of `after` that differ from `before` (changed or added) and the ones removed.
const diffTrees = (before: Tree, after: Tree): { changed: string[]; added: string[]; removed: string[] } => ({
	changed: [...after.keys()].filter(p => before.has(p) && !before.get(p)?.equals(after.get(p) ?? Buffer.alloc(0))).sort(),
	added: [...after.keys()].filter(p => !before.has(p)).sort(),
	removed: [...before.keys()].filter(p => !after.has(p)).sort(),
});

const assertPackageRefusedForMarker = (r: RunResult, out: string, pin: Pin, why: string): void => {
	assertExitNonZero(r);
	assert.match(r.output, marker, `${why}: package must say the dist was re-overlaid for development. ${describeRun(r)}`);
	assert.match(r.output, runBuildHint, `${why}: package must tell the user to run \`build\`. ${describeRun(r)}`);
	const written = existsSync(out) ? readdirSync(out) : [];
	assert.ok(!written.includes(artifactName(pin)) && !written.includes('bundle-manifest.json'), `${why}: no artifact may be written, found ${JSON.stringify(written)}`);
};

describe('M2-AC34 dev-reoverlay: a dev-only re-overlay that never yields a release artifact', () => {
	let setup: Attempt<Fixture> | null = null;
	const pin = readPin();

	before(() => {
		setup = attempt(() => {
			const sb = createSandbox('m2s13-sandbox');
			temps.push(sb.root);
			const x = sandboxHead(sb);
			const distX = materialize('m2s13-dist-x', servableInputTree());
			temps.push(distX);
			assertExitZero(sandboxWebBuild(sb, 'S13-D00-overlay-at-X', 'overlay', [distX]));
			const y = commitCssChange(sb, 'y');
			assert.equal(sandboxStatus(sb), '', 'the sandbox is clean at Y');
			const dirY = materialize('m2s13-ref-y', servableInputTree());
			temps.push(dirY);
			assertExitZero(sandboxWebBuild(sb, 'S13-D00-overlay-at-Y', 'overlay', [dirY]));
			return { sb, x, y, distX, treeX: readTree(distX), refY: readTree(dirY) };
		});
	});
	const fixture = (): Fixture => settled(setup);

	it('S13-D00 harness: the sandbox dist at X names X and carries X\'s CSS; Y changed the CSS; overlay at Y names Y', () => {
		const { sb, x, y, treeX, refY } = fixture();
		assert.notEqual(x, y);
		for (const link of ourCommitLinks(treeX.get('source.html')?.toString('utf8') ?? '', pin)) assert.equal(link.ref, x, link.href);
		for (const link of ourCommitLinks(refY.get('source.html')?.toString('utf8') ?? '', pin)) assert.equal(link.ref, y, link.href);
		assert.ok(treeX.get('notestead-overlay.css')?.equals(sandboxFileAt(sb, x, cssPath)), 'the dist at X has X\'s CSS');
		assert.ok(!sandboxFileAt(sb, x, cssPath).equals(sandboxFileAt(sb, y, cssPath)), 'Y changed the CSS');
		assert.ok(!statesDevBuild(refY.get('source.html')?.toString('utf8') ?? ''), 'overlay at a clean Y states no development build');
	});

	it('S13-D01 (AC) clean tree, dist at X, HEAD = Y: source.html is overlay\'s at Y byte for byte, the CSS is Y\'s, verify passes', () => {
		const { sb, x, y, distX, treeX, refY } = fixture();
		const dist = copyOf(distX, 'd01');
		assertExitZero(sandboxWebBuild(sb, 'S13-D01-dev-reoverlay-clean', 'dev-reoverlay', [dist]));
		const after = readTree(dist);
		const html = after.get('source.html')?.toString('utf8') ?? '';
		const links = ourCommitLinks(html, pin);
		assert.ok(links.length > 0 && links.every(l => l.ref === y), `every link into our repo names Y (${y}): ${JSON.stringify(links)}`);
		assert.ok(!html.includes(x), 'source.html no longer names X');
		assert.ok(!statesDevBuild(html), 'a clean tree: no development-build statement');
		assert.equal(html, refY.get('source.html')?.toString('utf8'), 'source.html equals what `overlay` writes at Y (the same generator and template)');
		assert.ok(after.get('notestead-overlay.css')?.equals(sandboxFileAt(sb, y, cssPath)), `notestead-overlay.css equals ${cssPath} at Y byte for byte`);
		const { changed, removed } = diffTrees(treeX, after);
		assert.deepEqual(removed, [], 'dev-reoverlay removes nothing');
		assert.deepEqual(changed, ['notestead-overlay.css', 'source.html'], 'only the CSS and source.html change; every other file is byte-identical');
		assertExitZero(webBuild('S13-D01-verify', 'verify', [...upstreamArgs(), dist], {}, story));
	});

	it('S13-D02 (AC NEG) package refuses the re-overlaid dist of a clean tree with the marker message (positive control: overlay at Y packages)', () => {
		const { sb, distX, refY } = fixture();
		const control = materialize('m2s13-d02-control', refY);
		temps.push(control);
		const controlOut = join(tempDir('d02-control'), 'artifact');
		assertExitZero(sandboxWebBuild(sb, 'S13-D02-package-overlay-at-Y', 'package', [control, '--out', controlOut]));
		const dist = copyOf(distX, 'd02');
		assertExitZero(sandboxWebBuild(sb, 'S13-D02-dev-reoverlay-clean', 'dev-reoverlay', [dist]));
		assert.equal(sandboxStatus(sb), '', 'still clean');
		const out = join(tempDir('d02'), 'artifact');
		assertPackageRefusedForMarker(sandboxWebBuild(sb, 'S13-D02-package-reoverlaid', 'package', [dist, '--out', out]), out, pin, 'clean tree');
	});

	it('S13-D03 (AC NEG) dirty tree: source.html names Y and states a development build; package still refuses with the marker message', () => {
		const { sb, y, distX } = fixture();
		const scratch = join(sb.root, 'm2s13-uncommitted.txt');
		writeFileSync(scratch, 'an uncommitted change\n');
		try {
			assert.notEqual(sandboxStatus(sb), '', 'the sandbox is dirty');
			const reference = materialize('m2s13-d03-ref', servableInputTree());
			temps.push(reference);
			assertExitZero(sandboxWebBuild(sb, 'S13-D03-overlay-at-Y-dirty', 'overlay', [reference]));
			const dist = copyOf(distX, 'd03');
			assertExitZero(sandboxWebBuild(sb, 'S13-D03-dev-reoverlay-dirty', 'dev-reoverlay', [dist]));
			const html = readTree(dist).get('source.html')?.toString('utf8') ?? '';
			const links = ourCommitLinks(html, pin);
			assert.ok(links.length > 0 && links.every(l => l.ref === y), `every link names Y: ${JSON.stringify(links)}`);
			assert.ok(statesDevBuild(html), 'a dirty tree: source.html states a development build');
			assert.equal(html, readTree(reference).get('source.html')?.toString('utf8'), 'equals what `overlay` writes at Y on the same dirty tree');
			const out = join(tempDir('d03'), 'artifact');
			assertPackageRefusedForMarker(sandboxWebBuild(sb, 'S13-D03-package-reoverlaid', 'package', [dist, '--out', out]), out, pin, 'dirty tree');
		} finally {
			rmSync(scratch, { force: true });
		}
	});

	it('S13-D04 (AC NEG) `corepack yarn workspace web-build dev-reoverlay` refuses an un-overlaid dist and leaves it unchanged', () => {
		const dist = materialize('m2s13-d04-unoverlaid', servableInputTree());
		temps.push(dist);
		const before = readTree(dist);
		requireWorkspaceScript('dev-reoverlay', contract);
		const r = webBuild('S13-D04-dev-reoverlay-unoverlaid', 'dev-reoverlay', [dist], {}, story);
		assertExitNonZero(r);
		assert.ok(r.output.includes(dist), `the refusal names the dist. ${describeRun(r)}`);
		assert.match(r.output, /overlay/i, `the refusal says the dist was not overlaid. ${describeRun(r)}`);
		const after = readTree(dist);
		assert.deepEqual(diffTrees(before, after), { changed: [], added: [], removed: [] }, 'the un-overlaid dist is left unchanged');
	});

	it('S13-D05 (AC) the literal command in this checkout: names HEAD, statement iff the tree is dirty; package refuses with the marker message', () => {
		const { dir } = overlaidServable('S13-D05', 'm2s13-d05', story);
		temps.push(dir);
		requireWorkspaceScript('dev-reoverlay', contract);
		const r = webBuild('S13-D05-dev-reoverlay', 'dev-reoverlay', [dir], {}, story);
		const dirty = gitStatus() !== '';
		assertExitZero(r);
		const html = readTree(dir).get('source.html')?.toString('utf8') ?? '';
		const links = ourCommitLinks(html, pin);
		assert.ok(links.length > 0 && links.every(l => l.ref === headCommit()), `every link names HEAD: ${JSON.stringify(links)}`);
		assert.equal(statesDevBuild(html), dirty, `development-build statement iff the tree is dirty (dirty: ${dirty})`);
		const out = join(tempDir('d05'), 'artifact');
		assertPackageRefusedForMarker(webBuild('S13-D05-package-reoverlaid', 'package', [dir, '--out', out], {}, story), out, pin, 'this checkout');
	});

	it('S13-D06 (AC, static) nothing on a release path invokes dev-reoverlay: workflows, packaging, deploy, scripts, build and package code', () => {
		requireWorkspaceScript('dev-reoverlay', contract);
		const findings = releasePathFindings(repoRoot);
		assert.deepEqual(findings, [], `release paths that invoke dev-reoverlay:\n${describeFindings(findings)}`);
	});

	it('S13-D07 (NEG of D06) the scan reports a workflow step, a build path and a package path that invoke it, and passes a clean tree', () => {
		const clean = tempDir('d07-clean');
		const webBuildTs = [
			'const runPackage = async (dist: string): Promise<void> => {', '\tawait packageBundle(dist);', '};',
			'const runBuild = async (dist: string): Promise<void> => {', '\trunOverlay(dist);', '\tawait runPackage(dist);', '};',
			'const runDevReoverlay = (dist: string): void => devReoverlay(dist);',
			'export const runWebBuild = (command: string, dist: string): void => {', '\tif (command === \'dev-reoverlay\') runDevReoverlay(dist);', '};', '',
		].join('\n');
		writePlanted(clean, {
			'package.json': '{"scripts":{"lint":"eslint ."}}\n',
			'packages/web-build/package.json': '{"scripts":{"build":"node bin/web-build.ts build","dev-reoverlay":"node bin/web-build.ts dev-reoverlay"}}\n',
			'packages/web-build/src/webBuild.ts': webBuildTs,
			'packages/web-build/src/devReoverlay.ts': 'export const devReoverlay = (dist: string): void => { reoverlayCss(dist); };\n',
			'packages/web-build/src/packageBundle.ts': 'export const packageBundle = async (dist: string): Promise<void> => { void dist; };\n',
			'.github/workflows/web-bundle.yml': 'jobs:\n  build:\n    steps:\n      - run: corepack yarn workspace web-build build --out artifact\n',
		});
		assert.deepEqual(releasePathFindings(clean), [], `the clean planted tree must pass:\n${describeFindings(releasePathFindings(clean))}`);

		const dirty = tempDir('d07-dirty');
		cpSync(clean, dirty, { recursive: true });
		writePlanted(dirty, {
			'.github/workflows/release.yml': 'jobs:\n  release:\n    steps:\n      - run: corepack yarn workspace web-build dev-reoverlay dist\n',
			'packages/web-build/src/webBuild.ts': webBuildTs.replace('\trunOverlay(dist);', '\trunOverlay(dist);\n\trunDevReoverlay(dist);'),
			'packages/web-build/src/packageBundle.ts': 'import { devReoverlay } from \'./devReoverlay.ts\';\nexport const packageBundle = async (dist: string): Promise<void> => { devReoverlay(dist); };\n',
			'package.json': '{"scripts":{"release":"corepack yarn workspace web-build dev-reoverlay dist && corepack yarn workspace web-build package dist"}}\n',
		});
		const findings = releasePathFindings(dirty);
		const files = new Set(findings.map(f => f.file));
		for (const file of ['.github/workflows/release.yml', 'packages/web-build/src/webBuild.ts', 'packages/web-build/src/packageBundle.ts', 'package.json']) {
			assert.ok(files.has(file), `the scan must report ${file}:\n${describeFindings(findings)}`);
		}
		assert.ok(findings.some(f => /runBuild/.test(f.why)), `the webBuild.ts finding names runBuild:\n${describeFindings(findings)}`);
	});
	// S13-D06 must not depend on how the engineer names things (VERIFY 2026-12-14: the scan as committed at RED keyed on "reoverlay" in
	// function names, so `runDevOverlay` injected into runBuild went unreported). Mutants of a copy of the real packages/web-build.
	it('S13-D08 (NEG of D06, name-independent) mutants of the real web-build that call dev-reoverlay\'s code from build/package are reported', () => {
		const copyTree = (label: string): string => {
			const root = tempDir(label);
			cpSync(join(repoRoot, 'package.json'), join(root, 'package.json'));
			const from = join(repoRoot, 'packages', 'web-build');
			cpSync(from, join(root, 'packages', 'web-build'), { recursive: true, filter: src => !relative(from, src).split('/').includes('node_modules') });
			return root;
		};
		const webBuildPath = (root: string): string => join(root, 'packages', 'web-build', 'src', 'webBuild.ts');
		const control = copyTree('d08-control');
		assert.deepEqual(releasePathFindings(control), [], `control: the unmodified copy must pass:\n${describeFindings(releasePathFindings(control))}`);
		const webBuildTs = readFileSync(webBuildPath(control), 'utf8');
		const wrapper = dispatchedReoverlay(webBuildTs);
		assert.ok(wrapper !== null, 'webBuild.ts dispatches `dev-reoverlay` to a function');
		const srcDir = join(control, 'packages', 'web-build', 'src');
		const moduleFile = readdirSync(srcDir).find(n => /reoverlay/i.test(n) && n.endsWith('.ts') && !n.endsWith('.test.ts'));
		assert.ok(moduleFile !== undefined, 'packages/web-build/src has a dev-reoverlay module (a file whose name contains "reoverlay")');
		const exported = exportedNames(readFileSync(join(srcDir, moduleFile), 'utf8'));
		assert.ok(exported.length > 0, `${moduleFile} exports something`);

		// Calls `wrapper` on the first line of `const <fn>`'s body.
		const injectInto = (fn: string): string => {
			const root = copyTree(`d08-${fn}`);
			const m = new RegExp(`\\bconst ${fn}\\b[^\\n]*\\{\\n`).exec(webBuildTs);
			assert.ok(m, `fixture: \`const ${fn}\` opens a block on its first line`);
			writeFileSync(webBuildPath(root), `${webBuildTs.slice(0, m.index + m[0].length)}\t${wrapper}(dist, pin, deps);\n${webBuildTs.slice(m.index + m[0].length)}`);
			return root;
		};
		for (const fn of ['runBuild', 'runPackage']) {
			const findings = releasePathFindings(injectInto(fn));
			assert.ok(findings.some(f => f.file === join('packages', 'web-build', 'src', 'webBuild.ts') && f.why.includes(fn)),
				`${wrapper}() injected into ${fn} must be reported, naming ${fn}:\n${describeFindings(findings)}`);
		}

		// packageBundle.ts imports the module and calls each export.
		const viaModule = copyTree('d08-package-bundle');
		const bundlePath = join(viaModule, 'packages', 'web-build', 'src', 'packageBundle.ts');
		const bundleTs = readFileSync(bundlePath, 'utf8');
		writeFileSync(bundlePath, `import { ${exported.join(', ')} } from './${basename(moduleFile)}';\n${bundleTs}\n${exported.map(n => `void ${n}('dist');`).join('\n')}\n`);
		const viaFindings = releasePathFindings(viaModule).filter(f => f.file === join('packages', 'web-build', 'src', 'packageBundle.ts'));
		assert.ok(viaFindings.some(f => /imports/.test(f.why)), `the import of ${moduleFile} from packageBundle.ts must be reported:\n${describeFindings(viaFindings)}`);
		assert.ok(viaFindings.filter(f => /calls/.test(f.why)).length >= exported.length,
			`each call of ${exported.join(', ')} from packageBundle.ts must be reported:\n${describeFindings(viaFindings)}`);

		// Fail-closed: with the `dev-reoverlay` dispatch gone the scan can't follow the wrapper, and says so.
		const noDispatch = copyTree('d08-no-dispatch');
		const dispatchLine = /^.*['"]dev-reoverlay['"]\s*\).*$/m;
		assert.ok(dispatchLine.test(webBuildTs), 'fixture: webBuild.ts has the dev-reoverlay dispatch line');
		writeFileSync(webBuildPath(noDispatch), webBuildTs.replace(dispatchLine, ''));
		const closed = releasePathFindings(noDispatch);
		assert.ok(closed.some(f => /dispatches `dev-reoverlay`/.test(f.why)), `a missing dispatch must be reported:\n${describeFindings(closed)}`);
	});
});
