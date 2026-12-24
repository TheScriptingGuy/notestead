// The M4-S2 tool table, one source for the unit, integration and contract rows (docs/test-plans/M4-S2.md §Tool table; ADR-0004
// Decision 2). The allow-list is ADR-0004's. The annotations are ADR-0004 R-S2 §2 (QA's default confirmed, plus openWorldHint: false on every tool); a
// later ruling changes this table only.
//   write   the tool changes data: hidden by MCP_READ_ONLY, counted by the writes limit, run as withApi(fn, { write: true }).
//   search  run as withApi(fn, { search: true }) (M4-AC21, ADR-0003 A9 §7).
//   guard   M4-AC22's encrypted-item pre-check: the argument holding the note id (ADR-0003 A10 §3), or 'list' for the list tools
//           (the extra content item), or null.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { findRepoRoot } from './repoRoot.ts';

export interface ToolRow {
	name: string;
	write: boolean;
	search: boolean;
	guard: string | null;
	listKind?: 'notebooks' | 'tags';
	annotations: { readOnlyHint: boolean; destructiveHint: boolean; idempotentHint: boolean; openWorldHint: false };
}

const ro = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false } as const;

export const toolTable: ToolRow[] = [
	{ name: 'search_notes', write: false, search: true, guard: null, annotations: ro },
	{ name: 'read_note', write: false, search: false, guard: 'id', annotations: ro },
	{ name: 'read_image', write: false, search: false, guard: null, annotations: ro },
	{ name: 'list_notebooks', write: false, search: false, guard: 'list', listKind: 'notebooks', annotations: ro },
	{ name: 'list_tags', write: false, search: false, guard: 'list', listKind: 'tags', annotations: ro },
	{ name: 'create_note', write: true, search: false, guard: null, annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false } },
	// `body` replaces the whole body: destructive in MCP's sense.
	{ name: 'update_note', write: true, search: false, guard: 'id', annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false } },
	// Upstream moves the note to the trash (restorable): not destructive (CLAUDE.md: permanent delete carries destructiveHint).
	{ name: 'delete_note', write: true, search: false, guard: 'id', annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false } },
	{ name: 'manage_tags', write: true, search: false, guard: 'note_id', annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false } },
	{ name: 'create_notebook', write: true, search: false, guard: null, annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false } },
];

export const allowList = toolTable.map(t => t.name);
export const writeTools = toolTable.filter(t => t.write).map(t => t.name);
export const readTools = toolTable.filter(t => !t.write).map(t => t.name);
// Never enabled, never served (ADR-0004 Decision 2): upstream's semantic search and its editor tools (cli-v3.7.1
// packages/lib/services/ai/tools/buildEditorTools.ts).
export const neverServed = ['semantic_search_notes', 'editor_replaceSelection', 'editor_readNoteBody'];
// Of those, the ones with a CLI setting (R-S2 §3: set false in every mode). The editor tools have none: the pinned CLI answers
// `Unknown key: ai.tool.editor_replaceSelection.enabled` and the whole `config --import` fails (probe, 2026-12-24), so the import
// must never name them.
export const neverServedSettings = ['semantic_search_notes'];
export const noSettingKeys = ['editor_replaceSelection', 'editor_readNoteBody'];

export interface SnapshotTool {
	name: string;
	description: string;
	inputSchema: Record<string, unknown>;
}

export interface Snapshot {
	cli: string;
	tools: SnapshotTool[];
}

const repo = findRepoRoot();
export const pinnedCliVersion = (): string => (JSON.parse(readFileSync(join(repo, 'upstream', 'joplin-version.json'), 'utf8')) as { cli: { version: string } }).cli.version;
export const snapshotPath = (version = pinnedCliVersion()): string => join(repo, 'tests', 'contract', 'm4-s2', 'mcp-upstream', `cli-${version}.json`);
export const loadSnapshot = (version = pinnedCliVersion()): Snapshot => JSON.parse(readFileSync(snapshotPath(version), 'utf8')) as Snapshot;

// What our tools/list must serve for a tool once upstream's list is captured: upstream's entry plus our annotations.
export const expectedEntry = (s: SnapshotTool): Record<string, unknown> => ({
	name: s.name, description: s.description, inputSchema: s.inputSchema,
	annotations: toolTable.find(t => t.name === s.name)?.annotations,
});

// ADR-0003 A10 §3 / M4-AC22 texts.
export const encryptedText = (kind: 'Note' | 'Notebook' | 'Tag' | 'Attachment', id: string): string =>
	`${kind} ${id} is still encrypted on this Notestead server (its decryption has not succeeded yet), so it can't be read or changed. Retry after the next successful sync; if it persists, /healthz shows why.`;
export const encryptedListText = (n: number, kind: 'notebooks' | 'tags' | 'notes'): string =>
	`${n} of the listed ${kind} are still encrypted on this Notestead server; their titles show as empty.`;

// ADR-0004 R-M4 §2: a refused call's text is the gate error's own text, then `. Nothing was changed.`
export const refusalText = (errorText: string): string => `${errorText}. Nothing was changed.`;
// ADR-0004 R-S2 §8: the fallback's read_image.
export const imageCapBytes = 5 * 1024 * 1024;
export const imageTooLargeText = (bytes: number): string => `This image is ${bytes} bytes; the REST fallback can't resize images and returns at most 5 MiB. Open it in Joplin, or use the passthrough.`;
export const notAnImageText = (id: string): string => `Resource ${id} is not an image`;
export const readOnlyText = 'This Notestead MCP server is read-only (MCP_READ_ONLY); nothing was changed.';
