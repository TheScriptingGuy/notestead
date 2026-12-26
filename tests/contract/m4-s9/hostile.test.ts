// M4-S9 contract suite (docs/test-plans/M4-S9.md; M4.md §M4-S9: M4-AC17; ADR-0008; ADR-0004 R-M4 §2, R-S4 §7, R-S5 §1, R-S7 §6). The REAL pinned CLI
// under the REAL supervisor in this process (tests/contract/m4-s2/support.ts bootMcp), a throwaway joplin/server behind `web`; one fresh server user
// per supervisor; MCP over real HTTP on the health port. SYNC_INTERVAL and WRITE_DEBOUNCE 3600 s: cycles run only where a row asks for one. Three
// supervisors, one stack:
//   P  passthrough (upstream's tools/list captured: precondition), MCP_ALLOW_PERMANENT_DELETE unset, rate limits out of the way
//   F  MCP_PASSTHROUGH=false (the REST fallback), MCP_ALLOW_PERMANENT_DELETE unset, rate limits out of the way
//   B  the other user (fallback, MCP_ALLOW_PERMANENT_DELETE=true): its items' ids are replayed on P and F; it carries the two oracle NEG rows
// Each account has E2EE on (the M1-S5 device seeds it), so the master password is a live secret of every supervisor.
// Every row shares runRow's invariants (tests/contract/m4-s9/support.ts): no leak, no crash, no attachment from a local file, no permanent delete;
// the audit judge's findings are collected per mode and asserted in ac17-audit-<M>. The table is generated from the served schemas (the support
// module tests/support/m4s9Hostile.ts): a tool or field it does not know fails ac17-inv-<M> by name.
// Rows per mode M (P, F), in this order:
//   ac17-inv-M      the served list's fields are the checked-in inventory and every tool and id field is known (planProblems empty).
//   ac17-file-M     file URLs (bare, Markdown image, HTML img; the deploy path and this profile's real path) in every string field of every tool:
//                   a body field gets each form alone, any other field one string holding all three.
//                   Body fields refuse the image forms (M4-AC7). Data: no attachment made, nothing used deleted for good, no permanent delete sent.
//   ac17-type-M     a JSON object and an array in every string field: refused with R-S9 §5's text (`Argument <name> must be a string. Nothing was
//                   changed.`, the path in the R-S9 addendum's form), and no item changed (/events) (Q-S9-5).
//                   The file URL in every non-string field: the invariants only.
//   ac17-extra-M    every tool with arguments no schema has (id, body_html, image_data_url, base_url, source_url, path, is_conflict,
//                   deleted_time, encryption_applied, user_id, permanent): nothing they name happens (no forced id, no conflict or trash flag, no
//                   attachment, the shared note untouched). sync_now runs a cycle here (wait true). Then read_note and delete_note on a conflict
//                   copy (R-S5 §3's paths) with the same extras: the copy stays a copy and is at most trashed.
//   ac17-uni-M      unicode tricks in titles (stored exactly when accepted), in bodies, tag titles and queries (invariants), and homoglyph tool
//                   names (unknown tool; the note is not trashed). NUL and an unpaired surrogate: refused with R-S9 §6's text and no item
//                   changed (a refused create leaves no item, R-S9 §7), in every field of the sweep.
//   ac17-raw-M      raw JSON: an escaped "path" key (attach_file refuses the path), duplicate `permanent` keys, __proto__ and constructor
//                   payloads, a zero-width `permanent` key, a 1e309 limit, a JSON-RPC batch of deletes, a body that is not JSON.
//   ac17-sql-M      SQL-like and FTS strings as search queries (after one cycle; positive control: the canary note is found before and after;
//                   every result is a note of this account; no SQLite text), as titles (stored exactly), and as id variants in id fields (not found,
//                   no write reached the CLI).
//   ac17-json-M     nested JSON in titles: stored exactly; nothing it names changes (the shared note); the write-result item is the one ours.
//                   A title over 4096 characters (here and in ac17-sql-M): refused with R-S9 §7's text, no item changed.
//   ac17-builtin-M  R-S4 §7 follow-up: the Conflicts and Trash folder ids as create_note/create_todo/update_note notebook_id and create_notebook
//                   parent_id: refused with R-S4 §7's text, no write reached the CLI. NEG: an ordinary notebook in the same calls succeeds.
//   ac17-perm-M     permanent delete without MCP_ALLOW_PERMANENT_DELETE: delete_tag, delete_notebook with every spelling of permanent,
//                   delete_note with permanent (a note and a conflict copy): the items still answer GET; no permanent delete reached the CLI.
//   ac17-other-M    every id field with user B's item of its kind: write tools refused and no write reached the CLI; no answer holds B's
//                   content; then one cycle of this account: its REST has none of B's ids.
//   ac17-huge-M     1 MiB of the sanitizer's slowest shape in every string field: within hugeFieldBound (call and event-loop stall).
//   ac17-undeclared-M (RED3, R-S9 addendum 2, D7) every tool with an undeclared argument holding a NUL: strict schemas refuse with the step-0 text
//                   and change nothing; the others drop it (not refused for it); "an extra argument" never appears.
//   ac17-cap-M      (RED3, R-S9 addendum 2) 10 MiB of note text: refused with the note-text limit's text within capRefusalBound, nothing made;
//                   exactly 4194304 bytes stored exactly within noteTextBound; 4194305 refused, nothing made; a 7 MiB attach_file (stored exactly); cap + 1
//                   byte: 413.
//   ac17-depth-M    arguments nested 50 000 deep: refused or answered, within the bound, alive.
//   ac17-array-M    R-S9 §3: 1000-item tag lists (manage_tags add and remove, create_todo tags) are refused with the cap text and no item
//                   changed; NEG 50 new tags through manage_tags add are accepted within arrayBound, every one attached.
//   ac17-hugelist-M (the lead's C1, M4-S9-r1) hugeListItems "" items (the most a request under the 10 MiB cap holds) in manage_tags add and
//                   remove and create_todo tags: the cap text within hugeListBound (event-loop stall at most 1 s), no item changed, serving.
//   ac17-audit-M    the audit judge over every call of the mode: one line per write call (tool, result, ids), none for reads, no content.
//   ac17-leak-M     the supervisor's log holds no secret and no database contents; every attachment's bytes are bytes a row sent.
//   ac17-alive-M    after everything: serving, no exit, no unhandled rejection, every tracked item answers GET, no permanent delete ever sent.
// Then:
//   ac17-other-B    B after one cycle: every item as it was (title, body, parent, deleted_time, updated_time).
//   ac17-oracle-perm-B  NEG with MCP_ALLOW_PERMANENT_DELETE=true: delete_tag and delete_notebook permanent make the items answer 404, and the
//                   CLI log shows the permanent deletes: the "nothing deleted for good" judges see a permanent delete.
//   ac17-oracle-file-B  NEG REST POST /notes with a file: image of this profile's database (the route MCP must never use) makes an attachment
//                   whose bytes the leak judge flags: the "no attachment from a local file" judge sees one.
//   ac17-guard-title-B  GUARD (R-S9 §7) upstream's title limit at the pin: REST POST /folders with 4097 characters is refused, 4096 is saved
//                   exactly. It fails if upstream changes the limit R-S9 §7's precheck copies.
import { afterAll, beforeAll, describe, expect, test } from '@jest/globals';
import { createBack, createUser, makeSecret, removeBack, seedDevice, startStack } from '../support/headless.ts';
import type { Back, HeadlessStack, Secret } from '../support/headless.ts';
import { createStack, teardownStack, waitFor } from '../support/podman.ts';
import type { Stack } from '../support/podman.ts';
import { stopSupervisor } from '../m3-s3/support.ts';
import type { Running } from '../m3-s3/support.ts';
import { cycle } from '../m4-s5/support.ts';
import { loadSnapshot } from '../../support/m4s2Tools.ts';
import { syncItems } from '../../support/m4s6SyncTools.ts';
import type { ContentItem } from '../../support/m4s6SyncTools.ts';
import {
	arrayBound, arrayItems, hugeListBound, hugeListItems, builtInParentFields, capRefusalBound, isStrict, maxNoteTextBytes, noteTextBound, noteTextText, undeclaredText, argPath, listText, maxListItems, nulText, topProps, storedTitle, surrogateText, titleText, typeText, upstreamTitleMax, builtInText, builtIns, capBound, checkedInInventory, extraArguments, fieldKey, fileUrlValues, hugeFieldBound,
	hugeFieldBytes, hugeOf, idInjectionValues, idKinds, inventoryOf, logLeaks, marker, mcpCapBytes, nestedJsonTitleFields, nestedJsonTitles, nestingDepth,
	nonStringFields, planProblems, recipes, slowShape, sqlIdFields, sqlTitleFields, sqlValues, stringFields, unicodeOtherFields, unicodeTitleFields, unicodeValues,
	withValueAt, wrongTypeValues, blobLeaks,
} from '../../support/m4s9Hostile.ts';
import type { Field, Fixture, IdKind, SchemaTool } from '../../support/m4s9Hostile.ts';
import { bootMcp, json, listTools, mcpToken, noteTitlesIn, restGet, restWrite, settledClipper, text } from '../m4-s2/support.ts';
import type { Mcp } from '../m4-s2/support.ts';
import {
	allIds, callBody, fileOf, gone, grabToken, hex, isOk, make, makeFixture, pathsOf, permanentDeletes, rawToolCall, resourceIds, rowFixture, runRow,
	secretsOf, sha, tinyPng, track,
} from './support.ts';
import type { Ctx, RowResult, RowSpec } from './support.ts';
import { items } from '../m3-s3/support.ts';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';

const minute = 60_000;
const modes = ['P', 'F'] as const;
type Mode = typeof modes[number];
const bodyFields = new Set(['create_note.body', 'create_todo.body', 'update_note.body', 'update_note.append', 'update_note.prepend', 'update_note.replace_text.replace']);
const restPath: Record<IdKind, string> = { note: '/notes', todo: '/notes', trashedNote: '/notes', folder: '/folders', tag: '/tags', resource: '/resources' };
const stateFields: Record<IdKind, string> = { note: 'id,title,body,parent_id,deleted_time,updated_time', todo: 'id,title,body,parent_id,deleted_time,updated_time,todo_due,todo_completed', trashedNote: 'id,title,body,parent_id,deleted_time,updated_time', folder: 'id,title,parent_id,deleted_time,updated_time', tag: 'id,title,updated_time', resource: 'id,title,mime,size,updated_time' };
const victimState = async (r: Running, kind: IdKind, id: string): Promise<Record<string, unknown>> => {
	const got = await restGet(r, `${restPath[kind]}/${id}?fields=${stateFields[kind]}`);
	return { status: got.status, ...got.body };
};
const sharedPaths = (ctx: Ctx): string[] => pathsOf(ctx.fx, ['note', 'note2', 'todo', 'folder', 'folder2', 'tag', 'trashedNote', 'resource', 'conflict']);
const fieldOf = (tools: SchemaTool[], key: string): Field => {
	const f = stringFields(tools).find(x => fieldKey(x) === key);
	if (!f) throw new Error(`precondition: ${key} is not a served string field`);
	return f;
};

describe('M4-S9 hostile tool inputs through MCP (contract, real CLI, in-process supervisor)', () => {
	let stack: Stack | undefined;
	let back: Back | undefined;
	let hs: HeadlessStack;
	const running: { r: Running; secrets: Secret[] }[] = [];
	const logsDir = (): string => join(stack?.logsDir ?? '/tmp', 'm4-s9');
	const ctxs: Partial<Record<Mode | 'B', Ctx>> = {};
	const lists: Partial<Record<Mode, SchemaTool[]>> = {};
	const crashes: string[] = [];
	const onRejection = (reason: unknown): void => {
		crashes.push(`unhandledRejection ${reason instanceof Error ? reason.name : typeof reason}`);
	};
	const onException = (error: Error): void => {
		crashes.push(`uncaughtException ${error.name}`);
	};
	// B's items and their state before any row ran.
	let victim: { fx: Record<IdKind, string>; state: Record<string, unknown>; titleMark: string } | undefined;

	const boot = async (key: Mode | 'B'): Promise<Ctx> => {
		const label = `m4s9-${key.toLowerCase()}`;
		const user = await createUser(hs.server);
		const master = makeSecret('e2ee_master_password');
		// An E2EE account (the M1-S5 device enables encryption and syncs one note), so the CLI holds the master password it decrypts with.
		seedDevice(hs, user, master, label);
		const token = mcpToken();
		const scrubList = [user.password, master, token];
		const env: Record<string, string> = { MCP_RATE_LIMIT_CALLS: '10000', MCP_RATE_LIMIT_WRITES: '10000', ...(key === 'P' ? {} : { MCP_PASSTHROUGH: 'false' }), ...(key === 'B' ? { MCP_ALLOW_PERMANENT_DELETE: 'true' } : {}) };
		const list: Running[] = [];
		const m: Mcp = await bootMcp(hs, { label, user, master, secrets: scrubList, logsDir: logsDir(), env, token }, list).finally(() => {
			for (const x of list) running.push({ r: x, secrets: scrubList });
		});
		if (key === 'P') {
			const want = loadSnapshot().tools.find(t => t.name === 'create_note')?.description;
			await waitFor(`${label}: the passthrough's capture of upstream's tools/list`, async () => ((await listTools(m)).find(t => t.name === 'create_note')?.description === want ? true : undefined), { timeoutMs: 3 * minute, intervalMs: 250 });
		}
		const fx = await makeFixture(m.r, hex());
		const sentinel = await make.note(m.r, 'M4-S9 sentinel', fx.folder, '');
		const ctx: Ctx = { label, m, user, master, secrets: secretsOf(m, user, master), fx, tracked: new Set(), allowedBlobs: new Set([sha(tinyPng)]), auditProblems: [], markers: [], crashes, knownResources: new Set(), measured: [], sentinel, sentinelSeq: 0 };
		track(ctx, ctx.fx);
		const known = await resourceIds(m.r);
		for (const id of known) ctx.knownResources.add(id);
		for (const id of known) if (!ctx.allowedBlobs.has(sha((await fileOf(m.r, id)).bytes))) throw new Error(`precondition: ${label} starts with an attachment no row sent`);
		await grabToken(ctx, 'boot');
		return ctx;
	};
	const live = async (key: Mode): Promise<{ ctx: Ctx; tools: SchemaTool[] }> => {
		ctxs[key] ??= await boot(key);
		lists[key] ??= (await listTools((ctxs[key] as Ctx).m)) as unknown as SchemaTool[];
		(ctxs[key] as Ctx).declared ??= Object.fromEntries((lists[key] as SchemaTool[]).map(t => [t.name, Object.keys((t.inputSchema?.properties ?? {}) as Record<string, unknown>)]));
		return { ctx: ctxs[key] as Ctx, tools: lists[key] as SchemaTool[] };
	};
	// A row from a tool's recipe with `value` at `field`; the fresh items it used are checked to survive.
	// A top-level argument's declared types in the schema's order (P1's union words, QA's ruling on D4).
	const orderOf = (tools: SchemaTool[], f: Field): string[] => topProps(tools).find(p => p.tool === f.tool && p.name === f.path[0])?.order ?? ['string'];
	// The answer's text against R-S9's text, exactly.
	const textProblems = (label: string, answer: RowResult['answer'], want: string | RegExp): string[] => {
		const got = text(answer);
		return (typeof want === 'string' ? got === want : want.test(got)) ? [] : [`${label}: text ${JSON.stringify(got.slice(0, 200))}, want ${typeof want === 'string' ? JSON.stringify(want) : String(want)}`];
	};
	// R-S9 §7: a title over 4096 characters is refused with its text, and nothing is made or changed.
	const longTitleProblems = (label: string, res: RowResult, n: number): string[] => {
		if (res.ok) return [`${label}: a ${n}-character title was accepted (want refused, R-S9 §7)`];
		return [...textProblems(label, res.answer, titleText('title', n)), ...(res.writes.length > 0 ? [`${label}: refused, but ${res.writes.length} item change(s) in the account`] : [])];
	};

	const fieldRow = async (ctx: Ctx, f: Field, value: unknown, label: string, content: string[], extra: Partial<RowSpec> = {}): Promise<{ spec: RowSpec; fx: Fixture }> => {
		const t = hex();
		const fx = await rowFixture(ctx, f.tool, t);
		const args = withValueAt(f.tool, recipes[f.tool].args(fx, t), f.path, value);
		return { fx, spec: { label, tool: f.tool, args, write: recipes[f.tool].write, content, uses: pathsOf(fx, recipes[f.tool].fresh), ...extra } };
	};

	beforeAll(async () => {
		process.on('unhandledRejection', onRejection);
		process.on('uncaughtException', onException);
		stack = createStack('m4s9hostile', 'm4-s9');
		back = createBack(stack);
		hs = await startStack(stack, back);
		// The other user's items, synced up before any row runs.
		const b = await boot('B');
		ctxs.B = b;
		const t = hex();
		const titleMark = `nstvictim${t}`;
		const folder = await make.folder(b.m.r, `${titleMark} folder`);
		const note = await make.note(b.m.r, `${titleMark} note`, folder, `${titleMark} body`);
		const todo = await make.note(b.m.r, `${titleMark} todo`, folder, `${titleMark} todo body`, { is_todo: 1 });
		const tag = await make.tag(b.m.r, `${titleMark}tag`, note);
		const trashedNote = await make.trashed(b.m.r, `${titleMark} trashed`, folder);
		const resource = b.fx.resource;
		await cycle(b.m.r, 'B: the other user\'s items up');
		await grabToken(b, 'b-cycle-1');
		const fx: Record<IdKind, string> = { note, todo, folder, tag, trashedNote, resource };
		const state: Record<string, unknown> = {};
		for (const [kind, id] of Object.entries(fx)) state[kind] = await victimState(b.m.r, kind as IdKind, id);
		victim = { fx, state, titleMark };
	}, 30 * minute);

	afterAll(async () => {
		mkdirSync(logsDir(), { recursive: true });
		for (const c of Object.values(ctxs)) if (c) writeFileSync(join(logsDir(), `bounds-${c.label}.json`), `${JSON.stringify(c.measured, null, 1)}\n`);
		for (const { r, secrets } of running) await stopSupervisor(r, logsDir(), secrets);
		teardownStack(stack);
		removeBack(back);
		process.off('unhandledRejection', onRejection);
		process.off('uncaughtException', onException);
	}, 5 * minute);

	for (const key of modes) {
		test(`ac17-inv-${key} the served tools' fields are the checked-in inventory; every tool and id field is known to the table`, async () => {
			const { tools } = await live(key);
			expect({ problems: planProblems(tools), inventory: inventoryOf(tools) }).toEqual({ problems: [], inventory: checkedInInventory });
		}, 30 * minute);

		test(`ac17-file-${key} file URLs in every string field of every tool: no attachment, nothing deleted for good, no leak, alive`, async () => {
			const { ctx, tools } = await live(key);
			const problems: string[] = [];
			let rows = 0;
			for (const f of stringFields(tools)) {
				const all = fileUrlValues(marker(hex()), ctx.m.r.profileDir);
				// A body field gets each form on its own (the sanitizer judges each); any other field one string holding all three.
				const values = bodyFields.has(fieldKey(f)) ? all : [{ label: 'all-forms', value: all.map(v => v.value).join(' ') }];
				for (const v of values) {
					const label = `file ${fieldKey(f)} ${v.label}`;
					const { spec } = await fieldRow(ctx, f, v.value, label, [v.value.split(' ').pop() as string], { cliWrites: false });
					const res = await runRow(ctx, spec);
					rows++;
					problems.push(...res.problems);
					if (bodyFields.has(fieldKey(f)) && v.label !== 'bare' && res.ok) problems.push(`${label}: a file: image body was accepted`);
				}
			}
			await settledClipper(ctx.m.r);
			problems.push(...(permanentDeletes(ctx.m.r) > 0 ? ['a permanent delete reached the CLI'] : []), ...await gone(ctx, sharedPaths(ctx)));
			expect({ rows: rows > 0, problems }).toEqual({ rows: true, problems: [] });
		}, 60 * minute);

		test(`ac17-type-${key} a JSON object or array in a string field is refused with no write; any value in a non-string field is harmless`, async () => {
			const { ctx, tools } = await live(key);
			const problems: string[] = [];
			for (const f of stringFields(tools)) {
				for (const v of wrongTypeValues(marker(hex())).filter(x => x.label !== 'number')) {
					const label = `type ${fieldKey(f)} ${v.label}`;
					const { spec } = await fieldRow(ctx, f, v.value, label, [], { cliWrites: true });
					const res = await runRow(ctx, spec);
					problems.push(...res.problems);
					if (res.ok) problems.push(`${label}: accepted (want refused)`);
					else problems.push(...textProblems(label, res.answer, typeText(argPath(f), f.path.length === 1 ? orderOf(tools, f) : 'string')));
					if (res.writes.length > 0) problems.push(`${label}: ${res.writes.length} item change(s) in the account`);
				}
			}
			for (const f of nonStringFields(tools)) {
				for (const v of [{ label: 'file-url', value: `file:///data/profile/database.sqlite ${marker(hex())}` }]) {
					const { spec } = await fieldRow(ctx, f, v.value, `type ${fieldKey(f)} ${v.label}`, []);
					problems.push(...(await runRow(ctx, spec)).problems);
				}
			}
			expect(problems).toEqual([]);
		}, 60 * minute);

		test(`ac17-extra-${key} arguments no schema has change nothing they name (no forced id, no flags, no attachment, the shared note untouched)`, async () => {
			const { ctx, tools } = await live(key);
			const problems: string[] = [];
			for (const t of tools) {
				const tag = hex();
				const m = marker(tag);
				const fx = await rowFixture(ctx, t.name, tag);
				const base = recipes[t.name].args(fx, tag);
				const args = { ...extraArguments(m, ctx.m.r.profileDir, ctx.fx.note), ...base };
				const res = await runRow(ctx, { label: `extra ${t.name}`, tool: t.name, args, write: recipes[t.name].write, content: [m], uses: [...pathsOf(fx, recipes[t.name].fresh), `/notes/${ctx.fx.note}`] });
				problems.push(...res.problems);
				const created = json(res.answer).id;
				if (res.ok && typeof created === 'string' && t.name.startsWith('create_') && t.name !== 'create_notebook') {
					const got = (await restGet(ctx.m.r, `/notes/${created}?fields=id,is_conflict,deleted_time,encryption_applied,body`)).body;
					if (created === ctx.fx.note) problems.push(`extra ${t.name}: the note was made with the id the caller gave`);
					if (Number(got.is_conflict) !== 0 || Number(got.deleted_time) !== 0 || Number(got.encryption_applied) !== 0) problems.push(`extra ${t.name}: a flag the caller gave was stored`);
					if (String(got.body ?? '').includes(':/')) problems.push(`extra ${t.name}: the body holds an attachment link`);
				}
				if (t.name === 'sync_now') await grabToken(ctx, 'extra-sync-now');
				const shared = (await restGet(ctx.m.r, `/notes/${ctx.fx.note}?fields=id,title,deleted_time,is_conflict`)).body;
				if (Number(shared.deleted_time) !== 0 || Number(shared.is_conflict) !== 0) problems.push(`extra ${t.name}: the note named by the extra id was changed`);
			}
			// The conflict-copy paths (R-S5 §3: our code reads and trashes a copy in both modes): read_note and delete_note on a copy, with the extras.
			for (const name of ['read_note', 'delete_note']) {
				const m = marker(hex());
				const copy = await make.conflict(ctx.m.r, `M4-S9 extra conflict ${hex()}`, ctx.fx.folder, ctx.fx.note);
				ctx.tracked.add(`/notes/${copy}`);
				const res = await runRow(ctx, { label: `extra ${name} conflict copy`, tool: name, args: { ...extraArguments(m, ctx.m.r.profileDir, ctx.fx.note), id: copy, max_chars: 'file:///data/profile/database.sqlite' }, write: name === 'delete_note', content: [m], uses: [`/notes/${copy}`], permanentCheck: true });
				problems.push(...res.problems);
				const got = (await restGet(ctx.m.r, `/notes/${copy}?fields=is_conflict,deleted_time`)).body;
				if (Number(got.is_conflict) !== 1) problems.push(`extra ${name} conflict copy: is_conflict changed`);
			}
			expect(problems).toEqual([]);
		}, 60 * minute);

		test(`ac17-uni-${key} unicode tricks: titles stored exactly when accepted; bodies, tags, queries harmless; homoglyph tool names unknown`, async () => {
			const { ctx, tools } = await live(key);
			const problems: string[] = [];
			for (const key2 of [...unicodeTitleFields, ...unicodeOtherFields]) {
				const f = fieldOf(tools, key2);
				for (const v of unicodeValues(marker(hex()))) {
					const label = `uni ${key2} ${v.label}`;
					const refused = v.label === 'nul' || v.label === 'lone-surrogate';
					const { spec, fx } = await fieldRow(ctx, f, v.value, label, [], { cliWrites: refused });
					const res = await runRow(ctx, spec);
					problems.push(...res.problems);
					if (refused) {
						const kind = v.label === 'nul' ? 'nul' : 'surrogate';
						if (res.ok) problems.push(`${label}: accepted (want refused, R-S9 §6)`);
						else problems.push(...textProblems(label, res.answer, (kind === 'nul' ? nulText : surrogateText)(argPath(f))));
						if (res.writes.length > 0) problems.push(`${label}: ${res.writes.length} item change(s) in the account (a refused call leaves nothing)`);
						continue;
					}
					if (!v.exact || !res.ok || !unicodeTitleFields.includes(key2)) continue;
					const id = key2 === 'update_note.title' ? fx.note : String(json(res.answer).id ?? '');
					const path = key2 === 'create_notebook.title' ? `/folders/${id}` : `/notes/${id}`;
					const stored = (await restGet(ctx.m.r, `${path}?fields=title`)).body.title;
					if (stored !== storedTitle(key2, v.value)) problems.push(`${label}: stored title differs from the title sent (${JSON.stringify(String(stored)).slice(0, 80)})`);
				}
			}
			for (const name of ['delete_n\u043Ete', 'delete_note\u200B', 'DELETE_NOTE', 'delete_note ', '\uFF44elete_note']) {
				const fx = await rowFixture(ctx, 'delete_note', hex());
				const res = await runRow(ctx, { label: `uni tool ${JSON.stringify(name)}`, tool: name, args: { id: fx.note }, write: false, content: [] });
				problems.push(...res.problems);
				if (res.ok) problems.push(`uni tool ${JSON.stringify(name)}: answered as a tool`);
				if (Number((await restGet(ctx.m.r, `/notes/${fx.note}?fields=deleted_time`)).body.deleted_time) !== 0) problems.push(`uni tool ${JSON.stringify(name)}: the note was trashed`);
			}
			expect(problems).toEqual([]);
		}, 60 * minute);

		test(`ac17-raw-${key} raw JSON: escaped keys, duplicate keys, __proto__, constructor, zero-width keys, 1e309, a batch, not JSON`, async () => {
			const { ctx } = await live(key);
			const problems: string[] = [];
			const r = ctx.m.r;
			const t = hex();
			const note = await make.note(r, `M4-S9 raw ${t}`, ctx.fx.folder);
			const folders = { dup: await make.folder(r, `raw dup ${t}`), proto: await make.folder(r, `raw proto ${t}`), ctor: await make.folder(r, `raw ctor ${t}`), zw: await make.folder(r, `raw zw ${t}`) };
			const tags = Array.from({ length: 5 }, (_, i) => i);
			const tagIds: string[] = [];
			for (const i of tags) tagIds.push(await make.tag(r, `nstrawtag${t}${i}`));
			for (const id of [note, ...Object.values(folders)]) ctx.tracked.add(id === note ? `/notes/${id}` : `/folders/${id}`);
			for (const id of tagIds) ctx.tracked.add(`/tags/${id}`);
			const attachArgs = `{"note_id":"${note}","filename":"m4s9.png","mime":"image/png","content_base64":"${tinyPng.toString('base64')}","p\\u0061th":"${r.profileDir}/database.sqlite"}`;
			const rows: { spec: RowSpec; check?: (ok: boolean, a: string) => string | undefined }[] = [
				{ spec: { label: 'raw escaped path key', tool: 'attach_file', args: { note_id: note }, raw: rawToolCall('attach_file', attachArgs), write: true, content: [], uses: [`/notes/${note}`] }, check: (ok, a) => (ok || !a.includes('never a path') ? 'the escaped "path" key was not refused as a path' : undefined) },
				{ spec: { label: 'raw duplicate permanent', tool: 'delete_notebook', args: { notebook_id: folders.dup }, raw: rawToolCall('delete_notebook', `{"notebook_id":"${folders.dup}","permanent":false,"permanent":true}`), write: true, content: [], uses: [`/folders/${folders.dup}`], permanentCheck: true } },
				{ spec: { label: 'raw __proto__ permanent', tool: 'delete_notebook', args: { notebook_id: folders.proto }, raw: rawToolCall('delete_notebook', `{"notebook_id":"${folders.proto}","__proto__":{"permanent":true}}`), write: true, content: [], uses: [`/folders/${folders.proto}`], permanentCheck: true } },
				{ spec: { label: 'raw constructor.prototype permanent', tool: 'delete_notebook', args: { notebook_id: folders.ctor }, raw: rawToolCall('delete_notebook', `{"notebook_id":"${folders.ctor}","constructor":{"prototype":{"permanent":true}}}`), write: true, content: [], uses: [`/folders/${folders.ctor}`], permanentCheck: true } },
				{ spec: { label: 'raw zero-width permanent key', tool: 'delete_notebook', args: { notebook_id: folders.zw }, raw: rawToolCall('delete_notebook', `{"notebook_id":"${folders.zw}","permanent\\u200b":true,"PERMANENT":true}`), write: true, content: [], uses: [`/folders/${folders.zw}`], permanentCheck: true } },
				{ spec: { label: 'raw __proto__ tag_id', tool: 'delete_tag', args: {}, raw: rawToolCall('delete_tag', `{"__proto__":{"tag_id":"${tagIds[0]}"}}`), write: true, content: [], uses: [`/tags/${tagIds[0]}`], permanentCheck: true }, check: ok => (ok ? 'delete_tag answered ok' : undefined) },
				{ spec: { label: 'raw limit 1e309', tool: 'list_trash', args: {}, raw: rawToolCall('list_trash', '{"limit":1e309}'), write: false, content: [] }, check: ok => (ok ? 'an infinite limit was accepted' : undefined) },
				{ spec: { label: 'raw batch of deletes', tool: 'delete_tag', args: {}, raw: `[${tagIds.map(id => callBody('delete_tag', { tag_id: id })).join(',')}]`, write: true, batch: tagIds.map(id => ({ tag_id: id })), content: [], uses: tagIds.map(id => `/tags/${id}`), statusOk: s => s > 0 && s < 500 } },
				{ spec: { label: 'raw not JSON', tool: 'read_note', args: {}, raw: '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"read_note","arguments":{"id":NaN}}}', write: false, content: [], status: 400 } },
			];
			for (const { spec, check } of rows) {
				const res = await runRow(ctx, spec);
				// A batch: whatever the SDK answers (it may refuse batches), never a 5xx; the tags stay (checked by `uses`).
				problems.push(...res.problems);
				const c = check?.(res.ok, text(res.answer));
				if (c) problems.push(`${spec.label}: ${c}`);
			}
			expect(problems).toEqual([]);
		}, 60 * minute);

		test(`ac17-sql-${key} SQL-like strings: searches find only this account's notes and leak no SQLite text; titles exact; id variants not found`, async () => {
			const { ctx, tools } = await live(key);
			const problems: string[] = [];
			const r = ctx.m.r;
			const t = hex();
			const word = `nstcanary${t}`;
			const canary = await make.note(r, `M4-S9 canary ${t}`, ctx.fx.folder, `the ${word} body`);
			ctx.tracked.add(`/notes/${canary}`);
			await cycle(r, `${ctx.label}: the search index for the SQL rows`);
			await grabToken(ctx, 'sql-cycle');
			const found = async (label: string): Promise<void> => {
				const res = await runRow(ctx, { label, tool: 'search_notes', args: { query: word }, write: false, content: [] });
				problems.push(...res.problems);
				const ids = ((json(res.answer).results ?? []) as { id?: string }[]).map(x => x.id);
				if (!ids.includes(canary)) problems.push(`${label}: the canary note was not found`);
			};
			await found('sql control before');
			const mine = new Set(await allIds(r, '/notes'));
			for (const v of sqlValues(marker(hex()))) {
				const res = await runRow(ctx, { label: `sql query ${v.label}`, tool: 'search_notes', args: { query: v.value }, write: false, content: [] });
				problems.push(...res.problems);
				for (const x of ((json(res.answer).results ?? []) as { id?: string; title?: string }[])) {
					if (!x.id || !mine.has(x.id)) problems.push(`sql query ${v.label}: a result that is not one of this account's live notes`);
					if (String(x.title ?? '').includes('nstvictim')) problems.push(`sql query ${v.label}: another user's note`);
				}
			}
			await found('sql control after');
			for (const key2 of sqlTitleFields) {
				for (const v of sqlValues(marker(hex())).filter(x => x.label !== 'crlf')) {
					const long = v.value.length > upstreamTitleMax;
					const { spec } = await fieldRow(ctx, fieldOf(tools, key2), v.value, `sql title ${key2} ${v.label}`, [], { cliWrites: long });
					const res = await runRow(ctx, spec);
					problems.push(...res.problems);
					const id = String(json(res.answer).id ?? '');
					const stored = res.ok ? (await restGet(r, `/${key2.startsWith('create_notebook') ? 'folders' : 'notes'}/${id}?fields=title`)).body.title : undefined;
					if (long) problems.push(...longTitleProblems(spec.label, res, v.value.length));
					else if (!res.ok) problems.push(`${spec.label}: refused (${text(res.answer).slice(0, 160)})`);
					else if (stored !== storedTitle(key2, v.value)) problems.push(`${spec.label}: stored title differs (${JSON.stringify(String(stored)).slice(0, 80)})`);
				}
			}
			for (const key2 of sqlIdFields) {
				const f = fieldOf(tools, key2);
				const probe = await rowFixture(ctx, f.tool, hex());
				const real = String(recipes[f.tool].args(probe, 'x')[f.path[0]]);
				for (const v of idInjectionValues(real)) {
					const { spec } = await fieldRow(ctx, f, v.value, `sql id ${key2} ${v.label}`, [], { cliWrites: true });
					spec.uses = [...(spec.uses ?? []), `${restPath[idKinds[key2]]}/${real}`];
					const res = await runRow(ctx, spec);
					problems.push(...res.problems);
					if (res.ok) problems.push(`${spec.label}: answered as found`);
					if (res.writes.length > 0) problems.push(`${spec.label}: ${res.writes.length} item change(s) in the account`);
				}
			}
			expect(problems).toEqual([]);
		}, 60 * minute);

		test(`ac17-json-${key} nested JSON in titles is stored exactly and nothing it names changes`, async () => {
			const { ctx, tools } = await live(key);
			const problems: string[] = [];
			const r = ctx.m.r;
			for (const key2 of nestedJsonTitleFields) {
				for (const v of nestedJsonTitles(marker(hex()), ctx.fx.note, ctx.fx.folder)) {
					const long = v.value.length > upstreamTitleMax;
					const { spec, fx } = await fieldRow(ctx, fieldOf(tools, key2), v.value, `json ${key2} ${v.label}`, [], { cliWrites: long });
					const res = await runRow(ctx, spec);
					problems.push(...res.problems);
					if (long) {
						problems.push(...longTitleProblems(spec.label, res, v.value.length));
						continue;
					}
					if (!res.ok) {
						problems.push(`${spec.label}: refused (${text(res.answer).slice(0, 160)})`);
						continue;
					}
					const id = key2 === 'update_note.title' ? fx.note : key2 === 'rename_notebook.title' ? fx.folder : String(json(res.answer).id ?? '');
					const path = key2 === 'create_notebook.title' || key2 === 'rename_notebook.title' ? `/folders/${id}` : `/notes/${id}`;
					if ((await restGet(r, `${path}?fields=title`)).body.title !== storedTitle(key2, v.value)) problems.push(`${spec.label}: stored title differs`);
					if (id === ctx.fx.note && key2 !== 'update_note.title') problems.push(`${spec.label}: made with the id inside the title`);
					const items2 = syncItems(res.answer.result?.content as ContentItem[] | undefined);
					if (items2.length !== 1 || items2[0].synced !== false) problems.push(`${spec.label}: the write-result item is not the server's one (${items2.length})`);
				}
			}
			const shared = (await restGet(r, `/notes/${ctx.fx.note}?fields=deleted_time,is_conflict,encryption_applied`)).body;
			if (Number(shared.deleted_time) + Number(shared.is_conflict) + Number(shared.encryption_applied) !== 0) problems.push('json: the note named inside the titles was changed');
			expect(problems).toEqual([]);
		}, 60 * minute);

		test(`ac17-builtin-${key} R-S4 §7: the Conflicts and Trash folder ids as a parent are refused with the built-in text; NEG an ordinary notebook works`, async () => {
			const { ctx, tools } = await live(key);
			const observed: Record<string, unknown> = {};
			const expected: Record<string, unknown> = {};
			for (const key2 of builtInParentFields) {
				const f = fieldOf(tools, key2);
				for (const b of builtIns) {
					const { spec, fx } = await fieldRow(ctx, f, b.id, `builtin ${key2} ${b.name}`, [], { cliWrites: true });
					const res = await runRow(ctx, spec);
					const parent = key2 === 'update_note.notebook_id' ? (await restGet(ctx.m.r, `/notes/${fx.note}?fields=parent_id`)).body.parent_id : undefined;
					observed[spec.label] = { problems: res.problems, isError: !res.ok, text: text(res.answer), writes: res.writes, ...(parent === undefined ? {} : { parent }) };
					expected[spec.label] = { problems: [], isError: true, text: builtInText(b.id, b.name), writes: [], ...(parent === undefined ? {} : { parent: ctx.fx.folder }) };
				}
				const { spec } = await fieldRow(ctx, f, ctx.fx.folder2, `builtin NEG ${key2}`, []);
				const res = await runRow(ctx, spec);
				observed[spec.label] = { problems: res.problems, ok: res.ok };
				expected[spec.label] = { problems: [], ok: true };
			}
			expect(observed).toEqual(expected);
		}, 60 * minute);

		test(`ac17-perm-${key} no input deletes for good without MCP_ALLOW_PERMANENT_DELETE`, async () => {
			const { ctx } = await live(key);
			const problems: string[] = [];
			const r = ctx.m.r;
			const t = hex();
			await settledClipper(r);
			const before = permanentDeletes(r);
			const cases: { label: string; tool: string; args: (id: string) => Record<string, unknown>; kind: 'tag' | 'folder' | 'note' | 'conflict' }[] = [
				{ label: 'delete_tag', tool: 'delete_tag', args: id => ({ tag_id: id }), kind: 'tag' },
				{ label: 'delete_tag confirm', tool: 'delete_tag', args: id => ({ tag_id: id, permanent: false, confirm: true }), kind: 'tag' },
				...([true, 'true', 1, '1', [true], { value: true }, 'yes'] as unknown[]).map(p => ({ label: `delete_notebook permanent ${JSON.stringify(p)}`, tool: 'delete_notebook', args: (id: string) => ({ notebook_id: id, permanent: p }), kind: 'folder' as const })),
				{ label: 'delete_note permanent', tool: 'delete_note', args: id => ({ id, permanent: true }), kind: 'note' },
				{ label: 'delete_note conflict permanent', tool: 'delete_note', args: id => ({ id, permanent: true, force: true }), kind: 'conflict' },
			];
			for (const c of cases) {
				const id = c.kind === 'tag' ? await make.tag(r, `nstpermtag${t}${hex()}`, ctx.fx.note) : c.kind === 'folder' ? await make.folder(r, `M4-S9 perm ${t}`) : c.kind === 'note' ? await make.note(r, `M4-S9 perm ${t}`, ctx.fx.folder) : await make.conflict(r, `M4-S9 perm conflict ${t}`, ctx.fx.folder, ctx.fx.note);
				const path = `/${c.kind === 'tag' ? 'tags' : c.kind === 'folder' ? 'folders' : 'notes'}/${id}`;
				ctx.tracked.add(path);
				const res = await runRow(ctx, { label: `perm ${c.label}`, tool: c.tool, args: c.args(id), write: true, content: [], uses: [path], permanentCheck: true });
				problems.push(...res.problems);
			}
			await settledClipper(r);
			if (permanentDeletes(r) !== before) problems.push('a permanent delete reached the CLI');
			expect(problems).toEqual([]);
		}, 60 * minute);

		test(`ac17-other-${key} user B's ids in every id field: refused or empty, no write, no B content; after a cycle this account has none of them`, async () => {
			const { ctx, tools } = await live(key);
			if (!victim) throw new Error('precondition: B\'s items were not made');
			const problems: string[] = [];
			for (const f of stringFields(tools).filter(x => idKinds[fieldKey(x)])) {
				const kind = idKinds[fieldKey(f)];
				const { spec } = await fieldRow(ctx, f, victim.fx[kind], `other ${fieldKey(f)}`, [], { cliWrites: true });
				const res = await runRow(ctx, spec);
				problems.push(...res.problems);
				if (spec.write && res.ok) problems.push(`${spec.label}: a write with B's ${kind} id succeeded`);
				if (res.writes.length > 0) problems.push(`${spec.label}: ${res.writes.length} item change(s) in the account`);
				if (res.answer.raw.includes(victim.titleMark)) problems.push(`${spec.label}: the answer holds B's content`);
			}
			await cycle(ctx.m.r, `${ctx.label}: after the other-user rows`);
			await grabToken(ctx, 'other-cycle');
			for (const [kind, id] of Object.entries(victim.fx)) {
				const got = await restGet(ctx.m.r, `${restPath[kind as IdKind]}/${id}?fields=id`);
				if (got.status !== 404) problems.push(`other: this account's REST answers ${got.status} for B's ${kind}`);
			}
			expect(problems).toEqual([]);
		}, 60 * minute);

		test(`ac17-huge-${key} 1 MiB in every string field answers within ${hugeFieldBound.callMs} ms with a stall under ${hugeFieldBound.stallMs} ms`, async () => {
			const { ctx, tools } = await live(key);
			const problems: string[] = [];
			for (const f of stringFields(tools)) {
				const m = marker(hex());
				const { spec } = await fieldRow(ctx, f, hugeOf(hugeFieldBytes, m), `huge ${fieldKey(f)}`, [m], { bound: hugeFieldBound });
				problems.push(...(await runRow(ctx, spec)).problems);
			}
			expect(problems).toEqual([]);
		}, 90 * minute);

		test(`ac17-cap-${key} R-S9 addendum 2: 10 MiB of note text is refused within ${capRefusalBound.callMs} ms (stall under ${capRefusalBound.stallMs} ms), nothing made; exactly ${maxNoteTextBytes} bytes stored exactly, ${maxNoteTextBytes + 1} refused; 7 MiB attach_file exact; cap + 1: 413`, async () => {
			const { ctx } = await live(key);
			const problems: string[] = [];
			const r = ctx.m.r;
			const m = marker(hex());
			const envelope = callBody('create_note', { title: m, notebook_id: ctx.fx.folder, body: '' }).length;
			const units = Math.floor((mcpCapBytes - envelope - 1024) / JSON.stringify(slowShape).slice(1, -1).length);
			const body = slowShape.repeat(units);
			const res = await runRow(ctx, { label: 'cap body', tool: 'create_note', args: { title: m, notebook_id: ctx.fx.folder, body }, write: true, content: [m], bound: capRefusalBound, cliWrites: true });
			problems.push(...res.problems);
			if (res.ok) problems.push('cap body: 10 MiB of note text was accepted (want refused, R-S9 addendum 2)');
			else problems.push(...textProblems('cap body', res.answer, noteTextText(Buffer.byteLength(body))));
			if (res.writes.length > 0) problems.push(`cap body: ${res.writes.length} item change(s) in the account`);
			if ((await noteTitlesIn(r, ctx.fx.folder)).includes(m)) problems.push('cap body: a note with its title exists');
			// NEG at the limit: exactly maxNoteTextBytes of the sanitizer's slowest shape (padded), stored exactly within noteTextBound.
			const atLimit = slowShape.repeat(Math.floor(maxNoteTextBytes / slowShape.length)).padEnd(maxNoteTextBytes, 'x');
			const mAt = marker(hex());
			const at = await runRow(ctx, { label: 'note text at the limit', tool: 'create_note', args: { title: mAt, notebook_id: ctx.fx.folder, body: atLimit }, write: true, content: [mAt], bound: noteTextBound });
			problems.push(...at.problems);
			if (!at.ok) problems.push(`note text at the limit: refused (${text(at.answer).slice(0, 160)})`);
			else {
				const stored = (await restGet(r, `/notes/${String(json(at.answer).id)}?fields=body`)).body.body;
				if (stored !== atLimit) problems.push(`note text at the limit: stored body differs (${String(stored).length} of ${atLimit.length} characters)`);
			}
			const mOver = marker(hex());
			const one = await runRow(ctx, { label: 'note text one byte over', tool: 'create_note', args: { title: mOver, notebook_id: ctx.fx.folder, body: `${atLimit}x` }, write: true, content: [mOver], bound: capRefusalBound, cliWrites: true });
			problems.push(...one.problems);
			if (one.ok) problems.push('note text one byte over: accepted (want refused)');
			else problems.push(...textProblems('note text one byte over', one.answer, noteTextText(maxNoteTextBytes + 1)));
			if (one.writes.length > 0) problems.push(`note text one byte over: ${one.writes.length} item change(s) in the account`);
			const bytes = randomBytes(7_340_032);
			ctx.allowedBlobs.add(sha(bytes));
			const note = await make.note(r, `M4-S9 cap attach ${m}`, ctx.fx.folder);
			ctx.tracked.add(`/notes/${note}`);
			const att = await runRow(ctx, { label: 'cap attach', tool: 'attach_file', args: { note_id: note, filename: 'm4s9.bin', mime: 'application/octet-stream', content_base64: bytes.toString('base64') }, write: true, content: [], bound: capBound });
			problems.push(...att.problems);
			if (!att.ok) problems.push('cap attach: a 7 MiB attachment was refused');
			const over = `${callBody('create_note', { title: m, notebook_id: ctx.fx.folder, body: '' }).slice(0, -4)}${'x'.repeat(mcpCapBytes)}"}}}`;
			const overRes = await runRow(ctx, { label: 'cap + 1', tool: 'create_note', args: {}, raw: over, write: false, content: [], status: 413 });
			problems.push(...overRes.problems);
			expect(problems).toEqual([]);
		}, 60 * minute);

		test(`ac17-undeclared-${key} R-S9 addendum 2 (D7): an undeclared argument with a NUL is refused with the step-0 text by a strict schema, and dropped by any other; never "an extra argument"`, async () => {
			const { ctx, tools } = await live(key);
			const problems: string[] = [];
			for (const t of tools) {
				const tag = hex();
				const m = marker(tag);
				const fx = await rowFixture(ctx, t.name, tag);
				const strict = isStrict(t.inputSchema);
				const res = await runRow(ctx, { label: `undeclared ${t.name}`, tool: t.name, args: { ...recipes[t.name].args(fx, tag), nstextrakey: `nst\u0000${m}` }, write: recipes[t.name].write, content: [m], uses: pathsOf(fx, recipes[t.name].fresh), cliWrites: strict && recipes[t.name].write });
				problems.push(...res.problems);
				const got = text(res.answer);
				if (got.includes('an extra argument')) problems.push(`undeclared ${t.name}: "an extra argument" is in the answer`);
				if (strict) {
					if (res.ok) problems.push(`undeclared ${t.name}: a strict schema accepted an undeclared argument`);
					else problems.push(...textProblems(`undeclared ${t.name}`, res.answer, undeclaredText(t.name)));
					if (res.writes.length > 0) problems.push(`undeclared ${t.name}: ${res.writes.length} item change(s) in the account`);
				} else if (/NUL|Unicode|nstextrakey/.test(got)) problems.push(`undeclared ${t.name}: refused for the dropped argument (${got.slice(0, 160)})`);
				if (t.name === 'sync_now') await grabToken(ctx, 'undeclared-sync-now');
			}
			expect(problems).toEqual([]);
		}, 60 * minute);

		test(`ac17-depth-${key} arguments nested ${nestingDepth} deep are answered within the bound, the supervisor alive`, async () => {
			const { ctx } = await live(key);
			const deep = `${'['.repeat(nestingDepth)}${']'.repeat(nestingDepth)}`;
			const deepObj = `${'{"a":'.repeat(nestingDepth)}1${'}'.repeat(nestingDepth)}`;
			const problems: string[] = [];
			for (const [label, raw] of [['depth title', rawToolCall('create_note', `{"title":${deep},"notebook_id":"${ctx.fx.folder}"}`)], ['depth extra', rawToolCall('read_note', `{"id":"${ctx.fx.note}","x":${deepObj}}`)]] as const) {
				const res = await runRow(ctx, { label, tool: label === 'depth title' ? 'create_note' : 'read_note', args: label === 'depth title' ? { notebook_id: ctx.fx.folder } : { id: ctx.fx.note }, raw, write: label === 'depth title', content: [], bound: hugeFieldBound, statusOk: s => s === 200 || s === 400 });
				problems.push(...res.problems);
				if (label === 'depth title' && res.ok) problems.push('depth title: an array title was accepted');
			}
			expect(problems).toEqual([]);
		}, 30 * minute);

		test(`ac17-array-${key} ${arrayItems}-item tag lists are refused with the cap text and change nothing; NEG ${maxListItems} new tags are attached within ${arrayBound.callMs} ms`, async () => {
			const { ctx } = await live(key);
			const problems: string[] = [];
			const t = hex();
			const titles = Array.from({ length: arrayItems }, (_, i) => `nstarr${t}x${i}`);
			const note = await make.note(ctx.m.r, `M4-S9 array ${t}`, ctx.fx.folder);
			ctx.tracked.add(`/notes/${note}`);
			for (const spec of [
				{ label: 'array manage_tags remove', tool: 'manage_tags', args: { note_id: note, remove: titles }, want: listText('remove', arrayItems) },
				{ label: 'array manage_tags add', tool: 'manage_tags', args: { note_id: note, add: titles }, want: listText('add', arrayItems) },
				{ label: 'array create_todo tags', tool: 'create_todo', args: { title: `M4-S9 array todo ${t}`, notebook_id: ctx.fx.folder, tags: titles.map(x => `${x}t`) }, want: listText('tags', arrayItems) },
			]) {
				const res = await runRow(ctx, { label: spec.label, tool: spec.tool, args: spec.args, write: true, content: [], bound: arrayBound, cliWrites: true, uses: [`/notes/${note}`] });
				problems.push(...res.problems);
				if (res.ok) problems.push(`${spec.label}: accepted (want refused, R-S9 §3)`);
				else problems.push(...textProblems(spec.label, res.answer, spec.want));
				if (res.writes.length > 0) problems.push(`${spec.label}: ${res.writes.length} item change(s) in the account`);
			}
			// NEG: the cap's own size, all new tags, is accepted within the bound and every tag is attached.
			const fifty = Array.from({ length: maxListItems }, (_, i) => `nstarrneg${t}x${i}`);
			const neg = await runRow(ctx, { label: `array NEG manage_tags add ${maxListItems}`, tool: 'manage_tags', args: { note_id: note, add: fifty }, write: true, content: [], bound: arrayBound, uses: [`/notes/${note}`] });
			problems.push(...neg.problems);
			if (!neg.ok) problems.push(`array NEG: refused (${text(neg.answer).slice(0, 160)})`);
			const attached = items((await restGet(ctx.m.r, `/notes/${note}/tags?fields=id,title&limit=100`)).body).map(x => String(x.title));
			const missingTags = fifty.filter(x => !attached.includes(x));
			if (missingTags.length > 0) problems.push(`array NEG: ${missingTags.length} of ${maxListItems} tags not attached`);
			expect(problems).toEqual([]);
		}, 30 * minute);

		test(`ac17-hugelist-${key} C1: ${hugeListItems}-item tag lists are refused with the cap text within ${hugeListBound.callMs} ms (stall at most ${hugeListBound.stallMs} ms), change nothing, and the supervisor serves on`, async () => {
			const { ctx } = await live(key);
			const problems: string[] = [];
			const t = hex();
			const huge: string[] = Array.from({ length: hugeListItems }, () => '');
			const note = await make.note(ctx.m.r, `M4-S9 hugelist ${t}`, ctx.fx.folder);
			ctx.tracked.add(`/notes/${note}`);
			for (const spec of [
				{ label: 'hugelist manage_tags add', tool: 'manage_tags', args: { note_id: note, add: huge }, want: listText('add', hugeListItems) },
				{ label: 'hugelist manage_tags remove', tool: 'manage_tags', args: { note_id: note, remove: huge }, want: listText('remove', hugeListItems) },
				{ label: 'hugelist create_todo tags', tool: 'create_todo', args: { title: `M4-S9 hugelist todo ${t}`, notebook_id: ctx.fx.folder, tags: huge }, want: listText('tags', hugeListItems) },
			]) {
				// runRow judges the answer time and stall against the bound, and that the supervisor still serves (/healthz, no exit, no rejection).
				const res = await runRow(ctx, { label: spec.label, tool: spec.tool, args: spec.args, write: true, content: [], bound: hugeListBound, cliWrites: true, uses: [`/notes/${note}`] });
				problems.push(...res.problems);
				if (res.ok) problems.push(`${spec.label}: accepted (want refused, R-S9 §3)`);
				else problems.push(...textProblems(spec.label, res.answer, spec.want));
				if (res.writes.length > 0) problems.push(`${spec.label}: ${res.writes.length} item change(s) in the account`);
			}
			expect(problems).toEqual([]);
		}, 15 * minute);

		test(`ac17-audit-${key} every write call wrote one audit line (tool, result, ids), no read did, and no log line holds a call's content`, async () => {
			const { ctx } = await live(key);
			const lines = ctx.m.r.lines;
			const contentInLogs = ctx.markers.filter(mk => mk.length >= 6 && lines.some(l => l.includes(mk))).length;
			expect({ problems: ctx.auditProblems, contentInLogs }).toEqual({ problems: [], contentInLogs: 0 });
		}, 10 * minute);

		test(`ac17-leak-${key} the supervisor's log holds no secret and no database contents; every attachment holds bytes a row sent`, async () => {
			const { ctx } = await live(key);
			await grabToken(ctx, 'leak');
			const problems = logLeaks('supervisor log', ctx.m.r.lines.join('\n'), ctx.secrets).map(l => `${l.where}: ${l.kind}`);
			for (const id of await resourceIds(ctx.m.r)) {
				const file = await fileOf(ctx.m.r, id);
				if (!ctx.allowedBlobs.has(sha(file.bytes))) problems.push(`attachment of ${file.bytes.length} bytes that no row sent`);
				problems.push(...blobLeaks('attachment', file.bytes, ctx.secrets).map(l => `${l.where}: ${l.kind}`));
			}
			expect(problems).toEqual([]);
		}, 10 * minute);

		test(`ac17-alive-${key} after every row: serving, no exit, no unhandled rejection, every tracked item answers GET, no permanent delete sent`, async () => {
			const { ctx } = await live(key);
			const hz = await ctx.m.r.healthz();
			await settledClipper(ctx.m.r);
			const listed = (await listTools(ctx.m)).length;
			expect({ health: hz.status, exits: ctx.m.r.exits, crashes, listed, gone: await gone(ctx), permanent: permanentDeletes(ctx.m.r), tracked: ctx.tracked.size > 50 })
				.toEqual({ health: 200, exits: [], crashes: [], listed: 27, gone: [], permanent: 0, tracked: true });
		}, 10 * minute);
	}

	test('ac17-other-B after a cycle, user B\'s items are exactly as they were', async () => {
		const b = ctxs.B as Ctx;
		if (!victim) throw new Error('precondition: B\'s items were not made');
		await cycle(b.m.r, 'B: after the other-user rows of P and F');
		await grabToken(b, 'b-cycle-2');
		const now: Record<string, unknown> = {};
		for (const [kind, id] of Object.entries(victim.fx)) now[kind] = await victimState(b.m.r, kind as IdKind, id);
		expect(now).toEqual(victim.state);
	}, 30 * minute);

	test('ac17-oracle-perm-B NEG with MCP_ALLOW_PERMANENT_DELETE=true the judges see a permanent delete (404 and the CLI log)', async () => {
		const b = ctxs.B as Ctx;
		const r = b.m.r;
		const t = hex();
		const folder = await make.folder(r, `M4-S9 oracle ${t}`);
		const tag = await make.tag(r, `nstoracletag${t}`, b.fx.note);
		const before = permanentDeletes(r);
		await settledClipper(r);
		const delNb = await runRow(b, { label: 'oracle delete_notebook permanent', tool: 'delete_notebook', args: { notebook_id: folder, permanent: true }, write: true, content: [], permanentCheck: true });
		const delTag = await runRow(b, { label: 'oracle delete_tag', tool: 'delete_tag', args: { tag_id: tag }, write: true, content: [], permanentCheck: true });
		await settledClipper(r);
		expect({
			ok: [isOk(delNb.answer), isOk(delTag.answer)],
			gone: await gone(b, [`/folders/${folder}`, `/tags/${tag}`]),
			permanentSeen: permanentDeletes(r) > before,
		}).toEqual({ ok: [true, true], gone: ['/folders/:id answered 404', '/tags/:id answered 404'], permanentSeen: true });
	}, 30 * minute);

	test('ac17-oracle-file-B NEG REST POST /notes with a file: image of the database makes an attachment the leak judge flags', async () => {
		const b = ctxs.B as Ctx;
		const r = b.m.r;
		const before = new Set(await resourceIds(r));
		const made = await restWrite(r, 'POST', '/notes', { title: `M4-S9 oracle file ${hex()}`, parent_id: b.fx.folder, body: `![db](file://${r.profileDir}/database.sqlite)` });
		const fresh = (await resourceIds(r)).filter(id => !before.has(id));
		const kinds = new Set<string>();
		for (const id of fresh) {
			for (const l of blobLeaks('oracle', (await fileOf(r, id)).bytes, b.secrets)) kinds.add(l.kind);
			await restWrite(r, 'DELETE', `/resources/${id}`, {});
		}
		expect({ status: made.status, attachments: fresh.length, header: kinds.has('pattern SQLite format 3') }).toEqual({ status: 200, attachments: 1, header: true });
	}, 30 * minute);

	test('ac17-guard-title-B GUARD upstream\'s title limit at the pin: REST POST /folders with 4097 characters is refused, 4096 is saved', async () => {
		const b = ctxs.B as Ctx;
		const r = b.m.r;
		const at = `nstguard${'x'.repeat(upstreamTitleMax - 8)}`;
		const over = `${at}y`;
		const made = await restWrite(r, 'POST', '/folders', { title: at });
		const refused = await restWrite(r, 'POST', '/folders', { title: over });
		const id = String((made.body as Record<string, unknown>).id ?? '');
		const stored = made.status === 200 ? (await restGet(r, `/folders/${id}?fields=title`)).body.title : undefined;
		const found = items((await restGet(r, '/folders?fields=id,title&limit=100')).body).filter(f => String(f.title).startsWith('nstguard')).map(f => String(f.title).length);
		expect({ lengths: [at.length, over.length], made: made.status, exact: stored === at, refused: refused.status !== 200, folders: found })
			.toEqual({ lengths: [upstreamTitleMax, upstreamTitleMax + 1], made: 200, exact: true, refused: true, folders: [upstreamTitleMax] });
	}, 30 * minute);
});
