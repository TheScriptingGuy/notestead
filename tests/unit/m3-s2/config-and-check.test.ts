// ADR-0003 A7 §1 and §2 (docs/test-plans/M3-S2.md; docs/backlog/M3.md M3-AC3, M3-AC4): the trigger settings' ranges and
// where queueing starts. The real supervisor under fake timers with the scripted FakeCli.
//   cf01 SYNC_INTERVAL: 29, 86401, 0, -30, 30.5, "5m" and "" refused (exit 64, the log names the setting, no CLI command
//        runs); NEG: 30 and 86400 accepted.
//   cf02 WRITE_DEBOUNCE: 0, 3601, -1, 1.5 and "x" refused the same way; NEG: 1 and 3600 accepted.
//   q04  (A8 §4) CYCLE_QUEUE_TIMEOUT 0, -1, 1.5, x and "" refused; NEG: 1 accepted (90 is q03's).
//   ck01 a call made while a slow injected target check runs (step 1 → check) executes at once, on the old server, with
//        the old token, before the check ends: calls are queued only from the drain (step 2) on. Control: a call made
//        after the check, during the stop, waits for the new server.
import { afterEach, describe, expect, test } from '@jest/globals';
import { advance, makeHarness } from './support/harness.ts';
import type { Api } from './support/harness.ts';

const h = makeHarness('m3s2-config');

describe('A7 §1 setting ranges, A7 §2 no queueing during the target check (fake timers, scripted CLI)', () => {
	afterEach(async () => {
		await h.cleanup();
	});

	const refusedFor = async (name: string, values: string[]): Promise<void> => {
		for (const value of values) {
			const refused = await h.bootRefused({ [name]: value });
			expect({ value, exits: refused.exits, cliStarts: refused.cliStarts, named: refused.lines.some(l => l.includes(name)) })
				.toEqual({ value, exits: [64], cliStarts: 0, named: true });
			await h.cleanup();
		}
	};

	const acceptedFor = async (name: string, values: string[]): Promise<void> => {
		for (const value of values) {
			const ctx = await h.boot({ env: { [name]: value } });
			await ctx.untilState('serving', 30_000);
			expect({ value, exits: ctx.exits }).toEqual({ value, exits: [] });
			await h.cleanup();
		}
	};

	test('cf01 SYNC_INTERVAL outside 30..86400 or not whole seconds is refused at start naming the setting; NEG: 30 and 86400 are accepted', async () => {
		await refusedFor('SYNC_INTERVAL', ['29', '86401', '0', '-30', '30.5', '5m', '']);
		await acceptedFor('SYNC_INTERVAL', ['30', '86400']);
	});

	test('cf02 WRITE_DEBOUNCE outside 1..3600 or not whole seconds is refused at start naming the setting; NEG: 1 and 3600 are accepted', async () => {
		await refusedFor('WRITE_DEBOUNCE', ['0', '3601', '-1', '1.5', 'x']);
		await acceptedFor('WRITE_DEBOUNCE', ['1', '3600']);
	});

	test('q04 (A8 §4) CYCLE_QUEUE_TIMEOUT 0, -1, 1.5, x or empty is refused at start naming the setting; NEG: 1 is accepted (90: q03)', async () => {
		await refusedFor('CYCLE_QUEUE_TIMEOUT', ['0', '-1', '1.5', 'x', '']);
		await acceptedFor('CYCLE_QUEUE_TIMEOUT', ['1']);
	});

	test('ck01 a call made during a slow target check runs at once on the old server (not queued); control: a call made after the check waits for the new server', async () => {
		let release: () => void = () => {};
		let slow = false;
		const ctx = await h.boot({
			env: { SYNC_INTERVAL: '3600' },
			target: phase => {
				if (phase !== 'before' || !slow) return true;
				return new Promise<boolean>(resolve => {
					release = () => resolve(true);
				});
			},
		});
		await ctx.untilState('serving', 30_000);
		await advance(40_000);
		const oldServer = ctx.cli.currentServer();
		const oldToken = await ctx.withApi(async (api: Api) => api.token);
		slow = true;
		const checksBefore = ctx.checks.length;
		void ctx.sup.strategy.requestSync('manual');
		await advance(0);
		expect(ctx.checks.length).toBe(checksBefore + 1); // the cycle is inside its (still running) target check
		// A call now, 5 s into the check: it runs at once.
		await advance(5_000);
		const during: { ranAt?: number; token?: string; pid?: number } = {};
		const calledAt = Date.now();
		const duringCall = ctx.withApi(async (api: Api) => {
			during.ranAt = Date.now();
			during.token = api.token;
			during.pid = ctx.cli.currentServer()?.pid;
		});
		await advance(0);
		await advance(0);
		expect({ ran: during.ranAt === calledAt, token: during.token === oldToken, oldServer: during.pid === oldServer?.pid, signalled: (oldServer?.signals.length ?? 0) > 0 })
			.toEqual({ ran: true, token: true, oldServer: true, signalled: false });
		await duringCall;
		// Control: once the check passes, the stop follows; a call made then waits for the new server.
		release();
		for (let i = 0; i < 100 && (oldServer?.signals.length ?? 0) === 0; i++) await advance(10);
		expect((oldServer?.signals.length ?? 0) > 0).toBe(true);
		const after = ctx.withApi(async (api: Api) => ({ token: api.token, pid: ctx.cli.currentServer()?.pid }));
		await ctx.untilState('serving', 60_000);
		const a = await after;
		expect({ newToken: a.token !== oldToken, newServer: a.pid !== oldServer?.pid }).toEqual({ newToken: true, newServer: true });
	});
});
