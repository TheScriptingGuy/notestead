// The notebook, tag and ordering tools (ADR-0004 Decision 3 rows, R-S4): our own REST tools on every transport; upstream's `/mcp` has none of them
// at the pin. Rules: one tool call is one `withApi` call; refusals of the arguments alone run before it (`folderTagPrecheck`); an item is probed
// before it is changed (REST answers 200 for a delete of a missing id); an encrypted item is refused (M4-AC22); every text is ours.
import type { ApiAccess, DataApiClient, DataApiResponse } from 'data-api-client';
import { allItems, encryptedListText, encryptedText, failure } from './encryptedGuard.ts';
import { json, requireString, shown } from './fallback.ts';
import { PartialSuccess, ToolError } from './sdkServer.ts';
import type { ToolResult } from './sdkServer.ts';
import { builtInFolders, isItemId } from './toolTable.ts';

type Args = Record<string, unknown>;
type Run = (args: Args, api: ApiAccess) => Promise<ToolResult>;

export const permanentFlagNames = 'the operator setting MCP_ALLOW_PERMANENT_DELETE, or NOTESTEAD_ALLOW_PERMANENT_DELETE for stdio';
const notebookPermanentOffText = `Permanent delete is off on this Notestead server (${permanentFlagNames}). Call delete_notebook without permanent to move the notebook to the trash. Nothing was changed.`;
const tagDeleteOffText = `Deleting a tag is permanent, and permanent delete is off on this Notestead server (${permanentFlagNames}). Nothing was changed.`;
const cycleText = (id: string, parent: string): string => `Notebook ${id} can't be moved into ${parent}: that is the notebook itself or one of its sub-notebooks. Nothing was changed.`;
const builtInText = (id: string, name: string): string => `${id} is Joplin's built-in ${name} folder; it can't be renamed, moved, deleted or used as a parent notebook. Nothing was changed.`;

const builtInRefusal = (value: unknown): string | undefined => (typeof value === 'string' && Object.hasOwn(builtInFolders, value) ? builtInText(value, builtInFolders[value]) : undefined);

// Before `withApi` (R-M4 §4): refusals the arguments decide on their own.
export const folderTagPrecheck = (name: string, args: Args, allowPermanentDelete: boolean): string | undefined => {
	switch (name) {
	case 'rename_notebook':
		return builtInRefusal(args.notebook_id);
	case 'move_notebook': {
		const refusal = builtInRefusal(args.notebook_id) ?? builtInRefusal(args.parent_id);
		if (refusal !== undefined) return refusal;
		return typeof args.notebook_id === 'string' && args.notebook_id !== '' && args.notebook_id === args.parent_id ? cycleText(args.notebook_id, args.parent_id) : undefined;
	}
	case 'delete_notebook': {
		const refusal = builtInRefusal(args.notebook_id);
		if (refusal !== undefined) return refusal;
		if (args.permanent !== undefined && typeof args.permanent !== 'boolean') return '"permanent" must be true or false. Nothing was changed.';
		return args.permanent === true && !allowPermanentDelete ? notebookPermanentOffText : undefined;
	}
	case 'delete_tag':
		return allowPermanentDelete ? undefined : tagDeleteOffText;
	case 'reorder_note': {
		const { before_id: before, after_id: after } = args;
		const has = (v: unknown): boolean => v !== undefined && v !== null && v !== '';
		if (has(before) === has(after)) return 'Pass exactly one of before_id or after_id. Nothing was changed.';
		const anchor = has(before) ? 'before_id' : 'after_id';
		return args.note_id === args[anchor] ? `${anchor} is the note being moved; pass another note of its notebook. Nothing was changed.` : undefined;
	}
	default:
		return undefined;
	}
};

const s = (text: string): Record<string, unknown> => ({ type: 'string', description: text });
const obj = (properties: Record<string, unknown>, required: string[] = []): Record<string, unknown> => ({ type: 'object', properties, ...(required.length ? { required } : {}) });

export const folderTagDescriptors: Record<string, { description: string; inputSchema: Record<string, unknown> }> = {
	rename_notebook: { description: 'Rename a notebook.', inputSchema: obj({ notebook_id: s('The notebook id; see list_notebooks.'), title: s('The new title.') }, ['notebook_id', 'title']) },
	move_notebook: { description: 'Move a notebook inside another one, or to the top level with an empty parent_id. A notebook can\'t be moved into itself or its own sub-notebooks.', inputSchema: obj({ notebook_id: s('The notebook id.'), parent_id: { type: ['string', 'null'], description: 'The new parent notebook id; "" or null for the top level.' } }, ['notebook_id', 'parent_id']) },
	delete_notebook: { description: 'Move a notebook, with its notes and sub-notebooks, to the trash, where it can be restored. With permanent: true it is deleted for good; that only works when the server operator allows permanent delete.', inputSchema: obj({ notebook_id: s('The notebook id.'), permanent: { type: 'boolean', description: 'true deletes for good (needs the operator\'s permission); omit it to use the trash.' } }, ['notebook_id']) },
	list_all_tags: { description: 'List every tag with its id and title, including tags that have no notes. (list_tags lists only tags that have at least one note.)', inputSchema: obj({}) },
	rename_tag: { description: 'Rename a tag. Another tag can\'t already have the title.', inputSchema: obj({ tag_id: s('The tag id; see list_all_tags.'), title: s('The new title.') }, ['tag_id', 'title']) },
	delete_tag: { description: 'Delete a tag for good (tags have no trash) after removing it from its notes; the notes are kept. Only works when the server operator allows permanent delete.', inputSchema: obj({ tag_id: s('The tag id.') }, ['tag_id']) },
	reorder_note: { description: 'Place a note directly before (before_id) or directly after (after_id) another note of the same notebook, in the notebook\'s custom order. Pass exactly one of them.', inputSchema: obj({ note_id: s('The note to move.'), before_id: s('The note it should come directly before.'), after_id: s('The note it should come directly after.') }, ['note_id']) },
};

const maxDepth = 1000;
const num = (value: unknown): number => (typeof value === 'number' && Number.isFinite(value) ? value : 0);

export const createFolderTagTools = (client: DataApiClient): Record<string, Run> => {
	const ok = (method: string, path: string, response: DataApiResponse): DataApiResponse => {
		if (response.status < 200 || response.status >= 300) throw failure(method, path, response.status, response);
		return response;
	};
	const getItem = async (api: ApiAccess, path: string, fields: string): Promise<Record<string, unknown> | null> => {
		const response = await client.get(api, path, { fields });
		if (response.status === 404) return null;
		return ok('GET', path, response).json as Record<string, unknown>;
	};
	// A live (not trashed), decrypted notebook; the texts are ours.
	const loadFolder = async (api: ApiAccess, id: string, notFound: string): Promise<Record<string, unknown>> => {
		const folder = isItemId(id) ? await getItem(api, `/folders/${id}`, 'id,parent_id,share_id,deleted_time,encryption_applied') : null;
		if (!folder || num(folder.deleted_time) > 0) throw new ToolError(`${notFound}: ${shown(id)}`);
		if (folder.encryption_applied === 1) throw new ToolError(encryptedText('Notebook', id));
		return folder;
	};
	const loadTag = async (api: ApiAccess, id: string): Promise<Record<string, unknown>> => {
		const tag = isItemId(id) ? await getItem(api, `/tags/${id}`, 'id,title,encryption_applied') : null;
		if (!tag) throw new ToolError(`Tag not found: ${shown(id)}`);
		if (tag.encryption_applied === 1) throw new ToolError(encryptedText('Tag', id));
		return tag;
	};
	const noteFields = 'id,parent_id,order,user_created_time,user_updated_time,deleted_time,is_conflict,encryption_applied';
	const loadNote = async (api: ApiAccess, id: string): Promise<Record<string, unknown>> => {
		const note = isItemId(id) ? await getItem(api, `/notes/${id}`, noteFields) : null;
		if (!note) throw new ToolError(`Note not found: ${shown(id)}`);
		if (note.encryption_applied === 1) throw new ToolError(encryptedText('Note', id));
		if (note.is_conflict === 1 || num(note.deleted_time) > 0) throw new ToolError(`Note not found: ${shown(id)}`);
		return note;
	};
	const requireTitle = (args: Args): string => {
		const title = requireString(args, 'title').trim();
		if (title === '') throw new ToolError('Missing "title" parameter');
		return title;
	};

	const renameNotebook: Run = async (args, api) => {
		const id = requireString(args, 'notebook_id');
		const title = requireTitle(args);
		await loadFolder(api, id, 'Notebook not found');
		ok('PUT', '/folders/:id', await client.put(api, `/folders/${id}`, { title }));
		return json({ id, title });
	};

	const moveNotebook: Run = async (args, api) => {
		const id = requireString(args, 'notebook_id');
		if (args.parent_id === undefined) throw new ToolError('Missing "parent_id" parameter: give a notebook id, or "" for the top level');
		if (args.parent_id !== null && typeof args.parent_id !== 'string') throw new ToolError('"parent_id" must be a string or null');
		const parent = args.parent_id ?? '';
		const folder = await loadFolder(api, id, 'Notebook not found');
		// Upstream's `canNestUnder`: the top of a share can't be moved (a shared sub-notebook can).
		const shareId = typeof folder.share_id === 'string' ? folder.share_id : '';
		if (shareId !== '' && (folder.parent_id ?? '') === '') throw new ToolError(`Notebook ${id} is the top of a share and can't be moved; stop sharing it in a Joplin app first. Nothing was changed.`);
		if (parent !== '') {
			const target = await loadFolder(api, parent, 'Parent notebook not found');
			// REST stores a cycle; walk the target's ancestors (an encrypted target was refused above, so its parent_id is trusted).
			let cursor: string = parent;
			let next = String(target.parent_id ?? '');
			const seen = new Set<string>();
			for (let depth = 0; ; depth++) {
				if (cursor === id) throw new ToolError(cycleText(id, parent));
				if (next === '' || seen.has(cursor) || depth >= maxDepth) break;
				seen.add(cursor);
				cursor = next;
				const up = isItemId(cursor) ? await getItem(api, `/folders/${cursor}`, 'id,parent_id') : null;
				next = String(up?.parent_id ?? '');
			}
		}
		if ((folder.parent_id ?? '') !== parent) ok('PUT', '/folders/:id', await client.put(api, `/folders/${id}`, { parent_id: parent }));
		return json({ id, parent_id: parent || null });
	};

	const deleteNotebook: Run = async (args, api) => {
		const id = requireString(args, 'notebook_id');
		await loadFolder(api, id, 'Notebook not found');
		// The default is the trash: no `permanent` query (CLAUDE.md). The flag was checked before the call.
		const permanent = args.permanent === true;
		ok('DELETE', '/folders/:id', await (permanent ? client.delete(api, `/folders/${id}`, { permanent: 1 }) : client.delete(api, `/folders/${id}`)));
		return json(permanent ? { id, deleted: true } : { id, trashed: true });
	};

	const listAllTags: Run = async (_args, api) => {
		const tags = await allItems(client, api, '/tags', { fields: 'id,title,encryption_applied' });
		const encrypted = tags.filter(t => t.encryption_applied === 1).length;
		const result = json({ tags: tags.map(t => ({ id: t.id, title: t.title })) });
		return encrypted > 0 ? { ...result, content: [...result.content, { type: 'text', text: encryptedListText(encrypted, 'tags') }] } : result;
	};

	const renameTag: Run = async (args, api) => {
		const id = requireString(args, 'tag_id');
		const title = requireTitle(args);
		await loadTag(api, id);
		// Upstream's `Tag.save` throws for a title another tag has (case-insensitive), which would be an `Internal error`.
		const other = (await allItems(client, api, '/tags', { fields: 'id,title' })).find(t => t.id !== id && String(t.title ?? '').toLowerCase() === title.toLowerCase());
		if (other) throw new ToolError(`Tag ${String(other.id)} already has the title "${title}"; choose another title. Nothing was changed.`);
		ok('PUT', '/tags/:id', await client.put(api, `/tags/${id}`, { title }));
		return json({ id, title });
	};

	// R-S4 §3: as `Tag.untagAll`: unlink every note, then delete the tag.
	const deleteTag: Run = async (args, api) => {
		const id = requireString(args, 'tag_id');
		const tag = await loadTag(api, id);
		const name = String(tag.title ?? '');
		const notes = await allItems(client, api, `/tags/${id}/notes`, { fields: 'id' });
		let unlinked = 0;
		try {
			for (const note of notes) {
				if (!isItemId(note.id)) continue;
				ok('DELETE', '/tags/:id/notes/:id', await client.delete(api, `/tags/${id}/notes/${note.id}`));
				unlinked++;
			}
			ok('DELETE', '/tags/:id', await client.delete(api, `/tags/${id}`));
		} catch (error) {
			if (unlinked === 0) throw error;
			throw new PartialSuccess(error, reason => `Tag ${name} was removed from ${unlinked} notes but not deleted: ${reason}. Call delete_tag again.`);
		}
		return json({ id, deleted: true, unlinked_notes: unlinked });
	};

	const reorderNote: Run = async (args, api) => {
		const id = requireString(args, 'note_id');
		const where = args.before_id !== undefined && args.before_id !== null && args.before_id !== '' ? 'before' : 'after';
		const anchorId = requireString(args, where === 'before' ? 'before_id' : 'after_id');
		const moved = await loadNote(api, id);
		const anchor = await loadNote(api, anchorId);
		const folder = String(moved.parent_id ?? '');
		if (folder !== String(anchor.parent_id ?? '')) throw new ToolError(`Notes ${id} and ${anchorId} are in different notebooks; reorder_note orders notes within one notebook. Move the note first with update_note's notebook_id. Nothing was changed.`);
		type Entry = { id: string; order: number; created: number; updated: unknown };
		const listed = (await allItems(client, api, `/folders/${folder}/notes`, { fields: noteFields, order_by: 'order', order_dir: 'DESC' }))
			.filter(n => isItemId(n.id) && n.is_conflict !== 1 && !(num(n.deleted_time) > 0))
			.map((n): Entry => ({ id: String(n.id), order: num(n.order), created: num(n.user_created_time), updated: n.user_updated_time }));
		// Upstream's custom order: `order` DESC, then `user_created_time` DESC (the id breaks the last tie, as it must be a fixed sequence).
		const sequence = [...listed].sort((a, b) => (b.order - a.order) || (b.created - a.created) || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0));
		const self = sequence.find(n => n.id === id);
		if (!self || !sequence.some(n => n.id === anchorId)) throw new ToolError(`Note not found: ${shown(!self ? id : anchorId)}`);
		const rest = sequence.filter(n => n.id !== id);
		const at = rest.findIndex(n => n.id === anchorId) + (where === 'after' ? 1 : 0);
		const target = [...rest.slice(0, at), self, ...rest.slice(at)];
		if (target.every((n, i) => n.id === sequence[i].id)) return json({ id, order: self.order, changed: false });
		const above = target[at - 1];
		const below = target[at + 1];
		const write = async (n: Entry, order: number): Promise<void> => {
			// A reorder is not an edit: the stored `user_updated_time` goes back (REST would set it to now).
			ok('PUT', '/notes/:id', await client.put(api, `/notes/${n.id}`, { order, user_updated_time: n.updated }));
		};
		// A value strictly between the neighbours, when there is room for an integer.
		let order: number;
		const renumber: [Entry, number][] = [];
		if (!below) order = above.order - 1;
		else if (!above) order = Math.max(Date.now(), below.order + 1);
		else if (above.order - below.order >= 2) order = Math.floor((above.order + below.order) / 2);
		else {
			// No room: as `Note.insertNotesAt`, renumber the notes above upward until the order is strict again.
			order = below.order + 1;
			let previous = order;
			for (let j = at - 1; j >= 0 && target[j].order <= previous; j--) {
				previous += 1;
				renumber.push([target[j], previous]);
			}
		}
		const done: string[] = [];
		try {
			for (const [n, value] of renumber) {
				await write(n, value);
				done.push(n.id);
			}
			await write(self, order);
		} catch (error) {
			if (done.length === 0) throw error;
			throw new PartialSuccess(error, reason => `The order of notes ${done.join(', ')} was changed, but note ${id} was not placed: ${reason}. Call reorder_note again.`);
		}
		return json({ id, order, renumbered: done.length });
	};

	return { rename_notebook: renameNotebook, move_notebook: moveNotebook, delete_notebook: deleteNotebook, list_all_tags: listAllTags, rename_tag: renameTag, delete_tag: deleteTag, reorder_note: reorderNote };
};

