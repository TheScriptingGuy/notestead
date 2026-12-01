// Shared steps of the M2-S7 specs (docs/test-plans/M2-S7.md D1 to D4; Finding F1). One function per load reading (`expectLoad`) and the
// two flows the four M2-AC17 tests run (`runWorkerFlow`: service worker allowed, loads U, W and C; `runBlockedFlow`: no service worker,
// load B). The expected values are the constant table below, copied from F1's table with its row letters: a reviewer compares them
// line by line. Never edited to make a reading pass: a reading that differs from F1 is a finding for the planner.
import { createHash, randomBytes } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { test } from '@playwright/test';
import { serverItemContent } from '../../stack/stack.ts';
import type { Account, HeadlessService, StackState } from '../../stack/stack.ts';
import { requireUpstreamBundle } from '../support/bundle.ts';
import { notesTitled, ok } from '../support/dataApi.ts';
import { expect } from '../support/fixtures.ts';
import type { AppContext, AppContexts, DataApi, ExtraWebs } from '../support/fixtures.ts';
import { openUnlockedWebApp, syncWebThenHeadless } from '../support/flows.ts';
import { expectStoredLocally, localDatabaseFiles } from '../support/localProfile.ts';
import { endOfTestViolations } from '../support/network.ts';
import { appStartTimeoutMs, JoplinWebApp, NoteScreen } from '../support/pages/joplinWebApp.ts';
import { probeVariants } from '../support/coepProbe.ts';
import type { CoepProbe, ProbeVariant } from '../support/coepProbe.ts';
import { documentPolicies, effectiveDocumentPolicy, reloadWarm, restartWorkerCold, watchDocuments } from '../support/swPhase.ts';
import { swController } from '../support/swState.ts';
import type { Page } from '@playwright/test';

export type Load = 'U' | 'B' | 'W' | 'C';
export type Mode = 'credentialless' | 'require-corp';
type Outcome = 'renders' | 'blocked';

interface Expected {
	// the document's Cross-Origin-Embedder-Policy and Cross-Origin-Resource-Policy as the page received them
	coep: Mode;
	corp: string | null;
	// the document came from upstream's service worker
	fromServiceWorker: boolean;
	// what the note viewer shows of the three probe images
	images: Record<ProbeVariant, Outcome>;
}

const renders = { nocorp: 'renders', 'corp-cross': 'renders', 'corp-same': 'blocked' } as const;
const noCorpBlocked = { nocorp: 'blocked', 'corp-cross': 'renders', 'corp-same': 'blocked' } as const;

// F1's table (docs/test-plans/M2-S7.md), row by row. Rows U and B carry the configured COEP; C and W are upstream's service worker.
export const expectedLoad: Record<Load, Record<Mode, Expected>> = {
	// U: first load, not controlled by a worker
	U: {
		credentialless: { coep: 'credentialless', corp: null, fromServiceWorker: false, images: renders },
		'require-corp': { coep: 'require-corp', corp: null, fromServiceWorker: false, images: noCorpBlocked },
	},
	// C: controlled, served by a worker that has just started: require-corp and CORP cross-origin, in both modes
	C: {
		credentialless: { coep: 'require-corp', corp: 'cross-origin', fromServiceWorker: true, images: noCorpBlocked },
		'require-corp': { coep: 'require-corp', corp: 'cross-origin', fromServiceWorker: true, images: noCorpBlocked },
	},
	// W: controlled, served by a worker that already received the page's coepCredentialless message: credentialless, in both modes
	W: {
		credentialless: { coep: 'credentialless', corp: null, fromServiceWorker: true, images: renders },
		'require-corp': { coep: 'credentialless', corp: null, fromServiceWorker: true, images: renders },
	},
	// B: no worker at all (serviceWorkers: 'block'): the configured value, as U
	B: {
		credentialless: { coep: 'credentialless', corp: null, fromServiceWorker: false, images: renders },
		'require-corp': { coep: 'require-corp', corp: null, fromServiceWorker: false, images: noCorpBlocked },
	},
};

export interface RunInfo {
	// the probe token of this test (its images live under /<token>/)
	token: string;
	note: NoteScreen;
	// epoch ms before the load started: an image request counts as "during that load" when it reached the server after this
	since: number;
	// names the attachment: coep-<label>.json
	label: string;
	// false for load U: the page reloads itself at once, so only the document's headers are read (plan §AC table, M2-AC17-01)
	behaviour?: boolean;
}

export interface LoadReading {
	load: Load;
	coep: Mode;
	document: { url: string; coep: string | null; corp: string | null; coop: string | null; fromServiceWorker: boolean };
	controlled: boolean;
	crossOriginIsolated?: boolean;
	images?: { variant: string; complete: boolean; naturalWidth: number; naturalHeight: number; hits: number; secFetchModes: (string | null)[] }[];
}

// Written into the test's output dir and attached by path, so the evidence is a file under test-results/ on success too.
const attach = async (name: string, value: unknown): Promise<void> => {
	const path = test.info().outputPath(name);
	writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);
	await test.info().attach(name, { path, contentType: 'application/json' });
};

// One load reading, in the order of plan D1: the document as the page received it, whether a worker controls the page,
// crossOriginIsolated, then what the viewer shows. The header alone is never the evidence, and the image alone cannot tell C from a
// broken probe. The reading is attached as coep-<label>.json whether it passes or not.
export const expectLoad = async (page: Page, probe: CoepProbe, spec: { load: Load; coep: Mode }, run: RunInfo): Promise<LoadReading> => {
	const want = expectedLoad[spec.load][spec.coep];
	const policies = await documentPolicies(page);
	const first = policies.length > 0 ? policies[0] : undefined;
	const doc = spec.load === 'U' ? first : await effectiveDocumentPolicy(page);
	if (!doc) throw new Error(`load ${spec.load}: no main-frame document response was recorded (watchDocuments before the first goto)`);
	const reading: LoadReading = {
		load: spec.load,
		coep: spec.coep,
		document: { url: doc.url, coep: doc.coep, corp: doc.corp, coop: doc.coop, fromServiceWorker: doc.fromServiceWorker },
		controlled: false,
	};
	try {
		expect({ fromServiceWorker: doc.fromServiceWorker, coep: doc.coep, corp: doc.corp }, `load ${spec.load} (${spec.coep}): the document's COEP and CORP as the page received them`)
			.toEqual({ fromServiceWorker: want.fromServiceWorker, coep: want.coep, corp: want.corp });
		if (run.behaviour === false) return reading;
		const controller = await swController(page);
		reading.controlled = controller !== null;
		expect(reading.controlled, `load ${spec.load}: ${spec.load === 'B' ? 'no service worker controls the page (serviceWorkers: block works)' : 'upstream\'s service worker controls the page'}`).toBe(spec.load !== 'B');
		reading.crossOriginIsolated = await page.evaluate(() => (globalThis as unknown as { crossOriginIsolated: boolean }).crossOriginIsolated);
		expect(reading.crossOriginIsolated, `load ${spec.load} (${spec.coep}): crossOriginIsolated`).toBe(true);

		const prefix = `${probe.origin}/${run.token}/`;
		await run.note.waitImagesSettled(prefix);
		const found = await run.note.viewerExternalImages(prefix);
		const images = probeVariants.map(variant => {
			const hits = probe.hits(run.token).filter(h => h.variant === variant && h.at >= run.since);
			const img = found.filter(i => i.variant === variant);
			expect(img, `load ${spec.load}: exactly one ${variant} image in the note viewer`).toHaveLength(1);
			return { variant, complete: img[0].complete, naturalWidth: img[0].naturalWidth, naturalHeight: img[0].naturalHeight, hits: hits.length, secFetchModes: hits.map(h => h.secFetchMode) };
		});
		reading.images = images;
		// A harness failure first: an image whose request never reached the probe server says nothing about COEP (the CSP, the host
		// map or the certificate stopped it), whether the page shows it or not.
		for (const img of images) {
			expect(img.hits, `HARNESS: the ${img.variant} request never reached the probe server during load ${spec.load}: the page's CSP, the host map or the certificate stopped it, not COEP`).toBeGreaterThan(0);
		}
		for (const img of images) {
			const outcome = want.images[img.variant as ProbeVariant];
			if (outcome === 'renders') {
				expect({ complete: img.complete, naturalWidth: img.naturalWidth, naturalHeight: img.naturalHeight }, `load ${spec.load} (${spec.coep}): the ${img.variant} image renders`).toEqual({ complete: true, naturalWidth: 7, naturalHeight: 5 });
			} else {
				expect({ complete: img.complete, naturalWidth: img.naturalWidth }, `load ${spec.load} (${spec.coep}): the ${img.variant} image is blocked (its request reached the server)`).toEqual({ complete: true, naturalWidth: 0 });
			}
		}
		return reading;
	} finally {
		await attach(`coep-${run.label}.json`, reading);
	}
};

export interface CoepFixtures {
	stack: StackState;
	account: Account;
	service: HeadlessService;
	dataApi: DataApi;
	extraWebs: ExtraWebs;
	appContexts: AppContexts;
	probe: CoepProbe;
}

const sha256 = (text: string): string => createHash('sha256').update(text, 'utf8').digest('hex');

// After a load: the app is up, and the probe note is open in the viewer (the app may come back on the list or on the note).
const showNote = async (app: JoplinWebApp, note: NoteScreen, folder: string, title: string): Promise<void> => {
	await expect(app.sidebarButton().or(note.titleField()), 'the app started').toBeVisible({ timeout: appStartTimeoutMs });
	if (!(await note.titleField().isVisible())) {
		await app.openFolder(folder);
		await app.openNote(title);
	}
	await note.waitOpen();
};

interface Prepared {
	app: JoplinWebApp;
	note: NoteScreen;
	ctx: AppContext;
	origin: string;
	title: string;
	token: string;
	run: string;
	folder: string;
	body: string;
}

// Login, E2EE unlock (the seeded note is listed: the download half of the sync), the OPFS-backed database, the probe note typed like a
// user, one web sync and one headless sync, and the data-level checks of plan D4: the body arrived byte for byte, no conflict copy,
// encrypted on the server with nothing of the run in clear.
const loginAndSync = async (fx: CoepFixtures, ctx: AppContext, origin: string, label: string): Promise<Prepared> => {
	const app = new JoplinWebApp(ctx.page);
	const note = new NoteScreen(ctx.page);
	const run = randomBytes(4).toString('hex');
	const token = fx.probe.newToken();
	const title = `Notestead COEP ${label} ${run}`;
	const body = [`COEP probe ${run}`, ...probeVariants.map(variant => `![${variant}](${fx.probe.imageUrl(token, variant)})`)].join('\n');
	const folder = fx.account.folder;
	if (!folder) throw new Error('the account has no seeded folder');

	await test.step('login and E2EE unlock: the seeded note is listed (download sync)', async () => {
		await openUnlockedWebApp(app, origin, `${origin}/joplin-server`, fx.account);
	});
	await test.step('the OPFS-backed database is open', async () => {
		const files = await localDatabaseFiles(ctx);
		expect(files.map(f => f.path), 'the production database file in OPFS').toContain('/joplin.sqlite.sqlite3');
	});
	await test.step('the probe note, typed like a user', async () => {
		await app.openFolder(folder);
		await app.newNote();
		await note.typeTitle(title);
		await note.typeBody(body);
		await app.backToList();
		await expect(app.noteInList(title)).toBeVisible();
		await expectStoredLocally(ctx, run, 'the probe note\'s run tag');
	});
	await test.step('one web sync, one headless sync: the note arrives intact and encrypted (upload)', async () => {
		await syncWebThenHeadless(app, ctx.network, fx.stack, fx.service);
		await expect.poll(() => notesTitled(fx.dataApi, title).map(n => n.id), { timeout: 60_000, intervals: [1_000] }).toHaveLength(1);
		const id = String(notesTitled(fx.dataApi, title)[0].id);
		const stored = ok(fx.dataApi.get(`/notes/${id}?fields=id,body,is_conflict`), `GET /notes/${id}`);
		expect({ conflict: stored.is_conflict, bodyLength: String(stored.body).length, bodySha256: sha256(String(stored.body)) }, 'the body the headless Data API holds is the typed body, and no conflict copy')
			.toEqual({ conflict: 0, bodyLength: Buffer.byteLength(body, 'utf8'), bodySha256: sha256(body) });
		const onServer = await serverItemContent(fx.stack, fx.account, `${id}.md`);
		expect(onServer.status, 'GET the note from the server').toBe(200);
		expect(onServer.text, 'the web app uploaded the note encrypted').toMatch(/^encryption_applied: 1$/m);
		expect(onServer.text.includes(run) || onServer.text.includes('probe.notestead.test'), 'nothing of the run in clear on the server').toBe(false);
	});
	return { app, note, ctx, origin, title, token, run, folder, body };
};

const policyOk = (ctx: AppContext, origin: string): void => {
	expect(endOfTestViolations(ctx.network.entries(), origin, ctx.network.allowed()), 'network policy over the whole test: only the probe origin (allowed) and the connectivity check leave the app origin').toEqual([]);
};

// M2-AC17-01 and -02: a service worker is allowed. Loads U (the first document), W (a reload while the worker runs) and C (a reload after the
// worker was stopped), each read per plan D1. U's behaviour is not read (the page reloads itself at once); the sync and data checks
// run on the page after login.
export const runWorkerFlow = async (fx: CoepFixtures, mode: Mode): Promise<void> => {
	await requireUpstreamBundle(fx.stack, 'M2-S7');
	// credentialless is the image's own default (D8): that test starts its `web` without a COEP variable.
	const web = await fx.extraWebs.start(mode === 'require-corp' ? { role: 'web-extra', coep: 'require-corp' } : { role: 'web-extra' });
	const ctx = await fx.appContexts.open(web.url, `coep-${mode}`, { ignoreHTTPSErrors: true });
	watchDocuments(ctx.context);
	ctx.network.allow(`${fx.probe.origin}/`);
	const origin = new URL(web.url).origin;
	const placeholder = { token: '', note: new NoteScreen(ctx.page), since: Date.now(), label: 'U', behaviour: false };

	await test.step('load U: the first document response, before the worker controls the page', async () => {
		await ctx.page.goto(web.url);
		await expectLoad(ctx.page, fx.probe, { load: 'U', coep: mode }, placeholder);
		await expect.poll(() => swController(ctx.page), { message: 'upstream\'s service worker takes control (the page reloads itself)', timeout: 120_000, intervals: [500] }).not.toBeNull();
	});
	const p = await loginAndSync(fx, ctx, origin, mode);

	await test.step('load W: a reload while the worker runs', async () => {
		const since = Date.now();
		const pre = await reloadWarm(ctx.page);
		// RU-4: the first reload's document, evidence only (how often a single reload after the login meets a stopped worker); not asserted
		await attach('coep-W-pre.json', pre);
		await showNote(p.app, p.note, p.folder, p.title);
		await expectLoad(ctx.page, fx.probe, { load: 'W', coep: mode }, { token: p.token, note: p.note, since, label: 'W' });
		await expectStoredLocally(ctx, p.run, 'the probe note after load W (the OPFS-backed database opens)');
	});
	await test.step('load C: a reload after the worker was stopped', async () => {
		const since = Date.now();
		const phase = await restartWorkerCold(ctx.page);
		await attach('coep-worker-phase.json', phase);
		expect(phase.beforeReload.length > 0 && phase.beforeReload.every(s => s === 'stopped'), 'the worker was stopped before the reload (CDP runningStatus)').toBe(true);
		await showNote(p.app, p.note, p.folder, p.title);
		await expectLoad(ctx.page, fx.probe, { load: 'C', coep: mode }, { token: p.token, note: p.note, since, label: 'C' });
		await expectStoredLocally(ctx, p.run, 'the probe note after load C (the OPFS-backed database opens)');
	});
	policyOk(ctx, origin);
};

// M2-AC17-03 and -04: no service worker at all (serviceWorkers: 'block'), so the server's COEP alone decides (load B), also after a reload.
export const runBlockedFlow = async (fx: CoepFixtures, mode: Mode): Promise<void> => {
	await requireUpstreamBundle(fx.stack, 'M2-S7');
	const web = await fx.extraWebs.start(mode === 'require-corp' ? { role: 'web-extra', coep: 'require-corp' } : { role: 'web-extra' });
	const ctx = await fx.appContexts.open(web.url, `coep-${mode}-noworker`, { ignoreHTTPSErrors: true, serviceWorkers: 'block' });
	watchDocuments(ctx.context);
	ctx.network.allow(`${fx.probe.origin}/`);
	const origin = new URL(web.url).origin;

	await test.step('load B: the first document response, no worker', async () => {
		await ctx.page.goto(web.url);
		expect(await swController(ctx.page), 'no service worker controls the page').toBeNull();
		await expectLoad(ctx.page, fx.probe, { load: 'B', coep: mode }, { token: '', note: new NoteScreen(ctx.page), since: Date.now(), label: 'B-first', behaviour: false });
	});
	const p = await loginAndSync(fx, ctx, origin, `${mode} no worker`);

	await test.step('load B, the note open', async () => {
		const since = Date.now();
		await p.app.openNote(p.title);
		await p.note.waitOpen();
		await expectLoad(ctx.page, fx.probe, { load: 'B', coep: mode }, { token: p.token, note: p.note, since, label: 'B' });
	});
	await test.step('load B again, after a reload (still no worker)', async () => {
		const since = Date.now();
		await ctx.page.reload();
		await showNote(p.app, p.note, p.folder, p.title);
		await expectLoad(ctx.page, fx.probe, { load: 'B', coep: mode }, { token: p.token, note: p.note, since, label: 'B-reload' });
		await expectStoredLocally(ctx, p.run, 'the probe note after the reload (the OPFS-backed database opens)');
	});
	policyOk(ctx, origin);
};
