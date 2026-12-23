// M3-AC25, contract part (docs/backlog/M3.md §M3-S6d; docs/test-plans/M3-S6d.md; ADR-0003 A15 §4 (a)): the AC's own check, in the
// headless image as built (hardened: --read-only, /tmp a tmpfs, a volume at /data), with the pinned CLI and a throwaway joplin/server
// at the pin, the upload made by a LAN client through web's gateway (the ADR-0006 topology, tests/contract/m3-s6/support.ts).
//   ac25-c1  CONTROL first: entries planted in /data/cli-tmp (as the container's user, before the supervisor starts: the gated
//            entrypoint) are gone once /healthz reads ready, and /data/cli-tmp has mode 0700. The running `server start` CLI process has
//            TMPDIR=/data/cli-tmp in its environment; the supervisor's own process has no such TMPDIR. A multipart POST /api/resources
//            of a 3 000 000-byte marker file: /tmp holds no file of that size, /data/cli-tmp holds one (NEG: upstream's leak, made
//            visible where we put it). After the next cycle (armed by that write, WRITE_DEBOUNCE 60) /data/cli-tmp is empty, and the
//            resource still reads back through the gateway with a sha256 equal to the original.
// Only TMPDIR lines are read out of /proc/<pid>/environ, inside the container: nothing else of a process environment leaves it.
import { afterAll, beforeAll, describe, expect, test } from '@jest/globals';
import { createHash, randomBytes } from 'node:crypto';
import { createBack, createUser, execIn, gateFile, headlessImage, removeBack } from '../support/headless.ts';
import type { Back, Headless, HeadlessStack, User } from '../support/headless.ts';
import { createStack, redact, containerLogs, teardownStack, waitFor } from '../support/podman.ts';
import type { Stack } from '../support/podman.ts';
import { bearer, makeGatewayToken, removeDir, startGatewayHeadless, startGatewayStack, startStatusWatch, statusSamples, tempDir, viaWeb, waitReady } from '../m3-s6/support.ts';
import type { GatewaySecret } from '../m3-s6/support.ts';

const minute = 60_000;
const markerSize = 3_000_000;
const sha = (b: Buffer): string => createHash('sha256').update(b).digest('hex');

describe('M3-S6d the CLI\'s temp files live on the data volume and are removed every cycle, in the image (M3-AC25)', () => {
	let stack: Stack | undefined;
	let back: Back | undefined;
	let dir: string | undefined;
	let gw: GatewaySecret;
	let hs: HeadlessStack;
	let user: User;
	let h: Headless | undefined;
	let watch: string;

	const sh = (script: string, ...args: string[]): string => {
		if (!h) throw new Error('the headless container did not start');
		const r = execIn(h.name, ['sh', '-c', script, 'nst', ...args]);
		if (r.code !== 0) throw new Error(`in ${h.name}: \`${script}\` exited ${r.code}: ${redact(r.stderr).slice(-500)}`);
		return r.stdout;
	};
	const lines = (text: string): string[] => text.split('\n').filter(l => l !== '');

	beforeAll(async () => {
		headlessImage();
		stack = createStack('m3s6d', 'm3-s6d');
		back = createBack(stack);
		dir = tempDir();
		gw = makeGatewayToken(dir);
		hs = await startGatewayStack(stack, back);
		user = await createUser(hs.server);
		watch = startStatusWatch(hs, 'd');
		h = startGatewayHeadless(hs, {
			label: 'd', gate: true, password: user.password, master: null, gateway: gw,
			env: { JOPLIN_SERVER_URL: 'http://web:8089/joplin-server', JOPLIN_USERNAME: user.email, DATA_API_GATEWAY: 'true', WRITE_DEBOUNCE: '60' },
		});
		// Before the supervisor starts: entries of the container's own user in /data/cli-tmp (the volume is fresh).
		sh('mkdir -m 700 /data/cli-tmp && printf x > /data/cli-tmp/upload_nstplanted && printf y > /data/cli-tmp/.nst-dot && mkdir -p /data/cli-tmp/nst-dir/sub && printf z > /data/cli-tmp/nst-dir/sub/f');
		expect(lines(sh('ls -A /data/cli-tmp')).sort()).toEqual(['.nst-dot', 'nst-dir', 'upload_nstplanted']);
		sh(`touch ${gateFile}`);
		await waitReady(watch, h);
	}, 60 * minute);

	afterAll(() => {
		teardownStack(stack);
		removeBack(back);
		removeDir(dir);
	}, 5 * minute);

	test('ac25-c1 /data/cli-tmp: emptied at start (control), 0700, the CLI\'s TMPDIR; an upload\'s temp file lands there, not in /tmp (NEG), and the next cycle removes it; the resource reads back intact', async () => {
		const hb = h as Headless;
		// Control: emptied at start, mode 0700.
		expect({ entriesAtReady: lines(sh('ls -A /data/cli-tmp')), mode: sh('stat -c %a /data/cli-tmp').trim() }).toEqual({ entriesAtReady: [], mode: '700' });
		// TMPDIR of the running CLI server, and of the supervisor (only TMPDIR lines leave the container).
		const tmpdirOf = (match: string): string[] => lines(sh('for p in /proc/[0-9]*; do [ "${p#/proc/}" = "$$" ] && continue; c=$(tr "\\0" " " < $p/cmdline 2>/dev/null) || continue; case "$c" in *"$1"*) printf "%s|%s\\n" "${p#/proc/}" "$(tr "\\0" "\\n" < $p/environ 2>/dev/null | grep "^TMPDIR=" || echo "TMPDIR unset")";; esac; done', match));
		const servers = tmpdirOf('server start');
		const supervisors = tmpdirOf('supervisor.ts');
		expect({ serverProcesses: servers.length >= 1, supervisorProcesses: supervisors.length >= 1 }).toEqual({ serverProcesses: true, supervisorProcesses: true });
		expect(servers.map(l => l.split('|')[1])).toEqual(servers.map(() => 'TMPDIR=/data/cli-tmp'));
		expect(supervisors.map(l => l.split('|')[1]).filter(v => v === 'TMPDIR=/data/cli-tmp')).toEqual([]);

		// The upload, through the gateway.
		const file = Buffer.alloc(markerSize, 0x6e);
		randomBytes(64).copy(file);
		const boundary = `nstm3s6d${randomBytes(8).toString('hex')}`;
		const body = Buffer.concat([
			Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="props"\r\n\r\n${JSON.stringify({ title: 'nstm3s6d c1' })}\r\n`),
			Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="data"; filename="nstm3s6d.bin"\r\nContent-Type: application/octet-stream\r\n\r\n`),
			file,
			Buffer.from(`\r\n--${boundary}--\r\n`),
		]);
		const lastSyncBefore = statusSamples(watch).filter(s => s.path === '/healthz' && s.status === 200).pop()?.body?.lastSync;
		const created = await viaWeb(hs.web, '/api/resources', { method: 'POST', headers: { ...bearer(gw), 'Content-Type': `multipart/form-data; boundary=${boundary}` }, body });
		expect(created.status).toBe(200);
		const id = String((JSON.parse(created.text) as { id?: string }).id);
		const uploadedAt = Date.now();
		const ofSize = (root: string): string[] => lines(sh('find "$1" -xdev -type f -size 3000000c 2>/dev/null || true', root));
		expect({ inTmp: ofSize('/tmp'), inCliTmp: ofSize('/data/cli-tmp').length }).toEqual({ inTmp: [], inCliTmp: 1 });

		// The next cycle (armed by the upload): /data/cli-tmp is empty afterwards.
		await waitFor('a cycle after the upload, back to ready', async () => statusSamples(watch).find(s => s.t > uploadedAt && s.path === '/healthz' && s.status === 200 && s.body?.state === 'ready' && s.body?.lastSync !== lastSyncBefore)?.t, {
			timeoutMs: 10 * minute,
			intervalMs: 1_000,
			failFast: () => (containerLogs(hb.name).includes('configuration error') ? 'the supervisor refused its configuration' : undefined),
		});
		expect({ entriesAfterTheCycle: lines(sh('ls -A /data/cli-tmp')) }).toEqual({ entriesAfterTheCycle: [] });
		const back2 = await viaWeb(hs.web, `/api/resources/${id}/file`, { headers: bearer(gw) });
		expect({ status: back2.status, sha256: sha(back2.body) }).toEqual({ status: 200, sha256: sha(file) });
	}, 30 * minute);
});
