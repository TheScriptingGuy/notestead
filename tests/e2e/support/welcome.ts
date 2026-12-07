// The welcome notebook upstream's web app adds to an account on a fresh profile (docs/test-plans/M2-S10.md; limitations L5, L14).
// Pure helpers, unit-tested (tests/unit/harness/welcomeStarts.test.ts and later welcomeCopies.test.ts); the only part that needs the headless
// Data API is `restInventory`, which takes the `get` of the dataApi fixture.
import { allItems } from './restQueries.ts';
import type { Item, RestGet } from './restQueries.ts';

// ---- Counting app starts from a context's console (D4) ----
export type WelcomeOutcome = 'built' | 'skipped' | 'interrupted' | 'none';
export type ReloadKind = 'updated' | 'not-controlling';
export interface Reload { t: number; kind: ReloadKind }
export interface Start { t: number; welcome: WelcomeOutcome; welcomeMs?: number; reloads: Reload[] }

// The welcome task's duration is a heuristic split: building the notebook takes about a second, finding `welcome.wasBuilt` set about a
// millisecond (M2-S5's captured consoles). The data assertions are the ground truth; this only labels.
const builtThresholdMs = 100;

const lineRe = /^(\S+) \[[a-z]+\] (.*)$/s;
const startRe = /Starting application \S+ v\S* \([a-z]+\)\s*$/;
const welcomeTask = 'Performance: buildStartupTasks/set up welcome utils: ';
const tookRe = /\(took\s+(?:\[\[\s*)?([\d.]+)\s*(ms|s)\b/;
const reloadRe = /^Reloading page to make use of (updated )?COOP\/COEP Service Worker\.$/;

interface Parsed { start: Start; welcomeEndT?: number }

const parse = (lines: string[]): { before: Reload[]; starts: Parsed[] } => {
	const before: Reload[] = [];
	const starts: Parsed[] = [];
	let sawWelcomeStart = false;
	let sawWelcomeEnd = false;
	const settle = (): void => {
		const cur = starts[starts.length - 1];
		if (cur && sawWelcomeStart && !sawWelcomeEnd) cur.start.welcome = 'interrupted';
		sawWelcomeStart = false;
		sawWelcomeEnd = false;
	};
	for (const line of lines) {
		const m = lineRe.exec(line);
		if (!m) continue;
		const t = Date.parse(m[1]);
		const text = m[2];
		const cur = starts[starts.length - 1];
		if (startRe.test(text) && !text.includes('Performance:')) {
			settle();
			starts.push({ start: { t, welcome: 'none', reloads: [] } });
			continue;
		}
		const reload = reloadRe.exec(text.replace(/^\d\d:\d\d:\d\d: /, ''));
		if (reload) {
			const r: Reload = { t, kind: reload[1] ? 'updated' : 'not-controlling' };
			(cur ? cur.start.reloads : before).push(r);
			continue;
		}
		const at = text.indexOf(welcomeTask);
		if (at < 0 || !cur) continue;
		const rest = text.slice(at + welcomeTask.length);
		if (rest.startsWith('Start at')) {
			sawWelcomeStart = true;
		} else if (rest.startsWith('End at')) {
			const took = tookRe.exec(rest);
			sawWelcomeEnd = true;
			if (took) {
				const ms = took[2] === 's' ? Number(took[1]) * 1000 : Number(took[1]);
				cur.start.welcomeMs = ms;
				cur.start.welcome = ms >= builtThresholdMs ? 'built' : 'skipped';
				cur.welcomeEndT = t;
			}
		}
	}
	settle();
	return { before, starts };
};

// The timestamped console lines the parser reads, as logged (no other content), so a start without welcome lines can be told from lines the parser missed.
export const consoleMarkerLines = (lines: string[]): string[] => lines.filter(l => /Starting application \S+ v|set up welcome utils|Reloading page to make use of/.test(l));

// One entry per `Starting application <appId> v... (<env>)` line (the `Performance: Starting application at` line is not a start).
export const startsIn = (lines: string[]): Start[] => parse(lines).starts.map(s => s.start);

// The upstream reload lines that came before any start.
export const reloadsBeforeFirstStart = (lines: string[]): Reload[] => parse(lines).before;

// The time of each start's welcome task End line (undefined when it had none), for the record of H01.
export const welcomeEndTimes = (lines: string[]): (number | undefined)[] => parse(lines).starts.map(s => s.welcomeEndT);

// ---- What one welcome copy is (D3) ----
// Test expectation data, observed at the pin: upstream `packages/lib/WelcomeUtils.ts` (`createWelcomeItems`) builds one folder titled
// `_('Welcome!')` and one note per entry of `packages/app-mobile/root/welcomeAssets.js` (`en_GB`) at `v3.7.21`, skipping notes for another
// platform; on web that is 6 notes, 3 resources (2 in note 1, 1 in note 4), and every item gets a fresh id per copy.
export interface WelcomePin {
	folderTitle: string;
	noteTitles: string[];
	resourcesPerNote: Record<string, number>;
}
export const welcomeAtPin: WelcomePin = {
	folderTitle: 'Welcome!',
	noteTitles: ['0. About the web app', '1. Welcome to Joplin!', '2. Importing and exporting notes', '3. Synchronising your notes', '4. Tips', '5. Joplin Privacy Policy'],
	resourcesPerNote: { '1. Welcome to Joplin!': 2, '4. Tips': 1 },
};

// ---- The account's inventory through the headless Data API ----
export interface InvNote { id: string; title: string; parent_id: string; deleted_time: number; is_conflict: number; encryption_applied: number; resourceIds: string[] }
export interface InvFolder { id: string; title: string; parent_id: string; deleted_time: number; encryption_applied: number }
export interface InvTag { id: string; title: string }
export interface InvResource { id: string; encryption_applied: number }
export interface Inventory { notes: InvNote[]; folders: InvFolder[]; tags: InvTag[]; resources: InvResource[] }

const num = (v: unknown): number => Number(v ?? 0);

// Notes (conflict copies and trashed notes included), notebooks (trashed ones included), tags and resources. `resourceIds` of a note is
// read from /notes/:id/resources for the notes that are not in `before` only (the S0 inventory has none; the cost is the added notes').
export const restInventory = (dataApi: { get: RestGet }, before?: Inventory): Inventory => {
	const known = new Set((before?.notes ?? []).map(n => n.id));
	const noteItems = allItems(dataApi.get, '/notes?include_conflicts=1&include_deleted=1', 'id,title,parent_id,deleted_time,is_conflict,encryption_applied');
	return {
		notes: noteItems.map((n: Item) => ({
			id: String(n.id), title: String(n.title), parent_id: String(n.parent_id), deleted_time: num(n.deleted_time), is_conflict: num(n.is_conflict), encryption_applied: num(n.encryption_applied),
			resourceIds: before && !known.has(String(n.id)) ? allItems(dataApi.get, `/notes/${String(n.id)}/resources`, 'id').map(r => String(r.id)).sort() : [],
		})),
		folders: allItems(dataApi.get, '/folders?include_deleted=1', 'id,title,parent_id,deleted_time,encryption_applied').map(f => ({
			id: String(f.id), title: String(f.title), parent_id: String(f.parent_id), deleted_time: num(f.deleted_time), encryption_applied: num(f.encryption_applied),
		})),
		tags: allItems(dataApi.get, '/tags', 'id,title').map(t => ({ id: String(t.id), title: String(t.title) })),
		resources: allItems(dataApi.get, '/resources', 'id,encryption_applied').map(r => ({ id: String(r.id), encryption_applied: num(r.encryption_applied) })),
	};
};

// H01's plain reader (the full `welcomeCopies` comes with U02): the added notebooks titled as the pin, and the notes and resources under each.
export interface WelcomeFolder { folderId: string; notes: { id: string; title: string; resources: number }[]; resourceIds: string[] }
export const welcomeFolders = (s0: Inventory, s1: Inventory, pin: WelcomePin = welcomeAtPin): WelcomeFolder[] => {
	const had = new Set(s0.folders.map(f => f.id));
	const hadNotes = new Set(s0.notes.map(n => n.id));
	return s1.folders.filter(f => !had.has(f.id) && f.title === pin.folderTitle).map(f => {
		const notes = s1.notes.filter(n => !hadNotes.has(n.id) && n.parent_id === f.id);
		return { folderId: f.id, notes: notes.map(n => ({ id: n.id, title: n.title, resources: n.resourceIds.length })), resourceIds: [...new Set(notes.flatMap(n => n.resourceIds))].sort() };
	});
};

// ---- Welcome copies (D2, D3) ----
export interface Copy { folderId: string; complete: boolean; problems: string[]; noteIds: string[]; resourceIds: string[] }

// Groups what a first login added (items in `s1` and not in `s0`) into welcome copies and "others". A copy is an added notebook titled as the pin;
// it is complete when it holds exactly the pinned notes (each title once, no conflict copy, no extra note), each with its pinned number of
// resources, and every resource it references is in the account. Everything else added is named by id in `others`. Messages name ids and the
// pin's titles, never an item's content.
export const welcomeCopies = (s0: Inventory, s1: Inventory, pin: WelcomePin): { copies: Copy[]; others: string[] } => {
	const hadFolders = new Set(s0.folders.map(f => f.id));
	const hadNotes = new Set(s0.notes.map(n => n.id));
	const hadTags = new Set(s0.tags.map(t => t.id));
	const hadResources = new Set(s0.resources.map(r => r.id));
	const addedNotes = s1.notes.filter(n => !hadNotes.has(n.id));
	const addedFolders = s1.folders.filter(f => !hadFolders.has(f.id));
	const inAccount = new Set(s1.resources.map(r => r.id));
	const copyFolders = addedFolders.filter(f => f.title === pin.folderTitle);
	const copyFolderIds = new Set(copyFolders.map(f => f.id));
	const referenced = new Set<string>();
	const copies: Copy[] = copyFolders.map(f => {
		const notes = addedNotes.filter(n => n.parent_id === f.id);
		const problems: string[] = [];
		for (const title of pin.noteTitles) {
			const same = notes.filter(n => n.title === title);
			if (same.length === 0) problems.push(`missing note "${title}"`);
			else if (same.length > 1) problems.push(`note "${title}" is there ${same.length} times (${same.map(n => n.id).sort().join(', ')})`);
		}
		for (const n of notes) {
			if (!pin.noteTitles.includes(n.title)) problems.push(`extra note ${n.id}`);
			if (n.is_conflict !== 0) problems.push(`note ${n.id} is a conflict copy`);
			const expected = pin.resourcesPerNote[n.title] ?? 0;
			if (pin.noteTitles.includes(n.title) && n.resourceIds.length !== expected) problems.push(`note ${n.id} ("${n.title}") has ${n.resourceIds.length} of ${expected} resources`);
			for (const r of n.resourceIds) {
				referenced.add(r);
				if (!inAccount.has(r)) problems.push(`resource ${r} of note ${n.id} is not in the account`);
			}
		}
		return { folderId: f.id, complete: problems.length === 0, problems, noteIds: notes.map(n => n.id).sort(), resourceIds: [...new Set(notes.flatMap(n => n.resourceIds))].sort() };
	});
	const copyNoteIds = new Set(copies.flatMap(c => c.noteIds));
	const others = [
		...addedFolders.filter(f => !copyFolderIds.has(f.id)).map(f => `notebook ${f.id}`),
		...addedNotes.filter(n => !copyNoteIds.has(n.id)).map(n => `note ${n.id}`),
		...s1.tags.filter(t => !hadTags.has(t.id)).map(t => `tag ${t.id}`),
		...s1.resources.filter(r => !hadResources.has(r.id) && !referenced.has(r.id)).map(r => `resource ${r.id}`),
	].sort();
	return { copies, others };
};

// ---- The server's side (D2) ----
// New item names that belong to a welcome copy (its notebook, notes, resource items and resource blobs) against the others; `locks/` (the
// temporary sync locks) is ignored.
export const serverAdditions = (n0: string[], n1: string[], copies: Copy[]): { copyNames: string[]; others: string[] } => {
	const had = new Set(n0);
	const ours = new Set(copies.flatMap(c => [`${c.folderId}.md`, ...c.noteIds.map(n => `${n}.md`), ...c.resourceIds.map(r => `${r}.md`), ...c.resourceIds.map(r => `.resource/${r}`)]));
	const added = n1.filter(n => !had.has(n) && !n.startsWith('locks/'));
	return { copyNames: added.filter(n => ours.has(n)).sort(), others: added.filter(n => !ours.has(n)).sort() };
};

// The problems of one server item's text: `encryption_applied: 1` is there, and none of the pinned titles is in clear. Names the item, never a value.
export const encryptedItemProblems = (name: string, text: string, titles: string[]): string[] => {
	const problems: string[] = [];
	if (!/^encryption_applied: 1$/m.test(text)) problems.push(`${name}: encryption_applied is not 1`);
	for (const t of titles) if (text.includes(t)) problems.push(`${name}: holds the pinned title "${t}" in clear`);
	return problems;
};
