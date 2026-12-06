// FL1-C01 (docs/test-plans/FLAKE-1.md F-d, hypothesis H-d; WO-F2): a characterisation of upstream's first visit. M2-AC15-01 failed once on CI arm64
// because Cache Storage `v1` never held `/` although the page was controlled: the first visit logged one self-reload line (the "updated" one) and no
// `Reloading page to make use of COOP/COEP Service Worker.` line, and no `Service worker: cached <origin>/` line, unlike the passing x64 trace.
// Upstream's worker caches `/` only from a navigation it serves. This spec makes N = 30 fresh first visits to one `web` (no login: the app only has to reach
// its sync wizard) and RECORDS, per visit: the two reload lines, the controller, the main-frame document responses (and whether the worker served them), whether `/`
// is in Cache Storage `v1` within 30 s, and any browser SQLite failure. It asserts only that 30 rows were recorded and the control "a visit with both reload lines
// has `/` cached"; never the rate. Tag @characterisation: run only with NOTESTEAD_CHARACTERISATION_TESTS=1 (playwright.config.ts).
// Needs the real upstream bundle in the web image: NOTESTEAD_WEB_ARTIFACT=<CI artifact dir> (or NOTESTEAD_WEB_IMAGE).
import { writeFileSync } from 'node:fs';
import { requireUpstreamBundle } from '../support/bundle.ts';
import { expect, test } from '../support/fixtures.ts';
import { JoplinWebApp } from '../support/pages/joplinWebApp.ts';
import { documentPolicies, watchDocuments } from '../support/swPhase.ts';
import { classifyFirstVisitCache, firstVisitDocuments, recordSwTimeline, updatedWorkerLine } from '../support/swTimeline.ts';
import { swCacheKeys, swController } from '../support/swState.ts';
import { longSpecTimeoutMs } from '../support/timeouts.ts';
import { sqliteFailures } from '../support/webSqlite.ts';
import { waitFor } from '../../support/poll.ts';

const visits = 30;
const notControllingLine = 'Reloading page to make use of COOP/COEP Service Worker.';

interface Row {
	visit: number;
	updatedLine: number;
	notControllingLine: number;
	controlled: boolean;
	documents: { fromServiceWorker: boolean; status: number }[];
	rootCached: boolean;
	cachedRootLine: boolean;
	sqliteFailures: number;
	// FL1-U02's classification of the visit from the CDP timeline recorded from before the first navigation (WO-F2c)
	firstVisit: string;
}

test.describe('FL1-C01 first visit', () => {
	test.describe.configure({ timeout: longSpecTimeoutMs });

	test('FL1-C01 30 fresh first visits: the reload lines, the controller and whether the worker cached `/` (H-d); records, never asserts the rate', { tag: '@characterisation' }, async ({ stack, extraWebs, appContexts }) => {
		await requireUpstreamBundle(stack, 'FLAKE-1');
		const web = await extraWebs.start({ role: 'web-extra' });
		const rows: Row[] = [];
		for (let visit = 1; visit <= visits; visit++) {
			const ctx = await appContexts.open(web.url, `fv-${visit}`);
			ctx.allowSqliteFailures('FLAKE-1 FL1-C01 characterises the first visit: a browser SQLite failure (L20) is recorded in the row, and the L20 scan counts none of it');
			watchDocuments(ctx.context);
			const sw = await recordSwTimeline(ctx.page);
			await new JoplinWebApp(ctx.page).open(web.url);
			const controlled = (await swController(ctx.page)) !== null;
			const rootCached = await waitFor('`/` in Cache Storage v1', async () => ((await swCacheKeys(ctx.page)).includes('/') ? true : undefined), { timeoutMs: 30_000, intervalMs: 1_000 }).then(() => true, () => false);
			const policies = await documentPolicies(ctx.page);
			await sw.stop();
			const firstVisit = classifyFirstVisitCache({ documents: firstVisitDocuments(sw.events, policies), events: sw.events, controlled, rootCached }).outcome;
			const lines = ctx.console.map(l => l.replace(/^\S+ \[\w+\] /, ''));
			rows.push({
				visit,
				updatedLine: lines.filter(l => l === updatedWorkerLine).length,
				notControllingLine: lines.filter(l => l === notControllingLine).length,
				controlled,
				documents: policies.map(d => ({ fromServiceWorker: d.fromServiceWorker, status: d.status })),
				rootCached,
				cachedRootLine: lines.some(l => l === `Service worker: cached ${web.url}/`),
				sqliteFailures: sqliteFailures(ctx.console).length,
				firstVisit,
			});
			await appContexts.close(ctx);
		}
		const count = (pick: (r: Row) => boolean): number => rows.filter(pick).length;
		const summary = {
			visits: rows.length,
			bothLines: count(r => r.updatedLine > 0 && r.notControllingLine > 0),
			onlyUpdatedLine: count(r => r.updatedLine > 0 && r.notControllingLine === 0),
			neitherLine: count(r => r.updatedLine === 0 && r.notControllingLine === 0),
			controlled: count(r => r.controlled),
			rootCached: count(r => r.rootCached),
			rootNotCached: count(r => !r.rootCached),
			rootNotCachedAndControlled: count(r => !r.rootCached && r.controlled),
			rootNotCachedAndOnlyUpdatedLine: count(r => !r.rootCached && r.updatedLine > 0 && r.notControllingLine === 0),
			firstVisitClaim: count(r => r.firstVisit === 'first-visit-claim'),
			firstVisitWorkerServed: count(r => r.firstVisit === 'worker-served'),
			firstVisitOther: count(r => r.firstVisit === 'other'),
			withSqliteFailure: count(r => r.sqliteFailures > 0),
		};
		const body = `${JSON.stringify({ summary, rows }, null, 2)}\n`;
		const path = test.info().outputPath('first-visit-cache.json');
		writeFileSync(path, body);
		await test.info().attach('first-visit-cache.json', { path, contentType: 'application/json' });
		test.info().annotations.push({ type: 'first-visit-cache', description: JSON.stringify(summary) });
		expect(rows, '30 visits were recorded').toHaveLength(visits);
		expect(rows.filter(r => r.rootCached && r.firstVisit === 'first-visit-claim').map(r => r.visit), 'the control: no visit with `/` cached is classified first-visit-claim').toEqual([]);
		expect(rows.filter(r => r.updatedLine > 0 && r.notControllingLine > 0 && !r.rootCached).map(r => r.visit), 'the control: every visit with both reload lines has `/` cached').toEqual([]);
	});
});
