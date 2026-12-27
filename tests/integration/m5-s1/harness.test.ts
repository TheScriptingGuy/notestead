// Harness self-tests for M5-S1 (docs/test-plans/M5-S1.md §Harness). They pass before the gate exists, so a RED gate row fails
// because the gate is missing or wrong, never because a fixture is malformed.
//   hx01  the npm base tarball installs offline into an empty directory and passes QA's M5-S7 oracle (checkInstalledBin: a JS bin,
//         --help with no TypeScript loader, the npm shim); the (f) NEG fixtures fail that oracle (ts-bin; ts-loaded or help-run).
//   hx02  the bundle fixture is the `web-build package` layout: the tar.zst holds exactly the manifest's files with those
//         sha256s, and SHA256SUMS lists the tarball and the manifest with their sha256s.
//   hx03  the OCI archive fixture is a consistent OCI layout: index.json names the reference; the manifest's config and layer
//         digests and sizes are their blobs'; diff_ids are the sha256 of the uncompressed layers; a whiteout is an empty
//         `.wh.` file in the upper layer. (Its format was taken from `podman save --format oci-archive`, podman 5.4.)
//   hx04  the fake upstream is a git repository whose commit holds the icon, screenshot and ImageSources files (the git object
//         store the gate is pointed at), and the upstream commit is not in this repository.
import { afterAll, describe, expect, jest, test } from '@jest/globals';
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { gunzipSync, zstdDecompressSync } from 'node:zlib';
import { checkInstalledBin, npmInstallTarball, npmScratch } from '../../support/npmPackage.ts';
import { fakeCommit, fakeUpstream, makeBundle, makeNpmTarball, makeOciArchive, scratch, sha256 } from '../../support/prepublish.ts';

jest.setTimeout(10 * 60_000);

const s = scratch('harness');

const tarList = (data: Buffer): string[] => {
	const r = spawnSync('tar', ['--list', '--file=-'], { input: data, encoding: 'utf8', timeout: 60_000, killSignal: 'SIGKILL' });
	if (r.status !== 0) throw new Error(`tar --list: ${r.stderr}`);
	return r.stdout.split('\n').filter(l => l !== '').map(l => l.replace(/^\.\//, '')).sort();
};
const tarRead = (data: Buffer, member: string): Buffer => {
	const r = spawnSync('tar', ['--extract', '--to-stdout', '--file=-', member], { input: data, timeout: 60_000, killSignal: 'SIGKILL', maxBuffer: 64 * 1024 * 1024 });
	if (r.status !== 0) throw new Error(`tar --extract ${member}: ${String(r.stderr)}`);
	return r.stdout;
};

describe('M5-S1 harness self-tests (integration)', () => {
	afterAll(() => s.cleanup());

	test('hx01 the npm base installs offline and passes the M5-S7 oracle; the (f) fixtures fail it', async () => {
		const npm = npmScratch('m5s1-hx01');
		try {
			const check = async (tgz: string, label: string): Promise<string[]> => {
				const into = npm.dir(label);
				mkdirSync(into, { recursive: true });
				const pkgDir = await npmInstallTarball(tgz, into, npm, { packageName: 'notestead-mcp', offline: true });
				return checkInstalledBin(into, pkgDir, 'notestead-mcp', npm).failures.map(f => f.split(':')[0]);
			};
			const base = await check(makeNpmTarball(s), 'base');
			const tsBin = await check(makeNpmTarball(s, { manifest: { bin: 'cli.ts', files: ['cli.ts', 'LICENSE', 'README.md'] }, files: { 'cli.mjs': null, 'cli.ts': '#!/usr/bin/env node\nconst a: string = process.argv[2] ?? \'\';\nprocess.stdout.write(`notestead-mcp ${a}\\n`);\n' } }), 'tsbin');
			const tsDep = await check(makeNpmTarball(s, { manifest: { files: ['cli.mjs', 'lib.ts', 'LICENSE', 'README.md'] }, files: { 'cli.mjs': '#!/usr/bin/env node\nimport { v } from \'./lib.ts\';\nprocess.stdout.write(`notestead-mcp ${v}\\n`);\n', 'lib.ts': 'export const v: string = \'1\';\n' } }), 'tsdep');
			expect({ base, tsBin: tsBin.includes('ts-bin'), tsDep: tsDep.some(f => f === 'help-run' || f === 'ts-loaded') }).toEqual({ base: [], tsBin: true, tsDep: true });
		} finally {
			npm.remove();
		}
	});

	test('hx02 the bundle fixture holds exactly its manifest\'s files, and SHA256SUMS matches', () => {
		const b = makeBundle(s, { commit: fakeCommit('hx02') });
		const tar = zstdDecompressSync(readFileSync(b.tarball));
		const manifest = JSON.parse(readFileSync(b.manifest, 'utf8')) as { notestead: { commit: string; dirty: boolean }; files: { path: string; sha256: string; size: number }[] };
		expect(tarList(tar)).toEqual(manifest.files.map(f => f.path).sort());
		for (const f of manifest.files) expect({ path: f.path, sha256: sha256(tarRead(tar, f.path)) }).toEqual({ path: f.path, sha256: f.sha256 });
		const sums = readFileSync(join(b.dir, 'SHA256SUMS'), 'utf8').trim().split('\n').map(l => l.split('  ')).map(([h, f]) => ({ f, ok: h === sha256(readFileSync(join(b.dir, f))) }));
		expect(sums.map(x => x.ok)).toEqual([true, true]);
		expect(manifest.notestead).toEqual({ commit: fakeCommit('hx02'), dirty: false });
	});

	test('hx03 the OCI archive fixture is a consistent OCI layout', () => {
		const archive = makeOciArchive(s, { ref: 'ghcr.io/thescriptingguy/notestead-web:hx03', labels: { a: 'b' }, layers: [{ files: { 'x/y.txt': 'y' } }, { files: {}, whiteouts: ['x/y.txt'] }] });
		const raw = readFileSync(archive);
		const read = (member: string): Buffer => tarRead(raw, member);
		const index = JSON.parse(read('index.json').toString()) as { manifests: { digest: string; size: number; annotations: Record<string, string> }[] };
		const blob = (digest: string): Buffer => read(`blobs/sha256/${digest.replace('sha256:', '')}`);
		const m = index.manifests[0];
		const manifestBytes = blob(m.digest);
		const manifest = JSON.parse(manifestBytes.toString()) as { config: { digest: string; size: number }; layers: { digest: string; size: number }[] };
		const configBytes = blob(manifest.config.digest);
		const config = JSON.parse(configBytes.toString()) as { config: { Labels: Record<string, string> }; rootfs: { diff_ids: string[] } };
		const layers = manifest.layers.map(l => ({ l, bytes: blob(l.digest) }));
		expect({
			ref: m.annotations['org.opencontainers.image.ref.name'],
			manifest: [sha256(manifestBytes) === m.digest.slice(7), manifestBytes.length === m.size],
			config: [sha256(configBytes) === manifest.config.digest.slice(7), configBytes.length === manifest.config.size],
			layers: layers.map(({ l, bytes }) => [sha256(bytes) === l.digest.slice(7), bytes.length === l.size]),
			diffIds: layers.map(({ bytes }) => `sha256:${sha256(gunzipSync(bytes))}`),
			labels: config.config.Labels,
			upper: tarList(gunzipSync(layers[1].bytes)),
			whiteoutEmpty: tarRead(gunzipSync(layers[1].bytes), 'x/.wh.y.txt').length,
		}).toEqual({
			ref: 'ghcr.io/thescriptingguy/notestead-web:hx03',
			manifest: [true, true],
			config: [true, true],
			layers: [[true, true], [true, true]],
			diffIds: config.rootfs.diff_ids,
			labels: { a: 'b' },
			upper: ['x/', 'x/.wh.y.txt'],
			whiteoutEmpty: 0,
		});
	});

	test('hx04 the fake upstream commit holds the three file classes and is not a commit of this repository', () => {
		const u = fakeUpstream(s);
		const show = (path: string): string => sha256(spawnSync('git', ['-C', u.dir, 'cat-file', 'blob', `${u.commit}:${path}`], { timeout: 30_000, killSignal: 'SIGKILL' }).stdout);
		const ours = spawnSync('git', ['cat-file', '-t', u.commit], { encoding: 'utf8', timeout: 30_000, killSignal: 'SIGKILL' });
		expect({
			icon: show(u.icon.path) === sha256(u.icon.bytes),
			screenshot: show(u.screenshot.path) === sha256(u.screenshot.bytes),
			imageSource: show(u.imageSource.path) === sha256(u.imageSource.bytes),
			notInOurRepo: ours.status !== 0,
		}).toEqual({ icon: true, screenshot: true, imageSource: true, notInOurRepo: true });
	});
});
