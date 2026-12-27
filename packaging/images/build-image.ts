// The release image recipe (M5-S1 G6; ADR-0006 R-M5-S1 §4): builds the `web` or `headless` image from the repository's Containerfiles and
// passes every label's value as a build argument, from one source (build-args.ts). The contract rows rc01 to rc03 and the release
// workflow (M5-S3) use it.
//   node packaging/images/build-image.ts <web|headless> --tag <ref> [--bundle <artifact dir>] [--version <X.Y.Z>] [--engine podman|docker]
//   node packaging/images/build-image.ts <web|headless> --tag <ref> --oci-out <archive> [--skip-local] [...]
//     also writes the per-arch OCI archive with BuildKit's SBOM and provenance attestations (M5-S2, ADR-0006 R-M5-S2 §4): a second build
//     with `docker buildx` on the runner's own arch, `--output type=oci`, never a push. --skip-local builds only that archive (CI's
//     images.yml: the tag is then just the archive's name).
//   node packaging/images/build-image.ts <web|headless> --print-build-args [--version <X.Y.Z>]     (NAME=value lines, for buildx)
// `web` needs --bundle: the directory `web-build package` wrote (the tarball, bundle-manifest.json and SHA256SUMS), which is imported
// (checked and unpacked) into a dist that becomes the Containerfile's `dist` build context.
// Exit 0: built. 64: a wrong call. 1: a build failure.
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { buildArgs, kinds, root } from './build-args.ts';
import type { Kind } from './build-args.ts';

const usage = 'usage: node packaging/images/build-image.ts <web|headless> --tag <ref> [--bundle <artifact dir>] [--version <X.Y.Z>] [--engine podman|docker] [--oci-out <archive> [--skip-local]]\n       node packaging/images/build-image.ts <web|headless> --print-build-args [--version <X.Y.Z>]';

const fail = (message: string): never => {
	process.stderr.write(`build-image: ${message}\n${usage}\n`);
	return process.exit(64);
};

const argv = process.argv.slice(2);
const kind = argv[0] as Kind;
if (!kinds.includes(kind)) fail(`the first argument is the image kind, ${kinds.join(' or ')}`);
const flags = new Map<string, string>();
for (let i = 1; i < argv.length; i++) {
	const a = argv[i];
	if (a === '--print-build-args' || a === '--skip-local') flags.set(a, '1');
	else if (['--tag', '--bundle', '--version', '--engine', '--oci-out'].includes(a) && argv[i + 1] !== undefined) flags.set(a, argv[++i]);
	else fail(`unexpected argument ${JSON.stringify(a)}`);
}

const { args, dirty } = buildArgs(kind, flags.get('--version'));
if (flags.has('--print-build-args')) {
	for (const [name, value] of Object.entries(args)) process.stdout.write(`${name}=${value}\n`);
	process.exit(0);
}
const tag = flags.get('--tag') ?? fail('--tag <ref> is required');
if (dirty) process.stderr.write('build-image: warning: the working tree is dirty; a release image is built from a clean checkout (the revision label names HEAD)\n');
const engine = flags.get('--engine') ?? process.env.NOTESTEAD_CONTAINER_ENGINE ?? 'podman';

const run = (cmd: string, cmdArgs: string[], timeoutMs: number): void => {
	process.stdout.write(`+ ${cmd} ${cmdArgs.map(a => (/\s/.test(a) ? JSON.stringify(a) : a)).join(' ')}\n`);
	const r = spawnSync(cmd, cmdArgs, { cwd: root, stdio: 'inherit', timeout: timeoutMs, killSignal: 'SIGKILL' });
	if (r.status !== 0) {
		process.stderr.write(`build-image: ${cmd} ${cmdArgs[0]} failed (exit ${r.status}, signal ${r.signal})\n`);
		process.exit(1);
	}
};

const buildArgFlags = Object.entries(args).flatMap(([name, value]) => ['--build-arg', `${name}=${value}`]);

// The one pinned BuildKit and SPDX scanner (R-M5-S2 §4): both by digest, so the SBOM's generator never floats. Change them together; see
// the digests' own lookup (docs/delivery/ci-images.md).
const buildkitImage = 'docker.io/moby/buildkit@sha256:806a47f64ca083ba5729962932a9a5221cce2caf09948e20e671161835091f0c'; // v0.35.2
const builder = 'notestead-oci';
const ociOut = flags.get('--oci-out');
const skipLocal = flags.has('--skip-local');
if (skipLocal && ociOut === undefined) fail('--skip-local needs --oci-out <archive>');
const arch = process.arch === 'arm64' ? 'arm64' : 'amd64';

// A native, single-platform BuildKit build to a local OCI archive: SBOM (scanner pinned by digest) and max-mode provenance, no push.
// podman reads the context's `.containerignore`; `docker buildx` ignores it and reads only `.dockerignore` or `<Containerfile>.dockerignore`
// (next to the file given to -f). So the build runs from a temporary copy of the Containerfile with `<name>.dockerignore` written from the
// context's `.containerignore`: one list of exclusions for both builds, with no second file in the repository to drift.
const buildOci = (containerfile: string, context: string, extra: string[]): void => {
	const docker = process.env.NOTESTEAD_BUILDX_ENGINE ?? 'docker';
	const have = spawnSync(docker, ['buildx', 'inspect', builder], { stdio: 'ignore', timeout: 60_000, killSignal: 'SIGKILL' });
	if (have.status !== 0) run(docker, ['buildx', 'create', '--name', builder, '--driver', 'docker-container', '--driver-opt', `image=${buildkitImage}`, '--bootstrap'], 15 * 60_000);
	mkdirSync(dirname(resolve(ociOut as string)), { recursive: true });
	const ignoreSource = join(context, '.containerignore');
	const work = mkdtempSync(join(tmpdir(), 'nst-buildx-'));
	try {
		const file = join(work, 'Containerfile');
		copyFileSync(containerfile, file);
		if (existsSync(ignoreSource)) copyFileSync(ignoreSource, `${file}.dockerignore`);
		run(docker, ['buildx', 'build', '--builder', builder, '--platform', `linux/${arch}`, '-f', file, ...buildArgFlags, ...extra,
			'--attest', 'type=sbom,generator=docker/buildkit-syft-scanner@sha256:a190379321cf51fba8c284a1834555b55e7bf58d577d574db23370461defc430',
			'--attest', 'type=provenance,mode=max',
			'--output', `type=oci,dest=${resolve(ociOut as string)},name=${tag}`, context], 45 * 60_000);
	} finally {
		rmSync(work, { recursive: true, force: true });
	}
};

if (kind === 'headless') {
	const containerfile = join(root, 'packages', 'headless', 'Containerfile');
	if (!skipLocal) run(engine, ['build', '-f', containerfile, ...buildArgFlags, '-t', tag, root], 45 * 60_000);
	if (ociOut !== undefined) buildOci(containerfile, root, []);
} else {
	const bundle = flags.get('--bundle') ?? fail('the web image needs --bundle <artifact dir> (the output of `web-build package`)');
	if (!existsSync(resolve(bundle))) fail(`--bundle ${bundle} does not exist`);
	const work = mkdtempSync(join(tmpdir(), 'nst-image-dist-'));
	try {
		const dist = join(work, 'dist');
		run('corepack', ['yarn', 'workspace', 'web-build', 'import', resolve(bundle), '--out', dist, ...(process.env.JOPLIN_UPSTREAM_DIR ? ['--upstream', process.env.JOPLIN_UPSTREAM_DIR] : [])], 15 * 60_000);
		const containerfile = join(root, 'deploy', 'web', 'Containerfile');
		const context = join(root, 'deploy', 'web');
		if (!skipLocal) run(engine, ['build', '-f', containerfile, '--build-context', `dist=${dist}`, ...buildArgFlags, '-t', tag, context], 30 * 60_000);
		if (ociOut !== undefined) buildOci(containerfile, context, ['--build-context', `dist=${dist}`]);
	} finally {
		rmSync(work, { recursive: true, force: true });
	}
}
process.stdout.write(`build-image: built ${tag} (${kind}) at revision ${args.IMAGE_REVISION}${dirty ? ' (dirty tree)' : ''}${ociOut ? `, OCI archive ${resolve(ociOut)}` : ''}\n`);
