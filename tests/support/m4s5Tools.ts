// The M4-S5 attachment, trash, revision and conflict tools, one source for the unit and contract rows (docs/test-plans/M4-S5.md §Tool table;
// ADR-0004 Decision 3 rows `attach_file`, `list_trash`, `restore_from_trash`, `list_note_revisions`; R-M4 §1, §3 (`list_conflicts`, L34), §6
// (the 7 MiB cap, L35); R-S2 §2; R-S7 §1, §2; ADR-0003 A9 §1 (O16 = A); A10 §3 (M4-AC22)). A later ruling changes this file only.
// Upstream's /mcp has none of them at cli-v3.7.1 (`packages/lib/services/ai/tools/global/`: no attachment upload, no trash listing or restore,
// no revisions, no conflict listing), so they are gap tools: served by our REST implementation in every mode (passthrough, fallback, stdio),
// never forwarded to /mcp (QA's I1). This file imports nothing from m4s3TodoTools.ts (that file imports this one for the tool lists).
import { deflateSync, crc32 } from 'node:zlib';
import { loadSnapshot, neverServed } from './m4s2Tools.ts';

export type S5ToolName = 'attach_file' | 'list_trash' | 'restore_from_trash' | 'list_note_revisions' | 'list_conflicts';

export interface S5ToolRow {
	name: S5ToolName;
	write: boolean;
	// The tool's input schema: its properties and required arguments (QA's I2).
	properties: string[];
	required: string[];
	annotations: { readOnlyHint: boolean; destructiveHint: boolean; idempotentHint: boolean; openWorldHint: false };
}

const readOnly: S5ToolRow['annotations'] = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };

export const s5Tools: S5ToolRow[] = [
	// Two calls make two attachments and two links: not idempotent. Nothing is lost: not destructive.
	{ name: 'attach_file', write: true, properties: ['content_base64', 'filename', 'insert', 'mime', 'note_id'], required: ['content_base64', 'filename', 'mime', 'note_id'], annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false } },
	{ name: 'list_trash', write: false, properties: ['cursor', 'limit'], required: [], annotations: readOnly },
	// Restoring twice leaves the same state (the second call is refused: not in the trash). Nothing is removed: not destructive.
	{ name: 'restore_from_trash', write: true, properties: ['id'], required: ['id'], annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false } },
	{ name: 'list_note_revisions', write: false, properties: ['cursor', 'limit', 'note_id'], required: ['note_id'], annotations: readOnly },
	// R-M4 §3: read-only, paginated (`limit`, `cursor`), no bodies.
	{ name: 'list_conflicts', write: false, properties: ['cursor', 'limit'], required: [], annotations: readOnly },
];
export const s5ToolNames = s5Tools.map(t => t.name);
export const s5WriteNames = s5Tools.filter(t => t.write).map(t => t.name);
export const s5ReadNames = s5Tools.filter(t => !t.write).map(t => t.name);

// The R-S2 bump gate's companion (as td17 and gd01): no S5 name may be one upstream serves or we never serve.
export const s5NameCollisions = (): string[] => {
	const upstream = [...loadSnapshot().tools.map(t => t.name), ...neverServed];
	return s5ToolNames.filter(n => upstream.includes(n));
};

// ---- M4-AC12 attach_file (QA's I3–I8) ----

// R-M4 §6: MCP_MAX_ATTACHMENT_BYTES, decoded bytes; the default is also the maximum (base64 of 7 MiB fits the 10 MiB request cap).
export const attachmentCap = { defaultBytes: 7_340_032, minBytes: 1, maxBytes: 7_340_032 } as const;
// Whole numbers written as digits only, as every whole-number setting (R-S6 §7's list for MCP_SYNC_WAIT_MAX).
export const attachmentCapRefused = ['0', '7340033', '1e6', '7MiB', '', ' 5', '+5', '-1', '1.5', 'nstbadvalue'];

// I4: refused before withApi, nothing sent. `<N>` is the decoded size the call carried.
export const attachTooLargeText = (bytes: number, cap: number): string =>
	`The attachment is ${bytes} bytes; this Notestead server accepts at most ${cap} bytes through MCP (MCP_MAX_ATTACHMENT_BYTES). Add larger files in a Joplin app. Nothing was changed.`;
// I5: content_base64 must be canonical standard base64 (RFC 4648 §4, padded, no whitespace, no data: URL).
export const invalidBase64Text = 'content_base64 is not valid base64. Nothing was changed.';
// I6: the content travels in content_base64, never as a path (ADR-0004's row: "content, never a path").
export const pathArgumentText = 'Unknown argument "path": attach_file takes the file\'s content in content_base64, never a path. Nothing was changed.';
// I7: a file name, not a path, and nothing that can end the Markdown link text or start HTML.
export const filenameText = 'filename must be a file name of 1 to 255 characters, without / \\ [ ] < > or control characters. Nothing was changed.';
// I8: `insert` is "append" (the default) or "prepend".
export const insertText = 'insert must be "append" or "prepend". Nothing was changed.';

// I8: the link appended (or prepended), with the separator rule.
export const attachLink = (filename: string, resourceId: string): string => `![${filename}](:/${resourceId})`;
export const appendedBody = (body: string, link: string): string => (body === '' ? link : `${body}${body.endsWith('\n') ? '\n' : '\n\n'}${link}`);
export const prependedBody = (body: string, link: string): string => (body === '' ? link : `${link}\n\n${body}`);

// R-S7 §2 (M4-AC24): the resource was created, the body was not changed.
export const attachPartialText = (resourceId: string, noteId: string, filename: string, reason: string): string =>
	`Attachment ${resourceId} was created, but it was not added to note ${noteId}: ${reason}. Call update_note with id ${noteId} and append ${attachLink(filename, resourceId)} to add it.`;

// R-M4 §2 / ADR-0003 A9 §1 (O16 = A): the hold on a blob still being downloaded, past CYCLE_QUEUE_TIMEOUT (apiQueue.ts: retryAfterBounds.min).
export const attachmentHoldText = 'The attachment is still being downloaded; retry in 5 s. Nothing was changed.';

// Canonical base64 of `bytes`, and the decoded size of a canonical base64 string (as the cap is judged, without decoding).
export const b64 = (bytes: Buffer): string => bytes.toString('base64');
export const decodedSize = (base64: string): number => (base64.length / 4) * 3 - (base64.endsWith('==') ? 2 : base64.endsWith('=') ? 1 : 0);

// A valid PNG of w×h RGB pixels whose bytes depend on `seed` (unique per row; sharp and upstream's image code read it as an image).
export const pngBytes = (w: number, h: number, seed: number): Buffer => {
	const chunk = (type: string, data: Buffer): Buffer => {
		const head = Buffer.alloc(8);
		head.writeUInt32BE(data.length, 0);
		head.write(type, 4, 'ascii');
		const crc = Buffer.alloc(4);
		crc.writeUInt32BE(crc32(Buffer.concat([Buffer.from(type, 'ascii'), data])) >>> 0, 0);
		return Buffer.concat([head, data, crc]);
	};
	const ihdr = Buffer.alloc(13);
	ihdr.writeUInt32BE(w, 0);
	ihdr.writeUInt32BE(h, 4);
	ihdr[8] = 8;
	ihdr[9] = 2;
	const rows: Buffer[] = [];
	for (let y = 0; y < h; y++) {
		const row = Buffer.alloc(1 + w * 3);
		for (let x = 0; x < w * 3; x++) row[1 + x] = (seed * 31 + y * 7 + x * 13) & 0xff;
		rows.push(row);
	}
	return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(Buffer.concat(rows))), chunk('IEND', Buffer.alloc(0))]);
};

// ---- M4-AC13 trash and revisions (QA's I9–I14) ----

// I9: list_trash's items, every trashed note (conflict copies included, as upstream's allItemsInTrash) and notebook.
export const trashItemKeys = ['deleted_time', 'id', 'parent_id', 'title', 'type'];
// I10 (M4-AC22 for lists): an encrypted trashed item keeps `deleted_time` in plaintext (upstream's serializeForSync keepKeys), so it can be
// listed with an empty title; the count item names "items" because the list mixes notes and notebooks.
export const trashEncryptedText = (n: number): string => `${n} of the listed items are still encrypted on this Notestead server; their titles show as empty.`;

// I11: restore_from_trash's texts.
export const notInTrashText = (kind: 'Note' | 'Notebook', id: string): string => `${kind} ${id} is not in the trash. Nothing was changed.`;
export const restoreNotFoundText = (id: string): string => `Note or notebook not found: ${id}`;
export const restorePartialText = (restored: string[], kind: 'note' | 'notebook', id: string, reason: string): string =>
	`Items ${restored.join(', ')} were restored from the trash, but ${kind} ${id} was not: ${reason}. Call restore_from_trash with id ${id} again.`;
// I12 (Q5's default, as upstream's CLI `restore`, useRestoreFolder): a note whose notebook no longer exists goes to this top-level notebook.
export const restoreFolderTitle = 'Restored items';

// I13: list_note_revisions' items: metadata only, never a diff.
export const revisionItemKeys = ['created_time', 'id', 'item_updated_time', 'parent_id'];
export const revisionDiffKeys = ['title_diff', 'body_diff', 'metadata_diff', 'encryption_cipher_text'];
// I14: the description says restoring is unsupported (ADR-0004's row: "Restore is deferred to upstream").
export const revisionRestoreUnsupported = /restor(e|ing) a revision is not supported/i;

// ---- M4-AC23 list_conflicts (R-M4 §3; QA's I15–I17) ----

export const conflictItemKeys = ['conflict_original_id', 'id', 'parent_id', 'title', 'updated_time'];

// I16: the paging contract of the three list tools: `limit` 1-100 (default 50), `cursor` from the previous answer's `next_cursor`, null at the end.
export const listDefaultLimit = 50;
export const invalidCursorText = (toolName: string): string => `Invalid cursor: call ${toolName} without a cursor to start from the beginning.`;

// ---- RED2: ADR-0004 R-S5 ----
// R-S5 §2: `mime` is a shape check only: `type/subtype` of RFC 6838 token characters, at most 255 characters; a mismatch with the file name is
// not refused (the stored type comes from the extension). The text is QA's (I18).
export const mimeText = 'mime must be a media type of the form type/subtype (for example image/png), at most 255 characters. Nothing was changed.';
export const mimeRefused = ['png', '', 'image/', '/png', 'image png', 'image/png\n', 'image//png', 'image/png/x', `${'a'.repeat(200)}/${'b'.repeat(60)}`];
export const mimeAccepted = ['text/plain', 'image/svg+xml', 'application/vnd.oasis.opendocument.text', 'IMAGE/PNG', `${'a'.repeat(127)}/${'b'.repeat(127)}`];
// R-S5 §5: the result of a restore into "Restored items" names the notebook.
export const restoredToFolderText = (noteId: string, folderId: string): string =>
	`Note ${noteId} was restored to the notebook "${restoreFolderTitle}" (${folderId}), because its notebook no longer exists.`;
