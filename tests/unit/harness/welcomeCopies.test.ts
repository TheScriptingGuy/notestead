// M2-S10-U02 and U03 (docs/test-plans/M2-S10.md): `welcomeCopies` groups what a first web login added to an account into welcome copies and
// "others"; `serverAdditions` classifies the item names the server gained; `encryptedItemProblems` checks one server item's text. Messages
// name ids and the pin's titles, never an item's body or a value.
import { describe, expect, test } from '@jest/globals';
import { encryptedItemProblems, serverAdditions, welcomeAtPin, welcomeCopies } from '../../e2e/support/welcome.ts';
import type { Copy, InvFolder, InvNote, InvResource, Inventory } from '../../e2e/support/welcome.ts';

const id = (prefix: string, n: number): string => `${prefix}${String(n).padStart(2, '0')}`.padEnd(32, '0');

const folder = (fid: string, title: string, parent = ''): InvFolder => ({ id: fid, title, parent_id: parent, deleted_time: 0, encryption_applied: 0 });
const note = (nid: string, title: string, parent: string, resourceIds: string[] = []): InvNote => ({ id: nid, title, parent_id: parent, deleted_time: 0, is_conflict: 0, encryption_applied: 0, resourceIds });
const resource = (rid: string): InvResource => ({ id: rid, encryption_applied: 0 });

// The account before: a seed notebook with 2 notes.
const s0: Inventory = {
	folders: [folder(id('f', 0), 'Seed notebook')],
	notes: [note(id('n', 0), 'Seed note 1', id('f', 0)), note(id('n', 1), 'Seed note 2', id('f', 0))],
	tags: [], resources: [],
};

// One complete copy number `k` (fresh ids): its folder, the 6 notes and the 3 resources.
const copyItems = (k: number): { folders: InvFolder[]; notes: InvNote[]; resources: InvResource[] } => {
	const fid = id(`c${k}f`, 0);
	const r = [id(`c${k}r`, 0), id(`c${k}r`, 1), id(`c${k}r`, 2)];
	const notes = welcomeAtPin.noteTitles.map((t, i) => {
		const refs = t === '1. Welcome to Joplin!' ? [r[0], r[1]] : t === '4. Tips' ? [r[2]] : [];
		return note(id(`c${k}n`, i), t, fid, refs);
	});
	return { folders: [folder(fid, welcomeAtPin.folderTitle)], notes, resources: r.map(resource) };
};

const withCopies = (...ks: number[]): Inventory => {
	const items = ks.map(copyItems);
	return {
		folders: [...s0.folders, ...items.flatMap(i => i.folders)],
		notes: [...s0.notes, ...items.flatMap(i => i.notes)],
		tags: [...s0.tags],
		resources: [...s0.resources, ...items.flatMap(i => i.resources)],
	};
};

describe('M2-S10 welcome copies and server additions', () => {
	describe('welcomeCopies (M2-S10-U02)', () => {
		test('one complete copy', () => {
			const r = welcomeCopies(s0, withCopies(1), welcomeAtPin);
			expect(r.others).toEqual([]);
			expect(r.copies).toHaveLength(1);
			expect(r.copies[0]).toMatchObject({ folderId: id('c1f', 0), complete: true, problems: [] });
			expect(r.copies[0].noteIds).toHaveLength(6);
			expect(r.copies[0].resourceIds).toHaveLength(3);
		});

		test('two complete copies with distinct ids (told apart by id, not by title)', () => {
			const r = welcomeCopies(s0, withCopies(1, 2), welcomeAtPin);
			expect(r.others).toEqual([]);
			expect(r.copies.map(c => c.folderId).sort()).toEqual([id('c1f', 0), id('c2f', 0)]);
			expect(r.copies.every(c => c.complete)).toBe(true);
			expect(new Set(r.copies.flatMap(c => c.noteIds)).size).toBe(12);
		});

		test('no added item at all: no copy and nothing else', () => {
			expect(welcomeCopies(s0, s0, welcomeAtPin)).toEqual({ copies: [], others: [] });
		});

		test('a partial copy (5 notes) is incomplete and names the missing title', () => {
			const s1 = withCopies(1);
			s1.notes = s1.notes.filter(n => n.title !== '5. Joplin Privacy Policy');
			const r = welcomeCopies(s0, s1, welcomeAtPin);
			expect(r.copies).toHaveLength(1);
			expect(r.copies[0].complete).toBe(false);
			expect(r.copies[0].problems.join('\n')).toContain('5. Joplin Privacy Policy');
			expect(r.copies[0].noteIds).toHaveLength(5);
		});

		test('an extra note in a welcome folder makes the copy incomplete and names the note by id', () => {
			const s1 = withCopies(1);
			const extra = id('x', 1);
			s1.notes = [...s1.notes, note(extra, 'A note typed by a user', id('c1f', 0))];
			const r = welcomeCopies(s0, s1, welcomeAtPin);
			expect(r.copies[0].complete).toBe(false);
			expect(r.copies[0].problems.join('\n')).toContain(extra);
			expect(r.copies[0].problems.join('\n')).not.toContain('A note typed by a user');
			expect(r.others).toEqual([]);
		});

		test('a note with 1 of its 2 resources makes the copy incomplete', () => {
			const s1 = withCopies(1);
			s1.notes = s1.notes.map(n => (n.title === '1. Welcome to Joplin!' ? { ...n, resourceIds: n.resourceIds.slice(0, 1) } : n));
			const r = welcomeCopies(s0, s1, welcomeAtPin);
			expect(r.copies[0].complete).toBe(false);
			expect(r.copies[0].problems.join('\n')).toMatch(/1\. Welcome to Joplin!.*1.*2|1 of 2/);
		});

		test('a resource a note references but the account does not hold makes the copy incomplete', () => {
			const s1 = withCopies(1);
			s1.resources = s1.resources.slice(1);
			const r = welcomeCopies(s0, s1, welcomeAtPin);
			expect(r.copies[0].complete).toBe(false);
			expect(r.copies[0].problems.join('\n')).toContain(id('c1r', 0));
		});

		test('a note of the pin with a resource it should not have makes the copy incomplete', () => {
			const s1 = withCopies(1);
			s1.notes = s1.notes.map(n => (n.title === '2. Importing and exporting notes' ? { ...n, resourceIds: [id('c1r', 2)] } : n));
			expect(welcomeCopies(s0, s1, welcomeAtPin).copies[0].complete).toBe(false);
		});

		test('a conflict copy inside a welcome folder makes the copy incomplete', () => {
			const s1 = withCopies(1);
			s1.notes = s1.notes.map(n => (n.title === '4. Tips' ? { ...n, is_conflict: 1 } : n));
			expect(welcomeCopies(s0, s1, welcomeAtPin).copies[0].complete).toBe(false);
		});

		test('a duplicate pinned title in one copy makes it incomplete', () => {
			const s1 = withCopies(1);
			s1.notes = [...s1.notes, note(id('x', 2), '4. Tips', id('c1f', 0))];
			expect(welcomeCopies(s0, s1, welcomeAtPin).copies[0].complete).toBe(false);
		});

		test('an added tag, an added note outside any welcome folder and an added resource no copy references are others, by id', () => {
			const s1 = withCopies(1);
			s1.tags = [{ id: id('t', 1), title: 'a tag title' }];
			s1.notes = [...s1.notes, note(id('x', 3), 'a stray note title', id('f', 0))];
			s1.resources = [...s1.resources, resource(id('x', 4))];
			const r = welcomeCopies(s0, s1, welcomeAtPin);
			expect(r.copies).toHaveLength(1);
			expect(r.copies[0].complete).toBe(true);
			expect(r.others).toHaveLength(3);
			expect(r.others.join('\n')).toContain(id('t', 1));
			expect(r.others.join('\n')).toContain(id('x', 3));
			expect(r.others.join('\n')).toContain(id('x', 4));
			expect(r.others.join('\n')).not.toContain('a stray note title');
		});

		test('an added notebook with another title is an other', () => {
			const s1 = withCopies(1);
			s1.folders = [...s1.folders, folder(id('x', 5), 'Another notebook')];
			expect(welcomeCopies(s0, s1, welcomeAtPin).others.join('\n')).toContain(id('x', 5));
		});

		test('a "Welcome!" notebook already in S0 is not counted, and a note added to it is an other', () => {
			const before: Inventory = { ...s0, folders: [...s0.folders, folder(id('w', 0), 'Welcome!')] };
			const same = welcomeCopies(before, { ...before }, welcomeAtPin);
			expect(same).toEqual({ copies: [], others: [] });
			const after: Inventory = { ...before, notes: [...before.notes, note(id('x', 6), '0. About the web app', id('w', 0))] };
			const r = welcomeCopies(before, after, welcomeAtPin);
			expect(r.copies).toEqual([]);
			expect(r.others.join('\n')).toContain(id('x', 6));
		});

		test('a pin with another folder title finds no copy (the sensitivity S4 case)', () => {
			const r = welcomeCopies(s0, withCopies(1), { ...welcomeAtPin, folderTitle: 'Welcome' });
			expect(r.copies).toEqual([]);
			expect(r.others.length).toBeGreaterThan(0);
		});
	});

	describe('serverAdditions (M2-S10-U03)', () => {
		const one = copyItems(1);
		const copies: Copy[] = [{ folderId: one.folders[0].id, complete: true, problems: [], noteIds: one.notes.map(n => n.id).sort(), resourceIds: one.resources.map(r => r.id).sort() }];
		const n0 = ['info.json', `${id('n', 0)}.md`, `${id('n', 1)}.md`, `${id('f', 0)}.md`];
		const copyNames = [
			`${id('c1f', 0)}.md`,
			...copies[0].noteIds.map(n => `${n}.md`),
			...copies[0].resourceIds.map(r => `${r}.md`),
			...copies[0].resourceIds.map(r => `.resource/${r}`),
		];

		test('every name of the copy is a copy name; locks/ is ignored', () => {
			const r = serverAdditions(n0, [...n0, ...copyNames, 'locks/1_2_abc.json'], copies);
			expect(r.others).toEqual([]);
			expect(r.copyNames).toEqual([...copyNames].sort());
		});

		test('nothing added is nothing classified', () => {
			expect(serverAdditions(n0, [...n0], copies)).toEqual({ copyNames: [], others: [] });
		});

		test('a name that belongs to no copy is an other, with its name', () => {
			const r = serverAdditions(n0, [...n0, ...copyNames, `${id('x', 9)}.md`, '.sync/1.json', 'locks/1.json'], copies);
			expect(r.others.sort()).toEqual(['.sync/1.json', `${id('x', 9)}.md`].sort());
		});

		test('a resource blob whose id no copy references is an other', () => {
			expect(serverAdditions(n0, [...n0, `.resource/${id('x', 7)}`], copies).others).toEqual([`.resource/${id('x', 7)}`]);
		});

		test('a name that was already in n0 is not an addition', () => {
			expect(serverAdditions(n0, [...n0, `${id('n', 0)}.md`], copies)).toEqual({ copyNames: [], others: [] });
		});
	});

	describe('encryptedItemProblems (M2-S10-U03)', () => {
		const titles = welcomeAtPin.noteTitles;
		const encrypted = `\n\nid: ${id('c1n', 0)}\nparent_id: ${id('c1f', 0)}\nencryption_applied: 1\nencryption_cipher_text: JED01000000\ntype_: 1`;

		test('encryption_applied: 1 and no pinned title passes', () => {
			expect(encryptedItemProblems(`${id('c1n', 0)}.md`, encrypted, titles)).toEqual([]);
		});

		test('encryption_applied: 0 fails, with the item name and no value', () => {
			const text = 'SECRETBODYMARKER\n\nid: x\nencryption_applied: 0\ntype_: 1';
			const p = encryptedItemProblems('abc.md', text, titles);
			expect(p).toHaveLength(1);
			expect(p[0]).toContain('abc.md');
			expect(p[0]).not.toContain('SECRETBODYMARKER');
		});

		test('a missing encryption_applied line fails', () => {
			expect(encryptedItemProblems('abc.md', 'id: x\ntype_: 1', titles)).toHaveLength(1);
		});

		test('a pinned title in clear fails even when encryption_applied is 1', () => {
			const p = encryptedItemProblems('abc.md', `4. Tips${encrypted}`, titles);
			expect(p.length).toBeGreaterThanOrEqual(1);
			expect(p.join('\n')).toContain('abc.md');
		});

		test('both problems are reported', () => {
			expect(encryptedItemProblems('abc.md', '1. Welcome to Joplin!\n\nencryption_applied: 0', titles)).toHaveLength(2);
		});
	});
});
