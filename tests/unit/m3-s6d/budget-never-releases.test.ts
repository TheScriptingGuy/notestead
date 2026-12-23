// M3-AC24 NEG (docs/backlog/M3.md §M3-S6d "a test-only build that never releases refuses the next upload"; docs/test-plans/M3-S6d.md
// §Seams 1): the gateway's budget comes from packages/headless/src/gatewayBudget.ts (createInFlightBudget). This file swaps that module
// for one whose release does nothing, so the release checks of budget.test.ts (ac24-02's control, ac24-08) are shown to be able to fail:
//   ac24-09 in the never-releasing build, a 100 MiB upload that finished with 200 still holds its reservation, so the same upload next
//           gets the 503 (in the real build, ac24-02's control, it gets 200). The mock records that the gateway created its budget
//           through the module and released through it, so the NEG can't pass by not using the module at all.
import { afterEach, describe, expect, jest, test } from '@jest/globals';
import { existsSync } from 'node:fs';
import { bootServing, call, makeGatewayHarness, marker } from '../m3-s6/support.ts';
import { bearer, budgetModulePath, bytes, capUpload, expectBusy, multipart } from './support.ts';
import type { BudgetModule, InFlightBudget } from './support.ts';

jest.setTimeout(120_000);

interface MockCalls {
	created: number[];
	releases: number;
}

// The factory runs while the imports below are loaded (jest.mock is hoisted above them), so what it records lives in the mocked module
// itself and is read back with jest.requireMock.
jest.mock('../../../packages/headless/src/gatewayBudget.ts', () => {
	const actual = jest.requireActual<BudgetModule>('../../../packages/headless/src/gatewayBudget.ts');
	const mockCalls: MockCalls = { created: [], releases: 0 };
	return {
		...actual,
		mockCalls,
		createInFlightBudget: (limitBytes: number): InFlightBudget => {
			mockCalls.created.push(limitBytes);
			const real = actual.createInFlightBudget(limitBytes);
			return {
				tryReserve: bytesWanted => real.tryReserve(bytesWanted),
				// The test-only build: a release is recorded and does nothing.
				release: () => {
					mockCalls.releases++;
				},
				inFlight: () => real.inFlight(),
			};
		},
	};
}, { virtual: true });

const g = makeGatewayHarness('m3s6d-neg');

describe('M3-S6d NEG a build whose budget never releases (M3-AC24)', () => {
	afterEach(async () => {
		await g.cleanup();
	});

	test('ac24-09 NEG never releasing: after a 100 MiB upload answered 200, the same upload gets the 503', async () => {
		if (!existsSync(budgetModulePath)) throw new Error('Missing seam (docs/test-plans/M3-S6d.md §Seams 1): packages/headless/src/gatewayBudget.ts does not exist, so no never-releasing build can be made');
		const { mockCalls } = jest.requireMock<{ mockCalls: MockCalls }>('../../../packages/headless/src/gatewayBudget.ts');
		const b = await bootServing(g);
		const upload = () => ({ method: 'POST', path: `/api/resources?${marker('neg')}=1`, headers: { ...bearer(b), 'Content-Type': multipart }, body: bytes(capUpload) });
		const first = await call(b.ctx, upload());
		expect(first.status).toBe(200);
		expect({ budgetsCreatedThroughTheModule: mockCalls.created, releasedThroughTheModule: mockCalls.releases >= 1 }).toEqual({ budgetsCreatedThroughTheModule: [167_772_160], releasedThroughTheModule: true });
		const next = await call(b.ctx, upload());
		expectBusy(next, 'the next 100 MiB upload in the never-releasing build');
	});
});
