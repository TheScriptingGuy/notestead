// M2-AC33 on a real artifact (opt-in; not matched by the default `*.test.mts` glob, run by name, docs/testing/strategy.md §3):
// the web-bundle artifact a CI `build` produced (generated source.html, manifest at the builder's commit) imports in this checkout,
// whose `origin` is not the builder's; the same artifact with one source.html link moved to another commit is refused.
//   NOTESTEAD_WEB_ARTIFACT=<dir with web-bundle-<tag>.tar.zst, SHA256SUMS, bundle-manifest.json> \
//     node --test --test-reporter=spec tests/acceptance/m2-s13/optin/ac33-real-artifact.optin.mts
// Default: the M2-S6 proof-run artifact (web-bundle run 44916780204, H = 65dc7b49) under ~/joplin-web-app-work/ci-evidence/.
// The locally packaged real dist (overlay → package → import of an upstream `yarn web` output) is M1-S4's I90
// (tests/acceptance/m1-s4/optin/ac28-real-dist.optin.mts), which now passes through the same checks in package and import.
// Test plan: docs/test-plans/M2-S13.md.
import assert from 'node:assert/strict';
import { existsSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { after, describe, it } from 'node:test';
import { assertExitNonZero, assertExitZero, describeRun, makeTempDir, readPin, removeDir, run } from '../../support/repo.mts';
import { ourCommitLinks, otherCommit, retargetLinks, story } from '../../support/sourceOfferChecks.mts';
import { artifactName, readTree } from '../../support/webBundle.mts';
import { absentOrEmpty, describeDir, manifestFiles, readManifest, runImport, treeEntries, writeHandmadeArtifact } from '../../support/webImport.mts';
import type { NotesteadSource } from '../../support/webImport.mts';

const artifact = resolve(process.env.NOTESTEAD_WEB_ARTIFACT
	?? join(homedir(), 'joplin-web-app-work', 'ci-evidence', '44916780204', 'extracted', 'web-bundle-v3.7.21'));

describe('M2-AC33 on a real CI-built artifact (opt-in)', () => {
	const temps: string[] = [];
	after(() => temps.forEach(removeDir));
	const pin = readPin();

	it('S13-R01 (POS) the real artifact imports in this checkout (another origin than the builder\'s)', () => {
		assert.ok(existsSync(join(artifact, artifactName(pin))), `no artifact at ${artifact}; set NOTESTEAD_WEB_ARTIFACT`);
		const base = makeTempDir('m2s13-r01');
		temps.push(base);
		assertExitZero(runImport('S13-R01-import-real', artifact, join(base, 'dist'), [], story));
	});

	it('S13-R02 (NEG) the real artifact with its /tree/ links moved to another commit (sha256s recomputed) is refused, naming both', () => {
		const base = makeTempDir('m2s13-r02');
		temps.push(base);
		const extracted = join(base, 'extracted');
		assertExitZero(run(story, 'S13-R02-extract', 'mkdir', ['-p', extracted]));
		assertExitZero(run(story, 'S13-R02-tar-x', 'tar', ['--zstd', '-xf', join(artifact, artifactName(pin)), '-C', extracted]));
		const tree = readTree(extracted);
		const notestead = readManifest(artifact).notestead as NotesteadSource;
		const html = tree.get('source.html')?.toString('utf8') ?? '';
		assert.ok(ourCommitLinks(html, pin).every(l => l.ref === notestead.commit), 'the real source.html names its manifest\'s commit');
		const o = otherCommit(notestead.commit);
		tree.set('source.html', Buffer.from(retargetLinks(html, 'tree', notestead.commit, o), 'utf8'));
		const tampered = writeHandmadeArtifact(join(base, 'artifact'), treeEntries(tree), manifestFiles(tree), pin, notestead);
		const out = join(base, 'out', 'dist');
		const r = runImport('S13-R02-import-real-tampered', tampered, out, [], story);
		assertExitNonZero(r);
		for (const pattern of [/source\.html/, new RegExp(o), new RegExp(notestead.commit)]) assert.match(r.output, pattern, `${describeRun(r)}`);
		assert.ok(absentOrEmpty(out), `--out must stay absent or empty, found ${describeDir(out)}`);
		assert.deepEqual(existsSync(join(base, 'out')) ? readdirSync(join(base, 'out')).filter(n => n !== 'dist') : [], [], 'no staging dir left');
	});
});
