// The M4-S6 sync tools, one source for the unit and contract rows (docs/test-plans/M4-S6.md §Sync tool table; ADR-0004 Decision 3
// table rows `sync_now`/`sync_status`, Decision 4, gate 1 amendment, R-M4 §1, §2; R-S6, which confirmed QA's defaults Q1-Q8 with the
// precisions noted below). A later ruling changes this file only.
//   sync_status  `/status`'s body exactly (R-M4 §2: the same fields, `cycle` included, with the same names and values).
//   sync_now     {wait?: boolean} (default true, R-S6 §4). Runs or joins one cycle. Its result, as the first content item's JSON text:
//                  done:    {state: 'done', cycle: N, startedAt, finishedAt, result: 'ok' | 'failed', error?}  (the cycle's /status.lastSync)
//                  running: {state: 'running', cycle: N}  (at MCP_SYNC_WAIT_MAX, or at once with wait: false)
//                N is the cycle that satisfies the request: the running one (a join), else the next one, which the 30 s spacing may not
//                have started yet (R-S6 §4: no `queued` state; deferred time counts toward the cap).
//   Neither is a write tool (R-S6 §3): both are listed under MCP_READ_ONLY, neither counts toward MCP_RATE_LIMIT_WRITES, neither arms the
//   write debounce, neither carries the write-result item below. Both answer without a `withApi` call (M4-AC20).
// The write-result item (M4-AC14 bullet 3, ADR-0004 Decision 4; R-S6 §5): every successful (non-isError) result of a write tool ends with one
// more text content item whose text is the JSON `{"synced":false,"next_sync_eta":"<ISO-8601>"}`. isError results, read tools and the
// sync tools never carry it, and stdio (no supervisor, no `sync`) never does (R-S6 §6). `synced` is always false over HTTP (R-S6 §5).
// `next_sync_eta` is the scheduler's own next start (Triggers.nextDueAt() right after the write is noted); `etaUpperBound` is only an
// upper bound (R-S6 §5: the interval timer may be due earlier).
import { allowList } from './m4s2Tools.ts';

export interface SyncToolRow {
	name: 'sync_now' | 'sync_status';
	write: false;
	annotations: { readOnlyHint: boolean; destructiveHint: boolean; idempotentHint: boolean; openWorldHint: false };
}

export const syncTools: SyncToolRow[] = [
	// It changes the local profile and the server (a sync), so it is not read-only in MCP's sense; running it twice is running it once.
	{ name: 'sync_now', write: false, annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false } },
	{ name: 'sync_status', write: false, annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false } },
];
export const syncToolNames = syncTools.map(t => t.name);

// The supervisor's tools/list (HTTP at :8090/mcp): the ten S2 tools plus the two sync tools. stdio lists the ten only (R-M4 §1, sx01).
export const supervisorToolNames = [...allowList, ...syncToolNames];

// MCP_SYNC_WAIT_MAX (gate 1, ADR-0006: the Cloudflare front's 125 s): whole seconds, default and maximum 90 (R-S6 §7: minimum 1, digits only).
export const syncWaitMax = { defaultS: 90, minS: 1, maxS: 90 } as const;
export const syncWaitMaxRefused = ['0', '91', '1.5', '2s', 'x', '', ' 5', '+5', '-1', '1e1'];

export interface ContentItem {
	type: string;
	text?: string;
	[key: string]: unknown;
}

export interface SyncItem {
	synced: unknown;
	next_sync_eta: unknown;
}

// The content items that are the write-result item (JSON objects with exactly the keys `synced` and `next_sync_eta`).
export const syncItems = (content: ContentItem[] | undefined): SyncItem[] => (content ?? []).flatMap(c => {
	if (c.type !== 'text' || typeof c.text !== 'string') return [];
	try {
		const v = JSON.parse(c.text) as unknown;
		if (typeof v === 'object' && v !== null && !Array.isArray(v) && Object.keys(v).sort().join(',') === 'next_sync_eta,synced') return [v as SyncItem];
	} catch {
		// not JSON: not the item
	}
	return [];
});

// The write-result item's place: the last content item, exactly once. Anything else is reported as its own shape.
export const syncItemShape = (content: ContentItem[] | undefined): { count: number; last: boolean; synced: unknown; etaIso: boolean } => {
	const items = syncItems(content);
	const lastItem = (content ?? [])[(content ?? []).length - 1];
	const last = items.length === 1 && syncItems(lastItem ? [lastItem] : []).length === 1;
	return { count: items.length, last, synced: items[0]?.synced, etaIso: typeof items[0]?.next_sync_eta === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(String(items[0]?.next_sync_eta)) };
};

// sync_now's and sync_status's result object: the first content item's JSON text.
export const resultObject = (content: ContentItem[] | undefined): Record<string, unknown> => {
	const first = (content ?? [])[0];
	try {
		const v = JSON.parse(String(first?.text ?? '')) as unknown;
		if (typeof v === 'object' && v !== null && !Array.isArray(v)) return v as Record<string, unknown>;
	} catch {
		// reported below
	}
	return { notJson: String(first?.text ?? JSON.stringify(content ?? null)).slice(0, 300) };
};

// R-S6 §2: cycle N is done when `/status.lastSync.cycle >= N` (a late poll may already find N+1 recorded).
export const cycleDone = (status: Record<string, unknown>, n: number): boolean => {
	const c = (status.lastSync as { cycle?: unknown } | null | undefined)?.cycle;
	return typeof c === 'number' && c >= n;
};

// R-S6 §5, §8: `next_sync_eta <= max(write + WRITE_DEBOUNCE, last cycle start + 30 s)` (ms since the epoch; lastStart null: no start yet).
export const cycleSpacingMs = 30_000;
export const etaUpperBound = (writeAt: number, debounceMs: number, lastStart: number | null): number => Math.max(writeAt + debounceMs, lastStart === null ? -Infinity : lastStart + cycleSpacingMs);
