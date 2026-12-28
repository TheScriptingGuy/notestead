// M5-AC9 review (docs/test-plans/M5-S4.md §Results, "AC9 rollback runbook"; ADR-0006 R-M5-S4 Q6): QA executes deploy/README.md's
// "Rollback runbook" once on the Pi, between two local builds pinned by image digest, against the throwaway server only.
//   A  the previous release: the images CI built for main (`NST_ROLLBACK_WEB_A`, `NST_ROLLBACK_HEADLESS_A`: local image names)
//   B  the release rolled back from: the images CI built for the story head (`NST_ROLLBACK_WEB_B`, `NST_ROLLBACK_HEADLESS_B`)
// The stack is the shipped deploy/compose.yaml + compose.e2ee.yaml (the README's default path) with the harness override's
// throwaway `server` (tests/contract/support/deployStack.ts), an E2EE account the review makes, and a real Chromium on web's
// published 127.0.0.1 port. Each runbook step is a test.step named after it; the data-level checks read the Data API inside headless.
// Where the harness has to differ from the README, the step says so:
//   - Both builds pin CLI 3.7.1, so B would take no profile snapshot. Before B's first start the review plants A's CLI-version record
//     as 3.7.0 (`/data/profile-version.json`), so B snapshots exactly as on a real CLI upgrade. This is the review's one synthetic step.
//   - "podman compose down" / "up -d" are scoped to the shipped services (headless, web): the harness's throwaway server stands in for
//     the user's own Joplin Server, which is not part of the user's compose project, and podman-compose recreates every container in
//     scope when the config changes (Disputes D4). The server's container ID is checked unchanged.
//   - The image names are local (`localhost/notestead-*@sha256:…`), not GHCR: the pull by digest is re-run on the rc in M5-S5 (Q6).
//   - "clear site data" is Chromium's own Storage.clearDataForOrigin (storageTypes all) for the app's origin, what the browser's
//     "Delete site data" runs.
import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { compose, containerOf, down, networkOf, prepareRun, up } from '../../contract/support/deployStack.ts';
import type { DeployRun } from '../../contract/support/deployStack.ts';
import { deviceImage, sessionFor } from '../../contract/support/headless.ts';
import { repoRoot } from '../../contract/support/podman.ts';
import { direct as serverDirect } from '../../contract/support/services.ts';
import { configureJoplinServerSync, firstSyncTimeoutMs, syncWebOnce, unlockE2ee } from '../../e2e/support/flows.ts';
import { recordNetwork } from '../../e2e/support/network.ts';
import { JoplinWebApp, NoteScreen } from '../../e2e/support/pages/joplinWebApp.ts';
import { freePort } from '../../stack/stack.ts';
import { dataApiPortExecArgs } from '../../support/dataApiPort.ts';
import { waitFor } from '../../support/poll.ts';
import { registerSecrets } from '../../support/secrets.ts';

const minute = 60_000;
const directScript = readFileSync(join(repoRoot, 'tests', 'fixtures', 'm3-s6', 'in-container', 'direct.mjs'), 'utf8');
const restoreBlock = (() => {
	const m = /```sh restore-snapshot\n([\s\S]*?)```/.exec(readFileSync(join(repoRoot, 'packages', 'headless', 'README.md'), 'utf8'));
	if (!m) throw new Error('packages/headless/README.md has no ```sh restore-snapshot block');
	return m[1];
})();

const need = (name: string): string => {
	const v = process.env[name];
	if (!v) throw new Error(`the rollback review needs ${name} (a local image name of build A or B; docs/test-plans/M5-S4.md §Results AC9)`);
	return v;
};

test('M5-AC9 the rollback runbook, B back to A by digest: snapshot restore, then clear site data and re-sync', async ({ browser }) => {
	const images = { webA: need('NST_ROLLBACK_WEB_A'), headlessA: need('NST_ROLLBACK_HEADLESS_A'), webB: need('NST_ROLLBACK_WEB_B'), headlessB: need('NST_ROLLBACK_HEADLESS_B') };
	const email = `nst-m5s4-rb-${randomBytes(4).toString('hex')}@example.com`;
	const password = `nst-${randomBytes(12).toString('hex')}`;
	const master = `nst-${randomBytes(12).toString('hex')}`;
	registerSecrets([{ label: 'rollback_password', value: password }, { label: 'rollback_master_password', value: master }]);
	const scrub = (s: string): string => s.replaceAll(password, '<pw>').replaceAll(master, '<master>');
	const tag = randomBytes(4).toString('hex');
	const seeded = { folder: `RB folder ${tag}`, title: `RB seeded on A ${tag}`, body: `Seeded body ${tag}` };
	const madeOnB = { title: `RB made on B ${tag}`, body: `Made on B ${tag}` };

	const sh = (args: string[], input?: string, timeoutMs = 5 * minute): { code: number | null; stdout: string; stderr: string } => {
		const r = spawnSync('podman', args, { encoding: 'utf8', input, timeout: timeoutMs, killSignal: 'SIGKILL', maxBuffer: 64 * 1024 * 1024 });
		return { code: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '' };
	};
	const must = (args: string[], input?: string, timeoutMs?: number): string => {
		const r = sh(args, input, timeoutMs);
		if (r.code !== 0) throw new Error(`podman ${args.slice(0, 2).join(' ')} … exited ${String(r.code)}: ${scrub(r.stderr).slice(-1500)}`);
		return r.stdout;
	};
	// Runbook step 1's own command.
	const digestOf = (image: string): string => must(['image', 'inspect', '--format', '{{.Digest}}', image]).trim();
	const pinned = (image: string): string => `${image.replace(/:[^/:]+$/, '')}@${digestOf(image)}`;
	// Which build a container runs, by image ID: for an image loaded from an OCI archive a container's .ImageDigest is the index digest,
	// while step 1's `{{.Digest}}` is the manifest's, so the two digests differ for the same image.
	const runningImage = (container: string): string => must(['inspect', '--format', '{{.Image}}', container]).trim();
	const imageId = (image: string): string => must(['image', 'inspect', '--format', '{{.Id}}', image]).trim();
	const idOf = (container: string): string => must(['inspect', '--format', '{{.Id}}', container]).trim();
	const healthz = (container: string): { status?: number; state?: string; reason?: string; lastSync?: string } => {
		const script = 'fetch("http://127.0.0.1:8090/healthz",{signal:AbortSignal.timeout(10000)}).then(async r=>console.log(JSON.stringify({status:r.status,body:await r.text()}))).catch(()=>console.log("{}"))';
		const r = sh(['exec', container, 'node', '-e', script]);
		try {
			const o = JSON.parse(r.stdout.trim().split('\n').pop() ?? '{}') as { status?: number; body?: string };
			return { status: o.status, ...(JSON.parse(o.body ?? '{}') as Record<string, string>) };
		} catch {
			return {};
		}
	};
	// Ready with a sync that finished after `afterMs` (the start's initial sync).
	const waitReady = (container: string, afterMs: number): Promise<string> => waitFor(`${container} /healthz ready with a sync after ${new Date(afterMs).toISOString()}`, async () => {
		const h = healthz(container);
		return h.status === 200 && h.state === 'ready' && h.lastSync && Date.parse(h.lastSync) > afterMs ? h.lastSync : undefined;
	}, { timeoutMs: 20 * minute, intervalMs: 2000, failFast: () => { const h = healthz(container); return h.state === 'degraded' ? `degraded ${String(h.reason)}` : undefined; } });
	const dataApi = (container: string, path: string): unknown => {
		const out = must(['exec', '-i', ...dataApiPortExecArgs(), container, 'node', '--input-type=module', '-e', directScript], JSON.stringify({ requests: [{ method: 'GET', path }] }));
		const line = out.split('\n').filter(l => l.startsWith('RESULT ')).pop() ?? '';
		const res = (JSON.parse(line.slice(7) || '{"responses":[]}') as { responses?: { status: number; bodyBase64?: string }[] }).responses?.[0];
		if (res?.status !== 200) throw new Error(`Data API GET ${path.replace(/\?.*/, '')} answered ${String(res?.status)}`);
		return JSON.parse(Buffer.from(res.bodyBase64 ?? '', 'base64').toString('utf8'));
	};
	const all = (container: string, what: 'notes' | 'folders'): { id: string; title: string; encryption_applied?: number }[] => {
		const items: { id: string; title: string; encryption_applied?: number }[] = [];
		for (let page = 1; ; page++) {
			const r = dataApi(container, `/${what}?fields=id,title${what === 'notes' ? ',encryption_applied' : ''}&limit=100&page=${page}`) as { items: typeof items; has_more: boolean };
			items.push(...r.items);
			if (!r.has_more) return items;
		}
	};
	const titles = (container: string): string[] => all(container, 'notes').map(n => n.title);
	const restartForSync = async (container: string): Promise<void> => {
		const at = Date.now();
		must(['restart', '-t', '30', container], undefined, 2 * minute);
		await waitReady(container, at);
	};
	const setEnv = (r: DeployRun, key: string, value: string): void => {
		const text = readFileSync(r.envFile, 'utf8');
		if (!new RegExp(`^${key}=`, 'm').test(text)) throw new Error(`${key} is not in the run's .env`);
		writeFileSync(r.envFile, text.replace(new RegExp(`^${key}=.*$`, 'm'), `${key}=${value}`), { mode: 0o600 });
	};

	const port = await freePort();
	const origin = `http://127.0.0.1:${port}`;
	const syncUrl = `${origin}/joplin-server`;
	const account = { email, password, masterPassword: master, notes: [] as { id: string; title: string; body: string }[] };
	const ref = { webA: pinned(images.webA), headlessA: pinned(images.headlessA), webB: pinned(images.webB), headlessB: pinned(images.headlessB) };
	expect(new Set(Object.values(ref)).size, 'A and B are different builds').toBe(4);
	const run = prepareRun('podman', 'rollback', { JOPLIN_USERNAME: email, NST_JOPLIN_PASSWORD: password, NST_E2EE_MASTER_PASSWORD: master, NOTESTEAD_WEB_IMAGE: ref.webA, NOTESTEAD_HEADLESS_IMAGE: ref.headlessA, WEB_PORT: String(port) }, { images: false, overlays: ['e2ee'] });
	test.info().annotations.push({ type: 'images', description: JSON.stringify(ref) });
	const context = await browser.newContext({ locale: 'en-GB' });
	let page: Page = await context.newPage();
	let app = new JoplinWebApp(page);
	let network = recordNetwork(context);
	let headless = '';
	let serverId = '';
	try {
		await test.step('setup: A runs, an E2EE account with a seeded note, the web app signed in and unlocked', async () => {
			compose('podman', run.args(['up', '-d', 'server', 'listener', 'web']), { timeoutMs: 20 * minute });
			const name = containerOf(run, 'server');
			serverId = idOf(name);
			const hostPort = Number(must(['port', name, '22300']).trim().split('\n')[0].replace(/.*:/, ''));
			const server = { name, ip: must(['inspect', name, '--format', `{{(index .NetworkSettings.Networks "${networkOf(run, 'frontend')}").IPAddress}}`]).trim(), port: hostPort, url: run.env.JOPLIN_SERVER_PUBLIC_URL };
			await waitFor('the throwaway server answers /api/ping', async () => ((await serverDirect(server, '/api/ping')).status === 200 ? true : undefined), { timeoutMs: 5 * minute });
			expect((await serverDirect(server, '/api/debug', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'createTestUsers' }) })).status).toBe(200);
			const admin = await sessionFor(server, 'admin@localhost', 'admin');
			const created = await serverDirect(server, '/api/users', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-API-AUTH': admin }, body: JSON.stringify({ email, full_name: 'M5-S4 rollback review' }) });
			const id = (JSON.parse(created.text) as { id?: string }).id;
			expect({ status: created.status, id: Boolean(id) }).toEqual({ status: 200, id: true });
			const patched = await serverDirect(server, `/api/users/${String(id)}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json', 'X-API-AUTH': admin }, body: JSON.stringify({ password, must_set_password: 0 }) });
			expect([200, 204]).toContain(patched.status);
			const device = spawnSync('podman', ['run', '--rm', '-i', '--network', networkOf(run, 'frontend'), '--label', 'io.github.thescriptingguy.notestead.test=contract', deviceImage()], {
				input: JSON.stringify({ syncUrl: `http://${run.webFrontendIp}:8080/joplin-server`, email, password, masterPassword: master, folder: seeded.folder, notes: [{ title: seeded.title, body: seeded.body }] }),
				encoding: 'utf8', timeout: 15 * minute, killSignal: 'SIGKILL',
			});
			const line = (device.stdout ?? '').split('\n').filter(l => l.startsWith('RESULT ')).pop();
			if (device.status !== 0 || !line) throw new Error(`the E2EE device failed (exit ${String(device.status)}): ${scrub(device.stderr ?? '').slice(-1500)}`);
			account.notes.push({ id: (JSON.parse(line.slice(7)) as { notes: { id: string }[] }).notes[0].id, ...seeded });
			const at = Date.now();
			up(run, undefined, ['headless']);
			headless = containerOf(run, 'headless');
			await waitReady(headless, at);
			expect({ web: runningImage(containerOf(run, 'web')), headless: runningImage(headless) }).toEqual({ web: imageId(ref.webA), headless: imageId(ref.headlessA) });
			expect(all(headless, 'notes').find(n => n.title === seeded.title)?.encryption_applied).toBe(0);
			await configureJoplinServerSync(app, origin, syncUrl, account);
			await expect(app.decryptionBanner(), 'the web app synced and asks for the master password').toBeVisible({ timeout: firstSyncTimeoutMs });
			await unlockE2ee(app, account);
			await expect.poll(() => app.noteInList(seeded.title).isVisible(), { timeout: 3 * minute, intervals: [1_000] }).toBe(true);
		});

		await test.step('setup: upgrade to B (A\'s CLI-version record planted as 3.7.0, the one synthetic step); B snapshots; a note made on B', async () => {
			compose('podman', run.args(['stop', '-t', '30', 'headless']), { timeoutMs: 2 * minute });
			const volume = must(['inspect', headless, '--format', '{{range .Mounts}}{{if eq .Destination "/data"}}{{.Name}}{{end}}{{end}}']).trim();
			expect(volume).toMatch(/headless-data$/);
			must(['run', '--rm', '-v', `${volume}:/data`, '--entrypoint', 'sh', ref.headlessA, '-eu', '-c', 'umask 077; printf \'{"cliVersion":"3.7.0"}\\n\' > /data/profile-version.json']);
			setEnv(run, 'NOTESTEAD_WEB_IMAGE', ref.webB);
			setEnv(run, 'NOTESTEAD_HEADLESS_IMAGE', ref.headlessB);
			const at = Date.now();
			up(run, undefined, ['headless']);
			headless = containerOf(run, 'headless');
			await waitReady(headless, at);
			expect({ web: runningImage(containerOf(run, 'web')), headless: runningImage(headless), server: idOf(containerOf(run, 'server')) }).toEqual({ web: imageId(ref.webB), headless: imageId(ref.headlessB), server: serverId });
			expect(must(['exec', headless, 'ls', '/data/snapshots']).trim().split('\n')).toEqual([expect.stringMatching(/^profile-3\.7\.0-\d{8}T\d{6}Z\.tar\.zst$/)]);
			await page.reload();
			await expect.poll(() => app.noteInList(seeded.title).isVisible(), { timeout: 3 * minute, intervals: [1_000] }).toBe(true);
			await app.openFolder(seeded.folder);
			await app.newNote();
			const note = new NoteScreen(page);
			await note.typeTitle(madeOnB.title);
			await note.typeBody(madeOnB.body);
			await app.backToList();
			await expect(app.noteInList(madeOnB.title)).toBeVisible();
			await syncWebOnce(app, network);
			await restartForSync(headless);
			expect(titles(headless)).toContain(madeOnB.title);
		});

		let snapshot = '';
		await test.step('runbook 1: note the running digests; pin the previous release in .env by digest', async () => {
			expect({ web: runningImage(containerOf(run, 'web')), headless: runningImage(headless) }).toEqual({ web: imageId(ref.webB), headless: imageId(ref.headlessB) });
			setEnv(run, 'NOTESTEAD_WEB_IMAGE', ref.webA);
			setEnv(run, 'NOTESTEAD_HEADLESS_IMAGE', ref.headlessA);
			expect(readFileSync(run.envFile, 'utf8')).toContain(`NOTESTEAD_HEADLESS_IMAGE=${ref.headlessA}`);
		});

		await test.step('runbook 2: in the web app, sync and wait for it to finish', async () => {
			const r = await syncWebOnce(app, network);
			expect(r.report).toMatch(/Completed:/);
		});

		let volume = '';
		await test.step('runbook 3: stop the stack (the volume stays); scoped to headless and web, the throwaway server stays', async () => {
			volume = must(['inspect', headless, '--format', '{{range .Mounts}}{{if eq .Destination "/data"}}{{.Name}}{{end}}{{end}}']).trim();
			const web = containerOf(run, 'web');
			compose('podman', run.args(['stop', '-t', '30', 'headless', 'web']), { timeoutMs: 3 * minute });
			// podman-compose 1.3.0 has no `rm`: the two stopped containers go as `down` would remove them (not their volume).
			// One at a time, the dependent first: headless depends_on web, and podman refuses to remove a container another requires.
			must(['rm', headless]);
			must(['rm', web]);
			expect(must(['volume', 'exists', volume]).trim()).toBe('');
			expect(sh(['container', 'exists', headless]).code).toBe(1);
		});

		await test.step('runbook 4: restore the newest profile snapshot with the README block, in a one-off container of the old image', async () => {
			const list = must(['run', '--rm', '-v', `${volume}:/data`, '--entrypoint', 'sh', ref.headlessA, '-c', 'ls /data/snapshots']).trim().split('\n').filter(f => f.endsWith('.tar.zst')).sort();
			snapshot = list[list.length - 1] ?? '';
			expect(snapshot).toMatch(/^profile-3\.7\.0-\d{8}T\d{6}Z\.tar\.zst$/);
			// deploy/README.md step 4 → packages/headless/README.md "Restore": the command as written there.
			const r = sh(['run', '--rm', '-v', `${volume}:/data`, '-e', 'DATA=/data', '-e', `SNAPSHOT=/data/snapshots/${snapshot}`, '--entrypoint', 'sh', ref.headlessA, '-eu', '-c', restoreBlock], undefined, 10 * minute);
			expect({ code: r.code, stderr: scrub(r.stderr).trim() }).toEqual({ code: 0, stderr: '' });
			const after = must(['run', '--rm', '-v', `${volume}:/data`, '--entrypoint', 'sh', ref.headlessA, '-c', 'ls -d /data/profile.before-restore-* /data/profile; cat /data/profile-version.json; test ! -e /data/restore.tmp && echo no-restore-tmp']).trim().split('\n');
			// The current profile moved aside (once), the snapshot's profile in place, the record rewritten to the snapshot's version.
			expect({
				lines: after.length,
				asideOnce: after.filter(l => /^\/data\/profile\.before-restore-\d{8}T\d{6}Z$/.test(l)).length,
				rest: after.filter(l => !l.startsWith('/data/profile.before-restore-')),
			}).toEqual({ lines: 4, asideOnce: 1, rest: ['/data/profile', '{"cliVersion":"3.7.0"}', 'no-restore-tmp'] });
		});

		await test.step('runbook 5: up -d with the pinned old digests; the restored profile serves, then syncs the note made on B', async () => {
			const at = Date.now();
			up(run, undefined, ['headless']);
			headless = containerOf(run, 'headless');
			await waitReady(headless, at);
			expect({ web: runningImage(containerOf(run, 'web')), headless: runningImage(headless), server: idOf(containerOf(run, 'server')) }).toEqual({ web: imageId(ref.webA), headless: imageId(ref.headlessA), server: serverId });
			const notes = all(headless, 'notes');
			expect({ seeded: notes.find(n => n.title === seeded.title)?.encryption_applied, madeOnB: notes.find(n => n.title === madeOnB.title)?.encryption_applied }).toEqual({ seeded: 0, madeOnB: 0 });
		});

		let welcomeBefore = 0;
		await test.step('runbook 6: close all tabs, clear site data for the app\'s address, open, sign in, master password, sync', async () => {
			welcomeBefore = all(headless, 'folders').filter(f => /welcome/i.test(f.title)).length;
			for (const p of context.pages()) await p.close();
			const cleaner = await context.newPage();
			const cdp = await context.newCDPSession(cleaner);
			await cdp.send('Storage.clearDataForOrigin', { origin, storageTypes: 'all' });
			await cdp.detach();
			await cleaner.close();
			network = recordNetwork(context);
			page = await context.newPage();
			app = new JoplinWebApp(page);
			// The first-start sync wizard again: the local profile is gone (configureJoplinServerSync waits for it).
			await configureJoplinServerSync(app, origin, syncUrl, account);
			await expect(app.decryptionBanner(), 'the re-synced web app asks for the master password').toBeVisible({ timeout: firstSyncTimeoutMs });
			await unlockE2ee(app, account);
			await expect.poll(() => app.noteInList(seeded.title).isVisible(), { timeout: 3 * minute, intervals: [1_000] }).toBe(true);
			await app.openFolder(seeded.folder);
			await expect(app.noteInList(madeOnB.title)).toBeVisible({ timeout: minute });
		});

		await test.step('runbook 7: the fresh browser profile added the welcome notebook again (the extras to delete)', async () => {
			await syncWebOnce(app, network);
			await restartForSync(headless);
			const welcome = all(headless, 'folders').filter(f => /welcome/i.test(f.title)).length;
			test.info().annotations.push({ type: 'welcome-notebooks', description: `before the re-sync ${welcomeBefore}, after ${welcome}` });
			expect({ before: welcomeBefore, after: welcome }).toEqual({ before: 1, after: 2 });
		});
	} finally {
		await context.close();
		down(run);
	}
});
