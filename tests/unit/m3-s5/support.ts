// Shared pieces of the M3-S5 unit tests (docs/test-plans/M3-S5.md §Seams): the real supervisor under fake timers with the scripted
// CLI (the M3-S2 harness), read over real HTTP. `both` reads /healthz and then /status without moving the fake clock, so the two
// bodies describe the same moment (Interpretation I-S5-2).
import { advance } from '../m3-s2/support/harness.ts';
import type { Ctx, HttpAnswer } from '../m3-s2/support/harness.ts';

export const quiet = { SYNC_INTERVAL: '3600', WRITE_DEBOUNCE: '3600' };
export const iso = (t: number): string => new Date(t).toISOString();

export interface Both {
	healthz: HttpAnswer;
	status: HttpAnswer;
}

export const both = async (ctx: Ctx): Promise<Both> => {
	const healthz = await ctx.healthz();
	const status = await ctx.status();
	return { healthz, status };
};

// The /status keys, sorted (what the body carries, not what it should).
export const keysOf = (body: Record<string, unknown>): string[] => Object.keys(body).sort();

// Steps the fake clock `stepMs` (default 50 ms) at a time until `cond` holds on a fresh read; returns that read. Fails naming what
// it waited for.
export const until = async (ctx: Ctx, what: string, cond: (b: Both) => boolean, withinMs: number, stepMs = 50): Promise<Both> => {
	let last: Both | undefined;
	for (let waited = 0; waited <= withinMs; waited += stepMs) {
		last = await both(ctx);
		if (cond(last)) return last;
		await advance(stepMs);
	}
	throw new Error(`${what}: not within ${withinMs} ms (fake clock); last /healthz ${last?.healthz.status} ${JSON.stringify(last?.healthz.body)}, /status ${JSON.stringify(last?.status.body)}; log tail:\n${ctx.lines.slice(-12).join('\n')}`);
};

export const lastSyncOf = (b: Both): { startedAt?: unknown; finishedAt?: unknown; result?: unknown; error?: unknown } | undefined =>
	b.status.body.lastSync as { startedAt?: unknown; finishedAt?: unknown; result?: unknown; error?: unknown } | undefined;
