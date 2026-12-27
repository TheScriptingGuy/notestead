// Harness for the M5-S1 pre-publish gate (docs/test-plans/M5-S1.md; M5.md M5-AC1, M5-AC2; ADR-0006 R-M5 §1, R-M5-S7 §8, §12;
// ADR-0010). The gate is the product (`corepack yarn check:prepublish <kind> <path> …`, CI's code in packaging/checks/); this module
// is the judge's side: it builds the artifacts the gate reads, runs the gate as a user does, and reads its verdict.
//   - Fixtures are made at test time in a scratch directory from a passing base, with one change per NEG, so each rule's fixture
//     differs from the passing control in that one respect.
//   - Images are OCI archives written by hand (the layout `podman save --format oci-archive` writes; checked against podman 5.4
//     on 2026-12-27: gzip layers, the full reference in index.json's `org.opencontainers.image.ref.name`). No container engine is
//     needed, so these rows run in ci.yml's integration layer, which starts no container.
//   - The upstream files rule (a) compares against come from a throwaway git repository made here, passed with --upstream-repo and
//     --upstream-commit (Q3 of the plan): nothing upstream is copied into this repository.
// Shared by Jest (CommonJS through ts-jest): no __dirname, no import.meta.
import { spawnSync } from 'node:child_process';
import type { SpawnSyncReturns } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { gzipSync, zstdCompressSync } from 'node:zlib';
import { findRepoRoot } from './repoRoot.ts';

export const repo = findRepoRoot();
export const repoLicense = (): Buffer => readFileSync(join(repo, 'LICENSE'));
export const canonicalRepo = 'https://github.com/TheScriptingGuy/notestead';
// The URL `provenance.ts` derives from the maintainer's SSH alias remote `git@github-notestead:TheScriptingGuy/notestead.git`
// (STATUS "before M5 pre-publish"): a host that does not exist.
export const aliasRepo = 'https://github-notestead/TheScriptingGuy/notestead';
export const noticeText = 'Notestead for Joplin (unofficial, not affiliated with Joplin or JOPLIN SAS)';
export const pin = JSON.parse(readFileSync(join(repo, 'upstream', 'joplin-version.json'), 'utf8')) as {
	minor: string;
	web: { repo: string; tag: string; commit: string };
	cli: { version: string };
	server: { tag: string };
	syncVersion: number;
};
export const labelPrefix = 'io.github.thescriptingguy.notestead.';
export const devMarkerFile = 'notestead-dev-build.txt';
export const noticesFile = 'third-party-notices.txt';

export const sha256 = (data: Buffer | string): string => createHash('sha256').update(data).digest('hex');
// A deterministic fake 40-hex commit for fixtures (never a real commit of any repository).
export const fakeCommit = (seed: string): string => sha256(`m5s1-${seed}`).slice(0, 40);

// ---- Scratch ----

export interface Scratch {
	root: string;
	dir: (name: string) => string;
	cleanup: () => void;
}

export const scratch = (label: string): Scratch => {
	const root = mkdtempSync(join(tmpdir(), `nst-m5s1-${label}-`));
	return {
		root,
		dir: (name: string) => {
			const d = mkdtempSync(join(root, `${name}-`));
			return d;
		},
		cleanup: () => rmSync(root, { recursive: true, force: true }),
	};
};

const run = (cmd: string, args: string[], cwd?: string, input?: Buffer): SpawnSyncReturns<Buffer> => {
	const r = spawnSync(cmd, args, { cwd, input, timeout: 120_000, killSignal: 'SIGKILL', maxBuffer: 256 * 1024 * 1024 });
	if (r.status !== 0) throw new Error(`${cmd} ${args.join(' ')} failed (exit ${r.status}, signal ${r.signal}): ${String(r.stderr).slice(0, 2000)}`);
	return r;
};

const writeTree = (root: string, files: Record<string, Buffer | string>): void => {
	for (const [path, content] of Object.entries(files)) {
		const target = join(root, ...path.split('/'));
		mkdirSync(dirname(target), { recursive: true });
		writeFileSync(target, content);
	}
};

// ---- The upstream stand-in (rule a) ----

export interface FakeUpstream {
	dir: string;
	commit: string;
	// One file of each class rule (a) names, and where it sits upstream.
	icon: { path: string; bytes: Buffer };
	screenshot: { path: string; bytes: Buffer };
	imageSource: { path: string; bytes: Buffer };
	// Upstream text that is not an icon, screenshot or replaced binary: rule (a) must not flag a copy of it.
	other: { path: string; bytes: Buffer };
}

const pseudoPng = (seed: string): Buffer => Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), createHash('sha512').update(seed).digest()]);

export const fakeUpstream = (s: Scratch): FakeUpstream => {
	const dir = s.dir('upstream');
	const icon = { path: 'packages/app-mobile/web/public/icons/icon-512.png', bytes: pseudoPng('upstream-icon') };
	const screenshot = { path: 'packages/app-mobile/web/public/screenshots/narrow-1.png', bytes: pseudoPng('upstream-screenshot') };
	const imageSource = { path: 'Assets/ImageSources/Android/ic_launcher.png', bytes: pseudoPng('upstream-image-source') };
	const other = { path: 'packages/app-mobile/web/public/robots.txt', bytes: Buffer.from('User-agent: *\n') };
	writeTree(dir, { [icon.path]: icon.bytes, [screenshot.path]: screenshot.bytes, [imageSource.path]: imageSource.bytes, [other.path]: other.bytes });
	const env = ['-c', 'user.name=qa', '-c', 'user.email=qa@example.invalid', '-c', 'commit.gpgsign=false'];
	run('git', ['init', '-q', dir]);
	run('git', [...env, 'add', '-A'], dir);
	run('git', [...env, 'commit', '-q', '-m', 'fake upstream for M5-S1'], dir);
	const commit = run('git', ['rev-parse', 'HEAD'], dir).stdout.toString().trim();
	return { dir, commit, icon, screenshot, imageSource, other };
};

export const upstreamArgs = (u: FakeUpstream): string[] => ['--upstream-repo', u.dir, '--upstream-commit', u.commit];

// ---- Running the gate ----

export interface GateRun {
	status: number | null;
	output: string;
	// The rule tags the findings carry, sorted and unique: `M5-AC1 (a)` … `M5-AC1 (g)`, `M5-AC2 (<id>)`.
	rules: string[];
}

const tagPattern = /^(M5-AC1 \([a-g]\)|M5-AC2 \([a-z-]+\)):/gm;

export const runGate = (args: string[], env: Record<string, string> = {}): GateRun => {
	const r = spawnSync('corepack', ['yarn', 'check:prepublish', ...args], {
		cwd: repo, encoding: 'utf8', timeout: 10 * 60_000, killSignal: 'SIGKILL', maxBuffer: 64 * 1024 * 1024,
		env: { ...process.env, NO_COLOR: '1', FORCE_COLOR: '0', ...env },
	});
	const output = `${r.stdout ?? ''}${r.stderr ?? ''}`;
	if (/Couldn't find a script named "check:prepublish"/.test(output)) {
		throw new Error('Missing feature (M5-AC1): the root package.json has no `check:prepublish` script (`corepack yarn check:prepublish <kind> <path>`, R-M5-S7 §8: packaging/checks/)');
	}
	if (r.signal) throw new Error(`check:prepublish was killed (${r.signal}) after 10 min: ${output.slice(-2000)}`);
	return { status: r.status, output, rules: [...new Set([...output.matchAll(tagPattern)].map(m => m[1]))].sort() };
};

// The verdict a row compares: exit code and rule tags (and the output, so a failing row shows what the gate said).
export const verdict = (g: GateRun): { status: number | null; rules: string[] } => ({ status: g.status, rules: g.rules });

// The lines of the output that carry `tag`.
export const findings = (g: GateRun, tag: string): string[] => g.output.split('\n').filter(l => l.startsWith(`${tag}:`));

// ---- npm tarballs ----

export interface NpmSpec {
	manifest?: Record<string, unknown>;
	// Replaces (string/Buffer) or removes (null) files of the base package, paths relative to package/.
	files?: Record<string, Buffer | string | null>;
	// The tarball's file name (default notestead-mcp-9.9.9-m5s1.tgz).
	fileName?: string;
}

export const npmVersion = '9.9.9-m5s1';

const cliSource = `#!/usr/bin/env node
// M5-S1 fixture bin (tests/support/prepublish.ts): --help and --version exit 0; anything else exits 64.
const arg = process.argv[2];
if (arg === '--version') {
	process.stdout.write('${npmVersion}\\n');
	process.exit(0);
}
if (arg === '--help') {
	process.stdout.write('usage: notestead-mcp [--help | --version]\\n');
	process.exit(0);
}
process.stderr.write('unknown argument\\n');
process.exit(64);
`;

export const npmBaseManifest = (): Record<string, unknown> => ({
	name: 'notestead-mcp',
	version: npmVersion,
	description: `${noticeText}: an M5-S1 gate fixture`,
	license: 'AGPL-3.0-or-later',
	repository: { type: 'git', url: `git+${canonicalRepo}.git`, directory: 'packages/mcp' },
	type: 'module',
	bin: 'cli.mjs',
	files: ['cli.mjs', 'LICENSE', 'README.md'],
});

export const npmBaseFiles = (): Record<string, Buffer | string> => ({
	'cli.mjs': cliSource,
	LICENSE: repoLicense(),
	'README.md': `# notestead-mcp (M5-S1 fixture)\n\n${noticeText}. Not a real package.\n`,
});

export const makeNpmTarball = (s: Scratch, spec: NpmSpec = {}): string => {
	const staging = s.dir('npm');
	const files: Record<string, Buffer | string | null> = { ...npmBaseFiles(), ...(spec.files ?? {}) };
	const manifest = { ...npmBaseManifest(), ...(spec.manifest ?? {}) };
	for (const [k, v] of Object.entries(manifest)) if (v === undefined) delete manifest[k];
	const present = Object.fromEntries(Object.entries(files).filter((e): e is [string, Buffer | string] => e[1] !== null));
	writeTree(join(staging, 'package'), { ...present, 'package.json': `${JSON.stringify(manifest, null, 2)}\n` });
	const out = join(s.dir('npm-out'), spec.fileName ?? `notestead-mcp-${npmVersion}.tgz`);
	run('tar', ['--create', '--gzip', '--file', out, '--owner=0', '--group=0', '--numeric-owner', '-C', staging, 'package']);
	return out;
};

// ---- source.html (QA's own minimal copy of the link shapes renderSourceOffer writes; not the product renderer) ----

export const sourceHtml = (opts: { ourRepo?: string; ourCommit: string; noticesLink?: boolean }): string => {
	const ours = opts.ourRepo ?? canonicalRepo;
	const up = pin.web.repo.replace(/\.git$/, '');
	const a = (href: string, text: string): string => `<a href="${href}">${text}</a>`;
	return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"/><title>Source code - Notestead for Joplin (unofficial)</title></head>
<body><main>
<h1>Source code of Notestead for Joplin (unofficial)</h1>
<p>${noticeText}. AGPL-3.0-or-later.</p>
<ul>
<li>Repository: ${a(up, up)}</li>
<li>Exact commit (${pin.web.tag}): ${a(`${up}/tree/${pin.web.commit}`, pin.web.commit)}</li>
<li>Licence: ${a(`${up}/blob/${pin.web.commit}/LICENSE`, 'AGPL-3.0-or-later')}</li>
</ul>
<ul>
<li>Repository: ${a(ours, ours)}</li>
<li>Exact commit: ${a(`${ours}/tree/${opts.ourCommit}`, opts.ourCommit)}</li>
<li>Build and overlay scripts: ${a(`${ours}/tree/${opts.ourCommit}/packages/web-build`, 'packages/web-build')}</li>
<li>Licence: ${a(`${ours}/blob/${opts.ourCommit}/LICENSE`, 'AGPL-3.0-or-later')}</li>
</ul>
<ul><li>${a('https://www.gnu.org/licenses/agpl-3.0.html', 'GNU Affero General Public License v3.0 (AGPL-3.0)')}</li></ul>
${opts.noticesLink === false ? '' : `<p>Third-party licence notices: ${a(`./${noticesFile}`, noticesFile)}</p>`}
</main></body></html>
`;
};

// ---- Web dist (inside the bundle tarball and the web image) ----

export const distBase = (commit: string): Record<string, Buffer | string> => ({
	'index.html': '<!DOCTYPE html><html><head><title>Notestead for Joplin (unofficial)</title></head><body><div id="root"></div></body></html>\n',
	'source.html': sourceHtml({ ourCommit: commit }),
	[noticesFile]: 'third-party notices of the M5-S1 fixture bundle: none (a fixture)\n',
	LICENSE: repoLicense(),
	'icons/icon-512.png': pseudoPng('notestead-placeholder-icon'),
	'manifest.json': '{"name":"Notestead for Joplin (unofficial)","short_name":"Notestead"}\n',
});

const applyChanges = (base: Record<string, Buffer | string>, changes: Record<string, Buffer | string | null> = {}): Record<string, Buffer | string> => {
	const merged: Record<string, Buffer | string | null> = { ...base, ...changes };
	return Object.fromEntries(Object.entries(merged).filter((e): e is [string, Buffer | string] => e[1] !== null));
};

// ---- Bundle tarball (the `web-build package` output layout: <name>.tar.zst, bundle-manifest.json, SHA256SUMS) ----

export interface BundleSpec {
	commit: string;
	dirty?: boolean;
	dist?: Record<string, Buffer | string | null>;
	fileName?: string;
	// Overrides of bundle-manifest.json's `notestead` block (for a manifest that disagrees with source.html).
	manifestCommit?: string;
}

export interface BundleFixture {
	dir: string;
	tarball: string;
	manifest: string;
}

export const bundleName = `web-bundle-${pin.web.tag}.tar.zst`;

export const makeBundle = (s: Scratch, spec: BundleSpec): BundleFixture => {
	const dist = s.dir('dist');
	const files = applyChanges(distBase(spec.commit), spec.dist);
	writeTree(dist, files);
	const paths = Object.keys(files).sort();
	const tar = run('tar', ['--create', '--file=-', `--directory=${dist}`, '--format=posix', '--owner=0', '--group=0', '--numeric-owner', '--mode=u=rwX,go=rX', ...paths]).stdout;
	const out = s.dir('bundle');
	const name = spec.fileName ?? bundleName;
	const tarball = join(out, name);
	writeFileSync(tarball, zstdCompressSync(tar));
	const manifest = {
		upstream: { repo: pin.web.repo, tag: pin.web.tag, commit: pin.web.commit },
		notestead: { commit: spec.manifestCommit ?? spec.commit, dirty: spec.dirty ?? false },
		files: paths.map(path => {
			const content = Buffer.isBuffer(files[path]) ? files[path] as Buffer : Buffer.from(files[path] as string);
			return { path, sha256: sha256(content), size: content.length };
		}),
	};
	const manifestText = `${JSON.stringify(manifest, null, '\t')}\n`;
	const manifestPath = join(out, 'bundle-manifest.json');
	writeFileSync(manifestPath, manifestText);
	const sums = [[name, sha256(readFileSync(tarball))], ['bundle-manifest.json', sha256(manifestText)]].sort(([x], [y]) => (x < y ? -1 : 1)).map(([f, h]) => `${h}  ${f}\n`).join('');
	writeFileSync(join(out, 'SHA256SUMS'), sums);
	return { dir: out, tarball, manifest: manifestPath };
};

// ---- OCI archives (images) ----

export interface Layer {
	files: Record<string, Buffer | string>;
	// Paths an upper layer deletes (an OCI whiteout, `.wh.<name>`).
	whiteouts?: string[];
}

export interface ImageSpec {
	ref: string;
	labels: Record<string, string>;
	layers: Layer[];
}

const blob = (dir: string, data: Buffer): { digest: string; size: number } => {
	const hex = sha256(data);
	writeFileSync(join(dir, 'blobs', 'sha256', hex), data);
	return { digest: `sha256:${hex}`, size: data.length };
};

export const makeOciArchive = (s: Scratch, spec: ImageSpec): string => {
	const layout = s.dir('oci');
	mkdirSync(join(layout, 'blobs', 'sha256'), { recursive: true });
	const layers: { digest: string; size: number }[] = [];
	const diffIds: string[] = [];
	for (const layer of spec.layers) {
		const root = s.dir('layer');
		const whiteouts = Object.fromEntries((layer.whiteouts ?? []).map(p => {
			const parts = p.split('/');
			return [[...parts.slice(0, -1), `.wh.${parts[parts.length - 1]}`].join('/'), ''];
		}));
		writeTree(root, { ...layer.files, ...whiteouts });
		const tops = readdirSync(root).sort();
		const tar = run('tar', ['--create', '--file=-', `--directory=${root}`, '--format=posix', '--owner=0', '--group=0', '--numeric-owner', ...tops]).stdout;
		diffIds.push(`sha256:${sha256(tar)}`);
		layers.push(blob(layout, gzipSync(tar)));
	}
	const config = Buffer.from(JSON.stringify({
		architecture: process.arch === 'arm64' ? 'arm64' : 'amd64',
		os: 'linux',
		config: { Labels: spec.labels },
		rootfs: { type: 'layers', diff_ids: diffIds },
	}));
	const configBlob = blob(layout, config);
	const manifest = Buffer.from(JSON.stringify({
		schemaVersion: 2,
		mediaType: 'application/vnd.oci.image.manifest.v1+json',
		config: { mediaType: 'application/vnd.oci.image.config.v1+json', ...configBlob },
		layers: layers.map(l => ({ mediaType: 'application/vnd.oci.image.layer.v1.tar+gzip', ...l })),
	}));
	const manifestBlob = blob(layout, manifest);
	writeFileSync(join(layout, 'index.json'), JSON.stringify({
		schemaVersion: 2,
		manifests: [{ mediaType: 'application/vnd.oci.image.manifest.v1+json', ...manifestBlob, annotations: { 'org.opencontainers.image.ref.name': spec.ref } }],
	}));
	writeFileSync(join(layout, 'oci-layout'), JSON.stringify({ imageLayoutVersion: '1.0.0' }));
	const out = join(s.dir('archive'), 'image.oci.tar');
	run('tar', ['--create', `--file=${out}`, `--directory=${layout}`, '--format=posix', 'blobs', 'index.json', 'oci-layout']);
	return out;
};

// The labels a release image carries (ADR-0006 "Artifact names and versioning"; M5-AC2), for `commit`.
export const releaseLabels = (commit: string, description = `${noticeText}: an M5-S1 gate fixture image`): Record<string, string> => ({
	'org.opencontainers.image.source': canonicalRepo,
	'org.opencontainers.image.revision': commit,
	'org.opencontainers.image.licenses': 'AGPL-3.0-or-later',
	'org.opencontainers.image.version': '9.9.9',
	'org.opencontainers.image.description': description,
	[`${labelPrefix}joplin.web-ref`]: pin.web.commit,
	[`${labelPrefix}joplin.web-tag`]: pin.web.tag,
	[`${labelPrefix}joplin.cli-version`]: pin.cli.version,
	[`${labelPrefix}joplin.minor`]: pin.minor,
	[`${labelPrefix}joplin.server-tested`]: pin.server.tag,
	[`${labelPrefix}joplin.sync-version`]: String(pin.syncVersion),
});

// Every AC2 label key both images carry (R-M5-S1 §4: each one an ARG/LABEL pair in both Containerfiles).
export const releaseLabelKeys = (): string[] => Object.keys(releaseLabels(fakeCommit('label-keys')));

export const webRoot = 'srv/www';
export const headlessRoot = 'app';

// R-M5-S1 §5: both images carry the repository's LICENSE at /licenses/LICENSE (channels.md §11); the web image also serves the
// bundle's copy at its web root (/srv/www/LICENSE → /LICENSE).
export const imageLicensePath = 'licenses/LICENSE';

// The image's /licenses/LICENSE: absent (null), replaced (a string or Buffer), else the repository's LICENSE.
const licenseFiles = (license: Buffer | string | null | undefined): Record<string, Buffer | string> => (license === null ? {} : { [imageLicensePath]: license ?? repoLicense() });

export interface WebImageSpec {
	commit: string;
	ref?: string;
	labels?: Record<string, string | null>;
	dist?: Record<string, Buffer | string | null>;
	// /licenses/LICENSE (see licenseFiles).
	license?: Buffer | string | null;
	extraLayers?: Layer[];
}

const mergeLabels = (base: Record<string, string>, changes: Record<string, string | null> = {}): Record<string, string> => {
	const merged: Record<string, string | null> = { ...base, ...changes };
	return Object.fromEntries(Object.entries(merged).filter((e): e is [string, string] => e[1] !== null));
};

const under = (root: string, files: Record<string, Buffer | string>): Record<string, Buffer | string> =>
	Object.fromEntries(Object.entries(files).map(([p, c]) => [`${root}/${p}`, c]));

export const webImageRef = 'ghcr.io/thescriptingguy/notestead-web:9.9.9';
export const headlessImageRef = 'ghcr.io/thescriptingguy/notestead-headless:9.9.9';

export const makeWebImage = (s: Scratch, spec: WebImageSpec): string => makeOciArchive(s, {
	ref: spec.ref ?? webImageRef,
	labels: mergeLabels(releaseLabels(spec.commit), spec.labels),
	layers: [
		{ files: { 'etc/caddy/Caddyfile': ':8080 {\n\troot * /srv/www\n\tfile_server\n}\n', ...licenseFiles(spec.license) } },
		{ files: under(webRoot, applyChanges(distBase(spec.commit), spec.dist)) },
		...(spec.extraLayers ?? []),
	],
});

export interface HeadlessImageSpec {
	commit: string;
	ref?: string;
	labels?: Record<string, string | null>;
	app?: Record<string, Buffer | string | null>;
	// /licenses/LICENSE (see licenseFiles).
	license?: Buffer | string | null;
	extraLayers?: Layer[];
}

// /app holds no LICENSE: R-M5-S1 §5 places the headless image's at /licenses/LICENSE only, so hi00 proves that is enough.
export const headlessBase = (): Record<string, Buffer | string> => ({
	'packages/headless/bin/supervisor.ts': '// M5-S1 fixture: not the real supervisor\n',
	'packages/mcp/package.json': `${JSON.stringify({ name: 'notestead-mcp', version: '9.9.9' })}\n`,
});

export const makeHeadlessImage = (s: Scratch, spec: HeadlessImageSpec): string => makeOciArchive(s, {
	ref: spec.ref ?? headlessImageRef,
	labels: mergeLabels(releaseLabels(spec.commit), spec.labels),
	layers: [
		{ files: { 'usr/local/bin/node': '#!/bin/sh\n# M5-S1 fixture: not node\n', ...licenseFiles(spec.license) } },
		{ files: under(headlessRoot, applyChanges(headlessBase(), spec.app)) },
		...(spec.extraLayers ?? []),
	],
});
