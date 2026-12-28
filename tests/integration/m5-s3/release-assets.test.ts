// M5-AC6 release assets and notes (docs/test-plans/M5-S3.md as, nt rows; M5.md M5-AC6 "a GitHub Release with the bundle tarball,
// SHA256SUMS, the SBOM and the source offer"; ADR-0006 asset name `notestead-web-bundle-X.Y.Z-joplin<web tag>.tar.zst`, renamed at
// upload before computing the release SHA256SUMS (R-M5-S1 §8; R-M5-S3 §4: the web tag without its v); channels.md §6 "Release notes always carry one line naming the
// upstream versions"; M5-S4 review C3: the rollback runbook pins the digests the release notes list).
// Seam R4: corepack yarn release:assets --version <V> --commit <40-hex> --bundle <web-bundle-<web tag>.tar.zst> --out <dir> [--asset <file>]…
//   writes into <dir>: the bundle renamed (same bytes), each --asset by its base name, SOURCE.md, and SHA256SUMS over all of them.
// Seam R5: corepack yarn release:notes --version <V> --digest web=sha256:<64 hex> --digest headless=sha256:<64 hex> [--pin <file>]
//   prints the Markdown the release job appends to release-please's notes.
//   as01 the bundle is renamed to notestead-web-bundle-0.3.1-joplin3.7.21.tar.zst (no v), bytes unchanged; the build name is gone.
//   as02 SHA256SUMS lists every other file in <dir> once, sorted by name, and `sha256sum -c` (coreutils, independent) accepts it.
//   as03 SOURCE.md is the AGPL source offer: our canonical repository, the full release commit, tag vV, AGPL-3.0-or-later, the
//        unofficial notice, and the upstream repository with the pinned commit.
//   as-n1 NEG a bundle built for another web tag: exit 1, naming the expected name.
//   as-n2 NEG version 0.0.0-dev.abc1234: exit 64 (M1).   as-n3 NEG a short commit: exit 64.
//   nt01 the upstream line, exactly, from the pin.   nt02 both images by digest (ghcr.io/thescriptingguy/notestead-<kind>@sha256:…).
//   nt03 --pin changes the line (it is read, not a constant).
//   nt-n1 NEG a malformed digest: exit 64.   nt-n2 NEG no headless digest: exit 64.
import { afterAll, describe, expect, test } from '@jest/globals';
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { canonicalRepo, fakeCommit, makeBundle, noticeText, pin, scratch, sha256 } from '../../support/prepublish.ts';
import { repo, runRelease, shown } from '../../support/releaseCli.ts';

const s = scratch('m5s3-assets');
const commit = fakeCommit('m5s3-assets');
const version = '0.3.1';
// R-M5-S3 §4: the web tag without its v (v3.7.21 → joplin3.7.21).
const releaseName = `notestead-web-bundle-${version}-joplin${pin.web.tag.replace(/^v/, '')}.tar.zst`;
const digest = (seed: string): string => `sha256:${sha256(seed)}`;

const bundle = makeBundle(s, { commit });
const sbom = join(s.dir('sbom'), 'notestead-mcp.spdx.json');
writeFileSync(sbom, `${JSON.stringify({ spdxVersion: 'SPDX-2.3', name: 'fixture' })}\n`);

let outDir = '';
const assets = (): string => {
	if (outDir) return outDir;
	const out = s.dir('assets-out');
	const r = runRelease('release:assets', 'M5-AC6', ['--version', version, '--commit', commit, '--bundle', bundle.tarball, '--out', out, '--asset', sbom]);
	expect(shown(r, 0)).toEqual({ status: 0 });
	outDir = out;
	return out;
};

describe('M5-S3 release assets and notes', () => {
	afterAll(() => s.cleanup());

	describe('release:assets (M5-AC6)', () => {
		test('as01 the bundle is renamed (joplin3.7.21, no v), bytes unchanged', () => {
			expect(releaseName).toBe('notestead-web-bundle-0.3.1-joplin3.7.21.tar.zst');
			const out = assets();
			expect({
				renamed: existsSync(join(out, releaseName)) ? sha256(readFileSync(join(out, releaseName))) : 'missing',
				buildName: readdirSync(out).filter(f => /^web-bundle-/.test(f)),
			}).toEqual({ renamed: sha256(readFileSync(bundle.tarball)), buildName: [] });
		});

		test('as02 SHA256SUMS covers every asset, sorted, and sha256sum -c accepts it', () => {
			const out = assets();
			const lines = readFileSync(join(out, 'SHA256SUMS'), 'utf8').trim().split('\n');
			const names = lines.map(l => l.replace(/^[0-9a-f]{64} [ *]/, ''));
			const files = readdirSync(out).filter(f => f !== 'SHA256SUMS').sort();
			const check = spawnSync('sha256sum', ['--check', '--strict', 'SHA256SUMS'], { cwd: out, encoding: 'utf8' });
			expect({ names, sortedNames: [...names].sort(), files, has: [releaseName, 'SOURCE.md', 'notestead-mcp.spdx.json'].filter(n => !names.includes(n)), check: check.status, wellFormed: lines.every(l => /^[0-9a-f]{64} [ *]\S+$/.test(l)) })
				.toEqual({ names: files, sortedNames: files, files, has: [], check: 0, wellFormed: true });
		});

		test('as03 SOURCE.md is the source offer for this release and for the pinned upstream', () => {
			const text = readFileSync(join(assets(), 'SOURCE.md'), 'utf8');
			const want = [canonicalRepo, commit, `v${version}`, 'AGPL-3.0-or-later', noticeText, pin.web.repo.replace(/\.git$/, ''), pin.web.commit];
			expect(want.filter(w => !text.includes(w))).toEqual([]);
		});

		test('as-n1 NEG a bundle built for another web tag', () => {
			const other = makeBundle(s, { commit, fileName: 'web-bundle-v3.7.20.tar.zst' }).tarball;
			const r = runRelease('release:assets', 'M5-AC6', ['--version', version, '--commit', commit, '--bundle', other, '--out', s.dir('as-n1-out')]);
			expect({ status: r.status, names: r.output.includes(`web-bundle-${pin.web.tag}.tar.zst`) }).toEqual({ status: 1, names: true });
		});

		test.each([
			['as-n2', ['--version', '0.0.0-dev.abc1234', '--commit', commit]],
			['as-n3', ['--version', version, '--commit', commit.slice(0, 9)]],
		])('%s NEG a dev version or a short commit: exit 64', (id, args) => {
			const r = runRelease('release:assets', 'M5-AC6', [...args, '--bundle', bundle.tarball, '--out', s.dir(`${id}-out`)]);
			expect(shown(r, 64)).toEqual({ status: 64 });
		});
	});

	const upstreamLine = (p: { web: { tag: string; commit: string }; cli: { version: string }; server: { image: string; tag: string }; syncVersion: number }): string =>
		`Upstream: web \`${p.web.tag}\` (\`${p.web.commit.slice(0, 9)}\`), CLI \`${p.cli.version}\`, tested with \`${p.server.image.replace(/^docker\.io\//, '')}:${p.server.tag}\`, syncVersion ${p.syncVersion}`;

	describe('release:notes (M5-AC6)', () => {
		const web = digest('web');
		const headless = digest('headless');
		const notes = (extra: string[] = []): string => {
			const r = runRelease('release:notes', 'M5-AC6', ['--version', version, '--digest', `web=${web}`, '--digest', `headless=${headless}`, ...extra]);
			expect(shown(r, 0)).toEqual({ status: 0 });
			return r.stdout;
		};

		test('nt01 the upstream line, exactly, from the pin', () => {
			const p = JSON.parse(readFileSync(join(repo, 'upstream', 'joplin-version.json'), 'utf8')) as Parameters<typeof upstreamLine>[0];
			expect(upstreamLine(p)).toBe('Upstream: web `v3.7.21` (`e41516e66`), CLI `3.7.1`, tested with `joplin/server:3.7.2`, syncVersion 3');
			expect(notes().split('\n').map(l => l.trim())).toContain(upstreamLine(p));
		});

		test('nt02 both images by digest', () => {
			const text = notes();
			expect([`ghcr.io/thescriptingguy/notestead-web@${web}`, `ghcr.io/thescriptingguy/notestead-headless@${headless}`].filter(r => !text.includes(r))).toEqual([]);
		});

		test('nt03 the line follows --pin', () => {
			const p = JSON.parse(readFileSync(join(repo, 'upstream', 'joplin-version.json'), 'utf8')) as Parameters<typeof upstreamLine>[0] & Record<string, unknown>;
			const changed = { ...p, web: { ...p.web, tag: 'v3.7.99', commit: 'abcdef0123456789abcdef0123456789abcdef01' }, cli: { ...p.cli, version: '3.7.9' }, server: { ...p.server, tag: '3.7.5' } };
			const file = join(s.dir('nt03'), 'joplin-version.json');
			writeFileSync(file, JSON.stringify(changed));
			expect(notes(['--pin', file]).split('\n').map(l => l.trim())).toContain(upstreamLine(changed));
		});

		test.each([
			['nt-n1', ['--digest', 'web=sha256:abc', '--digest', `headless=${headless}`]],
			['nt-n2', ['--digest', `web=${web}`]],
		])('%s NEG a malformed or missing digest: exit 64', (_id, args) => {
			expect(shown(runRelease('release:notes', 'M5-AC6', ['--version', version, ...args]), 64)).toEqual({ status: 64 });
		});
	});
});
