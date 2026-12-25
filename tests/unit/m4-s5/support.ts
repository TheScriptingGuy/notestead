// Unit harness for M4-S5 (docs/test-plans/M4-S5.md §Fixtures F1): the S2 registry under a real node:http server against the stub Data API
// (tests/unit/m4-s2/support.ts), in both modes, seeded with notes, notebooks, trashed items, conflict copies, revisions and resources.
// Upstream's /mcp has none of the S5 tools at cli-v3.7.1, so both modes serve our REST implementation (QA's I1).
import { texts } from '../m4-s2/support.ts';
import type { RpcAnswer, S2Options, S2UnderTest, StoreItem, StubRequest } from '../m4-s2/support.ts';
import { startS2 } from '../m4-s2/support.ts';

export type Mode = 'passthrough' | 'fallback';
export const modes: Mode[] = ['passthrough', 'fallback'];

// Notebooks: F1, F2 live; FT (trashed) > FT2 (trashed); FENC an encrypted trashed notebook.
export const f1 = 'f5000000000000000000000000000001';
export const f2 = 'f5000000000000000000000000000002';
export const fT = 'f5000000000000000000000000000003';
export const fT2 = 'f5000000000000000000000000000004';
export const fEnc = 'f5000000000000000000000000000005';
// A notebook id that exists nowhere (a note whose notebook was deleted for good).
export const fGone = 'f50000000000000000000000000000ff';
// Notes. Live: A ('hello' in F1), B, EMPTY (''), NL ('line\n'), ENC (encrypted). Trashed: TR1 (in live F1), INT (in FT), INT2 (in FT2), GONE
// (its notebook is gone), ENCT (encrypted, trashed). Conflict copies: C1 (of A), C2 and C3 (of B), CT (of A, trashed).
export const nA = 'a5000000000000000000000000000001';
export const nB = 'a5000000000000000000000000000002';
export const nEmpty = 'a5000000000000000000000000000003';
export const nNl = 'a5000000000000000000000000000004';
export const nEnc = 'a5000000000000000000000000000005';
export const nTr1 = 'a5000000000000000000000000000006';
export const nInT = 'a5000000000000000000000000000007';
export const nInT2 = 'a5000000000000000000000000000008';
export const nGone = 'a5000000000000000000000000000009';
export const nEncT = 'a500000000000000000000000000000a';
export const c1 = 'c5000000000000000000000000000001';
export const c2 = 'c5000000000000000000000000000002';
export const cT = 'c5000000000000000000000000000003';
export const c3 = 'c5000000000000000000000000000004';
export const missing = 'ffffffffffffffffffffffffffff5555';
// Revisions: R1, R2, R5 of A; R3 of B; R4 an item_type 2 row that names A's id (not a note revision).
export const r1 = 'e5000000000000000000000000000001';
export const r2 = 'e5000000000000000000000000000002';
export const r3 = 'e5000000000000000000000000000003';
export const r4 = 'e5000000000000000000000000000004';
export const r5 = 'e5000000000000000000000000000005';
// Resources: an encrypted one (F-S2-3) and a decrypted PNG.
export const resEnc = 'd5000000000000000000000000000001';
export const resPng = 'd5000000000000000000000000000002';

export const trashedAt = 1_700_000_100_000;
export const uut = (id: string): number => 1_700_000_000_000 + Number.parseInt(id.slice(-2), 16);
export const losingText = 'nst losing text c1';

const note = (id: string, parent: string, body: string, extra: Partial<StoreItem> = {}): StoreItem =>
	({ id, title: `n ${id.slice(-2)}`, body, parent_id: parent, is_todo: 0, encryption_applied: 0, is_conflict: 0, deleted_time: 0, user_updated_time: uut(id), updated_time: uut(id), ...extra });

// A 1×1 PNG.
export const tinyPng = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');

export const seed = (s: S2UnderTest): void => {
	const f = s.stub.folders;
	f.set(f1, { id: f1, title: 'nb one', parent_id: '', encryption_applied: 0, deleted_time: 0 });
	f.set(f2, { id: f2, title: 'nb two', parent_id: '', encryption_applied: 0, deleted_time: 0 });
	f.set(fT, { id: fT, title: 'nb trashed', parent_id: '', encryption_applied: 0, deleted_time: trashedAt });
	f.set(fT2, { id: fT2, title: 'nb trashed child', parent_id: fT, encryption_applied: 0, deleted_time: trashedAt });
	f.set(fEnc, { id: fEnc, title: '', parent_id: '', encryption_applied: 1, deleted_time: trashedAt });
	const n = s.stub.notes;
	n.set(nA, note(nA, f1, 'hello'));
	n.set(nB, note(nB, f1, 'bee'));
	n.set(nEmpty, note(nEmpty, f1, ''));
	n.set(nNl, note(nNl, f1, 'line\n'));
	n.set(nEnc, note(nEnc, f1, '', { title: '', encryption_applied: 1 }));
	n.set(nTr1, note(nTr1, f1, 'trashed one', { deleted_time: trashedAt }));
	n.set(nInT, note(nInT, fT, 'in trashed nb', { deleted_time: trashedAt }));
	n.set(nInT2, note(nInT2, fT2, 'in trashed child nb', { deleted_time: trashedAt }));
	n.set(nGone, note(nGone, fGone, 'notebook gone', { deleted_time: trashedAt }));
	n.set(nEncT, note(nEncT, f1, '', { title: '', encryption_applied: 1, deleted_time: trashedAt }));
	n.set(c1, note(c1, f1, losingText, { title: 'n 01', is_conflict: 1, conflict_original_id: nA }));
	n.set(c2, note(c2, f1, 'nst losing text c2', { is_conflict: 1, conflict_original_id: nB }));
	n.set(c3, note(c3, f2, 'nst losing text c3', { is_conflict: 1, conflict_original_id: nB }));
	n.set(cT, note(cT, f1, 'nst losing text trashed', { is_conflict: 1, conflict_original_id: nA, deleted_time: trashedAt }));
	const rv = (id: string, item: string, itemType: number, at: number): StoreItem => ({
		id, title: '', parent_id: '', item_type: itemType, item_id: item, item_updated_time: at, created_time: at + 1, updated_time: at + 1, encryption_applied: 0,
		title_diff: '', body_diff: '@@ -0,0 +1,9 @@\n+nstdiff01\n', metadata_diff: '{"new":{},"deleted":[]}',
	});
	s.stub.revisions.set(r1, rv(r1, nA, 1, 1_700_000_001_000));
	s.stub.revisions.set(r2, rv(r2, nA, 1, 1_700_000_002_000));
	s.stub.revisions.set(r3, rv(r3, nB, 1, 1_700_000_003_000));
	s.stub.revisions.set(r4, rv(r4, nA, 2, 1_700_000_004_000));
	s.stub.revisions.set(r5, rv(r5, nA, 1, 1_700_000_005_000));
	s.stub.resources.set(resEnc, { id: resEnc, title: '', mime: 'image/png', size: 70, encryption_applied: 1, encryption_blob_encrypted: 1 });
	s.stub.resources.set(resPng, { id: resPng, title: 'tiny.png', mime: 'image/png', size: tinyPng.length, encryption_applied: 0, encryption_blob_encrypted: 0 });
	s.stub.files.set(resPng, tinyPng);
};

export const start = async (mode: Mode, extra: S2Options = {}): Promise<S2UnderTest> => {
	const s = await startS2({ ...extra, passthrough: mode === 'passthrough', stub: { upstreamFilters: true, ...(extra.stub ?? {}) } });
	seed(s);
	if (mode === 'passthrough' && !await s.capture()) throw new Error('precondition: the passthrough did not capture upstream\'s tools/list');
	return s;
};

export const isError = (a: RpcAnswer): boolean => a.result?.isError === true;
export const refusedWith = (a: RpcAnswer): { isError: boolean; text: string[] } => ({ isError: isError(a), text: texts(a) });
export const shape = (r: StubRequest): string => `${r.method} ${r.path.replace(/[0-9a-f]{32}/g, ':id')}`;
// Every request after `mark`, the JSON-RPC forwards to /mcp included.
export const sent = (s: S2UnderTest, mark = 0): string[] => s.stub.requests.slice(mark).map(shape);
export const writes = (s: S2UnderTest, mark = 0): StubRequest[] => s.stub.requests.slice(mark).filter(r => r.method !== 'GET' && r.path !== '/mcp');
export const forwardedCalls = (s: S2UnderTest, mark = 0): string[] => s.stub.requests.slice(mark)
	.filter(r => r.path === '/mcp' && (r.json as { method?: string } | undefined)?.method === 'tools/call')
	.map(r => String((r.json as { params?: { name?: string } }).params?.name));
export const firstJson = (a: RpcAnswer): Record<string, unknown> => {
	try {
		const v = JSON.parse(texts(a)[0] ?? '') as unknown;
		return typeof v === 'object' && v !== null ? v as Record<string, unknown> : {};
	} catch {
		return { notJson: (texts(a)[0] ?? a.raw).slice(0, 200) };
	}
};
// A list tool's page: its items and next_cursor (QA's I16).
export const page = (a: RpcAnswer): { items: Record<string, unknown>[]; next: unknown } => {
	const j = firstJson(a);
	return { items: Array.isArray(j.items) ? j.items as Record<string, unknown>[] : [], next: 'next_cursor' in j ? j.next_cursor : '(absent)' };
};
export const ids = (items: Record<string, unknown>[]): string[] => items.map(i => String(i.id)).sort();
export const keysOf = (o: Record<string, unknown>): string[] => Object.keys(o).sort();
