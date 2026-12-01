// DNS-2 R-3 and AC4 gate (docs/test-plans/DNS-2.md "Replan under ADR-0012", dns2-gate-u01 to u12): the pure functions of
// tests/support/dns2Gate.ts. The job-log samples imitate GitHub's line prefix and the AC1 block that e2e.yml writes, with
// synthetic content (only the version strings follow real runs).
import { describe, expect, test } from '@jest/globals';
import { evaluateRun, evaluateRunner, parseAc1Block, parseFlaky, qualify } from '../../support/dns2Gate.ts';
import type { GateRunnerInput } from '../../support/dns2Gate.ts';
import { scanAc4 } from '../../support/proxyDnsScan.ts';

let tick = 0;
const stamp = (): string => `2026-11-29T09:06:${String(10 + Math.floor(tick / 1000) % 50).padStart(2, '0')}.${String(1_000_000 + tick++).padStart(7, '0')}Z `;
const prefixed = (lines: string[]): string => lines.map(l => `${stamp()}${l}`).join('\n');

interface BlockOptions { podman: string; aardvark: string; netavark?: string; fallbacks?: string[]; runner?: string }
const ac1Block = (o: BlockOptions): string => prefixed([
	'##[group]Run {',
	`### Runner DNS evidence (${o.runner ?? 'ubuntu-26.04'})`,
	'```',
	'Client:       Podman Engine',
	`Version:      ${o.podman}`,
	'API Version:  5.7.0',
	'{"backend":"netavark"}',
	'journald',
	`aardvark-dns\t${o.aardvark}`,
	`netavark\t${o.netavark ?? '1.16.1-1'}`,
	`podman\t${o.podman}+ds1-1`,
	'nst-runner-evidence-front',
	'nst-runner-evidence-back',
	'search dns.podman',
	'nameserver 10.89.0.1',
	...(o.fallbacks ?? []),
	'```',
	'##[group]Run shopt -s nullglob',
]);

const timeline = { samples: 12_000, episodes: 0 };
const noFailures = { jest: JSON.stringify({ numFailedTests: 0, testResults: [] }), junit: '<testsuites tests="3" failures="0" errors="0"></testsuites>' };
const cleanScan = scanAc4([{ path: 'x/test-results-e2e-r/test-results/contract/m1-s5/device-dev1-neg.log', text: 'Completed. Last error: refused\n' }]);
const base = (over: Partial<GateRunnerInput> = {}): GateRunnerInput => ({
	runner: 'ubuntu-26.04', jobLog: ac1Block({ podman: '5.7.0', aardvark: '1.16.0-3' }), timeline, scan: cleanScan, ...noFailures, ...over,
});
const lookupLine = (d: number): { path: string; text: string } => ({
	path: 'x/test-results-e2e-r/test-results/e2e/stack/nst-e2e-abc_web_1.log',
	text: JSON.stringify({ level: 'error', ts: 1_795_900_000.1, msg: 'dial tcp: lookup server: i/o timeout', request: { method: 'GET', uri: '/x' }, duration: d, status: 502 }),
});
const withLookup = scanAc4([lookupLine(10), { path: 'x/test-results-e2e-r/test-results/contract/m1-s5/device-dev1-neg.log', text: 'Last error: refused\n' }]);

describe('DNS-2 gate (ADR-0012)', () => {
	describe('qualification from the AC1 block', () => {
		test('dns2-gate-u01 podman 4.9.3 with aardvark-dns 1.4.0-5 is not qualified, and the reason names both versions', () => {
			const q = qualify(parseAc1Block(ac1Block({ podman: '4.9.3', aardvark: '1.4.0-5', netavark: '1.4.0-4' })));
			expect(q.qualified).toBe(false);
			expect(q.reasons.join('\n')).toMatch(/podman 4\.9\.3, aardvark-dns 1\.4\.0-5 not qualified/);
		});

		test('dns2-gate-u02 podman 5.7.0 with aardvark-dns 1.16.0-3 is qualified', () => {
			const block = parseAc1Block(ac1Block({ podman: '5.7.0', aardvark: '1.16.0-3' }));
			expect(block).toMatchObject({ present: true, podman: '5.7.0', aardvark: '1.16.0-3', fallbacks: [] });
			expect(qualify(block)).toEqual({ qualified: true, reasons: [] });
		});

		test('dns2-gate-u03 aardvark-dns 1.17.1-3 is qualified', () => {
			expect(qualify(parseAc1Block(ac1Block({ podman: '5.7.0', aardvark: '1.17.1-3' }))).qualified).toBe(true);
		});

		test('dns2-gate-u04 aardvark-dns 1.13.9 is not qualified even on podman 5.x, and 1.14.0 is', () => {
			expect(qualify(parseAc1Block(ac1Block({ podman: '5.4.2', aardvark: '1.13.9-1' }))).qualified).toBe(false);
			expect(qualify(parseAc1Block(ac1Block({ podman: '5.4.2', aardvark: '1.14.0-3' }))).qualified).toBe(true);
		});

		test('dns2-gate-u05 a missing block, or a fallback line of podman version or dpkg-query, is not qualified with the reason named', () => {
			const missing = qualify(parseAc1Block(prefixed(['Run something else', 'no evidence here'])));
			expect(missing.qualified).toBe(false);
			expect(missing.reasons.join('\n')).toMatch(/AC1 block missing/);
			const versionFailed = qualify(parseAc1Block(ac1Block({ podman: '5.7.0', aardvark: '1.16.0-3', fallbacks: ['podman version exit 125'] })));
			expect(versionFailed.qualified).toBe(false);
			expect(versionFailed.reasons.join('\n')).toMatch(/fallback.*podman version/);
			const dpkgFailed = qualify(parseAc1Block(ac1Block({ podman: '5.7.0', aardvark: '1.16.0-3', fallbacks: ['dpkg-query exit 1'] })));
			expect(dpkgFailed.qualified).toBe(false);
			expect(dpkgFailed.reasons.join('\n')).toMatch(/fallback.*dpkg-query/);
		});
	});

	describe('r-3 mode', () => {
		test('dns2-gate-u06 qualified, 0 lookup lines, 0 episodes, 10 000 samples or more and no failed test is GO', () => {
			const v = evaluateRunner(base({ timeline: { samples: 10_000, episodes: 0 } }), 'r3');
			expect(v).toMatchObject({ runner: 'ubuntu-26.04', verdict: 'GO', qualified: true, reasons: [] });
		});

		test('dns2-gate-u07 one episode of any scope is NO-GO and the reason carries the count', () => {
			const v = evaluateRunner(base({ timeline: { samples: 12_000, episodes: 1 } }), 'r3');
			expect(v.verdict).toBe('NO-GO');
			expect(v.reasons.join('\n')).toMatch(/1 probe episode/);
		});

		test('dns2-gate-u08 9 999 samples is NO-GO (too few to see the old rate)', () => {
			const v = evaluateRunner(base({ timeline: { samples: 9_999, episodes: 0 } }), 'r3');
			expect(v.verdict).toBe('NO-GO');
			expect(v.reasons.join('\n')).toMatch(/9999 compose-stack samples.*10000/);
		});

		test('dns2-gate-u09 one lookup server line is NO-GO, with its count', () => {
			const v = evaluateRunner(base({ scan: withLookup }), 'r3');
			expect(v.verdict).toBe('NO-GO');
			expect(v.reasons.join('\n')).toMatch(/1 lookup server line/);
		});

		test('dns2-gate-u10 a failed test in the Jest JSON or in the JUnit is NO-GO; a flaky test is listed for the planner and decides nothing', () => {
			const jestFailed = JSON.stringify({ numFailedTests: 1, testResults: [{ assertionResults: [{ status: 'failed', fullName: 'dns2-c0 something' }] }] });
			const a = evaluateRunner(base({ jest: jestFailed }), 'r3');
			expect(a.verdict).toBe('NO-GO');
			expect(a.reasons.join('\n')).toMatch(/1 failed test/);
			const junitFailed = '<testsuites tests="2" failures="1"><testsuite><testcase name="x" classname="y"><failure message="boom"/></testcase></testsuite></testsuites>';
			expect(evaluateRunner(base({ junit: junitFailed }), 'r3').verdict).toBe('NO-GO');
			const log = `${ac1Block({ podman: '5.7.0', aardvark: '1.16.0-3' })}\n${prefixed(['  1 flaky', '    [chromium] › tests/e2e/m2-s5/upgrade.spec.ts:165:2 › M2-S5 bundle upgrade › the same upgrade', '  52 passed (21.4m)'])}`;
			expect(parseFlaky(log)).toEqual(['[chromium] › tests/e2e/m2-s5/upgrade.spec.ts:165:2 › M2-S5 bundle upgrade › the same upgrade']);
			const flaky = evaluateRunner(base({ jobLog: log }), 'r3');
			expect(flaky.verdict).toBe('GO');
			expect(flaky.notes.join('\n')).toMatch(/flaky.*planner.*upgrade\.spec\.ts/);
		});
	});

	describe('aC4 mode and the run verdict', () => {
		test('dns2-gate-u11 AC4: episodes are listed as routed to the architect but do not change the verdict, which is the AC4 scan rule plus qualification', () => {
			const withEpisodes = evaluateRunner(base({ timeline: { samples: 5_000, episodes: 3 } }), 'ac4');
			expect(withEpisodes.verdict).toBe('GO');
			expect(withEpisodes.notes.join('\n')).toMatch(/route to the architect.*3 probe episodes/);
			expect(evaluateRunner(base({ scan: withLookup }), 'ac4').verdict).toBe('NO-GO');
			expect(evaluateRunner(base({ jobLog: ac1Block({ podman: '4.9.3', aardvark: '1.4.0-5' }) }), 'ac4').verdict).toBe('NO-GO');
			// a failed test is not an AC4 item (the user defined AC4 on lookup lines)
			expect(evaluateRunner(base({ junit: '<testsuites tests="1" failures="1"><testsuite><testcase name="x" classname="y"><failure message="b"/></testcase></testsuite></testsuites>' }), 'ac4').verdict).toBe('GO');
		});

		test('dns2-gate-u12 the run is GO only if both runners are GO, and a runner missing from the inputs is NO-GO', () => {
			const go = (runner: string) => evaluateRunner(base({ runner }), 'r3');
			const nogo = (runner: string) => evaluateRunner(base({ runner, timeline: { samples: 12_000, episodes: 2 } }), 'r3');
			expect(evaluateRun([go('a'), go('b')], ['a', 'b']).verdict).toBe('GO');
			expect(evaluateRun([go('a'), nogo('b')], ['a', 'b']).verdict).toBe('NO-GO');
			const missing = evaluateRun([go('a')], ['a', 'b']);
			expect(missing.verdict).toBe('NO-GO');
			expect(missing.reasons.join('\n')).toMatch(/b.*missing/);
			expect(evaluateRunner(base({ timeline: undefined }), 'r3').verdict).toBe('NO-GO');
		});
	});
});
