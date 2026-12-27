// M5-S1 pre-publish gate on the `web` and `headless` images (docs/test-plans/M5-S1.md; M5.md M5-AC1 (a)-(e), M5-AC2; ADR-0006
// "Artifact names and versioning"; ADR-0010 F4). Images reach the gate as OCI archives (`podman save --format oci-archive`, Q2):
//   `corepack yarn check:prepublish web-image <archive> --bundle <tar.zst> --upstream-repo <git> --upstream-commit <sha>`
//   `corepack yarn check:prepublish headless-image <archive> --upstream-repo <git> --upstream-commit <sha>`
// The archives are written by tests/support/prepublish.ts (no container engine), so these rows run anywhere Jest runs.
// Each NEG is the passing base with one change and must fail with exactly that rule's tag (G2).
//   wi00      control: a web image at commit C (labels per ADR-0006: source canonical, revision C, licenses AGPL, the pin's
//             joplin.* labels, a description with the notice; /licenses/LICENSE; /srv/www with LICENSE, source.html at C
//             linking third-party-notices.txt), checked with a bundle at C, passes.
//   wi-a      NEG an upstream icon anywhere in the image fails (a). wi-a-wh NEG the icon in a lower layer that an upper layer
//             whites out still fails (a): the layer blob is published (G5, R-M5-S1 §10), the finding naming the layer digest.
//   wi-b1     NEG no /licenses/LICENSE fails (b). wi-b2 NEG no LICENSE at the web root (/srv/www, served as /LICENSE) while the
//             bundle has one fails (b). wi-b3 NEG a /licenses/LICENSE that is not byte-equal to the repo's fails (b) (R-M5-S1 §5).
//   wi-c      NEG a description label without the notice fails (c). wi-c2 NEG the image's source.html without the notice (the
//             bundle's intact) fails (c) (R-M5-S1 §5: description and source.html).
//   wi-d      NEG the reference ghcr.io/thescriptingguy/joplin-web fails (d). wi-d2 NEG ghcr.io/joplin-fan/notestead-web fails (d)
//             (R-M5-S1 §9: any repository path segment). wi-d-ctl control: the tag 9.9.9-joplin3.7, a registry host starting
//             with joplin, and the repository notestead-joplin pass.
//   wi-e1     NEG no third-party-notices.txt fails (e). wi-e2 NEG a source.html that does not link it fails (e).
//   wi-2r     NEG (M5-AC2) the revision label differs from source.html's commit: (one-commit), naming both values.
//   wi-2b     NEG (M5-AC2) the bundle's commit differs from the image's: (one-commit), naming both.
//   wi-2s     NEG (M5-AC2, R-M5 §1) source.html links the SSH-alias host: (canonical-url). wi-2s2 NEG it links a fork
//             (https://github.com/someone/notestead): (canonical-url) (R-M5-S1 §6: the gate accepts only the canonical URL).
//   wi-2m     NEG (M5-AC2) the dev-reoverlay marker in /srv/www: (dev-build).
//   wi-2l1..3 NEG (M5-AC2) a cli-version label that is not the pin's, no source label, a licenses label that is not
//             AGPL-3.0-or-later: (labels), naming the label. wi-2l4 NEG a source label naming a fork, wi-2l5 NEG an empty
//             version label, wi-2l6 NEG an empty joplin.minor label (R-M5-S1 §4: an empty label fails): (labels).
//   wi-2f     NEG (M5-AC2) a 7-character revision label (and source.html commit, and bundle): (full-sha).
//   wi-64     usage: web-image without --bundle exits 64 and says --bundle is required.
//   hi00      control: a headless image at commit C (the same labels, /licenses/LICENSE, no /app/LICENSE) passes.
//   hi-a, hi-c, hi-d, hi-2l, hi-2f   the same NEGs for headless: (a), (c), (d), (labels), (full-sha).
//   hi-b1     NEG no /licenses/LICENSE fails (b). hi-b2 NEG a LICENSE at /app/LICENSE only fails (b): the place is
//             /licenses/LICENSE (R-M5-S1 §5). hi-b3 NEG a /licenses/LICENSE that is not the repo's text fails (b).
import { afterAll, describe, expect, jest, test } from '@jest/globals';
import {
	aliasRepo, devMarkerFile, fakeCommit, fakeUpstream, findings, imageLicensePath, labelPrefix, makeBundle, makeHeadlessImage, makeWebImage,
	noticesFile, noticeText, repoLicense, runGate, scratch, sourceHtml, upstreamArgs, verdict, webRoot,
} from '../../support/prepublish.ts';
import type { BundleSpec, HeadlessImageSpec, WebImageSpec } from '../../support/prepublish.ts';

jest.setTimeout(10 * 60_000);

const s = scratch('image');
const upstream = fakeUpstream(s);

const C = fakeCommit('image-C');
const C2 = fakeCommit('image-C2');

const web = (spec: Partial<WebImageSpec>, bundle: Partial<BundleSpec> = {}) => {
	const commit = spec.commit ?? C;
	const image = makeWebImage(s, { commit, ...spec });
	const b = makeBundle(s, { commit, dist: spec.dist, ...bundle });
	return runGate(['web-image', image, '--bundle', b.tarball, ...upstreamArgs(upstream)]);
};
const headless = (spec: Partial<HeadlessImageSpec>) => runGate(['headless-image', makeHeadlessImage(s, { commit: C, ...spec }), ...upstreamArgs(upstream)]);

const expectOnly = (g: ReturnType<typeof runGate>, rule: string, names: string[] = [], patterns: RegExp[] = []): void => {
	expect({ ...verdict(g), output: g.rules.length === 1 && g.rules[0] === rule ? '' : g.output }).toEqual({ status: 1, rules: [rule], output: '' });
	const lines = findings(g, rule).join('\n');
	for (const n of names) expect({ rule, names: n, found: lines.includes(n) }).toEqual({ rule, names: n, found: true });
	for (const p of patterns) expect({ rule, pattern: String(p), found: p.test(lines) }).toEqual({ rule, pattern: String(p), found: true });
};
const expectPass = (g: ReturnType<typeof runGate>): void => {
	expect({ ...verdict(g), output: g.status === 0 ? '' : g.output }).toEqual({ status: 0, rules: [], output: '' });
};

const noNotice = 'Notestead web image (an M5-S1 gate fixture)';
const mit = 'MIT License\n\nCopyright (c) fixture\n\nPermission is hereby granted, free of charge, …\n';
const fork = 'https://github.com/someone/notestead';
const layerDigest = /sha256:[0-9a-f]{64}/;

describe('M5-AC1 and M5-AC2 check:prepublish on the images (integration, OCI archives)', () => {
	afterAll(() => s.cleanup());

	describe('the web image (M5-AC1, M5-AC2)', () => {
		test('wi00 control: the base web image with its bundle passes', () => {
			expectPass(web({}));
		});

		const webNegatives: { id: string; rule: string; run: () => ReturnType<typeof runGate>; names?: string[]; patterns?: RegExp[] }[] = [
			{ id: 'wi-a', rule: 'M5-AC1 (a)', run: () => web({ extraLayers: [{ files: { 'usr/share/notestead/logo.png': upstream.icon.bytes } }] }), names: ['usr/share/notestead/logo.png', upstream.icon.path] },
			{ id: 'wi-a-wh', rule: 'M5-AC1 (a)', run: () => web({ extraLayers: [{ files: { 'opt/x/logo.png': upstream.icon.bytes } }, { files: {}, whiteouts: ['opt/x/logo.png'] }] }), names: ['opt/x/logo.png', upstream.icon.path], patterns: [layerDigest] },
			{ id: 'wi-b1', rule: 'M5-AC1 (b)', run: () => web({ license: null }), names: [imageLicensePath] },
			{ id: 'wi-b2', rule: 'M5-AC1 (b)', run: () => web({ dist: { LICENSE: null } }, { dist: {} }), names: [`${webRoot}/LICENSE`] },
			{ id: 'wi-b3', rule: 'M5-AC1 (b)', run: () => web({ license: mit }), names: [imageLicensePath] },
			{ id: 'wi-c', rule: 'M5-AC1 (c)', run: () => web({ labels: { 'org.opencontainers.image.description': noNotice } }), names: ['org.opencontainers.image.description'] },
			{ id: 'wi-c2', rule: 'M5-AC1 (c)', run: () => web({ dist: { 'source.html': sourceHtml({ ourCommit: C }).replace(`<p>${noticeText}. AGPL-3.0-or-later.</p>`, '<p>AGPL-3.0-or-later.</p>') } }, { dist: {} }), names: ['source.html'] },
			{ id: 'wi-d', rule: 'M5-AC1 (d)', run: () => web({ ref: 'ghcr.io/thescriptingguy/joplin-web:9.9.9' }), names: ['joplin-web'] },
			{ id: 'wi-d2', rule: 'M5-AC1 (d)', run: () => web({ ref: 'ghcr.io/joplin-fan/notestead-web:9.9.9' }), names: ['joplin-fan'] },
			{ id: 'wi-e1', rule: 'M5-AC1 (e)', run: () => web({ dist: { [noticesFile]: null } }), names: [noticesFile] },
			{ id: 'wi-e2', rule: 'M5-AC1 (e)', run: () => web({ dist: { 'source.html': sourceHtml({ ourCommit: C, noticesLink: false }) } }), names: ['source.html'] },
			{ id: 'wi-2r', rule: 'M5-AC2 (one-commit)', run: () => web({ labels: { 'org.opencontainers.image.revision': C2 } }), names: [C, C2] },
			{ id: 'wi-2b', rule: 'M5-AC2 (one-commit)', run: () => web({}, { commit: C2, dist: { 'source.html': sourceHtml({ ourCommit: C2 }) } }), names: [C, C2] },
			{ id: 'wi-2s', rule: 'M5-AC2 (canonical-url)', run: () => web({ dist: { 'source.html': sourceHtml({ ourCommit: C, ourRepo: aliasRepo }) } }), names: ['github-notestead'] },
			{ id: 'wi-2s2', rule: 'M5-AC2 (canonical-url)', run: () => web({ dist: { 'source.html': sourceHtml({ ourCommit: C, ourRepo: fork }) } }), names: [fork] },
			{ id: 'wi-2m', rule: 'M5-AC2 (dev-build)', run: () => web({ dist: { [devMarkerFile]: 'dev\n' } }), names: [devMarkerFile] },
			{ id: 'wi-2l1', rule: 'M5-AC2 (labels)', run: () => web({ labels: { [`${labelPrefix}joplin.cli-version`]: '3.7.0' } }), names: [`${labelPrefix}joplin.cli-version`] },
			{ id: 'wi-2l2', rule: 'M5-AC2 (labels)', run: () => web({ labels: { 'org.opencontainers.image.source': null } }), names: ['org.opencontainers.image.source'] },
			{ id: 'wi-2l3', rule: 'M5-AC2 (labels)', run: () => web({ labels: { 'org.opencontainers.image.licenses': 'MIT' } }), names: ['org.opencontainers.image.licenses'] },
			{ id: 'wi-2l4', rule: 'M5-AC2 (labels)', run: () => web({ labels: { 'org.opencontainers.image.source': fork } }), names: ['org.opencontainers.image.source'] },
			{ id: 'wi-2l5', rule: 'M5-AC2 (labels)', run: () => web({ labels: { 'org.opencontainers.image.version': '' } }), names: ['org.opencontainers.image.version'] },
			{ id: 'wi-2l6', rule: 'M5-AC2 (labels)', run: () => web({ labels: { [`${labelPrefix}joplin.minor`]: '' } }), names: [`${labelPrefix}joplin.minor`] },
			{ id: 'wi-2f', rule: 'M5-AC2 (full-sha)', run: () => web({ commit: 'abc1234' }), names: ['abc1234'] },
		];

		test.each(webNegatives)('$id NEG fails with exactly $rule, naming the cause', ({ rule, run, names, patterns }) => {
			expectOnly(run(), rule, names, patterns);
		});

		test.each([
			['the tag 9.9.9-joplin3.7', 'ghcr.io/thescriptingguy/notestead-web:9.9.9-joplin3.7'],
			['a registry host starting with joplin', 'joplin.example.test/thescriptingguy/notestead-web:9.9.9'],
			['the repository notestead-joplin', 'ghcr.io/thescriptingguy/notestead-joplin:9.9.9'],
		])('wi-d-ctl control: %s passes (d)', (_what, ref) => {
			expectPass(web({ ref }));
		});

		test('wi-64 usage: web-image without --bundle exits 64 and names --bundle', () => {
			const g = runGate(['web-image', makeWebImage(s, { commit: C }), ...upstreamArgs(upstream)]);
			expect({ status: g.status, namesBundle: g.output.includes('--bundle') }).toEqual({ status: 64, namesBundle: true });
		});
	});

	describe('the headless image (M5-AC1, M5-AC2)', () => {
		test('hi00 control: the base headless image passes', () => {
			expectPass(headless({}));
		});

		const headlessNegatives: { id: string; rule: string; spec: Partial<HeadlessImageSpec>; names?: string[] }[] = [
			{ id: 'hi-a', rule: 'M5-AC1 (a)', spec: { app: { 'node_modules/x/logo.png': upstream.imageSource.bytes } }, names: ['app/node_modules/x/logo.png', upstream.imageSource.path] },
			{ id: 'hi-b1', rule: 'M5-AC1 (b)', spec: { license: null }, names: [imageLicensePath] },
			{ id: 'hi-b2', rule: 'M5-AC1 (b)', spec: { license: null, app: { LICENSE: repoLicense() } }, names: [imageLicensePath] },
			{ id: 'hi-b3', rule: 'M5-AC1 (b)', spec: { license: mit }, names: [imageLicensePath] },
			{ id: 'hi-c', rule: 'M5-AC1 (c)', spec: { labels: { 'org.opencontainers.image.description': noNotice } }, names: ['org.opencontainers.image.description'] },
			{ id: 'hi-d', rule: 'M5-AC1 (d)', spec: { ref: 'ghcr.io/thescriptingguy/joplin-headless:9.9.9' }, names: ['joplin-headless'] },
			{ id: 'hi-2l', rule: 'M5-AC2 (labels)', spec: { labels: { [`${labelPrefix}joplin.web-ref`]: 'v3.7.21' } }, names: [`${labelPrefix}joplin.web-ref`] },
			{ id: 'hi-2f', rule: 'M5-AC2 (full-sha)', spec: { labels: { 'org.opencontainers.image.revision': 'abc1234' } }, names: ['abc1234'] },
		];

		test.each(headlessNegatives)('$id NEG fails with exactly $rule, naming the cause', ({ rule, spec, names }) => {
			expectOnly(headless(spec), rule, names);
		});
	});
});
