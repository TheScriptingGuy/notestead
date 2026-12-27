// The image checks (M5-S2; ADR-0006 R-M5-S2; docs/test-plans/M5-S2.md seam I1):
//   corepack yarn check:image inspect <web|headless> <oci-archive> --base <oci-archive> [--secret-allowlist <json>]
//   corepack yarn check:image index <oci-archive> [--platforms <linux/amd64,linux/arm64>]
//   corepack yarn check:image sbom <spdx.json | oci-archive> --workspace <name> [--platform linux/<arch>]
//   corepack yarn check:image containerfile headless <Containerfile>
// One finding per line, `M5-AC4 (<id>): ...`, `M5-AC5 (<id>): ...` or `M5-AC20 (<id>): ...`; all findings are reported. Exit 0: none.
// Exit 1: findings. Exit 64: a wrong call. It imports nothing from tests/ or packages/; Node's type stripping runs it.
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { UsageError } from './common.ts';
import { checkContainerfile } from './image-containerfile.ts';
import { checkIndex, defaultPlatforms, parsePlatforms } from './image-index.ts';
import { inspectImage } from './image-inspect.ts';
import { checkClosure } from './image-sbom.ts';

const usage = `usage: corepack yarn check:image <inspect|index|sbom|containerfile> ...
  inspect <web|headless> <oci-archive> --base <oci-archive> [--secret-allowlist <json>]
  index <oci-archive> [--platforms <linux/amd64,linux/arm64>]
  sbom <spdx.json | oci-archive> --workspace <name> [--platform linux/<arch>]
  containerfile headless <Containerfile>`;

const valueFlags: Record<string, string[]> = {
	inspect: ['--base', '--secret-allowlist'],
	index: ['--platforms'],
	sbom: ['--workspace', '--platform'],
	containerfile: [],
};

const parse = (argv: string[]): { sub: string; positional: string[]; flags: Record<string, string> } => {
	const [sub, ...rest] = argv;
	if (sub === undefined) throw new UsageError('no subcommand');
	if (!(sub in valueFlags)) throw new UsageError(`unknown subcommand ${JSON.stringify(sub)}`);
	const positional: string[] = [];
	const flags: Record<string, string> = {};
	for (let i = 0; i < rest.length; i++) {
		const a = rest[i];
		if (valueFlags[sub].includes(a)) {
			const value = rest[i + 1];
			if (value === undefined || value.startsWith('--')) throw new UsageError(`${a} needs a value`);
			flags[a] = value;
			i++;
		} else if (a.startsWith('--')) throw new UsageError(`unknown option ${a} for ${sub}`);
		else positional.push(a);
	}
	return { sub, positional, flags };
};

const need = (positional: string[], n: number, what: string): void => {
	if (positional.length < n) throw new UsageError(`${what} is missing`);
	if (positional.length > n) throw new UsageError(`unexpected argument ${JSON.stringify(positional[n])}`);
};

const run = async (argv: string[]): Promise<string[]> => {
	const { sub, positional, flags } = parse(argv);
	if (sub === 'inspect') {
		need(positional, 2, 'the kind and the archive');
		const [kind, archive] = positional;
		if (kind !== 'web' && kind !== 'headless') throw new UsageError(`unknown kind ${JSON.stringify(kind)}; the kinds are web, headless`);
		if (flags['--base'] === undefined) throw new UsageError('inspect needs --base <oci-archive>: M5-AC5 compares our labels with the base image\'s');
		if (!existsSync(archive)) throw new UsageError(`${archive} does not exist`);
		if (!existsSync(flags['--base'])) throw new UsageError(`--base ${flags['--base']} does not exist`);
		return inspectImage(kind, resolve(archive), resolve(flags['--base']), flags['--secret-allowlist'] && resolve(flags['--secret-allowlist']));
	}
	if (sub === 'index') {
		need(positional, 1, 'the archive');
		if (!existsSync(positional[0])) throw new UsageError(`${positional[0]} does not exist`);
		return checkIndex(resolve(positional[0]), flags['--platforms'] === undefined ? defaultPlatforms : parsePlatforms(flags['--platforms']));
	}
	if (sub === 'sbom') {
		need(positional, 1, 'the SBOM or archive');
		if (flags['--workspace'] === undefined) throw new UsageError('sbom needs --workspace <name>');
		return checkClosure(resolve(positional[0]), flags['--workspace'], flags['--platform']);
	}
	need(positional, 2, 'the kind and the Containerfile');
	return checkContainerfile(positional[0], resolve(positional[1]));
};

run(process.argv.slice(2)).then(lines => {
	const unique = [...new Set(lines)];
	for (const line of unique) process.stdout.write(`${line}\n`);
	process.stdout.write(`check:image ${process.argv[2]}: ${unique.length === 0 ? 'OK, no finding' : `${unique.length} finding(s)`}\n`);
	process.exitCode = unique.length === 0 ? 0 : 1;
}, (error: unknown) => {
	if (error instanceof UsageError) {
		process.stderr.write(`check:image: ${error.message}\n${usage}\n`);
		process.exitCode = 64;
		return;
	}
	process.stderr.write(`check:image: error: ${error instanceof Error ? error.stack ?? error.message : String(error)}\n`);
	process.exitCode = 1;
});
