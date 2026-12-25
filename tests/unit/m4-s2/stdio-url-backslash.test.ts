// Carry-forward 5 (lead M4-S1b-r2 m1; docs/test-plans/M4-S2.md): NOTESTEAD_DATA_API_URL with a backslash anywhere in the raw value
// is refused (R-S1b §2, §6: "no `\`"). Today `http://h:8080\api` is accepted silently: the authority regex swallows `h:8080\api`,
// WHATWG URL turns the `\` into `/`, and the prefix is dropped, so the bin talks to `http://h:8080` without saying so.
//   bs01 parseDataApiUrl refuses `http://h:8080\api`, `http:\\h:8080`, `http://h\:8080`, `http://h:8080\`, `http://h:8080/api\`
//        and `http://h\@evil:8080`, naming NOTESTEAD_DATA_API_URL and never echoing the value.
//   bs02 the bin exits 64 for `http://h:8080\api` with one stderr line naming the variable and nothing on stdout.
//   bs03 control: `http://h:8080/api` and `http://h:8080` are accepted unchanged.
import { describe, expect, test } from '@jest/globals';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { findRepoRoot } from '../../support/repoRoot.ts';

const mcpDir = join(findRepoRoot(), 'packages', 'mcp');
const urlVar = 'NOTESTEAD_DATA_API_URL';
interface StdioConfigModule {
	parseDataApiUrl: (raw: string | undefined) => string;
}
const load = async (): Promise<StdioConfigModule> => (await import(join(mcpDir, 'src', 'stdioConfig.ts'))) as StdioConfigModule;
const bad = ['http://h:8080\\api', 'http:\\\\h:8080', 'http://h\\:8080', 'http://h:8080\\', 'http://h:8080/api\\', 'http://h\\@evil:8080'];

describe('M4-S2 carry-forward: a backslash in NOTESTEAD_DATA_API_URL is refused', () => {
	test('bs01 parseDataApiUrl refuses every raw value holding a backslash, naming the variable, never echoing the value', async () => {
		const { parseDataApiUrl } = await load();
		const out = bad.map(raw => {
			try {
				return { raw, accepted: parseDataApiUrl(raw) };
			} catch (error) {
				const message = (error as Error).message;
				return { raw, named: message.includes(urlVar), echoed: message.includes(raw) };
			}
		});
		expect(out).toEqual(bad.map(raw => ({ raw, named: true, echoed: false })));
	});

	test('bs02 the bin exits 64 for http://h:8080\\api: one stderr line names the variable, nothing on stdout', () => {
		const pkg = JSON.parse(readFileSync(join(mcpDir, 'package.json'), 'utf8')) as { bin: Record<string, string> };
		const r = spawnSync(process.execPath, [join(mcpDir, pkg.bin['notestead-mcp'])], {
			cwd: mcpDir, input: '', encoding: 'utf8', timeout: 30_000, killSignal: 'SIGKILL',
			env: { PATH: process.env.PATH ?? '/usr/bin:/bin', [urlVar]: 'http://h:8080\\api', NOTESTEAD_DATA_API_TOKEN: 'a1b2c3d4e5f60718293a4b5c6d7e8f90' },
		});
		expect({ code: r.status, stdout: r.stdout, named: r.stderr.split('\n').filter(l => l.includes(urlVar)).length }).toEqual({ code: 64, stdout: '', named: 1 });
	});

	test('bs03 control: http://h:8080/api and http://h:8080 are accepted unchanged', async () => {
		const { parseDataApiUrl } = await load();
		expect([parseDataApiUrl('http://h:8080/api'), parseDataApiUrl('http://h:8080')]).toEqual(['http://h:8080/api', 'http://h:8080']);
	});
});
