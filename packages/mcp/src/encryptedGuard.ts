// M4-AC22 (ADR-0003 A10 §3): an item whose decryption has not succeeded yet reads as empty; a tool must not act on it as if it were.
// The checks run inside the tool's one `withApi` call, with that call's access.
import { DataApiHttpError, errorOf } from './data-api-client/index.ts';
import type { ApiAccess, DataApiClient } from './data-api-client/index.ts';
import { ToolError } from './sdkServer.ts';
import type { ToolContent } from './sdkServer.ts';
import { isItemId } from './toolTable.ts';

export const encryptedText = (kind: 'Note' | 'Notebook' | 'Tag' | 'Attachment', id: string): string =>
	`${kind} ${id} is still encrypted on this Notestead server (its decryption has not succeeded yet), so it can't be read or changed. Retry after the next successful sync; if it persists, /healthz shows why.`;
export const encryptedListText = (n: number, kind: 'notebooks' | 'tags' | 'notes' | 'items'): string =>
	`${n} of the listed ${kind} are still encrypted on this Notestead server; their titles show as empty.`;

export const failure = (method: string, path: string, status: number, body: { status: number; json?: unknown; text: string }): DataApiHttpError => new DataApiHttpError(method, path, status, errorOf(body));

// Every item of a collection, page after page. Bounded: a collection never has more than this many pages in practice.
const maxPages = 1000;
export const allItems = async (client: DataApiClient, api: ApiAccess, path: string, query: Record<string, string | number>): Promise<Record<string, unknown>[]> => {
	const items: Record<string, unknown>[] = [];
	for (let page = 1; page <= maxPages; page++) {
		const response = await client.get(api, path, { ...query, page, limit: 100 });
		if (response.status !== 200) throw failure('GET', path, response.status, response);
		const body = response.json as { items?: unknown; has_more?: unknown } | undefined;
		if (!Array.isArray(body?.items)) throw new DataApiHttpError('GET', path, response.status);
		items.push(...(body.items as Record<string, unknown>[]));
		if (body.has_more !== true) break;
	}
	return items;
};

// A note id that reads `encryption_applied: 1` stops the tool. An id that is not a 32-hex id, or a note that is not there (404), is the tool's.
// The same read tells whether the note is a conflict copy (R-S5 §3: upstream's read_note and delete_note refuse a copy, ours serve it), at no extra request.
export const guardNote = async (client: DataApiClient, api: ApiAccess, id: unknown): Promise<{ conflict: boolean }> => {
	if (!isItemId(id)) return { conflict: false };
	const path = `/notes/${id}`;
	const response = await client.get(api, path, { fields: 'id,encryption_applied,is_conflict' });
	if (response.status === 404) return { conflict: false };
	if (response.status !== 200) throw failure('GET', path, response.status, response);
	const note = response.json as { encryption_applied?: unknown; is_conflict?: unknown } | undefined;
	if (note?.encryption_applied === 1) throw new ToolError(encryptedText('Note', id));
	return { conflict: note?.is_conflict === 1 };
};

// F-S2-3 (R-S5 §8): an attachment that reads `encryption_applied: 1` stops the tool that would read it, with the same text in both modes. `id` may carry the `:/` of a link.
export const guardResource = async (client: DataApiClient, api: ApiAccess, raw: unknown): Promise<void> => {
	const id = typeof raw === 'string' ? raw.replace(/^:?\//, '') : raw;
	if (!isItemId(id)) return;
	const path = `/resources/${id}`;
	const response = await client.get(api, path, { fields: 'id,encryption_applied' });
	if (response.status === 404) return;
	if (response.status !== 200) throw failure('GET', path, response.status, response);
	if ((response.json as { encryption_applied?: unknown } | undefined)?.encryption_applied === 1) throw new ToolError(encryptedText('Attachment', id));
};

// Of the listed tags only those with a note are listed (upstream's list_tags); an encrypted tag with no note is not counted.
const taggedCount = async (client: DataApiClient, api: ApiAccess, tags: Record<string, unknown>[]): Promise<number> => {
	let count = 0;
	for (const tag of tags) {
		if (!isItemId(tag.id)) continue;
		const path = `/tags/${tag.id}/notes`;
		const response = await client.get(api, path, { fields: 'id', limit: 1 });
		if (response.status !== 200) throw failure('GET', path, response.status, response);
		if (((response.json as { items?: unknown[] } | undefined)?.items ?? []).length > 0) count++;
	}
	return count;
};

// The extra item for a list: how many listed items are still encrypted; none when none is.
export const encryptedListItem = async (client: DataApiClient, api: ApiAccess, kind: 'notebooks' | 'tags', items: Record<string, unknown>[]): Promise<ToolContent[]> => {
	const encrypted = items.filter(item => item.encryption_applied === 1);
	const count = kind === 'tags' ? await taggedCount(client, api, encrypted) : encrypted.length;
	return count >= 1 ? [{ type: 'text', text: encryptedListText(count, kind) }] : [];
};

export const listEncryptionFields = 'id,encryption_applied';
