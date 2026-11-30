// DNS1-AC5 (dns1-u5): the CI scan's pure functions (tests/support/proxyDnsScan.ts). The samples are modelled on real
// Caddy JSON lines and device logs (the logs are redacted already; no token appears here).
import { describe, expect, test } from '@jest/globals';
import { ac4NamedTests, ac4RunVerdict, deviceHasLastError, logKindOf, runnerOf, scanAc4, scanWebLog } from '../../support/proxyDnsScan.ts';

const caddyError = (msg: string, duration: number): string => JSON.stringify({
	level: 'error', ts: 1_792_830_104.36, logger: 'http.log.error.log0', msg,
	request: { remote_ip: '10.89.0.9', method: 'POST', host: 'web:8080', uri: '/joplin-server/api/sessions', headers: { Connection: ['keep-alive'] } },
	duration, status: 502, err_id: 'ncapfyxcs',
});

const oldLine = caddyError('dial tcp: lookup server: i/o timeout', 3.000555831);
const nxdomain = caddyError('dial tcp: lookup server on 10.89.12.1:53: no such host', 0.004);
const access = JSON.stringify({ level: 'info', logger: 'http.log.access.log0', msg: 'handled request', status: 200, duration: 0.004 });

describe('dns1-u5 proxy dns scan', () => {
	test('a lookup timeout with a duration of about 3 s is the old signature', () => {
		expect(scanWebLog(`${oldLine}\n${oldLine}\n`)).toEqual({ oldSignature: 2, otherDurations: [], nxdomain: 0 });
	});

	test('the old signature window is 2.5 s to 4.5 s, edges included', () => {
		const text = [2.4, 2.5, 4.5, 4.6].map(d => caddyError('dial tcp: lookup server: i/o timeout', d)).join('\n');
		expect(scanWebLog(text)).toEqual({ oldSignature: 2, otherDurations: [2.4, 4.6], nxdomain: 0 });
	});

	test('a lookup timeout of about 10 s (both nameservers silent) is listed with its duration, not merged', () => {
		const text = caddyError('dial tcp: lookup server: i/o timeout', 10.002);
		expect(scanWebLog(text)).toEqual({ oldSignature: 0, otherDurations: [10.002], nxdomain: 0 });
	});

	test('a lookup timeout that names the nameserver (the resolver\'s own timeout) is a lookup timeout too', () => {
		const text = caddyError('dial tcp: lookup server on 10.89.12.1:53: read udp 10.89.12.2:41234->10.89.12.1:53: i/o timeout', 5.01);
		expect(scanWebLog(text)).toEqual({ oldSignature: 0, otherDurations: [5.01], nxdomain: 0 });
	});

	test('nxdomain lines are reported in their own count and never as timeouts (negative control)', () => {
		expect(scanWebLog(`${nxdomain}\n${nxdomain}\n${nxdomain}\n`)).toEqual({ oldSignature: 0, otherDurations: [], nxdomain: 3 });
	});

	test('clean logs, access lines, plain text and broken JSON count 0 (negative control)', () => {
		expect(scanWebLog(`${access}\nCaddy serving on :8080\n{"msg": broken lookup server i/o timeout\n\n`)).toEqual({ oldSignature: 0, otherDurations: [], nxdomain: 0 });
	});

	test('lines already counted (a report attachment holding a slice of the stack log) are counted once', () => {
		const other = caddyError('dial tcp: lookup server: i/o timeout', 3.0011);
		const seen = new Set<string>();
		const stackLog = `${oldLine}\n${other}\n${nxdomain}\n`;
		const attachment = `${other}\n${nxdomain}\n`;
		const total = [stackLog, attachment].map(t => scanWebLog(t, seen)).reduce((a, b) => ({ oldSignature: a.oldSignature + b.oldSignature, otherDurations: [...a.otherDurations, ...b.otherDurations], nxdomain: a.nxdomain + b.nxdomain }));
		expect(total).toEqual({ oldSignature: 2, otherDurations: [], nxdomain: 1 });
		// Without the shared set, the slice counts again (the double count this guards against).
		expect(scanWebLog(attachment).oldSignature).toBe(1);
	});

	test('two lines that differ only in ts are two events, each counted (the dedupe key is the whole raw line)', () => {
		const at = (ts: number): string => JSON.stringify({ level: 'error', ts, logger: 'http.log.error.log0', msg: 'dial tcp: lookup server: i/o timeout', duration: 3.0005, status: 502, err_id: 'same' });
		const seen = new Set<string>();
		expect(scanWebLog(`${at(1_792_830_104.365533)}\n${at(1_792_830_104.365534)}\n`, seen).oldSignature).toBe(2);
		// The same two lines again, in another file: nothing new.
		expect(scanWebLog(`${at(1_792_830_104.365534)}\n${at(1_792_830_104.365533)}\n`, seen).oldSignature).toBe(0);
	});

	test('a timeout line without a duration is listed as null', () => {
		const text = JSON.stringify({ level: 'error', msg: 'dial tcp: lookup server: i/o timeout' });
		expect(scanWebLog(text)).toEqual({ oldSignature: 0, otherDurations: [null], nxdomain: 0 });
	});

	test('only the msg field counts: a request URI that happens to contain the words does not', () => {
		const text = JSON.stringify({ level: 'info', msg: 'handled request', request: { uri: '/x?lookup server i/o timeout' }, duration: 3 });
		expect(scanWebLog(text).oldSignature).toBe(0);
	});

	const failed = '# exit 0\nSynchronisation target:  (9)\nStarting synchronisation...\nCompleted: 24/10/2026 08:18 (39s) Last error: Error: Error 502 Bad Gateway: \nDownloading resources...\n';
	const clean = '# exit 0\nSynchronisation target:  (9)\nStarting synchronisation...\nCreated remote items: 2. Fetched items: 2/2. Completed: 16/10/2026 10:03 (433ms)\nEncryption is: Enabled\n';

	test('finds Last error in a failed seed sync', () => {
		expect(deviceHasLastError(failed)).toBe(true);
	});

	test('a clean device log has none (negative control)', () => {
		expect(deviceHasLastError(clean)).toBe(false);
	});

	test('the runner is taken from the test-results-e2e-<runner> folder', () => {
		expect(runnerOf('/x/extracted/test-results-e2e-ubuntu-24.04-arm/test-results/e2e/stack/a_web_1.log')).toBe('ubuntu-24.04-arm');
		expect(runnerOf('/x/extracted/test-results-e2e-ubuntu-24.04/test-results/e2e/stack/a_web_1.log')).toBe('ubuntu-24.04');
		expect(runnerOf('/x/elsewhere/a_web_1.log')).toBe('unknown');
	});

	test('the scan reads *_web_1.log, web*.log and device-*.log only', () => {
		expect(logKindOf('/s/nst-e2e-abc_web_1.log')).toBe('web');
		expect(logKindOf('/s/web.log')).toBe('web');
		expect(logKindOf('/s/web-log-06f1f9e1.log')).toBe('web');
		expect(logKindOf('/s/device-7825a393.log')).toBe('device');
		expect(logKindOf('/s/build-web.log')).toBeUndefined();
		expect(logKindOf('/s/nst-e2e-abc_headless_1.log')).toBeUndefined();
		expect(logKindOf('/s/manifest.webmanifest')).toBeUndefined();
	});

	// DNS2-AC4 (docs/test-plans/DNS-2.md "Replan under ADR-0012", dns2-u4-01 to 10): the rule over one runner's file set.
	describe('dns2-u4 the DNS2-AC4 scan rule', () => {
		const dialLine = (msg: string, status = 502): string => JSON.stringify({ level: 'error', ts: 1_795_900_000.1, logger: 'http.log.error.log0', msg, request: { remote_ip: '10.89.0.9', method: 'GET', uri: '/joplin-server/api/ping' }, duration: 0.01, status });
		const root = 'x/test-results-e2e-ubuntu-26.04/test-results';
		const web = (suite: string): string => `${root}/${suite}/stack/nst-e2e-abc_web_1.log`;
		const control = `${root}/contract/m1-s5/device-dev1-neg.log`;
		const controlText = 'Completed: sync. Last error: refused\n';
		const clean = [{ path: web('e2e'), text: `${dialLine('dial tcp 10.89.1.2:22300: connect: connection refused', 200)}\n` }];
		const withControl = (...files: { path: string; text: string }[]): { path: string; text: string }[] => [...files, { path: control, text: controlText }];

		test('u4-01 a lookup server i/o timeout of any duration fails, and every line is listed with its duration (0.5 s, 3 s, 10 s)', () => {
			for (const d of [0.5, 3, 10]) {
				const text = JSON.stringify({ level: 'error', ts: 1_795_900_000.1, msg: 'dial tcp: lookup server: i/o timeout', request: { method: 'GET', uri: '/x' }, duration: d, status: 502 });
				const r = scanAc4(withControl({ path: web('e2e'), text }));
				expect(r.verdict).toBe('FAIL');
				expect(r.lookups).toEqual([{ path: web('e2e'), durationS: d }]);
				expect(r.reasons.join('\n')).toMatch(/lookup server/);
			}
		});

		test('u4-02 a dial tcp 502 or 504 outside the named list fails', () => {
			for (const status of [502, 504]) {
				const r = scanAc4(withControl({ path: web('contract/m1-s7/c1r1'), text: dialLine('dial tcp 10.89.1.2:22300: connect: connection refused', status) }));
				expect(r.verdict).toBe('FAIL');
				expect(r.dial).toEqual([{ path: web('contract/m1-s7/c1r1'), test: null }]);
			}
		});

		test('u4-03 the same line under a named test is listed with the test and does not fail', () => {
			const r = scanAc4(withControl({ path: web('contract/m1-s6/ac20'), text: dialLine('dial tcp 10.89.1.2:22300: connect: connection refused') }));
			expect(r.verdict).toBe('PASS');
			expect(r.dial).toEqual([{ path: web('contract/m1-s6/ac20'), test: 'M1-AC20' }]);
		});

		test('u4-04 the named list is exactly M1-AC20, and DNS-1\'s fault-case logs are outside the file set', () => {
			expect(ac4NamedTests).toEqual([{ test: 'M1-AC20', pathPart: '/contract/m1-s6/ac20/' }]);
			for (const suite of ['contract/m1-s6/ac19-pos', 'contract/m1-s7/c1r1', 'contract/dns-1/proxy-dns', 'e2e']) {
				const r = scanAc4(withControl({ path: web(suite), text: dialLine('dial tcp 10.89.1.2:22300: connect: connection refused') }));
				expect([suite, r.verdict]).toEqual([suite, 'FAIL']);
			}
			// nst-proxy-dns-web-*.log is not a web log of the scan (the planted silences of DNS-1 write it)
			expect(logKindOf(`${root}/contract/dns-1/proxy-dns/nst-proxy-dns-web-abc.log`)).toBeUndefined();
		});

		test('u4-05 no device-dev1-neg.log fails (the control is missing)', () => {
			const r = scanAc4(clean);
			expect(r.verdict).toBe('FAIL');
			expect(r.controls).toBe(0);
			expect(r.reasons.join('\n')).toMatch(/device-dev1-neg\.log/);
		});

		test('u4-06 two device-dev1-neg.log fail', () => {
			const r = scanAc4([...withControl(...clean), { path: `${root}/contract/other/device-dev1-neg.log`, text: controlText }]);
			expect(r.verdict).toBe('FAIL');
			expect(r.controls).toBe(2);
		});

		test('u4-07 exactly one control and no other device log with Last error does not fail', () => {
			const r = scanAc4(withControl(...clean, { path: `${root}/e2e/stack/device-abc.log`, text: 'Completed: sync. No error.\n' }));
			expect(r.verdict).toBe('PASS');
			expect(r.controls).toBe(1);
			expect(r.devicesWithLastError).toEqual([]);
			// another device log with Last error fails, and the control's own Last error is never counted
			const bad = scanAc4(withControl(...clean, { path: `${root}/e2e/stack/device-abc.log`, text: controlText }));
			expect(bad.verdict).toBe('FAIL');
			expect(bad.devicesWithLastError).toEqual([`${root}/e2e/stack/device-abc.log`]);
		});

		test('u4-08 a no such host line outside a named test fails as dial tcp', () => {
			const r = scanAc4(withControl({ path: web('e2e'), text: dialLine('dial tcp: lookup server on 10.89.1.1:53: no such host') }));
			expect(r.verdict).toBe('FAIL');
			expect(r.dial).toEqual([{ path: web('e2e'), test: null }]);
			expect(r.lookups).toEqual([]);
		});

		test('u4-09 all clean passes: no lookup line, no dial line, one control', () => {
			const r = scanAc4(withControl({ path: web('e2e'), text: `${JSON.stringify({ level: 'info', msg: 'handled request', status: 200, duration: 0.004 })}\n` }));
			expect(r).toMatchObject({ verdict: 'PASS', reasons: [], lookups: [], dial: [], controls: 1, devicesWithLastError: [] });
		});

		test('u4-10 per runner: one runner FAIL and one PASS makes the run FAIL; a missing runner is FAIL', () => {
			const pass = scanAc4(withControl(...clean));
			const fail = scanAc4([]);
			expect(ac4RunVerdict({ a: pass, b: pass }, ['a', 'b']).verdict).toBe('PASS');
			expect(ac4RunVerdict({ a: pass, b: fail }, ['a', 'b']).verdict).toBe('FAIL');
			expect(ac4RunVerdict({ a: pass }, ['a', 'b']).verdict).toBe('FAIL');
		});
	});
});
