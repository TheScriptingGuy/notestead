// M2-S10-H01 (docs/test-plans/M2-S10.md D1, WO-2): a record-only characterisation of the first login of a fresh web profile on an account
// that already has data. It asserts nothing about the number of welcome copies: it attaches `welcome-first-visit.json` (copies, their notes and
// resources, the app starts of the context's console with the welcome task's outcome and the reload lines, the first-visit outcome of the
// service-worker timeline, the copies' `created_time` against each start's welcome End), and the planner's pre-registered stop rules (D1) read it.
// Values are titles, ids, times and counts: no bodies, no secrets.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { syncHeadlessOnce, serverItemNames } from '../../stack/stack.ts';
import { waitFor } from '../../support/poll.ts';
import { requireUpstreamBundle } from '../support/bundle.ts';
import { restGet } from '../support/dataApi.ts';
import { expect, test } from '../support/fixtures.ts';
import { openUnlockedWebApp, syncWebOnce } from '../support/flows.ts';
import { JoplinWebApp } from '../support/pages/joplinWebApp.ts';
import { allItems } from '../support/restQueries.ts';
import { swCacheKeys, swController } from '../support/swState.ts';
import { documentPolicies, watchDocuments } from '../support/swPhase.ts';
import { classifyFirstVisitCache, firstVisitDocuments, recordSwTimeline } from '../support/swTimeline.ts';
import { longSpecTimeoutMs } from '../support/timeouts.ts';
import { reloadsBeforeFirstStart, restInventory, startsIn, welcomeAtPin, welcomeEndTimes, welcomeFolders } from '../support/welcome.ts';

test.describe('M2-S10 welcome notebook characterisation', () => {
	test.describe.configure({ timeout: longSpecTimeoutMs });
	test.use({ e2eeSeed: { notes: 2 } });

	test('M2-S10-H01 first-visit welcome characterisation', async ({ stack, e2eeAccount, headlessService, dataApi, appContexts }) => {
		await requireUpstreamBundle(stack, 'M2-S10');
		if (!stack.webUrl) throw new Error('the stack has no web URL');
		const get = restGet(dataApi);
		const s0 = restInventory(dataApi);
		const n0 = (await serverItemNames(stack, e2eeAccount)).filter(n => !n.startsWith('locks/'));
		const ctx = await appContexts.open(stack.webUrl, 'm2s10h');
		const app = new JoplinWebApp(ctx.page);
		watchDocuments(ctx.context);
		const sw = await recordSwTimeline(ctx.page);

		await test.step('the first login: open, unlock, one web sync, one headless sync', async () => {
			await openUnlockedWebApp(app, stack.webUrl as string, `${stack.webUrl}/joplin-server`, e2eeAccount);
			await syncWebOnce(app, ctx.network);
			await syncHeadlessOnce(stack, headlessService);
		});

		let firstVisit = 'not classified';
		await test.step('the first-visit outcome of the service-worker timeline', async () => {
			const documents = firstVisitDocuments(sw.events, await documentPolicies(ctx.page));
			const controlled = (await swController(ctx.page)) !== null;
			const rootCached = (await swCacheKeys(ctx.page)).includes('/');
			const r = classifyFirstVisitCache({ documents, events: sw.events, controlled, rootCached });
			firstVisit = `${r.outcome} (${r.parts.join('; ')})`;
			await sw.stop();
		});

		const s1 = await waitFor('no added item left encrypted in the headless profile', async () => {
			const inv = restInventory(dataApi, s0);
			const had = new Set([...s0.notes, ...s0.folders, ...s0.resources].map(i => i.id));
			const added = [...inv.notes, ...inv.folders, ...inv.resources].filter(i => !had.has(i.id));
			return added.some(i => i.encryption_applied === 1) ? undefined : inv;
		}, { timeoutMs: 180_000, intervalMs: 2_000 });

		await test.step('the record', async () => {
			const names = (await serverItemNames(stack, e2eeAccount)).filter(n => !n.startsWith('locks/'));
			const created = new Map(allItems(get, '/folders?include_deleted=1', 'id,created_time').map(f => [String(f.id), Number(f.created_time)]));
			const starts = startsIn(ctx.console);
			const ends = welcomeEndTimes(ctx.console);
			const copies = welcomeFolders(s0, s1).map(c => {
				const titles = c.notes.map(n => n.title);
				const resourcesByTitle = Object.fromEntries(c.notes.filter(n => n.resources > 0).map(n => [n.title, n.resources]));
				const complete = titles.length === welcomeAtPin.noteTitles.length && welcomeAtPin.noteTitles.every(t => titles.filter(x => x === t).length === 1)
					&& JSON.stringify(Object.entries(resourcesByTitle).sort()) === JSON.stringify(Object.entries(welcomeAtPin.resourcesPerNote).sort());
				return { folderId: c.folderId, created_time: created.get(c.folderId) ?? 0, noteCount: c.notes.length, resourceCount: c.resourceIds.length, noteTitles: titles, resourcesByTitle, complete };
			});
			const record = {
				copies: copies.map(c => ({ ...c, secondsAfterWelcomeEnd: starts.map((s, i) => ends[i] === undefined ? null : Number(((c.created_time - ends[i]!) / 1000).toFixed(2))) })),
				copyCount: copies.length,
				createdTimeGapsMs: copies.slice(1).map((c, i) => c.created_time - copies[i].created_time),
				starts: starts.map((s, i) => ({ ...s, welcomeEnd: ends[i] ?? null, reloadsAfterWelcomeEndSeconds: s.reloads.map(r => (ends[i] === undefined ? null : Number(((r.t - ends[i]!) / 1000).toFixed(2)))) })),
				reloadsBeforeFirstStart: reloadsBeforeFirstStart(ctx.console),
				// the lines the parser reads, as logged (no values), so a start without welcome lines can be told from lines the parser missed
				consoleMarkers: ctx.console.filter(l => /Starting application \S+ v|set up welcome utils|Reloading page to make use of/.test(l)),
				firstVisit,
				serverNamesAdded: names.filter(n => !n0.includes(n)).length,
				addedTags: s1.tags.length - s0.tags.length,
			};
			const json = JSON.stringify(record, null, 2);
			await test.info().attach('welcome-first-visit.json', { body: json, contentType: 'application/json' });
			// A passing test keeps no attachment body on disk: with NOTESTEAD_H01_OUT the record is also written there (one file per run).
			const out = process.env.NOTESTEAD_H01_OUT;
			if (out) {
				mkdirSync(out, { recursive: true });
				writeFileSync(join(out, `welcome-first-visit-${test.info().repeatEachIndex}.json`), json);
			}
			test.info().annotations.push({ type: 'welcome-first-visit-json', description: JSON.stringify(record) });
			test.info().annotations.push({ type: 'welcome-first-visit', description: `${record.copyCount} copies (complete: ${copies.map(c => c.complete ? 'y' : 'n').join('')}); ${starts.length} starts; welcome ${starts.map(s => s.welcome).join(',')}; reloads ${starts.map(s => s.reloads.map(r => r.kind).join('+') || '-').join(' | ')}` });
			expect(record, 'the record was written').toBeDefined();
		});
	});
});
