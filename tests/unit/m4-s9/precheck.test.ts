// M4-S9 RED2: the precheck stage at the unit layer (docs/test-plans/M4-S9.md; ADR-0004 R-S9 §0, §2, §3, §5, §6, §7). The S2 registry under a
// real node:http server against the stub Data API (tests/unit/m4-s5/support.ts start, its seeded store), in both modes. Every row is generated
// from the descriptors tools/list serves (R-S9 §0: the stage reads them), and every refusal is judged before withApi: the withApi stand-in
// recorded no call and the stub saw no request.
//   pc-type-<mode>       every top-level argument of every served tool, with each JSON type its schema does not declare (null only where it is
//                        not allowed; a fraction and 2^53 for an integer): isError, exactly `Argument <name> must be <words>. Nothing was
//                        changed.`, a union's words in the schema's order (R-S9 addendum); the value never in the text; nothing called.
//   pc-type-nested-<mode> a wrong type as an array's item and in replace_text's members: §5's text with the addendum's path (`add[0]`,
//                        `replace_text.find`); nothing called.
//   pc-nul-<mode>        a NUL in every string field (nested ones too): §6's text exactly, with the path; nothing called.
//   pc-surrogate-<mode>  an unpaired surrogate in every string field: §6's text exactly, with the path; nothing called.
//                        NEG a well-formed pair (an emoji) in a title is not refused by the stage (withApi runs).
//   pc-title-<mode>      every title argument with 4097 UTF-16 code units (2048 emoji + 1): §7's text with n = 4097; nothing called. A tag name
//                        of 4097 as the second item of manage_tags add and remove and create_todo.tags: §7's text naming `<list>[1]`. NEG 4096 code units (2048 emoji)
//                        passes the stage (withApi runs).
//   pc-list-<mode>       51 and 1000 items in manage_tags add and remove and create_todo.tags; 51 copies of one name (duplicates count): §3's
//                        text exactly; nothing called. NEG 50 items pass the stage (withApi runs, the call answers ok).
//   pc-builtin-<mode>    the Conflicts and Trash ids as a parent (R-S9 §2): R-S4 §7's text; nothing called. NEG a listing scoped to them is
//                        not refused (reads are not refused).
//   pc-extra-<mode>      (VERIFY, the R-S9 addendum: "an undeclared member is never echoed") a NUL or an unpaired surrogate under an argument
//                        the schema doesn't declare, and in an undeclared key's own name: refused before withApi; the key never in the text.
//                        The exact wording for such a value is not ruled yet (plan §Disputes D7), so only these two facts are asserted.
//   pc-order-<mode>      one call with faults of two stages answers the earlier stage's text (§0: types, string content, lengths, built-in ids,
//                        then the sanitizer); within a stage the first failing value is named, in argument order, then depth first; the list
//                        cap before an item's length (the addendum's Q-S9-8).
import { afterEach, describe, expect, jest, test } from '@jest/globals';
import { call, tool, texts } from '../m4-s2/support.ts';
import type { RpcAnswer, S2UnderTest } from '../m4-s2/support.ts';
import { f1, f2, modes, nA, nB, nTr1, resPng, start } from '../m4-s5/support.ts';
import {
	builtInParentFields, builtInText, builtIns, argPath, capListFields, fieldKey, listText, marker, maxListItems, nulText, recipes, stringFields,
	surrogateText, tagNameFields, titleFields, titleText, topProps, typeText, withValueAt, wrongValuesFor,
} from '../../support/m4s9Hostile.ts';
import type { Field, Fixture, SchemaTool } from '../../support/m4s9Hostile.ts';

// Before the stage exists, the over-cap lists really run against the stub (1000 tags): a named budget, not the 5 s default.
jest.setTimeout(120_000);

const sync = { status: () => ({ state: 'serving' }), syncNow: async () => ({ state: 'done' }), nextSyncEta: () => null };
// The precheck runs before withApi, so the ids only need to be well-formed; the seeded ones also let the NEG rows run.
const fx: Fixture = { note: nA, note2: nB, todo: nA, folder: f1, folder2: f2, tag: 'b5000000000000000000000000000001', trashedNote: nTr1, resource: resPng, conflict: 'c5000000000000000000000000000001' };
const served = async (s: S2UnderTest): Promise<SchemaTool[]> => ((await call(s, 'tools/list')).result?.tools ?? []) as unknown as SchemaTool[];
const baseArgs = (name: string): Record<string, unknown> => recipes[name].args(fx, 'pc');
const emoji = '\u{1F600}';

interface Judged {
	label: string;
	isError: boolean;
	text: string;
	withApi: number;
	requests: number;
}

// One call; what it answered and whether anything past the stage ran.
const judged = async (s: S2UnderTest, label: string, name: string, args: Record<string, unknown>): Promise<Judged> => {
	const calls = s.calls.length;
	const requests = s.stub.requests.length;
	const a: RpcAnswer = await tool(s, name, args);
	return { label, isError: a.result?.isError === true, text: texts(a).join('\n'), withApi: s.calls.length - calls, requests: s.stub.requests.length - requests };
};

// A refusal by the stage: isError, the text exactly, nothing called, no marker in the text.
const refusalProblems = (j: Judged, want: string | RegExp, mark?: string): string[] => {
	const problems: string[] = [];
	if (!j.isError) problems.push(`${j.label}: not refused`);
	if (typeof want === 'string' ? j.text !== want : !want.test(j.text)) problems.push(`${j.label}: text ${JSON.stringify(j.text.slice(0, 200))}, want ${typeof want === 'string' ? JSON.stringify(want) : String(want)}`);
	if (j.withApi > 0 || j.requests > 0) problems.push(`${j.label}: ${j.withApi} withApi call(s), ${j.requests} Data API request(s) (want none: the stage runs before withApi)`);
	if (mark && j.text.includes(mark)) problems.push(`${j.label}: the value is in the text`);
	return problems;
};

const passesStage = (j: Judged): string[] => (j.withApi > 0 ? [] : [`${j.label}: refused before withApi (${JSON.stringify(j.text.slice(0, 160))}), want it to pass the stage`]);

const isNested = (f: Field): boolean => f.path.length > 1;

describe('M4-S9 the precheck stage (unit, stub Data API, both modes; ADR-0004 R-S9)', () => {
	let s: S2UnderTest | undefined;
	afterEach(async () => {
		await s?.close();
		s = undefined;
	});

	for (const mode of modes) {
		test(`pc-type-${mode} every top-level argument with a JSON type its schema does not declare: §5's text, nothing called`, async () => {
			s = await start(mode, { sync });
			const problems: string[] = [];
			const props = topProps(await served(s));
			expect(props.length).toBeGreaterThan(40);
			for (const p of props) {
				for (const v of wrongValuesFor(p)) {
					const label = `type ${p.tool}.${p.name} ${v.label}`;
					const j = await judged(s, label, p.tool, withValueAt(p.tool, baseArgs(p.tool), [p.name], v.value));
					const want = typeText(p.name, p.order);
					problems.push(...refusalProblems(j, want, 'nstwrongtype'));
				}
			}
			expect(problems).toEqual([]);
		});

		test(`pc-type-nested-${mode} a wrong type in an array's item and in replace_text: §5's text with the path, nothing called`, async () => {
			s = await start(mode, { sync });
			const problems: string[] = [];
			const nested = stringFields(await served(s)).filter(isNested);
			expect(nested.map(fieldKey).sort()).toEqual(['create_todo.tags[]', 'manage_tags.add[]', 'manage_tags.remove[]', 'update_note.replace_text.find', 'update_note.replace_text.replace']);
			for (const f of nested) {
				for (const v of [{ label: 'integer', value: 7 }, { label: 'object', value: { nstwrongtype: 1 } }]) {
					const label = `type ${fieldKey(f)} ${v.label}`;
					problems.push(...refusalProblems(await judged(s, label, f.tool, withValueAt(f.tool, baseArgs(f.tool), f.path, v.value)), typeText(argPath(f), 'string'), 'nstwrongtype'));
				}
			}
			expect(problems).toEqual([]);
		});

		for (const [kind, value, text] of [['nul', (m: string) => `nst\u0000${m}`, nulText], ['surrogate', (m: string) => `nst\uD800${m}`, surrogateText]] as const) {
			test(`pc-${kind}-${mode} ${kind === 'nul' ? 'a NUL' : 'an unpaired surrogate'} in every string field: §6's text, nothing called`, async () => {
				s = await start(mode, { sync });
				const problems: string[] = [];
				const fields = stringFields(await served(s));
				expect(fields.length).toBe(50);
				for (const f of fields) {
					const m = marker(`pc${kind}`);
					const j = await judged(s, `${kind} ${fieldKey(f)}`, f.tool, withValueAt(f.tool, baseArgs(f.tool), f.path, value(m)));
					problems.push(...refusalProblems(j, text(argPath(f)), m));
				}
				if (kind === 'surrogate') problems.push(...passesStage(await judged(s, 'surrogate NEG a well-formed pair', 'create_note', { title: `nst ${emoji} pair`, notebook_id: f1 })));
				expect(problems).toEqual([]);
			});
		}

		test(`pc-title-${mode} 4097 UTF-16 code units in every title and tag name: §7's text, nothing called; NEG 4096 passes the stage`, async () => {
			s = await start(mode, { sync });
			const problems: string[] = [];
			const over = `${emoji.repeat(2048)}a`;
			const at = emoji.repeat(2048);
			expect([over.length, at.length]).toEqual([4097, 4096]);
			for (const key of titleFields) {
				const [name, prop] = key.split('.');
				problems.push(...refusalProblems(await judged(s, `title ${key} 4097`, name, withValueAt(name, baseArgs(name), [prop], over)), titleText(prop, 4097)));
				problems.push(...passesStage(await judged(s, `title ${key} 4096`, name, withValueAt(name, baseArgs(name), [prop], at))));
			}
			for (const key of tagNameFields) {
				const [name, prop] = key.split('.');
				const args = { ...baseArgs(name), [prop]: ['nstshort', over] };
				problems.push(...refusalProblems(await judged(s, `title ${key}[] 4097`, name, args), titleText(`${prop}[1]`, 4097)));
			}
			expect(problems).toEqual([]);
		});

		test(`pc-list-${mode} more than ${maxListItems} items in a tag list: §3's text, nothing called; NEG ${maxListItems} items pass and answer ok`, async () => {
			s = await start(mode, { sync });
			const problems: string[] = [];
			for (const key of capListFields) {
				const [name, prop] = key.split('.');
				const list = (n: number): string[] => Array.from({ length: n }, (_, i) => `nstcap${i}`);
				for (const [label, items] of [['51', list(51)], ['1000', list(1000)], ['51 duplicates', Array.from({ length: 51 }, () => 'nstcapdup')]] as const) {
					problems.push(...refusalProblems(await judged(s, `list ${key} ${label}`, name, { ...baseArgs(name), [prop]: items }), listText(prop, items.length)));
				}
				const neg = await judged(s, `list ${key} ${maxListItems} NEG`, name, { ...baseArgs(name), [prop]: list(maxListItems) });
				problems.push(...passesStage(neg), ...(neg.isError ? [`${neg.label}: isError (${JSON.stringify(neg.text.slice(0, 160))})`] : []));
			}
			expect(problems).toEqual([]);
		});

		test(`pc-builtin-${mode} the Conflicts and Trash ids as a parent: R-S4 §7's text, nothing called; NEG a read scoped to them is not refused`, async () => {
			s = await start(mode, { sync });
			const problems: string[] = [];
			for (const key of builtInParentFields) {
				const [name, prop] = key.split('.');
				for (const b of builtIns) problems.push(...refusalProblems(await judged(s, `builtin ${key} ${b.name}`, name, withValueAt(name, baseArgs(name), [prop], b.id)), builtInText(b.id, b.name)));
			}
			for (const b of builtIns) {
				const j = await judged(s, `builtin NEG search_notes notebook ${b.name}`, 'search_notes', { query: `notebook:${b.id}` });
				if (j.text === builtInText(b.id, b.name)) problems.push(`${j.label}: a read was refused with the built-in text`);
			}
			expect(problems).toEqual([]);
		});

		test(`pc-extra-${mode} a NUL or a lone surrogate under an undeclared argument, or in its key: refused, nothing called, the key never echoed`, async () => {
			s = await start(mode, { sync });
			const problems: string[] = [];
			for (const [label, args] of [
				['nul value', { title: 'nst extra', notebook_id: f1, nstextrakey: 'a\u0000b' }],
				['surrogate value', { title: 'nst extra', notebook_id: f1, nstextrakey: { deeper: 'a\uD800b' } }],
				['nul in the key', { title: 'nst extra', notebook_id: f1, 'nstextrakey\u0000': 'x' }],
			] as const) {
				const j = await judged(s, `extra ${label}`, 'create_note', args);
				if (!j.isError) problems.push(`${j.label}: not refused`);
				if (j.text.includes('nstextrakey') || j.text.includes('deeper')) problems.push(`${j.label}: the undeclared key is in the text`);
				if (j.withApi > 0 || j.requests > 0) problems.push(`${j.label}: reached withApi`);
				if (!/ Nothing was changed\.$/.test(j.text)) problems.push(`${j.label}: the text does not end in " Nothing was changed."`);
			}
			expect(problems).toEqual([]);
		});

		test(`pc-order-${mode} faults of two stages answer the earlier stage's text (types, string content, lengths, built-in ids, sanitizer)`, async () => {
			s = await start(mode, { sync });
			const long = 'x'.repeat(4097);
			const [conflicts, trash] = builtIns;
			const cases: { label: string; name: string; args: Record<string, unknown>; want: string }[] = [
				{ label: 'types before NUL', name: 'create_note', args: { title: 'nst\u0000a', notebook_id: 7 }, want: typeText('notebook_id', 'string') },
				{ label: 'NUL before length', name: 'create_note', args: { title: long, body: 'nst\u0000b', notebook_id: f1 }, want: nulText('body') },
				{ label: 'surrogate before length', name: 'create_notebook', args: { title: long, parent_id: `nst\uDC00` }, want: surrogateText('parent_id') },
				{ label: 'length before built-in', name: 'create_note', args: { title: long, notebook_id: conflicts.id }, want: titleText('title', 4097) },
				{ label: 'list before built-in', name: 'create_todo', args: { title: 'nst order', notebook_id: trash.id, tags: Array.from({ length: 51 }, (_, i) => `t${i}`) }, want: listText('tags', 51) },
				{ label: 'first failing argument in argument order', name: 'create_note', args: { title: 7, notebook_id: 8 }, want: typeText('title', 'string') },
				{ label: 'first failing item, depth first', name: 'manage_tags', args: { note_id: nA, add: ['nstok', 5, 'nst\u0000'] }, want: typeText('add[1]', 'string') },
				{ label: 'first long tag name after the cap', name: 'create_todo', args: { title: 'nst order', notebook_id: f1, tags: ['a', 'b', 'c', 'x'.repeat(5000), 'y'.repeat(6000)] }, want: titleText('tags[3]', 5000) },
				{ label: 'cap before item length', name: 'create_todo', args: { title: 'nst order', notebook_id: f1, tags: [...Array.from({ length: 50 }, (_, i) => `t${i}`), 'x'.repeat(5000)] }, want: listText('tags', 51) },
				{ label: 'built-in before sanitizer', name: 'create_note', args: { title: 'nst order', notebook_id: conflicts.id, body: '![](file:///data/profile/database.sqlite)' }, want: builtInText(conflicts.id, conflicts.name) },
			];
			const problems: string[] = [];
			for (const c of cases) problems.push(...refusalProblems(await judged(s, `order ${c.label}`, c.name, c.args), c.want));
			expect(problems).toEqual([]);
		});
	}
});
