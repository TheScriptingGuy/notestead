// M5-H1 (M4 close-out C-Q1): the failure diagnostic of a real `joplin batch` run. A row that expects success shows, when the run
// exits non-zero, its exit code and the last lines of its output, scrubbed: the CLI can print the full Data API token (it writes it to
// log-clipper.txt) and sync or E2EE passwords, so redactText (query `token=`, credential headers, known secrets) runs first, then the
// key-value and bare-token patterns below. Self-tests: tests/unit/harness/batch-failure.test.ts.
import { expect } from '@jest/globals';
import { redactText, redacted } from './redact.ts';
import type { KnownSecret } from './redact.ts';

export interface BatchResult {
	code: number | null;
	out: string;
}

// `api.token = …`, `sync.9.password: …`, `"password":"…"`, `masterPassword=…`: the value after a secret-named key. A quoted value is
// consumed to its closing quote, spaces included (M5-H1 r1 M2); an unquoted one to the next space, quote, comma, `}` or `&`; a quote
// that never closes takes the rest of the line (r2 M4).
const keyValue = /((?:token|password|passwd|secret|passphrase|masterpassword|master_password)["']?\s*[:=]\s*)(?:"((?:[^"\\]|\\.)*)"|'([^']*)'|(?!\[REDACTED\]|REDACTED\b)([^\s"',}&]+)|(["'])[^\r\n]*)/gi;
const scrubKeyValue = (_m: string, key: string, dq: string | undefined, sq: string | undefined, _bare: string | undefined, open: string | undefined): string => {
	if (open !== undefined) return `${key}${open}${redacted}`;
	if (dq !== undefined) return `${key}"${dq === redacted ? dq : redacted}"`;
	if (sq !== undefined) return `${key}'${sq === redacted ? sq : redacted}'`;
	return `${key}${redacted}`;
};
const bearer = /(\bBearer\s+)(?!\[REDACTED\]|REDACTED\b)\S+/gi;
// A hex run of 64 characters or more (the Data API token is 128 hex), bounded by non-hex characters only, so a token glued to a word
// character (`token_<hex>`, `x<hex>`, `<hex>_suffix`) is caught too (M5-H1 r1 M1). Note and folder ids are 32 hex and stay readable.
const longHex = /(?<![0-9a-f])[0-9a-f]{64,}(?![0-9a-f])/gi;

export const scrubLine = (line: string, secrets: KnownSecret[]): string =>
	redactText(line, secrets).replace(keyValue, scrubKeyValue).replace(bearer, `$1${redacted}`).replace(longHex, redacted);

// The patterns are a safety net for what the CLI prints on its own. A caller that knows a real secret (a sync password, the E2EE
// master password, a token it set) must pass it in `secrets`: a known value is replaced wherever it appears, in any shape, which no
// pattern can promise (M5-H1 r1 M2).
// '' on exit 0; otherwise the exit (or that it was killed) and the last `lines` lines, each scrubbed, in order.
export const batchTail = (result: BatchResult, secrets: KnownSecret[], lines = 20): string => {
	if (result.code === 0) return '';
	const all = result.out.replace(/\r\n/g, '\n').split('\n');
	while (all.length > 0 && all[all.length - 1].trim() === '') all.pop();
	const kept = all.slice(-lines).map(l => scrubLine(l, secrets));
	const exit = result.code === null ? 'killed (no exit code)' : `exit ${result.code}`;
	return `${exit}; last ${kept.length} of ${all.length} output lines (scrubbed):\n${kept.join('\n')}`;
};

// For rows that need the run to succeed: on a non-zero exit the assertion's diff carries the label, the code and the scrubbed tail.
export const expectBatchOk = (label: string, result: BatchResult, secrets: KnownSecret[], lines = 20): void => {
	expect({ batch: label, code: result.code, tail: batchTail(result, secrets, lines) }).toEqual({ batch: label, code: 0, tail: '' });
};
