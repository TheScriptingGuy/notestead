// M4-S9 the lead's C1 (docs/reviews/M4-S9-r1.md): a tag list of millions of items inside the 10 MiB body cap must be refused by the 50-item
// cap (R-S9 §3) without the stage first walking (and allocating for) every item. Both modes, the S2 registry against the stub Data API
// (tests/unit/m4-s5/support.ts start).
//   pc-hugelist-<mode>      manage_tags add, manage_tags remove, create_todo tags, each with hugeListItems "" items (the most items a
//                           request under mcpMaxBodyBytes can hold):
//                           (a) the stage alone (the exported argumentStage, with the schema tools/list serves) refuses with §3's cap text
//                               within hugeListStageBound: at most 500 ms and at most 64 MiB of RSS growth. Today it takes about 4 s and
//                               adds about 450 MB (the lead's measurement);
//                           (b) through tools/call: the same text, and nothing called (no withApi call, no Data API request).
//   pc-hugelist-neg-<mode>  NEG the cap's own size still gets the full walk: a 50-item list whose last item has a NUL, or is a number, is
//                           named at [49] (the walk reached the last item); 50 well-formed items pass the stage (withApi is called).
// Why these measures (QA's choice for C1): the time and RSS growth of one synchronous call to the stage are deterministic enough on the Pi
// (nothing else runs on the event loop during it) and tell the bug apart by about 8x on each side. They hold for either fix the lead
// allows (the list-length check before the walks, or allocation-free walks), so the row doesn't dictate the fix. A spy on the walks would.
// The HTTP layer's own cost (about 250 ms and 30 MB to parse such a body on the Pi) is outside (a) and bounded by contract ac17-hugelist-*.
import { afterEach, describe, expect, jest, test } from '@jest/globals';
import { call, texts, tool } from '../m4-s2/support.ts';
import type { RpcAnswer, S2UnderTest } from '../m4-s2/support.ts';
import { f1, modes, nA, start } from '../m4-s5/support.ts';
import { hugeListItems, listText, maxListItems, nulText, typeText } from '../../support/m4s9Hostile.ts';
import type { SchemaTool } from '../../support/m4s9Hostile.ts';
import { argumentStage } from '../../../packages/mcp/src/precheck.ts';
import { mcpMaxBodyBytes } from '../../../packages/mcp/src/index.ts';

// Before the fix each huge call costs about 4 s in the stage (twice per case: direct and through tools/call): a named budget.
jest.setTimeout(240_000);

const sync = { status: () => ({ state: 'serving' }), syncNow: async () => ({ state: 'done' }), nextSyncEta: () => null };
const hugeListStageBound = { ms: 500, rssBytes: 64 * 1024 * 1024 };

const cases = [
	{ name: 'manage_tags', prop: 'add', base: { note_id: nA } },
	{ name: 'manage_tags', prop: 'remove', base: { note_id: nA } },
	{ name: 'create_todo', prop: 'tags', base: { title: 'nst hugelist', notebook_id: f1 } },
] as const;

const served = async (s: S2UnderTest): Promise<SchemaTool[]> => ((await call(s, 'tools/list')).result?.tools ?? []) as unknown as SchemaTool[];
const schemaOf = (tools: SchemaTool[], name: string): Record<string, unknown> => {
	const t = tools.find(x => x.name === name);
	if (!t?.inputSchema) throw new Error(`precondition: ${name} is not served`);
	return t.inputSchema as Record<string, unknown>;
};
const refusedText = (r: ReturnType<typeof argumentStage>): string => ('refused' in r ? r.refused : '(passed the stage)');

describe('M4-S9 C1: huge tag lists are refused by the cap before the walks (unit, stub Data API, both modes)', () => {
	let s: S2UnderTest | undefined;
	afterEach(async () => {
		await s?.close();
		s = undefined;
	});

	for (const mode of modes) {
		test(`pc-hugelist-${mode} ${hugeListItems}-item lists in manage_tags add and remove and create_todo tags: the cap text within ${hugeListStageBound.ms} ms and ${hugeListStageBound.rssBytes / 2 ** 20} MiB in the stage; nothing called`, async () => {
			s = await start(mode, { sync });
			const tools = await served(s);
			const huge: string[] = Array.from({ length: hugeListItems }, () => '');
			const problems: string[] = [];
			const measured: string[] = [];
			for (const c of cases) {
				const label = `${c.name}.${c.prop}`;
				const schema = schemaOf(tools, c.name);
				if (!Object.hasOwn((schema.properties ?? {}) as Record<string, unknown>, c.prop)) throw new Error(`precondition: ${label} is not declared`);
				const args = { ...c.base, [c.prop]: huge };
				const body = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: c.name, arguments: args } });
				if (body.length >= mcpMaxBodyBytes) throw new Error(`precondition: ${label}'s request is ${body.length} bytes, not under the cap`);
				const want = listText(c.prop, hugeListItems);
				// (a) the stage alone: one synchronous call, timed and its RSS growth read around it.
				const rss0 = process.memoryUsage.rss();
				const t0 = performance.now();
				const staged = argumentStage(c.name, schema, args);
				const ms = Math.round(performance.now() - t0);
				const rss = process.memoryUsage.rss() - rss0;
				measured.push(`${label}: ${ms} ms, +${Math.round(rss / 2 ** 20)} MiB`);
				if (refusedText(staged) !== want) problems.push(`${label} stage: text ${JSON.stringify(refusedText(staged).slice(0, 160))}, want ${JSON.stringify(want)}`);
				if (ms > hugeListStageBound.ms) problems.push(`${label} stage: took ${ms} ms (bound ${hugeListStageBound.ms} ms)`);
				if (rss > hugeListStageBound.rssBytes) problems.push(`${label} stage: RSS grew ${Math.round(rss / 2 ** 20)} MiB (bound ${hugeListStageBound.rssBytes / 2 ** 20} MiB)`);
				// (b) through tools/call: the same refusal, before withApi.
				const calls = s.calls.length;
				const requests = s.stub.requests.length;
				const a: RpcAnswer = await tool(s, c.name, args);
				const text = texts(a).join('\n');
				if (a.result?.isError !== true || text !== want) problems.push(`${label} tools/call: ${a.result?.isError === true ? 'refused' : 'not refused'} with ${JSON.stringify(text.slice(0, 160))}, want ${JSON.stringify(want)}`);
				if (s.calls.length > calls || s.stub.requests.length > requests) problems.push(`${label} tools/call: ${s.calls.length - calls} withApi call(s), ${s.stub.requests.length - requests} Data API request(s) (want none)`);
			}
			expect({ problems, measured: measured.length }).toEqual({ problems: [], measured: cases.length });
		});

		test(`pc-hugelist-neg-${mode} NEG ${maxListItems}-item lists still get the full walk: a fault at [${maxListItems - 1}] is named; well-formed items pass the stage`, async () => {
			s = await start(mode, { sync });
			const problems: string[] = [];
			const last = maxListItems - 1;
			for (const c of cases) {
				const label = `${c.name}.${c.prop}`;
				const good = Array.from({ length: maxListItems }, (_, i) => `nsthl${i}`);
				for (const [what, value, want] of [
					['NUL', 'nst\u0000hl', nulText(`${c.prop}[${last}]`)],
					['number', 7, typeText(`${c.prop}[${last}]`, 'string')],
				] as const) {
					const a = await tool(s, c.name, { ...c.base, [c.prop]: [...good.slice(0, last), value] });
					const text = texts(a).join('\n');
					if (a.result?.isError !== true || text !== want) problems.push(`${label} ${what} at [${last}]: ${JSON.stringify(text.slice(0, 160))}, want ${JSON.stringify(want)}`);
				}
				const calls = s.calls.length;
				const a = await tool(s, c.name, { ...c.base, [c.prop]: good });
				if (s.calls.length === calls) problems.push(`${label} ${maxListItems} well-formed items: refused before withApi (${JSON.stringify(texts(a).join('\n').slice(0, 160))}), want them to pass the stage`);
			}
			expect(problems).toEqual([]);
		});
	}
});
