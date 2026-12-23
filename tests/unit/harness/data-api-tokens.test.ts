// M4-H1 (docs/test-plans/M4-S1a.md; ADR-0004 R-M4 §5; review M1-S6a-r1 C1-R6): a Data API token a test reads is registered with the
// harness's secret registry the moment it is read. The end-to-end check is the leak scan of M1-S6a C1, whose inner test now also
// plants a token rotated by a timer cycle (tests/contract/m1-s6a/c1-pertest-secrets.test.ts). These rows check the parts:
//   dt01 registerDataApiToken registers at once: the very next redaction, of the E2E layer (redactText with the registry) and of
//        the contract layer (`scrub`), hides the token. NEG: a token never registered is not hidden by `scrub`, so the row can fail.
//   dt02 every reader of a Data API token in the contract, E2E, stack and harness code registers what it reads: each such file that
//        reads `api.token` out of a CLI profile also calls registerDataApiToken, and the M1-S5 watcher registers the tokens it
//        reports. Control: the scan finds the known readers (stack.ts, m3-s4/support.ts), so it is not vacuous. A token that a shell
//        script reads and uses inside the container (written `s[\'api.token\']` in a quoted script, M3-S7) never reaches the test.
import { describe, expect, test } from '@jest/globals';
import { randomBytes } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { scrub } from '../../contract/support/headless.ts';
import { registerDataApiToken } from '../../support/dataApiTokens.ts';
import { redactText } from '../../support/redact.ts';
import { mergeSecrets, registeredSecrets } from '../../support/secrets.ts';
import { findRepoRoot } from '../../support/repoRoot.ts';

const repo = findRepoRoot();
// Every .ts file under `dir`, test files included (fixtures live under tests/fixtures, outside the roots scanned).
const tsFilesUnder = (dir: string): string[] => (existsSync(dir) ? readdirSync(dir).flatMap(name => {
	const path = join(dir, name);
	if (statSync(path).isDirectory()) return name === 'node_modules' ? [] : tsFilesUnder(path);
	return name.endsWith('.ts') ? [path] : [];
}) : []);
const token = (): string => randomBytes(32).toString('base64url');

describe('M4-H1 a Data API token is registered the moment it is read', () => {
	test('dt01 the next redaction (E2E and contract) hides a token just registered; NEG an unregistered token survives scrub', () => {
		const t = token();
		expect(registerDataApiToken(t, 'nst-test-container')).toBe(t);
		expect(registeredSecrets().some(s => s.value === t)).toBe(true);
		const line = `token now ${t} in a log line`;
		expect(redactText(line, mergeSecrets(registeredSecrets())).includes(t)).toBe(false);
		expect(scrub(line, []).includes(t)).toBe(false);
		const never = token();
		expect(scrub(`token now ${never}`, []).includes(never)).toBe(true);
	});

	test('dt02 every file that reads api.token out of a CLI profile registers it; the watcher registers its tokens; control: known readers found', () => {
		const roots = ['contract', 'e2e', 'stack', 'harness'].map(d => join(repo, 'tests', d));
		const files = roots.flatMap(r => tsFilesUnder(r));
		// A property read (`x['api.token']`, `(...)['api.token']`), not an array of key names.
		const readers = files.filter(f => /[\w)\]]\s*\[\s*['"]api\.token['"]\s*\]/.test(readFileSync(f, 'utf8'))).map(f => relative(repo, f));
		expect(readers).toEqual(expect.arrayContaining(['tests/stack/stack.ts', 'tests/contract/m3-s4/support.ts']));
		const unregistered = readers.filter(f => !readFileSync(join(repo, f), 'utf8').includes('registerDataApiToken('));
		expect(unregistered).toEqual([]);
		const watcher = readFileSync(join(repo, 'tests', 'contract', 'support', 'headless.ts'), 'utf8');
		expect(/registerDataApiToken\([^)]*\)/.test(watcher.slice(watcher.indexOf('export const startWatcher')))).toBe(true);
	});
});
