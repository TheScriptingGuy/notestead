// M2-AC14 (docs/backlog/M2.md §M2-S8; docs/test-plans/M2-S8.md): a note published from the web app gets a link on the app's own origin
// (`<origin>/joplin-server/shares/<id>`); following it in a real browser leaves the app origin for the Joplin Server's public URL, where the
// server renders the note, and the app origin never returns the note's HTML itself (ADR-0002 rule 6).
//   E01  the publish, done like a user through upstream's dialog on an unlocked E2EE account: the link, the server's share list, the
//        server's copy of the note (stored unencrypted once shared: upstream's documented trade-off), the headless Data API, the 302
//        outside the browser and the page the link opens inside it
//   E02  the negative control: the same flow without pressing "Copy Shareable Link" publishes nothing, and a made-up share id on the app
//        origin is the same redirect to the server's own 404
// The server's public URL https://joplin.example.test is mapped by `publicFront` (tests/e2e/support/publicFront.ts) to a stand-in in
// this worker that forwards to the stack server with Host kept; no test reaches a real server (D2).
// Needs the real upstream bundle in the web image: NOTESTEAD_WEB_ARTIFACT=<CI artifact dir> (or NOTESTEAD_WEB_IMAGE).
import { createHash, randomBytes } from 'node:crypto';
import type { Response } from '@playwright/test';
import { sessionFor, syncHeadlessOnce } from '../../stack/stack.ts';
import { requireUpstreamBundle } from '../support/bundle.ts';
import { ok, pick } from '../support/dataApi.ts';
import { openUnlockedWebApp, syncWebThenHeadless } from '../support/flows.ts';
import { endOfTestViolations } from '../support/network.ts';
import { JoplinWebApp, NoteScreen } from '../support/pages/joplinWebApp.ts';
import type { PublishDialog } from '../support/pages/joplinWebApp.ts';
import { publishTest as test, expect } from '../support/publicFront.ts';
import { shareIdFromLink } from '../support/shareLink.ts';
import { longSpecTimeoutMs } from '../support/timeouts.ts';
import { serverNote, serverShares } from './support.ts';

const encryptionWarning = 'Note: When a note is shared, it will no longer be encrypted on the server.';
// FLAKE-3 (docs/test-plans/FLAKE-3.md): the dialog shows the link once its own sync is done, but the shared copy of the note can reach
// the server one sync later (upstream's Synchronizer reschedules itself when outgoing changes remain; run 48091168714 x64: about 1.3 s).
// Step 5 therefore waits for the server's copy, bounded well below upstream's 5-minute recurrent sync, so a copy that never comes fails.
const sharedCopyTimeoutMs = 60_000;

test.describe('M2-S8 published-note links', () => {
	test.describe.configure({ timeout: longSpecTimeoutMs });
	test.use({ e2eeSeed: { notes: 2 } });

	test('M2-AC14-E01 a note published from the web UI gets a link on the app origin; following it leaves for the server\'s public URL, where the server renders the note', async ({ stack, e2eeAccount, headlessService, dataApi, appContexts, publicFront }) => {
		await requireUpstreamBundle(stack, 'M2-S8');
		if (!stack.webUrl) throw new Error('the stack has no web URL');
		const webOrigin = new URL(stack.webUrl).origin;
		const syncUrl = `${stack.webUrl}/joplin-server`;
		const [noteA] = e2eeAccount.notes ?? [];
		if (!noteA) throw new Error('the account has no seeded note');
		const ctx = await appContexts.open(stack.webUrl, 'm2s8', { ignoreHTTPSErrors: true });
		await ctx.context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: webOrigin });
		// The two cross-origin or share requests this test plants on purpose; everything else stays under the standing policy.
		ctx.network.allow(`${publicFront.origin}/`);
		ctx.network.allow(`${webOrigin}/joplin-server/shares/`);
		const app = new JoplinWebApp(ctx.page);
		const note = new NoteScreen(ctx.page);
		const marker = noteA.body;
		let link = '';
		let shareId = '';
		let linkShownAt = 0;

		await test.step('0. control: the server copy of note A is encrypted, shows no marker, and nothing is published', async () => {
			const before = await serverNote(stack, e2eeAccount, noteA.id);
			expect(before.status).toBe(200);
			expect(before.encryptionApplied, 'the seeded note is encrypted on the server').toBe('1');
			expect(before.isShared).toBe('0');
			expect(before.text, 'no marker in clear before publishing').not.toContain(marker);
			expect(await serverShares(stack, e2eeAccount), 'no share before publishing').toEqual([]);
		});

		await test.step('1. open the web app and unlock it', async () => {
			await openUnlockedWebApp(app, stack.webUrl as string, syncUrl, e2eeAccount);
		});

		let dialog: PublishDialog;
		await test.step('2. open note A and the Publish/unpublish dialog: heading and the E2EE warning', async () => {
			await app.openNote(noteA.title);
			await note.waitOpen();
			dialog = await note.openPublishDialog();
			await expect(dialog.heading()).toBeVisible();
			await expect(dialog.encryptionWarning(), 'the dialog warns that a published note is not encrypted').toHaveText(encryptionWarning);
		});

		await test.step('3. press "Copy Shareable Link": exactly one link, on the app origin, shape <origin>/joplin-server/shares/<id>', async () => {
			await dialog.copyShareableLink();
			const links = await dialog.links();
			expect(links, 'exactly one link').toHaveLength(1);
			link = links[0];
			shareId = shareIdFromLink(link, webOrigin);
			linkShownAt = Date.now();
		});

		await test.step('4. data: the server\'s share list has exactly one share, of type note, for note A, with the link\'s id', async () => {
			const shares = await serverShares(stack, e2eeAccount);
			expect(shares.map(s => ({ id: s.id, type: s.type, note_id: s.note_id }))).toEqual([{ id: shareId, type: 1, note_id: noteA.id }]);
		});

		await test.step('5. data: the server copy of note A is now stored unencrypted with the marker in clear (upstream\'s trade-off)', async () => {
			// One read must show all three at once: shared, not encrypted, the marker in clear. Waited for, never read once (FLAKE-3).
			const session = await sessionFor(stack, e2eeAccount.email, e2eeAccount.password);
			let reads = 0;
			await expect.poll(async () => {
				reads += 1;
				const after = await serverNote(stack, e2eeAccount, noteA.id, session);
				return { status: after.status, isShared: after.isShared, encryptionApplied: after.encryptionApplied, markerInClear: after.text.includes(marker) };
			}, { message: `the server copy of note A shared, unencrypted, with the marker in clear within ${sharedCopyTimeoutMs / 1000} s of the link`, timeout: sharedCopyTimeoutMs, intervals: [500] })
				.toEqual({ status: 200, isShared: '1', encryptionApplied: '0', markerInClear: true });
			test.info().annotations.push({ type: 'shared-copy', description: `on the server ${Date.now() - linkShownAt} ms after the link was read, at read ${reads}` });
		});

		await test.step('6. data: one headless sync, then the headless Data API has note A shared with its body unchanged', async () => {
			await syncHeadlessOnce(stack, headlessService);
			const got = ok(dataApi.get(`/notes/${noteA.id}?fields=id,is_shared,body`), 'GET note A');
			const picked = pick(got, ['id', 'is_shared', 'body']);
			expect({ id: picked.id, is_shared: picked.is_shared }).toEqual({ id: noteA.id, is_shared: 1 });
			expect(createHash('sha256').update(String(picked.body)).digest('hex')).toBe(createHash('sha256').update(noteA.body).digest('hex'));
		});

		await test.step('7. outside the browser: the link is a 302 to the server\'s public URL, and its body holds neither the marker nor the title', async () => {
			const res = await ctx.context.request.get(link, { maxRedirects: 0 });
			expect(res.status()).toBe(302);
			expect(res.headers().location).toBe(`${publicFront.origin}/shares/${shareId}`);
			const text = await res.text();
			expect(text).not.toContain(marker);
			expect(text).not.toContain(noteA.title);
		});

		await test.step('8. inside the browser: the link button opens a page that ends on the server\'s public URL, where the server renders note A', async () => {
			const seen: { url: string; status: number; sw: boolean; type: string }[] = [];
			const onResponse = (r: Response): void => {
				const url = r.url().replace(/\?.*$/, '');
				if (url.startsWith(`${webOrigin}/joplin-server/shares/`) || url.startsWith(`${publicFront.origin}/`)) {
					seen.push({ url, status: r.status(), sw: r.fromServiceWorker(), type: r.request().resourceType() });
				}
			};
			ctx.context.on('response', onResponse);
			const page = await dialog.followLink(link);
			const target = `${publicFront.origin}/shares/${shareId}`;
			await page.waitForURL(target);
			await expect(page.getByText(marker).first(), 'the server renders note A\'s body').toBeVisible();
			await expect(page.getByText(noteA.title).first(), 'and its title').toBeVisible();
			ctx.context.off('response', onResponse);
			expect(await page.evaluate(() => (globalThis as unknown as { location: { origin: string } }).location.origin), 'the page is not on the app origin').toBe(publicFront.origin);
			const finalDoc = seen.filter(e => e.url === target && e.type === 'document');
			expect(finalDoc.map(e => e.status), 'the server\'s page came with 200').toContain(200);
			const onApp = seen.filter(e => e.url.startsWith(webOrigin));
			expect(onApp.filter(e => e.status === 200), 'no 200 on the app origin for the share path').toEqual([]);
			test.info().annotations.push({ type: 'share-hop', description: onApp.length === 0 ? 'the app-origin hop produced no response event (opaque redirect served by the worker)' : onApp.map(e => `${e.status} ${e.sw ? 'service worker' : 'network'}`).join('; ') });
			expect(publicFront.hits().filter(h => h.method === 'GET' && h.path === `/shares/${shareId}`).map(h => h.status), 'the front served the share once, with 200').toContain(200);
			await page.close();
		});

		await test.step('9. characterise the clipboard (upstream\'s Clipboard.setString on web); never fails the test', async () => {
			let clipboard: string;
			try {
				const text = await ctx.page.evaluate(() => (globalThis as unknown as { navigator: { clipboard: { readText: () => Promise<string> } } }).navigator.clipboard.readText());
				clipboard = text === link ? 'same link' : text === '' ? 'empty' : 'other text';
			} catch (error) {
				clipboard = `unreadable (${(error as Error).name})`;
			}
			test.info().annotations.push({ type: 'clipboard', description: clipboard });
		});

		await test.step('10. the network policy over the whole test', async () => {
			expect(endOfTestViolations(ctx.network.entries(), webOrigin, ctx.network.allowed()), 'network policy over the whole test').toEqual([]);
		});
	});

	test('M2-AC14-E02 NEG: the same flow without pressing "Copy Shareable Link" publishes nothing; a made-up share id on the app origin is the same redirect to the server\'s own 404', async ({ stack, e2eeAccount, headlessService, dataApi, appContexts, publicFront }) => {
		await requireUpstreamBundle(stack, 'M2-S8');
		if (!stack.webUrl) throw new Error('the stack has no web URL');
		const webOrigin = new URL(stack.webUrl).origin;
		const syncUrl = `${stack.webUrl}/joplin-server`;
		const [noteA, noteB] = e2eeAccount.notes ?? [];
		if (!noteA || !noteB) throw new Error('the account has no two seeded notes');
		const ctx = await appContexts.open(stack.webUrl, 'm2s8', { ignoreHTTPSErrors: true });
		ctx.network.allow(`${publicFront.origin}/`);
		ctx.network.allow(`${webOrigin}/joplin-server/shares/`);
		const app = new JoplinWebApp(ctx.page);
		const note = new NoteScreen(ctx.page);

		await test.step('1. open the web app, unlock it, open note B and its Publish/unpublish dialog, then close the dialog (its Close button) without publishing', async () => {
			await openUnlockedWebApp(app, stack.webUrl as string, syncUrl, e2eeAccount);
			await app.openNote(noteB.title);
			await note.waitOpen();
			const dialog = await note.openPublishDialog();
			await expect(dialog.heading()).toBeVisible();
			await expect(dialog.encryptionWarning()).toHaveText(encryptionWarning);
			await dialog.close();
			// the properties side menu behind the dialog stays open; the web sync starts from the note list (syncWebOnce)
			await note.closePropertiesMenu();
			await app.backToList();
		});

		await test.step('2. one web sync and one headless sync', async () => {
			await syncWebThenHeadless(app, ctx.network, stack, headlessService);
		});

		await test.step('3. data: no share on the server; note B is still encrypted and shows no marker; the headless Data API has neither note shared', async () => {
			expect(await serverShares(stack, e2eeAccount), 'no share on the server').toEqual([]);
			for (const n of [noteA, noteB]) {
				const stored = await serverNote(stack, e2eeAccount, n.id);
				expect({ id: n.id, encryptionApplied: stored.encryptionApplied, isShared: stored.isShared }).toEqual({ id: n.id, encryptionApplied: '1', isShared: '0' });
				expect(stored.text, 'no marker in clear').not.toContain(n.body);
			}
			for (const n of [noteA, noteB]) {
				expect(pick(ok(dataApi.get(`/notes/${n.id}?fields=id,is_shared`), `GET note ${n.title}`), ['id', 'is_shared'])).toEqual({ id: n.id, is_shared: 0 });
			}
		});

		await test.step('4. a made-up share id: outside the browser the same 302; inside the browser the server\'s own 404, with no content of either note', async () => {
			const madeUp = randomBytes(24).toString('base64').replace(/[^A-Za-z0-9]/g, '').padEnd(32, 'x').slice(0, 32);
			const link = `${webOrigin}/joplin-server/shares/${madeUp}`;
			const res = await ctx.context.request.get(link, { maxRedirects: 0 });
			expect(res.status()).toBe(302);
			expect(res.headers().location).toBe(`${publicFront.origin}/shares/${madeUp}`);
			const page = await ctx.context.newPage();
			const response = await page.goto(link);
			expect(page.url(), 'the page ends on the server\'s public URL').toBe(`${publicFront.origin}/shares/${madeUp}`);
			expect(response?.status(), 'the server\'s own answer for a share it does not have').toBe(404);
			const text = await page.locator('body').innerText();
			for (const n of [noteA, noteB]) {
				expect(text).not.toContain(n.body);
				expect(text).not.toContain(n.title);
			}
			expect(publicFront.hits().filter(h => h.path === `/shares/${madeUp}`).map(h => h.status), 'the front forwarded it and the server said 404').toEqual([404]);
			await page.close();
		});

		await test.step('5. the network policy over the whole test', async () => {
			expect(endOfTestViolations(ctx.network.entries(), webOrigin, ctx.network.allowed()), 'network policy over the whole test').toEqual([]);
		});
	});
});
