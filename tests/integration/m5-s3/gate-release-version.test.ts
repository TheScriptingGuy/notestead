// M5-S1 lead follow-up M1, folded into M5-S3 (docs/test-plans/M5-S3.md gv rows; docs/reviews/M5-S1 M1: build-args.ts falls back to
// 0.0.0-dev.<sha> without --version, so the release must pass --version and refuse a dev version). Seam R6, the pre-publish gate:
//   corepack yarn check:prepublish <kind> <path> … --release-version <X.Y.Z | X.Y.Z-rc.N>
//   the artifact's version must equal it: the npm manifest's `version`; the image label org.opencontainers.image.version; in the
//   headless image also app/packages/mcp/package.json's `version` (the HTTP MCP serverInfo.version, C-S7-1). Findings
//   `M5-AC6 (version): …` naming the place and both values, exit 1. A --release-version that is not X.Y.Z or X.Y.Z-rc.N (a dev
//   version, a v prefix) is a wrong call, exit 64. Without --release-version nothing changes (the M5-S1 rows and CI's dev builds).
// The artifacts are QA's fixtures (tests/support/prepublish.ts, M5-S1), passing in every other respect.
//   gv00 control: npm, bundle, web image and headless image at 0.3.1, gated with --release-version 0.3.1: exit 0, no finding.
//   gv01 control: without --release-version, the base fixtures (version 9.9.9…) pass as before.
//   gv-n1 NEG npm 9.9.9-m5s1 vs 0.3.1.   gv-n2 NEG web image labelled 0.0.0-dev.abc1234 vs 0.3.1 (the M1 case).
//   gv-n3 NEG headless image labelled 0.3.1 whose packages/mcp/package.json says 9.9.9.
//   gv-n4 NEG --release-version 0.0.0-dev.abc1234: exit 64.   gv-n5 NEG --release-version v0.3.1: exit 64.
import { afterAll, describe, expect, jest, test } from '@jest/globals';
import { fakeCommit, fakeUpstream, makeBundle, makeHeadlessImage, makeNpmTarball, makeWebImage, runGate, scratch, upstreamArgs } from '../../support/prepublish.ts';
import type { GateRun } from '../../support/prepublish.ts';

jest.setTimeout(10 * 60_000);

const s = scratch('m5s3-version');
const upstream = fakeUpstream(s);
const C = fakeCommit('m5s3-version');
const release = '0.3.1';
const versionLabel = 'org.opencontainers.image.version';

const cliFor = (version: string): string => `#!/usr/bin/env node
// M5-S3 fixture bin: --help and --version exit 0; anything else exits 64.
const arg = process.argv[2];
if (arg === '--version') { process.stdout.write('${version}\\n'); process.exit(0); }
if (arg === '--help') { process.stdout.write('usage: notestead-mcp [--help | --version]\\n'); process.exit(0); }
process.stderr.write('unknown argument\\n');
process.exit(64);
`;
const npmAt = (version: string): string => makeNpmTarball(s, { manifest: { version }, files: { 'cli.mjs': cliFor(version) }, fileName: `notestead-mcp-${version}.tgz` });
const mcpManifest = (version: string): string => `${JSON.stringify({ name: 'notestead-mcp', version })}\n`;
const webAt = (label: string): { image: string; bundle: string } => {
	const b = makeBundle(s, { commit: C });
	return { image: makeWebImage(s, { commit: C, labels: { [versionLabel]: label } }), bundle: b.tarball };
};
const headlessAt = (label: string, mcp: string): string => makeHeadlessImage(s, { commit: C, labels: { [versionLabel]: label }, app: { 'packages/mcp/package.json': mcpManifest(mcp) } });

const lines = (g: GateRun): string[] => g.output.split('\n').filter(l => l.startsWith('M5-AC6 (version):'));
const pass = (g: GateRun): { status: number | null; output: string } => ({ status: g.status, output: g.status === 0 ? '' : g.output.slice(-3000) });
const failsNaming = (g: GateRun, names: string[]): void => {
	const found = lines(g).join('\n');
	expect({ status: g.status, missing: names.filter(n => !found.includes(n)), output: lines(g).length > 0 ? '' : g.output.slice(-3000) }).toEqual({ status: 1, missing: [], output: '' });
};

describe('M1 check:prepublish --release-version', () => {
	afterAll(() => s.cleanup());
	test('gv00 control: every kind at 0.3.1 passes with --release-version 0.3.1', () => {
		const w = webAt(release);
		const b = makeBundle(s, { commit: C });
		const runs = {
			npm: pass(runGate(['npm', npmAt(release), '--release-version', release, ...upstreamArgs(upstream)])),
			bundle: pass(runGate(['bundle', b.tarball, '--release-version', release, ...upstreamArgs(upstream)])),
			web: pass(runGate(['web-image', w.image, '--bundle', w.bundle, '--release-version', release, ...upstreamArgs(upstream)])),
			headless: pass(runGate(['headless-image', headlessAt(release, release), '--release-version', release, ...upstreamArgs(upstream)])),
		};
		const ok = { status: 0, output: '' };
		expect(runs).toEqual({ npm: ok, bundle: ok, web: ok, headless: ok });
	});

	test('gv01 control: without --release-version the base fixtures pass as before', () => {
		const w = webAt('9.9.9');
		expect({
			npm: pass(runGate(['npm', makeNpmTarball(s), ...upstreamArgs(upstream)])),
			web: pass(runGate(['web-image', w.image, '--bundle', w.bundle, ...upstreamArgs(upstream)])),
		}).toEqual({ npm: { status: 0, output: '' }, web: { status: 0, output: '' } });
	});

	test('gv-n1 NEG the npm tarball is not the release version', () => {
		failsNaming(runGate(['npm', makeNpmTarball(s), '--release-version', release, ...upstreamArgs(upstream)]), ['9.9.9-m5s1', release]);
	});

	test('gv-n2 NEG the web image carries a dev version (M1)', () => {
		const w = webAt('0.0.0-dev.abc1234');
		failsNaming(runGate(['web-image', w.image, '--bundle', w.bundle, '--release-version', release, ...upstreamArgs(upstream)]), [versionLabel, '0.0.0-dev.abc1234', release]);
	});

	test('gv-n3 NEG the headless image\'s notestead-mcp manifest is not the release version', () => {
		failsNaming(runGate(['headless-image', headlessAt(release, '9.9.9'), '--release-version', release, ...upstreamArgs(upstream)]), ['packages/mcp/package.json', '9.9.9', release]);
	});

	test.each([
		['gv-n4', '0.0.0-dev.abc1234'],
		['gv-n5', 'v0.3.1'],
	])('%s NEG --release-version %s is not a release version: exit 64', (_id, v) => {
		const g = runGate(['npm', npmAt(release), '--release-version', v, ...upstreamArgs(upstream)]);
		expect({ status: g.status, names: g.output.includes(v), notUnknownOption: !/unknown option --release-version/.test(g.output) }).toEqual({ status: 64, names: true, notUnknownOption: true });
	});
});
