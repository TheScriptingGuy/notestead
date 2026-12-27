// The REST fallback (ADR-0004 Decision 2, R-S2 §8, §9): the ten tools through the Data API, for when upstream's `/mcp` is off or does
// not answer, and for stdio. Rules:
//   - One tool call is one `withApi` call; every request here goes through `data-api-client` with that call's access.
//   - SECURITY: `POST /notes` never carries a body (the route downloads `file:` and `http(s):` images). A note is created with its
//     metadata, and its body goes by `PUT /notes/:id` (M4-AC22's sibling rule, fb01).
//   - A result's text is ours: constants with only the caller's ids in them, or the Data API's data. A CLI error body never reaches a
//     result (R-S2 §9): a 404 is "not found" in our words, any other failure is thrown for the caller's mapper.
import { DataApiHttpError } from './data-api-client/index.ts';
import type { ApiAccess, DataApiClient, DataApiResponse } from './data-api-client/index.ts';
import { parseDue } from './due.ts';
import { allItems, encryptedListItem, encryptedText, failure } from './encryptedGuard.ts';
import { partialRefusal } from './bodyGuard.ts';
import { PartialSuccess, ToolError } from './sdkServer.ts';
import type { SanitizerOptions } from './sanitizer.ts';
import { changesBody, computeUpdatedBody, isPartial } from './updateBody.ts';
import type { ToolResult } from './sdkServer.ts';
import { isItemId } from './toolTable.ts';

export const imageCapBytes = 5 * 1024 * 1024;
export const imageTooLargeText = (bytes: number): string => `This image is ${bytes} bytes; the REST fallback can't resize images and returns at most 5 MiB. Open it in Joplin, or use the passthrough.`;
export const notAnImageText = (id: string): string => `Resource ${id} is not an image`;
const imageMimes = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp']);

type Args = Record<string, unknown>;
type Run = (args: Args, api: ApiAccess) => Promise<ToolResult>;

export const json = (value: unknown): ToolResult => ({ content: [{ type: 'text', text: JSON.stringify(value) }] });
// A caller's id in one of our texts: shortened, so a huge argument is not echoed whole.
export const shown = (value: unknown): string => String(value).slice(0, 100);

export const requireString = (args: Args, name: string): string => {
	const value = args[name];
	if (typeof value !== 'string' || value === '') throw new ToolError(`Missing "${name}" parameter`);
	return value;
};
const optionalString = (args: Args, name: string): string | undefined => {
	const value = args[name];
	if (value === undefined) return undefined;
	if (typeof value !== 'string') throw new ToolError(`"${name}" must be a string`);
	return value;
};
const optionalInt = (args: Args, name: string): number | undefined => {
	const value = args[name];
	if (value === undefined) return undefined;
	if (typeof value !== 'number' || !Number.isFinite(value)) throw new ToolError(`"${name}" must be a number`);
	return Math.floor(value);
};
const stringList = (args: Args, name: string): string[] => {
	const value = args[name];
	if (value === undefined || value === null) return [];
	if (!Array.isArray(value) || value.some(item => typeof item !== 'string')) throw new ToolError(`"${name}" must be an array of strings`);
	return value as string[];
};

// R-S3: `Note.needAlarm` (upstream:packages/lib/models/Note.ts) is `is_todo && !todo_completed && todo_due >= now && !is_conflict`. A result carries at most one
// of these as its own text item.
export const pastDueWarning = 'warning: due date is in the past; no alarm will fire';
export const completedWarning = 'warning: the to-do is completed; no alarm will fire unless it is reopened';

export const createFallback = (client: DataApiClient, sanitizer: SanitizerOptions, timeZone: string): Record<string, Run> => {
	const ok = (method: string, path: string, response: DataApiResponse): DataApiResponse => {
		if (response.status < 200 || response.status >= 300) throw failure(method, path, response.status, response);
		return response;
	};
	// The item at `path`, or null on a 404.
	const getItem = async (api: ApiAccess, path: string, fields: string): Promise<Record<string, unknown> | null> => {
		const response = await client.get(api, path, { fields });
		if (response.status === 404) return null;
		return ok('GET', path, response).json as Record<string, unknown>;
	};
	const noteFields = 'id,title,body,parent_id,is_todo,todo_completed,created_time,updated_time,is_conflict,conflict_original_id,deleted_time';
	// `allowConflict`: read_note and delete_note serve a (live) conflict copy (R-S5 §3); every other tool treats a copy as not found.
	const loadNote = async (api: ApiAccess, id: string, fields = noteFields, allowConflict = false): Promise<Record<string, unknown>> => {
		const note = isItemId(id) ? await getItem(api, `/notes/${id}`, fields) : null;
		const deleted = typeof note?.deleted_time === 'number' && note.deleted_time > 0;
		if (!note || (note.is_conflict === 1 && !allowConflict) || deleted) throw new ToolError(`Note not found: ${shown(id)}`);
		return note;
	};
	const requireFolder = async (api: ApiAccess, id: string, text: string): Promise<void> => {
		if (!isItemId(id) || !await getItem(api, `/folders/${id}`, 'id')) throw new ToolError(`${text}: ${shown(id)}`);
	};
	const noteTags = async (api: ApiAccess, id: string): Promise<string[]> => (await allItems(client, api, `/notes/${id}/tags`, { fields: 'id,title' })).map(t => String(t.title ?? ''));

	const search: Run = async (args, api) => {
		const query = requireString(args, 'query');
		if (!query.trim()) throw new ToolError('Missing "query" parameter');
		const limit = Math.min(Math.max(optionalInt(args, 'limit') ?? 20, 1), 100);
		const path = '/search';
		const response = ok('GET', path, await client.get(api, path, { query, fields: 'id,title,parent_id,updated_time,body', limit }));
		const items = ((response.json as { items?: Record<string, unknown>[] } | undefined)?.items ?? []).slice(0, limit);
		const words = query.split(/\s+/).filter(w => w && !w.includes(':') && !w.startsWith('-')).map(w => w.replace(/^["*]+|["*]+$/g, '').toLowerCase()).filter(Boolean);
		return json({
			results: items.map(n => ({ id: n.id, title: n.title, notebook_id: n.parent_id, updated_time: n.updated_time, snippet: snippet(String(n.body ?? ''), words) })),
			total: items.length,
		});
	};

	const readNote: Run = async (args, api) => {
		const id = requireString(args, 'id');
		const note = await loadNote(api, id, noteFields, true);
		const parent = typeof note.parent_id === 'string' && isItemId(note.parent_id) ? await getItem(api, `/folders/${note.parent_id}`, 'id,title') : null;
		const full = String(note.body ?? '');
		const offset = Math.max(0, optionalInt(args, 'offset') ?? 0);
		const maxChars = Math.max(0, optionalInt(args, 'max_chars') ?? 0);
		const end = maxChars > 0 ? Math.min(full.length, offset + maxChars) : full.length;
		const body = full.slice(offset, end);
		return json({
			id: note.id, title: note.title, body, body_length: full.length, body_offset: offset, body_returned_chars: body.length, has_more: end < full.length,
			notebook_id: note.parent_id, notebook_title: parent ? parent.title : null, tags: await noteTags(api, id),
			is_todo: !!note.is_todo, todo_completed: !!note.todo_completed, created_time: note.created_time ?? null, updated_time: note.updated_time ?? null,
			// R-S5 §3: a conflict copy says what it is, so the model can tell the user.
			...(note.is_conflict === 1 ? { is_conflict: true, conflict_original_id: note.conflict_original_id ?? null } : {}),
		});
	};

	const readImage: Run = async (args, api) => {
		const id = requireString(args, 'id').replace(/^:?\//, '');
		if (!isItemId(id)) throw new ToolError(`Invalid ID: ${shown(id)}`);
		const meta = await getItem(api, `/resources/${id}`, 'id,mime,size,encryption_applied');
		if (!meta) throw new ToolError(`Resource not found: ${id}`);
		if (meta.encryption_applied === 1) throw new ToolError(encryptedText('Attachment', id));
		const mime = String(meta.mime ?? '');
		if (!imageMimes.has(mime)) throw new ToolError(notAnImageText(id));
		const size = Number(meta.size);
		if (Number.isFinite(size) && size > imageCapBytes) throw new ToolError(imageTooLargeText(size));
		const path = `/resources/${id}/file`;
		const file = await client.getBytes(api, path);
		if (file.status === 404) throw new ToolError(`Resource not found: ${id}`);
		if (file.status !== 200) throw new DataApiHttpError('GET', path, file.status);
		if (file.bytes.length > imageCapBytes) throw new ToolError(imageTooLargeText(file.bytes.length));
		return { content: [{ type: 'image', mimeType: mime, data: Buffer.from(file.bytes).toString('base64') }] };
	};

	const listNotebooks: Run = async (_args, api) => {
		const folders = await allItems(client, api, '/folders', { fields: 'id,title,parent_id,encryption_applied' });
		const counts = new Map<string, number>();
		for (const note of await allItems(client, api, '/notes', { fields: 'id,parent_id,deleted_time' })) {
			if (typeof note.deleted_time === 'number' && note.deleted_time > 0) continue;
			counts.set(String(note.parent_id), (counts.get(String(note.parent_id)) ?? 0) + 1);
		}
		const result = json({ 'notebooks': folders.map(f => ({ id: f.id, title: f.title, parent_id: f.parent_id || null, note_count: counts.get(String(f.id)) ?? 0 })) });
		return { ...result, content: [...result.content, ...await encryptedListItem(client, api, 'notebooks', folders)] };
	};

	const listTags: Run = async (_args, api) => {
		const all = await allItems(client, api, '/tags', { fields: 'id,title,encryption_applied' });
		const tags: Record<string, unknown>[] = [];
		for (const tag of all) {
			const response = ok('GET', `/tags/${String(tag.id)}/notes`, await client.get(api, `/tags/${String(tag.id)}/notes`, { fields: 'id', limit: 1 }));
			if (((response.json as { items?: unknown[] } | undefined)?.items ?? []).length > 0) tags.push(tag);
		}
		const result = json({ tags: tags.map(t => ({ id: t.id, title: t.title })) });
		return { ...result, content: [...result.content, ...await encryptedListItem(client, api, 'tags', tags)] };
	};

	const createNote: Run = async (args, api) => {
		const title = requireString(args, 'title');
		if (!title.trim()) throw new ToolError('Missing or invalid "title" parameter');
		const body = optionalString(args, 'body') ?? '';
		const isTodo = args.is_todo;
		if (isTodo !== undefined && typeof isTodo !== 'boolean') throw new ToolError('"is_todo" must be a boolean');
		let parent = optionalString(args, 'notebook_id');
		if (parent) {
			await requireFolder(api, parent, 'Notebook not found');
		} else {
			const folders = await allItems(client, api, '/folders', { fields: 'id,created_time', order_by: 'created_time', order_dir: 'DESC' });
			const newest = folders.map(f => ({ id: String(f.id), created: Number(f.created_time ?? 0) })).sort((a, b) => b.created - a.created)[0];
			if (!newest) throw new ToolError('No notebook available. Create one first or pass notebook_id.');
			parent = newest.id;
		}
		// Metadata only: the body never goes with POST /notes.
		const created = ok('POST', '/notes', await client.post(api, '/notes', { title, parent_id: parent, is_todo: isTodo ? 1 : 0 })).json as Record<string, unknown>;
		if (!isItemId(created.id)) throw new DataApiHttpError('POST', '/notes', 200);
		if (body !== '') {
			const noteId = created.id;
			try {
				ok('PUT', '/notes/:id', await client.put(api, `/notes/${noteId}`, { body }));
			} catch (error) {
				// R-S7 §2 (M4-AC24): the note exists. It is kept, and the result says so and how to finish.
				throw new PartialSuccess(error, reason => `Note ${noteId} was created with its title, but its body was not saved: ${reason}. Call update_note with id ${noteId} to set the body.`, noteId);
			}
		}
		return json({ id: created.id, title: created.title ?? title, notebook_id: created.parent_id ?? parent });
	};

	const updateNote: Run = async (args, api) => {
		const id = requireString(args, 'id');
		const existing = await loadNote(api, id);
		const moveTo = optionalString(args, 'notebook_id');
		if (moveTo) await requireFolder(api, moveTo, 'Notebook not found');
		const title = optionalString(args, 'title');
		const completed = args.todo_completed;
		if (completed !== undefined && typeof completed !== 'boolean') throw new ToolError('"todo_completed" must be a boolean');
		const patch: Record<string, unknown> = {};
		if (title !== undefined) patch.title = title;
		if (moveTo !== undefined) patch.parent_id = moveTo;
		if (completed !== undefined) patch.todo_completed = completed ? Date.now() : 0;
		if (changesBody(args)) {
			const next = computeUpdatedBody(String(existing.body ?? ''), args);
			// R-S7 §1: a partial operation is judged on the targets it adds to the stored body; a full `body` was judged before the call.
			const refused = isPartial(args) ? partialRefusal(String(existing.body ?? ''), next, sanitizer) : undefined;
			if (refused !== undefined) throw new ToolError(refused);
			patch.body = next;
		}
		if (Object.keys(patch).length === 0) return json({ id, updated_time: existing.updated_time });
		const saved = ok('PUT', '/notes/:id', await client.put(api, `/notes/${id}`, patch)).json as Record<string, unknown>;
		return json({ id, updated_time: saved.updated_time });
	};

	// ---- the to-do tools (R-S3): gap tools, ours on every transport ----

	const dueOf = (args: Args): number | undefined => {
		const due = args.due;
		if (due === undefined || due === null) return undefined;
		try {
			return parseDue(due, timeZone);
		} catch (error) {
			throw new ToolError(error instanceof Error ? error.message : 'Invalid due');
		}
	};
	const withWarning = (result: ToolResult, due: number | undefined, completed: boolean): ToolResult => {
		if (due === undefined || due === 0) return result;
		const warning = due < Date.now() ? pastDueWarning : completed ? completedWarning : undefined;
		return warning === undefined ? result : { ...result, content: [...result.content, { type: 'text', text: warning }] };
	};

	const createTodo: Run = async (args, api) => {
		const title = requireString(args, 'title');
		if (!title.trim()) throw new ToolError('Missing or invalid "title" parameter');
		const body = optionalString(args, 'body') ?? '';
		const due = dueOf(args);
		const tagTitles = stringList(args, 'tags').map(t => t.trim()).filter((t, i, all) => t !== '' && all.findIndex(o => o.toLowerCase() === t.toLowerCase()) === i);
		let parent = optionalString(args, 'notebook_id');
		if (parent) {
			// M4-AC22: a notebook that is still encrypted reads as empty; REST would still make a note in one that doesn't exist.
			const folder = isItemId(parent) ? await getItem(api, `/folders/${parent}`, 'id,encryption_applied') : null;
			if (!folder) throw new ToolError(`Notebook not found: ${shown(parent)}`);
			if (folder.encryption_applied === 1) throw new ToolError(encryptedText('Notebook', parent));
		} else {
			const folders = await allItems(client, api, '/folders', { fields: 'id,created_time', order_by: 'created_time', order_dir: 'DESC' });
			const newest = folders.map(f => ({ id: String(f.id), created: Number(f.created_time ?? 0) })).sort((a, b) => b.created - a.created)[0];
			if (!newest) throw new ToolError('No notebook available. Create one first or pass notebook_id.');
			parent = newest.id;
		}
		// Metadata only, the due date included: the body never goes with POST /notes (ADR-0008).
		const created = ok('POST', '/notes', await client.post(api, '/notes', { title, parent_id: parent, is_todo: 1, ...(due === undefined ? {} : { todo_due: due }) })).json as Record<string, unknown>;
		if (!isItemId(created.id)) throw new DataApiHttpError('POST', '/notes', 200);
		const id = created.id;
		if (body !== '') {
			try {
				ok('PUT', '/notes/:id', await client.put(api, `/notes/${id}`, { body }));
			} catch (error) {
				// R-S3 §2: the note exists and is kept; the text says what did not happen.
				throw new PartialSuccess(error, reason => (tagTitles.length > 0
					? `Note ${id} was created with its title, but its body was not saved and its tags ${tagTitles.join(', ')} were not added: ${reason}. Call update_note with id ${id} to set the body, then manage_tags to add the tags.`
					: `Note ${id} was created with its title, but its body was not saved: ${reason}. Call update_note with id ${id} to set the body.`), id);
			}
		}
		const added: string[] = [];
		let createdNotAdded: string | undefined;
		let next = 0;
		try {
			let known: Map<string, string> | undefined;
			for (; next < tagTitles.length; next++) {
				const tagTitle = tagTitles[next];
				known ??= new Map((await allItems(client, api, '/tags', { fields: 'id,title' })).map(t => [String(t.title).toLowerCase(), String(t.id)]));
				let tagId = known.get(tagTitle.toLowerCase());
				if (!tagId) {
					const made = ok('POST', '/tags', await client.post(api, '/tags', { title: tagTitle })).json as Record<string, unknown>;
					if (!isItemId(made.id)) throw new DataApiHttpError('POST', '/tags', 200);
					tagId = made.id;
					known.set(tagTitle.toLowerCase(), tagId);
					createdNotAdded = tagTitle;
				}
				ok('POST', '/tags/:id/notes', await client.post(api, `/tags/${tagId}/notes`, { id }));
				added.push(tagTitle);
				createdNotAdded = undefined;
			}
		} catch (error) {
			const orphan = createdNotAdded;
			const notTried = tagTitles.slice(next).filter(t => t !== orphan);
			throw new PartialSuccess(error, reason => {
				const clauses = [
					added.length > 0 ? `tags ${added.join(', ')} were added` : '',
					orphan === undefined ? '' : `tag ${orphan} was created but not added`,
					notTried.length > 0 ? `${notTried.join(', ')} were not` : '',
				].filter(c => c !== '');
				return `Note ${id} was created, but not all its tags were added: ${clauses.join('; ')}: ${reason}. Call manage_tags on note ${id} for the rest.`;
			}, id);
		}
		return withWarning(json({ id, title: created.title ?? title, notebook_id: created.parent_id ?? parent, is_todo: true, todo_due: due ?? 0, tags: added }), due, false);
	};

	const setTodoDue: Run = async (args, api) => {
		const id = requireString(args, 'note_id');
		if (args.due === undefined) throw new ToolError('Missing "due" parameter: give a date, or null to clear it');
		const due = dueOf(args);
		const existing = await loadNote(api, id, 'id,is_todo,todo_completed,deleted_time,is_conflict');
		// A due date makes the note a to-do (ADR-0004's row); clearing it keeps it one.
		const saved = ok('PUT', '/notes/:id', await client.put(api, `/notes/${id}`, { is_todo: 1, todo_due: due ?? 0 })).json as Record<string, unknown>;
		return withWarning(json({ id, todo_due: due ?? 0, updated_time: saved.updated_time }), due, Number(existing.todo_completed ?? 0) > 0);
	};

	const setTodoCompleted: Run = async (args, api) => {
		const id = requireString(args, 'note_id');
		const completed = args.completed;
		if (typeof completed !== 'boolean') throw new ToolError('"completed" must be true or false');
		const existing = await loadNote(api, id, 'id,is_todo,todo_completed,deleted_time,is_conflict');
		// R-S3 §5: upstream would write `todo_completed` on a plain note, which no app shows.
		if (Number(existing.is_todo ?? 0) !== 1) throw new ToolError(`Note ${id} is not a to-do. Use set_todo_due to make it one. Nothing was changed.`);
		const was = Number(existing.todo_completed ?? 0);
		// Completing a completed to-do keeps its time (idempotent); reopening an open one writes nothing.
		if (completed ? was > 0 : was === 0) return json({ id, todo_completed: was });
		const value = completed ? Date.now() : 0;
		ok('PUT', '/notes/:id', await client.put(api, `/notes/${id}`, { todo_completed: value }));
		return json({ id, todo_completed: value });
	};

	const deleteNote: Run = async (args, api) => {
		const id = requireString(args, 'id');
		await loadNote(api, id, 'id,deleted_time,is_conflict', true);
		// To the trash: no `permanent` (CLAUDE.md).
		ok('DELETE', '/notes/:id', await client.delete(api, `/notes/${id}`));
		return json({ id, trashed: true });
	};

	const manageTags: Run = async (args, api) => {
		const noteId = requireString(args, 'note_id');
		const add = stringList(args, 'add');
		const remove = stringList(args, 'remove');
		if (!add.length && !remove.length) throw new ToolError('Pass at least one of "add" or "remove"');
		await loadNote(api, noteId, 'id,deleted_time,is_conflict');
		let known: Map<string, string> | undefined;
		const tagIds = async (): Promise<Map<string, string>> => {
			known ??= new Map((await allItems(client, api, '/tags', { fields: 'id,title' })).map(t => [String(t.title).toLowerCase(), String(t.id)]));
			return known;
		};
		// The work, in order: adds, then removes. A failure after a change has been made names what was done and what was not (R-S7 §2, M4-AC24).
		const work = [...add.map(raw => ({ remove: false, title: raw.trim() })), ...remove.map(raw => ({ remove: true, title: raw.trim() }))].filter(w => w.title !== '');
		const added: string[] = [];
		const removed: string[] = [];
		let next = 0;
		// A tag created by this call that is not attached yet: if the call fails now, it exists (R-S7 §6).
		let orphan: string | undefined;
		try {
			for (; next < work.length; next++) {
				const { title } = work[next];
				if (work[next].remove) {
					const tagId = (await tagIds()).get(title.toLowerCase());
					if (!tagId) continue;
					ok('DELETE', '/tags/:id/notes/:id', await client.delete(api, `/tags/${tagId}/notes/${noteId}`));
					removed.push(title);
					continue;
				}
				const tags = await tagIds();
				let tagId = tags.get(title.toLowerCase());
				if (!tagId) {
					const created = ok('POST', '/tags', await client.post(api, '/tags', { title })).json as Record<string, unknown>;
					if (!isItemId(created.id)) throw new DataApiHttpError('POST', '/tags', 200);
					tagId = created.id;
					tags.set(title.toLowerCase(), tagId);
					orphan = title;
				}
				ok('POST', '/tags/:id/notes', await client.post(api, `/tags/${tagId}/notes`, { id: noteId }));
				added.push(title);
				orphan = undefined;
			}
		} catch (error) {
			const done = [...added, ...removed];
			if (done.length === 0 && orphan === undefined) throw error;
			const created = orphan;
			// What was not tried or failed, without the tag that was created but not attached (it has its own clause).
			const notDone = work.slice(next).map(w => w.title).filter(t => t !== created);
			throw new PartialSuccess(error, reason => {
				if (created === undefined) return `Tags ${done.join(', ')} were changed on note ${noteId}; ${notDone.join(', ')} were not: ${reason}. Call manage_tags again for the rest.`;
				const others = notDone.length > 0 ? `${notDone.join(', ')} were not` : 'no other tags were';
				if (done.length === 0) return `Tag ${created} was created but not added to note ${noteId}; ${others} changed: ${reason}. Call manage_tags again for the rest.`;
				return `Tags ${done.join(', ')} were changed on note ${noteId}; tag ${created} was created but not added; ${others}${notDone.length > 0 ? '' : ' changed'}: ${reason}. Call manage_tags again for the rest.`;
			});
		}
		return json({ note_id: noteId, added, removed, tags: await noteTags(api, noteId) });
	};

	const createNotebook: Run = async (args, api) => {
		const title = requireString(args, 'title');
		if (!title.trim()) throw new ToolError('Missing "title" parameter');
		const parent = optionalString(args, 'parent_id');
		if (parent) await requireFolder(api, parent, 'Parent notebook not found');
		const saved = ok('POST', '/folders', await client.post(api, '/folders', { title, parent_id: parent ?? '' })).json as Record<string, unknown>;
		return json({ id: saved.id, title: saved.title ?? title, parent_id: saved.parent_id || null });
	};

	return {
		search_notes: search, read_note: readNote, read_image: readImage, list_notebooks: listNotebooks, list_tags: listTags,
		create_note: createNote, update_note: updateNote, delete_note: deleteNote, manage_tags: manageTags, create_notebook: createNotebook,
		create_todo: createTodo, set_todo_due: setTodoDue, set_todo_completed: setTodoCompleted,
	};
};

// About 240 characters of the body, around the first keyword that is in it.
const snippetChars = 240;
const snippet = (body: string, words: string[]): string => {
	const text = body.replace(/\s+/g, ' ').trim();
	if (text.length <= snippetChars) return text;
	const lower = text.toLowerCase();
	const hit = words.map(w => lower.indexOf(w)).find(i => i >= 0);
	if (hit === undefined) return `${text.slice(0, snippetChars).trimEnd()}...`;
	const start = Math.max(0, hit - Math.floor(snippetChars / 3));
	const end = Math.min(text.length, start + snippetChars);
	return `${start > 0 ? '...' : ''}${text.slice(start, end).trim()}${end < text.length ? '...' : ''}`;
};
