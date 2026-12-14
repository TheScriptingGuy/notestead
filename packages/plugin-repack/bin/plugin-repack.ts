// SPDX-License-Identifier: AGPL-3.0-or-later
// plugin-repack <in.jpl> --out <out.jpl> [--json]: the command-line face of the repackager library, used by the tests and the
// nightly. Exit codes: 0 written, 3 refused (nothing written), 2 usage, 1 internal error. Run by Node's type stripping.
import { randomBytes } from 'node:crypto';
import { readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { parseArgs } from 'node:util';
import { repackPlugin } from '../src/index.ts';

const usage = 'usage: plugin-repack <in.jpl> --out <out.jpl> [--json] [--menus]';

const main = async (argv: string[]): Promise<number> => {
	let parsed;
	try {
		parsed = parseArgs({ args: argv, allowPositionals: true, options: { out: { type: 'string' }, json: { type: 'boolean' }, menus: { type: 'boolean' } } });
	} catch (error) {
		process.stderr.write(`plugin-repack: ${(error as Error).message}\n${usage}\n`);
		return 2;
	}
	const [inputPath, ...extra] = parsed.positionals;
	const outPath = parsed.values.out;
	if (inputPath === undefined || outPath === undefined || extra.length > 0) {
		process.stderr.write(`${usage}\n`);
		return 2;
	}
	let bytes: Buffer;
	try {
		bytes = readFileSync(inputPath);
	} catch (error) {
		process.stderr.write(`plugin-repack: cannot read ${inputPath}: ${(error as NodeJS.ErrnoException).code ?? (error as Error).message}\n`);
		return 2;
	}
	const result = await repackPlugin(new Uint8Array(bytes), { menus: parsed.values.menus === true });
	if (result.status === 'refused') {
		if (parsed.values.json) process.stdout.write(`${JSON.stringify(result)}\n`);
		process.stderr.write(`plugin-repack: refused (${result.code}): ${result.reason}\n`);
		return 3;
	}
	if (parsed.values.menus && !result.menusOffered) process.stderr.write('plugin-repack: --menus ignored: no menu API (views.menus or views.menuItems) found in index.js\n');
	// Written to a temp file next to the target, then renamed, so a failure never leaves a partial or replaced output.
	const temp = join(dirname(outPath), `.plugin-repack-${randomBytes(6).toString('hex')}.tmp`);
	try {
		writeFileSync(temp, result.output, { flag: 'wx' });
		renameSync(temp, outPath);
	} catch (error) {
		rmSync(temp, { force: true });
		throw error;
	}
	if (parsed.values.json) {
		// The bytes go to --out; `output: undefined` keeps them out of the JSON.
		process.stdout.write(`${JSON.stringify({ ...result, output: undefined })}\n`);
	}
	return 0;
};

main(process.argv.slice(2)).then(code => {
	process.exitCode = code;
}, (error: unknown) => {
	process.stderr.write(`plugin-repack: internal error: ${(error as Error).message}\n`);
	process.exitCode = 1;
});
