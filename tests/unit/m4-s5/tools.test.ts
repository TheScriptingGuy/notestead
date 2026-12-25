// M4-S5's five tools in tools/list and in the gate (docs/test-plans/M4-S5.md; ADR-0004 Decision 3 rows attach_file, list_trash,
// restore_from_trash, list_note_revisions; R-M4 §1 (one tool call is one withApi call), §3 (list_conflicts); R-S2 §2 (annotations); R-S6 §5 (the
// write-result item); R-S2 bump gates). The S2 registry under a real node:http server against the stub Data API, in both modes.
//   tl01 tools/list holds the five with the table's annotations, an object inputSchema, the properties and required arguments of QA's I2;
//        attach_file's schema has additionalProperties false and no `path`; list_note_revisions' description says restoring a revision is not
//        supported (I14). MCP_READ_ONLY lists only the three list tools of them, and attach_file and restore_from_trash are refused with no
//        Data API request.
//   tl02 no S5 tool is ever forwarded to /mcp; each is exactly one withApi call, write: true for attach_file and restore_from_trash and not
//        for the lists, and none asks for the search hold or a resource hold.
//   wr01 M4-AC14's write-result item (R-S6 §5) ends attach_file's and restore_from_trash's successful results, once; none on the lists, none
//        on a refusal.
//   gd01 GUARD (R-S2 bump gates) no S5 tool name is one upstream serves or we never serve.
//   gd02 GUARD an upstream listing tools with the S5 names is not captured for them: our descriptors stay, and no tools/call reaches /mcp.
import { afterEach, describe, expect, test } from '@jest/globals';
import { b64, revisionRestoreUnsupported, s5NameCollisions, s5ReadNames, s5ToolNames, s5Tools } from '../../support/m4s5Tools.ts';
import { readOnlyText } from '../../support/m4s2Tools.ts';
import { syncItemShape } from '../../support/m4s6SyncTools.ts';
import type { ContentItem } from '../../support/m4s6SyncTools.ts';
import { call, defaultUpstreamTools, listNames, startS2, texts, tool } from '../m4-s2/support.ts';
import type { RpcAnswer, S2UnderTest } from '../m4-s2/support.ts';
import { f1, forwardedCalls, isError, modes, nA, nTr1, seed, sent, start } from './support.ts';

describe('M4-S5 tools in tools/list and the gate (unit, stub Data API, both modes)', () => {
	let s: S2UnderTest | undefined;
	afterEach(async () => {
		await s?.close();
		s = undefined;
	});

	for (const mode of modes) {
		test(`tl01 (${mode}) tools/list: the five with the table's annotations and schemas; attach_file takes no path; MCP_READ_ONLY keeps the three lists`, async () => {
			s = await start(mode);
			const list = (await call(s, 'tools/list')).result?.tools ?? [];
			const view = s5Tools.map(row => {
				const t = list.find(x => x.name === row.name);
				const schema = (t?.inputSchema ?? {}) as { type?: unknown; properties?: Record<string, unknown>; required?: string[] };
				return { name: row.name, annotations: t?.annotations ?? null, type: schema.type ?? null, properties: Object.keys(schema.properties ?? {}).sort(), required: [...(schema.required ?? [])].sort() };
			});
			const attach = (list.find(t => t.name === 'attach_file')?.inputSchema ?? {}) as { additionalProperties?: unknown; properties?: Record<string, unknown> };
			const revisionsDescription = String(list.find(t => t.name === 'list_note_revisions')?.description ?? '');
			await s.close();
			s = await start(mode, { readOnly: true });
			const roNames = (await listNames(s)).filter(n => s5ToolNames.includes(n as typeof s5ToolNames[number]));
			const mark = s.stub.requests.length;
			const refusedAttach = await tool(s, 'attach_file', { note_id: nA, filename: 'a.png', mime: 'image/png', content_base64: b64(Buffer.from('ro')) });
			const refusedRestore = await tool(s, 'restore_from_trash', { id: nTr1 });
			expect({
				view,
				attach: { additionalProperties: attach.additionalProperties ?? null, path: Object.hasOwn(attach.properties ?? {}, 'path') },
				restoreUnsupported: revisionRestoreUnsupported.test(revisionsDescription),
				readOnly: { listed: roNames.sort(), attach: texts(refusedAttach), restore: texts(refusedRestore), sent: sent(s, mark) },
			}).toEqual({
				view: s5Tools.map(row => ({ name: row.name, annotations: row.annotations, type: 'object', properties: row.properties, required: row.required })),
				attach: { additionalProperties: false, path: false },
				restoreUnsupported: true,
				readOnly: { listed: [...s5ReadNames].sort(), attach: [readOnlyText], restore: [readOnlyText], sent: [] },
			});
		});

		test(`tl02 (${mode}) no S5 tool is forwarded to /mcp; each is one withApi call, write: true for attach_file and restore_from_trash`, async () => {
			s = await start(mode);
			const seen: Record<string, unknown>[] = [];
			const run = async (name: string, args: Record<string, unknown>): Promise<void> => {
				const mark = s!.calls.length;
				const a = await tool(s!, name, args);
				seen.push({ name, isError: isError(a), withApi: s!.calls.slice(mark).map(c => ({ write: c.options?.write === true, search: c.options?.search === true, resource: c.options?.resource ?? null })) });
			};
			const mark = s.stub.requests.length;
			await run('attach_file', { note_id: nA, filename: 'tl02.png', mime: 'image/png', content_base64: b64(Buffer.from('tl02')) });
			await run('list_trash', {});
			await run('restore_from_trash', { id: nTr1 });
			await run('list_note_revisions', { note_id: nA });
			await run('list_conflicts', {});
			const one = (write: boolean): unknown[] => [{ write, search: false, resource: null }];
			expect({ seen, forwarded: forwardedCalls(s, mark) }).toEqual({
				seen: [
					{ name: 'attach_file', isError: false, withApi: one(true) },
					{ name: 'list_trash', isError: false, withApi: one(false) },
					{ name: 'restore_from_trash', isError: false, withApi: one(true) },
					{ name: 'list_note_revisions', isError: false, withApi: one(false) },
					{ name: 'list_conflicts', isError: false, withApi: one(false) },
				],
				forwarded: [],
			});
		});
	}

	test('wr01 the write-result item ends attach_file\'s and restore_from_trash\'s successful results, once; none on the lists or a refusal', async () => {
		const events: string[] = [];
		const eta = '2026-12-25T10:00:30.000Z';
		const sync = { status: () => ({}), syncNow: async () => ({ state: 'running', cycle: 1 }), nextSyncEta: () => eta, waits: [], statusReads: 0, events };
		s = await startS2({ passthrough: false, sync, events, stub: { upstreamFilters: true } });
		seed(s);
		const of = (a: RpcAnswer): Record<string, unknown> => ({ isError: isError(a), item: syncItemShape((a.result?.content ?? []) as ContentItem[]) });
		const count = (a: RpcAnswer): number => syncItemShape((a.result?.content ?? []) as ContentItem[]).count;
		const okShape = { isError: false, item: { count: 1, last: true, synced: false, etaIso: true } };
		expect({
			attach_file: of(await tool(s, 'attach_file', { note_id: nA, filename: 'wr01.png', mime: 'image/png', content_base64: b64(Buffer.from('wr01')) })),
			restore_from_trash: of(await tool(s, 'restore_from_trash', { id: nTr1 })),
			list_trash: count(await tool(s, 'list_trash')),
			list_note_revisions: count(await tool(s, 'list_note_revisions', { note_id: nA })),
			list_conflicts: count(await tool(s, 'list_conflicts')),
			refused: count(await tool(s, 'restore_from_trash', { id: f1 })),
		}).toEqual({ attach_file: okShape, restore_from_trash: okShape, list_trash: 0, list_note_revisions: 0, list_conflicts: 0, refused: 0 });
	});

	test('gd01 GUARD no S5 tool name is one upstream serves (the cli-3.7.1 snapshot) or one we never serve', () => {
		expect(s5NameCollisions()).toEqual([]);
	});

	test('gd02 GUARD an upstream that lists the S5 names is not captured for them: our descriptors stay, and nothing is forwarded', async () => {
		const fake = s5ToolNames.map(name => ({ name, description: `nst upstream ${name}`, inputSchema: { type: 'object', properties: { nstUpstream: { type: 'string' } } } }));
		s = await startS2({ passthrough: true, stub: { upstreamFilters: true, upstreamTools: [...defaultUpstreamTools(), ...fake] } });
		seed(s);
		if (!await s.capture()) throw new Error('precondition: the passthrough did not capture upstream\'s tools/list');
		const list = (await call(s, 'tools/list')).result?.tools ?? [];
		const mark = s.stub.requests.length;
		await tool(s, 'list_trash');
		await tool(s, 'list_conflicts');
		expect({
			descriptions: s5ToolNames.filter(n => String(list.find(t => t.name === n)?.description ?? '').startsWith('nst upstream')),
			upstreamArgument: s5ToolNames.filter(n => Object.hasOwn(((list.find(t => t.name === n)?.inputSchema ?? {}) as { properties?: Record<string, unknown> }).properties ?? {}, 'nstUpstream')),
			listed: s5ToolNames.filter(n => list.some(t => t.name === n)),
			forwarded: forwardedCalls(s, mark),
		}).toEqual({ descriptions: [], upstreamArgument: [], listed: s5ToolNames, forwarded: [] });
	});
});
