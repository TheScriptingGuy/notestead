// The attachment, trash, revision and conflict tools (ADR-0004 Decision 3 rows, R-S5): our own REST tools on every transport; upstream's `/mcp` has none of
// them at the pin. Rules: one tool call is one `withApi` call; refusals of the arguments alone run before it (`attachTrashPrecheck`); an item is probed before
// it is changed; an encrypted item is refused (M4-AC22); every text is ours; nothing here empties the trash (R-S5 §1).
import { DataApiHttpError } from 'data-api-client';
import type { ApiAccess, DataApiClient, DataApiResponse } from 'data-api-client';
import { partialRefusal } from './bodyGuard.ts';
import { allItems, encryptedListText, encryptedText, failure } from './encryptedGuard.ts';
import { json, requireString, shown } from './fallback.ts';
import { PartialSuccess, ToolError } from './sdkServer.ts';
import type { ToolResult } from './sdkServer.ts';
import type { SanitizerOptions } from './sanitizer.ts';
import { isItemId } from './toolTable.ts';

type Args = Record<string, unknown>;
type Run = (args: Args, api: ApiAccess) => Promise<ToolResult>;

// R-M4 §6 (L35): the default and the maximum of MCP_MAX_ATTACHMENT_BYTES. Base64 of this fits MCP's 10 MiB request cap.
export const defaultMaxAttachmentBytes = 7_340_032;
export const restoredItemsTitle = 'Restored items';
const defaultLimit = 50;
const maxLimit = 100;

const nothing = ' Nothing was changed.';
const pathText = `Unknown argument "path": attach_file takes the file's content in content_base64, never a path.${nothing}`;
const filenameText = `filename must be a file name of 1 to 255 characters, without / \\ [ ] < > or control characters.${nothing}`;
const mimeText = `mime must be a media type of the form type/subtype (for example image/png), at most 255 characters.${nothing}`;
const insertText = `insert must be "append" or "prepend".${nothing}`;
const base64Text = `content_base64 is not valid base64.${nothing}`;
const tooLargeText = (bytes: number, cap: number): string => `The attachment is ${bytes} bytes; this Notestead server accepts at most ${cap} bytes through MCP (MCP_MAX_ATTACHMENT_BYTES). Add larger files in a Joplin app.${nothing}`;
const invalidCursorText = (tool: string): string => `Invalid cursor: call ${tool} without a cursor to start from the beginning.`;
const notInTrashText = (kind: 'Note' | 'Notebook', id: string): string => `${kind} ${id} is not in the trash.${nothing}`;

// RFC 6838 token characters on both sides of one slash, at most 255 in all: a shape check; the stored type is decided upstream by the file name.
const mimeShape = /^[A-Za-z0-9][A-Za-z0-9!#$&^_.+-]*\/[A-Za-z0-9][A-Za-z0-9!#$&^_.+-]*$/;
// Standard, padded RFC 4648 base64: no whitespace, no `data:` prefix, no URL-safe alphabet.
const base64Shape = /^[A-Za-z0-9+/]*={0,2}$/;
// eslint-disable-next-line no-control-regex
const controlCharacters = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/;
const forbiddenInName = /[/\\[\]<>]/;

const missing = (name: string): string => `Missing "${name}" parameter.${nothing}`;
const isString = (value: unknown): value is string => typeof value === 'string' && value !== '';

const decodedLength = (base64: string): number => (base64.length / 4) * 3 - (base64.endsWith('==') ? 2 : base64.endsWith('=') ? 1 : 0);

// The body attach_file writes (QA's I8): the link at the end after a blank line (one more newline after a trailing one), or at the start.
export const linkOf = (filename: string, resourceId: string): string => `![${filename}](:/${resourceId})`;
export const bodyWithLink = (body: string, link: string, insert: 'append' | 'prepend'): string => {
	if (body === '') return link;
	if (insert === 'prepend') return `${link}\n\n${body}`;
	return `${body}${body.endsWith('\n') ? '\n' : '\n\n'}${link}`;
};

// Paging of the three lists (I16): `{items, next_cursor}`, the cursor opaque (a position we issued, for this tool).
const cursorOf = (tool: string, offset: number): string => Buffer.from(JSON.stringify({ t: tool, o: offset })).toString('base64url');
const offsetOf = (tool: string, cursor: unknown): number | undefined => {
	if (cursor === undefined || cursor === null) return 0;
	if (typeof cursor !== 'string' || !/^[A-Za-z0-9_-]{1,100}$/.test(cursor)) return undefined;
	try {
		const parsed = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')) as { t?: unknown; o?: unknown };
		return parsed.t === tool && Number.isSafeInteger(parsed.o) && (parsed.o as number) >= 0 ? parsed.o as number : undefined;
	} catch {
		return undefined;
	}
};
const limitText = `"limit" must be a whole number from 1 to ${maxLimit}.`;

// Before `withApi` (R-M4 §4): refusals the arguments decide on their own.
export const attachTrashPrecheck = (name: string, args: Args, maxAttachmentBytes: number): string | undefined => {
	switch (name) {
	case 'attach_file': {
		if (Object.hasOwn(args, 'path')) return pathText;
		for (const required of ['note_id', 'content_base64']) if (!isString(args[required])) return missing(required);
		if (typeof args.mime !== 'string') return missing('mime');
		if (typeof args.filename !== 'string') return missing('filename');
		const filename = args.filename;
		if (filename === '' || [...filename].length > 255 || forbiddenInName.test(filename) || controlCharacters.test(filename)) return filenameText;
		const mime = args.mime;
		if (mime.length > 255 || !mimeShape.test(mime)) return mimeText;
		if (args.insert !== undefined && args.insert !== null && args.insert !== 'append' && args.insert !== 'prepend') return insertText;
		const content = args.content_base64 as string;
		if (content.length % 4 !== 0 || !base64Shape.test(content)) return base64Text;
		const bytes = decodedLength(content);
		return bytes > maxAttachmentBytes ? tooLargeText(bytes, maxAttachmentBytes) : undefined;
	}
	case 'list_trash':
	case 'list_conflicts':
	case 'list_note_revisions': {
		if (name === 'list_note_revisions' && !isString(args.note_id)) return missing('note_id');
		const { limit, cursor } = args;
		if (limit !== undefined && limit !== null && (typeof limit !== 'number' || !Number.isInteger(limit) || limit < 1 || limit > maxLimit)) return limitText;
		if (cursor !== undefined && cursor !== null && offsetOf(name, cursor) === undefined) return invalidCursorText(name);
		return undefined;
	}
	case 'restore_from_trash':
		return isString(args.id) ? undefined : missing('id');
	default:
		return undefined;
	}
};

const s = (text: string): Record<string, unknown> => ({ type: 'string', description: text });
const paging = (what: string): Record<string, unknown> => ({
	limit: { type: 'integer', minimum: 1, maximum: maxLimit, description: `Items per page (1 to ${maxLimit}, default ${defaultLimit}).` },
	cursor: s(`The next_cursor of the previous page of ${what}; omit it for the first page.`),
});
const obj = (properties: Record<string, unknown>, required: string[] = [], closed = false): Record<string, unknown> => ({ type: 'object', properties, ...(required.length ? { required } : {}), ...(closed ? { additionalProperties: false } : {}) });

export const attachTrashDescriptors: Record<string, { description: string; inputSchema: Record<string, unknown> }> = {
	attach_file: {
		description: `Attach a file to a note: the file's content goes in content_base64 (standard base64, up to the server's limit, 7 MiB at most); a path is never accepted. The file becomes an attachment (its stored type comes from the file name's extension) and a Markdown link to it, ![filename](:/id), is added to the end of the note (insert: "append", the default) or the start (insert: "prepend"). The result names the attachment id and the type as stored.`,
		inputSchema: obj({
			note_id: s('The note id.'),
			filename: s('The attachment\'s file name, 1 to 255 characters, with an extension such as .png; no / \\ [ ] < > or control characters.'),
			mime: s('The content type, type/subtype (for example image/png). Joplin decides the stored type from the file name; the result reports it.'),
			content_base64: s('The file content, standard padded base64.'),
			insert: { type: 'string', enum: ['append', 'prepend'], description: 'Where the link goes in the note body (default append).' },
		}, ['note_id', 'filename', 'mime', 'content_base64'], true),
	},
	list_trash: { description: 'List the notes and notebooks in the trash (notes trashed with a notebook included), newest deletion first: id, type (note or notebook), title, parent_id and deleted_time. Emptying the trash is not available through MCP.', inputSchema: obj(paging('list_trash')) },
	restore_from_trash: {
		description: 'Restore a note or a notebook from the trash. A note comes back to its notebook; if that notebook is in the trash too, it and its trashed parents are restored first. Other notes that were trashed with it stay in the trash. A note whose notebook no longer exists goes to a notebook called "Restored items". Restoring a notebook restores the notebooks and notes inside it.',
		inputSchema: obj({ id: s('The id of a trashed note or notebook; see list_trash.') }, ['id']),
	},
	list_note_revisions: {
		description: 'List the saved revisions of a note (metadata only: id, parent_id, item_updated_time, created_time; no text). Revisions are made by Joplin apps, not by this server. Restoring a revision is not supported; open the note in a Joplin app to do that.',
		inputSchema: obj({ note_id: s('The note id.'), ...paging('list_note_revisions') }, ['note_id']),
	},
	list_conflicts: { description: 'List the conflict copies Joplin made when two devices edited a note at the same time: id, title, conflict_original_id (the note it competes with), parent_id and updated_time; no text. Read a copy with read_note, and delete one with delete_note (it goes to the trash).', inputSchema: obj(paging('list_conflicts')) },
};

const num = (value: unknown): number => (typeof value === 'number' && Number.isFinite(value) ? value : 0);
const maxDepth = 1000;

export const createAttachTrashTools = (client: DataApiClient, sanitizer: SanitizerOptions): Record<string, Run> => {
	const ok = (method: string, path: string, response: DataApiResponse): DataApiResponse => {
		if (response.status < 200 || response.status >= 300) throw failure(method, path, response.status, response);
		return response;
	};
	const getItem = async (api: ApiAccess, path: string, fields: string): Promise<Record<string, unknown> | null> => {
		const response = await client.get(api, path, { fields });
		if (response.status === 404) return null;
		return ok('GET', path, response).json as Record<string, unknown>;
	};
	const page = (tool: string, args: Args, rows: Record<string, unknown>[]): { items: Record<string, unknown>[]; next_cursor: string | null } => {
		const offset = offsetOf(tool, args.cursor) ?? 0;
		const limit = typeof args.limit === 'number' ? args.limit : defaultLimit;
		return { items: rows.slice(offset, offset + limit), next_cursor: offset + limit < rows.length ? cursorOf(tool, offset + limit) : null };
	};
	const withEncryptedCount = (result: ToolResult, listed: Record<string, unknown>[], encrypted: (row: Record<string, unknown>) => boolean, kind: 'items' | 'notes'): ToolResult => {
		const n = listed.filter(encrypted).length;
		return n > 0 ? { ...result, content: [...result.content, { type: 'text', text: encryptedListText(n, kind) }] } : result;
	};
	const byId = (a: Record<string, unknown>, b: Record<string, unknown>): number => (String(a.id) < String(b.id) ? -1 : String(a.id) > String(b.id) ? 1 : 0);

	const attachFile: Run = async (args, api) => {
		const noteId = requireString(args, 'note_id');
		const filename = requireString(args, 'filename');
		const mime = requireString(args, 'mime');
		const insert = args.insert === 'prepend' ? 'prepend' : 'append';
		const data = Buffer.from(requireString(args, 'content_base64'), 'base64');
		const note = isItemId(noteId) ? await getItem(api, `/notes/${noteId}`, 'id,body,deleted_time,is_conflict') : null;
		if (!note || note.is_conflict === 1 || num(note.deleted_time) > 0) throw new ToolError(`Note not found: ${shown(noteId)}`);
		const stored = String(note.body ?? '');
		// R-S7 §1: judged before anything is created, with a stand-in id of the same shape (a `:/id` target is always allowed).
		const refused = partialRefusal(stored, bodyWithLink(stored, linkOf(filename, '0'.repeat(32)), insert), sanitizer);
		if (refused !== undefined) throw new ToolError(refused);
		const created = ok('POST', '/resources', await client.postMultipart(api, '/resources', { props: { title: filename }, file: { name: filename, mime, data } })).json as Record<string, unknown> | undefined;
		if (!created || !isItemId(created.id)) throw new DataApiHttpError('POST', '/resources', 200);
		const resourceId = created.id;
		const link = linkOf(filename, resourceId);
		try {
			ok('PUT', '/notes/:id', await client.put(api, `/notes/${noteId}`, { body: bodyWithLink(stored, link, insert) }));
		} catch (error) {
			// R-S7 §2 (M4-AC24): the attachment exists and is kept; the text says how to finish.
			throw new PartialSuccess(error, reason => `Attachment ${resourceId} was created, but it was not added to note ${noteId}: ${reason}. Call update_note with id ${noteId} and append ${link} to add it.`, resourceId);
		}
		// The type upstream stored, which comes from the file name and not from `mime` (R-S5 §2).
		return json({ resource_id: resourceId, note_id: noteId, filename, mime: typeof created.mime === 'string' && created.mime !== '' ? created.mime : mime, size: data.length, markdown: link });
	};

	const listTrash: Run = async (args, api) => {
		const notes = await allItems(client, api, '/notes', { fields: 'id,title,parent_id,deleted_time,encryption_applied', include_deleted: 1, include_conflicts: 1 });
		const folders = await allItems(client, api, '/folders', { fields: 'id,title,parent_id,deleted_time,encryption_applied', include_deleted: 1 });
		const rows = [...notes.map(n => ({ n, type: 'note' })), ...folders.map(n => ({ n, type: 'notebook' }))]
			.filter(({ n }) => isItemId(n.id) && num(n.deleted_time) > 0)
			.map(({ n, type }) => ({ id: n.id, type, title: n.title ?? '', parent_id: n.parent_id ?? '', deleted_time: num(n.deleted_time), encrypted: n.encryption_applied === 1 }))
			.sort((a, b) => (b.deleted_time - a.deleted_time) || byId(a, b));
		const shownPage = page('list_trash', args, rows);
		const result = json({ items: shownPage.items.map(({ encrypted: _encrypted, ...item }) => item), next_cursor: shownPage.next_cursor });
		return withEncryptedCount(result, shownPage.items, row => row.encrypted === true, 'items');
	};

	const listConflicts: Run = async (args, api) => {
		const all = await allItems(client, api, '/notes', { fields: 'id,title,parent_id,updated_time,conflict_original_id,is_conflict,deleted_time,encryption_applied', include_conflicts: 1 });
		const rows = all.filter(n => isItemId(n.id) && n.is_conflict === 1 && !(num(n.deleted_time) > 0)).sort((a, b) => (num(b.updated_time) - num(a.updated_time)) || byId(a, b));
		const shownPage = page('list_conflicts', args, rows);
		const result = json({
			items: shownPage.items.map(n => ({ id: n.id, title: n.title ?? '', conflict_original_id: n.conflict_original_id ?? '', parent_id: n.parent_id ?? '', updated_time: num(n.updated_time) })),
			next_cursor: shownPage.next_cursor,
		});
		return withEncryptedCount(result, shownPage.items, row => row.encryption_applied === 1, 'notes');
	};

	const listNoteRevisions: Run = async (args, api) => {
		const noteId = requireString(args, 'note_id');
		const note = isItemId(noteId) ? await getItem(api, `/notes/${noteId}`, 'id') : null;
		if (!note) throw new ToolError(`Note not found: ${shown(noteId)}`);
		// No diff and no cipher text is asked for: only the metadata. An encrypted revision's item_id is inside its cipher text, so it can't match (L30).
		const all = await allItems(client, api, '/revisions', { fields: 'id,parent_id,item_type,item_id,item_updated_time,created_time' });
		const rows = all.filter(r => r.item_type === 1 && r.item_id === noteId && isItemId(r.id)).sort((a, b) => (num(b.item_updated_time) - num(a.item_updated_time)) || byId(a, b));
		const shownPage = page('list_note_revisions', args, rows);
		return json({
			items: shownPage.items.map(r => ({ id: r.id, parent_id: r.parent_id ?? '', item_updated_time: num(r.item_updated_time), created_time: num(r.created_time) })),
			next_cursor: shownPage.next_cursor,
		});
	};

	// ---- restore_from_trash (I11, I12) ----

	const folderFields = 'id,parent_id,deleted_time,encryption_applied';
	// The restoring PUT: a note keeps its stored `user_updated_time` (REST would set it to now), as upstream's restoreItems saves without a timestamp.
	const restoreNotePatch = (note: Record<string, unknown>, parent?: string): Record<string, unknown> => ({
		deleted_time: 0, ...(parent === undefined ? {} : { parent_id: parent }), ...(typeof note.user_updated_time === 'number' ? { user_updated_time: note.user_updated_time } : {}),
	});

	// The trashed notebooks above `start` (a notebook id), outermost first. A live ancestor is skipped. The first id that is not there ends the walk.
	const trashedAncestors = async (api: ApiAccess, start: string): Promise<{ chain: Record<string, unknown>[]; parentMissing: boolean }> => {
		const up: Record<string, unknown>[] = [];
		let cursor = start;
		let parentMissing = false;
		const seen = new Set<string>();
		for (let depth = 0; cursor !== '' && depth < maxDepth && !seen.has(cursor); depth++) {
			seen.add(cursor);
			const folder = isItemId(cursor) ? await getItem(api, `/folders/${cursor}`, folderFields) : null;
			if (!folder) {
				parentMissing = depth === 0;
				break;
			}
			if (folder.encryption_applied === 1) throw new ToolError(encryptedText('Notebook', cursor));
			if (num(folder.deleted_time) > 0) up.push(folder);
			cursor = String(folder.parent_id ?? '');
		}
		return { chain: up.reverse(), parentMissing };
	};

	// getRestoreFolder (upstream services/trash/index.ts): a live top-level notebook titled "Restored items", else a new one.
	const restoreFolder = async (api: ApiAccess): Promise<string> => {
		const folders = await allItems(client, api, '/folders', { fields: 'id,title,parent_id,deleted_time' });
		const found = folders.find(f => f.title === restoredItemsTitle && String(f.parent_id ?? '') === '' && !(num(f.deleted_time) > 0) && isItemId(f.id));
		if (found) return String(found.id);
		const created = ok('POST', '/folders', await client.post(api, '/folders', { title: restoredItemsTitle, parent_id: '' })).json as Record<string, unknown> | undefined;
		if (!created || !isItemId(created.id)) throw new DataApiHttpError('POST', '/folders', 200);
		return created.id;
	};

	type Step = { kind: 'note' | 'notebook'; id: string; put: () => Promise<void> };

	const restoreFromTrash: Run = async (args, api) => {
		const id = requireString(args, 'id');
		const steps: Step[] = [];
		const folderStep = (folder: Record<string, unknown>): Step => ({
			kind: 'notebook', id: String(folder.id),
			put: async () => {
				ok('PUT', '/folders/:id', await client.put(api, `/folders/${String(folder.id)}`, { deleted_time: 0 }));
			},
		});
		let restoredTo: string | undefined;
		const note = isItemId(id) ? await getItem(api, `/notes/${id}`, 'id,parent_id,deleted_time,encryption_applied,user_updated_time') : null;
		if (note) {
			if (note.encryption_applied === 1) throw new ToolError(encryptedText('Note', id));
			if (!(num(note.deleted_time) > 0)) throw new ToolError(notInTrashText('Note', id));
			const { chain, parentMissing } = await trashedAncestors(api, String(note.parent_id ?? ''));
			for (const folder of chain) steps.push(folderStep(folder));
			if (parentMissing) {
				// Nothing has been written yet: the notebook is found or made when its step runs, after the ancestors (there are none here).
				steps.push({
					kind: 'note', id,
					put: async () => {
						const target = await restoreFolder(api);
						restoredTo = target;
						ok('PUT', '/notes/:id', await client.put(api, `/notes/${id}`, restoreNotePatch(note, target)));
					},
				});
			} else {
				steps.push({
					kind: 'note', id,
					put: async () => {
						ok('PUT', '/notes/:id', await client.put(api, `/notes/${id}`, restoreNotePatch(note)));
					},
				});
			}
		} else {
			const folder = isItemId(id) ? await getItem(api, `/folders/${id}`, folderFields) : null;
			if (!folder) throw new ToolError(`Note or notebook not found: ${shown(id)}`);
			if (folder.encryption_applied === 1) throw new ToolError(encryptedText('Notebook', id));
			if (!(num(folder.deleted_time) > 0)) throw new ToolError(notInTrashText('Notebook', id));
			const { chain } = await trashedAncestors(api, String(folder.parent_id ?? ''));
			for (const ancestor of chain) steps.push(folderStep(ancestor));
			// The subtree, parents before children: the notebook, its trashed notes, then each trashed sub-notebook the same way.
			const folders = await allItems(client, api, '/folders', { fields: folderFields, include_deleted: 1 });
			const notes = await allItems(client, api, '/notes', { fields: 'id,parent_id,deleted_time,encryption_applied,user_updated_time', include_deleted: 1 });
			const visit = (node: Record<string, unknown>, depth: number): void => {
				steps.push(folderStep(node));
				const nodeId = String(node.id);
				for (const n of notes) {
					if (String(n.parent_id ?? '') !== nodeId || !(num(n.deleted_time) > 0) || n.encryption_applied === 1 || !isItemId(n.id)) continue;
					steps.push({
						kind: 'note', id: n.id,
						put: async () => {
							ok('PUT', '/notes/:id', await client.put(api, `/notes/${String(n.id)}`, restoreNotePatch(n)));
						},
					});
				}
				if (depth >= maxDepth) return;
				for (const child of folders) if (String(child.parent_id ?? '') === nodeId && num(child.deleted_time) > 0 && child.encryption_applied !== 1 && isItemId(child.id) && child.id !== nodeId) visit(child, depth + 1);
			};
			visit(folder, 0);
		}
		const restored: string[] = [];
		for (const step of steps) {
			try {
				await step.put();
				restored.push(step.id);
			} catch (error) {
				if (restored.length === 0) throw error;
				const failed = step;
				throw new PartialSuccess(error, reason => `Items ${restored.join(', ')} were restored from the trash, but ${failed.kind} ${failed.id} was not: ${reason}. Call restore_from_trash with id ${failed.id} again.`);
			}
		}
		const result = json({ id, type: note ? 'note' : 'notebook', restored });
		return restoredTo === undefined ? result : { ...result, content: [...result.content, { type: 'text', text: `Note ${id} was restored to the notebook "${restoredItemsTitle}" (${restoredTo}), because its notebook no longer exists.` }] };
	};

	return { attach_file: attachFile, list_trash: listTrash, restore_from_trash: restoreFromTrash, list_note_revisions: listNoteRevisions, list_conflicts: listConflicts };
};
