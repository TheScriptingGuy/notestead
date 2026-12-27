// The release image recipe (M5-S1 G6; ADR-0006 R-M5-S1 §4): builds the `web` or `headless` image from the repository's Containerfiles and
// passes every label's value as a build argument, from one source (build-args.ts). The contract rows rc01 to rc03 and the release
// workflow (M5-S3) use it.
//   node packaging/images/build-image.ts <web|headless> --tag <ref> [--bundle <artifact dir>] [--version <X.Y.Z>] [--engine podman|docker]
//   node packaging/images/build-image.ts <web|headless> --print-build-args [--version <X.Y.Z>]     (NAME=value lines, for buildx)
// `web` needs --bundle: the directory `web-build package` wrote (the tarball, bundle-manifest.json and SHA256SUMS), which is imported
// (checked and unpacked) into a dist that becomes the Containerfile's `dist` build context.
// Exit 0: built. 64: a wrong call. 1: a build failure.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { buildArgs, kinds, root } from './build-args.ts';
import type { Kind } from './build-args.ts';

const usage = 'usage: node packaging/images/build-image.ts <web|headless> --tag <ref> [--bundle <artifact dir>] [--version <X.Y.Z>] [--engine podman|docker]\n       node packaging/images/build-image.ts <web|headless> --print-build-args [--version <X.Y.Z>]';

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
	if (a === '--print-build-args') flags.set(a, '1');
	else if (['--tag', '--bundle', '--version', '--engine'].includes(a) && argv[i + 1] !== undefined) flags.set(a, argv[++i]);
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

if (kind === 'headless') {
	run(engine, ['build', '-f', join(root, 'packages', 'headless', 'Containerfile'), ...buildArgFlags, '-t', tag, root], 45 * 60_000);
} else {
	const bundle = flags.get('--bundle') ?? fail('the web image needs --bundle <artifact dir> (the output of `web-build package`)');
	if (!existsSync(resolve(bundle))) fail(`--bundle ${bundle} does not exist`);
	const work = mkdtempSync(join(tmpdir(), 'nst-image-dist-'));
	try {
		const dist = join(work, 'dist');
		run('corepack', ['yarn', 'workspace', 'web-build', 'import', resolve(bundle), '--out', dist, ...(process.env.JOPLIN_UPSTREAM_DIR ? ['--upstream', process.env.JOPLIN_UPSTREAM_DIR] : [])], 15 * 60_000);
		run(engine, ['build', '-f', join(root, 'deploy', 'web', 'Containerfile'), '--build-context', `dist=${dist}`, ...buildArgFlags, '-t', tag, join(root, 'deploy', 'web')], 30 * 60_000);
	} finally {
		rmSync(work, { recursive: true, force: true });
	}
}
process.stdout.write(`build-image: built ${tag} (${kind}) at revision ${args.IMAGE_REVISION}${dirty ? ' (dirty tree)' : ''}\n`);
