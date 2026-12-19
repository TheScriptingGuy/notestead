// Shared pieces of the M3-S3 unit tests (docs/test-plans/M3-S3.md §Seams): the seams ADR-0003 A9 adds, declared here so a
// missing one fails with a message naming it, and helpers on top of the M3-S2 harness (fake timers, FakeCli).
//   - runSupervisor option `probeSearchIndex(api, { pingAt, indexedCursor })` → { ready, cursorAtPing? } (A9 §2): called
//     from the 11 s floor on, every 500 ms, one check per call, until ready;
//   - runSupervisor option `probeResource(api, id)` → { encryption_applied, encryption_blob_encrypted } (A9 §1, O16 = A):
//     the resource state the `{ resource: id }` hold polls every 1 s (default: GET /resources/:id?fields=…);
//   - strategy.withApi(fn, { search?: true, resource?: id }).
import { advance } from '../m3-s2/support/harness.ts';
import type { Api, Ctx } from '../m3-s2/support/harness.ts';

export interface SearchProbeCtx {
	pingAt: number | string;
	indexedCursor: number;
}
export type SearchProbe = (api: Api, ctx: SearchProbeCtx) => Promise<{ ready: boolean; cursorAtPing?: number }>;
export interface ResourceState {
	encryption_applied: number;
	encryption_blob_encrypted: number;
}
export type ResourceProbe = (api: Api, id: string) => Promise<ResourceState>;
export type HoldWithApi = <T>(fn: (api: Api) => Promise<T>, options?: { write?: boolean; search?: boolean; resource?: string }) => Promise<T>;

export const quiet = { SYNC_INTERVAL: '3600', WRITE_DEBOUNCE: '3600' };
export const ms = (pingAt: number | string): number => (typeof pingAt === 'number' ? pingAt : Date.parse(pingAt));

export const holdWithApi = (ctx: Ctx): HoldWithApi => {
	const withApi = ctx.sup.strategy.withApi as unknown as HoldWithApi | undefined;
	if (typeof withApi !== 'function') throw new Error('Missing feature (M3-S2 §Seams): strategy.withApi');
	return <T>(fn: (api: Api) => Promise<T>, options?: { write?: boolean; search?: boolean; resource?: string }): Promise<T> => withApi.call(ctx.sup.strategy, fn, options) as Promise<T>;
};

// Steps 50 ms at a time until /status.apiUp is true; returns that instant (the supervisor's /ping is at most 50 ms earlier).
export const untilApiUp = async (ctx: Ctx, withinMs = 100_000): Promise<number> => {
	for (let waited = 0; waited <= withinMs; waited += 50) {
		if ((await ctx.status()).body.apiUp === true) return Date.now();
		await advance(50);
	}
	throw new Error(`the Data API did not come up within ${withinMs} ms (fake clock); state ${ctx.state()}; log tail:\n${ctx.lines.slice(-10).join('\n')}`);
};

// After serving: request a cycle, wait until it has started a new `server start` (proof that the old server was replaced:
// with the default healthy script a whole cycle takes no fake time, so an "apiUp false" phase may never be observable,
// dispute D1), then until /status.apiUp is true; returns that instant (at most 50 ms after the supervisor's /ping).
// Fails if no new `server start` comes within 20 s of fake time, instead of falling through.
export const cycleUntilBack = async (ctx: Ctx): Promise<number> => {
	const mark = ctx.cli.events.length;
	const newStart = (): boolean => ctx.cli.events.slice(mark).some(e => e.kind === 'start' && e.name === 'server start');
	void ctx.sup.strategy.requestSync('manual');
	for (let i = 0; i < 2_000 && !newStart(); i++) await advance(10);
	if (!newStart()) throw new Error(`the requested cycle started no new server start within 20 s (fake clock); state ${ctx.state()}; CLI events: ${JSON.stringify(ctx.cli.events.slice(mark))}`);
	return untilApiUp(ctx);
};

export const searchReady = async (ctx: Ctx): Promise<unknown> => (await ctx.status()).body.searchReady;

// Advances the fake clock to `at` (absolute ms); never backwards.
export const advanceTo = async (at: number): Promise<void> => {
	const d = at - Date.now();
	if (d > 0) await advance(d);
};

export const passwordLine = '/!\\ Your password is needed to decrypt some of your data. Type `:e2ee decrypt` to set it.';
