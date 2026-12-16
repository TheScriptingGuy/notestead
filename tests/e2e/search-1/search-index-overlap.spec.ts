// SEARCH-1 M2-AC37 (docs/test-plans/SEARCH-1.md D4 to D7, docs/backlog/M2.md §SEARCH-1): a characterisation, never gating, of the defect "a note
// that is downloaded and decrypted while a search-index run is in progress stays out of the FTS index until the next trigger" in the real web bundle.
// Tag @characterisation @pi-campaign @search-1: it runs only with NOTESTEAD_CHARACTERISATION_TESTS=1 and never with CI set (playwright.config.ts;
// docs/test-plans/CC-CHAR.md D3: no CI budget fits a campaign, so the nightly's characterisation step leaves it out), on the Pi, one variant per command:
//   NOTESTEAD_CHARACTERISATION_TESTS=1 corepack yarn playwright test tests/e2e/search-1/search-index-overlap.spec.ts --grep S1-37-HELD
// The titles start with the ID and a space so that --grep "S1-37-BULK " does not match S1-37-BULKCTL.
//
// One attempt (docs/test-plans/SEARCH-1-work-orders.md WO-4), all against real components:
//   1. wait for the web app's search index to be quiet (no run started for 30 s, none open, nothing due);
//   2. HELD, NEG, CAL: hold the target's content GET (holdRequest, D5), create the target through the headless Data API, one headless sync (the server
//      holds it encrypted); BULK, BULKCTL: no hold, the headless creates N notes in a fresh notebook and syncs;
//   3. the arming change in the web UI (a new notebook; its dispatch arms the index run 10 s later) and at once a press of Synchronise (the sync that
//      follows a change is upload-only, so the press is what downloads the target), then the release of the held download at a chosen offset (HELD),
//      or after the arming run has ended (NEG); BULK: one web sync press, no arming change;
//   4. quiescence, the target decrypted in REST and listed in the web note list;
//   5. the retype protocol of D4 in one search field: a field control, the stale check (clear and retype the attempt's word), and, only after a miss,
//      one unrelated web change, the run it arms, and one retype (the heal).
// The assertions are the controls only (data preconditions, the hold proof, the attempt count); the outcome of an attempt, its rate and its verdict are
// recorded in `attempts.json`, never asserted (the story: 0 of 20 is a valid result). Test-made bodies only (plain words, no file:/http(s): URL).
import { randomBytes } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { requireUpstreamBundle } from '../support/bundle.ts';
import { ok } from '../support/dataApi.ts';
import { expect, test } from '../support/fixtures.ts';
import type { DataApi, WebApp } from '../support/fixtures.ts';
import { openUnlockedWebApp, syncWebOnce } from '../support/flows.ts';
import { holdRequest } from '../support/holdRequest.ts';
import type { Hold } from '../support/holdRequest.ts';
import { decodedPathOf } from '../support/network.ts';
import type { NetworkRecorder } from '../support/network.ts';
import { JoplinWebApp } from '../support/pages/joplinWebApp.ts';
import { allItems } from '../support/restQueries.ts';
import { classifyAttempt } from '../support/searchAttempt.ts';
import type { AttemptClass, AttemptVariant } from '../support/searchAttempt.ts';
import { classifyTimeline, reduceConsole } from '../support/searchIndexTimeline.ts';
import type { Marker, Timeline } from '../support/searchIndexTimeline.ts';
import { clearLikeUser, typeLikeUser } from '../support/typeLikeUser.ts';
import { redactText } from '../../support/redact.ts';
import { waitFor } from '../../support/poll.ts';
import { mergeSecrets, registeredSecrets } from '../../support/secrets.ts';
import { secretsFor, serverItemContent, syncHeadlessOnce } from '../../stack/stack.ts';
import type { Account, HeadlessService, StackState } from '../../stack/stack.ts';

// ---- the plan of each test (the campaign grid of the plan overrides the defaults through the environment) --------------------------------------

const numbers = (name: string, fallback: number[]): number[] => {
	const raw = process.env[name];
	if (raw === undefined || raw.trim() === '') return fallback;
	const list = raw.split(',').map(s => Number(s.trim()));
	if (list.some(n => !Number.isFinite(n) || n <= 0)) throw new Error(`${name} must be a comma list of positive numbers (got ${JSON.stringify(raw)})`);
	return list;
};
const repeat = <T>(cells: T[], reps: number): T[] => Array.from({ length: reps }, () => cells).flat();

interface Cell { variant: AttemptVariant; label: string; offsetMs?: number; n?: number }

const heldCells = (offsetsS: number[], reps: number): Cell[] => repeat(offsetsS.map((s): Cell => ({ variant: 'held', label: `${s} s`, offsetMs: Math.round(s * 1000) })), reps);
const bulkCells = (ns: number[], reps: number): Cell[] => repeat(ns.map((n): Cell => ({ variant: 'bulk', label: `N=${n}`, n })), reps);

const CAL_OFFSETS_S = [8.0, 8.5, 9.0, 9.5, 10.0];
const CAL_BULK_N = [20, 40];
const PLANS: Record<'CAL' | 'HELD' | 'NEG' | 'BULK' | 'BULKCTL', Cell[]> = {
	CAL: [...heldCells(CAL_OFFSETS_S, 1), ...bulkCells(CAL_BULK_N, 1)],
	HELD: heldCells(numbers('S1_37_HELD_OFFSETS', CAL_OFFSETS_S), numbers('S1_37_HELD_REPS', [4])[0]),
	NEG: Array.from({ length: numbers('S1_37_NEG_ATTEMPTS', [20])[0] }, (): Cell => ({ variant: 'neg', label: 'after the arming run' })),
	BULK: bulkCells(numbers('S1_37_BULK_NS', CAL_BULK_N), numbers('S1_37_BULK_REPS', [4])[0]),
	BULKCTL: Array.from({ length: numbers('S1_37_BULKCTL_ATTEMPTS', [10])[0] }, (): Cell => ({ variant: 'bulkctl', label: 'N=3', n: 3 })),
};

// A run of the web app's search index starts 10 s after the arming change (SearchEngine.scheduleSyncTables); the margin of the heal's wait is the plan's D4.
const RUN_DELAY_MS = 10_000;
const HEAL_WAIT_MS = RUN_DELAY_MS + 15_000;
const QUIET_MS = 30_000;
const QUIET_BOUND_MS = 120_000;
const CHECK_MS = 5_000;
const SETTLE_AFTER_EVENT_MS = 15_000;

// ---- the search index state, read from the web app's console ---------------------------------------------------------------------------------

// Why the index is not quiet yet, or undefined when it is: a run is open, a run started less than 30 s ago, or a change that arms a run (a download, a
// decryption start, the arming change, the heal) is less than 15 s old, so that a run may still be due. The same check serves "the index is idle" before an
// attempt (D7, H3) and "quiescence" after it.
const quietReason = (markers: Marker[], now: number): string | undefined => {
	let lastRunStart: number | null = null;
	let open = false;
	let lastEvent: number | null = null;
	for (const m of markers) {
		if (m.kind === 'run-start') {
			lastRunStart = m.t;
			open = true;
		} else if (m.kind === 'run-end') {
			open = false;
		} else if (m.kind === 'create-local' || m.kind === 'decrypt-start' || m.kind === 'decrypt-end' || m.kind === 'arm' || m.kind === 'heal') {
			// decrypt-end (G2 ruling 4): every decrypted save of a pass is before its end marker, so a run it armed is due at most 10 s + λ after it
			lastEvent = Math.max(lastEvent ?? 0, m.t);
		}
	}
	if (open) return 'a search-index run is in progress';
	if (lastRunStart === null) return 'no search-index run has happened yet';
	if (now - lastRunStart < QUIET_MS) return `the last run started ${now - lastRunStart} ms ago (< ${QUIET_MS})`;
	if (lastEvent !== null && now - lastEvent < SETTLE_AFTER_EVENT_MS) return `a change that arms a run is ${now - lastEvent} ms old (< ${SETTLE_AFTER_EVENT_MS})`;
	return undefined;
};

// The ids of the notes the web app downloaded, in the order of their createLocal lines (the id is parsed, never the note text).
const downloadOrder = (lines: string[], ids: Set<string>): string[] => {
	const order: string[] = [];
	for (const line of lines) {
		const m = /Synchronizer: Sync: createLocal: remote exists but local does not: \(Remote ([0-9a-f]{32})\.md\)/.exec(line);
		if (m && ids.has(m[1]) && !order.includes(m[1])) order.push(m[1]);
	}
	return order;
};

// ---- one attempt --------------------------------------------------------------------------------------------------------------------------------

interface Ctx {
	stack: StackState;
	account: Account;
	service: HeadlessService;
	dataApi: DataApi;
	webApp: WebApp;
	network: NetworkRecorder;
	app: JoplinWebApp;
	run: string;
	// the options of the sensitivity S-37a: no hold
	holdEnabled: boolean;
}

interface Row {
	attempt: number;
	variant: AttemptVariant;
	cell: string;
	n: number | null;
	verdict: Timeline['verdict'];
	outcome: AttemptClass['outcome'];
	reproduced: boolean;
	against: string | null;
	reason: string | null;
	startedAt: string;
	durationMs: number;
	lambdaMs: number | null;
	deltaMs: number | null;
	syncToCreateLocalMs: number | null;
	releaseToCreateLocalMs: number | null;
	runLengthMs: number | null;
	runInserted: number | null;
	decryptStartInRunMs: number | null;
	decryptEndAfterRunEndMs: number | null;
	gapMs: number | null;
	perNoteDownloadMs: number | null;
	perNoteDecryptMs: number | null;
	headlessCycleMs: number | null;
	webCycleMs: number | null;
	stale: { expected: number; listed: number };
	first2Listed: number | null;
	heal: { listed: number; runSeen: boolean } | null;
	hold: { arrivedAfterArmMs: number | null; offsetFromArmMs: number | null; releasedAfterArmMs: number | null; continuedAfterReleaseMs: number | null; sources: string[]; responsesAfterRelease: boolean | null; createLocalAfterRelease: boolean | null } | null;
	flags: { earlySync: boolean; fieldControl: boolean; quiescent: boolean; listedInWeb: boolean; restNotes: number; restWithWord: number };
	timeline: Timeline | null;
}

const contentPath = (id: string): string => `/joplin-server/api/items/root:/${id}.md:/content`;

const sorted = (ms: Marker[]): Marker[] => [...ms].sort((a, b) => a.t - b.t);

// G2 ruling 6 (docs/test-plans/SEARCH-1.md): POST /notes downloads every image or PDF URL it finds in a body (upstream routes/notes.ts,
// extractMediaUrls then downloadMediaFiles, protocols http:, https:, file:, data:). The bodies here are test-made plain words; this guard proves that
// no body can carry a link, an image, an HTML tag or a URL scheme, so the route has nothing to download.
const plainBody = (body: string): string => {
	if (!/^[A-Za-z0-9 .-]+$/.test(body)) throw new Error('a SEARCH-1 note body must be plain words (letters, digits, spaces, dots, hyphens): POST /notes downloads media URLs');
	return body;
};

const attempt = async (ctx: Ctx, cell: Cell, k: number): Promise<Row> => {
	const { stack, account, service, dataApi, webApp, network, app } = ctx;
	const started = Date.now();
	const tag = `${ctx.run}-${k}`;
	const W = `nstword${randomBytes(5).toString('hex')}`;
	const events: Marker[] = [];
	const bulk = cell.variant === 'bulk' || cell.variant === 'bulkctl';
	const seedNote = account.notes?.[0];
	if (!seedNote || !account.folder) throw new Error('the account has no seeded folder and note');
	const consoleMark = webApp.console.length;
	const markersNow = (): Marker[] => sorted([...reduceConsole(webApp.console, ''), ...events]);
	const get = (path: string) => dataApi.get(path);

	// 1. the index is idle
	await waitFor(`attempt ${k}: the search index to be quiet`, async () => (quietReason(markersNow(), Date.now()) === undefined ? true : undefined), { timeoutMs: QUIET_BOUND_MS, intervalMs: 1_000 });

	// 2. the target(s) and the upload
	let hold: Hold | null = null;
	const responses: { t: number; source: string; status: number }[] = [];
	let targetId = randomBytes(16).toString('hex');
	const targetTitle = `SEARCH-1 target ${tag}`;
	let folderTitle = account.folder;
	let ids: string[] = [];
	let titles = new Map<string, string>();
	let words = new Map<string, string>();
	const onResponse = (r: { url: () => string; request: () => { serviceWorker: () => unknown }; status: () => number }): void => {
		if (decodedPathOf(r.url()) === contentPath(targetId)) responses.push({ t: Date.now(), source: r.request().serviceWorker() ? 'sw' : 'page', status: r.status() });
	};
	let restNotes = 0;
	let restWithWord = 0;
	try {
		if (!bulk) {
			if (ctx.holdEnabled) hold = await holdRequest(webApp.context, (url: URL) => decodedPathOf(url.href) === contentPath(targetId));
			webApp.context.on('response', onResponse);
			const seedFolderId = String(ok(dataApi.get(`/notes/${seedNote.id}?fields=parent_id`), 'GET the seeded note').parent_id);
			const body = plainBody(`Attempt word ${W} of SEARCH-1 ${tag}.`);
			// the id is chosen by the test so that the hold can name the target's content path before the note exists on any server
			const created = ok(dataApi.request('POST', '/notes', { id: targetId, title: targetTitle, body, parent_id: seedFolderId }), 'POST /notes (the target)');
			expect(String(created.id), 'the Data API kept the id the test chose for the target (the hold depends on it)').toBe(targetId);
			ids = [targetId];
			titles = new Map([[targetId, targetTitle]]);
			words = new Map([[targetId, W]]);
			const back = ok(dataApi.get(`/notes/${targetId}?fields=id,title,body`), 'GET the target');
			restNotes = back.title === targetTitle ? 1 : 0;
			restWithWord = String(back.body).includes(W) ? 1 : 0;
		} else {
			const n = cell.n ?? 0;
			folderTitle = `SEARCH-1 bulk ${tag}`;
			const folder = ok(dataApi.request('POST', '/folders', { title: folderTitle }), 'POST /folders (the bulk notebook)');
			const folderId = String(folder.id);
			for (let i = 1; i <= n; i++) {
				const title = `SEARCH-1 bulk ${tag} note ${i}`;
				const word = `${W}n${i}`;
				const made = ok(dataApi.request('POST', '/notes', { title, body: plainBody(`Shared ${W} and own ${word} of SEARCH-1 ${tag}.`), parent_id: folderId }), `POST /notes (bulk ${i})`);
				ids.push(String(made.id));
				titles.set(String(made.id), title);
				words.set(String(made.id), word);
			}
			const inFolder = allItems(get, `/folders/${folderId}/notes`, 'id,title,body');
			restNotes = inFolder.length;
			restWithWord = inFolder.filter(x => String(x.body).includes(W) && String(x.body).includes(words.get(String(x.id)) ?? '\u0000')).length;
			expect(restNotes, `REST holds the ${n} bulk notes`).toBe(n);
			expect(restWithWord, 'every bulk note holds the shared word and its own').toBe(n);
		}
		const headless = await syncHeadlessOnce(stack, service);
		for (const id of ids.slice(-1)) {
			const onServer = await serverItemContent(stack, account, `${id}.md`);
			expect(onServer.status, `GET ${id}.md from the server`).toBe(200);
			expect(onServer.text).toMatch(/^encryption_applied: 1$/m);
			expect(onServer.text.includes(W), 'the word is not in clear on the server').toBe(false);
		}
		const uploadedAt = Date.now();

		// 3. the arming change and the release, or the web sync
		let armedAt = 0;
		let webCycleMs: number | null = null;
		if (!bulk) {
			await app.createNotebook(`SEARCH-1 arm ${tag}`, { onSave: () => { armedAt = Date.now(); } });
			events.push({ t: armedAt, kind: 'arm' });
			// The web app's own sync after a change is upload-only (upstream registry.scheduleSync with partialSyncSteps, root.tsx:164), so the target is
			// downloaded by the next full sync: the press of Synchronise, started at once. With the hold in place its content GET waits for the release.
			const syncP = syncWebOnce(app, network);
			syncP.catch(() => undefined);
			if (hold) {
				if (cell.variant === 'held') {
					const releaseAt = armedAt + (cell.offsetMs ?? 0);
					await waitFor(`attempt ${k}: the release time (${cell.offsetMs} ms after the arming click)`, async () => (Date.now() >= releaseAt ? true : undefined), { timeoutMs: 60_000, intervalMs: 20 });
				} else {
					// NEG: the web app's index run that the arming change armed has ended, plus 2 s
					const afterRun = await waitFor(`attempt ${k}: the arming run to end`, async () => {
						const m = markersNow();
						const start = m.find(x => x.kind === 'run-start' && x.t > armedAt);
						const end = start ? m.find(x => x.kind === 'run-end' && x.t >= start.t) : undefined;
						return end ? end.t : undefined;
					}, { timeoutMs: 60_000, intervalMs: 250 });
					await waitFor(`attempt ${k}: 2 s after the arming run's end`, async () => (Date.now() >= afterRun + 2_000 ? true : undefined), { timeoutMs: 30_000, intervalMs: 20 });
				}
				await hold.release();
				events.push({ t: hold.releasedAt() ?? Date.now(), kind: 'release' });
			}
			webCycleMs = (await syncP).durationMs;
		} else {
			armedAt = Date.now();
			events.push({ t: armedAt, kind: 'arm' });
			webCycleMs = (await syncWebOnce(app, network)).durationMs;
		}
		const earlySync = markersNow().some(m => m.kind === 'sync-start' && m.t > uploadedAt && m.t < armedAt);

		// the target: the single note, or the last note of the bulk burst in download order
		const order = bulk ? downloadOrder(webApp.console.slice(consoleMark), new Set(ids)) : ids;
		const target = order.at(-1) ?? ids[ids.length - 1];
		targetId = target;

		// 4. quiescence, the target decrypted in REST and in the web note list
		let quiescent = true;
		try {
			await waitFor(`attempt ${k}: quiescence of the search index`, async () => (quietReason(markersNow(), Date.now()) === undefined ? true : undefined), { timeoutMs: QUIET_BOUND_MS, intervalMs: 1_000 });
		} catch {
			quiescent = false;
		}
		const restTarget = ok(dataApi.get(`/notes/${target}?fields=id,title,body`), 'GET the target after quiescence');
		let listedInWeb = false;
		try {
			await app.openFolder(folderTitle);
			await app.noteInList(String(restTarget.title)).waitFor({ timeout: 30_000 });
			listedInWeb = !bulk || order.length === ids.length;
		} catch {
			listedInWeb = false;
		}

		// 5. the retype protocol (D4)
		const s = await app.openSearch();
		const query = async (text: string, title: string, label: string): Promise<number> => {
			await clearLikeUser(s.field());
			await typeLikeUser(s.field(), text);
			const queriedAt = Date.now();
			let listed = 0;
			try {
				await s.result(title).waitFor({ timeout: CHECK_MS });
				listed = 1;
			} catch {
				listed = 0;
			}
			events.push({ t: queriedAt, kind: 'query', label, listed });
			return listed;
		};
		const fieldControl = (await query('zebracorn', seedNote.title, 'control')) === 1;
		// the notes that are checked: the target (single), or the last 10 in download order and, as controls, the first 2
		const checked = bulk ? order.slice(-10) : [target];
		const firstTwo = bulk ? order.slice(0, 2) : [];
		let listed = 0;
		for (const id of checked) listed += await query(bulk ? words.get(id) ?? '' : W, titles.get(id) ?? '', 'W');
		let first2Listed: number | null = null;
		if (bulk) {
			first2Listed = 0;
			for (const id of firstTwo) first2Listed += await query(words.get(id) ?? '', titles.get(id) ?? '', 'control');
		}
		const staleEnd = Date.now();

		// the timeline of the attempt, before the heal (the heal's own run must not count as a later run)
		const attemptLines = webApp.console.slice(consoleMark);
		const timeline = classifyTimeline(sorted([...reduceConsole(attemptLines, target), ...events]).filter(m => m.t <= staleEnd), target, { headlessCycleMs: headless.durationMs, webCycleMs });

		// the heal: one unrelated change, the run it arms, one retype of each checked word
		let heal: { listed: number; runSeen: boolean } | null = null;
		if (listed < checked.length) {
			await s.close();
			let healAt = 0;
			await app.createNotebook(`SEARCH-1 heal ${tag}`, { onSave: () => { healAt = Date.now(); } });
			events.push({ t: healAt, kind: 'heal' });
			let runSeen = false;
			try {
				await waitFor(`attempt ${k}: the run the heal armed to end`, async () => {
					const m = markersNow();
					const start = m.find(x => x.kind === 'run-start' && x.t > healAt);
					return start && m.some(x => x.kind === 'run-end' && x.t >= start.t) ? true : undefined;
				}, { timeoutMs: HEAL_WAIT_MS, intervalMs: 250 });
				runSeen = true;
			} catch {
				runSeen = false;
			}
			const s2 = await app.openSearch();
			let healed = 0;
			for (const id of checked) {
				await clearLikeUser(s2.field());
				await typeLikeUser(s2.field(), bulk ? words.get(id) ?? '' : W);
				const queriedAt = Date.now();
				let one = 0;
				try {
					await s2.result(titles.get(id) ?? '').waitFor({ timeout: CHECK_MS });
					one = 1;
				} catch {
					one = 0;
				}
				events.push({ t: queriedAt, kind: 'query', label: 'W', listed: one });
				healed += one;
			}
			heal = { listed: healed, runSeen };
			await s2.close();
		} else {
			await s.close();
		}

		const verdictOf = classifyAttempt({
			variant: cell.variant,
			timelineVerdict: timeline.verdict,
			earlySync,
			fieldControl,
			quiescent,
			rest: { hasNote: restNotes === (bulk ? ids.length : 1), hasWord: restWithWord === (bulk ? ids.length : 1) },
			listedInWeb,
			stale: { expected: checked.length, listed },
			heal: heal ? { listed: heal.listed } : null,
		});

		// the D3 offsets of the attempt
		const firstRunAfterArm = timeline.runs.find(r => r.start > armedAt) ?? null;
		const firstRelease = events.find(e => e.kind === 'release')?.t ?? null;
		const syncStart = [...timeline.events].reverse().find(e => e.kind === 'sync-start' && timeline.targetCreateLocal !== null && e.t <= timeline.targetCreateLocal)?.t ?? null;
		const creates = timeline.events.filter(e => e.kind === 'create-local').map(e => e.t);
		const decryptSpan = timeline.decryption && timeline.decryption.end !== null ? timeline.decryption.end - timeline.decryption.start : null;
		const holdRecords = hold ? hold.records() : [];
		const released = hold ? hold.releasedAt() : null;
		const row: Row = {
			attempt: k,
			variant: cell.variant,
			cell: cell.label,
			n: cell.n ?? null,
			verdict: timeline.verdict,
			outcome: verdictOf.outcome,
			reproduced: verdictOf.reproduced,
			against: verdictOf.against,
			reason: timeline.reason,
			startedAt: new Date(started).toISOString(),
			durationMs: Date.now() - started,
			lambdaMs: firstRunAfterArm ? firstRunAfterArm.start - RUN_DELAY_MS - armedAt : null,
			deltaMs: timeline.decryption && firstRelease !== null ? timeline.decryption.start - firstRelease : null,
			releaseToCreateLocalMs: firstRelease !== null && timeline.targetCreateLocal !== null ? timeline.targetCreateLocal - firstRelease : null,
			syncToCreateLocalMs: syncStart !== null && timeline.targetCreateLocal !== null ? timeline.targetCreateLocal - syncStart : null,
			runLengthMs: timeline.run && timeline.run.end !== null ? timeline.run.end - timeline.run.start : null,
			runInserted: timeline.run ? timeline.run.inserted : null,
			decryptStartInRunMs: timeline.decryptStartInRunMs,
			decryptEndAfterRunEndMs: timeline.decryptEndAfterRunEndMs,
			gapMs: timeline.gapMs,
			perNoteDownloadMs: bulk && creates.length > 1 ? Math.round((Math.max(...creates) - Math.min(...creates)) / (creates.length - 1)) : null,
			perNoteDecryptMs: bulk && decryptSpan !== null ? Math.round(decryptSpan / ids.length) : null,
			headlessCycleMs: headless.durationMs,
			webCycleMs,
			stale: { expected: checked.length, listed },
			first2Listed,
			heal,
			hold: hold ? {
				arrivedAfterArmMs: holdRecords[0] ? holdRecords[0].arrivedAt - armedAt : null,
				offsetFromArmMs: cell.offsetMs ?? null,
				releasedAfterArmMs: released !== null ? released - armedAt : null,
				continuedAfterReleaseMs: released !== null && holdRecords[0]?.continuedAt !== null && holdRecords[0]?.continuedAt !== undefined ? holdRecords[0].continuedAt - released : null,
				sources: holdRecords.map(r => `${r.source}${r.held ? ' held' : ' passed'}`),
				responsesAfterRelease: released !== null ? responses.length > 0 && responses.every(r => r.t >= released) : null,
				createLocalAfterRelease: released !== null && timeline.targetCreateLocal !== null ? timeline.targetCreateLocal >= released : null,
			} : null,
			flags: { earlySync, fieldControl, quiescent, listedInWeb, restNotes, restWithWord },
			timeline,
		};
		return row;
	} finally {
		webApp.context.off('response', onResponse);
		if (hold) await hold.dispose();
	}
};

// ---- the tests -----------------------------------------------------------------------------------------------------------------------------

// Written (redacted) after every attempt as well as attached at the end, so that a run stopped by its time cap keeps the attempts it finished (G2).
const writeRows = (info: ReturnType<typeof test.info>, stack: StackState, name: string, value: unknown): string => {
	const text = redactText(`${JSON.stringify(value, null, 2)}\n`, mergeSecrets(secretsFor(stack), registeredSecrets()));
	const path = info.outputPath(name);
	writeFileSync(path, text);
	return path;
};
const attachRows = async (info: ReturnType<typeof test.info>, stack: StackState, name: string, value: unknown): Promise<void> => {
	const path = writeRows(info, stack, name, value);
	await info.attach(name, { path, contentType: 'application/json' });
};
const rowsForFile = (rows: Row[]): unknown[] => rows.map(r => ({ ...r, timeline: undefined, events: r.timeline?.events }));

const campaign = (id: keyof typeof PLANS, opts: { calibration?: boolean } = {}) => async ({ stack, joplinServer, e2eeAccount, headlessService, dataApi, webApp, webNetwork }: {
	stack: StackState; joplinServer: { proxiedUrl: string }; e2eeAccount: Account; headlessService: HeadlessService; dataApi: DataApi; webApp: WebApp; webNetwork: NetworkRecorder;
}): Promise<void> => {
	const cells = PLANS[id];
	// The campaign grid (G2) sets S1_37_TEST_TIMEOUT_MIN to the run's cap minus 10 min, so Playwright's timeout ends a slow run (with its teardown and
	// logs) before the shell's `timeout` would kill it.
	test.setTimeout(numbers('S1_37_TEST_TIMEOUT_MIN', [cells.length * 4 + 10])[0] * 60_000);
	await requireUpstreamBundle(stack, 'SEARCH-1');
	const app = new JoplinWebApp(webApp.page);
	const ctx: Ctx = { stack, account: e2eeAccount, service: headlessService, dataApi, webApp, network: webNetwork, app, run: randomBytes(4).toString('hex'), holdEnabled: true };
	await openUnlockedWebApp(app, webApp.baseURL, joplinServer.proxiedUrl, e2eeAccount);
	const rows: Row[] = [];
	try {
		for (const [i, cell] of cells.entries()) {
			const row = await test.step(`attempt ${i + 1} of ${cells.length}: ${cell.variant} ${cell.label}`, () => attempt(ctx, cell, i + 1));
			rows.push(row);
			writeRows(test.info(), stack, 'attempts.json', rowsForFile(rows));
			test.info().annotations.push({ type: 'attempt', description: `${i + 1}: ${cell.variant} ${cell.label}: ${row.verdict} ${row.outcome}, ${Math.round(row.durationMs / 1000)} s` });
		}
	} finally {
		await attachRows(test.info(), stack, 'attempts.json', rowsForFile(rows));
		if (opts.calibration) {
			const mean = (xs: number[]): number | null => (xs.length ? Math.round(xs.reduce((a, b) => a + b, 0) / xs.length) : null);
			const of = (v: AttemptVariant): Row[] => rows.filter(r => r.variant === v);
			await attachRows(test.info(), stack, 'calibration.json', {
				attempts: rows.length,
				minutesPerAttempt: { held: mean(of('held').map(r => r.durationMs)) === null ? null : (mean(of('held').map(r => r.durationMs)) ?? 0) / 60_000, bulk: mean(of('bulk').map(r => r.durationMs)) === null ? null : (mean(of('bulk').map(r => r.durationMs)) ?? 0) / 60_000 },
				lambdaMs: of('held').map(r => r.lambdaMs),
				deltaMs: of('held').map(r => ({ offsetMs: r.hold?.offsetFromArmMs ?? null, deltaMs: r.deltaMs })),
				syncToCreateLocalMs: of('held').map(r => r.syncToCreateLocalMs),
				releaseToCreateLocalMs: of('held').map(r => r.releaseToCreateLocalMs),
				runLengthMs: rows.map(r => r.runLengthMs),
				bulk: of('bulk').map(r => ({ n: r.n, perNoteDownloadMs: r.perNoteDownloadMs, perNoteDecryptMs: r.perNoteDecryptMs, durationMs: r.durationMs, verdict: r.verdict, outcome: r.outcome })),
				hold: of('held').map(r => r.hold),
				outcomes: rows.map(r => ({ variant: r.variant, cell: r.cell, verdict: r.verdict, outcome: r.outcome })),
			});
		}
	}
	// the controls: the attempt count, and in CAL the hold proof (the held GET's response arrives after the release, and one createLocal is after it)
	expect(rows.length, 'every planned attempt ran').toBe(cells.length);
	if (opts.calibration) {
		const held = rows.filter(r => r.hold !== null);
		expect(held.length, 'CAL has held attempts').toBeGreaterThan(0);
		for (const r of held) {
			expect(r.hold?.sources.some(x => x.endsWith('held')), `attempt ${r.attempt}: the target's content GET arrived and was held`).toBe(true);
			expect(r.hold?.responsesAfterRelease, `attempt ${r.attempt}: every response for the target's content (page and sw) arrived after the release`).toBe(true);
		}
		expect(held.some(r => r.hold?.createLocalAfterRelease === true), 'at least one attempt saved the target (createLocal) after the release').toBe(true);
	}
};

test.describe('SEARCH-1 search index overlap in the web app (characterisation)', () => {
	test.describe.configure({ mode: 'default' });

	test('S1-37-CAL calibration: 5 held attempts at 8.0 to 10.0 s after the arming click, then 2 bulk attempts', { tag: ['@characterisation', '@pi-campaign', '@search-1'] }, campaign('CAL', { calibration: true }));
	test('S1-37-HELD the held download: the target decrypts while the armed run is in progress', { tag: ['@characterisation', '@pi-campaign', '@search-1'] }, campaign('HELD'));
	test('S1-37-NEG the same flow with the release after the arming run ended', { tag: ['@characterisation', '@pi-campaign', '@search-1'] }, campaign('NEG'));
	test('S1-37-BULK a burst of N encrypted notes downloaded in one web sync', { tag: ['@characterisation', '@pi-campaign', '@search-1'] }, campaign('BULK'));
	test('S1-37-BULKCTL the bulk flow with N = 3', { tag: ['@characterisation', '@pi-campaign', '@search-1'] }, campaign('BULKCTL'));
});
