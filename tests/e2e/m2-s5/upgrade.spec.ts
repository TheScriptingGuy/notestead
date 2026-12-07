// M2-S5 / M2-AC16 (docs/backlog/M2.md §M2-S5; docs/test-plans/M2-S5.md): a redeployed `web` serves the new bundle after one online
// reload, and the local profile (OPFS) opens with the data intact.
//   M2-AC16-01  loaded with bundle A and synced; `web` redeployed on the same port with bundle B (a changed app bundle and environment
//               file); one online reload: B runs (its marker), the worker's cache holds B's app bundle, the profile opens, a local-only
//               edit made before the redeploy is still there, and the data comparison against REST finds nothing but that edit
//   M2-AC16-03  the same with B2, which also changes the service worker: upstream reloads the page itself for the updated worker
// Needs the real upstream bundle: NOTESTEAD_WEB_ARTIFACT=<CI web-bundle artifact dir>.
import { requireUpstreamBundle } from '../support/bundle.ts';
import { ok } from '../support/dataApi.ts';
import { attachText, expect, test } from '../support/fixtures.ts';
import { syncWebThenHeadless } from '../support/flows.ts';
import { NoteScreen, appStartTimeoutMs } from '../support/pages/joplinWebApp.ts';
import { compareSnapshots, restSnapshot, snapshotProblems } from '../support/snapshot.ts';
import { activeVersionBefore, classifyLateSelfReload, classifySelfReload, recordSwTimeline, selfReloadSettled, updatedWorkerLine, userReload } from '../support/swTimeline.ts';
import { bundleMarker, swCachedDigest, swController, swRegistrationState } from '../support/swState.ts';
import { longSpecTimeoutMs } from '../support/timeouts.ts';
import { expectNetworkPolicy, expectOnlyReadiness, goOffline, goOnline, newToken, restBody, serverUnreachable, startUnlocked, typeIntoNote } from '../support/upgradeFlows.ts';
import type { Fixtures, Started } from '../support/upgradeFlows.ts';
import type { DataApi, DownWeb } from '../support/fixtures.ts';
import { waitFor } from '../../support/poll.ts';
import { syncHeadlessOnce } from '../../stack/stack.ts';
import type { HeadlessService } from '../../stack/stack.ts';

interface UpgradeFixtures extends Fixtures {
	headlessService: HeadlessService;
	dataApi: DataApi;
}

const startupFailures = (lines: string[]): string[] => lines.filter(l => l.includes('Startup failure'));

test.describe('M2-S5 bundle upgrade', () => {
	test.describe.configure({ timeout: longSpecTimeoutMs });
	test.use({ e2eeSeed: { notes: 2 } });

	const upgrade = async (fx: UpgradeFixtures, which: 'B' | 'B2'): Promise<void> => {
		const { stack, e2eeAccount, headlessService, dataApi, extraWebs, appContexts, testBundles } = fx;
		await requireUpstreamBundle(stack, 'M2-S5');
		const target = which === 'B' ? testBundles.b : testBundles.b2;
		const targetManifest = which === 'B' ? testBundles.manifests.b : testBundles.manifests.b2;
		const expectedMarker = `${which}-${testBundles.nonce}`;
		const s: Started = await startUnlocked({ stack, e2eeAccount, extraWebs, appContexts, testBundles }, 'up');
		const { app, ctx, web } = s;
		const [note1, note2] = s.notes;
		const x = newToken();
		const y = newToken();
		const entryOf = (m: typeof targetManifest, path: string): string | undefined => m.files.find(f => f.path === path)?.sha256;

		await test.step('with bundle A: edit X in note 1 and sync (B2: one sync with A only)', async () => {
			if (which === 'B') {
				await typeIntoNote(s, note1.title, x, 'edit X');
				await syncWebThenHeadless(app, ctx.network, stack, headlessService);
				await expect.poll(() => restBody(dataApi, note1.id), { timeout: 60_000, intervals: [1_000] }).toBe(`${note1.body} ${x}`);
			} else {
				await syncWebThenHeadless(app, ctx.network, stack, headlessService);
			}
		});

		let down: DownWeb | undefined;
		await test.step('go offline (RU-1, RU-2): quiesce, the web container down, the context offline', async () => {
			down = await goOffline(fx, s);
			await serverUnreachable(down);
		});
		if (!down) throw new Error('unreachable');

		await test.step('offline: edit Y in note 2, stored locally; a headless sync does not have it (RU-1 control)', async () => {
			await typeIntoNote(s, note2.title, y, 'the local-only edit Y');
			await syncHeadlessOnce(stack, headlessService);
			expect(restBody(dataApi, note2.id).includes(y), 'REST lacks Y: it never reached the server').toBe(false);
		});
		const s0 = restSnapshot(dataApi);

		await test.step('control: the worker controls the page, runs bundle A, and has A\'s app bundle cached', async () => {
			await expect.poll(() => swController(ctx.page), { timeout: 60_000 }).not.toBeNull();
			expect(await bundleMarker(ctx.page), 'bundle A has no marker').toBeNull();
			await expect.poll(async () => (await swCachedDigest(ctx.page, '/app.bundle.js'))?.sha256, { timeout: 60_000, intervals: [1_000], message: 'the cache holds A\'s app bundle' }).toBe(entryOf(testBundles.manifests.a, 'app.bundle.js'));
		});

		let consoleMark = 0;
		let logMark = 0;
		let sw: Awaited<ReturnType<typeof recordSwTimeline>> | undefined;
		let loadT = 0;
		// FLAKE-1 F-b: the time the early self-reload was judged; an updated-worker line after it is a late one
		let classifiedAt = 0;
		try {
			await test.step(`unload the tab offline, bring web back with bundle ${which} on the same port, then one online load (RU-1, I8)`, async () => {
				await ctx.page.goto('about:blank');
				const redeployed = await goOnline(fx, s, down!, { mountDist: target });
				expect(redeployed.url, 'the same origin').toBe(web.url);
				logMark = await expectOnlyReadiness(extraWebs, redeployed);
				consoleMark = ctx.console.length;
				if (which === 'B2') sw = await recordSwTimeline(ctx.page);
				loadT = Date.now();
				const response = await ctx.page.goto(redeployed.url, { waitUntil: 'commit', timeout: appStartTimeoutMs });
				expect([200, 304], 'the document\'s response status').toContain(response?.status());
				await expect.poll(async () => (await extraWebs.accessLog(redeployed)).slice(logMark).some(e => e.method === 'GET' && e.path === '/'), { timeout: 60_000, intervals: [500], message: 'the container logged the load\'s GET /' }).toBe(true);
			});

			await test.step(`bundle ${which} is served: it runs, its app bundle is cached, its files were fetched`, async () => {
				await expect.poll(() => bundleMarker(ctx.page), { timeout: appStartTimeoutMs, intervals: [500], message: `the page runs bundle ${which}` }).toBe(expectedMarker);
				const wanted = entryOf(targetManifest, 'app.bundle.js');
				expect(wanted).not.toBe(entryOf(testBundles.manifests.a, 'app.bundle.js'));
				await expect.poll(async () => (await swCachedDigest(ctx.page, '/app.bundle.js'))?.sha256, { timeout: 60_000, intervals: [1_000], message: 'the worker cached the new app bundle' }).toBe(wanted);
				const log = (await extraWebs.accessLog(s.web)).slice(logMark);
				for (const path of which === 'B' ? ['/app.bundle.js', '/environment.js'] : ['/app.bundle.js', '/environment.js', '/serviceWorker.bundle.js']) {
					expect(log.some(e => e.method === 'GET' && e.path === path && e.status === 200), `the new container served GET ${path} with 200 after the reload`).toBe(true);
				}
			});

			if (which === 'B2') {
				await test.step('the worker was updated: upstream\'s self-reload committed, the documented L22 race, or the update found at navigation (RU-13, RU-17, RU-24)', async () => {
					const plain = 'Reloading page to make use of COOP/COEP Service Worker.';
					const events = sw!.events;
					const load = { t: loadT, previousVersionId: activeVersionBefore(events, loadT) };
					const lines = (): string[] => ctx.console.slice(consoleMark).filter(l => l.endsWith(updatedWorkerLine));
					const lineAt = (): number | undefined => (lines().length > 0 ? Date.parse(lines()[0].split(' ')[0]) : undefined);
					const classify = async (): Promise<ReturnType<typeof classifySelfReload>> => classifySelfReload(events, await extraWebs.accessLog(s.web), lineAt(), 60_000, load);
					// a commit or an update found at navigation shows within seconds; the race and a missed update only after the full window
					// FLAKE-1 F-f (D6): the wait decides. It returns on a commit, an update found at navigation, or when the 60 s window has elapsed (the
					// classifier's verdict then stands); a timeout is a failure, not swallowed.
					await waitFor('the self-reload to commit, the update found at navigation, or the classification window to elapse', async () => {
						const r = await classify();
						if (['committed', 'updated-at-navigation'].includes(r.outcome)) return true;
						return Date.now() >= (lineAt() ?? loadT) + 60_000 ? true : undefined;
					}, { timeoutMs: appStartTimeoutMs, intervalMs: 500 });
					const result = await classify();
					const entries = await extraWebs.accessLog(s.web);
					test.info().annotations.push({ type: 'self-reloads', description: `updated-worker lines ${lines().length}, not-controlling lines ${ctx.console.slice(consoleMark).filter(l => l.endsWith(plain)).length}` });
					await attachText(test.info(), 'sw-timeline.json', JSON.stringify({ outcome: result.outcome, parts: result.parts, timeline: events.map(e => ({ ...e, t: e.t - loadT })), container: entries.filter(e => e.path === '/' || e.path === '/serviceWorker.bundle.js').map(e => ({ ...e, ts: e.ts - loadT })) }, null, 2));
					expect(lines().length, 'at most one updated-worker reload line').toBeLessThanOrEqual(1);
					expect(['committed', 'race', 'updated-at-navigation'], `the worker update: ${result.outcome}, ${result.parts.join('; ')}`).toContain(result.outcome);
					if (result.outcome === 'committed') {
						test.info().annotations.push({ type: 'self-reload', description: `C committed in ${Math.max(...events.filter(e => e.kind === 'frameNavigated' && e.main === true && e.t >= loadT + 1).map(e => e.t)) - loadT} ms after the load (${result.parts[result.parts.length - 1]})` });
					} else if (result.outcome === 'updated-at-navigation') {
						test.info().annotations.push({ type: 'self-reload', description: `N updated at navigation (${result.parts[1]})` });
					} else {
						const reload = await userReload(ctx.page, events, () => extraWebs.accessLog(s.web), { timeoutMs: appStartTimeoutMs });
						test.info().annotations.push({ type: 'user-reload', description: reload.parts.join('; ') });
						expect(reload.committed, `the user's reload of the stuck tab committed: ${reload.parts.join('; ')}`).toBe(true);
						test.info().annotations.push({ type: 'self-reload', description: `R L22 race; manual reload committed in ${reload.ms} ms` });
					}
					classifiedAt = Date.now();
					await expect.poll(() => bundleMarker(ctx.page), { timeout: appStartTimeoutMs, intervals: [500] }).toBe(expectedMarker);
				});

				// FLAKE-1 F-f (docs/test-plans/FLAKE-1.md D5, D6): upstream's `updatefound` self-reload comes when the browser's own update check finds B2's
				// worker, seconds after the load and not tied to the app's UI (CI arm64, run 47813167089: the Sidebar showed at +0.4 s of the page, the
				// line followed). The tab is watched until upstream's worker update is over (`selfReloadSettled`, cross-checked in the page), and a late
				// line takes the documented L22 handling once.
				await test.step('the page can no longer self-reload: upstream\'s worker update is over, or a late self-reload is handled (FLAKE-1 F-f)', async () => {
					const events = sw!.events;
					const updatedLines = (): string[] => ctx.console.slice(consoleMark).filter(l => l.endsWith(updatedWorkerLine));
					const lateLines = (): string[] => updatedLines().filter(l => Date.parse(l.split(' ')[0]) > classifiedAt);
					let settledParts: string[] = [];
					let registration = 'not read';
					const settledNow = async (): Promise<true | undefined> => {
						const r = selfReloadSettled({ events, lines: ctx.console.slice(consoleMark), loadT });
						settledParts = r.parts;
						if (!r.settled) return undefined;
						const reg = await swRegistrationState(ctx.page);
						registration = JSON.stringify(reg);
						return reg.controlled && reg.active === 'activated' && !reg.installing && !reg.waiting ? true : undefined;
					};
					const rethrowWith = (error: unknown): never => {
						throw new Error(`${(error as Error).message} | settled: ${settledParts.join('; ')}; registration: ${registration}`);
					};
					let lateOutcome: string | undefined;
					const first = await waitFor<'late' | 'settled'>('the page can no longer self-reload, or a late updated-worker reload line', async () => {
						if (lateLines().length > 0) return 'late';
						return (await settledNow()) ? 'settled' : undefined;
					}, { timeoutMs: appStartTimeoutMs, intervalMs: 500 }).catch(rethrowWith);
					if (first === 'late') {
						const lateAt = Date.parse(lateLines()[0].split(' ')[0]);
						const classifyLate = async (): Promise<ReturnType<typeof classifyLateSelfReload>> => classifyLateSelfReload(events, await extraWebs.accessLog(s.web), ctx.console.slice(consoleMark), classifiedAt, 60_000);
						await waitFor('the late self-reload to commit, or its classification window to elapse', async () => {
							if ((await classifyLate()).outcome === 'late-committed') return true;
							return Date.now() >= lateAt + 60_000 ? true : undefined;
						}, { timeoutMs: appStartTimeoutMs, intervalMs: 500 });
						const late = await classifyLate();
						lateOutcome = late.outcome;
						await attachText(test.info(), 'sw-timeline-late.json', JSON.stringify({ outcome: late.outcome, parts: late.parts, timeline: events.filter(e => e.t >= classifiedAt).map(e => ({ ...e, t: e.t - loadT })) }, null, 2));
						expect(['late-race', 'late-committed'], `the late self-reload: ${late.outcome}, ${late.parts.join('; ')}`).toContain(late.outcome);
						if (late.outcome === 'late-committed') {
							test.info().annotations.push({ type: 'late-L22', description: `late self-reload committed by itself (${late.parts.join('; ')})` });
						} else {
							const reload = await userReload(ctx.page, events, () => extraWebs.accessLog(s.web), { timeoutMs: appStartTimeoutMs });
							test.info().annotations.push({ type: 'late-L22', description: `late self-reload, L22 race; the user's reload committed in ${reload.ms} ms (${late.parts.join('; ')}; ${reload.parts.join('; ')})` });
							expect(reload.committed, `the user's reload of the stuck tab (late L22 race) committed: ${reload.parts.join('; ')}`).toBe(true);
						}
						await waitFor('the page can no longer self-reload after the late reload', settledNow, {
							timeoutMs: appStartTimeoutMs,
							intervalMs: 500,
							failFast: () => (updatedLines().length > 1 ? 'a second updated-worker reload line' : undefined),
						}).catch(rethrowWith);
					}
					const settledAfter = Date.now() - loadT;
					const check = (await extraWebs.accessLog(s.web)).find(e => e.updateCheck === true);
					const checkNote = check ? `+${check.ts - loadT} ms` : 'not seen';
					test.info().annotations.push({ type: 'sw-settled', description: `settled ${settledAfter} ms after the load (${settledParts.join('; ')}; registration ${registration}; update check at ${checkNote}${lateOutcome ? `; late ${lateOutcome}` : ''})` });
					await attachText(test.info(), 'sw-settled.json', JSON.stringify({ settledAfterMs: settledAfter, parts: settledParts, registration: registration === 'not read' ? null : JSON.parse(registration), lateOutcome: lateOutcome ?? null, updateCheckMs: check ? check.ts - loadT : null, timeline: events.map(e => ({ ...e, t: e.t - loadT })) }, null, 2));
				});
			}

			await test.step('the local profile opens: no sync wizard, no startup error, the notes are listed, Y is there', async () => {
				await expect(app.sidebarButton()).toBeVisible({ timeout: appStartTimeoutMs });
				await expect(app.syncWizard(), 'no sync wizard: the profile was not recreated').toHaveCount(0);
				await expect(ctx.page.getByText('Startup error.', { exact: true })).toHaveCount(0);
				await app.openFolder(s.seedFolder);
				for (const n of s.notes) await expect(app.noteInList(n.title), `seeded note ${n.id} is listed`).toBeVisible();
				await app.openNote(note2.title);
				await new NoteScreen(ctx.page).waitOpen();
				await expect.poll(async () => ((await app.frameText()).includes(y) ? 'shown' : 'not shown'), { timeout: 60_000, intervals: [500], message: 'note 2 shows the local-only edit Y' }).toBe('shown');
				await app.backToList();
				expect(startupFailures(ctx.console.slice(consoleMark)), 'no startup failure after the reload').toEqual([]);
			});

			await test.step('data intact: Y syncs, and nothing else differs from S0', async () => {
				await syncWebThenHeadless(app, ctx.network, stack, headlessService);
				await expect.poll(() => restBody(dataApi, note2.id), { timeout: 60_000, intervals: [1_000] }).toBe(`${note2.body} ${y}`);
				expect(ok(dataApi.get(`/notes/${note2.id}?fields=id,is_conflict`), 'GET /notes/:id').is_conflict).toBe(0);
				const problems = snapshotProblems(compareSnapshots(s0, restSnapshot(dataApi)), { changed: [{ id: note2.id, fields: ['body', 'updated_time'] }] });
				expect(problems, 'the account changed only by edit Y (nothing lost, no conflict copy, nothing added)').toEqual([]);
			});

			if (which === 'B2') {
				// FLAKE-1: the rule "at most one updated-worker reload line" holds over the whole test, not only in the classification window
				expect(ctx.console.slice(consoleMark).filter(l => l.endsWith(updatedWorkerLine)).length, 'at most one updated-worker reload line over the whole test').toBeLessThanOrEqual(1);
			}
		} finally {
			await sw?.stop();
		}

		expectNetworkPolicy(s);
	};

	test('M2-AC16-01 after a redeploy with a new bundle one online reload serves it, the local profile opens and the data is intact', async ({ stack, e2eeAccount, headlessService, dataApi, extraWebs, appContexts, testBundles }) => {
		await upgrade({ stack, e2eeAccount, headlessService, dataApi, extraWebs, appContexts, testBundles }, 'B');
	});

	test('M2-AC16-03 the same upgrade when the new bundle also changes the service worker', async ({ stack, e2eeAccount, headlessService, dataApi, extraWebs, appContexts, testBundles }) => {
		await upgrade({ stack, e2eeAccount, headlessService, dataApi, extraWebs, appContexts, testBundles }, 'B2');
	});
});
