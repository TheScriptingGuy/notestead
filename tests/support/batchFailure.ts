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

// `api.token = …`, `sync.9.password: …`, `"password":"…"`, `masterPassword=…`, `Bearer …`: the value after a secret-named key.
const keyValue = /((?:token|password|passwd|secret|passphrase|masterpassword|master_password)["']?\s*[:=]\s*["']?)(?!\[REDACTED\]|REDACTED\b)[^\s"',}&]+/gi;
const bearer = /(\bBearer\s+)(?!\[REDACTED\]|REDACTED\b)\S+/gi;
// A bare hex run of 64 characters or more (the Data API token is 128 hex). Note and folder ids are 32 hex, so they stay readable.
const longHex = /\b[0-9a-f]{64,}\b/gi;

export const scrubLine = (line: string, secrets: KnownSecret[]): string =>
	redactText(line, secrets).replace(keyValue, `$1${redacted}`).replace(bearer, `$1${redacted}`).replace(longHex, redacted);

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
