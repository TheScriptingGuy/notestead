// DNS-2 timeline join (docs/test-plans/DNS-2.md D6 and D7): pure functions over the dns-watch probe log, the normalised
// podman events (tests/stack/podmanEvents.ts) and the Caddy `lookup server … i/o timeout` lines of the `web` container.
// No I/O. The thresholds are planner-owned: 1 s (stalled sample, episode in n), 3 s (event window), 2 s (probe gap),
// 80 % (Caddy precondition), 0.01 and 0.2 (tails), 3 (minimum n). Never change them here.

export const stalledMs = 1000;
export const eventWindowMs = 3000;
// RU-D1: podman stamps `start` after the process has begun, so an event up to one probe tick after an episode's start still
// counts as before it, and the chance window opens as early.
export const eventToleranceMs = 500;
export const probeGapMs = 2000;
export const preconditionShare = 0.8;
export const confirmedTail = 0.01;
export const refutedTail = 0.2;
export const minEpisodes = 3;
// RU-D11: Go waits 5 s on web's first nameserver before it asks the second
export const webSplitMs = 5000;

export interface ProbeHeader {
	go: string;
	intervalMs: number;
	nameservers: string[];
	search: string[];
	options: string[];
	started: number;
}

export interface ProbeSample {
	t: number;
	s: string;
	ms: number;
	ok: boolean;
	n: number;
	error: string | null;
}

export interface ProbeSkip {
	t: number;
	s: string;
}

export interface ProbeLog {
	header: ProbeHeader | null;
	samples: ProbeSample[];
	skips: ProbeSkip[];
	malformed: number;
}

export interface PodmanEvent {
	t: number;
	type: string;
	status: string;
	name: string;
	network?: string;
	test: boolean;
}

const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);

export const parseProbeLog = (text: string): ProbeLog => {
	const log: ProbeLog = { header: null, samples: [], skips: [], malformed: 0 };
	for (const raw of text.split('\n')) {
		if (raw.trim() === '') continue;
		let value: unknown;
		try {
			value = JSON.parse(raw);
		} catch {
			log.malformed++;
			continue;
		}
		if (typeof value !== 'object' || value === null || Array.isArray(value)) {
			log.malformed++;
			continue;
		}
		const o = value as Record<string, unknown>;
		if (o.probe === 'dns-watch') {
			log.header ??= {
				go: typeof o.go === 'string' ? o.go : '',
				intervalMs: typeof o.interval_ms === 'number' ? o.interval_ms : 0,
				nameservers: strings(o.nameservers),
				search: strings(o.search),
				options: strings(o.options),
				started: typeof o.started === 'number' ? o.started : 0,
			};
		} else if (typeof o.t === 'number' && typeof o.s === 'string' && o.skip === true) {
			log.skips.push({ t: o.t, s: o.s });
		} else if (typeof o.t === 'number' && typeof o.s === 'string' && typeof o.ms === 'number' && typeof o.ok === 'boolean') {
			log.samples.push({ t: o.t, s: o.s, ms: o.ms, ok: o.ok, n: typeof o.n === 'number' ? o.n : 0, error: typeof o['err'] === 'string' ? o['err'] : null });
		} else {
			log.malformed++;
		}
	}
	return log;
};

export interface Stall {
	series: string;
	start: number;
	end: number;
	samples: number;
}

const isStalled = (s: ProbeSample): boolean => s.ms >= stalledMs || s.error === 'timeout';

export const findStalls = (log: ProbeLog): Stall[] => {
	const stalls: Stall[] = [];
	const names = [...new Set(log.samples.map(s => s.s))];
	for (const name of names) {
		const samples = log.samples.filter(s => s.s === name).sort((a, b) => a.t - b.t);
		const skips = log.skips.filter(s => s.s === name).map(s => s.t);
		let run: Stall | undefined;
		const close = (boundary: number): void => {
			if (!run) return;
			for (const t of skips) if (t >= run.start && t < boundary) run.end = Math.max(run.end, t);
			stalls.push(run);
			run = undefined;
		};
		for (const s of samples) {
			if (isStalled(s)) {
				if (run) {
					run.end = Math.max(run.end, s.t + s.ms);
					run.samples++;
				} else {
					run = { series: name, start: s.t, end: s.t + s.ms, samples: 1 };
				}
			} else {
				close(s.t);
			}
		}
		close(Infinity);
	}
	return stalls.sort((a, b) => a.start - b.start || a.series.localeCompare(b.series));
};

export interface Episode {
	start: number;
	end: number;
	durationMs: number;
	series: string[];
	scope: 'all-ns' | string[];
	ipOnly: boolean;
	stalls: number;
}

const allSeries = (log: ProbeLog): string[] => [...new Set([...log.samples.map(s => s.s), ...log.skips.map(s => s.s)])];

export const findEpisodes = (log: ProbeLog): Episode[] => {
	const nsIp = allSeries(log).filter(s => /^ns=[^,]+,q=ip$/.test(s));
	const hasIp4 = allSeries(log).some(s => s.endsWith(',q=ip4'));
	const groups: { start: number; end: number; stalls: Stall[] }[] = [];
	for (const stall of findStalls(log)) {
		const last = groups[groups.length - 1];
		if (last && stall.start <= last.end) {
			last.end = Math.max(last.end, stall.end);
			last.stalls.push(stall);
		} else {
			groups.push({ start: stall.start, end: stall.end, stalls: [stall] });
		}
	}
	return groups.map(g => {
		const series = [...new Set(g.stalls.map(s => s.series))].sort();
		const allNs = nsIp.length > 0 && nsIp.every(s => series.includes(s));
		return {
			start: g.start,
			end: g.end,
			durationMs: g.end - g.start,
			series,
			scope: allNs ? 'all-ns' : series,
			ipOnly: hasIp4 && series.some(s => s.endsWith(',q=ip')) && !series.some(s => s.endsWith(',q=ip4')),
			stalls: g.stalls.length,
		};
	});
};

const isTrigger = (e: PodmanEvent): boolean => (e.type === 'container' && e.status === 'start') || e.status === 'connect';

export const nearestEventBefore = (events: PodmanEvent[], t: number): { event: PodmanEvent; gapMs: number } | null => {
	let best: PodmanEvent | undefined;
	for (const e of events) if (isTrigger(e) && e.t <= t + eventToleranceMs && (!best || e.t >= best.t)) best = e;
	// signed: negative when the event is stamped after the start
	return best ? { event: best, gapMs: t - best.t } : null;
};

export const coverage = (events: PodmanEvent[], span: { start: number; end: number }, windowMs = eventWindowMs): number => {
	const length = span.end - span.start;
	if (length <= 0) return 0;
	const windows = events.filter(isTrigger)
		.map(e => [Math.max(e.t - eventToleranceMs, span.start), Math.min(e.t + windowMs, span.end)] as [number, number])
		.filter(([a, b]) => b > a)
		.sort((a, b) => a[0] - b[0]);
	let covered = 0;
	let edge = -Infinity;
	for (const [a, b] of windows) {
		const from = Math.max(a, edge);
		if (b > from) covered += b - from;
		edge = Math.max(edge, b);
	}
	return covered / length;
};

// P(X >= m) for X ~ Binomial(n, c).
export const binomialTail = (n: number, m: number, c: number): number => {
	if (m <= 0) return 1;
	if (m > n) return 0;
	let sum = 0;
	let choose = 1;
	for (let k = 0; k <= n; k++) {
		if (k > 0) choose = choose * (n - k + 1) / k;
		if (k >= m) sum += choose * c ** k * (1 - c) ** (n - k);
	}
	return Math.min(1, sum);
};

export interface Verdict {
	verdict: 'confirmed' | 'refuted' | 'not-established';
	reason: 'tail-at-most-0.01' | 'tail-at-least-0.2' | 'tail-between' | 'n-below-3';
	tail: number;
}

export const verdict = (n: number, m: number, c: number): Verdict => {
	const tail = binomialTail(n, m, c);
	if (n < minEpisodes) return { verdict: 'not-established', reason: 'n-below-3', tail };
	if (tail <= confirmedTail) return { verdict: 'confirmed', reason: 'tail-at-most-0.01', tail };
	if (tail >= refutedTail) return { verdict: 'refuted', reason: 'tail-at-least-0.2', tail };
	return { verdict: 'not-established', reason: 'tail-between', tail };
};

export interface CaddyLine {
	start: number;
	end: number;
	durationMs: number;
	method: string;
	path: string;
	clientIp: string;
	status: number | null;
	// the first nameserver of web's own resolv.conf (null when the stack kept no copy); filled in by buildReport
	webFirstNameserver: string | null;
	// descriptive only (RU-D11), never part of D7: `both` when web's first nameserver stalls in [start, start + 5 s] and its second in
	// [start + 5 s, end] (a rolling stall, which an all-ns overlap cannot tell from a single-nameserver loss); `unknown` without web's file
	webOrder: 'both' | 'first-only' | 'second-only' | 'none' | 'unknown';
	// the nearest event before the line's start (D6 with the 500 ms tolerance)
	nearest: { t: number; type: string; status: string; name: string; gapMs: number } | 'none';
	result: 'matched' | 'partial' | 'unmatched';
}

const lookupTimeout = /\blookup server\b[^"]*i\/o timeout/;

export const joinCaddyLines = (text: string, episodes: Episode[]): CaddyLine[] => {
	const out: CaddyLine[] = [];
	for (const raw of text.split('\n')) {
		if (!raw.includes('lookup server') || !raw.startsWith('{')) continue;
		let o: Record<string, unknown>;
		try {
			o = JSON.parse(raw) as Record<string, unknown>;
		} catch {
			continue;
		}
		if (typeof o.msg !== 'string' || !lookupTimeout.test(o.msg) || typeof o.ts !== 'number') continue;
		const durationMs = typeof o.duration === 'number' ? Math.round(o.duration * 1000) : 0;
		const end = Math.round(o.ts * 1000);
		const start = end - durationMs;
		const req = (o.request ?? {}) as Record<string, unknown>;
		const overlapping = episodes.filter(e => e.start <= end && e.end >= start);
		out.push({
			start,
			end,
			durationMs,
			method: typeof req.method === 'string' ? req.method : '',
			path: typeof req.uri === 'string' ? req.uri.split('?')[0] : '',
			clientIp: typeof req.client_ip === 'string' ? req.client_ip : typeof req.remote_ip === 'string' ? req.remote_ip : '',
			status: typeof o.status === 'number' ? o.status : null,
			webFirstNameserver: null,
			webOrder: 'unknown',
			nearest: 'none',
			result: overlapping.some(e => e.scope === 'all-ns') ? 'matched' : overlapping.length > 0 ? 'partial' : 'unmatched',
		});
	}
	return out;
};

export interface Gap {
	series: string;
	start: number;
	end: number;
	durationMs: number;
}

export const probeGaps = (log: ProbeLog): Gap[] => {
	const gaps: Gap[] = [];
	const stalls = findStalls(log);
	for (const name of allSeries(log)) {
		const times = [...log.samples.filter(s => s.s === name).map(s => s.t), ...log.skips.filter(s => s.s === name).map(s => s.t)].sort((a, b) => a - b);
		for (let i = 1; i < times.length; i++) {
			const a = times[i - 1];
			const b = times[i];
			if (b - a > probeGapMs && !stalls.some(s => s.series === name && s.start <= a && s.end >= b)) gaps.push({ series: name, start: a, end: b, durationMs: b - a });
		}
	}
	return gaps.sort((a, b) => a.start - b.start || a.series.localeCompare(b.series));
};

export const runnerOfPath = (path: string, env: Record<string, string | undefined> = process.env): string => {
	const m = /(?:^|\/)test-results-e2e-([^/]+)(?:\/|$)/.exec(path);
	if (m) return m[1];
	return env.NOTESTEAD_RUNNER ? env.NOTESTEAD_RUNNER : 'local';
};

export const stackOfPath = (path: string): string => {
	const parts = path.split('/').filter(p => p !== '');
	const dirs = parts.slice(0, -1);
	const at = parts.lastIndexOf('stack');
	if (at >= 0 && parts.length - at - 1 >= 2) return parts[at + 1];
	const root = dirs.lastIndexOf('test-results');
	const below = root >= 0 ? dirs.slice(root + 1) : dirs.slice(-2);
	return below.join('/');
};

export interface StackInput {
	runner: string;
	stack: string;
	probe: string;
	events: string;
	caddy: string;
	// web's /etc/resolv.conf of the same stack (web-resolv.conf), when the stack kept it
	webResolv?: string;
	// the probe log's file name: `*_dns-watch_1.log` is a compose stack, `nst-*-dnswatch-*.log` a contract probe (RU-D6); none means compose
	probeFile?: string;
}

export interface EpisodeReport extends Episode {
	nearest: { t: number; type: string; status: string; name: string; gapMs: number } | 'none';
	within: boolean;
}

export type StackKind = 'compose' | 'contract-probe';

export interface StackReport {
	runner: string;
	stack: string;
	kind: StackKind;
	header: ProbeHeader | null;
	samples: number;
	malformed: number;
	events: number;
	unparsedEvents: number;
	// `incomplete` when the events file ends with the {"tail":"incomplete"} marker (the journal had not delivered the last events)
	eventsTail: 'complete' | 'incomplete';
	// whether the probe's nameserver order is web's (RU-D2: podman does not promise it); `unknown` without web's file
	resolvOrderMatchesWeb: boolean | 'unknown';
	episodes: EpisodeReport[];
	stalls: number;
	coverage: { c: number; observedMs: number; coveredMs: number };
	probeGaps: Gap[];
	caddy: { lines: CaddyLine[]; matched: number; partial: number; unmatched: number };
	errors: Record<string, Record<string, number>>;
}

export interface Control {
	stack: string;
	kind: 'contract-probe';
	episodes: number;
}

export interface RunnerReport {
	// compose stacks only: the only data of the decision rule
	stacks: StackReport[];
	// the contract probes (no-fault control and planted stalls), judged by their own tests, never part of n, m or c
	controls: Control[];
	n: number;
	m: number;
	c: number;
	verdict: Verdict;
	precondition: { lines: number; covered: number; share: number; unmatchedInGap: number; ok: boolean };
	h2: { reported: boolean; singleSeriesEpisodes: number; ipOnlyEpisodes: number };
}

export interface Report {
	runners: Record<string, RunnerReport>;
}

const parseEvents = (text: string): { events: PodmanEvent[]; unparsed: number; incomplete: boolean } => {
	const events: PodmanEvent[] = [];
	let unparsed = 0;
	let incomplete = false;
	for (const raw of text.split('\n')) {
		if (raw.trim() === '') continue;
		try {
			const o = JSON.parse(raw) as Record<string, unknown>;
			if (o.tail === 'incomplete') {
				incomplete = true;
			} else if (typeof o.t === 'number' && typeof o.status === 'string' && typeof o.type === 'string') {
				events.push({ t: o.t, type: o.type, status: o.status, name: typeof o.name === 'string' ? o.name : 'other', test: o.test === true, ...(typeof o.network === 'string' ? { network: o.network } : {}) });
			} else {
				unparsed++;
			}
		} catch {
			unparsed++;
		}
	}
	return { events: events.sort((a, b) => a.t - b.t), unparsed, incomplete };
};

const kindOf = (probeFile: string | undefined): StackKind => (probeFile !== undefined && /(^|\/)nst-.*-dnswatch-.*\.log$/.test(probeFile) ? 'contract-probe' : 'compose');

const stackReport = (input: StackInput): StackReport => {
	const log = parseProbeLog(input.probe);
	const { events, unparsed, incomplete } = parseEvents(input.events);
	const webNs = (input.webResolv ?? '').split('\n').map(l => /^\s*nameserver\s+(\S+)/.exec(l)?.[1]).filter((x): x is string => x !== undefined);
	const episodes = findEpisodes(log);
	const gaps = probeGaps(log);
	const first = log.samples.length > 0 ? Math.min(...log.samples.map(s => s.t)) : 0;
	const last = log.samples.length > 0 ? Math.max(...log.samples.map(s => s.t + s.ms)) : 0;
	const c = coverage(events, { start: first, end: last });
	const stalls = findStalls(log);
	const stalledIn = (ip: string, from: number, to: number): boolean => stalls.some(st => st.series === `ns=${ip},q=ip` && st.start <= to && st.end >= from);
	const lines = joinCaddyLines(input.caddy, episodes).map((l): CaddyLine => {
		const near = nearestEventBefore(events, l.start);
		const first = webNs.length >= 2 ? stalledIn(webNs[0], l.start, l.start + webSplitMs) : false;
		const second = webNs.length >= 2 ? stalledIn(webNs[1], l.start + webSplitMs, l.end) : false;
		return {
			...l,
			webFirstNameserver: webNs[0] ?? null,
			webOrder: webNs.length < 2 ? 'unknown' : first && second ? 'both' : first ? 'first-only' : second ? 'second-only' : 'none',
			nearest: near ? { t: near.event.t, type: near.event.type, status: near.event.status, name: near.event.name, gapMs: near.gapMs } : 'none',
		};
	});
	const errors: Record<string, Record<string, number>> = {};
	for (const s of log.samples) {
		if (s.error === null) continue;
		errors[s.s] ??= {};
		errors[s.s][s.error] = (errors[s.s][s.error] ?? 0) + 1;
	}
	return {
		runner: input.runner,
		stack: input.stack,
		kind: kindOf(input.probeFile),
		header: log.header,
		samples: log.samples.length,
		malformed: log.malformed,
		events: events.length,
		unparsedEvents: unparsed,
		eventsTail: incomplete ? 'incomplete' : 'complete',
		resolvOrderMatchesWeb: webNs.length === 0 || !log.header ? 'unknown' : log.header.nameservers.length === webNs.length && log.header.nameservers.every((n, i) => n === webNs[i]),
		episodes: episodes.map(e => {
			const near = nearestEventBefore(events, e.start);
			return {
				...e,
				nearest: near ? { t: near.event.t, type: near.event.type, status: near.event.status, name: near.event.name, gapMs: near.gapMs } : 'none',
				within: near !== null && near.gapMs >= -eventToleranceMs && near.gapMs <= eventWindowMs,
			};
		}),
		stalls: findStalls(log).length,
		coverage: { c, observedMs: last - first, coveredMs: c * (last - first) },
		probeGaps: gaps,
		caddy: { lines, matched: lines.filter(l => l.result === 'matched').length, partial: lines.filter(l => l.result === 'partial').length, unmatched: lines.filter(l => l.result === 'unmatched').length },
		errors,
	};
};

export const buildReport = (inputs: StackInput[]): Report => {
	const runners: Record<string, RunnerReport> = {};
	for (const runner of [...new Set(inputs.map(i => i.runner))]) {
		const all = inputs.filter(i => i.runner === runner).map(stackReport);
		const stacks = all.filter(x => x.kind === 'compose');
		const controls: Control[] = all.filter(x => x.kind === 'contract-probe').map(x => ({ stack: x.stack, kind: 'contract-probe', episodes: x.episodes.length }));
		const allNsEpisodes = stacks.flatMap(s => s.episodes).filter(e => e.scope === 'all-ns' && e.durationMs >= stalledMs);
		const n = allNsEpisodes.length;
		const m = allNsEpisodes.filter(e => e.within).length;
		const observed = stacks.reduce((a, s) => a + s.coverage.observedMs, 0);
		const c = observed > 0 ? stacks.reduce((a, s) => a + s.coverage.coveredMs, 0) / observed : 0;
		const lines = stacks.reduce((a, s) => a + s.caddy.lines.length, 0);
		const covered = stacks.reduce((a, s) => a + s.caddy.matched + s.caddy.partial, 0);
		const unmatchedInGap = stacks.reduce((a, s) => a + s.caddy.lines.filter(l => l.result === 'unmatched' && s.probeGaps.some(g => g.start <= l.end && g.end >= l.start)).length, 0);
		const share = lines > 0 ? covered / lines : 1;
		const episodes = stacks.flatMap(s => s.episodes);
		const single = episodes.filter(e => e.scope !== 'all-ns').length;
		const ipOnly = episodes.filter(e => e.ipOnly).length;
		runners[runner] = {
			stacks,
			controls,
			n,
			m,
			c,
			verdict: verdict(n, m, c),
			precondition: { lines, covered, share, unmatchedInGap, ok: share >= preconditionShare && unmatchedInGap === 0 },
			h2: { reported: episodes.length > 0 && (single * 2 >= episodes.length || ipOnly * 2 >= episodes.length), singleSeriesEpisodes: single, ipOnlyEpisodes: ipOnly },
		};
	}
	return { runners };
};
