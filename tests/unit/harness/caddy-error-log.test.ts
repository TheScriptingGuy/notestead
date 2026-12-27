// M5-S4 VERIFY (docs/test-plans/M5-S4.md, "dns1-c3 error-log check"): dns1-c3a–c3d say "web logs an error". Their check was
// `"level":"error"` anywhere in web's log, which Caddy's *access* log also writes for every 5xx answer (logger http.log.access…, msg
// "handled request"). Under defect F1 (handle_errors on :8080 moves proxy errors to DEBUG) only that access line was left, and the rows
// still passed. proxyErrorLines keeps only Caddy's error-logger lines (http.log.error, with or without the per-site suffix .logN).
// The shapes below are lines the pinned web image's Caddy (v2.11.6) wrote for a reverse_proxy to an unresolvable host (QA probe, F1).
//   ce00  the error-logger line is found, with and without the .log0 suffix, among other lines.
//   ce-n1 NEG the access log's 5xx line alone (what F1 left) gives nothing; ce-n2 an info line of the error logger gives nothing;
//   ce-n3 a non-JSON line containing the words gives nothing; ce-n4 a logger that only starts with the name (http.log.errorx) gives nothing.
import { describe, expect, test } from '@jest/globals';
import { proxyErrorLines } from '../../contract/support/caddyLog.ts';

const line = (o: Record<string, unknown>): string => JSON.stringify({ ts: 1798409264.96, ...o });
const errorLine = line({ level: 'error', logger: 'http.log.error.log0', msg: 'dial tcp: lookup nosuchhost.invalid: i/o timeout', status: 502 });
const errorLineBare = line({ level: 'error', logger: 'http.log.error', msg: 'dial tcp: lookup server: i/o timeout', status: 502 });
const accessLine = line({ level: 'error', logger: 'http.log.access.log0', msg: 'handled request', status: 502 });
const startup = line({ level: 'warn', logger: 'http', msg: 'HTTP/2 skipped because it requires TLS' });

describe('M5-S4 Caddy proxy error lines (dns1-c3 check)', () => {
	test('ce00 the error logger\'s lines are found, with and without the per-site suffix', () => {
		expect(proxyErrorLines([startup, accessLine, errorLine, errorLineBare].join('\n'))).toEqual([errorLine, errorLineBare]);
	});

	test.each([
		['ce-n1 NEG the access log\'s 5xx line alone (what F1 left)', [startup, accessLine]],
		['ce-n2 NEG an info line of the error logger', [line({ level: 'info', logger: 'http.log.error.log0', msg: 'x' })]],
		['ce-n3 NEG a non-JSON line with the words', ['"level":"error" "logger":"http.log.error" dial tcp failed']],
		['ce-n4 NEG a logger that only starts with the name', [line({ level: 'error', logger: 'http.log.errorx', msg: 'x' })]],
	] as [string, string[]][])('%s', (_what, lines) => {
		expect(proxyErrorLines(lines.join('\n'))).toEqual([]);
	});
});
