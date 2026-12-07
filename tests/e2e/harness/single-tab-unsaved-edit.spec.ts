// M2-S9-H01 (docs/test-plans/M2-S9.md D5; characterisation, record-only): what happens to text typed in tab 1 in the last moments before
// "close all other Joplin web client tabs" is pressed in tab 2. The note body is saved about 0.6 s after the last keystroke (a 100 ms editor
// debounce, then a 500 ms save queue; upstream:packages/app-mobile/components/screens/Note/Note.tsx at v3.7.21), and nothing flushes it when
// the worker navigates tab 1 away (no pagehide or beforeunload handler). Prediction: `lost` in every run.
// The test asserts only that the flow completed and the record was written; the outcome is read by the planner and decides whether L3 is amended
// (D5). The record holds ids, times, a count and the marker; no other note content.
// Needs the real upstream bundle in the web image: NOTESTEAD_WEB_ARTIFACT=<CI artifact dir> (or NOTESTEAD_WEB_IMAGE).
import { writeFileSync } from 'node:fs';
import { syncHeadlessOnce } from '../../stack/stack.ts';
import { requireUpstreamBundle } from '../support/bundle.ts';
import { expect, test } from '../support/fixtures.ts';
import { syncWebOnce } from '../support/flows.ts';
import { JoplinWebApp, NoteScreen } from '../support/pages/joplinWebApp.ts';
import { editRoute } from '../support/singleTab.ts';
import { longSpecTimeoutMs } from '../support/timeouts.ts';
import { consoleMarkerLines } from '../support/welcome.ts';
import { attachTabsOnFailure, baseline, closeOthers, edit, firstLogin, noDialogs, openSecondTab, refreshTakeOver } from '../m2-s9/support.ts';
import type { Fx } from '../m2-s9/support.ts';

// eslint-disable-next-line no-empty-pattern -- Playwright fixtures take their dependencies as a destructured object
test.afterEach(async ({}, testInfo) => attachTabsOnFailure(testInfo));

test.describe('M2-S9 H01 characterisation', () => {
	test.describe.configure({ timeout: longSpecTimeoutMs });

	test('M2-S9-H01 unsaved-edit window at the take-over (record-only)', async ({ stack, joplinServer, e2eeAccount, headlessService, dataApi, webApp, webNetwork, appContexts }, testInfo) => {
		await requireUpstreamBundle(stack, 'M2-S9');
		const fx: Fx = { stack, joplinServer, e2eeAccount, headlessService, dataApi, webApp, webNetwork, appContexts };
		const b = await baseline(fx);
		const { tab1 } = await firstLogin(fx, b);
		const second = await openSecondTab(fx);

		// the edit, typed like a user, and at once the close click: no wait for the database
		const e = await edit(fx, b.seed);
		const tTyped = Date.now();
		const { tClose } = await closeOthers(fx, tab1, second);
		const closeMs = Number(testInfo.annotations.find(a => a.type === 'close-ms')?.description);
		await refreshTakeOver(fx, second);

		const app2 = new JoplinWebApp(second.page);
		const note2 = new NoteScreen(second.page);
		let editorHasMarker = false;
		await test.step('tab 2: open the note and read the editor', async () => {
			await app2.openNote(b.seed.title);
			await note2.waitOpen();
			await note2.startEditing();
			await expect.poll(() => note2.editorText(), { timeout: 60_000, intervals: [500], message: 'tab 2\'s editor holds a body of the note' }).not.toBe('');
			editorHasMarker = (await note2.editorText()).includes(e.marker);
			await app2.backToList();
		});
		await test.step('one web sync from tab 2, one headless sync, decryption', async () => {
			await syncWebOnce(app2, webNetwork);
			await syncHeadlessOnce(stack, headlessService);
		});
		let restBody = '';
		await test.step('REST: the note, decrypted', async () => {
			await expect.poll(() => {
				const r = dataApi.get(`/notes/${b.seed.id}?fields=body,encryption_applied`);
				const n = r.body as { body?: string; encryption_applied?: number } | undefined;
				if (r.status === 200 && n?.encryption_applied === 0) restBody = n.body ?? '';
				return r.status === 200 && n?.encryption_applied === 0;
			}, { timeout: 60_000, intervals: [1_000], message: 'the seed note is decrypted in the headless profile' }).toBe(true);
		});

		const restHasMarker = restBody.includes(e.marker);
		const outcome = editorHasMarker && restHasMarker ? 'kept' : !editorHasMarker && !restHasMarker ? 'lost' : 'inconsistent';
		const saves = tab1.console.filter(l => Date.parse(l.slice(0, 24)) >= tTyped && /\bsav(e|ed|ing)\b/i.test(l));
		const record = {
			outcome,
			editorHasMarker,
			restHasMarker,
			restBodyIsSeed: restBody === b.seed.body,
			restBodyIsExpected: restBody === e.expected,
			typedToClickMs: tClose - tTyped,
			closeMs,
			editRoute: editRoute(webNetwork.entries(), b.seed.id, tTyped - 5_000, tClose),
			marker: e.marker,
			noteId: b.seed.id,
			dialogs: noDialogs(tab1, second.tab2),
			tab1ConsoleMarkers: consoleMarkerLines(tab1.console),
			tab1SaveLinesAfterTyping: { count: saves.length, first: saves.slice(0, 5).map(l => l.slice(0, 120)) },
		};
		const json = JSON.stringify(record, null, 2);
		const path = testInfo.outputPath('single-tab-unsaved-edit.json');
		writeFileSync(path, json);
		await testInfo.attach('single-tab-unsaved-edit.json', { path, contentType: 'application/json' });
		testInfo.annotations.push({ type: 'h01-outcome', description: `${outcome}; typed to click ${record.typedToClickMs} ms; close ${closeMs} ms; edit route ${record.editRoute}` });
		expect(['kept', 'lost', 'inconsistent'], 'the flow completed and the record was written').toContain(outcome);
	});
});
