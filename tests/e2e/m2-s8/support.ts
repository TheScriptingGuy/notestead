// Shared readings of the M2-S8 specs (docs/test-plans/M2-S8.md D1): the server's own view of a published note, read straight from the
// stack server's published port with the account's session. Values only; never a token.
import { serverItemContent, serverRequest, sessionFor } from '../../stack/stack.ts';
import type { Account, StackState } from '../../stack/stack.ts';
import { expect } from '../support/fixtures.ts';

export interface ServerShare {
	id: string;
	type: number;
	note_id?: string;
	folder_id?: string;
}

// GET /api/shares of the account (the server's share list: the shares the account owns and those shared with it).
export const serverShares = async (stack: StackState, account: Account): Promise<ServerShare[]> => {
	const session = await sessionFor(stack, account.email, account.password);
	const res = await serverRequest(stack, '/api/shares', { headers: { 'X-API-AUTH': session } });
	expect(res.status, 'GET /api/shares on the server').toBe(200);
	return (JSON.parse(res.text) as { items: ServerShare[] }).items;
};

export interface ServerNote {
	status: number;
	text: string;
	encryptionApplied: string | undefined;
	isShared: string | undefined;
}

// The note's stored copy on the server (`root:/<id>.md:`), with the two flags read from its property lines. A poll passes its own
// `session` (one login for the whole poll, FLAKE-3); without it the read logs in as `serverItemContent` does.
export const serverNote = async (stack: StackState, account: Account, noteId: string, session?: string): Promise<ServerNote> => {
	const { status, text } = session === undefined
		? await serverItemContent(stack, account, `${noteId}.md`)
		: await serverRequest(stack, `/api/items/root:/${noteId}.md:/content`, { headers: { 'X-API-AUTH': session } });
	return {
		status,
		text,
		encryptionApplied: /^encryption_applied: (\d)$/m.exec(text)?.[1],
		isShared: /^is_shared: (\d)$/m.exec(text)?.[1],
	};
};
