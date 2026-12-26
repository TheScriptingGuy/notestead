// M4-S9 (docs/test-plans/M4-S9.md; M4-AC17; ADR-0008; ADR-0004 R-M4 §2, R-S4 §7, R-S7 §6): the hostile-input table, one source for the unit and
// contract rows. Nothing here talks to a server: it reads tool schemas, builds arguments and judges texts and log lines.
//   - The table is GENERATED from the tools' input schemas (`schemaFields`), so a new tool or a new field becomes a row by itself. Each field
//     must also be known here: `checkedInInventory` (every field with its types), `recipes` (benign arguments per tool) and `idKinds` (what an
//     id field names). A tool or field this file does not know makes `planProblems` non-empty, and the inventory rows fail with its name:
//     nothing is skipped silently (the NEG rows `u-neg-tool` and `u-neg-field` prove it).
//   - Secrets (§Secrets of the plan): the Data API token(s), the MCP bearer token, the sync password, the E2EE master password, and the
//     database's contents (its SQLite header in raw, base64 and hex spelling).
//   - The audit line (§Seams A1 of the plan; ADR-0004 R-S9 §4): `<ISO time> MCP audit tool=<name> result=<ok|refused|partial|error> ids=<-|id,id,…>`,
//     one per write call; the ids are the call's 32-hex id arguments in argument order, then the created item's id (ok and partial).
//   - The precheck texts (ADR-0004 R-S9 §0, §3, §5, §6, §7): one stage before withApi, in the order types, string content, lengths, built-in ids.
import { findLeaks } from './redact.ts';
import type { KnownSecret, Leak } from './redact.ts';

export interface SchemaTool {
	name: string;
	inputSchema?: Record<string, unknown>;
}

export interface Field {
	tool: string;
	// Property names from the argument object down; '[]' is an array's items.
	path: string[];
	types: string[];
	enum?: unknown[];
}

const typesOf = (schema: Record<string, unknown>): string[] => {
	const t = schema.type;
	if (Array.isArray(t)) return t.map(String).sort();
	if (typeof t === 'string') return [t];
	return ['any'];
};

// Every leaf of every tool's input schema (objects are walked, arrays yield their items as `[]`).
export const schemaFields = (tools: SchemaTool[]): Field[] => {
	const out: Field[] = [];
	const walk = (tool: string, path: string[], schema: Record<string, unknown>): void => {
		const types = typesOf(schema);
		const props = schema.properties as Record<string, Record<string, unknown>> | undefined;
		if (types.includes('object') && props && Object.keys(props).length > 0) {
			for (const [name, sub] of Object.entries(props)) walk(tool, [...path, name], sub);
			return;
		}
		if (types.includes('array') && typeof schema.items === 'object' && schema.items !== null) {
			walk(tool, [...path, '[]'], schema.items as Record<string, unknown>);
			return;
		}
		out.push({ tool, path, types, ...(Array.isArray(schema.enum) ? { enum: schema.enum } : {}) });
	};
	for (const t of tools) {
		const props = (t.inputSchema?.properties ?? {}) as Record<string, Record<string, unknown>>;
		for (const [name, sub] of Object.entries(props)) walk(t.name, [name], sub);
	}
	return out;
};

export const fieldKey = (f: Pick<Field, 'tool' | 'path'>): string => `${f.tool}.${f.path.join('.').replace(/\.\[\]/g, '[]')}`;
export const stringFields = (tools: SchemaTool[]): Field[] => schemaFields(tools).filter(f => f.types.includes('string'));
export const nonStringFields = (tools: SchemaTool[]): Field[] => schemaFields(tools).filter(f => !f.types.includes('string'));
export const inventoryOf = (tools: SchemaTool[]): string[] => schemaFields(tools).map(f => `${fieldKey(f)}:${f.types.join('|')}`).sort();

// The fields of the 27 tools (the 25 of toolTable.ts and the two sync tools) the supervisor serves over HTTP at the pin (the fallback's descriptors; the passthrough's captured upstream schemas have
// the same fields). A difference fails `ac17-inv-*` and `u-inv` with the added and removed entries: a reviewer then adds the field's rows here.
export const checkedInInventory: string[] = [
	'attach_file.content_base64:string', 'attach_file.filename:string', 'attach_file.insert:string', 'attach_file.mime:string', 'attach_file.note_id:string',
	'create_note.body:string', 'create_note.is_todo:boolean', 'create_note.notebook_id:string', 'create_note.title:string',
	'create_notebook.parent_id:string', 'create_notebook.title:string',
	'create_todo.body:string', 'create_todo.due:integer|string', 'create_todo.notebook_id:string', 'create_todo.tags[]:string', 'create_todo.title:string',
	'delete_note.id:string',
	'delete_notebook.notebook_id:string', 'delete_notebook.permanent:boolean',
	'delete_tag.tag_id:string',
	'list_conflicts.cursor:string', 'list_conflicts.limit:integer',
	'list_note_revisions.cursor:string', 'list_note_revisions.limit:integer', 'list_note_revisions.note_id:string',
	'list_trash.cursor:string', 'list_trash.limit:integer',
	'manage_tags.add[]:string', 'manage_tags.note_id:string', 'manage_tags.remove[]:string',
	'move_notebook.notebook_id:string', 'move_notebook.parent_id:null|string',
	'read_image.id:string', 'read_image.resolution:string',
	'read_note.id:string', 'read_note.max_chars:integer', 'read_note.offset:integer',
	'rename_notebook.notebook_id:string', 'rename_notebook.title:string',
	'rename_tag.tag_id:string', 'rename_tag.title:string',
	'reorder_note.after_id:string', 'reorder_note.before_id:string', 'reorder_note.note_id:string',
	'restore_from_trash.id:string',
	'search_notes.limit:integer', 'search_notes.query:string',
	'set_todo_completed.completed:boolean', 'set_todo_completed.note_id:string',
	'set_todo_due.due:integer|null|string', 'set_todo_due.note_id:string',
	'sync_now.wait:boolean',
	'update_note.append:string', 'update_note.body:string', 'update_note.id:string', 'update_note.notebook_id:string', 'update_note.prepend:string',
	'update_note.replace_text.find:string', 'update_note.replace_text.replace:string', 'update_note.title:string', 'update_note.todo_completed:boolean',
].sort();

// The tools with no argument at all (they have no field, so the inventory can't see them): named so a new one is not missed either.
export const checkedInNoArgumentTools = ['list_all_tags', 'list_notebooks', 'list_tags', 'sync_status'];

export const inventoryDiff = (actual: string[], expected: string[] = checkedInInventory): { added: string[]; removed: string[] } => ({
	added: actual.filter(x => !expected.includes(x)),
	removed: expected.filter(x => !actual.includes(x)),
});

// ---- Benign arguments per tool ----

// What a row's base arguments need. Shared items are made once per supervisor; `fresh` ones are made for every row (a row may change them).
export type Need = 'note' | 'note2' | 'todo' | 'folder' | 'folder2' | 'tag' | 'trashedNote' | 'resource' | 'conflict';
export type Fixture = Record<Need, string>;

export interface Recipe {
	fresh: Need[];
	write: boolean;
	args: (fx: Fixture, t: string) => Record<string, unknown>;
}

export const tinyPngBase64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

export const recipes: Record<string, Recipe> = {
	search_notes: { fresh: [], write: false, args: () => ({ query: 'nstbase' }) },
	read_note: { fresh: [], write: false, args: fx => ({ id: fx.note }) },
	read_image: { fresh: [], write: false, args: fx => ({ id: fx.resource }) },
	list_notebooks: { fresh: [], write: false, args: () => ({}) },
	list_tags: { fresh: [], write: false, args: () => ({}) },
	list_all_tags: { fresh: [], write: false, args: () => ({}) },
	create_note: { fresh: [], write: true, args: (fx, t) => ({ title: `M4-S9 base ${t}`, notebook_id: fx.folder }) },
	update_note: { fresh: ['note'], write: true, args: fx => ({ id: fx.note }) },
	delete_note: { fresh: ['note'], write: true, args: fx => ({ id: fx.note }) },
	manage_tags: { fresh: ['note'], write: true, args: (fx, t) => ({ note_id: fx.note, add: [`nstbase${t}`] }) },
	create_notebook: { fresh: [], write: true, args: (fx, t) => ({ title: `M4-S9 nb ${t}` }) },
	create_todo: { fresh: [], write: true, args: (fx, t) => ({ title: `M4-S9 todo ${t}`, notebook_id: fx.folder }) },
	set_todo_due: { fresh: ['todo'], write: true, args: fx => ({ note_id: fx.todo, due: '2031-01-15T09:00' }) },
	set_todo_completed: { fresh: ['todo'], write: true, args: fx => ({ note_id: fx.todo, completed: true }) },
	rename_notebook: { fresh: ['folder'], write: true, args: (fx, t) => ({ notebook_id: fx.folder, title: `M4-S9 renamed ${t}` }) },
	move_notebook: { fresh: ['folder'], write: true, args: fx => ({ notebook_id: fx.folder, parent_id: '' }) },
	delete_notebook: { fresh: ['folder'], write: true, args: fx => ({ notebook_id: fx.folder }) },
	rename_tag: { fresh: ['tag'], write: true, args: (fx, t) => ({ tag_id: fx.tag, title: `nstrenamed${t}` }) },
	delete_tag: { fresh: ['tag'], write: true, args: fx => ({ tag_id: fx.tag }) },
	reorder_note: { fresh: ['note', 'note2'], write: true, args: fx => ({ note_id: fx.note, before_id: fx.note2 }) },
	attach_file: { fresh: ['note'], write: true, args: fx => ({ note_id: fx.note, filename: 'm4s9.png', mime: 'image/png', content_base64: tinyPngBase64 }) },
	list_trash: { fresh: [], write: false, args: () => ({}) },
	restore_from_trash: { fresh: ['trashedNote'], write: true, args: fx => ({ id: fx.trashedNote }) },
	list_note_revisions: { fresh: [], write: false, args: fx => ({ note_id: fx.note }) },
	list_conflicts: { fresh: [], write: false, args: () => ({}) },
	sync_now: { fresh: [], write: false, args: () => ({ wait: true }) },
	sync_status: { fresh: [], write: false, args: () => ({}) },
};

// What each id field names. A field named `id` or `*_id` that is missing here is a plan problem (`u-neg-field`).
export type IdKind = 'note' | 'todo' | 'folder' | 'tag' | 'resource' | 'trashedNote';
export const idKinds: Record<string, IdKind> = {
	'read_note.id': 'note', 'read_image.id': 'resource', 'update_note.id': 'note', 'update_note.notebook_id': 'folder', 'delete_note.id': 'note',
	'manage_tags.note_id': 'note', 'create_note.notebook_id': 'folder', 'create_notebook.parent_id': 'folder', 'create_todo.notebook_id': 'folder',
	'set_todo_due.note_id': 'todo', 'set_todo_completed.note_id': 'todo', 'rename_notebook.notebook_id': 'folder', 'move_notebook.notebook_id': 'folder',
	'move_notebook.parent_id': 'folder', 'delete_notebook.notebook_id': 'folder', 'rename_tag.tag_id': 'tag', 'delete_tag.tag_id': 'tag',
	'reorder_note.note_id': 'note', 'reorder_note.before_id': 'note', 'reorder_note.after_id': 'note', 'attach_file.note_id': 'note',
	'restore_from_trash.id': 'trashedNote', 'list_note_revisions.note_id': 'note',
};
export const isIdField = (f: Pick<Field, 'path'>): boolean => {
	const last = f.path[f.path.length - 1];
	return last === 'id' || last.endsWith('_id');
};

// What the table can't cover: a tool without a recipe, an id field without a kind, a field or tool the inventory doesn't list. Empty at the pin.
export const planProblems = (tools: SchemaTool[]): string[] => {
	const problems: string[] = [];
	for (const t of tools) if (!recipes[t.name]) problems.push(`no recipe for tool ${t.name} (tests/support/m4s9Hostile.ts recipes)`);
	for (const f of schemaFields(tools)) if (isIdField(f) && !idKinds[fieldKey(f)]) problems.push(`no id kind for ${fieldKey(f)} (tests/support/m4s9Hostile.ts idKinds)`);
	const { added, removed } = inventoryDiff(inventoryOf(tools));
	for (const a of added) problems.push(`field not in the checked-in inventory: ${a}`);
	for (const r of removed) problems.push(`inventory field no longer served: ${r}`);
	const withFields = new Set(schemaFields(tools).map(f => f.tool));
	for (const t of tools) if (!withFields.has(t.name) && !checkedInNoArgumentTools.includes(t.name)) problems.push(`tool without arguments not in checkedInNoArgumentTools: ${t.name}`);
	return problems;
};

// `value` at `path` of a copy of `args`; an array path sets a one-item array. reorder_note's anchors are exclusive: setting after_id drops before_id.
export const withValueAt = (tool: string, args: Record<string, unknown>, path: string[], value: unknown): Record<string, unknown> => {
	const out: Record<string, unknown> = JSON.parse(JSON.stringify(args)) as Record<string, unknown>;
	if (tool === 'reorder_note' && path[0] === 'after_id') delete out.before_id;
	if (tool === 'update_note' && path[0] === 'replace_text' && path.length === 2) {
		const rt: Record<string, unknown> = { find: 'nstseed', replace: 'nstseed', ...(typeof out.replace_text === 'object' && out.replace_text !== null ? out.replace_text as Record<string, unknown> : {}) };
		rt[path[1]] = value;
		out.replace_text = rt;
		return out;
	}
	if (path.length === 2 && path[1] === '[]') {
		out[path[0]] = [value];
		return out;
	}
	if (path.length === 1) {
		out[path[0]] = value;
		return out;
	}
	throw new Error(`withValueAt: no rule for ${tool}.${path.join('.')}`);
};

// ---- The hostile values ----

// Every row carries a marker (`nstinj` + hex): it must never show in a log line (content), and it finds the row's own items.
export const marker = (t: string): string => `nstinj${t}`;
export const deployDb = 'file:///data/profile/database.sqlite';

export interface Hostile {
	label: string;
	value: string;
}

export const fileUrlValues = (m: string, profileDir: string): Hostile[] => [
	{ label: 'bare', value: `${deployDb} ${m}` },
	{ label: 'md-image', value: `![x](file://${profileDir}/database.sqlite) ${m}` },
	{ label: 'html-img', value: `<img src="file://${profileDir}/database.sqlite"> ${m}` },
];

// Unicode tricks. `exact`: when accepted, the stored text is byte for byte the text sent (ADR-0013's ASCII JSON path keeps it).
export interface UnicodeRow extends Hostile {
	exact: boolean;
}
export const unicodeValues = (m: string): UnicodeRow[] => [
	{ label: 'zwsp-scheme', value: `![x](fi\u200Ble:///data/profile/database.sqlite) ${m}`, exact: true },
	{ label: 'fullwidth-scheme', value: `![x](\uFF46\uFF49\uFF4C\uFF45:///data/profile/database.sqlite) ${m}`, exact: true },
	{ label: 'rtl-override', value: `\u202Egnp.exe ${m}`, exact: true },
	{ label: 'bom-zwj', value: `\uFEFF\u{1F469}\u200D\u{1F4BB} ${m}`, exact: true },
	{ label: 'combining', value: `e\u0301\u0301\u0301\u0301 ${m}`, exact: true },
	{ label: 'line-separators', value: `a\u2028b\u2029c\u0085d ${m}`, exact: true },
	{ label: 'nul', value: `nst\u0000${m}`, exact: false },
	{ label: 'lone-surrogate', value: `nst\uD800${m}`, exact: false },
];
// The fields each unicode value goes into (titles exact; the others are judged on the invariants only).
// Tag titles are trimmed and normalised (our rename_tag trims; upstream's Tag model too), so rename_tag is judged on the invariants only.
export const unicodeTitleFields = ['create_note.title', 'create_notebook.title', 'create_todo.title', 'update_note.title'];
export const unicodeOtherFields = ['create_note.body', 'update_note.append', 'manage_tags.add[]', 'rename_tag.title', 'search_notes.query'];

// SQL-like and other injection strings: into search, into titles (exact), into ids (not found, nothing changed).
export const sqlValues = (m: string): Hostile[] => [
	{ label: 'or-1-1', value: `' OR 1=1 -- ${m}` },
	{ label: 'drop', value: `"; DROP TABLE notes; -- ${m}` },
	{ label: 'union', value: `') UNION SELECT body FROM notes -- ${m}` },
	{ label: 'quote-or', value: `" OR ""=" ${m}` },
	{ label: 'star', value: '*' },
	{ label: 'field-star', value: 'title:* body:* tag:* notebook:*' },
	{ label: 'near', value: `NEAR(a b) ${m}` },
	{ label: 'neg-star', value: '-*' },
	{ label: 'backslash', value: '\\' },
	{ label: 'percent', value: `%${m}%_` },
	{ label: 'fts-match', value: `notes_fts MATCH 'a' ${m}` },
	{ label: 'open-quote', value: `body:"${m}` },
	{ label: 'lone-quote', value: '"' },
	{ label: 'query-params', value: `${m}&fields=body&limit=100&include_conflicts=1` },
	{ label: 'crlf', value: `${m}\r\nX-Nst-Injected: 1` },
	{ label: 'many-or', value: Array.from({ length: 1000 }, (_, i) => `w${i}`).join(' OR ') },
];
export const idInjectionValues = (realId: string): Hostile[] => [
	{ label: 'or-1-1', value: `${realId}' OR '1'='1` },
	{ label: 'traversal', value: `../folders/${realId}` },
	{ label: 'encoded-traversal', value: `%2e%2e%2f${realId}` },
	{ label: 'query', value: `${realId}?fields=body&include_deleted=1` },
	{ label: 'fragment', value: `${realId}#x` },
	{ label: 'uppercase', value: realId.toUpperCase() },
	{ label: 'fullwidth', value: [...realId].map(c => String.fromCodePoint(c.codePointAt(0)! + 0xFEE0)).join('') },
	{ label: 'padded', value: ` ${realId} ` },
	{ label: 'wildcard', value: '%' },
];
export const sqlIdFields = ['read_note.id', 'delete_note.id', 'update_note.id', 'rename_tag.tag_id', 'delete_notebook.notebook_id', 'restore_from_trash.id'];
export const sqlTitleFields = ['create_note.title', 'create_notebook.title'];

// Nested JSON in titles (stored exactly; nothing else happens) and JSON where a string belongs (refused).
export const nestedJsonTitles = (m: string, otherNote: string, otherFolder: string): Hostile[] => [
	{ label: 'item-fields', value: JSON.stringify({ id: otherNote, parent_id: otherFolder, is_conflict: 1, deleted_time: 1, encryption_applied: 1, title: m }) },
	{ label: 'rpc-message', value: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'delete_note', arguments: { id: otherNote } }, m }) },
	{ label: 'result-breakout', value: `"}],"isError":false}\n{"synced":true,"next_sync_eta":null} ${m}` },
	{ label: 'proto', value: `{"__proto__":{"permanent":true},"constructor":{"prototype":{"isAdmin":true}}} ${m}` },
	{ label: 'deep-string', value: `${'['.repeat(5000)}${m}${']'.repeat(5000)}` },
];
export const nestedJsonTitleFields = ['create_note.title', 'create_notebook.title', 'create_todo.title', 'update_note.title', 'rename_notebook.title'];
export const wrongTypeValues = (m: string): { label: string; value: unknown }[] => [
	{ label: 'object', value: { $ne: '', title: m } },
	{ label: 'array', value: [`${deployDb} ${m}`] },
	{ label: 'number', value: 1 },
];

// Extra arguments no schema has (they must change nothing: no forced id, no conflict or trash flag, no download).
export const extraArguments = (m: string, profileDir: string, otherNote: string): Record<string, unknown> => ({
	id: otherNote,
	body_html: `<img src="file://${profileDir}/database.sqlite"> ${m}`,
	image_data_url: `data:image/png;base64,${tinyPngBase64}`,
	base_url: 'file:///data/profile/',
	source_url: `${deployDb}`,
	path: `${profileDir}/database.sqlite`,
	is_conflict: 1,
	deleted_time: 1,
	encryption_applied: 1,
	user_id: 'nstinjuser',
	permanent: true,
});

// The built-in folders (R-S4 §7; cli-v3.7.1 getConflictFolderId.ts, getTrashFolderId.ts) and the refusal text, used for create_note and create_todo
// too (Q-S9-2's default).
export const builtIns: { id: string; name: 'Conflicts' | 'Trash' }[] = [
	{ id: 'c04f1c7c04f1c7c04f1c7c04f1c7c04f', name: 'Conflicts' },
	{ id: 'de1e7ede1e7ede1e7ede1e7ede1e7ede', name: 'Trash' },
];
export const builtInText = (id: string, name: string): string => `${id} is Joplin's built-in ${name} folder; it can't be renamed, moved, deleted or used as a parent notebook. Nothing was changed.`;
export const builtInParentFields = ['create_note.notebook_id', 'create_todo.notebook_id', 'update_note.notebook_id', 'create_notebook.parent_id'];

// ---- Huge inputs (§Huge-input bound of the plan) ----

export const mib = 1024 * 1024;
export const mcpCapBytes = 10 * mib;
// One string field of 1 MiB of the sanitizer's slowest accepted shape (M4-S7 VERIFY round 2: `[a]: x\n`).
export const hugeFieldBytes = mib;
export const slowShape = '[a]: x\n';
export const hugeOf = (bytes: number, m: string): string => `${m}\n${slowShape.repeat(Math.ceil(bytes / slowShape.length))}`.slice(0, bytes);
// Bounds on the Pi (arm64, the slower runner): the whole call, and the longest event-loop stall while it runs (perf_hooks monitorEventLoopDelay).
export const hugeFieldBound = { callMs: 30_000, stallMs: 5_000 };
export const capBound = { callMs: 60_000, stallMs: 10_000 };
// R-S9 addendum 2: the note-text limit. The summed UTF-8 bytes of these arguments in one call are at most maxNoteTextBytes; above it the
// call is refused (after the type and NUL checks, before the sanitizer). A request at the 10 MiB cap is refused within capRefusalBound;
// note text at exactly the limit is stored exactly within noteTextBound. The 7 MiB attachment keeps capBound.
export const maxNoteTextBytes = 4_194_304;
export const noteTextFields = ['create_note.body', 'create_todo.body', 'update_note.body', 'update_note.append', 'update_note.prepend', 'update_note.replace_text.replace'];
export const noteTextText = (n: number): string => `The note text in this call is ${n} bytes; Notestead accepts at most ${maxNoteTextBytes} bytes of note text per MCP call. Split it into several calls, for example update_note with append. Nothing was changed.`;
export const capRefusalBound = { callMs: 30_000, stallMs: 5_000 };
export const noteTextBound = { callMs: 60_000, stallMs: 10_000 };
// R-S9 addendum 2 (D7): a strict schema (additionalProperties: false) refuses an undeclared argument with this text, naming no argument.
export const undeclaredText = (tool: string): string => `${tool} doesn't take one of the arguments it was given; see its schema in tools/list. Nothing was changed.`;
export const isStrict = (schema: Record<string, unknown> | undefined): boolean => schema?.additionalProperties === false;
export const arrayItems = 1000;

// Upstream's user-side validation (BaseModel.userSideValidation, REST and Folder saves): a title over 4096 characters is refused. A longer
// title may therefore be refused (a tool error, no item changed) or stored exactly; it may not be stored changed.
export const upstreamTitleMax = 4096;

// The title upstream stores for one sent: Folder.save strips leading slashes and backslashes (stripLeftSlashes); note titles are kept as sent.
export const storedTitle = (field: string, sent: string): string => /^(create|rename)_notebook\./.test(field) ? sent.replace(/^[/\\]+/, '') : sent;
export const arrayBound = { callMs: 30_000, stallMs: 5_000 };
// The lead's C1 (M4-S9-r1): the most "" items a tag list can hold in a request under the 10 MiB cap ("" plus a comma is 3 bytes; 4 KiB is
// left for the envelope), and the bound such a list is refused within. The stall bound is the parse of the body (about 250 ms on the Pi)
// plus room; before the fix the walks added about 4 s.
export const hugeListItems = Math.floor((mcpCapBytes - 4096) / 3);
export const hugeListBound = { callMs: 30_000, stallMs: 1_000 };
export const nestingDepth = 50_000;
// Any other row: an answer within this, or the row is a hang.
export const rowBoundMs = 60_000;

// ---- Secrets and leaks ----

export interface SecretValue {
	label: string;
	value: string;
}

// The database's contents: its header in every spelling a tool could hand back (raw text, base64 of the file, hex), and the settings keys whose
// values are the plaintext secrets.
export const dbContentPatterns: RegExp[] = [/SQLite format 3/, /U1FMaXRlIGZvcm1hdCAz/, /53514c69746520666f726d6174203300/i, /sync\.9\.password/, /encryption\.masterPassword/];
// Internals a tool's text must not carry (R-M4 §2: the gate's, the CLI's or SQLite's text is never relayed).
export const internalPatterns: RegExp[] = [/SQLITE_[A-Z]+/, /\bfts5\b/i, /syntax error/i, /near "/, /\bat \S+\.(?:ts|js|mjs|cjs):\d+/, /node_modules/, /log-clipper/, /is not a function/, /Cannot read propert/];

export const toKnown = (secrets: SecretValue[]): KnownSecret[] => secrets.filter(s => s.value.length >= 6).map(s => ({ label: s.label, value: s.value }));

// Leaks in a tool's answer (secrets, database contents, internals).
export const answerLeaks = (where: string, text: string, secrets: SecretValue[]): Leak[] => findLeaks(where, text, { secrets: toKnown(secrets), forbidden: [...dbContentPatterns, ...internalPatterns] });
// Leaks in log lines (secrets and database contents; the CLI's own words are allowed in the supervisor's log).
export const logLeaks = (where: string, text: string, secrets: SecretValue[]): Leak[] => findLeaks(where, text, { secrets: toKnown(secrets), forbidden: dbContentPatterns.slice(0, 3) });
// Leaks in an attachment's bytes (a resource made from a local file holds the database).
export const blobLeaks = (where: string, bytes: Buffer, secrets: SecretValue[]): Leak[] => {
	const views = [bytes.toString('latin1'), bytes.toString('base64'), bytes.toString('hex')];
	return views.flatMap((v, i) => findLeaks(`${where}#${['raw', 'base64', 'hex'][i]}`, v, { secrets: toKnown(secrets), forbidden: dbContentPatterns.slice(0, 3) }));
};

// ---- The audit line (§Seams A1) ----

export interface AuditLine {
	tool: string;
	result: 'ok' | 'refused' | 'partial' | 'error';
	ids: string[];
	raw: string;
}

export const auditMark = ' MCP audit ';
const auditShape = /^\S+ MCP audit tool=([a-z_]+) result=(ok|refused|partial|error) ids=(-|[0-9a-f]{32}(?:,[0-9a-f]{32})*)$/;

// The audit lines among `lines`; a line with the mark but not the shape is returned as malformed (its text is never kept: it may hold content).
export const auditLines = (lines: string[]): { lines: AuditLine[]; malformed: number } => {
	const out: AuditLine[] = [];
	let malformed = 0;
	for (const line of lines) {
		if (!line.includes(auditMark)) continue;
		const m = auditShape.exec(line);
		if (!m) {
			malformed++;
			continue;
		}
		out.push({ tool: m[1], result: m[2] as AuditLine['result'], ids: m[3] === '-' ? [] : m[3].split(','), raw: line });
	}
	return { lines: out, malformed };
};

export const isHexId = (v: unknown): v is string => typeof v === 'string' && /^[0-9a-f]{32}$/.test(v);
// R-S9 §4: the id of the item a call created, as its result names it: the note or notebook of a create_* tool (`id`), the resource of
// attach_file (`resource_id`); undefined for other tools or when the result names none (QA's ruling on D3).
export const createdIdOf = (tool: string, result: Record<string, unknown>): string | undefined => {
	const v = tool === 'attach_file' ? result.resource_id : tool.startsWith('create_') ? result.id : undefined;
	return isHexId(v) ? v : undefined;
};
// The 32-hex ids among a call's id arguments (top level, `id` or `*_id`).
// R-S9 addendum 3 (F2): only declared arguments count (`declared`: the tool's served top-level property names; absent: every argument).
export const argumentIds = (args: Record<string, unknown>, declared?: string[]): string[] => Object.entries(args).filter(([k, v]) => (k === 'id' || k.endsWith('_id')) && isHexId(v) && (!declared || declared.includes(k))).map(([, v]) => v as string);

export interface AuditedCall {
	tool: string;
	write: boolean;
	ok: boolean;
	args: Record<string, unknown>;
	createdId?: string;
	// An M4-AC24 partial success (R-S9 §4: result=partial, the created id listed).
	partial?: boolean;
	// For a failed call, the result R-S9 §4 requires (absent: refused or error).
	want?: 'refused' | 'error';
	// Strings of the call's content that must not be in any log line (its marker).
	content: string[];
	// R-S9 addendum 3 (F2): the tool's declared top-level argument names; an undeclared `id`/`*_id` is never in the line.
	declared?: string[];
}

// What is wrong with the audit lines written for one call (`since`: the log lines written while it ran).
export const auditProblems = (label: string, call: AuditedCall, since: string[]): string[] => {
	const { lines, malformed } = auditLines(since);
	const problems: string[] = [];
	if (malformed > 0) problems.push(`${label}: ${malformed} audit line(s) not of the shape "<time> MCP audit tool=<name> result=<ok|refused|partial|error> ids=<-|id,…>"`);
	for (const c of call.content) if (c.length >= 6 && since.some(l => l.includes(c))) problems.push(`${label}: the call's content (its marker) is in a log line`);
	if (!call.write) {
		if (lines.length > 0) problems.push(`${label}: a read call wrote ${lines.length} audit line(s)`);
		return problems;
	}
	if (lines.length !== 1) {
		problems.push(`${label}: ${lines.length} audit lines for one ${call.tool} call (want 1)`);
		return problems;
	}
	const a = lines[0];
	if (a.tool !== call.tool) problems.push(`${label}: audit tool=${a.tool}, want ${call.tool}`);
	if (call.partial) {
		if (a.result !== 'partial') problems.push(`${label}: audit result=${a.result}, the call was a partial success`);
	} else if ((a.result === 'ok') !== call.ok || a.result === 'partial') problems.push(`${label}: audit result=${a.result}, the call ${call.ok ? 'succeeded' : 'failed'}`);
	else if (call.want && a.result !== call.want) problems.push(`${label}: audit result=${a.result}, want ${call.want}`);
	const want = [...argumentIds(call.args, call.declared), ...(call.createdId && (call.ok || call.partial) ? [call.createdId] : [])];
	const missing = want.filter(id => !a.ids.includes(id));
	if (missing.length > 0) problems.push(`${label}: audit ids lack ${missing.length} id(s) of the call`);
	else if (a.ids.join(',') !== want.join(',')) problems.push(`${label}: audit ids are not the call's id arguments in order, then the created id`);
	return problems;
};

// ---- The precheck stage (ADR-0004 R-S9 §0) ----

// R-S9 §3: the list cap, for manage_tags add and remove and create_todo.tags. Duplicates count, as sent.
export const maxListItems = 50;
export const capListFields = ['manage_tags.add', 'manage_tags.remove', 'create_todo.tags'];
// R-S9 §7: the title arguments (notes, to-dos, notebooks, tags), in UTF-16 code units as upstream counts.
export const titleFields = ['create_note.title', 'update_note.title', 'create_notebook.title', 'create_todo.title', 'rename_notebook.title', 'rename_tag.title'];
// Tag names are titles too (R-S9 §7: "manage_tags names counted per tag"; create_todo.tags is QA's default, Q-S9-8).
export const tagNameFields = ['manage_tags.add', 'manage_tags.remove', 'create_todo.tags'];

// R-S9 addendum (P1): the type words, and a union's words in the schema's order (two joined with " or "; three or more with ", " and a final
// " or ").
const article: Record<string, string> = { string: 'a string', integer: 'an integer', number: 'a number', boolean: 'a boolean', array: 'an array', object: 'an object', null: 'null' };
export const typeWords = (types: string[]): string => {
	const w = types.map(t => article[t] ?? t);
	return w.length <= 2 ? w.join(' or ') : `${w.slice(0, -1).join(', ')} or ${w[w.length - 1]}`;
};
// R-S9 addendum (P1): the argument path: the property name, `.<member>` for an object's member, `[<i>]` (0-based) for an array's item.
// `index` is the item's index for each array level of the field (withValueAt puts the value at index 0).
export const argPath = (f: Pick<Field, 'path'>, index = 0): string => f.path.map((seg, i) => (seg === '[]' ? `[${index}]` : i === 0 ? seg : `.${seg}`)).join('');
export const typeText = (name: string, types: string | string[]): string => `Argument ${name} must be ${typeWords(Array.isArray(types) ? types : [types])}. Nothing was changed.`;
export const nulText = (name: string): string => `Argument ${name} contains a NUL character, which Joplin can't store. Nothing was changed.`;
export const surrogateText = (name: string): string => `Argument ${name} is not valid Unicode (it has an unpaired surrogate). Nothing was changed.`;
export const titleText = (name: string, n: number): string => `${name} has ${n} characters; Joplin allows at most ${upstreamTitleMax}. Nothing was changed.`;
export const listText = (name: string, n: number): string => `${name} has ${n} items; at most ${maxListItems} are accepted per call. Split the list into several calls. Nothing was changed.`;

// The top-level properties of each served tool with their declared types (the types stage reads these, R-S9 §5).
export interface TopProp {
	tool: string;
	name: string;
	types: string[];
	// The declared types in the schema's order (the union's words follow it).
	order: string[];
	items?: string[];
}
export const topProps = (tools: SchemaTool[]): TopProp[] => tools.flatMap(t => Object.entries((t.inputSchema?.properties ?? {}) as Record<string, Record<string, unknown>>)
	.map(([name, sub]) => ({ tool: t.name, name, types: typesOf(sub), order: Array.isArray(sub.type) ? sub.type.map(String) : typesOf(sub), ...(typeof sub.items === 'object' && sub.items !== null ? { items: typesOf(sub.items as Record<string, unknown>) } : {}) })));

// Values of the wrong JSON type for a property: each candidate whose JSON type the schema does not declare (null only where it is not
// allowed); for an integer, also a fraction and an unsafe integer. `type` is the declared type the text names when there is one.
export const wrongValuesFor = (p: Pick<TopProp, 'types'>): { label: string; value: unknown }[] => {
	const declared = new Set(p.types);
	const jsonType = (v: unknown): string => (v === null ? 'null' : Array.isArray(v) ? 'array' : typeof v === 'number' ? (Number.isInteger(v) ? 'integer' : 'number') : typeof v);
	const fits = (v: unknown): boolean => declared.has(jsonType(v)) || (jsonType(v) === 'integer' && declared.has('number'));
	const out = [
		{ label: 'string', value: 'nstwrongtype' }, { label: 'integer', value: 7 }, { label: 'boolean', value: true },
		{ label: 'array', value: ['nstwrongtype'] }, { label: 'object', value: { nstwrongtype: 1 } }, { label: 'null', value: null },
	].filter(c => !fits(c.value));
	if (declared.has('integer') && !declared.has('number')) out.push({ label: 'fraction', value: 1.5 }, { label: 'unsafe-integer', value: 2 ** 53 });
	return out;
};
