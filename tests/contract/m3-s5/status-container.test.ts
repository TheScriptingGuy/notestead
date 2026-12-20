// M3-S5 contract suite (docs/test-plans/M3-S5.md; ADR-0003 A6/A7 §5, ADR-0005, ADR-0006): the headless image as built, in the
// ADR-0006 topology (headless on the internal back network whose only other member is web's internal listener), against the
// throwaway joplin/server at the pin. An account without E2EE (no master secret, A9 §5) is enough: nothing here reads notes.
//   ac9-status-container  SYNC_INTERVAL=30. After ready and one timer cycle, `GET /status` from the web container, with no
//     credentials of any kind, answers 200 with every M3-AC9 key (no `reason`, no `outageSince`): state "ready", apiUp true,
//     cliVersion = the pin's CLI version, syncVersion = the pin's, lastSync ok, lastSuccessAt = /healthz lastSync, nextSyncAt after
//     the cycle's start, queuedRequests 0, outageMsP50/P95 measured (0 < p50 ≤ p95 < 120 s).
//     Not published by `web`: no path on web's published :8080 (from the host) or its internal :8089 (from the back network)
//     answers with the supervisor's body; control: the same probe recognises it at headless:8090; headless publishes no port.
//   ac9-pin-refusal-container  NEG: the same image with a fixture pin (syncVersion 4) mounted over its pin file
//     (/app/upstream/joplin-version.json, §Seams) exits with code 3, logs one line naming syncVersion 3 and 4, starts no CLI child.
//     Control: the same mount with syncVersion 3 (only that field differs) runs and opens its health endpoint.
//   ac9-sync-version-oracle  ADR-0003 A13 §1, the drift oracle: in the image as built, `joplin --profile <throwaway on /tmp> version`
//     under LC_ALL=LANG=C.UTF-8 prints exactly one `Sync Version: N` line; N = the repository pin's syncVersion; N =
//     readCliSyncVersion(<the image's joplin package>) (the supervisor's text read); N = the image's own pin file (the pin the
//     supervisor reads at /app/upstream/joplin-version.json). Catches a stale `syncVersion: 3,` literal left in Setting.js.
import { afterAll, beforeAll, describe, expect, test } from '@jest/globals';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { alwaysKeys, isoUtc, readPin } from '../../support/statusContract.ts';
import { backClient, createBack, createUser, execIn, headlessImage, healthPort, removeBack, startHeadless, startObserver, startStack, stopContainer, stopHeadless, waitForReady } from '../support/headless.ts';
import type { Back, Headless, HeadlessStack, User } from '../support/headless.ts';
import { containerLogs, containerState, createStack, exitedWith, podman, runId, runLabel, teardownStack, testLabel, waitFor } from '../support/podman.ts';
import type { Stack } from '../support/podman.ts';

const minute = 60_000;
const imagePinPath = '/app/upstream/joplin-version.json';
const envFor = (user: User, extra: Record<string, string> = {}): Record<string, string> => ({ JOPLIN_SERVER_URL: 'http://web:8089/joplin-server', JOPLIN_USERNAME: user.email, ...extra });

// A GET from the web container on the back network: no headers, no credentials (wget, as M1-AC17's probe).
const fromWeb = (hs: HeadlessStack, url: string): { code: number | null; body: string } => {
	const r = execIn(hs.web.name, ['wget', '-q', '-O', '-', '-T', '5', url], { timeoutMs: 60_000 });
	return { code: r.code, body: r.stdout };
};

const json = (text: string): Record<string, unknown> | null => {
	try {
		const v = JSON.parse(text) as unknown;
		return typeof v === 'object' && v !== null && !Array.isArray(v) ? v as Record<string, unknown> : null;
	} catch {
		return null;
	}
};

// The supervisor's /status body, recognised by its own keys.
const isStatusBody = (text: string): boolean => {
	const v = json(text);
	return v !== null && ('apiUp' in v || 'cliVersion' in v || 'lastSuccessAt' in v);
};

// Runs in the image (node, as the supervisor): `joplin version` on a throwaway profile, the supervisor's reader, the image's pin.
// Prints one `RESULT <json>` line. The reader and the image pin are reported as values or as the first line of their error.
const oracleScript = `
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
const req = createRequire('/app/packages/headless/package.json');
const dir = dirname(req.resolve('joplin/package.json'));
const manifest = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
const bin = join(dir, typeof manifest.bin === 'string' ? manifest.bin : manifest.bin.joplin);
const profile = mkdtempSync('/tmp/nst-oracle-');
const r = spawnSync(process.execPath, [bin, '--profile', profile, 'version'], { env: { ...process.env, LC_ALL: 'C.UTF-8', LANG: 'C.UTF-8' }, encoding: 'utf8', timeout: 180000 });
const first = e => String((e && e.message) || e).split('\\n')[0];
let reader = null, readerError = null, imagePin = null, imagePinError = null;
try { const m = await import('/app/packages/headless/src/versionGuard.ts'); reader = m.readCliSyncVersion(dir); } catch (e) { readerError = first(e); }
try { imagePin = JSON.parse(readFileSync('${imagePinPath}', 'utf8')).syncVersion; } catch (e) { imagePinError = first(e); }
console.log('RESULT ' + JSON.stringify({ status: r.status, signal: r.signal, stdout: r.stdout, stderr: (r.stderr || '').slice(-800), reader, readerError, imagePin, imagePinError }));
`;

describe('M3-S5 /status and the syncVersion refusal in the headless image', () => {
	let stack: Stack | undefined;
	let back: Back | undefined;
	let hs: HeadlessStack;
	let pinDir: string | undefined;

	beforeAll(async () => {
		stack = createStack('m3s5st', 'm3-s5');
		back = createBack(stack);
		hs = await startStack(stack, back);
		pinDir = mkdtempSync(join(tmpdir(), 'm3s5-pin-'));
		try {
			headlessImage();
		} catch {
			// re-thrown by startHeadless in each test
		}
	}, 60 * minute);

	afterAll(() => {
		teardownStack(stack);
		removeBack(back);
		if (pinDir) rmSync(pinDir, { recursive: true, force: true });
	}, 5 * minute);

	const fixturePin = (syncVersion: number): string => {
		const path = join(pinDir ?? tmpdir(), `joplin-version-sync${syncVersion}.json`);
		writeFileSync(path, `${JSON.stringify({ ...readPin(), syncVersion }, null, '\t')}\n`, { mode: 0o444 });
		return path;
	};

	test('ac9-status-container: /status from the back network with no auth has the full M3-AC9 shape after a timer cycle; web publishes neither endpoint', async () => {
		const user = await createUser(hs.server);
		let observer: string | undefined;
		let h: Headless | undefined;
		try {
			observer = startObserver(hs, 'ac9');
			h = startHeadless(hs, { label: 'ac9', env: envFor(user, { SYNC_INTERVAL: '30' }), password: user.password, master: null });
			await waitForReady(observer, h);
			const hl = h;
			const statusUrl = `http://${hl.ip}:${healthPort}/status`;
			const read = (): Record<string, unknown> => {
				const r = fromWeb(hs, statusUrl);
				const v = json(r.body);
				if (r.code !== 0 || v === null) throw new Error(`GET ${statusUrl} from web: wget exit ${r.code}, body ${r.body.slice(0, 300)}`);
				return v;
			};
			const readHealthz = (): Record<string, unknown> | null => json(fromWeb(hs, `http://${hl.ip}:${healthPort}/healthz`).body);
			const firstSuccess = Date.parse(String(readHealthz()?.lastSync));
			// One timer cycle (SYNC_INTERVAL 30 s, start-to-start) after the first success, ended ok, read while serving:
			// /healthz, /status, /healthz back to back with the same ready body (I-S5-2). Only fields that exist since M3-S2 decide.
			const seen = await waitFor('a timer cycle after the first success, ended ok, read while ready', async () => {
				const before = readHealthz();
				const v = read();
				const again = readHealthz();
				const last = v.lastSync as { startedAt?: string; result?: string } | undefined;
				const ready = before?.state === 'ready' && JSON.stringify(before) === JSON.stringify(again) && v.apiUp === true;
				return ready && last?.result === 'ok' && Date.parse(String(last.startedAt)) > firstSuccess ? { status: v, healthz: before } : undefined;
			}, { timeoutMs: 3 * minute, intervalMs: 1_000, failFast: () => exitedWith(hl.name) });

			// Not published by web (guard: true since M1-S5/M3-S2): its public listener (from the host) and its internal one (from the
			// back network). Control: the probe recognises the supervisor's body where it is served, with no credentials.
			expect(isStatusBody(fromWeb(hs, statusUrl).body)).toBe(true);
			const paths = ['/status', '/healthz', '/headless/status', '/headless/healthz', '/api/status', '/api/healthz', '/joplin-server/status', '/joplin-server/healthz', '/joplin-server/api/status', '/joplin-server/api/healthz'];
			const published: string[] = [];
			for (const path of paths) {
				const res = await fetch(`http://127.0.0.1:${hs.web.port}${path}`, { signal: AbortSignal.timeout(10_000) });
				if (isStatusBody(await res.text())) published.push(`:8080${path}`);
			}
			const internal = backClient(hs, paths.map(path => ({ url: `http://${hs.webBackIp}:8089${path}` })));
			internal.forEach((r, i) => {
				if (isStatusBody(r.body)) published.push(`:8089${paths[i]}`);
			});
			expect(published).toEqual([]);

			// The full M3-AC9 shape.
			const after = seen.status;
			const last = after.lastSync as Record<string, unknown>;
			const pin = readPin();
			expect(Object.keys(after).sort()).toEqual([...alwaysKeys].sort());
			expect({
				state: after.state,
				apiUp: after.apiUp,
				cliVersion: after.cliVersion,
				syncVersion: after.syncVersion,
				searchReady: typeof after.searchReady,
				lastSync: { result: last.result, hasError: 'error' in last, startedAt: isoUtc.test(String(last.startedAt)), finishedAt: isoUtc.test(String(last.finishedAt)) },
				lastSuccessAt: after.lastSuccessAt,
				nextSyncAfterCycleStart: Date.parse(String(after.nextSyncAt)) > Date.parse(String(last.startedAt)),
				queuedRequests: after.queuedRequests,
			}).toEqual({
				state: 'ready',
				apiUp: true,
				cliVersion: pin.cli.version,
				syncVersion: pin.syncVersion,
				searchReady: 'boolean',
				lastSync: { result: 'ok', hasError: false, startedAt: true, finishedAt: true },
				lastSuccessAt: seen.healthz?.lastSync,
				nextSyncAfterCycleStart: true,
				queuedRequests: 0,
			});
			const p50 = Number(after.outageMsP50);
			const p95 = Number(after.outageMsP95);
			expect({ p50: typeof after.outageMsP50, p95: typeof after.outageMsP95, positive: p50 > 0, ordered: p95 >= p50, bounded: p95 < 2 * minute })
				.toEqual({ p50: 'number', p95: 'number', positive: true, ordered: true, bounded: true });
			const ports = JSON.parse(podman(['inspect', '--format', '{{json .NetworkSettings.Ports}}', hl.name]).stdout || 'null') as Record<string, unknown[] | null> | null;
			expect(Object.values(ports ?? {}).filter(bindings => Array.isArray(bindings) && bindings.length > 0)).toEqual([]);
		} finally {
			stopContainer(hs, observer);
			stopHeadless(hs, h);
		}
	}, 30 * minute);

	test('ac9-pin-refusal-container: NEG a pin with syncVersion 4 over the image\'s pin → exit 3, one message naming 3 and 4, no CLI child (control: syncVersion 3 runs)', async () => {
		const user = await createUser(hs.server);
		let refused: Headless | undefined;
		let control: Headless | undefined;
		try {
			refused = startHeadless(hs, { label: 'ac9pin4', env: envFor(user), password: user.password, master: null, extraArgs: ['-v', `${fixturePin(4)}:${imagePinPath}:ro,Z`] });
			const r = refused;
			await waitFor(`${r.name} to exit (the syncVersion refusal)`, async () => (containerState(r.name).status === 'running' ? undefined : true), { timeoutMs: 2 * minute, intervalMs: 500 })
				.catch(error => {
					throw new Error(`${(error as Error).message}; it is still running; log tail:\n${containerLogs(r.name).split('\n').filter(l => !l.includes('[joplin ')).slice(-8).join('\n')}`);
				});
			const log = containerLogs(r.name);
			const said = log.split('\n').filter(l => /syncVersion/.test(l));
			expect({ exitCode: containerState(r.name).exitCode, lines: said.length, cli: /\b3\b/.test(said[0] ?? ''), pin: /\b4\b/.test(said[0] ?? ''), cliChildren: log.split('\n').filter(l => l.includes('[joplin ')) })
				.toEqual({ exitCode: 3, lines: 1, cli: true, pin: true, cliChildren: [] });

			control = startHeadless(hs, { label: 'ac9pin3', env: envFor(user), password: user.password, master: null, extraArgs: ['-v', `${fixturePin(3)}:${imagePinPath}:ro,Z`] });
			const c = control;
			await waitFor(`${c.name} to open its health endpoint`, async () => (/health endpoint on /.test(containerLogs(c.name)) ? true : undefined), { timeoutMs: 2 * minute, intervalMs: 500, failFast: () => exitedWith(c.name) });
			expect(containerState(c.name).status).toBe('running');
		} finally {
			stopHeadless(hs, refused);
			stopHeadless(hs, control);
		}
	}, 30 * minute);
	test('ac9-sync-version-oracle: `joplin version` in the image prints one "Sync Version: N"; N = the pin = readCliSyncVersion = the image\'s pin file', () => {
		const r = podman(['run', '--rm', '--network', 'none', '--read-only', '--tmpfs', '/tmp', '--cap-drop=ALL', '--security-opt', 'no-new-privileges',
			'--label', `${testLabel}=contract`, '--label', `${runLabel}=${runId()}`, '-e', 'HOME=/tmp', '--entrypoint', 'node', headlessImage(),
			'--input-type=module', '-e', oracleScript], { allowFail: true, timeoutMs: 5 * minute });
		const line = r.stdout.split('\n').filter(l => l.startsWith('RESULT ')).pop();
		if (!line) throw new Error(`the oracle printed no result (exit ${r.code}): ${`${r.stdout}\n${r.stderr}`.slice(-1500)}`);
		const o = JSON.parse(line.slice('RESULT '.length)) as { status: number | null; signal: string | null; stdout: string; stderr: string; reader: unknown; readerError: string | null; imagePin: unknown; imagePinError: string | null };
		const printed = [...o.stdout.matchAll(/^Sync Version: (\d+)$/gm)].map(m => Number(m[1]));
		// The published interface first: this part holds before M3-S5 is built (the oracle itself works).
		expect({ exit: o.status, signal: o.signal, printed, stderr: o.status === 0 ? '' : o.stderr }).toEqual({ exit: 0, signal: null, printed: [readPin().syncVersion], stderr: '' });
		expect({ reader: o.reader ?? o.readerError, imagePin: o.imagePin ?? o.imagePinError }).toEqual({ reader: printed[0], imagePin: printed[0] });
	}, 10 * minute);
});
