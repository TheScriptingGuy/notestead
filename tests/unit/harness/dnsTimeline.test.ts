// DNS2-AC2 (docs/test-plans/DNS-2.md dns2-u01, u03 to u15): the pure functions of tests/support/dnsTimeline.ts that
// join the dns-watch probe log, the podman events and the Caddy `lookup server … i/o timeout` lines, and apply the
// planner's decision rule D7. Thresholds (1 s, 3 s, 2 s, 80 %, 0.01, 0.2) are planner-owned: these tests pin them.
// All inputs are synthetic (documentation addresses of test networks only, no real log content).
import { describe, expect, test } from '@jest/globals';
import {
	binomialTail, buildReport, coverage, findEpisodes, findStalls, joinCaddyLines, nearestEventBefore, parseProbeLog,
	probeGaps, runnerOfPath, stackOfPath, verdict,
} from '../../support/dnsTimeline.ts';
import type { PodmanEvent, ProbeLog } from '../../support/dnsTimeline.ts';

const T0 = 1_795_858_800_000;
const nsA = '10.89.0.1';
const nsB = '10.89.1.1';
const sA = `ns=${nsA},q=ip`;
const sA4 = `ns=${nsA},q=ip4`;
const sB = `ns=${nsB},q=ip`;
const sB4 = `ns=${nsB},q=ip4`;
const resolv = 'resolv,q=ip';

const header = (extra: Record<string, unknown> = {}): string => JSON.stringify({
	probe: 'dns-watch', go: 'go1.26.8', interval_ms: 500, nameservers: [nsA, nsB], search: ['dns.podman'], options: [], started: T0, ...extra,
});

interface S { t: number; s: string; ms: number; ok?: boolean; n?: number; error?: string | null }

const line = (x: S): string => JSON.stringify({ t: T0 + x.t, s: x.s, ms: x.ms, ok: x.ok ?? true, n: x.n ?? 1, ['err']: x.error ?? null });
const timeout = (t: number, s: string, ms = 5000): S => ({ t, s, ms, ok: false, n: 0, error: 'timeout' });
const skip = (t: number, s: string): string => JSON.stringify({ t: T0 + t, s, skip: true });
const probe = (...lines: string[]): string => [header(), ...lines].join('\n');
const parsed = (...lines: string[]): ProbeLog => parseProbeLog(probe(...lines));

// A series sampled every 500 ms from `from` (inclusive) to `to` (exclusive); inside a stalled window each lookup times out
// (5000 ms), outside it answers in 1 ms. This is what a real stall looks like: the ticker keeps starting lookups.
const series = (name: string, from: number, to: number, stalled: [number, number][] = []): S[] => {
	const out: S[] = [];
	for (let t = from; t < to; t += 500) out.push(stalled.some(([a, b]) => t >= a && t < b) ? timeout(t, name) : { t, s: name, ms: 1 });
	return out;
};

const lines = (...groups: S[][]): string[] => groups.flat().sort((a, b) => a.t - b.t).map(line);

const ev = (t: number, status: string, name = 'nst-x_web_1', type = 'container', test = true): PodmanEvent => ({ t: T0 + t, type, status, name, test });

describe('DNS2-AC2 timeline join and decision rule', () => {
	describe('dns2-u01 parseProbeLog', () => {
		test('reads the header, the lookup lines and the skip lines; a malformed line is counted, never thrown', () => {
			const text = [
				header(),
				line({ t: 0, s: sA, ms: 0.4 }),
				line({ t: 500, s: sA4, ms: 1200.5, ok: false, n: 0, error: 'other:servfail' }),
				skip(1000, sA),
				'',
				'this is not json',
				'{"t":"x"}',
				'{"t":5,"s":"a","ms":1}',
				'{"t":7,"s":"a","ms":1,"ok":tr',
			].join('\n');
			const log = parseProbeLog(text);
			expect(log.header).toEqual({ go: 'go1.26.8', intervalMs: 500, nameservers: [nsA, nsB], search: ['dns.podman'], options: [], started: T0 });
			expect(log.samples).toEqual([
				{ t: T0, s: sA, ms: 0.4, ok: true, n: 1, error: null },
				{ t: T0 + 500, s: sA4, ms: 1200.5, ok: false, n: 0, error: 'other:servfail' },
			]);
			expect(log.skips).toEqual([{ t: T0 + 1000, s: sA }]);
			expect(log.malformed).toBe(4);
		});

		test('a log with no header has header null; an empty log has nothing', () => {
			expect(parseProbeLog(line({ t: 0, s: sA, ms: 1 })).header).toBeNull();
			expect(parseProbeLog('')).toEqual({ header: null, samples: [], skips: [], malformed: 0 });
		});
	});

	describe('dns2-u03 no stall, no episode (NEG input)', () => {
		test('a log of fast answers has no stall and no episode', () => {
			const log = parsed(...lines(series(sA, 0, 5000), series(sB, 0, 5000)));
			expect(findStalls(log)).toEqual([]);
			expect(findEpisodes(log)).toEqual([]);
		});
	});

	describe('dns2-u04 the stalled-sample threshold', () => {
		const stallsOf = (x: S) => findStalls(parsed(line(x)));

		test('1000.0 ms is stalled', () => {
			expect(stallsOf({ t: 0, s: sA, ms: 1000 })).toEqual([{ series: sA, start: T0, end: T0 + 1000, samples: 1 }]);
		});

		test('999.9 ms is not stalled', () => {
			expect(stallsOf({ t: 0, s: sA, ms: 999.9 })).toEqual([]);
		});

		test('error timeout at 0 ms is stalled, with a stall of no length', () => {
			expect(stallsOf({ t: 0, s: sA, ms: 0, ok: false, n: 0, error: 'timeout' })).toEqual([{ series: sA, start: T0, end: T0, samples: 1 }]);
		});

		test('a fast nxdomain is not stalled and is listed in the report instead', () => {
			const x: S = { t: 0, s: sB, ms: 0.4, ok: false, n: 0, error: 'nxdomain' };
			expect(stallsOf(x)).toEqual([]);
			const report = buildReport([{ runner: 'local', stack: 's', probe: probe(line(x), line(x)), events: '', caddy: '' }]);
			expect(report.runners.local.stacks[0].errors).toEqual({ [sB]: { nxdomain: 2 } });
		});
	});

	describe('dns2-u05 jitter below 1 s is no stall', () => {
		test('200 healthy samples with jitter up to 900 ms give no episode and no probe gap', () => {
			const samples: S[] = [];
			for (let i = 0; i < 50; i++) for (const s of [sA, sA4, sB, sB4]) samples.push({ t: i * 500, s, ms: 0.5 + ((i * 37) % 900) });
			const log = parsed(...lines(samples));
			expect(log.samples).toHaveLength(200);
			expect(findStalls(log)).toEqual([]);
			expect(findEpisodes(log)).toEqual([]);
			expect(probeGaps(log)).toEqual([]);
		});
	});

	describe('dns2-u06 stalls merge consecutive stalled samples', () => {
		test('consecutive stalled samples are one stall; an ok sample ends it', () => {
			const log = parsed(...lines([
				timeout(0, sA), timeout(500, sA), timeout(1000, sA),
				{ t: 1500, s: sA, ms: 2 },
				timeout(2000, sA),
			]));
			expect(findStalls(log)).toEqual([
				{ series: sA, start: T0, end: T0 + 6000, samples: 3 },
				{ series: sA, start: T0 + 2000, end: T0 + 7000, samples: 1 },
			]);
		});

		test('a skip between two stalled samples does not end the stall, and a skip after the last one extends it', () => {
			const between = parsed(...lines([timeout(0, sA, 3000)]), skip(3500, sA), ...lines([timeout(4000, sA, 3000)]));
			expect(findStalls(between)).toEqual([{ series: sA, start: T0, end: T0 + 7000, samples: 2 }]);
			const after = parsed(...lines([timeout(0, sA, 3000)]), skip(3200, sA), ...lines([{ t: 4000, s: sA, ms: 1 }]));
			expect(findStalls(after)).toEqual([{ series: sA, start: T0, end: T0 + 3200, samples: 1 }]);
		});

		test('stalls of different series stay apart', () => {
			const log = parsed(...lines([timeout(0, sA), timeout(0, sB)]));
			expect(findStalls(log).map(s => s.series).sort()).toEqual([sA, sB]);
		});
	});

	describe('dns2-u07 episodes and their scope', () => {
		test('overlapping stalls on both ns,q=ip series are one episode of scope all-ns', () => {
			const log = parsed(...lines([timeout(0, sA), timeout(1000, sB)], series(sA4, 0, 2000), series(sB4, 0, 2000)));
			expect(findEpisodes(log)).toEqual([{ start: T0, end: T0 + 6000, durationMs: 6000, series: [sA, sB], scope: 'all-ns', ipOnly: true, stalls: 2 }]);
		});

		test('a stall on one series only lists that series', () => {
			const log = parsed(...lines([timeout(0, sA)], series(sB, 0, 1000)));
			const episodes = findEpisodes(log);
			expect(episodes).toHaveLength(1);
			expect(episodes[0].scope).toEqual([sA]);
		});

		test('stalls that do not overlap are separate episodes', () => {
			const log = parsed(...lines([timeout(0, sA), timeout(8000, sB)]));
			const episodes = findEpisodes(log);
			expect(episodes.map(e => [e.start - T0, e.end - T0, e.scope])).toEqual([[0, 5000, [sA]], [8000, 13000, [sB]]]);
		});

		test('a stall of the resolv series joins the episode but never makes it all-ns on its own', () => {
			const log = parsed(...lines([timeout(0, resolv, 10_000)], series(sA, 0, 1000), series(sB, 0, 1000)));
			const episodes = findEpisodes(log);
			expect(episodes).toHaveLength(1);
			expect(episodes[0].scope).toEqual([resolv]);
		});
	});

	describe('dns2-u08 ip-only', () => {
		test('stalls in q=ip and none in q=ip4 are ip-only', () => {
			const log = parsed(...lines([timeout(0, sA), timeout(0, sB)], series(sA4, 0, 1000), series(sB4, 0, 1000)));
			expect(findEpisodes(log).map(e => e.ipOnly)).toEqual([true]);
		});

		test('a q=ip4 stall in the same episode makes it not ip-only', () => {
			const log = parsed(...lines([timeout(0, sA), timeout(0, sB), timeout(0, sA4)]));
			expect(findEpisodes(log).map(e => [e.scope, e.ipOnly])).toEqual([['all-ns', false]]);
		});
	});

	describe('dns2-u09 the nearest event before', () => {
		const events = [ev(1000, 'start'), ev(2000, 'connect', 'x', 'network'), ev(2500, 'died'), ev(2600, 'remove'), ev(5000, 'start')];

		test('picks the latest start or connect at or before the time, with its gap', () => {
			expect(nearestEventBefore(events, T0 + 4000)).toEqual({ event: events[1], gapMs: 2000 });
			expect(nearestEventBefore(events, T0 + 2000)).toEqual({ event: events[1], gapMs: 0 });
		});

		test('an event after the time is never chosen, and died and remove are not triggers', () => {
			expect(nearestEventBefore(events, T0 + 4499)?.event).toBe(events[1]); // 5000 is 501 ms after: out of the 500 ms tolerance (RU-D1)
			expect(nearestEventBefore(events, T0 + 2600)?.event).toBe(events[1]);
			expect(nearestEventBefore(events, T0 + 5000)).toEqual({ event: events[4], gapMs: 0 });
		});

		test('none before the first trigger', () => {
			expect(nearestEventBefore(events, T0 + 499)).toBeNull(); // the first start is 501 ms after
			expect(nearestEventBefore([ev(10, 'died'), ev(20, 'remove')], T0 + 5000)).toBeNull();
			expect(nearestEventBefore([], T0)).toBeNull();
		});
	});

	describe('dns2-u09b the 500 ms tolerance after the start (RU-D1)', () => {
		// podman stamps `start` after the process has begun: a first lookup can precede its own container's start event
		const start = 10_000;
		const earlier = ev(start - 2000, 'start', 'earlier');
		test('an event 18 ms after the episode start is chosen over an earlier one 2 s before, with a negative gap', () => {
			const own = ev(start + 18, 'start', 'own');
			expect(nearestEventBefore([earlier, own], T0 + start)).toEqual({ event: own, gapMs: -18 });
		});

		test('an event exactly 500 ms after is chosen; 600 ms after is not', () => {
			expect(nearestEventBefore([earlier, ev(start + 500, 'start', 'own')], T0 + start)).toEqual({ event: ev(start + 500, 'start', 'own'), gapMs: -500 });
			expect(nearestEventBefore([earlier, ev(start + 600, 'start', 'own')], T0 + start)).toEqual({ event: earlier, gapMs: 2000 });
		});

		test('died and remove events after the start are still not triggers', () => {
			expect(nearestEventBefore([earlier, ev(start + 10, 'died', 'own'), ev(start + 20, 'remove', 'own')], T0 + start)?.event).toBe(earlier);
		});
	});

	describe('dns2-u10 coverage', () => {
		const span = { start: T0, end: T0 + 10_000 };

		test('the fraction of the span within 3 s after a trigger; overlapping windows are not counted twice', () => {
		// windows [e - 500, e + 3000] (RU-D1): [-2500,1000] cut to [0,1000]; [500,4000] and [1500,5000] merge with it to [0,5000]; [8500,12000] cut to [8500,10000]; 5000 + 1500 = 6500
			const events = [ev(-2000, 'start'), ev(1000, 'start'), ev(2000, 'connect', 'x', 'network'), ev(9000, 'start')];
			expect(coverage(events, span)).toBeCloseTo(0.65, 12);
		});

		test('dns2-u10b one event at e over [e - 1 s, e + 5 s] covers exactly 3.5 s of 6 s (the window is [e - 500 ms, e + 3 s])', () => {
			const e = T0 + 50_000;
			expect(coverage([{ ...ev(50_000, 'start') }], { start: e - 1000, end: e + 5000 })).toBeCloseTo(3500 / 6000, 12);
		});

		test('died and remove events do not open a window; no events means 0', () => {
			expect(coverage([ev(1000, 'died'), ev(2000, 'remove')], span)).toBe(0);
			expect(coverage([], span)).toBe(0);
		});

		test('the window is a parameter that defaults to 3 s', () => {
			expect(coverage([ev(0, 'start')], span, 1000)).toBeCloseTo(0.1, 12);
			expect(coverage([ev(0, 'start')], span)).toBeCloseTo(0.3, 12);
		});
	});

	describe('dns2-u11 binomialTail P(X >= m; n, c)', () => {
	// By hand:
	//  n=5, m=5, c=0.1: only X=5, 0.1^5 = 1e-5
	//  n=4, m=1, c=0.5: 1 - P(X=0) = 1 - 0.5^4 = 1 - 0.0625 = 0.9375
	//  n=3, m=2, c=0.25: P(2) = 3 * 0.25^2 * 0.75 = 0.140625; P(3) = 0.25^3 = 0.015625; sum = 0.15625
		test('matches three hand-computed values', () => {
			expect(binomialTail(5, 5, 0.1)).toBeCloseTo(1e-5, 14);
			expect(binomialTail(4, 1, 0.5)).toBeCloseTo(0.9375, 14);
			expect(binomialTail(3, 2, 0.25)).toBeCloseTo(0.15625, 14);
		});

		test('the edges: m = 0 is certain, m above n is impossible', () => {
			expect(binomialTail(5, 0, 0.3)).toBe(1);
			expect(binomialTail(5, 6, 0.3)).toBe(0);
		});
	});

	describe('dns2-u12 the D7 verdict', () => {
		test('confirmed: n >= 3 and the tail is at most 0.01', () => {
			expect(verdict(5, 5, 0.1)).toEqual({ verdict: 'confirmed', reason: 'tail-at-most-0.01', tail: expect.closeTo(1e-5, 14) });
		});

		test('refuted: n >= 3 and the tail is at least 0.2', () => {
			expect(verdict(4, 1, 0.5)).toEqual({ verdict: 'refuted', reason: 'tail-at-least-0.2', tail: expect.closeTo(0.9375, 14) });
		});

		test('not established: n >= 3 and the tail is between 0.01 and 0.2', () => {
			expect(verdict(3, 2, 0.25)).toEqual({ verdict: 'not-established', reason: 'tail-between', tail: expect.closeTo(0.15625, 14) });
		});

		test('not established with n below 3, however small the tail (here 0.01^2 = 1e-4)', () => {
			expect(verdict(2, 2, 0.01)).toEqual({ verdict: 'not-established', reason: 'n-below-3', tail: expect.closeTo(1e-4, 14) });
			expect(verdict(0, 0, 0.1).verdict).toBe('not-established');
		});

		test('the report computes n, m, c and the verdict per runner; episodes under 1 s are not counted in n', () => {
		// Three all-ns episodes in a 100 s probe: starts at 11 s, 42 s and 80 s. Triggers: start at 10 s and at 40 s.
		// The first two are within 3 s of a trigger (gaps 1 s and 2 s), the third is 40 s after the last one.
			const windows: [number, number][] = [[11_000, 12_000], [42_000, 43_000], [80_000, 81_000]];
			const all = [...series(sA, 0, 100_000, windows), ...series(sB, 0, 100_000, windows)];
			const events = [ev(10_000, 'start'), ev(40_000, 'start')].map(e => JSON.stringify({ ...e }));
			const report = buildReport([{ runner: 'r', stack: 's', probe: probe(...lines(all)), events: events.join('\n'), caddy: '' }]);
			const r = report.runners.r;
			// observed span: the first sample start (0) to the last sample's end (99 500 + 1 ms)
			expect(r.n).toBe(3);
			expect(r.m).toBe(2);
			expect(r.c).toBeCloseTo(7000 / 99_501, 6); // two windows of 3.5 s ([e - 500, e + 3000])
			expect(r.verdict).toEqual(verdict(3, 2, r.c));
			expect(r.stacks[0].episodes.map(e => e.nearest === 'none' ? 'none' : e.nearest.gapMs)).toEqual([1000, 2000, 40_000]);
			expect(r.stacks[0].episodes.map(e => e.within)).toEqual([true, true, false]);
		});

		test('events stamped 0 to 500 ms after the episodes\' starts count in m (RU-D1)', () => {
			const windows: [number, number][] = [[11_000, 12_000], [42_000, 43_000], [80_000, 81_000]];
			const all = [...series(sA, 0, 100_000, windows), ...series(sB, 0, 100_000, windows)];
			// 0 ms, 200 ms and 500 ms after the starts: gaps 0, -200 and -500
			const events = [ev(11_000, 'start'), ev(42_200, 'start'), ev(80_500, 'connect', 'x', 'network')].map(e => JSON.stringify({ ...e }));
			const report = buildReport([{ runner: 'r', stack: 's', probe: probe(...lines(all)), events: events.join('\n'), caddy: '' }]);
			expect(report.runners.r.n).toBe(3);
			expect(report.runners.r.m).toBe(3);
			expect(report.runners.r.stacks[0].episodes.map(e => e.nearest === 'none' ? 'none' : e.nearest.gapMs)).toEqual([0, -200, -500]);
		});

		test('an episode of 0 ms (one timeout sample at 0 ms on both ns series) is all-ns but not counted in n', () => {
			const report = buildReport([{
				runner: 'r', stack: 's', events: '', caddy: '',
				probe: probe(line({ t: 0, s: sA, ms: 0, ok: false, n: 0, error: 'timeout' }), line({ t: 0, s: sB, ms: 0, ok: false, n: 0, error: 'timeout' })),
			}]);
			expect(report.runners.r.stacks[0].episodes).toHaveLength(1);
			expect(report.runners.r.n).toBe(0);
		});

		test('h2 is reported when half or more of the episodes are single-series, or when they are ip-only', () => {
			const singleReport = buildReport([{ runner: 'r', stack: 's', events: '', caddy: '', probe: probe(...lines([timeout(0, sA), { t: 10_000, s: sA, ms: 1 }, timeout(20_000, sA), { t: 30_000, s: sA, ms: 1 }, timeout(40_000, sB)])) }]);
			expect(singleReport.runners.r.h2).toEqual({ reported: true, singleSeriesEpisodes: 3, ipOnlyEpisodes: 0 });

			const ipOnly = buildReport([{ runner: 'r', stack: 's', events: '', caddy: '', probe: probe(...lines([timeout(0, sA), timeout(0, sB), { t: 0, s: sA4, ms: 1 }, { t: 0, s: sB4, ms: 1 }])) }]);
			expect(ipOnly.runners.r.h2).toEqual({ reported: true, singleSeriesEpisodes: 0, ipOnlyEpisodes: 1 });

			const shared = buildReport([{ runner: 'r', stack: 's', events: '', caddy: '', probe: probe(...lines([timeout(0, sA), timeout(0, sB), timeout(0, sA4), timeout(0, sB4)])) }]);
			expect(shared.runners.r.h2).toEqual({ reported: false, singleSeriesEpisodes: 0, ipOnlyEpisodes: 0 });
		});
	});

	describe('dns2-u13 the Caddy join', () => {
		const caddy = (startMs: number, durationS = 10, msg = 'dial tcp: lookup server: i/o timeout'): string => JSON.stringify({
			level: 'error', ts: (T0 + startMs) / 1000 + durationS, logger: 'http.log.error.log0', msg,
			request: { remote_ip: '10.89.0.9', method: 'POST', uri: '/joplin-server/api/sessions?token=abc', host: 'web:8080' },
			duration: durationS, status: 502,
		});
		const allNs = (at: number, len = 5000): S[] => [timeout(at, sA, len), timeout(at, sB, len)];

		test('a lookup line overlapped by an all-ns episode is matched, by a single-series one partial, by none unmatched', () => {
			const episodes = findEpisodes(parsed(...lines(allNs(2000), [{ t: 15_000, s: sA, ms: 1 }, timeout(30_000, sA)])));
			const joined = joinCaddyLines([caddy(0), caddy(29_000), caddy(100_000)].join('\n'), episodes);
			expect(joined.map(j => j.result)).toEqual(['matched', 'partial', 'unmatched']);
			expect(joined[0]).toMatchObject({ start: T0, end: T0 + 10_000, durationMs: 10_000, method: 'POST', path: '/joplin-server/api/sessions', clientIp: '10.89.0.9', status: 502 });
		});

		test('lines that are not lookup timeouts are ignored, and the query string never reaches the join', () => {
			const text = [
				caddy(0, 10, 'dial tcp 10.89.1.2:22300: connect: connection refused'),
				caddy(0, 10, 'dial tcp: lookup server on 10.89.1.1:53: no such host'),
				JSON.stringify({ level: 'info', msg: 'handled request', status: 200, duration: 0.004 }),
				'not json',
				caddy(0),
			].join('\n');
			const joined = joinCaddyLines(text, []);
			expect(joined).toHaveLength(1);
			expect(JSON.stringify(joined)).not.toContain('token');
		});

		test('the H3 precondition holds at 80 % matched or partial and fails at 79 %', () => {
		// one long all-ns episode [0, 1000 s]; each of the 100 lines is 10 s long, inside it or far after it
			const long = (inside: number): ReturnType<typeof buildReport> => {
				const caddyLines = Array.from({ length: 100 }, (_, i) => caddy(i < inside ? 10_000 + i * 10_000 / 100 : 5_000_000 + i * 20_000));
				return buildReport([{ runner: 'r', stack: 's', events: '', caddy: caddyLines.join('\n'), probe: probe(...lines(allNs(0, 1_000_000))) }]);
			};
			expect(long(80).runners.r.precondition).toMatchObject({ lines: 100, covered: 80, share: 0.8, ok: true });
			expect(long(79).runners.r.precondition).toMatchObject({ lines: 100, covered: 79, share: 0.79, ok: false });
		});

		test('no Caddy lines is a precondition that holds (nothing to refute)', () => {
			const report = buildReport([{ runner: 'r', stack: 's', events: '', caddy: '', probe: probe(line({ t: 0, s: sA, ms: 1 })) }]);
			expect(report.runners.r.precondition).toMatchObject({ lines: 0, ok: true });
		});

		test('the precondition fails when a probe gap overlaps an unmatched line, even above 80 %', () => {
		// series sA has samples at 0 and 20 s (a 20 s gap, no stall); the unmatched line lies inside the gap
			const gapLog = [line({ t: 0, s: sA, ms: 1 }), line({ t: 20_000, s: sA, ms: 1 }), ...lines(allNs(40_000, 20_000))];
			const covered = Array.from({ length: 9 }, (_, i) => caddy(41_000 + i * 100));
			const report = buildReport([{ runner: 'r', stack: 's', events: '', caddy: [...covered, caddy(5000, 5)].join('\n'), probe: probe(...gapLog) }]);
			expect(report.runners.r.precondition).toMatchObject({ lines: 10, covered: 9, unmatchedInGap: 1, ok: false });
		});
	});

	describe('dns2-u17 the probe\'s nameserver order against web\'s (RU-D2)', () => {
		const web = (...ns: string[]): string => `search dns.podman\n${ns.map(n => `nameserver ${n}`).join('\n')}\n`;
		const input = (webResolv?: string, caddy = ''): Parameters<typeof buildReport>[0][number] => ({ runner: 'r', stack: 's', events: '', caddy, probe: probe(line({ t: 0, s: sA, ms: 1 })), ...(webResolv === undefined ? {} : { webResolv }) });
		const caddyAt = (startMs: number): string => JSON.stringify({ level: 'error', ts: (T0 + startMs) / 1000 + 10, msg: 'dial tcp: lookup server: i/o timeout', request: { remote_ip: '10.89.0.9', method: 'GET', uri: '/x' }, duration: 10, status: 502 });

		test('the same order is true, the reverse is false, a missing or empty file is unknown', () => {
			expect(buildReport([input(web(nsA, nsB))]).runners.r.stacks[0].resolvOrderMatchesWeb).toBe(true);
			expect(buildReport([input(web(nsB, nsA))]).runners.r.stacks[0].resolvOrderMatchesWeb).toBe(false);
			expect(buildReport([input()]).runners.r.stacks[0].resolvOrderMatchesWeb).toBe('unknown');
			expect(buildReport([input('')]).runners.r.stacks[0].resolvOrderMatchesWeb).toBe('unknown');
		});

		test('a Caddy line reports which of web\'s nameservers came first, and null without the file', () => {
			expect(buildReport([input(web(nsB, nsA), caddyAt(0))]).runners.r.stacks[0].caddy.lines[0].webFirstNameserver).toBe(nsB);
			expect(buildReport([input(undefined, caddyAt(0))]).runners.r.stacks[0].caddy.lines[0].webFirstNameserver).toBeNull();
		});
	});

	describe('dns2-u18 an incomplete events tail (RU-D3b)', () => {
		const windows: [number, number][] = [[80_000, 81_000]];
		const all = [...series(sA, 0, 100_000, windows), ...series(sB, 0, 100_000, windows)];
		const ofEvents = (...rows: string[]) => buildReport([{ runner: 'r', stack: 's', probe: probe(...lines(all)), events: rows.join('\n'), caddy: '' }]).runners.r;
		const start = JSON.stringify(ev(10_000, 'start'));

		test('the marker is read and reported, and is not an unparsed line', () => {
			const r = ofEvents(start, '{"tail":"incomplete"}');
			expect(r.stacks[0].eventsTail).toBe('incomplete');
			expect(r.stacks[0].unparsedEvents).toBe(0);
			expect(ofEvents(start).stacks[0].eventsTail).toBe('complete');
		});

		test('an episode after the last event of an incomplete file counts in n and not in m', () => {
			const r = ofEvents(start, '{"tail":"incomplete"}');
			expect([r.n, r.m]).toEqual([1, 0]);
			expect(r.stacks[0].episodes[0].within).toBe(false);
		});
	});

	describe('dns2-u19 dns2-u20 contract probes are controls, not data (RU-D6)', () => {
		const composeFile = 'nst-e2e-abc_dns-watch_1.log';
		const probeFile = 'nst-dns2-c2-dnswatch-probe-only-run1.log';
		const windows: [number, number][] = [[11_000, 12_000], [42_000, 43_000], [80_000, 81_000]];
		const stalled = probe(...lines(series(sA, 0, 100_000, windows), series(sB, 0, 100_000, windows)));
		const healthy = probe(...lines(series(sA, 0, 100_000), series(sB, 0, 100_000)));
		const events = [ev(10_000, 'start'), ev(40_000, 'start')].map(e => JSON.stringify(e)).join('\n');
		const compose = { runner: 'r', stack: 'nst-e2e-abc', probe: healthy, events, caddy: '', probeFile: composeFile };
		const planted = { runner: 'r', stack: 'contract/dns-2/dns2-c2#probe', probe: stalled, events, caddy: '', probeFile };

		test('u19 the runner figures are those of the compose stack alone; the probe is listed as a control', () => {
			const alone = buildReport([compose]).runners.r;
			const both = buildReport([compose, planted]).runners.r;
			expect([both.n, both.m, both.c, both.verdict]).toEqual([alone.n, alone.m, alone.c, alone.verdict]);
			expect(both.n).toBe(0);
			expect(both.stacks.map(x => [x.stack, x.kind])).toEqual([['nst-e2e-abc', 'compose']]);
			expect(both.controls).toEqual([{ stack: 'contract/dns-2/dns2-c2#probe', kind: 'contract-probe', episodes: 3 }]);
			expect(both.h2).toEqual(alone.h2);
			expect(both.precondition).toEqual(alone.precondition);
		});

		test('u19 the classification follows the probe-log name; without a name a stack is a compose stack', () => {
			expect(buildReport([{ ...planted, probeFile: undefined }]).runners.r.stacks.map(x => x.kind)).toEqual(['compose']);
			expect(buildReport([{ ...compose, probeFile: 'x_dns-watch_1.log' }, { ...planted, stack: 'p2' }]).runners.r.controls.map(c => c.stack)).toEqual(['p2']);
		});

		test('u20 a runner with only contract probes has n = 0, is not established (n below 3) and lists them as controls', () => {
			const r = buildReport([planted, { ...planted, stack: 'contract/dns-2/dns2-c1#probe', probe: healthy }]).runners.r;
			expect([r.n, r.m]).toEqual([0, 0]);
			expect(r.verdict.verdict).toBe('not-established');
			expect(r.verdict.reason).toBe('n-below-3');
			expect(r.stacks).toEqual([]);
			expect(r.controls.map(c => [c.stack, c.episodes])).toEqual([['contract/dns-2/dns2-c2#probe', 3], ['contract/dns-2/dns2-c1#probe', 0]]);
		});
	});

	describe('dns2-u21 dns2-u22 the Caddy line in web\'s order (RU-D11, descriptive, not part of D7)', () => {
		const S = 20_000;
		const webText = `search dns.podman\nnameserver ${nsA}\nnameserver ${nsB}\n`;
		const caddyLine = JSON.stringify({ level: 'error', ts: (T0 + S) / 1000 + 10, msg: 'dial tcp: lookup server: i/o timeout', request: { remote_ip: '10.89.0.9', method: 'GET', uri: '/x' }, duration: 10, status: 502 });
		// a stall is one timeout sample [t, t + ms]; both series exist and are otherwise healthy
		const withStalls = (stalls: S[], webResolv: string | null = webText, events = ''): ReturnType<typeof buildReport>['runners'][string]['stacks'][number]['caddy']['lines'][number] => {
			const log = probe(...lines([{ t: 0, s: sA, ms: 1 }, { t: 0, s: sB, ms: 1 }, ...stalls, { t: 90_000, s: sA, ms: 1 }, { t: 90_000, s: sB, ms: 1 }]));
			return buildReport([{ runner: 'r', stack: 's', probe: log, events, caddy: caddyLine, ...(webResolv === null ? {} : { webResolv }) }]).runners.r.stacks[0].caddy.lines[0];
		};
		const stallOf = (series_: string, t: number, ms = 1000): S => ({ t, s: series_, ms, ok: false, n: 0, error: 'timeout' });

		test('u21 both: web\'s first nameserver stalls in the first 5 s and its second in the rest', () => {
			expect(withStalls([stallOf(sA, S + 1000), stallOf(sB, S + 6000)]).webOrder).toBe('both');
		});

		test('u21 first-only, second-only and none', () => {
			expect(withStalls([stallOf(sA, S + 1000)]).webOrder).toBe('first-only');
			expect(withStalls([stallOf(sB, S + 6000)]).webOrder).toBe('second-only');
			expect(withStalls([stallOf(sA, S + 50_000), stallOf(sB, S + 50_000)]).webOrder).toBe('none');
		});

		test('u21 web\'s order, not the probe\'s: with web\'s nameservers reversed the same stalls are second-only first', () => {
			const reversed = `nameserver ${nsB}\nnameserver ${nsA}\n`;
			// sA stalls in the second half: its web's second nameserver when reversed, so second-only; in web's own order (sA first) it is none
			expect(withStalls([stallOf(sA, S + 6000)]).webOrder).toBe('none');
			expect(withStalls([stallOf(sA, S + 6000)], reversed).webOrder).toBe('second-only');
			expect(withStalls([stallOf(sA, S + 6000)], reversed).webFirstNameserver).toBe(nsB);
		});

		test('u21 the 5 s boundary, on each side, inclusive: a first-nameserver stall starting at +5000 counts, at +5001 not', () => {
			expect(withStalls([stallOf(sA, S + 5000), stallOf(sB, S + 7000)]).webOrder).toBe('both');
			expect(withStalls([stallOf(sA, S + 5001), stallOf(sB, S + 7000)]).webOrder).toBe('second-only');
		});

		test('u21 the 5 s boundary on the second side: a second-nameserver stall ending at +5000 counts, ending at +4999 not', () => {
			expect(withStalls([stallOf(sA, S + 1000), stallOf(sB, S + 4000)]).webOrder).toBe('both');
			expect(withStalls([stallOf(sA, S + 1000), stallOf(sB, S + 3999)]).webOrder).toBe('first-only');
		});

		test('u21 unknown without web-resolv.conf', () => {
			expect(withStalls([stallOf(sA, S + 1000), stallOf(sB, S + 6000)], null).webOrder).toBe('unknown');
			expect(withStalls([stallOf(sA, S + 1000)], '').webOrder).toBe('unknown');
		});

		const eventsAt = (...rows: PodmanEvent[]): string => rows.map(r => JSON.stringify(r)).join('\n');

		test('u22 each line has its nearest event before, with the signed gap (the 500 ms tolerance of RU-D1)', () => {
			const near = withStalls([], webText, eventsAt(ev(S - 2000, 'start', 'earlier'), ev(S + 18, 'start', 'own'))).nearest;
			expect(near).toMatchObject({ name: 'own', status: 'start', gapMs: -18 });
		});

		test('u22 an event 600 ms after the line\'s start is not chosen; 500 ms after is', () => {
			expect(withStalls([], webText, eventsAt(ev(S - 2000, 'start', 'earlier'), ev(S + 600, 'start', 'late'))).nearest).toMatchObject({ name: 'earlier', gapMs: 2000 });
			expect(withStalls([], webText, eventsAt(ev(S - 2000, 'start', 'earlier'), ev(S + 500, 'start', 'edge'))).nearest).toMatchObject({ name: 'edge', gapMs: -500 });
		});

		test('u22 none without events, and died or remove are not triggers', () => {
			expect(withStalls([], webText, '').nearest).toBe('none');
			expect(withStalls([], webText, eventsAt(ev(S - 100, 'died', 'x'), ev(S - 50, 'remove', 'x'))).nearest).toBe('none');
		});

		test('the runner figures do not change with the new fields: n, m, c, the precondition and the verdict are those of a log without web-resolv.conf', () => {
			const stalls = [stallOf(sA, S + 1000, 60_000), stallOf(sB, S + 1000, 60_000)];
			const make = (webResolv?: string) => buildReport([{ runner: 'r', stack: 's', probe: probe(...lines([{ t: 0, s: sA, ms: 1 }, { t: 0, s: sB, ms: 1 }, ...stalls])), events: eventsAt(ev(S, 'start')), caddy: caddyLine, ...(webResolv === undefined ? {} : { webResolv }) }]).runners.r;
			const a = make(webText);
			const b = make();
			expect([a.n, a.m, a.c, a.verdict, a.precondition, a.h2]).toEqual([b.n, b.m, b.c, b.verdict, b.precondition, b.h2]);
		});
	});

	describe('dns2-u14 probe gaps', () => {
		test('no sample start for 2.5 s outside a stall is a gap; exactly 2 s is not', () => {
			const log = parsed(...lines([{ t: 0, s: sA, ms: 1 }, { t: 500, s: sA, ms: 1 }, { t: 3000, s: sA, ms: 1 }, { t: 5000, s: sA, ms: 1 }]));
			expect(probeGaps(log)).toEqual([{ series: sA, start: T0 + 500, end: T0 + 3000, durationMs: 2500 }]);
		});

		test('the same gap inside a stall is not reported', () => {
			const log = parsed(...lines([timeout(1000, sA), timeout(3500, sA)]));
			expect(probeGaps(log)).toEqual([]);
		});

		test('a skip line counts as the probe being alive', () => {
			const log = parsed(...lines([{ t: 0, s: sA, ms: 1 }, { t: 4000, s: sA, ms: 1 }]), skip(1500, sA), skip(3000, sA));
			expect(probeGaps(log)).toEqual([]);
		});
	});

	describe('dns2-u15 runner and stack from paths', () => {
		test('the runner is the test-results-e2e-<runner> folder; else NOTESTEAD_RUNNER; else local', () => {
			const p = 'x/test-results-e2e-ubuntu-24.04-arm/test-results/e2e/stack/nst-e2e-abc/nst-e2e-abc_web_1.log';
			expect(runnerOfPath(p, {})).toBe('ubuntu-24.04-arm');
			expect(runnerOfPath('a/test-results-e2e-ubuntu-24.04/test-results/contract/x.log', { NOTESTEAD_RUNNER: 'other' })).toBe('ubuntu-24.04');
			expect(runnerOfPath('test-results/e2e/stack/p/x.log', { NOTESTEAD_RUNNER: 'ubuntu-24.04' })).toBe('ubuntu-24.04');
			expect(runnerOfPath('test-results/e2e/stack/p/x.log', {})).toBe('local');
		});

		test('the stack is the directory after stack/, else the directory below test-results', () => {
			expect(stackOfPath('x/test-results-e2e-ubuntu-24.04-arm/test-results/e2e/stack/nst-e2e-abc/nst-e2e-abc_web_1.log')).toBe('nst-e2e-abc');
			expect(stackOfPath('x/test-results-e2e-ubuntu-24.04/test-results/contract/m1-s7/c1r1/stack/nst-e2e-q_web_1.log')).toBe('contract/m1-s7/c1r1/stack');
			expect(stackOfPath('plain/dir/file.log')).toBe('plain/dir');
		});
	});
});
