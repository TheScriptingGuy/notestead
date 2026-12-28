// DNS2-AC2 (docs/test-plans/DNS-2.md dns2-s1): the compose test stack carries the dns-watch probe (plan D5). A real stack
// (server, web, dns-watch): the probe is healthy and sees web's nameservers, answers, and after downStack the logs dir
// holds its log and podman-events.jsonl, and the timeline tool runs over it. Only the web image of this contract run is
// built (the headless and device images are not started here).
import { describe, expect, test } from '@jest/globals';
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { downStack, healthOf, newStack, podmanSync, projectContainers, upCore } from '../../stack/stack.ts';
import { parseProbeLog } from '../../support/dnsTimeline.ts';
import { dnsWatchImage } from '../support/dnsWatch.ts';
import { containerLogs, repoRoot, waitFor, webImageInfo } from '../support/podman.ts';

const minute = 60_000;

const nameservers = (resolvConf: string): string[] => resolvConf.split('\n').map(l => /^\s*nameserver\s+(\S+)/.exec(l)?.[1]).filter((x): x is string => x !== undefined);

const listOf = (resolvConf: string, key: string): string[] => resolvConf.split('\n').flatMap(l => (l.trim().split(/\s+/)[0] === key ? l.trim().split(/\s+/).slice(1) : []));

describe('dns2-s1 the compose stack carries dns-watch', () => {
	test('dns2-s1 dns-watch is healthy, sees web\'s nameservers and answers; its log and the events log are in the logs dir after down', async () => {
		// M5-S4 VERIFY: the contract run's own dns-watch image (lazy, shared with dns-watch.test.ts and silence.test.ts) is taken
		// before the stack starts; the stack must leave it in place (its teardown removes only what it built itself).
		const runDnsWatch = dnsWatchImage();
		const saved = { web: process.env.NOTESTEAD_WEB_IMAGE, headless: process.env.NOTESTEAD_HEADLESS_IMAGE, device: process.env.NOTESTEAD_DEVICE_IMAGE, dnsWatch: process.env.NOTESTEAD_DNS_WATCH_IMAGE };
		process.env.NOTESTEAD_WEB_IMAGE = webImageInfo().image;
		// The stack uses the run's image as prebuilt, so it neither builds the tag again nor removes it at down.
		process.env.NOTESTEAD_DNS_WATCH_IMAGE = runDnsWatch;
		process.env.NOTESTEAD_HEADLESS_IMAGE = 'localhost/notestead-unused:headless';
		process.env.NOTESTEAD_DEVICE_IMAGE = 'localhost/notestead-unused:device';
		const logsDir = join(repoRoot, 'test-results', 'contract', 'dns-2', 'stack-probe');
		// this test's own results dir: a log of an earlier run must not count
		rmSync(logsDir, { recursive: true, force: true });
		const state = newStack({ name: 'dns2-s1', logsDir });
		let downed = false;
		try {
			await upCore(state, 8 * minute);
			const containers = projectContainers(state.project);
			expect(Object.keys(containers).sort()).toEqual(['dns-watch', 'server', 'web']);
			const probe = containers['dns-watch'];
			expect(healthOf(['dns-watch'], containers)[0].status).toBe('healthy');

			const header = parseProbeLog(containerLogs(probe)).header;
			const webResolv = podmanSync(['exec', containers.web, 'cat', '/etc/resolv.conf']).stdout;
			expect(nameservers(webResolv)).toHaveLength(2);
			// RU-D2: podman gives two containers on the same networks their nameservers in either order, so the claim is set equality
			// (the probe asks the same nameservers as web), plus the same search and options lists
			expect([...(header?.nameservers ?? [])].sort()).toEqual([...nameservers(webResolv)].sort());
			expect(header?.search).toEqual(listOf(webResolv, 'search'));
			expect(header?.options).toEqual(listOf(webResolv, 'options'));

			const log = await waitFor('20 answered samples per nameserver series', async () => {
				const parsed = parseProbeLog(containerLogs(probe));
				const answered = (series: string): number => parsed.samples.filter(s => s.s === series && s.ok && s.n >= 1).length;
				const series = (header?.nameservers ?? []).flatMap(ns => [`ns=${ns},q=ip`, `ns=${ns},q=ip4`]);
				return series.every(s => answered(s) >= 20) ? parsed : undefined;
			}, { timeoutMs: 2 * minute });
			expect(log.malformed).toBe(0);

			await downStack(state);
			downed = true;
			// The run's dns-watch image survives the stack (with the stack building and removing the same tag, a later dns-watch.test.ts
			// found only a stale record and podman tried to pull the tag from a registry).
			expect({ image: runDnsWatch, exists: spawnSync('podman', ['image', 'exists', runDnsWatch]).status }).toEqual({ image: runDnsWatch, exists: 0 });
			const files = readdirSync(logsDir);
			expect(files.filter(f => f.endsWith('_dns-watch_1.log'))).toHaveLength(1);
			expect(files).toContain('podman-events.jsonl');
			const rows = readFileSync(join(logsDir, 'podman-events.jsonl'), 'utf8').split('\n').filter(l => l !== '').map(l => JSON.parse(l) as { status?: string; name?: string; unparsed?: boolean });
			expect(rows.filter(r => r.unparsed)).toEqual([]);
			// RU-D3b: the stream is held until the probe's own died or remove arrived; no incomplete-tail marker
			expect(rows.some(r => (r.status === 'died' || r.status === 'remove') && r.name === containers['dns-watch'])).toBe(true);
			expect(rows.filter(r => 'tail' in r)).toEqual([]);
			// RU-D2: web's own resolv.conf is kept next to the logs
			expect(readFileSync(join(logsDir, 'web-resolv.conf'), 'utf8')).toBe(webResolv);
			for (const role of ['server', 'web', 'dns-watch']) expect(rows.some(r => r.status === 'start' && r.name === containers[role])).toBe(true);

			const tool = spawnSync(process.execPath, [join(repoRoot, 'tests', 'harness', 'tools', 'dns-timeline.ts'), logsDir, '--out', join(logsDir, 'dns-timeline.json')], { encoding: 'utf8' });
			expect({ code: tool.status, stderr: tool.stderr.slice(-300) }).toEqual({ code: 0, stderr: '' });
			expect(existsSync(join(logsDir, 'dns-timeline.json'))).toBe(true);
			const report = JSON.parse(readFileSync(join(logsDir, 'dns-timeline.json'), 'utf8')) as { runners: Record<string, { stacks: { resolvOrderMatchesWeb: unknown; eventsTail: unknown }[] }> };
			const stacks = Object.values(report.runners).flatMap(r => r.stacks);
			expect(stacks).toHaveLength(1);
			expect(typeof stacks[0].resolvOrderMatchesWeb).toBe('boolean');
			expect(stacks[0].eventsTail).toBe('complete');
		} finally {
			if (!downed) await downStack(state);
			for (const [key, value] of [['NOTESTEAD_WEB_IMAGE', saved.web], ['NOTESTEAD_HEADLESS_IMAGE', saved.headless], ['NOTESTEAD_DEVICE_IMAGE', saved.device], ['NOTESTEAD_DNS_WATCH_IMAGE', saved.dnsWatch]] as const) {
				if (value === undefined) delete process.env[key];
				else process.env[key] = value;
			}
		}
	}, 12 * minute);
});
