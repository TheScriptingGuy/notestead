// M5-S1 pre-publish gate on the web-bundle tarball (docs/test-plans/M5-S1.md; M5.md M5-AC1 (a)-(e), M5-AC2; ADR-0010 and its
// F4 amendment). `corepack yarn check:prepublish bundle <tar.zst> --upstream-repo <git> --upstream-commit <sha>`, with
// bundle-manifest.json and SHA256SUMS beside the tarball (the `web-build package` layout, seam G1).
// Each NEG is the passing base (bu00) with one change and must fail with exactly that rule's tag (G2).
//   bu00     control: a bundle at commit C (40 hex, dirty false) whose source.html links our canonical repo at C and links
//            third-party-notices.txt, with LICENSE and the notice, passes.
//   bu-a1..3 NEG a file byte-identical to an upstream icon / screenshot / Assets/ImageSources file fails (a), naming both paths.
//   bu-a-ctl control: a copy of a non-icon upstream file passes.
//   bu-b     NEG no LICENSE at the bundle root fails (b). bu-b2 NEG a root LICENSE that is not byte-equal to the repo's fails (b).
//   bu-b3    NEG a LICENSE only below the root (licenses/LICENSE) fails (b): the place is the root (R-M5-S1 §5).
//   bu-c     NEG a source.html without the unofficial notice fails (c).
//   bu-d     NEG a tarball named joplin-web-bundle-… fails (d); bu-d2 NEG Joplin-Web-Bundle-… too (lower-cased, R-M5-S1 §9).
//   bu-d-ctl control: the release name
//            notestead-web-bundle-9.9.9-joplinv3.7.21.tar.zst passes (R-M5-S1 §8/§9: the file name is one segment).
//   bu-e1    NEG no third-party-notices.txt fails (e). bu-e2 NEG a source.html that does not link it fails (e).
//   bu-2d    NEG (M5-AC2) bundle-manifest.json `notestead.dirty: true` fails (dirty).
//   bu-2m    NEG (M5-AC2, M2-AC34) a dist carrying the dev-reoverlay marker notestead-dev-build.txt fails (dev-build).
//   bu-2s    NEG (M5-AC2, R-M5 §1) a source.html whose repo links use the SSH-alias host github-notestead fails (canonical-url),
//            naming the link. bu-2s2 NEG links to a fork (https://github.com/someone/notestead) fail (canonical-url): the gate
//            accepts only the canonical URL (R-M5-S1 §6).
//   bu-2c    NEG (M5-AC2) bundle-manifest.json's commit differs from source.html's fails (one-commit), naming both.
//   bu-2f    NEG (M5-AC2) a 7-character commit in both fails (full-sha).
import { afterAll, describe, expect, jest, test } from '@jest/globals';
import {
	aliasRepo, devMarkerFile, fakeCommit, fakeUpstream, findings, makeBundle, noticesFile, noticeText, repoLicense, runGate, scratch, sourceHtml, upstreamArgs,
	verdict,
} from '../../support/prepublish.ts';
import type { BundleSpec } from '../../support/prepublish.ts';

jest.setTimeout(10 * 60_000);

const s = scratch('bundle');
const upstream = fakeUpstream(s);

const C = fakeCommit('bundle-C');
const C2 = fakeCommit('bundle-C2');
const mit = 'MIT License\n\nCopyright (c) fixture\n\nPermission is hereby granted, free of charge, …\n';
const fork = 'https://github.com/someone/notestead';
const gate = (spec: Partial<BundleSpec>) => runGate(['bundle', makeBundle(s, { commit: C, ...spec }).tarball, ...upstreamArgs(upstream)]);

const negatives: { id: string; rule: string; spec: Partial<BundleSpec>; names?: string[] }[] = [
	{ id: 'bu-a1', rule: 'M5-AC1 (a)', spec: { dist: { 'assets/a.png': upstream.icon.bytes } }, names: ['assets/a.png', upstream.icon.path] },
	{ id: 'bu-a2', rule: 'M5-AC1 (a)', spec: { dist: { 'screenshots/s.png': upstream.screenshot.bytes } }, names: ['screenshots/s.png', upstream.screenshot.path] },
	{ id: 'bu-a3', rule: 'M5-AC1 (a)', spec: { dist: { 'img/launcher.png': upstream.imageSource.bytes } }, names: ['img/launcher.png', upstream.imageSource.path] },
	{ id: 'bu-b', rule: 'M5-AC1 (b)', spec: { dist: { LICENSE: null } }, names: ['LICENSE'] },
	{ id: 'bu-b2', rule: 'M5-AC1 (b)', spec: { dist: { LICENSE: mit } }, names: ['LICENSE'] },
	{ id: 'bu-b3', rule: 'M5-AC1 (b)', spec: { dist: { LICENSE: null, 'licenses/LICENSE': repoLicense() } }, names: ['LICENSE'] },
	{ id: 'bu-c', rule: 'M5-AC1 (c)', spec: { dist: { 'source.html': sourceHtml({ ourCommit: C }).replace(`<p>${noticeText}. AGPL-3.0-or-later.</p>`, '<p>AGPL-3.0-or-later.</p>') } }, names: ['source.html'] },
	{ id: 'bu-d', rule: 'M5-AC1 (d)', spec: { fileName: 'joplin-web-bundle-v3.7.21.tar.zst' }, names: ['joplin-web-bundle-v3.7.21.tar.zst'] },
	{ id: 'bu-d2', rule: 'M5-AC1 (d)', spec: { fileName: 'Joplin-Web-Bundle-v3.7.21.tar.zst' }, names: ['Joplin-Web-Bundle-v3.7.21.tar.zst'] },
	{ id: 'bu-e1', rule: 'M5-AC1 (e)', spec: { dist: { [noticesFile]: null } }, names: [noticesFile] },
	{ id: 'bu-e2', rule: 'M5-AC1 (e)', spec: { dist: { 'source.html': sourceHtml({ ourCommit: C, noticesLink: false }) } }, names: ['source.html'] },
	{ id: 'bu-2d', rule: 'M5-AC2 (dirty)', spec: { dirty: true }, names: ['dirty'] },
	{ id: 'bu-2m', rule: 'M5-AC2 (dev-build)', spec: { dist: { [devMarkerFile]: 'This dist was re-overlaid for development (not by `build`).\n' } }, names: [devMarkerFile] },
	{ id: 'bu-2s', rule: 'M5-AC2 (canonical-url)', spec: { dist: { 'source.html': sourceHtml({ ourCommit: C, ourRepo: aliasRepo }) } }, names: ['github-notestead'] },
	{ id: 'bu-2s2', rule: 'M5-AC2 (canonical-url)', spec: { dist: { 'source.html': sourceHtml({ ourCommit: C, ourRepo: fork }) } }, names: [fork] },
	{ id: 'bu-2c', rule: 'M5-AC2 (one-commit)', spec: { manifestCommit: C2 }, names: [C, C2] },
	{ id: 'bu-2f', rule: 'M5-AC2 (full-sha)', spec: { commit: 'abc1234' }, names: ['abc1234'] },
];

describe('M5-AC1 and M5-AC2 check:prepublish on the bundle tarball (integration)', () => {
	afterAll(() => s.cleanup());

	test('bu00 control: the base bundle passes (exit 0, no finding)', () => {
		const g = gate({});
		expect({ ...verdict(g), output: g.status === 0 ? '' : g.output }).toEqual({ status: 0, rules: [], output: '' });
	});

	test.each(negatives)('$id NEG fails with exactly $rule, naming the cause', ({ rule, spec, names }) => {
		const g = gate(spec);
		expect({ ...verdict(g), output: g.rules.length === 1 && g.rules[0] === rule ? '' : g.output }).toEqual({ status: 1, rules: [rule], output: '' });
		const lines = findings(g, rule).join('\n');
		for (const n of names ?? []) expect({ rule, names: n, found: lines.includes(n) }).toEqual({ rule, names: n, found: true });
	});

	test('bu-d-ctl control: the release asset name notestead-web-bundle-9.9.9-joplinv3.7.21.tar.zst passes', () => {
		const g = gate({ fileName: 'notestead-web-bundle-9.9.9-joplinv3.7.21.tar.zst' });
		expect({ ...verdict(g), output: g.status === 0 ? '' : g.output }).toEqual({ status: 0, rules: [], output: '' });
	});

	test('bu-a-ctl control: a copy of an upstream file that is no icon, screenshot or replaced binary passes', () => {
		expect(verdict(gate({ dist: { 'robots.txt': upstream.other.bytes } }))).toEqual({ status: 0, rules: [] });
	});
});
