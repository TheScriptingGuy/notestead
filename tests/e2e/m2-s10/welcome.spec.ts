// M2-AC20 (docs/backlog/M2.md §M2-S10; docs/test-plans/M2-S10.md): the first login of a fresh web profile to an account that already has data adds
// one or more copies of upstream's welcome notebook, each complete and encrypted on the server, and nothing else (limitation L14).
//   E01  the first login, read on both sides: the REST Data API (copies, S0 intact) and the server (every new name belongs to a copy,
//        encrypted), plus the app's side menu
//   E02  NEG: a second start of the same profile adds nothing
//   E03  the deploy guide's removal steps work in the UI: Delete each "Welcome!" notebook, then Empty trash; the data follow
// Needs the real upstream bundle in the web image: NOTESTEAD_WEB_ARTIFACT=<CI artifact dir> (or NOTESTEAD_WEB_IMAGE).
import { serverItemContent, serverItemDigest, serverItemNames, syncHeadlessOnce } from '../../stack/stack.ts';
import type { Account } from '../../stack/stack.ts';
import { waitFor } from '../../support/poll.ts';
import { requireUpstreamBundle } from '../support/bundle.ts';
import { expect, test } from '../support/fixtures.ts';
import type { AppContext, DataApi } from '../support/fixtures.ts';
import { configureJoplinServerSync, firstSyncTimeoutMs, syncWebOnce, unlockE2ee } from '../support/flows.ts';
import { connectionCheckUrl, endOfTestViolations } from '../support/network.ts';
import { JoplinWebApp, appStartTimeoutMs } from '../support/pages/joplinWebApp.ts';
import { compareSnapshots, restSnapshot, snapshotProblems } from '../support/snapshot.ts';
import type { Snapshot } from '../support/snapshot.ts';
import { longSpecTimeoutMs } from '../support/timeouts.ts';
import { consoleMarkerLines, encryptedItemProblems, restInventory, serverAdditions, startsIn, welcomeAtPin, welcomeCopies } from '../support/welcome.ts';
import type { Copy, Inventory } from '../support/welcome.ts';

interface Fx { stack: Parameters<typeof serverItemNames>[0]; e2eeAccount: Account; headlessService: Parameters<typeof syncHeadlessOnce>[1]; dataApi: DataApi; appContexts: { open: (url: string, label: string) => Promise<AppContext> } }

interface InfoJson { version?: unknown; e2ee?: { value?: unknown }; activeMasterKeyId?: { value?: unknown }; masterKeys?: { id?: unknown }[] }

const withoutLocks = (names: string[]): string[] => names.filter(n => !n.startsWith('locks/'));
const pinTitles = [welcomeAtPin.folderTitle, ...welcomeAtPin.noteTitles];

// What the account holds before the web app is ever opened.
interface Baseline { s0: Inventory; snap0: Snapshot; n0: string[]; info0: InfoJson }

const baseline = async (fx: Fx): Promise<Baseline> => {
	const info = await serverItemContent(fx.stack, fx.e2eeAccount, 'info.json');
	expect(info.status, 'GET info.json from the server').toBe(200);
	return { s0: restInventory(fx.dataApi), snap0: restSnapshot(fx.dataApi), n0: withoutLocks(await serverItemNames(fx.stack, fx.e2eeAccount)), info0: JSON.parse(info.text) as InfoJson };
};

// Every added item has been decrypted by the headless service (a still encrypted item is listed under a placeholder title).
const awaitDecrypted = async (dataApi: DataApi, s0: Inventory): Promise<Inventory> => waitFor('no added item left encrypted in the headless profile', async () => {
	const inv = restInventory(dataApi, s0);
	const had = new Set([...s0.notes, ...s0.folders, ...s0.resources].map(i => i.id));
	return [...inv.notes, ...inv.folders, ...inv.resources].some(i => !had.has(i.id) && i.encryption_applied === 1) ? undefined : inv;
}, { timeoutMs: 180_000, intervalMs: 2_000 });

const expectControl = (fx: Fx, b: Baseline): void => {
	const seedNotes = fx.e2eeAccount.notes ?? [];
	expect(b.s0.folders.map(f => f.title), 'the account has the seed notebook').toContain(fx.e2eeAccount.folder);
	expect(seedNotes.length, 'the seed has 2 notes').toBe(2);
	for (const n of seedNotes) {
		expect(b.s0.notes.map(x => x.id), `seed note ${n.id} is in the account`).toContain(n.id);
		expect(b.n0, `the server holds seed note ${n.id}`).toContain(`${n.id}.md`);
	}
	expect(b.s0.folders.filter(f => f.title === welcomeAtPin.folderTitle), 'the account has no "Welcome!" notebook before the web app opens').toEqual([]);
};

// The first login as the guide has it: open, set up the sync, the decryption banner (D5: nothing on the server yet), the master password,
// one web sync, one headless sync, decryption. Returns the context and the copies found.
const firstLogin = async (fx: Fx, b: Baseline, label: string): Promise<{ ctx: AppContext; app: JoplinWebApp; inv: Inventory; copies: Copy[]; others: string[] }> => {
	const web = fx.stack.webUrl;
	if (!web) throw new Error('the stack has no web URL');
	const ctx = await fx.appContexts.open(web, label);
	const app = new JoplinWebApp(ctx.page);
	const first = fx.e2eeAccount.notes?.[0];
	if (!first) throw new Error('the account has no seeded note');
	await test.step('open the web app and configure the sync; the decryption banner shows', async () => {
		await configureJoplinServerSync(app, web, `${web}/joplin-server`, fx.e2eeAccount);
		await expect(app.decryptionBanner(), 'the web app synced and asks for the master password').toBeVisible({ timeout: firstSyncTimeoutMs });
	});
	await test.step('D5: nothing reached the server before the master password', async () => {
		expect(withoutLocks(await serverItemNames(fx.stack, fx.e2eeAccount)), 'nothing reached the server before the master password').toEqual(b.n0);
	});
	await test.step('unlock, one web sync to completion, one headless sync, decryption', async () => {
		await unlockE2ee(app, fx.e2eeAccount);
		await expect.poll(() => app.noteInList(first.title).isVisible(), { timeout: 3 * 60_000, intervals: [1_000] }).toBe(true);
		await syncWebOnce(app, ctx.network);
		await syncHeadlessOnce(fx.stack, fx.headlessService);
	});
	const inv = await awaitDecrypted(fx.dataApi, b.s0);
	const { copies, others } = welcomeCopies(b.s0, inv, welcomeAtPin);
	return { ctx, app, inv, copies, others };
};

const names = (copies: Copy[]): string[] => copies.flatMap(c => [`${c.folderId}.md`, ...c.noteIds.map(n => `${n}.md`), ...c.resourceIds.map(r => `${r}.md`), ...c.resourceIds.map(r => `.resource/${r}`)]).sort();

const networkClean = (ctx: AppContext, webUrl: string): void => {
	expect(endOfTestViolations(ctx.network.entries(), new URL(webUrl).origin, [connectionCheckUrl]), 'network policy over the whole test').toEqual([]);
};

const describeStarts = (ctx: AppContext): string => {
	const starts = startsIn(ctx.console);
	return `${starts.length} starts; welcome per start [${starts.map(s => s.welcome).join(', ')}]; reloads [${starts.map(s => s.reloads.map(r => r.kind).join('+') || '-').join(', ')}]`;
};

test.describe('M2-S10 first-login welcome notebooks', () => {
	test.describe.configure({ timeout: longSpecTimeoutMs });
	test.use({ e2eeSeed: { notes: 2 } });

	test('M2-AC20-E01 the first login adds one or more complete copies of upstream\'s welcome notebook, each encrypted on the server, and nothing else', async ({ stack, e2eeAccount, headlessService, dataApi, appContexts }) => {
		await requireUpstreamBundle(stack, 'M2-S10');
		const fx: Fx = { stack, e2eeAccount, headlessService, dataApi, appContexts };
		let b!: Baseline;
		await test.step('0. control: the account has its seed and no "Welcome!" notebook, on the server and through the headless API', async () => {
			b = await baseline(fx);
			expectControl(fx, b);
		});
		const { ctx, app, inv, copies, others } = await firstLogin(fx, b, 'm2s10e01');

		await test.step('1. REST: at least one copy (an upstream change is noticed here: L14, U12)', async () => {
			expect(copies.length, 'at least one welcome copy was added: if upstream no longer adds the notebook, L14 and U12 of docs/architecture/ARCHITECTURE.md are stale').toBeGreaterThanOrEqual(1);
		});
		await test.step('2. REST: every copy is complete (the pin of welcomeAtPin; after an upstream bump see the ADR-0005 bump checklist)', async () => {
			expect(copies.filter(c => !c.complete).map(c => `${c.folderId}: ${c.problems.join('; ')}`), 'the copies that are not complete').toEqual([]);
		});
		await test.step('3. REST: nothing else was added, and the seed is intact', async () => {
			expect(others, 'items added that belong to no welcome copy').toEqual([]);
			const added = new Set(copies.flatMap(c => [c.folderId, ...c.noteIds]));
			const diff = compareSnapshots(b.snap0, restSnapshot(dataApi));
			expect(snapshotProblems(diff, { added: a => added.has(a.id) }), 'the snapshot of the account against its state before the web app opened').toEqual([]);
		});

		const n1 = withoutLocks(await serverItemNames(stack, e2eeAccount));
		const added = serverAdditions(b.n0, n1, copies);
		await test.step('4. server: every new name belongs to a welcome copy, and each copy is whole on the server', async () => {
			expect(added.others, 'server names that are neither a welcome copy\'s nor locks/').toEqual([]);
			expect(added.copyNames, 'the copies\' folder, notes, resources and resource blobs, by id').toEqual(names(copies));
		});
		await test.step('5. server: every new item is encrypted, with no pinned title in clear; every resource blob is a JED01 blob', async () => {
			const problems: string[] = [];
			for (const name of added.copyNames) {
				if (name.startsWith('.resource/')) {
					const d = await serverItemDigest(stack, e2eeAccount, name, { headBytes: 5 });
					if (d.status !== 200 || d.head !== 'JED01') problems.push(`${name}: status ${d.status}, head ${d.head === 'JED01' ? 'JED01' : 'not JED01'}`);
				} else {
					const item = await serverItemContent(stack, e2eeAccount, name);
					if (item.status !== 200) problems.push(`${name}: HTTP ${item.status}`);
					else problems.push(...encryptedItemProblems(name, item.text, pinTitles));
				}
			}
			expect(problems, 'new server items that are not encrypted').toEqual([]);
		});
		await test.step('6. server: info.json keeps its master keys and active key, with E2EE still on', async () => {
			const info = JSON.parse((await serverItemContent(stack, e2eeAccount, 'info.json')).text) as InfoJson;
			expect(info.e2ee?.value, 'E2EE is still on').toBe(true);
			expect(info.activeMasterKeyId?.value, 'the active master key').toEqual(b.info0.activeMasterKeyId?.value);
			expect((info.masterKeys ?? []).map(k => k.id), 'the master keys').toEqual((b.info0.masterKeys ?? []).map(k => k.id));
		});
		await test.step('7. the app\'s starts: at least one, and no more copies than starts', async () => {
			const starts = startsIn(ctx.console);
			expect(starts.length, 'the console shows at least one "Starting application" line (an empty console would make the next check vacuous)').toBeGreaterThanOrEqual(1);
			expect(copies.length, 'copies against app starts').toBeLessThanOrEqual(starts.length);
		});
		await test.step('8. the side menu lists "Welcome!" once per copy', async () => {
			await app.openSidebar();
			await expect.poll(() => app.folderCount(welcomeAtPin.folderTitle), { timeout: 60_000, intervals: [500], message: 'the "Welcome!" notebooks in the side menu' }).toBe(copies.length);
			await app.closeSidebar();
			expect(inv.folders.filter(f => f.title === welcomeAtPin.folderTitle && f.deleted_time === 0).length, 'REST and the side menu agree').toBe(copies.length);
		});
		test.info().annotations.push({ type: 'welcome-copies', description: `${copies.length} copies; ${describeStarts(ctx)}` });
		test.info().annotations.push({ type: 'welcome-console-markers', description: consoleMarkerLines(ctx.console).join('\n') });
		await test.step('9. the network policy over the whole test', () => networkClean(ctx, stack.webUrl as string));
	});

	test('M2-AC20-E02 NEG: a second start of the same profile adds nothing', async ({ stack, e2eeAccount, headlessService, dataApi, appContexts }) => {
		await requireUpstreamBundle(stack, 'M2-S10');
		const fx: Fx = { stack, e2eeAccount, headlessService, dataApi, appContexts };
		const b = await baseline(fx);
		const { ctx, app, copies } = await firstLogin(fx, b, 'm2s10e02');
		let nBefore: string[] = [];
		let iBefore!: Inventory;
		let k = 0;
		await test.step('the state after the first login', async () => {
			expect(copies.length, 'the first login added a copy (E01 asserts it in full)').toBeGreaterThanOrEqual(1);
			nBefore = withoutLocks(await serverItemNames(stack, e2eeAccount));
			iBefore = restInventory(dataApi, b.s0);
			k = startsIn(ctx.console).length;
		});
		await test.step('reload the page: the app starts again on the same profile', async () => {
			await ctx.page.reload({ timeout: appStartTimeoutMs });
			await expect(app.sidebarButton(), 'the main screen is back').toBeVisible({ timeout: appStartTimeoutMs });
			await expect(app.syncWizard(), 'the first-start wizard is not shown again').toBeHidden();
			await expect.poll(() => startsIn(ctx.console).length, { timeout: 60_000, intervals: [500], message: 'one new start marker' }).toBe(k + 1);
		});
		await test.step('a web sync and a headless sync', async () => {
			await syncWebOnce(app, ctx.network);
			await syncHeadlessOnce(stack, headlessService);
		});
		await test.step('no further welcome copy: the server names and the REST inventory are unchanged', async () => {
			expect(withoutLocks(await serverItemNames(stack, e2eeAccount)), 'server names after the second start').toEqual(nBefore);
			expect(restInventory(dataApi, b.s0), 'the REST inventory after the second start').toEqual(iBefore);
			expect(welcomeCopies(b.s0, restInventory(dataApi, b.s0), welcomeAtPin).copies.length, 'welcome copies after the second start').toBe(copies.length);
		});
		const last = startsIn(ctx.console)[k];
		test.info().annotations.push({ type: 'welcome-second-start', description: `the new start's welcome outcome: ${last?.welcome ?? 'none'}; ${describeStarts(ctx)}` });
		test.info().annotations.push({ type: 'welcome-console-markers', description: consoleMarkerLines(ctx.console).join('\n') });
		await test.step('the network policy over the whole test', () => networkClean(ctx, stack.webUrl as string));
	});

	test('M2-AC20-E03 the deploy guide\'s steps remove the copies: Delete each "Welcome!" notebook, OK, then Empty trash', async ({ stack, e2eeAccount, headlessService, dataApi, appContexts }) => {
		await requireUpstreamBundle(stack, 'M2-S10');
		const fx: Fx = { stack, e2eeAccount, headlessService, dataApi, appContexts };
		const b = await baseline(fx);
		const { ctx, app, copies } = await firstLogin(fx, b, 'm2s10e03');
		expect(copies.length, 'the first login added a copy to delete (E01 asserts it in full)').toBeGreaterThanOrEqual(1);
		const copyIds = new Set(copies.flatMap(c => [c.folderId, ...c.noteIds]));
		const s0Intact = (): string[] => snapshotProblems(compareSnapshots(b.snap0, restSnapshot(dataApi)), { added: a => copyIds.has(a.id) });

		await test.step('each "Welcome!" notebook: right-click, Delete, OK; the count in the side menu falls by one each time', async () => {
			await app.openSidebar();
			let remaining = await app.folderCount(welcomeAtPin.folderTitle);
			expect(remaining, 'the side menu lists the copies').toBe(copies.length);
			while (remaining > 0) {
				await app.deleteNotebook(welcomeAtPin.folderTitle);
				const now = remaining - 1;
				await expect.poll(() => app.folderCount(welcomeAtPin.folderTitle), { timeout: 60_000, intervals: [500], message: 'one "Welcome!" notebook fewer in the side menu' }).toBe(now);
				remaining = now;
			}
			await app.closeSidebarIfOpen();
		});
		await test.step('web sync, headless sync: every copy item is in the trash (deleted_time > 0), and the seed is intact', async () => {
			await syncWebOnce(app, ctx.network);
			await syncHeadlessOnce(stack, headlessService);
			const inv = restInventory(dataApi);
			const trashed = [...inv.folders.filter(f => copies.some(c => c.folderId === f.id)), ...inv.notes.filter(n => copyIds.has(n.id))];
			expect(trashed.length, 'every copy folder and note is still known to the account').toBe(copyIds.size);
			expect(trashed.filter(i => i.deleted_time <= 0).map(i => i.id), 'copy items that are not in the trash').toEqual([]);
			expect(s0Intact(), 'the seed against its state before the web app opened').toEqual([]);
		});
		await test.step('the Trash: right-click, Empty trash, confirm', async () => {
			await app.openTrash();
			await app.openSidebar();
			await expect.poll(() => app.trashedFolderCount(welcomeAtPin.folderTitle), { timeout: 60_000, intervals: [500], message: 'the Trash lists the deleted "Welcome!" notebooks' }).toBe(copies.length);
			await app.emptyTrash();
			// The guide's step finishes in the UI before the sync (Finding 1): upstream's Empty trash returns before it has deleted the notebook
			// (the notes first, then the notebook); a sync pressed about a second after left the notebook on the server until the next sync
			// (diagnostic runs of 2026-12-07). Wait until the Trash, still open in the side menu, lists no notebook.
			await expect.poll(() => app.trashedFolderCount(welcomeAtPin.folderTitle), { timeout: 60_000, intervals: [250], message: 'after Empty trash the Trash lists no "Welcome!" notebook (upstream finishes the deletion after the dialog closes, Finding 1)' }).toBe(0);
			await app.closeSidebarIfOpen();
		});
		await test.step('web sync, headless sync: no welcome folder or note is left, in REST (with deleted) or on the server; the seed is intact', async () => {
			await syncWebOnce(app, ctx.network);
			await syncHeadlessOnce(stack, headlessService);
			const inv = restInventory(dataApi);
			expect([...inv.folders, ...inv.notes].filter(i => copyIds.has(i.id)).map(i => i.id), 'welcome items still known through REST with include_deleted=1').toEqual([]);
			const n = withoutLocks(await serverItemNames(stack, e2eeAccount));
			expect(n.filter(x => [...copyIds].some(id => x === `${id}.md`)), 'welcome items still on the server').toEqual([]);
			expect(s0Intact(), 'the seed against its state before the web app opened').toEqual([]);
			const resourceIds = new Set(copies.flatMap(c => c.resourceIds));
			const blobs = n.filter(x => x.startsWith('.resource/') && resourceIds.has(x.slice('.resource/'.length))).length;
			const metas = n.filter(x => x.endsWith('.md') && resourceIds.has(x.slice(0, -3))).length;
			test.info().annotations.push({ type: 'welcome-resources-after-empty', description: `of ${resourceIds.size} welcome resources, ${blobs} blobs and ${metas} resource items remain on the server; ${inv.resources.filter(r => resourceIds.has(r.id)).length} in the headless profile` });
		});
		await test.step('the network policy over the whole test', () => networkClean(ctx, stack.webUrl as string));
	});
});
