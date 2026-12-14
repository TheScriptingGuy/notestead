// M2-AC33: `web-build import` checks, before it extracts anything into --out, that the artifact's source.html is consistent with its
// bundle-manifest.json, and `package` applies the same check to the dist it packages (docs/backlog/M2.md §M2-S13, ADR-0010 F4):
//   - every link of source.html into our repo (`/tree/<sha>`, `/blob/<sha>/…`) names exactly notestead.commit, as a full 40-character SHA,
//     and there is at least one such link;
//   - source.html states a development build if and only if notestead.dirty is true.
// Fixture F3 (overlaid by the real `overlay`, packaged by the real `package`) is the positive case; each NEG changes one property of a
// hand-written artifact whose sha256 entries and SHA256SUMS are recomputed, so only the new check can catch it.
// Test plan: docs/test-plans/M2-S13.md.
import assert from 'node:assert/strict';
import { existsSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { assertExitNonZero, assertExitZero, describeRun, gitStatus, makeTempDir, readPin, removeDir } from '../support/repo.mts';
import type { Pin, RunResult } from '../support/repo.mts';
import {
	ourCommitLinks, otherCommit, retargetLinks, statesDevBuild, story, withDevStatement, withoutDevStatement, withoutOurCommitLinks,
} from '../support/sourceOfferChecks.mts';
import { artifactName, attempt, headCommit, materialize, readTree, settled } from '../support/webBundle.mts';
import type { Attempt, Tree } from '../support/webBundle.mts';
import {
	absentOrEmpty, describeDir, manifestFiles, overlaidServable, readManifest, runImport, servableInputTree, treeEntries, upstreamArgs,
	webBuild, writeHandmadeArtifact,
} from '../support/webImport.mts';
import type { NotesteadSource } from '../support/webImport.mts';

interface Fixture {
	// F3 overlaid in this checkout, its directory, and the artifact `package` wrote for it.
	dir: string;
	tree: Tree;
	artifact: string;
	notestead: NotesteadSource;
	// F3's source.html without and with the development-build statement.
	clean: string;
	dev: string;
}

const temps: string[] = [];
after(() => temps.forEach(removeDir));
const tempDir = (prefix: string): string => {
	const dir = makeTempDir(`m2s13-${prefix}`);
	temps.push(dir);
	return dir;
};
const escape = (s: string): RegExp => new RegExp(s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));

// Every refusal: non-zero exit (not a kill), each reason pattern named, --out absent or empty and no staging dir left next to it.
const assertRefused = (r: RunResult, out: string, reason: RegExp[], why: string): void => {
	assertExitNonZero(r);
	for (const pattern of reason) assert.match(r.output, pattern, `${why}: the error must name ${pattern}. ${describeRun(r)}`);
	assert.ok(absentOrEmpty(out), `${why}: --out must be absent or empty after a refused import, found ${describeDir(out)}`);
	const left = readdirSync(dirname(out)).filter(name => name !== 'dist');
	assert.deepEqual(left, [], `${why}: nothing may be left next to --out (a staging dir?), found ${JSON.stringify(left)}`);
};

describe('M2-AC33 import and package refuse a source.html that disagrees with bundle-manifest.json (fixture F3)', () => {
	let setup: Attempt<Fixture> | null = null;
	const pin: Pin = readPin();

	before(() => {
		setup = attempt(() => {
			const { dir, tree } = overlaidServable('S13-C00', 'm2s13-f3', story);
			temps.push(dir);
			const artifact = join(tempDir('artifact'), 'artifact');
			assertExitZero(webBuild('S13-C00-package-F3', 'package', [dir, '--out', artifact], {}, story));
			const notestead = readManifest(artifact).notestead as NotesteadSource;
			const html = tree.get('source.html')?.toString('utf8') ?? '';
			return { dir, tree, artifact, notestead, clean: withoutDevStatement(html), dev: withDevStatement(html) };
		});
	});
	const fixture = (): Fixture => settled(setup);
	const outDir = (label: string): string => join(tempDir(`${label}-out`), 'dist');

	// A hand-written artifact of F3 with `html` as source.html and `notestead` in the manifest; sha256 entries and SHA256SUMS recomputed.
	const artifactWith = (label: string, html: string, notestead: NotesteadSource): string => {
		const tree: Tree = new Map(fixture().tree);
		tree.set('source.html', Buffer.from(html, 'utf8'));
		return writeHandmadeArtifact(join(tempDir(label), 'artifact'), treeEntries(tree), manifestFiles(tree), pin, notestead);
	};
	const c = (): string => fixture().notestead.commit;

	it('S13-C00 harness: F3\'s source.html links our repo at notestead.commit (full SHA) and states a development build iff dirty', () => {
		const { notestead, tree } = fixture();
		const html = tree.get('source.html')?.toString('utf8') ?? '';
		assert.equal(notestead.commit, headCommit(), 'package wrote HEAD as notestead.commit');
		const links = ourCommitLinks(html, pin);
		assert.ok(links.length >= 3, `expected the /tree/<C>, /tree/<C>/packages/web-build and /blob/<C>/LICENSE links, got ${JSON.stringify(links)}`);
		for (const link of links) assert.equal(link.ref, notestead.commit, `${link.href} must name notestead.commit`);
		assert.equal(statesDevBuild(html), notestead.dirty, `source.html states a development build iff notestead.dirty (${notestead.dirty})`);
		assert.ok(!statesDevBuild(fixture().clean) && statesDevBuild(fixture().dev), 'the two fixture variants of source.html');
	});

	it('S13-C01 (POS) the packaged F3 artifact imports; --out holds exactly the bundle (M1-AC28 behaviour kept)', () => {
		const out = outDir('c01');
		assertExitZero(runImport('S13-C01-import-F3', fixture().artifact, out, [], story));
		const installed = readTree(out);
		assert.deepEqual([...installed.keys()].sort(), [...fixture().tree.keys()].sort());
		assert.ok(installed.get('source.html')?.equals(fixture().tree.get('source.html') ?? Buffer.alloc(0)), 'source.html installed unchanged');
	});

	it('S13-C02 (POS, the NEGs\' positive control) hand-written artifacts with a consistent pair import: clean/false and statement/true', () => {
		const clean = outDir('c02-clean');
		assertExitZero(runImport('S13-C02-import-clean-false', artifactWith('c02-clean', fixture().clean, { commit: c(), dirty: false }), clean, [], story));
		const dev = outDir('c02-dev');
		assertExitZero(runImport('S13-C02-import-dev-true', artifactWith('c02-dev', fixture().dev, { commit: c(), dirty: true }), dev, [], story));
	});

	it('S13-C03 (POS) our-repo links are recognised without the importer\'s origin: an import with another NOTESTEAD_SOURCE_REPO passes', () => {
		const out = outDir('c03');
		const env = { NOTESTEAD_SOURCE_REPO: 'https://example.invalid/someone-else/another-repo' };
		assertExitZero(webBuild('S13-C03-import-other-origin', 'import', [fixture().artifact, '--out', out, ...upstreamArgs()], { env }, story));
	});

	it('S13-C10 (AC NEG) a /tree/ link naming another commit is refused, naming both commits', () => {
		const o = otherCommit(c());
		const html = retargetLinks(fixture().clean, 'tree', c(), o);
		const out = outDir('c10');
		const r = runImport('S13-C10-import-tree-other', artifactWith('c10', html, { commit: c(), dirty: false }), out, [], story);
		assertRefused(r, out, [/source\.html/, escape(o), escape(c())], '/tree/ link ≠ notestead.commit');
	});

	it('S13-C11 (AC NEG) only the /blob/<sha>/LICENSE link differs: refused, naming both commits', () => {
		const o = otherCommit(c());
		const html = retargetLinks(fixture().clean, 'blob', c(), o, 'LICENSE');
		assert.ok(ourCommitLinks(html, pin).filter(l => l.kind === 'tree').every(l => l.ref === c()), 'fixture: every /tree/ link still names C');
		const out = outDir('c11');
		const r = runImport('S13-C11-import-blob-other', artifactWith('c11', html, { commit: c(), dirty: false }), out, [], story);
		assertRefused(r, out, [/source\.html/, /LICENSE/, escape(o), escape(c())], '/blob/…/LICENSE link ≠ notestead.commit');
	});

	it('S13-C12 (AC NEG) a source.html with no link into our repo is refused, naming notestead.commit', () => {
		const html = withoutOurCommitLinks(fixture().clean, pin);
		const out = outDir('c12');
		const r = runImport('S13-C12-import-no-link', artifactWith('c12', html, { commit: c(), dirty: false }), out, [], story);
		assertRefused(r, out, [/source\.html/, /no link|not link|does not link|links? into/i, escape(c())], 'no link into our repo');
	});

	it('S13-C13 NEG: links naming a 12-character prefix of notestead.commit are refused (a full 40-character SHA is required)', () => {
		const short = c().slice(0, 12);
		const html = retargetLinks(retargetLinks(fixture().clean, 'tree', c(), short), 'blob', c(), short);
		const out = outDir('c13');
		const r = runImport('S13-C13-import-short-sha', artifactWith('c13', html, { commit: c(), dirty: false }), out, [], story);
		assertRefused(r, out, [/source\.html/, escape(short), escape(c())], 'short SHA');
	});

	it('S13-C14 NEG: links at another commit than bundle-manifest.json\'s notestead.commit (the manifest is the odd one) are refused', () => {
		const o = otherCommit(c());
		const out = outDir('c14');
		const r = runImport('S13-C14-import-manifest-other', artifactWith('c14', fixture().clean, { commit: o, dirty: false }), out, [], story);
		assertRefused(r, out, [/source\.html/, escape(o), escape(c())], 'notestead.commit ≠ the links');
	});

	it('S13-C15 (AC NEG) dirty: true but no development-build statement is refused, naming dirty and both values', () => {
		const out = outDir('c15');
		const r = runImport('S13-C15-import-dirty-no-statement', artifactWith('c15', fixture().clean, { commit: c(), dirty: true }), out, [], story);
		assertRefused(r, out, [/source\.html/, /dirty/, /true/, /development build/i], 'dirty: true without the statement');
	});

	it('S13-C16 (AC NEG) dirty: false with a development-build statement is refused, naming dirty and both values', () => {
		const out = outDir('c16');
		const r = runImport('S13-C16-import-clean-with-statement', artifactWith('c16', fixture().dev, { commit: c(), dirty: false }), out, [], story);
		assertRefused(r, out, [/source\.html/, /dirty/, /false/, /development build/i], 'dirty: false with the statement');
	});

	// RU-30 (ADR-0010): "under upstream" is the upstream repository URL followed by "/", so a repository whose name merely starts with
	// upstream's (a fork named `joplin-fork` next to it) is one of ours. A bare `startsWith(upstream)` would skip that link.
	it('S13-C17 NEG (RU-30): a link into a repository whose URL only starts with upstream\'s counts as ours; at another commit it is refused', () => {
		const upstream = pin.web.repo.replace(/\.git$/, '').replace(/\/+$/, '');
		const html = fixture().clean;
		const upstreamRefs = [...html.matchAll(/\bhref="([^"]*)"/g)].map(m => m[1])
			.filter(href => href.startsWith(`${upstream}/tree/`) || href.startsWith(`${upstream}/blob/`));
		assert.ok(upstreamRefs.length > 0 && upstreamRefs.every(href => !href.includes(c())),
			`fixture: F3's source.html links upstream's own repo at the upstream commit (S13-C01/C02 import it, so upstream links are not ours): ${JSON.stringify(upstreamRefs)}`);
		const o = otherCommit(c());
		const forkHref = `${upstream}-fork/tree/${o}`;
		const anchor = /\n([ \t]*)<h2>Licences<\/h2>/.exec(html);
		assert.ok(anchor, 'fixture: source.html has <h2>Licences</h2>');
		const tampered = `${html.slice(0, anchor.index)}\n${anchor[1]}<p><a href="${forkHref}">a fork</a></p>${html.slice(anchor.index)}`;
		const out = outDir('c17');
		const r = runImport('S13-C17-import-prefix-fork-other', artifactWith('c17', tampered, { commit: c(), dirty: false }), out, [], story);
		assertRefused(r, out, [/source\.html/, escape(o), escape(c())], `${forkHref} is ours (RU-30) and names another commit`);
	});

	// ---- package: the producer can't write an inconsistent artifact ----

	const packageOut = (label: string): string => join(tempDir(`${label}-pkg`), 'artifact');
	const assertNothingPackaged = (out: string, why: string): void => {
		const written = existsSync(out) ? readdirSync(out) : [];
		assert.ok(!written.some(n => n === artifactName(pin) || n === 'bundle-manifest.json' || n === 'SHA256SUMS'),
			`${why}: package must write no artifact file, found ${JSON.stringify(written)}`);
	};
	// F3 overlaid in this checkout, with `edit` applied to its source.html, in a fresh dir.
	const distWith = (label: string, edit: (html: string) => string): string => {
		const tree: Tree = new Map(fixture().tree);
		tree.set('source.html', Buffer.from(edit(fixture().tree.get('source.html')?.toString('utf8') ?? ''), 'utf8'));
		const dir = materialize(`m2s13-${label}`, tree);
		temps.push(dir);
		return dir;
	};

	it('S13-P00 (POS) package of the untouched overlaid F3 writes the artifact (the P NEGs\' positive control)', () => {
		const out = packageOut('p00');
		assertExitZero(webBuild('S13-P00-package-F3', 'package', [distWith('p00', html => html), '--out', out], {}, story));
		assert.ok(existsSync(join(out, artifactName(pin))), 'package wrote the tarball');
	});

	it('S13-P01 (AC NEG) package refuses a dist whose source.html names another commit than HEAD, naming both', () => {
		const head = headCommit();
		const o = otherCommit(head);
		const dist = distWith('p01', html => retargetLinks(retargetLinks(html, 'tree', head, o), 'blob', head, o));
		const out = packageOut('p01');
		const r = webBuild('S13-P01-package-other-commit', 'package', [dist, '--out', out], {}, story);
		assertExitNonZero(r);
		for (const pattern of [/source\.html/, escape(o), escape(head)]) assert.match(r.output, pattern, `package must name ${pattern}. ${describeRun(r)}`);
		assertNothingPackaged(out, 'source.html at another commit');
	});

	it('S13-P02 NEG: package refuses a dist whose development-build statement disagrees with the working tree\'s state', () => {
		const dirtyNow = gitStatus() !== '';
		const dist = distWith('p02', html => (dirtyNow ? withoutDevStatement(html) : withDevStatement(html)));
		const out = packageOut('p02');
		const r = webBuild('S13-P02-package-dirty-mismatch', 'package', [dist, '--out', out], {}, story);
		assertExitNonZero(r);
		for (const pattern of [/source\.html/, /dirty/, /development build/i]) assert.match(r.output, pattern, `package must name ${pattern}. ${describeRun(r)}`);
		assertNothingPackaged(out, 'statement ≠ tree state');
	});

	it('S13-P03 NEG (I1): package refuses a dist without source.html (no link into our repo), naming source.html', () => {
		const dist = materialize('m2s13-p03-unoverlaid', servableInputTree());
		temps.push(dist);
		const out = packageOut('p03');
		const r = webBuild('S13-P03-package-no-source-html', 'package', [dist, '--out', out], {}, story);
		assertExitNonZero(r);
		assert.match(r.output, /source\.html/, `package must name source.html. ${describeRun(r)}`);
		assertNothingPackaged(out, 'no source.html');
	});
});
