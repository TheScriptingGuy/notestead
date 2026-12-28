// DNS2-AC2 (docs/test-plans/DNS-2.md dns2-c0 to c4): the dns-watch probe (tests/fixtures/dns-2/dns-watch, a Go program that
// resolves `server` with Go's own resolver, the one Caddy uses) and the podman events log, on real podman networks.
//  c0  the probe's Go minor is the Caddy binary's Go minor, and its nameservers are podman's own for the network pair
//  c1  no fault: 40 samples per nameserver series, all answered, no episode, no probe gap (the control)
//  c2  NEG: F-SINK (DNS-1) first in resolv.conf, so the timeline reports an episode on the sink's series only, and its
//      nearest event before is the probe container's own start (from the real events log)
//  c3  NEG: F-SINK as the only nameserver, so the episode is all-ns and the default resolver fails at the 10 s cut
//  c4  the events log of the harness: start and connect appear, an unlabelled name is `other`, no raw file is left
// The story rule (plan): nothing here waits, retries or skips because of what the probe sees; every wait is a bounded
// `waitFor` for samples to exist. The verdicts come from tests/support/dnsTimeline.ts, never from ad hoc parsing.
import { afterAll, beforeAll, describe, expect, test } from '@jest/globals';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startEventLog } from '../../stack/podmanEvents.ts';
import type { EventLog } from '../../stack/podmanEvents.ts';
import { buildReport, findStalls, parseProbeLog } from '../../support/dnsTimeline.ts';
import type { PodmanEvent } from '../../support/dnsTimeline.ts';
import { baseResolvConf, sinkQueries, startSink, writeResolvVariants } from '../support/dns.ts';
import { dnsWatchImage, probeLog, resolvBaseFor, startDnsWatch, waitForSamples } from '../support/dnsWatch.ts';
import {
	containerLogs, createStack, freeSubnetPrefix, nodeImage, podman, runId, runLabel, startContainer, teardownStack, testLabel, waitFor, webImageInfo,
} from '../support/podman.ts';
import type { Stack } from '../support/podman.ts';

const idle = ['node', '-e', 'setInterval(() => {}, 1 << 30)'];
const minute = 60_000;

// The `server` stand-in: the probe only needs the name to resolve.
const startTarget = (stack: Stack, host = 30): string => startContainer(stack, { role: 'server', host, image: nodeImage, args: ['--network-alias', 'server'], command: idle });

const nameservers = (resolvConf: string): string[] => resolvConf.split('\n').map(l => /^\s*nameserver\s+(\S+)/.exec(l)?.[1]).filter((x): x is string => x !== undefined);

const readEvents = (file: string): (PodmanEvent & { unparsed?: boolean })[] => readFileSync(file, 'utf8').split('\n').filter(l => l.trim() !== '').map(l => JSON.parse(l) as PodmanEvent & { unparsed?: boolean });

// The report of one probe, from the real log and the real events file (never an ad hoc parse).
const reportOf = (name: string, eventsFile: string, label: string) => buildReport([{ runner: 'local', stack: label, probe: probeLog(name), events: readFileSync(eventsFile, 'utf8'), caddy: '' }]).runners.local;

describe('DNS2-AC2 the dns-watch probe and the events log', () => {
	// M5-S4 VERIFY: every `podman events` child this file starts is stopped at the end, also when a step before its own stop() threw
	// (a failed beforeAll left one running, and Jest never exited). stopSync is idempotent.
	const openEventLogs: EventLog[] = [];
	const eventLog = (...args: Parameters<typeof startEventLog>): EventLog => {
		const log = startEventLog(...args);
		openEventLogs.push(log);
		return log;
	};
	afterAll(() => {
		for (const log of openEventLogs.splice(0)) log.stopSync();
	});

	describe('dns2-c0 dns2-c1 the probe on two networks, no fault', () => {
		let stack: Stack;
		let second: string;
		let probe: string;
		let base: string;
		let eventsFile: string;

		beforeAll(async () => {
			webImageInfo(); // fail fast, before any container starts
			dnsWatchImage();
			stack = createStack('dns2-c1', 'dns-2');
			second = `nst-dns2-c1b-${runId()}`;
			const prefix = freeSubnetPrefix();
			podman(['network', 'create', '--internal', '--subnet', `${prefix}.0/24`, '--label', `${testLabel}=contract`, '--label', `${runLabel}=${runId()}`, second]);
			startTarget(stack);
			base = resolvBaseFor(stack, [stack.net, second]);
			const events = eventLog(join(stack.logsDir, 'events'));
			probe = startDnsWatch(stack, { role: 'probe', host: 40, networks: [stack.net, second] });
			await waitForSamples(probe, `ns=${nameservers(base)[0]},q=ip`, 40, { timeoutMs: minute });
			for (const ns of nameservers(base)) {
				for (const q of ['ip', 'ip4']) await waitForSamples(probe, `ns=${ns},q=${q}`, 40, { timeoutMs: minute });
			}
			eventsFile = await events.stop();
		});

		afterAll(() => {
			teardownStack(stack);
			if (second) podman(['network', 'rm', '-f', second], { allowFail: true });
		});

		test('dns2-c0 the header names the Caddy binary\'s Go minor and podman\'s own nameservers', () => {
			const caddyInfo = podman(['run', '--rm', '--entrypoint', 'caddy', '--label', `${testLabel}=contract`, '--label', `${runLabel}=${runId()}`, webImageInfo().image, 'build-info']).stdout;
			const caddyGo = /^go\s+go(\d+\.\d+)/m.exec(caddyInfo)?.[1];
			const header = parseProbeLog(probeLog(probe)).header;
			expect(caddyGo).toBeDefined();
			expect(header?.go.replace(/^go(\d+\.\d+).*$/, '$1')).toBe(caddyGo);
			expect(nameservers(base)).toHaveLength(2);
			// RU-D9 F1: podman gives two containers on the same networks their nameservers in either order, so against podman's file for the
			// pair the claim is set equality
			expect([...(header?.nameservers ?? [])].sort()).toEqual([...nameservers(base)].sort());
			// RU-D9 F2: the header is a faithful parse, in order, of the file the probe actually has (the scratch image has no cat: podman cp)
			const probeResolv = join(stack.logsDir, 'probe-resolv.conf');
			podman(['cp', `${probe}:/etc/resolv.conf`, probeResolv]);
			expect(header?.nameservers).toEqual(nameservers(readFileSync(probeResolv, 'utf8')));
			expect(header?.intervalMs).toBe(500);
		});

		test('dns2-c1 40 samples per nameserver series, every one answered with an address: no episode and no probe gap', () => {
			const log = parseProbeLog(probeLog(probe));
			const counts: Record<string, number> = {};
			for (const s of log.samples.filter(x => x.s.startsWith('ns='))) counts[s.s] = (counts[s.s] ?? 0) + 1;
			expect(Object.keys(counts).sort()).toEqual(nameservers(base).flatMap(ns => [`ns=${ns},q=ip`, `ns=${ns},q=ip4`]).sort());
			for (const [series, count] of Object.entries(counts)) expect({ series, enough: count >= 40 }).toEqual({ series, enough: true });
			const bad = log.samples.filter(s => !s.ok || s.n < 1).map(s => ({ series: s.s, error: s.error, n: s.n }));
			expect(bad).toEqual([]);
			expect(log.malformed).toBe(0);
			const report = reportOf(probe, eventsFile, 'dns2-c1');
			expect(report.stacks[0].episodes).toEqual([]);
			expect(report.stacks[0].probeGaps).toEqual([]);
		});
	});

	describe('dns2-c2 dns2-c3 the planted stall (NEG)', () => {
		let stack: Stack;
		let sink: Awaited<ReturnType<typeof startSink>>;
		let variants: ReturnType<typeof writeResolvVariants>;

		beforeAll(async () => {
			webImageInfo();
			dnsWatchImage();
			stack = createStack('dns2-c2', 'dns-2');
			startTarget(stack);
			sink = await startSink(stack);
			variants = writeResolvVariants(stack, baseResolvConf(stack), sink.ip);
		});

		afterAll(() => teardownStack(stack));

		test('dns2-c2 a silent first nameserver: an episode on the sink\'s series only, started by the probe\'s own container start', async () => {
			const sinkSeries = `ns=${sink.ip},q=ip`;
			const before = sinkQueries(sink.name);
			const events = eventLog(join(stack.logsDir, 'events-c2'));
			const probe = startDnsWatch(stack, { role: 'probe-first', host: 41, networks: [stack.net], resolvConf: variants.sinkFirst });
			const log = await waitForSamples(probe, sinkSeries, 4, { timeoutMs: minute });
			const eventsFile = await events.stop();
			expect(sinkQueries(sink.name)).toBeGreaterThan(before);

			const sinkSamples = log.samples.filter(s => s.s === sinkSeries);
			expect(sinkSamples.map(s => [s.ok, s.error, s.ms >= 4500])).toEqual(sinkSamples.map(() => [false, 'timeout', true]));
			const gateway = (log.header?.nameservers ?? []).find(ns => ns !== sink.ip);
			expect(gateway).toBeDefined();
			expect(findStalls(log).filter(s => s.series.startsWith(`ns=${gateway},`))).toEqual([]);

			const report = reportOf(probe, eventsFile, 'dns2-c2');
			const episodes = report.stacks[0].episodes.filter(e => e.series.includes(sinkSeries));
			expect(episodes.length).toBeGreaterThanOrEqual(1);
			expect(episodes[0].scope).not.toBe('all-ns');
			expect(episodes.every(e => !e.series.some(s => s.startsWith(`ns=${gateway},`)))).toBe(true);
			const nearest = episodes[0].nearest;
			expect(nearest).not.toBe('none');
			if (nearest !== 'none') {
				// RU-D1: the probe's own start, even when podman stamps it a few ms after the first lookup; never the earlier container's
				expect({ name: nearest.name, status: nearest.status }).toEqual({ name: probe, status: 'start' });
				expect(nearest.gapMs).toBeGreaterThanOrEqual(-500);
				expect(nearest.gapMs).toBeLessThanOrEqual(3000);
			}
		});

		test('dns2-c3 a silent only nameserver: the episode is all-ns and the default resolver fails at the 10 s cut', async () => {
			const sinkSeries = `ns=${sink.ip},q=ip`;
			const before = sinkQueries(sink.name);
			const events = eventLog(join(stack.logsDir, 'events-c3'));
			const probe = startDnsWatch(stack, { role: 'probe-only', host: 42, networks: [stack.net], resolvConf: variants.sinkOnly });
			const log = await waitForSamples(probe, 'resolv,q=ip', 4, { timeoutMs: minute });
			const eventsFile = await events.stop();
			expect(sinkQueries(sink.name)).toBeGreaterThan(before);
			expect(log.header?.nameservers).toEqual([sink.ip]);

			const resolv = log.samples.filter(s => s.s === 'resolv,q=ip');
			expect(resolv.map(s => [s.ok, s.error, s.ms >= 9500 && s.ms <= 10_500])).toEqual(resolv.map(() => [false, 'timeout', true]));
			const report = reportOf(probe, eventsFile, 'dns2-c3');
			const episodes = report.stacks[0].episodes;
			expect(episodes.some(e => e.scope === 'all-ns' && e.series.includes(sinkSeries))).toBe(true);
		});
	});

	describe('dns2-c4 the events log of the harness', () => {
		let stack: Stack;
		let second: string;

		beforeAll(() => {
			stack = createStack('dns2-c4', 'dns-2');
			second = `nst-dns2-c4b-${runId()}`;
			podman(['network', 'create', '--subnet', `${freeSubnetPrefix()}.0/24`, '--label', `${testLabel}=contract`, '--label', `${runLabel}=${runId()}`, second]);
		});

		afterAll(() => {
			teardownStack(stack);
			if (second) podman(['network', 'rm', '-f', second], { allowFail: true });
		});

		test('dns2-c4 start and connect appear within 5 s, an unlabelled name is other, and no raw event file is left', async () => {
			mkdirSync(stack.logsDir, { recursive: true });
			const workDir = mkdtempSync(join(tmpdir(), 'nst-dns2-c4-'));
			const logsDir = join(stack.logsDir, 'events-c4');
			const events = eventLog(logsDir, { workDir });
			const began = Date.now();
			const labelled = startContainer(stack, { role: 'target', host: 30, image: nodeImage, command: ['node', '-e', 'console.log(Date.now()); setInterval(() => {}, 1 << 30)'] });
			podman(['network', 'connect', second, labelled]);
			// A container that is not a test container: only the run label, so the harness's own sweep removes it; its name has no `nst-` prefix.
			const unlabelled = `dns2-c4-unlabelled-${runId()}`;
			stack.containers.push(unlabelled);
			podman(['run', '-d', '--name', unlabelled, '--label', `${runLabel}=${runId()}`, nodeImage, ...idle]);
			const output = await waitFor('the first output of the labelled container', async () => /^\d{13}$/m.exec(containerLogs(labelled))?.[0], { timeoutMs: minute });
			// the journal delivers events with a delay: wait until the stream has the last of them
			await waitFor('the start of the unlabelled container in the events stream', async () => (events.read().some(e => 'status' in e && e.status === 'start' && e.name === 'other') ? true : undefined), { timeoutMs: minute });
			const file = await events.stop();

			const rows = readEvents(file);
			expect(rows.filter(r => r.unparsed)).toEqual([]);
			const started = rows.find(r => r.status === 'start' && r.name === labelled);
			const connected = rows.find(r => r.status === 'connect' && (r as { network?: string }).network === second);
			expect(started).toBeDefined();
			expect(connected).toMatchObject({ type: 'network', name: labelled, test: true });
			expect(started!.t - began).toBeLessThan(5000);
			expect(connected!.t - began).toBeLessThan(5000);
			// one clock: the container's first output follows its start event by less than 5 s
			expect(Number(output) - started!.t).toBeGreaterThanOrEqual(0);
			expect(Number(output) - started!.t).toBeLessThan(5000);

			expect(rows.find(r => r.status === 'start' && r.name === 'other')).toMatchObject({ test: false });
			expect(readFileSync(file, 'utf8')).not.toContain('dns2-c4-unlabelled');
			expect(readFileSync(file, 'utf8')).not.toMatch(/byparr/);
			// no raw stream is left, in the work dir or next to the normalised file
			expect(existsSync(workDir) ? readdirSync(workDir) : []).toEqual([]);
			expect(readdirSync(logsDir).filter(f => /raw/i.test(f))).toEqual([]);
		});
	});
});
