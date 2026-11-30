// DNS-2 F-STALL (docs/test-plans/DNS-2.md "Replan under ADR-0012"): a UDP forwarder at `<prefix>.54` that is silent for a set time
// after it is armed and otherwise forwards to the suite network's gateway (taken from podman's own resolv.conf, never hand-written).
// `web`'s only nameserver is this fixture, so Go's second attempt (after 5 s) goes to the same server, the "N1 = N2" case.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { baseResolvConf } from './dns.ts';
import { containerLogs, ipOf, nodeImage, podman, repoRoot, startContainer, waitFor } from './podman.ts';
import type { Stack } from './podman.ts';

export const stallHost = 54;
export const stallFixture = join(repoRoot, 'tests', 'fixtures', 'dns-2', 'udp-stall.mjs');

export interface Stall {
	name: string;
	ip: string;
	gateway: string;
}

const nameservers = (resolvConf: string): string[] => resolvConf.split('\n').map(l => /^\s*nameserver\s+(\S+)/.exec(l)?.[1]).filter((x): x is string => x !== undefined);

// The gateway is the first nameserver of podman's own resolv.conf for a container on the suite network (baseResolvConf).
export const startStall = async (stack: Stack): Promise<Stall> => {
	const base = baseResolvConf(stack);
	const gateway = nameservers(base)[0];
	if (!gateway) throw new Error(`the base resolv.conf has no nameserver line:\n${base}`);
	const name = startContainer(stack, {
		role: 'stall',
		host: stallHost,
		image: nodeImage,
		env: { UPSTREAM: gateway },
		volumes: [`${stallFixture}:/fixture/udp-stall.mjs:ro,Z`],
		command: ['node', '/fixture/udp-stall.mjs'],
	});
	await waitFor(`${name} ready`, async () => (containerLogs(name).split('\n').some(l => l.trim() === 'ready') ? true : undefined), { timeoutMs: 60_000 });
	return { name, ip: ipOf(stack, stallHost), gateway };
};

export const stallLog = (stall: Stall): string => containerLogs(stall.name);

const countLines = (stall: Stall, prefix: string): number => stallLog(stall).split('\n').filter(l => l.startsWith(prefix)).length;

// How many `quiet-end` lines the fixture has logged: the end of a silence is a line, never a sleep.
export const quietEnds = (stall: Stall): number => countLines(stall, 'quiet-end');

// Arms the silence and returns when the fixture has logged `armed` (the silence runs from that moment). `client`: silent only for that address.
export const arm = async (stall: Stall, ms: number, client?: string): Promise<void> => {
	const before = countLines(stall, 'armed ');
	const line = `arm ${ms}${client ? ` client ${client}` : ''}`;
	podman(['exec', stall.name, 'node', '-e', "require('net').connect(5354, '127.0.0.1', function () { this.end(process.argv[1] + '\\n'); })", line]);
	await waitFor(`${stall.name} armed`, async () => (countLines(stall, 'armed ') > before ? true : undefined), { timeoutMs: 30_000, intervalMs: 50 });
};

// web's resolv.conf with F-STALL as its only nameserver: every other line of podman's file kept.
export const stallOnlyResolv = (stack: Stack, base: string, ip: string): string => {
	const lines = base.split('\n');
	const first = lines.findIndex(l => /^\s*nameserver\s+/.test(l));
	if (first < 0) throw new Error(`the base resolv.conf has no nameserver line:\n${base}`);
	const text = [...lines.slice(0, first), `nameserver ${ip}`, ...lines.slice(first).filter(l => !/^\s*nameserver\s+/.test(l))].join('\n');
	mkdirSync(stack.logsDir, { recursive: true });
	const file = join(stack.logsDir, 'resolv.stall-only');
	writeFileSync(file, text);
	return file;
};
