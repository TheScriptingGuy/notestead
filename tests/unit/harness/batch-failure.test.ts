// M5-H1 (M4 close-out C-Q1; docs/test-plans/M5-H1.md): when a real `joplin batch` run exits non-zero, the failing row's message
// carries the scrubbed last lines of its output, so an intermittent failure (ac14-i05, two occurrences, one per runner) can be
// diagnosed from the CI log alone. The CLI can print the full Data API token (it writes it to log-clipper.txt) and a sync or E2EE
// password, so nothing secret may survive into the message.
//   tests/support/batchFailure.ts:
//     batchTail(result, secrets, lines = 20): '' when result.code is 0; otherwise `exit <code>` (or `killed (no exit code)`) and the
//       last `lines` lines of result.out, each scrubbed (redactText with the known secrets, plus the patterns below), in order.
//     expectBatchOk(label, result, secrets): passes on exit 0; otherwise fails with label, exit code and batchTail in the message.
//   bf01  a failed run: the message names the exit code and holds the last 20 lines in order; earlier lines are dropped.
//   bf02  NEG scrubbing (the planted values are made at run time): a 128-hex Data API token as `api.token = …`, in `?token=…`, as
//         `Authorization: Bearer …` and bare in an error line; a sync password as `sync.9.password = …` and as JSON "password":"…";
//         a known E2EE master password bare in a line; (r1 M1) a token glued to a word character (`token_<hex>`, `x<hex>`,
//         `<hex>_suffix`); (r1 M2) a quoted password with spaces, in JSON and as key="…"; (r1 M3) a lone `bearer <value>`. None of
//         the values (nor any word of a spaced password) appears; (r2 M4) a spaced value behind an unterminated `"` or `'`; the non-secret context does (SQLITE_NOTADB, the route, the title).
//   bf03  control: exit 0 gives no tail, so a passing row carries no CLI output.
//   bf04  a killed run (code null) says so and still carries the tail.
//   bf05  the tail is cut after scrubbing, line by line: a run whose last line is only a bare token shows the redaction marker there.
//   bf06  expectBatchOk throws on a failure with the label and scrubbed tail in its message, never a secret; and passes on exit 0.
//   bf07  ac14-i05 (tests/integration/m3-s7/snapshots.test.ts) checks every expected-success realBatch through expectBatchOk; its one
//         NEG (`live`, which must not open) does not.
import { describe, expect, test } from '@jest/globals';
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { findRepoRoot } from '../../support/repoRoot.ts';
import { batchTail, expectBatchOk } from '../../support/batchFailure.ts';
import type { KnownSecret } from '../../support/redact.ts';

const root = findRepoRoot();
const hex = (bytes: number): string => randomBytes(bytes).toString('hex');
const numbered = (n: number): string => Array.from({ length: n }, (_, i) => `line ${i + 1}`).join('\n');

describe('M5-H1 the realBatch failure diagnostic (unit, harness)', () => {
	test('bf01 a failed run: the exit code and the last 20 lines in order; earlier lines dropped', () => {
		const tail = batchTail({ code: 1, out: `${numbered(30)}\n` }, []);
		const shown = tail.split('\n').filter(l => /^line \d+$/.test(l.trim()));
		expect({ exit: /\bexit 1\b/.test(tail), shown: shown.map(l => l.trim()) }).toEqual({ exit: true, shown: Array.from({ length: 20 }, (_, i) => `line ${i + 11}`) });
	});

	test('bf02 NEG every planted token and password is scrubbed; the context stays', () => {
		const token = hex(64);
		// M5-H1 r1 M1: a token glued to a word character on either side (each its own value, so each line is proven on its own).
		const glued = { prefix: hex(64), letter: hex(64), suffix: hex(64) };
		const syncPassword = `nst-sync-${hex(8)}`;
		// M5-H1 r1 M2: a quoted password with spaces, in JSON and as key="…".
		const mid = { jsonWord: hex(4), quotedWord: hex(4) };
		const spaced = { json: `nst json ${mid.jsonWord} pass`, quoted: `nst quoted ${mid.quotedWord} pass` };
		// M5-H1 r2 M4: a spaced value behind a quote that never closes, in both quote forms (the rest of the line is the value).
		const open = { dqWord: hex(4), sqWord: hex(4) };
		const bearerValue = `nst-bearer-${hex(8)}`;
		const masterPassword = `nst-master-${hex(8)}`;
		const out = [
			'Error: SQLITE_NOTADB: file is not a database',
			`api.token = ${token}`,
			`GET http://127.0.0.1:41184/notes?token=${token}&fields=id`,
			`Authorization: Bearer ${token}`,
			`Unexpected token ${token} in request`,
			`saved token_${glued.prefix}`,
			`id x${glued.letter} seen`,
			`value ${glued.suffix}_suffix written`,
			`sync.9.password = ${syncPassword}`,
			JSON.stringify({ path: 'sync.9', password: syncPassword }),
			JSON.stringify({ path: 'sync.10', password: spaced.json }),
			`sync.11.password="${spaced.quoted}" saved`,
			`sync.12.password="nst open ${open.dqWord} pass`,
			`e2ee.password='nst open ${open.sqWord} pass`,
			`retrying with bearer ${bearerValue}`,
			`Decrypting with ${masterPassword} failed`,
			'Note: nstm3s7 note A',
		].join('\n');
		const secrets: KnownSecret[] = [{ label: 'E2EE_MASTER_PASSWORD', value: masterPassword }];
		const tail = batchTail({ code: 1, out }, secrets);
		// A spaced password leaks if any of its words does: its middle words are unique, so they stand for the rest.
		const values = { token, tokenPrefix: token.slice(0, 16), ...glued, syncPassword, ...spaced, ...mid, ...open, bearerValue, masterPassword };
		const leaked = Object.entries(values).filter(([, v]) => tail.includes(v)).map(([k]) => k);
		expect({
			leaked,
			context: ['SQLITE_NOTADB', '/notes?token=', 'Authorization', 'sync.9.password', 'nstm3s7 note A', 'Decrypting with', 'saved', ' seen', ' written', 'retrying with'].filter(c => !tail.includes(c)),
			redactions: (tail.match(/REDACTED|\[[A-Z0-9_]+\]/g) ?? []).length >= 12,
		}).toEqual({ leaked: [], context: [], redactions: true });
	});

	test('bf03 control: exit 0 gives no tail', () => {
		expect(batchTail({ code: 0, out: `api.token = ${hex(64)}\nall good\n` }, [])).toBe('');
	});

	test('bf04 a killed run (no exit code) says so and still carries the tail', () => {
		const tail = batchTail({ code: null, out: 'Starting synchronisation\nfetching items\n' }, []);
		expect({ killed: /killed/i.test(tail), last: tail.includes('fetching items') }).toEqual({ killed: true, last: true });
	});

	test('bf05 scrubbing comes before truncation: a last line holding only a token shows the marker in its place', () => {
		const token = hex(64);
		const tail = batchTail({ code: 2, out: `${numbered(25)}\n${token}` }, []);
		const lines = tail.trimEnd().split('\n');
		expect({ leaked: tail.includes(token), last: /REDACTED/.test(lines[lines.length - 1]) }).toEqual({ leaked: false, last: true });
	});

	test('bf06 expectBatchOk: a failure throws with the label and the scrubbed tail; exit 0 passes', () => {
		const token = hex(64);
		let message = '';
		try {
			expectBatchOk('restore: other device', { code: 3, out: `sync failed\napi.token = ${token}\nError: nst-marker-xyz\n` }, []);
		} catch (error) {
			message = String((error as Error).message);
		}
		expect({ threw: message !== '', label: message.includes('restore: other device'), marker: message.includes('nst-marker-xyz'), exit: /\b3\b/.test(message), leaked: message.includes(token) }).toEqual({ threw: true, label: true, marker: true, exit: true, leaked: false });
		expect(() => expectBatchOk('ok', { code: 0, out: 'fine' }, [])).not.toThrow();
	});

	test('bf07 ac14-i05 checks every expected-success realBatch through expectBatchOk, and not its NEG', () => {
		const text = readFileSync(join(root, 'tests', 'integration', 'm3-s7', 'snapshots.test.ts'), 'utf8');
		const start = text.indexOf("test('ac14-i05");
		const body = text.slice(start, text.indexOf('\n\t});', start));
		const calls = [...body.matchAll(/const (\w+) = realBatch\(/g)].map(m => m[1]);
		const checked = calls.filter(c => new RegExp(`expectBatchOk\\([^,]+,\\s*${c}\\b`).test(body));
		expect({ calls: calls.length >= 6, checked: calls.filter(c => c !== 'live').filter(c => !checked.includes(c)), negChecked: checked.includes('live') }).toEqual({ calls: true, checked: [], negChecked: false });
	});
});
