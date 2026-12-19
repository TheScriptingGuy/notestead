// M3-S4 contract suite, M3-AC7 (docs/test-plans/M3-S4.md; ADR-0008 "Assets", "Containers"): the headless image as run, in the
// M1-S5 topology (a throwaway joplin/server at the pin behind `web`, the E2EE "other device", the headless container on the
// --internal back network, hardened as ADR-0006/0008 say). Secrets are throwaway values made per test (makeSecret).
//   ac7-proc     from the first process on (start gate) through the initial attempt and two timer cycles (SYNC_INTERVAL=30, each
//                with its own `config --import`), no /proc/*/cmdline or /proc/*/environ in the container holds the sync password,
//                the master password or any api.token the profile had (values and their plain cores); every `config --import`
//                reads a pipe on fd 0; the supervisor's stdout/stderr (podman logs) holds none of them and no unredacted
//                `token=`. NEG (probe control): a marker planted in a process's argv and one in a process's environment are found
//                by the same watcher, and no /proc file was unreadable.
//   ac7-profile  after ready, every writable mount of the container (the root filesystem is read-only) is read whole: the two
//                secrets occur only in the CLI profile's database files (/data/profile/database.sqlite[-wal|-shm|-journal]);
//                /data/profile is a directory of mode 0700 owned by the container user. Controls: the database does hold both
//                secrets (the scan reads what it must find), and a marker planted in a file under /tmp is found.
//   ac7-image    the image as published (podman save, every layer uncompressed, the config with Env and history) holds none of
//                this run's secrets, no secret-named or profile file, and no credential-like Env name. NEG: an image derived
//                from it with planted markers (ENV, a RUN line, a file's content written from hex, a file named joplin_password)
//                is caught by the same scan on every channel.
import { afterAll, beforeAll, describe, expect, test } from '@jest/globals';
import { randomBytes } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import {
	createBack, createUser, deviceImage, headlessImage, isCli, hasTokens, makeSecret, removeBack, scrub, seedDevice, startHeadless,
	startObserver, startStack, startWatcher, stopContainer, stopHeadless, waitForReady, healthLines, parseBody,
} from '../support/headless.ts';
import type { Back, Headless, HeadlessStack, Secret, User, Watcher } from '../support/headless.ts';
import { containerLogs, createStack, podman, runId, runLabel, teardownStack, testLabel, waitFor } from '../support/podman.ts';
import type { Stack } from '../support/podman.ts';
import { fileScan, isProfileDb, mountArgs, needlesOf, plantImage, scanImage, settingsFile, unredactedToken, writeJson } from './support.ts';

const envFor = (user: User, extra: Record<string, string> = {}): Record<string, string> => ({ JOPLIN_SERVER_URL: 'http://web:8089/joplin-server', JOPLIN_USERNAME: user.email, ...extra });

describe('M3-S4 M3-AC7 secrets in the headless container', () => {
	let stack: Stack | undefined;
	let back: Back | undefined;
	let hs: HeadlessStack;
	const logsDir = (): string => join(stack?.logsDir ?? '/tmp', 'm3-s4');

	beforeAll(async () => {
		stack = createStack('m3s4sec', 'm3-s4');
		back = createBack(stack);
		hs = await startStack(stack, back);
		deviceImage();
		try {
			headlessImage();
		} catch {
			// re-thrown by each test that starts the image
		}
	}, 60 * 60_000);

	afterAll(() => {
		teardownStack(stack);
		removeBack(back);
	}, 5 * 60_000);

	test('ac7-proc: no secret or token in any /proc/*/cmdline or environ through startup and two cycles, nor in the supervisor\'s stdout/stderr (NEG: planted argv and env markers are found)', async () => {
		const user = await createUser(hs.server);
		const master = makeSecret('e2ee_master_password');
		seedDevice(hs, user, master, 'ac7p');
		let observer: string | undefined;
		let h: Headless | undefined;
		let watcher: Watcher | undefined;
		const secrets: Secret[] = [user.password, master];
		try {
			observer = startObserver(hs, 'ac7p');
			h = startHeadless(hs, { label: 'ac7p', env: envFor(user, { SYNC_INTERVAL: '30' }), password: user.password, master, gate: true });
			const argvMarker = `nstargvmarker${randomBytes(8).toString('hex')}`;
			const envMarker = `nstenvmarker${randomBytes(8).toString('hex')}`;
			watcher = await startWatcher(h, [...needlesOf(user.password, master), { label: 'argv-marker', value: argvMarker }, { label: 'env-marker', value: envMarker }], { tokenFile: settingsFile });
			// NEG (probe control): values the probe must find, planted the way a leak would look.
			podman(['exec', '-d', h.name, 'node', '-e', 'setInterval(() => {}, 1000)', argvMarker]);
			podman(['exec', '-d', '-e', `NST_PLANTED=${envMarker}`, h.name, 'node', '-e', 'setInterval(() => {}, 1000)']);
			const upTo = await waitForReady(observer, h);
			const firstReady = upTo[upTo.length - 1];
			// Two timer cycles after the first ready: ready → syncing → ready, twice (each cycle imports a fresh token on stdin).
			const obs = observer;
			await waitFor('two timer cycles after the first ready', async () => {
				let cycles = 0;
				let inCycle = false;
				for (const l of healthLines(obs).filter(x => x.n > firstReady.n)) {
					const state = parseBody(l)?.state;
					if (state === 'syncing') inCycle = true;
					if (state === 'ready' && inCycle) {
						cycles++;
						inCycle = false;
					}
				}
				return cycles >= 2 ? true : undefined;
			}, { timeoutMs: 8 * 60_000, intervalMs: 2_000 });
			const report = await watcher.stop();
			watcher = undefined;
			const tokens = report.tokens ?? [];
			const kept = { ...report, tokens: undefined };
			writeJson(logsDir(), 'ac7-proc-watch-report', kept, text => scrub(text, secrets));

			expect(report.hits.filter(hit => hit.label === 'argv-marker').map(hit => hit.where)).toContain('cmdline');
			expect(report.hits.filter(hit => hit.label === 'env-marker').map(hit => hit.where)).toContain('environ');
			expect(report.unreadable).toEqual([]);

			// Control: the watcher saw the cycles' imports and tokens (each cycle imports a fresh one).
			const imports = report.processes.filter(p => isCli(p) && hasTokens(p, 'config', '--import'));
			expect(imports.length).toBeGreaterThanOrEqual(3);
			for (const p of imports) expect(p.fd0).toMatch(/^(pipe|socket):\[\d+\]$/);
			expect(tokens.length).toBeGreaterThanOrEqual(3);
			expect(new Set(tokens).size).toBe(tokens.length);

			expect(report.hits.filter(hit => !hit.label.endsWith('-marker'))).toEqual([]);

			// The supervisor's stdout and stderr (with everything it relays from the CLI).
			const out = podman(['logs', h.name], { allowFail: true });
			for (const [stream, text] of [['stdout', out.stdout], ['stderr', out.stderr]] as const) {
				const found = [...secrets.flatMap(s => [[s.label, s.value], [`${s.label}(core)`, s.core]]), ...tokens.map((t, i) => [`api.token#${i + 1}`, t])].filter(([, v]) => text.includes(v)).map(([l]) => l);
				expect({ stream, found }).toEqual({ stream, found: [] });
				expect({ stream, unredacted: text.split('\n').filter(l => unredactedToken.test(l)).length }).toEqual({ stream, unredacted: 0 });
			}
			expect(out.stdout).toMatch(/ready: Data API up/); // control: this is the supervisor's log
		} finally {
			if (watcher) await watcher.stop().catch(() => undefined);
			stopContainer(hs, observer);
			stopHeadless(hs, h);
		}
	}, 30 * 60_000);

	test('ac7-profile: the secrets exist only in the profile database; /data/profile is mode 0700 (controls: the database holds both; a planted /tmp marker is found)', async () => {
		const user = await createUser(hs.server);
		const master = makeSecret('e2ee_master_password');
		seedDevice(hs, user, master, 'ac7f');
		let observer: string | undefined;
		let h: Headless | undefined;
		try {
			observer = startObserver(hs, 'ac7f');
			h = startHeadless(hs, { label: 'ac7f', env: envFor(user), password: user.password, master, extraArgs: mountArgs });
			await waitForReady(observer, h);
			const marker = `nstfilemarker${randomBytes(8).toString('hex')}`;
			const planted = spawnSync('podman', ['exec', '-i', h.name, 'sh', '-c', 'cat > /tmp/nst-planted-file'], { input: marker, encoding: 'utf8' });
			expect(planted.status).toBe(0);
			const scan = fileScan(h, [...needlesOf(user.password, master), { label: 'file-marker', value: marker }]);
			writeJson(logsDir(), 'ac7-profile-file-scan', scan, text => scrub(text, [user.password, master]));

			expect(scan.rootReadOnly).toBe(true); // the writable mounts are the only places a process could write
			expect(scan.unreadable).toEqual([]);
			expect(scan.mounts).toEqual(expect.arrayContaining(['/data', '/tmp']));
			expect(scan.hits.filter(x => x.label === 'file-marker').map(x => x.path)).toEqual(['/tmp/nst-planted-file']); // NEG control
			const secretHits = scan.hits.filter(x => x.label !== 'file-marker');
			expect(secretHits.filter(x => !isProfileDb(x.path))).toEqual([]);
			// Control: the profile database holds both secrets (upstream keeps `secure` settings there on Linux).
			const inDb = new Set(secretHits.filter(x => isProfileDb(x.path)).map(x => x.label.replace(/\(core\)$/, '')));
			expect([...inDb].sort()).toEqual(['e2ee_master_password', 'joplin_password']);

			expect(scan.modes['/data/profile']).toEqual({ mode: '700', uid: 1000, gid: expect.any(Number), type: 'dir' });
			expect(scan.modes['/data']).toEqual({ mode: '700', uid: 1000, gid: expect.any(Number), type: 'dir' });
		} finally {
			stopContainer(hs, observer);
			stopHeadless(hs, h);
		}
	}, 30 * 60_000);

	test('ac7-image: the image layers, config and history hold no secret, no secret-named or profile file, no credential-like Env (NEG: a derived image with planted markers is caught on every channel)', () => {
		const image = headlessImage();
		const secrets = [makeSecret('joplin_password'), makeSecret('e2ee_master_password')];
		const planted = plantImage(image);
		try {
			const plantedNeedles = [
				{ label: 'env-marker', value: planted.markers.env },
				{ label: 'history-marker', value: planted.markers.history },
				{ label: 'content-marker', value: planted.markers.content },
			];
			const neg = scanImage(planted.image, plantedNeedles, 'planted');
			writeJson(logsDir(), 'ac7-image-planted-scan', neg, text => text);
			// NEG: each marker is found where it was planted, by the same scan.
			expect(neg.hits.filter(x => x.label === 'env-marker').map(x => x.where)).toContain('config');
			expect(neg.hits.filter(x => x.label === 'history-marker').map(x => x.where)).toContain('config');
			expect(neg.hits.filter(x => x.label === 'content-marker').map(x => x.where).some(w => /^layer \d+: opt\/nst-planted\/content\.bin$/.test(w))).toBe(true);
			expect(neg.hits.filter(x => x.label === 'content-marker' && x.where === 'config')).toEqual([]); // content only, not text of the build
			expect(neg.forbiddenPaths.some(p => /: opt\/nst-planted\/joplin_password$/.test(p))).toBe(true);
			expect(neg.secretLikeEnv).toEqual([]); // NST_PLANTED is not a credential name: the name rule is separate

			const scan = scanImage(image, [...needlesOf(...secrets), ...plantedNeedles], 'image');
			writeJson(logsDir(), 'ac7-image-scan', scan, text => scrub(text, secrets));
			expect(scan.layers).toBeGreaterThan(0);
			expect(scan.hits).toEqual([]);
			expect(scan.forbiddenPaths).toEqual([]);
			expect(scan.secretLikeEnv).toEqual([]);
			expect(scan.envNames).toContain('NODE_ENV'); // control: the config was read
		} finally {
			planted.remove();
		}
	}, 60 * 60_000);

	test('ac7-logs-neg (harness control): the log scan finds a token= line and a secret written to the container\'s stdout', () => {
		// The supervisor's log is podman logs; a line written by PID 1's stdout is what the scan in ac7-proc reads. Prove the scan
		// would see a leak by scanning a throwaway container that prints one.
		const secret = makeSecret('joplin_password');
		const name = `nst-m3s4-logneg-${randomBytes(4).toString('hex')}`;
		const run = podman(['run', '--name', name, '--label', `${testLabel}=contract`, '--label', `${runLabel}=${runId()}`, '--entrypoint', 'sh', headlessImage(), '-c', `echo "GET /notes?token=0123abcd ${secret.core}"; echo "stderr ${secret.core}" >&2`], { allowFail: true });
		try {
			expect(run.code).toBe(0);
			const text = containerLogs(name);
			expect(text.includes(secret.core)).toBe(true);
			expect(text.split('\n').some(l => unredactedToken.test(l))).toBe(true);
		} finally {
			podman(['rm', '-f', name], { allowFail: true });
		}
	}, 10 * 60_000);
});
