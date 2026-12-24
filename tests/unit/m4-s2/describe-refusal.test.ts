// ADR-0004 R-S2 §5, the `headless` row (docs/test-plans/M4-S2.md §Seams M6): the supervisor's refusal mapper recognises the gate's
// classes by `instanceof` and returns R-M4 §2's first part; anything else gives undefined.
//   dr01 SyncingError(12) → `Notestead is syncing with the Joplin Server; retry in 12 s`; the search hold SyncingError(7, …) → `The
//        search index is still catching up after the sync; retry in 7 s`; ShuttingDownError → `Notestead is shutting down`.
//   dr02 NEG a plain Error, a TypeError, a string, undefined, and a look-alike object with the SyncingError shape (message, status
//        503, body.error, retryAfter) but not the class → undefined (no duck typing).
//   dr03 the supervisor passes it: packages/headless/src/supervisor.ts hands `describeRefusal` to createMcpServer (static).
import { describe, expect, test } from '@jest/globals';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { findRepoRoot } from '../../support/repoRoot.ts';

const src = join(findRepoRoot(), 'packages', 'headless', 'src');
interface GateModule {
	SyncingError: new (retryAfter: number, what?: string) => Error;
	ShuttingDownError: new () => Error;
	describeRefusal?: (error: unknown) => string | undefined;
}
const load = async (): Promise<Required<GateModule>> => {
	const m = (await import(join(src, 'apiQueue.ts'))) as GateModule;
	if (typeof m.describeRefusal !== 'function') throw new Error('Missing seam (M4-S2 plan §Seams M6, ADR-0004 R-S2 §5): packages/headless/src/apiQueue.ts exports no describeRefusal(error): string | undefined');
	return m as Required<GateModule>;
};

describe('M4-S2 R-S2 §5 the supervisor\'s refusal mapper (unit)', () => {
	test('dr01 both refusal classes map to R-M4 §2\'s first part', async () => {
		const { SyncingError, ShuttingDownError, describeRefusal } = await load();
		expect([new SyncingError(12), new SyncingError(7, 'The search index is still catching up after the sync'), new ShuttingDownError()].map(e => describeRefusal(e))).toEqual([
			'Notestead is syncing with the Joplin Server; retry in 12 s',
			'The search index is still catching up after the sync; retry in 7 s',
			'Notestead is shutting down',
		]);
	});

	test('dr02 NEG anything that is not one of the classes, a look-alike object included, maps to undefined', async () => {
		const { describeRefusal } = await load();
		const lookAlike = Object.assign(new Error('Notestead is syncing with the Joplin Server; retry in 12 s'), { status: 503, retryAfter: 12, body: { error: 'Notestead is syncing with the Joplin Server; retry in 12 s' } });
		const plain = { message: 'Notestead is shutting down', name: 'ShuttingDownError' };
		expect([new Error('x'), new TypeError('y'), 'Notestead is shutting down', undefined, lookAlike, plain].map(e => describeRefusal(e))).toEqual([undefined, undefined, undefined, undefined, undefined, undefined]);
	});

	test('dr03 the supervisor hands describeRefusal to createMcpServer', () => {
		const text = readFileSync(join(src, 'supervisor.ts'), 'utf8');
		const call = text.slice(text.indexOf('createMcpServer({'), text.indexOf('createMcpServer({') + 800);
		expect({ mounted: text.includes('createMcpServer({'), passes: /\bdescribeRefusal\b/.test(call) }).toEqual({ mounted: true, passes: true });
	});
});
