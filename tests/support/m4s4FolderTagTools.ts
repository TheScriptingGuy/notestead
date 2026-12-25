// The M4-S4 notebook, tag and ordering tools, one source for the unit and contract rows (docs/test-plans/M4-S4.md §Tool table; ADR-0004
// Decision 3 rows `rename_notebook`, `move_notebook`, `delete_notebook`, `list_all_tags`, `rename_tag`, `delete_tag`, `reorder_note`; ADR-0008
// "Destructive tools"; R-M4 §1, §4; R-S2 §2). A later ruling changes this file only.
// Upstream's /mcp has none of them at cli-v3.7.1 (`packages/lib/services/ai/tools/global/`: list_tags lists only tags with notes,
// create_notebook only creates; nothing renames, moves or deletes a notebook or a tag, and nothing sets `order`), so they are gap tools:
// served by our REST implementation in every mode (passthrough, fallback, stdio), never forwarded to /mcp (QA's I1).
// This file imports nothing from m4s3TodoTools.ts (that file imports this one for the tool lists).
import { loadSnapshot, neverServed } from './m4s2Tools.ts';

export type S4ToolName = 'rename_notebook' | 'move_notebook' | 'delete_notebook' | 'list_all_tags' | 'rename_tag' | 'delete_tag' | 'reorder_note';

export interface S4ToolRow {
	name: S4ToolName;
	write: boolean;
	// M4-AC22's probe: the arguments holding an existing item's id, and the kind its text names.
	guard: { arg: string; kind: 'Note' | 'Notebook' | 'Tag' }[];
	annotations: { readOnlyHint: boolean; destructiveHint: boolean; idempotentHint: boolean; openWorldHint: false };
}

const change = (destructiveHint: boolean): S4ToolRow['annotations'] => ({ readOnlyHint: false, destructiveHint, idempotentHint: true, openWorldHint: false });

export const folderTagTools: S4ToolRow[] = [
	// Renaming to the same title twice is renaming it once.
	{ name: 'rename_notebook', write: true, guard: [{ arg: 'notebook_id', kind: 'Notebook' }], annotations: change(false) },
	// Moving to the same parent twice is moving it once; un-nesting is undone by moving back (not destructive).
	{ name: 'move_notebook', write: true, guard: [{ arg: 'notebook_id', kind: 'Notebook' }, { arg: 'parent_id', kind: 'Notebook' }], annotations: change(false) },
	// ADR-0008 and R-S2 §2: a tool with a permanent mode behind MCP_ALLOW_PERMANENT_DELETE carries destructiveHint (QA's I3: always, whatever
	// the flag, so a client's confirmation policy doesn't change with a server setting it can't see).
	{ name: 'delete_notebook', write: true, guard: [{ arg: 'notebook_id', kind: 'Notebook' }], annotations: change(true) },
	{ name: 'list_all_tags', write: false, guard: [], annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false } },
	{ name: 'rename_tag', write: true, guard: [{ arg: 'tag_id', kind: 'Tag' }], annotations: change(false) },
	// Irreversible: tags have no trash (DELETE /tags/:id is Tag.delete), so only with MCP_ALLOW_PERMANENT_DELETE (ADR-0004's row).
	{ name: 'delete_tag', write: true, guard: [{ arg: 'tag_id', kind: 'Tag' }], annotations: change(true) },
	// Placing a note before the same note twice gives the same sequence (QA's I9: an already placed note is not written).
	{ name: 'reorder_note', write: true, guard: [{ arg: 'note_id', kind: 'Note' }, { arg: 'before_id', kind: 'Note' }, { arg: 'after_id', kind: 'Note' }], annotations: change(false) },
];
export const folderTagToolNames = folderTagTools.map(t => t.name);
export const folderTagWriteNames = folderTagTools.filter(t => t.write).map(t => t.name);
export const folderTagReadNames = folderTagTools.filter(t => !t.write).map(t => t.name);

// The R-S2 bump gate's companion (as td17 for the to-do tools): no S4 name may be one upstream serves or we never serve.
export const folderTagNameCollisions = (): string[] => {
	const upstream = [...loadSnapshot().tools.map(t => t.name), ...neverServed];
	return folderTagToolNames.filter(n => upstream.includes(n));
};

// ---- the texts (QA's proposals, docs/test-plans/M4-S4.md §Decisions; our constants, R-S2 §9) ----

// I4. delete_notebook {permanent: true} and delete_tag without the flag: refused before withApi (R-M4 §4 lists the permanent-delete flag). One
// text per tool, naming both variables, as the sanitizer's remote-link text does (R-S7 §5).
export const permanentFlagNames = 'the operator setting MCP_ALLOW_PERMANENT_DELETE, or NOTESTEAD_ALLOW_PERMANENT_DELETE for stdio';
export const notebookPermanentOffText = `Permanent delete is off on this Notestead server (${permanentFlagNames}). Call delete_notebook without permanent to move the notebook to the trash. Nothing was changed.`;
export const tagDeleteOffText = `Deleting a tag is permanent, and permanent delete is off on this Notestead server (${permanentFlagNames}). Nothing was changed.`;

// I5. move_notebook into the notebook itself or one of its sub-notebooks (upstream's Folder.canNestUnder refuses it in the apps; REST's PUT
// /folders/:id only refuses parent_id = id, and would store a cycle).
export const cycleText = (notebookId: string, parentId: string): string =>
	`Notebook ${notebookId} can't be moved into ${parentId}: that is the notebook itself or one of its sub-notebooks. Nothing was changed.`;

// The fallback's existing "not found" texts (R-S2 §9), plus the tag one.
export const notebookNotFound = (id: string): string => `Notebook not found: ${id}`;
export const parentNotFound = (id: string): string => `Parent notebook not found: ${id}`;
export const tagNotFound = (id: string): string => `Tag not found: ${id}`;
export const noteNotFound = (id: string): string => `Note not found: ${id}`;

// I7. rename_tag to a title another tag already has (Tag.save's userSideValidation would throw, which would be our `Internal error`).
export const tagTitleTakenText = (title: string, otherId: string): string =>
	`Tag ${otherId} already has the title "${title}"; choose another title. Nothing was changed.`;

// I8. reorder_note: exactly one of before_id and after_id, a note other than the one moved, in the same notebook.
export const reorderOneOfText = 'Pass exactly one of before_id or after_id. Nothing was changed.';
export const reorderSameNoteText = (arg: 'before_id' | 'after_id'): string => `${arg} is the note being moved; pass another note of its notebook. Nothing was changed.`;
export const reorderOtherNotebookText = (noteId: string, otherId: string): string =>
	`Notes ${noteId} and ${otherId} are in different notebooks; reorder_note orders notes within one notebook. Move the note first with update_note's notebook_id. Nothing was changed.`;

// ---- upstream's custom order (cli-v3.7.1 packages/lib/models/Note.ts customOrderByColumns: `order` DESC, then `user_created_time` DESC) ----

export interface OrderedNote {
	id: string;
	order: number;
	user_created_time: number;
}

// The sequence a user sees in "custom order", computed here without the code under test.
export const customSequence = (notes: OrderedNote[]): string[] =>
	[...notes].sort((a, b) => (b.order - a.order) || (b.user_created_time - a.user_created_time) || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0)).map(n => n.id);

// `ids` with `moved` taken out and put directly before (or after) `anchor`.
export const placed = (ids: string[], moved: string, anchor: string, where: 'before' | 'after'): string[] => {
	const rest = ids.filter(id => id !== moved);
	const at = rest.indexOf(anchor) + (where === 'after' ? 1 : 0);
	return [...rest.slice(0, at), moved, ...rest.slice(at)];
};

// ---- R-S4 (ADR-0004, 2026-12-25) ----

// R-S4 §2: a tie renumbered notes, then the final placement failed. `<ids>` are the renumbered notes, in the order they were written.
export const reorderPartialText = (renumbered: string[], noteId: string, reason: string): string =>
	`The order of notes ${renumbered.join(', ')} was changed, but note ${noteId} was not placed: ${reason}. Call reorder_note again.`;
// R-S4 §3: delete_tag unlinked some notes (a count), then failed before the tag was deleted. The text is the ruling's, `<n> notes` for any n.
export const tagPartialText = (name: string, unlinked: number, reason: string): string =>
	`Tag ${name} was removed from ${unlinked} notes but not deleted: ${reason}. Call delete_tag again.`;
// R-S4 §6: upstream's isRootSharedFolder (share_id set, parent_id empty) can't be moved.
export const rootShareText = (id: string): string => `Notebook ${id} is the top of a share and can't be moved; stop sharing it in a Joplin app first. Nothing was changed.`;
// R-S4 §6: upstream's virtual folders (cli-v3.7.1 packages/lib/models/utils/getConflictFolderId.ts, services/trash/getTrashFolderId.ts). Folder.load
// returns a built-in record for both ids (models/Folder.ts:1003-1007), so REST `GET /folders/:id` answers 200 for them, not 404.
export const conflictFolderId = 'c04f1c7c04f1c7c04f1c7c04f1c7c04f';
export const trashFolderId = 'de1e7ede1e7ede1e7ede1e7ede1e7ede';

// R-S4 §7: the two built-in folder ids are refused by rename_notebook, delete_notebook and move_notebook (source and parent), before withApi.
export const builtinFolders = [{ id: conflictFolderId, name: 'Conflicts' }, { id: trashFolderId, name: 'Trash' }] as const;
export const builtinFolderText = (id: string, name: 'Conflicts' | 'Trash'): string =>
	`${id} is Joplin's built-in ${name} folder; it can't be renamed, moved, deleted or used as a parent notebook. Nothing was changed.`;
