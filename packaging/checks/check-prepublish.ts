// The pre-publish gate (M5-S1; ADR-0006 R-M5-S1 §1; M5.md M5-AC1 (a)-(g), M5-AC2; docs/test-plans/M5-S1.md seams G1, G2):
//   corepack yarn check:prepublish <npm|bundle|web-image|headless-image> <path> [--bundle <tar.zst>] [--upstream-repo <git URL or repository>
//     --upstream-commit <sha>]
// One finding per line, `M5-AC1 (<a-g>): ...` or `M5-AC2 (<id>): ...`. Exit 0: no finding. Exit 1: findings (or an upstream that cannot
// be read: rule (a) never skips). Exit 64: a wrong call. It imports nothing from tests/ or packages/; Node's type stripping runs it.
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { UsageError, isReleaseVersion, readPin, repoLicenseSha, repoRoot } from './common.ts';
import { checkBundle, checkHeadlessImage, checkNpm, checkWebImage } from './kinds.ts';
import type { Context } from './kinds.ts';
import { UpstreamError, overlayPaths, readOverlayRules, upstreamHashes } from './upstream.ts';

const kinds = ['npm', 'bundle', 'web-image', 'headless-image'];
const usage = `usage: corepack yarn check:prepublish <${kinds.join('|')}> <path> [--bundle <tar.zst>] [--upstream-repo <git URL or repository> --upstream-commit <sha>] [--release-version <X.Y.Z|X.Y.Z-rc.N>]
  npm <tgz>                    the npm tarball
  bundle <tar.zst>             the web bundle (bundle-manifest.json sits beside it)
  web-image <oci-archive>      a \`podman save --format oci-archive\` file; --bundle <tar.zst> is required
  headless-image <oci-archive> the same`;

interface Args {
	kind: string;
	path: string;
	bundle?: string;
	upstreamRepo?: string;
	upstreamCommit?: string;
	releaseVersion?: string;
}

const parse = (argv: string[]): Args => {
	const positional: string[] = [];
	const flags: Record<string, string> = {};
	for (let i = 0; i < argv.length; i++) {
		const a = argv[i];
		if (a === '--bundle' || a === '--upstream-repo' || a === '--upstream-commit' || a === '--release-version') {
			const value = argv[i + 1];
			if (value === undefined || value.startsWith('--')) throw new UsageError(`${a} needs a value`);
			flags[a] = value;
			i++;
		} else if (a.startsWith('--')) throw new UsageError(`unknown option ${a}`);
		else positional.push(a);
	}
	const [kind, path, ...extra] = positional;
	if (kind === undefined) throw new UsageError('no arguments');
	if (!kinds.includes(kind)) throw new UsageError(`unknown kind ${JSON.stringify(kind)}; the kinds are ${kinds.join(', ')}`);
	if (path === undefined) throw new UsageError(`${kind} needs a path`);
	if (extra.length > 0) throw new UsageError(`unexpected argument ${JSON.stringify(extra[0])}`);
	if (!existsSync(path)) throw new UsageError(`${path} does not exist`);
	if (kind === 'web-image') {
		if (flags['--bundle'] === undefined) throw new UsageError('web-image needs --bundle <tar.zst>: rule M5-AC2 compares the image with its bundle');
		if (!existsSync(flags['--bundle'])) throw new UsageError(`--bundle ${flags['--bundle']} does not exist`);
	}
	const releaseVersion = flags['--release-version'];
	if (releaseVersion !== undefined && !isReleaseVersion(releaseVersion)) throw new UsageError(`--release-version ${JSON.stringify(releaseVersion)} is not a release version (X.Y.Z or X.Y.Z-rc.N; a dev version or a v prefix is refused)`);
	return { kind, path: resolve(path), bundle: flags['--bundle'] && resolve(flags['--bundle']), upstreamRepo: flags['--upstream-repo'], upstreamCommit: flags['--upstream-commit'], releaseVersion };
};

const main = async (argv: string[]): Promise<number> => {
	let args: Args;
	try {
		args = parse(argv);
	} catch (error) {
		if (!(error instanceof UsageError)) throw error;
		process.stderr.write(`check:prepublish: ${error.message}\n${usage}\n`);
		return 64;
	}
	const pin = readPin();
	const ctx: Context = { root: repoRoot, pin, licenseSha: repoLicenseSha(), ...(args.releaseVersion === undefined ? {} : { releaseVersion: args.releaseVersion }) };
	try {
		ctx.upstream = await upstreamHashes({ repo: args.upstreamRepo ?? pin.web.repo, commit: args.upstreamCommit ?? pin.web.commit }, overlayPaths(readOverlayRules(repoRoot)));
	} catch (error) {
		if (!(error instanceof UpstreamError)) throw error;
		ctx.upstreamError = error.message;
	}
	try {
		const findings = args.kind === 'npm' ? await checkNpm(args.path, ctx)
			: args.kind === 'bundle' ? await checkBundle(args.path, ctx)
				: args.kind === 'web-image' ? await checkWebImage(args.path, args.bundle as string, ctx)
					: await checkHeadlessImage(args.path, ctx);
		for (const line of [...new Set(findings.lines)]) process.stdout.write(`${line}\n`);
		process.stdout.write(`check:prepublish ${args.kind}: ${findings.lines.length === 0 ? 'OK, no finding' : `${new Set(findings.lines).size} finding(s)`}\n`);
		return findings.lines.length === 0 ? 0 : 1;
	} catch (error) {
		if (error instanceof UsageError) {
			process.stderr.write(`check:prepublish: ${error.message}\n`);
			return 64;
		}
		throw error;
	}
};

main(process.argv.slice(2)).then(code => {
	process.exitCode = code;
}, (error: unknown) => {
	process.stderr.write(`check:prepublish: error: ${error instanceof Error ? error.stack ?? error.message : String(error)}\n`);
	process.exitCode = 1;
});
