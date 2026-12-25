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
	listKind?: 'notebooks' | 'tags';
	// Our own tool: upstream's `/mcp` is never asked for it, even if a later CLI lists a tool of this name (the R-S2 bump gate flags that for review).
	ours?: true;
	annotations: Annotations;
}

const readOnly: Annotations = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };
const change = (destructiveHint: boolean, idempotentHint: boolean): Annotations => ({ readOnlyHint: false, destructiveHint, idempotentHint, openWorldHint: false });

export const toolTable: ToolRow[] = [
	{ name: 'search_notes', write: false, search: true, annotations: readOnly },
	{ name: 'read_note', write: false, search: false, guardId: 'id', annotations: readOnly },
	{ name: 'read_image', write: false, search: false, resource: 'id', annotations: readOnly },
	{ name: 'list_notebooks', write: false, search: false, listKind: 'notebooks', annotations: readOnly },
	{ name: 'list_tags', write: false, search: false, listKind: 'tags', annotations: readOnly },
	{ name: 'create_note', write: true, search: false, annotations: change(false, false) },
	// `body` replaces the whole body: destructive in MCP's sense.
	{ name: 'update_note', write: true, search: false, guardId: 'id', annotations: change(true, false) },
	// The note goes to the trash and can be restored: not destructive.
	{ name: 'delete_note', write: true, search: false, guardId: 'id', annotations: change(false, true) },
	{ name: 'manage_tags', write: true, search: false, guardId: 'note_id', annotations: change(false, true) },
	{ name: 'create_notebook', write: true, search: false, annotations: change(false, false) },
	// R-S3: our own REST tools on every transport (upstream's `/mcp` has no to-do tool at the pin).
	{ name: 'create_todo', write: true, search: false, ours: true, annotations: change(false, false) },
	{ name: 'set_todo_due', write: true, search: false, ours: true, guardId: 'note_id', annotations: change(false, true) },
	{ name: 'set_todo_completed', write: true, search: false, ours: true, guardId: 'note_id', annotations: change(false, true) },
];

export const isItemId = (value: unknown): value is string => typeof value === 'string' && /^[0-9a-f]{32}$/.test(value);

// The extra `withApi` options of a call (the search hold; the attachment hold for a 32-hex id).
export const callOptionsOf = (row: ToolRow, args: Record<string, unknown>): CallOptions => {
	const options: CallOptions = {};
	if (row.search) options.search = true;
	const id = row.resource ? args[row.resource] : undefined;
	if (isItemId(id)) options.resource = id;
	return options;
};
