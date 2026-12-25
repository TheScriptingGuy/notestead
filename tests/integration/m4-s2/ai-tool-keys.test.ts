// ADR-0004 R-S2 §11 (the §3 bump gate) with the real pinned CLI (docs/test-plans/M4-S2.md): the CLI's `ai.tool.<id>.enabled` keys
// equal a reviewed, committed classification for its version (tests/contract/m4-s2/mcp-upstream/ai-tool-keys-cli-<version>.json).
//   kg01 the keys come from the pinned `@joplin/lib`'s published settings metadata (`models/settings/builtInMetadata.js`, read as
//        TEXT: nothing of it is run), because no public command lists them: every one is `appTypes: [Desktop]`, and `joplin config`
//        (with or without -v) lists CLI-app keys only. Control (`listed`): `joplin config -v` lists none of them, so a CLI that
//        starts listing them shows here and the gate can move to the public command. Each key is then confirmed through the public
//        `joplin config <key>` (it prints `<key> = …`, not `Unknown key`), and the set must have `aiToolKeyProblems` = [] against
//        the committed list: a new key fails until a reviewer classifies it (allow-listed, never-served or not-mcp). Self-check: at
//        least the ten allow-listed keys were found, so a moved metadata file fails loudly, not as an empty pass; R-S2 §12: a
//        missing file, or no `ai.tool.` key in it, fails with `upstream settings metadata moved; see ADR-0004 R-S2 §12`.
//   kg01b NEG (R-S2 §12): a CLI directory without `@joplin/lib`, and one whose builtInMetadata.js names no `ai.tool.` key, each fail
//        with the §12 text; neither yields a list.
//   At every CLI bump (docs/testing/strategy.md), next to `se04`, `kg00` and `ac4-snap`.
import { afterAll, beforeAll, describe, expect, jest, test } from '@jest/globals';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { findRepoRoot } from '../../support/repoRoot.ts';
import { aiToolKeyProblems, aiToolKeysPath, allowList, loadAiToolKeys, pinnedCliVersion } from '../../support/m4s2Tools.ts';

jest.setTimeout(180_000);

const root = findRepoRoot();
const cli = join(root, 'packages', 'headless', 'node_modules', 'joplin', 'main.js');

// R-S2 §12: a missing metadata file, or a text read finding no `ai.tool.` key, fails with this text, never as an empty list.
const moved = (detail: string): Error => new Error(`upstream settings metadata moved; see ADR-0004 R-S2 §12 (${detail})`);
const metadataKeys = (fromCli = cli): string[] => {
	let metadata = '';
	try {
		metadata = createRequire(fromCli).resolve('@joplin/lib/models/settings/builtInMetadata.js');
	} catch {
		throw moved('@joplin/lib/models/settings/builtInMetadata.js does not resolve from the pinned CLI');
	}
	if (!existsSync(metadata)) throw moved(`${metadata} is missing`);
	const found = [...new Set([...readFileSync(metadata, 'utf8').matchAll(/['"](ai\.tool\.[A-Za-z0-9_]+\.enabled)['"]\s*:/g)].map(m => m[1]))].sort();
	if (found.length === 0) throw moved(`no ai.tool. key found in ${metadata}`);
	return found;
};

describe('M4-S2 R-S2 §11 the CLI\'s ai.tool keys equal the reviewed classification (integration, real CLI)', () => {
	let work = '';
	beforeAll(() => {
		work = mkdtempSync(join(tmpdir(), 'nst-m4s2-kg01-'));
	});
	afterAll(() => {
		if (work) rmSync(work, { recursive: true, force: true });
	});
	const run = (args: string[]): { code: number | null; out: string } => {
		const r = spawnSync(process.execPath, [cli, '--profile', join(work, 'profile'), ...args], { encoding: 'utf8', timeout: 90_000, killSignal: 'SIGKILL' });
		return { code: r.status, out: `${r.stdout}${r.stderr}` };
	};

	test('kg01 the pinned CLI\'s ai.tool.<id>.enabled keys are each known to `joplin config <key>` and equal the committed classification', () => {
		const version = pinnedCliVersion();
		const cliVersion = (JSON.parse(readFileSync(join(dirname(cli), 'package.json'), 'utf8')) as { version: string }).version;
		const found = metadataKeys();
		const listed = run(['config', '-v']).out.split('\n').filter(l => l.startsWith('ai.tool.'));
		const batch = join(work, 'keys.txt');
		writeFileSync(batch, `${found.map(k => `config ${k}`).join('\n')}\n`);
		const lines = run(['batch', batch]).out.split('\n');
		const unknown = found.filter(k => !lines.some(l => l.startsWith(`${k} = `)));
		const path = aiToolKeysPath(version);
		const problems = existsSync(path) ? aiToolKeyProblems(found, loadAiToolKeys(version)) : [`no committed classification for CLI ${version}: ${path}; classify these keys and commit it: ${found.join(', ')}`];
		expect({ cliVersion, foundTheTen: allowList.every(n => found.includes(`ai.tool.${n}.enabled`)), listed, unknown, problems })
			.toEqual({ cliVersion: version, foundTheTen: true, listed: [], unknown: [], problems: [] });
	});

	test('kg01b NEG a missing settings metadata file, or one with no ai.tool. key, fails with the R-S2 §12 text, never an empty list', () => {
		const bare = join(work, 'bare-cli');
		const empty = join(work, 'empty-cli');
		mkdirSync(bare, { recursive: true });
		mkdirSync(join(empty, 'node_modules', '@joplin', 'lib', 'models', 'settings'), { recursive: true });
		writeFileSync(join(empty, 'node_modules', '@joplin', 'lib', 'package.json'), '{"name":"@joplin/lib","version":"0.0.0"}');
		writeFileSync(join(empty, 'node_modules', '@joplin', 'lib', 'models', 'settings', 'builtInMetadata.js'), "module.exports = { 'sync.target': { value: 0 } };\n");
		const attempt = (dir: string): string => {
			try {
				return `listed: ${metadataKeys(join(dir, 'main.js')).join(',')}`;
			} catch (error) {
				return (error as Error).message.split(' (')[0];
			}
		};
		expect([attempt(bare), attempt(empty)]).toEqual(['upstream settings metadata moved; see ADR-0004 R-S2 §12', 'upstream settings metadata moved; see ADR-0004 R-S2 §12']);
	});
});
