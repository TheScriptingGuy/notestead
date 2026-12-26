// The ten tools Notestead serves (ADR-0004 Decision 2, R-S2 §2): their names, what each one is for the gate (`write`, `search`, the
// attachment hold, M4-AC22's guard) and the annotations every client sees, whichever path (upstream's `/mcp` or the REST fallback)
// answers. The annotations are ours: upstream's `tools/list` has none that we trust.
import type { CallOptions } from './sdkServer.ts';

export interface Annotations {
	readOnlyHint: boolean;
	destructiveHint: boolean;
	idempotentHint: boolean;
	openWorldHint: false;
}

export interface ToolRow {
	name: string;
	write: boolean;
	search: boolean;
	// The argument holding a resource id: the call holds on it when it is a 32-hex id (R-S2 §11 Q10).
	resource?: string;
	// M4-AC22: the argument holding the note id to check before the tool runs, or the kind of list whose encrypted items are counted.
	guardId?: string;
	// F-S2-3: the argument holding an attachment id whose encryption state is checked before the tool runs.
	guardResource?: string;
	// R-S5 §3: upstream refuses a conflict copy in this tool; when the guard read says the note is one, our REST code serves the call.
	conflictServed?: true;
	listKind?: 'notebooks' | 'tags';
	// Our own tool: upstream's `/mcp` is never asked for it, even if a later CLI lists a tool of this name (the R-S2 bump gate flags that for review).
	ours?: true;
	annotations: Annotations;
}

const readOnly: Annotations = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };
const change = (destructiveHint: boolean, idempotentHint: boolean): Annotations => ({ readOnlyHint: false, destructiveHint, idempotentHint, openWorldHint: false });

export const toolTable: ToolRow[] = [
	{ name: 'search_notes', write: false, search: true, annotations: readOnly },
	{ name: 'read_note', write: false, search: false, guardId: 'id', conflictServed: true, annotations: readOnly },
	{ name: 'read_image', write: false, search: false, resource: 'id', guardResource: 'id', annotations: readOnly },
	{ name: 'list_notebooks', write: false, search: false, listKind: 'notebooks', annotations: readOnly },
	{ name: 'list_tags', write: false, search: false, listKind: 'tags', annotations: readOnly },
	{ name: 'create_note', write: true, search: false, annotations: change(false, false) },
	// `body` replaces the whole body: destructive in MCP's sense.
	{ name: 'update_note', write: true, search: false, guardId: 'id', annotations: change(true, false) },
	// The note goes to the trash and can be restored: not destructive.
	{ name: 'delete_note', write: true, search: false, guardId: 'id', conflictServed: true, annotations: change(false, true) },
	{ name: 'manage_tags', write: true, search: false, guardId: 'note_id', annotations: change(false, true) },
	{ name: 'create_notebook', write: true, search: false, annotations: change(false, false) },
	// R-S3: our own REST tools on every transport (upstream's `/mcp` has no to-do tool at the pin).
	{ name: 'create_todo', write: true, search: false, ours: true, annotations: change(false, false) },
	{ name: 'set_todo_due', write: true, search: false, ours: true, guardId: 'note_id', annotations: change(false, true) },
	{ name: 'set_todo_completed', write: true, search: false, ours: true, guardId: 'note_id', annotations: change(false, true) },
	// R-S4: our own REST tools on every transport (upstream's `/mcp` has none of them at the pin). Their guards run inside the tool.
	{ name: 'rename_notebook', write: true, search: false, ours: true, annotations: change(false, true) },
	{ name: 'move_notebook', write: true, search: false, ours: true, annotations: change(false, true) },
	// `destructiveHint` whatever MCP_ALLOW_PERMANENT_DELETE says (R-S4 §1): the descriptor must not depend on a server setting.
	{ name: 'delete_notebook', write: true, search: false, ours: true, annotations: change(true, true) },
	{ name: 'list_all_tags', write: false, search: false, ours: true, annotations: readOnly },
	{ name: 'rename_tag', write: true, search: false, ours: true, annotations: change(false, true) },
	{ name: 'delete_tag', write: true, search: false, ours: true, annotations: change(true, true) },
	{ name: 'reorder_note', write: true, search: false, ours: true, annotations: change(false, true) },
	// R-S5 (I1): our own REST tools on every transport; upstream's `/mcp` has none of them at the pin. Two calls make two attachments and two links: not idempotent.
	{ name: 'attach_file', write: true, search: false, ours: true, guardId: 'note_id', annotations: change(false, false) },
	{ name: 'list_trash', write: false, search: false, ours: true, annotations: readOnly },
	{ name: 'restore_from_trash', write: true, search: false, ours: true, annotations: change(false, true) },
	{ name: 'list_note_revisions', write: false, search: false, ours: true, guardId: 'note_id', annotations: readOnly },
	{ name: 'list_conflicts', write: false, search: false, ours: true, annotations: readOnly },
];

// R-S4 §7: upstream's built-in folders (cli-v3.7.1 models/utils/getConflictFolderId.ts, services/trash/getTrashFolderId.ts). REST answers
// `GET /folders/:id` with a built-in record for both, so the probe does not refuse them; the notebook tools do, by id.
export const builtInFolders: Record<string, string> = {
	c04f1c7c04f1c7c04f1c7c04f1c7c04f: 'Conflicts',
	de1e7ede1e7ede1e7ede1e7ede1e7ede: 'Trash',
};

export const builtInText = (id: string, name: string): string => `${id} is Joplin's built-in ${name} folder; it can't be renamed, moved, deleted or used as a parent notebook. Nothing was changed.`;

// M4-S5 I6: attach_file takes content, never a path. Refused with this text whatever the value holds (R-S9 addendum 3, F1).
export const attachPathText = 'Unknown argument "path": attach_file takes the file\'s content in content_base64, never a path. Nothing was changed.';

export const isItemId = (value: unknown): value is string => typeof value === 'string' && /^[0-9a-f]{32}$/.test(value);

// The extra `withApi` options of a call (the search hold; the attachment hold for a 32-hex id).
export const callOptionsOf = (row: ToolRow, args: Record<string, unknown>): CallOptions => {
	const options: CallOptions = {};
	if (row.search) options.search = true;
	const id = row.resource ? args[row.resource] : undefined;
	if (isItemId(id)) options.resource = id;
	return options;
};
