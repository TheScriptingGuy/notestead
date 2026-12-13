// M2-S11 / M2-AC21 (docs/backlog/M2.md §M2-S11; docs/test-plans/M2-S11.md): a note with an empty body and a note with a 1 MiB
// multi-line body of non-ASCII text are created through the headless REST API with ASCII-only JSON request bodies (ADR-0013,
// L27: `dataApi.createNote`, test plan D9), reach the web app after one headless sync and one
// web sync, and open in the web app's editor (empty; the expected number of lines). The web app renames each title, then one web
// sync and one headless sync: each body's sha256 through REST is the original's, no conflict, the new titles, and the server's
// copies are encrypted with no run tag in clear. The sha256 comparison is the discriminator (D6: no NEG; the sensitivity check
// S1 is recorded in the plan). The account is an unlocked E2EE account (L18). L20's tie applies (WS-1, WS-3); L26 does not.
// Needs the real upstream bundle in the web image: NOTESTEAD_WEB_ARTIFACT=<CI artifact dir> (or NOTESTEAD_WEB_IMAGE).
import { randomBytes } from 'node:crypto';
import { requireUpstreamBundle } from '../support/bundle.ts';
import { notesTitled, ok } from '../support/dataApi.ts';
import { expect, test } from '../support/fixtures.ts';
import type { NoteBodyDigest } from '../support/fixtures.ts';
import { openUnlockedWebApp, syncWebOnce, syncWebThenHeadless } from '../support/flows.ts';
import { expectStoredLocally } from '../support/localProfile.ts';
import { classifyRequests, violationLines } from '../support/network.ts';
import { bodyDigest, largeBody, MiB } from '../support/noteBodies.ts';
import { JoplinWebApp, NoteScreen } from '../support/pages/joplinWebApp.ts';
import { longSpecTimeoutMs } from '../support/timeouts.ts';
import { serverItemContent, syncHeadlessOnce } from '../../stack/stack.ts';
import type { Account, StackState } from '../../stack/stack.ts';

// D7: one 1 MiB download and decrypt on the Pi
const webSyncTimeoutMs = 5 * 60_000;

// What a digest is compared on (the probe's error, if any, shows in the diff).
const view = (d: NoteBodyDigest): Record<string, unknown> => ({ error: d.error, status: d.status, id: d.id, title: d.title, is_conflict: d.is_conflict, encryption_applied: d.encryption_applied, bytes: d.bytes, sha256: d.sha256 });

// D5: the server copy is encrypted and the run tag is nowhere in it.
const expectEncryptedOnServer = async (stack: StackState, account: Account, id: string, run: string, when: string): Promise<void> => {
	const onServer = await serverItemContent(stack, account, `${id}.md`);
	expect(onServer.status, `${when}: GET ${id}.md from the server`).toBe(200);
	expect(onServer.text, `${when}: ${id}.md is encrypted on the server`).toMatch(/^encryption_applied: 1$/m);
	expect(onServer.text.includes(run), `${when}: no run tag in clear in ${id}.md`).toBe(false);
};

test.describe('M2-S11 empty and large note bodies', () => {
	test.describe.configure({ timeout: longSpecTimeoutMs });

	test('M2-AC21 an empty body and a 1 MiB non-ASCII body made through headless reach the web app, open in its editor, and survive a rename in the web app byte for byte', async ({ stack, joplinServer, e2eeAccount, headlessService, dataApi, webApp, webNetwork }) => {
		await requireUpstreamBundle(stack, 'M2-S11');
		const app = new JoplinWebApp(webApp.page);
		const note = new NoteScreen(webApp.page);
		const origin = new URL(webApp.baseURL).origin;
		const run = randomBytes(4).toString('hex');
		const large = largeBody(run);
		const empty = bodyDigest('');
		const TE = `Notestead empty body ${run}`;
		const TL = `Notestead large body ${run} 日本`;
		const TE2 = `Notestead empty body renamed ${run} Ω`;
		const TL2 = `Notestead large body renamed ${run} ✓`;
		const seedFolder = e2eeAccount.folder;
		const note1 = e2eeAccount.notes?.[0];
		if (!seedFolder || !note1) throw new Error('the account has no seeded folder and note');
		test.info().annotations.push({ type: 'large-body', description: `${large.bytes} B, ${large.lines} lines, ${large.utf16Length} UTF-16 units` });

		let seedFolderId = '';
		let E = '';
		let L = '';

		await test.step('0. data level before: the seeded folder', async () => {
			seedFolderId = String(ok(dataApi.get(`/notes/${note1.id}?fields=parent_id`), 'GET the seeded note').parent_id);
			expect(seedFolderId).not.toBe('');
		});

		await test.step('1. open the web app and unlock it', async () => {
			await openUnlockedWebApp(app, webApp.baseURL, joplinServer.proxiedUrl, e2eeAccount);
		});

		await test.step('2. headless: both notes through the REST API, read back', async () => {
			const e = dataApi.createNote({ title: TE, parent_id: seedFolderId, body: '' });
			expect(e.error, 'POST /notes (empty body)').toBeUndefined();
			E = String(e.id);
			const l = dataApi.createNote({ title: TL, parent_id: seedFolderId, body: large.body });
			expect(l.error, 'POST /notes (1 MiB body)').toBeUndefined();
			L = String(l.id);
			// the positive control of the read-back path (D1)
			expect(view(dataApi.noteBodyDigest(E))).toEqual({ error: undefined, status: 200, id: E, title: TE, is_conflict: 0, encryption_applied: 0, bytes: 0, sha256: empty.sha256 });
			expect(view(dataApi.noteBodyDigest(L))).toEqual({ error: undefined, status: 200, id: L, title: TL, is_conflict: 0, encryption_applied: 0, bytes: MiB, sha256: large.sha256 });
		});

		await test.step('3. one headless sync: both on the server, encrypted', async () => {
			const { durationMs } = await syncHeadlessOnce(stack, headlessService);
			test.info().annotations.push({ type: 'cycle', description: `headless (upload): ${durationMs} ms` });
			await expectEncryptedOnServer(stack, e2eeAccount, E, run, 'after the headless upload');
			await expectEncryptedOnServer(stack, e2eeAccount, L, run, 'after the headless upload');
		});

		await test.step('4. one web sync: both listed in the web app', async () => {
			const { durationMs } = await syncWebOnce(app, webNetwork, webSyncTimeoutMs);
			test.info().annotations.push({ type: 'cycle', description: `web (download): ${durationMs} ms` });
			await app.openFolder(seedFolder);
			// a title shows only once the web app has decrypted the note
			await expect.poll(() => app.noteInList(TE).isVisible(), { timeout: 3 * 60_000, intervals: [1_000] }).toBe(true);
			await expect.poll(() => app.noteInList(TL).isVisible(), { timeout: 3 * 60_000, intervals: [1_000] }).toBe(true);
		});

		await test.step('5. the empty note: its editor is empty; rename it, typed like a user', async () => {
			await app.openNote(TE);
			await note.waitOpen();
			await note.startEditing();
			expect(await note.editorText(), 'the editor shows nothing').toBe('');
			expect(await note.editorDoc(), 'the editor\'s document is empty').toEqual({ lines: 1, length: 0, firstLine: '', lastLine: '' });
			await note.typeTitle(TE2, { replace: true });
			await app.backToList();
			await expect(app.noteInList(TE2)).toBeVisible();
			await expect(app.noteInList(TE)).toHaveCount(0);
			await expectStoredLocally(webApp, TE2, 'the empty note\'s new title');
		});

		await test.step('6. the 1 MiB note: its editor shows every line; rename it, typed like a user', async () => {
			await app.openNote(TL);
			await note.waitOpen();
			await note.startEditing();
			await expect.poll(() => note.editorDoc(), { message: 'the editor holds the whole 1 MiB body', timeout: 60_000, intervals: [500] })
				.toEqual({ lines: large.lines, length: large.utf16Length, firstLine: large.firstLine, lastLine: large.lastLine });
			expect(await note.firstRenderedLine(), 'the first line the user sees').toBe(large.firstLine);
			await note.typeTitle(TL2, { replace: true });
			await app.backToList();
			await expect(app.noteInList(TL2)).toBeVisible();
			await expect(app.noteInList(TL)).toHaveCount(0);
			await expectStoredLocally(webApp, TL2, 'the large note\'s new title');
		});

		await test.step('7. one web sync and one headless sync: the bodies byte for byte, no conflict, the new titles', async () => {
			const { webMs, headlessMs } = await syncWebThenHeadless(app, webNetwork, stack, headlessService, { webTimeoutMs: webSyncTimeoutMs });
			test.info().annotations.push({ type: 'cycle', description: `rename: web ${webMs} ms, headless ${headlessMs} ms` });
			await expect.poll(() => view(dataApi.noteBodyDigest(E)), { message: 'the empty note through REST', timeout: 60_000, intervals: [1_000] })
				.toEqual({ error: undefined, status: 200, id: E, title: TE2, is_conflict: 0, encryption_applied: 0, bytes: 0, sha256: empty.sha256 });
			await expect.poll(() => view(dataApi.noteBodyDigest(L)), { message: 'the 1 MiB note through REST: sha256 is the original\'s', timeout: 60_000, intervals: [1_000] })
				.toEqual({ error: undefined, status: 200, id: L, title: TL2, is_conflict: 0, encryption_applied: 0, bytes: MiB, sha256: large.sha256 });
			// conflict copies included (notesTitled): an update, not a copy; the old titles gone
			expect(notesTitled(dataApi, TE2).map(n => n.id), 'one note under the empty note\'s new title').toEqual([E]);
			expect(notesTitled(dataApi, TL2).map(n => n.id), 'one note under the large note\'s new title').toEqual([L]);
			expect(notesTitled(dataApi, TE), 'the empty note\'s old title is gone').toEqual([]);
			expect(notesTitled(dataApi, TL), 'the large note\'s old title is gone').toEqual([]);
		});

		await test.step('8. the server copies after the web app\'s upload: encrypted, no run tag', async () => {
			await expectEncryptedOnServer(stack, e2eeAccount, E, run, 'after the rename cycle');
			await expectEncryptedOnServer(stack, e2eeAccount, L, run, 'after the rename cycle');
		});

		await test.step('9. network policy', async () => {
			expect(violationLines(classifyRequests(webNetwork.entries(), origin))).toEqual([]);
			expect(webNetwork.entries().filter(e => e.url.startsWith(joplinServer.url)).map(e => `${e.method} ${new URL(e.url).pathname}`), 'no request to the server\'s own port').toEqual([]);
		});
	});
});
