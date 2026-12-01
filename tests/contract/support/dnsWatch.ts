// DNS-2 contract helpers (docs/test-plans/DNS-2.md WO-3): the dns-watch probe image and containers, and the waits that
// need samples to exist. The probe only observes: nothing here retries or skips because of what it sees; every wait is
// a bounded `waitFor` for samples to have been logged.
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildDnsWatch } from '../../stack/images.ts';
import { parseProbeLog } from '../../support/dnsTimeline.ts';
import type { ProbeLog } from '../../support/dnsTimeline.ts';
import { lazyImage } from './headless.ts';
import { containerLogs, ipOf, nodeImage, podman, runId, runLabel, testLabel, waitFor } from './podman.ts';
import type { Stack } from './podman.ts';

// NOTESTEAD_DNS_WATCH_IMAGE (a prebuilt image) or built once per run from tests/fixtures/dns-2/dns-watch.
export const dnsWatchImage = (): string => lazyImage('dns-watch', () => {
	if (process.env.NOTESTEAD_DNS_WATCH_IMAGE) return { image: process.env.NOTESTEAD_DNS_WATCH_IMAGE, prebuilt: true };
	const logs = mkdtempSync(join(tmpdir(), 'nst-dnswatch-build-'));
	return { image: buildDnsWatch(logs) };
});

export interface DnsWatchSpec {
	// the container is named nst-<suite>-dnswatch-<role>-<run>, so the timeline tool finds its log
	role: string;
	host: number;
	// every network the probe joins; the fixed address `host` applies to the suite network
	networks: string[];
	// a resolv.conf to mount over podman's own (the planted-stall cases)
	resolvConf?: string;
}

export const startDnsWatch = (stack: Stack, spec: DnsWatchSpec): string => {
	const name = `nst-${stack.suite}-dnswatch-${spec.role}-${runId()}`;
	const args = ['run', '-d', '--name', name, '--label', `${testLabel}=contract`, '--label', `${runLabel}=${runId()}`, '--read-only', '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges', '--tmpfs', '/tmp'];
	for (const network of spec.networks) args.push('--network', network === stack.net ? `${network}:ip=${ipOf(stack, spec.host)}` : network);
	if (spec.resolvConf) args.push('-v', `${spec.resolvConf}:/etc/resolv.conf:ro,Z`);
	args.push(dnsWatchImage());
	stack.containers.push(name);
	podman(args);
	return name;
};

export const probeLog = (name: string): string => containerLogs(name);

// The parsed log once at least `count` completed samples of `series` exist.
export const waitForSamples = (name: string, series: string, count: number, opts: { timeoutMs?: number } = {}): Promise<ProbeLog> => waitFor(`${count} samples of ${series} in the log of ${name}`, async () => {
	const log = parseProbeLog(probeLog(name));
	return log.samples.filter(s => s.s === series).length >= count ? log : undefined;
}, { timeoutMs: opts.timeoutMs ?? 60_000, intervalMs: 500 });

// podman's own resolv.conf for a container on exactly these networks, from a throwaway container (never hand-written).
export const resolvBaseFor = (stack: Stack, networks: string[]): string => {
	const args = ['run', '--rm', '--name', `nst-${stack.suite}-resolvbase-${runId()}`, '--label', `${testLabel}=contract`, '--label', `${runLabel}=${runId()}`];
	for (const network of networks) args.push('--network', network);
	args.push(nodeImage, 'cat', '/etc/resolv.conf');
	const text = podman(args).stdout;
	mkdirSync(stack.logsDir, { recursive: true });
	writeFileSync(join(stack.logsDir, 'resolv.base'), text);
	return text;
};
