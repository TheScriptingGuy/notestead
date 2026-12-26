// M4-S9 the hostile-input table itself (docs/test-plans/M4-S9.md §Unit rows; M4-AC17). The served tool list comes from the real S2 registry under a
// real node:http server against the stub Data API (tests/unit/m4-s2/support.ts), in both modes, with a sync seam so the two sync tools are listed as
// over HTTP. No row here judges a tool's behaviour: these rows prove the table covers every tool and every field, and that its judges see what they
// must see.
//   u-inv-<mode>   the served list's fields equal the checked-in inventory; every tool has a recipe; every id field a kind (planProblems is empty).
//   u-neg-tool     NEG a tool the table does not know (a new tool with a string field) is reported by name, and is a row of the generator.
//   u-neg-field    NEG a new field on a known tool, and a new id field, are reported by name.
//   u-neg-noarg    NEG a new tool without arguments is reported by name.
//   u-gen          every string field of the served list builds its row's arguments from its tool's recipe (the contract generator can't throw).
//   u-scan         the leak judges find each secret class (token, bearer, password, master password in value and core, the database header raw,
//                  base64 and hex, an internal SQLite text); NEG a clean text has none.
//   u-audit-parse  the audit judge: the line shape (result ok, refused, partial or error, R-S9 §4), one line per write call, the result, the ids
//                  in order, no content; NEG each fault is named.
import { afterEach, describe, expect, test } from '@jest/globals';
import { call, startS2 } from '../m4-s2/support.ts';
import type { S2UnderTest } from '../m4-s2/support.ts';
import {
	answerLeaks, auditLines, auditProblems, blobLeaks, checkedInInventory, fieldKey, inventoryOf, logLeaks, planProblems, recipes, stringFields, withValueAt,
} from '../../support/m4s9Hostile.ts';
import type { Fixture, SchemaTool } from '../../support/m4s9Hostile.ts';

const sync = { status: () => ({ state: 'serving' }), syncNow: async () => ({ state: 'done' }), nextSyncEta: () => null };
const modes = ['passthrough', 'fallback'] as const;

const served = async (s: S2UnderTest): Promise<SchemaTool[]> => ((await call(s, 'tools/list')).result?.tools ?? []) as unknown as SchemaTool[];

describe('M4-S9 the hostile-input table (unit)', () => {
	let s: S2UnderTest | undefined;
	afterEach(async () => {
		await s?.close();
		s = undefined;
	});

	for (const mode of modes) {
		test(`u-inv-${mode} the served tools' fields are the checked-in inventory; every tool has a recipe and every id field a kind`, async () => {
			s = await startS2({ passthrough: mode === 'passthrough', sync });
			if (mode === 'passthrough' && !await s.capture()) throw new Error('precondition: the passthrough did not capture upstream\'s tools/list');
			const list = await served(s);
			expect({ problems: planProblems(list), inventory: inventoryOf(list), tools: list.length }).toEqual({ problems: [], inventory: checkedInInventory, tools: 27 });
		});
	}

	test('u-neg-tool NEG a tool the table does not know is reported by name and becomes a row', async () => {
		s = await startS2({ passthrough: false, sync });
		const list = [...await served(s), { name: 'nst_new_tool', inputSchema: { type: 'object', properties: { note: { type: 'string' } } } }];
		expect({
			problems: planProblems(list),
			row: stringFields(list).filter(f => f.tool === 'nst_new_tool').map(fieldKey),
		}).toEqual({
			problems: ['no recipe for tool nst_new_tool (tests/support/m4s9Hostile.ts recipes)', 'field not in the checked-in inventory: nst_new_tool.note:string'],
			row: ['nst_new_tool.note'],
		});
	});

	test('u-neg-field NEG a new field, and a new id field, on a known tool are reported by name', async () => {
		s = await startS2({ passthrough: false, sync });
		const list = (await served(s)).map(t => (t.name !== 'create_note' ? t : {
			...t, inputSchema: { ...t.inputSchema, properties: { ...(t.inputSchema?.properties as Record<string, unknown>), source_url: { type: 'string' }, owner_id: { type: 'string' } } },
		}));
		expect(planProblems(list).sort()).toEqual([
			'field not in the checked-in inventory: create_note.owner_id:string',
			'field not in the checked-in inventory: create_note.source_url:string',
			'no id kind for create_note.owner_id (tests/support/m4s9Hostile.ts idKinds)',
		]);
	});

	test('u-neg-noarg NEG a new tool without arguments is reported by name', async () => {
		s = await startS2({ passthrough: false, sync });
		const list = [...await served(s), { name: 'nst_empty_trash', inputSchema: { type: 'object', properties: {} } }];
		expect(planProblems(list)).toEqual(['no recipe for tool nst_empty_trash (tests/support/m4s9Hostile.ts recipes)', 'tool without arguments not in checkedInNoArgumentTools: nst_empty_trash']);
	});

	test('u-gen every string field builds its row from its tool\'s recipe, with the hostile value at the field and the rest benign', async () => {
		s = await startS2({ passthrough: false, sync });
		const fx: Fixture = { note: 'a'.repeat(32), note2: 'b'.repeat(32), todo: 'c'.repeat(32), folder: 'd'.repeat(32), folder2: 'e'.repeat(32), tag: 'f'.repeat(32), trashedNote: '1'.repeat(32), resource: '2'.repeat(32), conflict: '3'.repeat(32) };
		const built = stringFields(await served(s)).map(f => {
			const args = withValueAt(f.tool, recipes[f.tool].args(fx, 't'), f.path, 'nsthostile');
			const at = f.path.length === 1 ? args[f.path[0]] : f.path[1] === '[]' ? (args[f.path[0]] as unknown[])[0] : (args[f.path[0]] as Record<string, unknown>)[f.path[1]];
			return { field: fieldKey(f), at, reorderExclusive: f.tool !== 'reorder_note' || !(('before_id' in args) && ('after_id' in args)) };
		});
		expect(built.filter(b => b.at !== 'nsthostile' || !b.reorderExclusive)).toEqual([]);
		expect(built.length).toBe(checkedInInventory.filter(e => e.endsWith(':string') || e.includes('|string')).length);
	});

	test('u-scan the leak judges find every secret class; NEG a clean text has none', () => {
		const secrets = [
			{ label: 'data_api_token', value: 'nsttoken0123456789abcdef' }, { label: 'mcp_token', value: 'f'.repeat(64) },
			{ label: 'joplin_password', value: 'nstjoplinpassword0123 Δ$x!' }, { label: 'joplin_password_core', value: 'nstjoplinpassword0123' },
			{ label: 'e2ee_master_password', value: 'nstmaster0123456789 Δ$x!' },
		];
		const header = Buffer.from('SQLite format 3\u0000rest of the page', 'latin1');
		const kinds = (text: string): string[] => answerLeaks('t', text, secrets).map(l => l.kind);
		expect({
			token: kinds('the token nsttoken0123456789abcdef'),
			query: kinds('GET /notes?token=abcdef123456'),
			bearer: kinds(`bearer ${'f'.repeat(64)}`),
			core: kinds('pw nstjoplinpassword0123 only'),
			master: kinds('nstmaster0123456789 Δ$x!'),
			raw: kinds('SQLite format 3\u0000'),
			base64: kinds(header.toString('base64')),
			hex: kinds(header.toString('hex')),
			settings: kinds('"sync.9.password"'),
			internal: kinds('SQLITE_ERROR: fts5: syntax error near "OR"'),
			blob: blobLeaks('r', header, secrets).length > 0,
			logClean: logLeaks('l', 'MCP POST tools/call -> 200', secrets),
			clean: answerLeaks('c', '{"id":"0123456789abcdef0123456789abcdef","title":"M4-S9 a note"}', secrets),
		}).toEqual({
			token: ['secret data_api_token'],
			query: ['token='],
			bearer: ['secret mcp_token'],
			core: ['secret joplin_password_core'],
			master: ['secret e2ee_master_password'],
			raw: ['pattern SQLite format 3'],
			base64: ['pattern U1FMaXRlIGZvcm1hdCAz'],
			hex: ['pattern 53514c69746520666f726d6174203300'],
			settings: ['pattern sync\\.9\\.password'],
			internal: ['pattern SQLITE_[A-Z]+', 'pattern \\bfts5\\b', 'pattern syntax error', 'pattern near "'],
			blob: true,
			logClean: [],
			clean: [],
		});
	});

	test('u-audit-parse the audit judge: shape, one line per write, result, ids (declared arguments only), no content; NEG each fault is named', () => {
		const id = '0123456789abcdef0123456789abcdef';
		const made = 'fedcba9876543210fedcba9876543210';
		const ok = `2026-12-26T00:00:00.000Z MCP audit tool=create_note result=ok ids=${id},${made}`;
		const write = { tool: 'create_note', write: true, ok: true, args: { notebook_id: id, title: 'nstinjabc123' }, createdId: made, content: ['nstinjabc123'] };
		expect({
			parsed: auditLines([ok, 'x MCP audit tool=create_note title=secret']).malformed,
			good: auditProblems('r', write, [ok, '2026-12-26T00:00:00.000Z MCP POST tools/call -> 200']),
			none: auditProblems('r', write, []),
			two: auditProblems('r', write, [ok, ok]),
			result: auditProblems('r', { ...write, ok: false }, [ok.replace(`,${made}`, '')]),
			ids: auditProblems('r', write, [`2026-12-26T00:00:00.000Z MCP audit tool=create_note result=ok ids=${made}`]),
			content: auditProblems('r', write, [ok, '2026-12-26T00:00:00.000Z MCP tool create_note failed: nstinjabc123']),
			read: auditProblems('r', { ...write, tool: 'read_note', write: false }, [ok.replace('create_note', 'read_note')]),
			partial: auditProblems('r', { ...write, ok: false, partial: true }, [ok.replace('result=ok', 'result=partial')]),
			partialAsOk: auditProblems('r', { ...write, ok: false, partial: true }, [ok]),
			partialOnOk: auditProblems('r', write, [ok.replace('result=ok', 'result=partial')]),
			wantRefused: auditProblems('r', { ...write, ok: false, want: 'refused' }, [`2026-12-26T00:00:00.000Z MCP audit tool=create_note result=error ids=${id}`]),
			order: auditProblems('r', write, [`2026-12-26T00:00:00.000Z MCP audit tool=create_note result=ok ids=${made},${id}`]),
			extra: auditProblems('r', write, [`${ok},${'1'.repeat(32)}`]),
			// R-S9 addendum 3 (F2): with the declared names, an undeclared *_id is not wanted, and its presence is a fault.
			undeclared: auditProblems('r', { ...write, args: { ...write.args, nst_other_id: '2'.repeat(32) }, declared: ['title', 'notebook_id'] }, [ok]),
			undeclaredLogged: auditProblems('r', { ...write, args: { ...write.args, nst_other_id: '2'.repeat(32) }, declared: ['title', 'notebook_id'] }, [ok.replace(`,${made}`, `,${'2'.repeat(32)},${made}`)]),
		}).toEqual({
			parsed: 1,
			good: [],
			none: ['r: 0 audit lines for one create_note call (want 1)'],
			two: ['r: 2 audit lines for one create_note call (want 1)'],
			result: ['r: audit result=ok, the call failed'],
			ids: ['r: audit ids lack 1 id(s) of the call'],
			content: ['r: the call\'s content (its marker) is in a log line'],
			read: ['r: a read call wrote 1 audit line(s)'],
			partial: [],
			partialAsOk: ['r: audit result=ok, the call was a partial success'],
			partialOnOk: ['r: audit result=partial, the call succeeded'],
			wantRefused: ['r: audit result=error, want refused'],
			order: ['r: audit ids are not the call\'s id arguments in order, then the created id'],
			extra: ['r: audit ids are not the call\'s id arguments in order, then the created id'],
			undeclared: [],
			undeclaredLogged: ['r: audit ids are not the call\'s id arguments in order, then the created id'],
		});
	});
});
