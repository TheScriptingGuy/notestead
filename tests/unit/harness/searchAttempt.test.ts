// SEARCH-1 M2-AC37 (docs/test-plans/SEARCH-1.md D4, D7, S1-37-U01): `classifyAttempt(record)` turns the observations of one browser attempt into
// its outcome (`defect`, `indexed`, `heal-failed`, `invalid:<reason>`) and keeps the timeline's verdict beside it. A defect is what the retype
// protocol saw (the stale check lists fewer notes than REST holds, the heal lists them all); whether it was an `overlap` is the verdict's
// business, and a defect without an overlap is reported as "against the hypothesis" (D7). Synthetic records only.
import { describe, expect, test } from '@jest/globals';
import { classifyAttempt } from '../../e2e/support/searchAttempt.ts';
import type { AttemptRecord } from '../../e2e/support/searchAttempt.ts';

// A clean attempt that ends in a defect: overlap, the field control passed, REST holds the note and its word, the note list shows it,
// the stale check lists 0 of 1 and the heal lists 1 of 1.
const defect = (): AttemptRecord => ({
	variant: 'held',
	timelineVerdict: 'overlap',
	earlySync: false,
	fieldControl: true,
	quiescent: true,
	rest: { hasNote: true, hasWord: true },
	listedInWeb: true,
	stale: { expected: 1, listed: 0 },
	heal: { listed: 1 },
});

describe('classifyAttempt (M2-AC37)', () => {
	test('s1-37-u01 defect: overlap, field control listed, the stale check misses a note REST holds and the note list shows, the heal lists it', () => {
		expect(classifyAttempt(defect())).toEqual({ outcome: 'defect', verdict: 'overlap', reproduced: true, against: null });
	});

	test('s1-37-u01 indexed: the stale check lists every note REST holds (no heal needed)', () => {
		const r = { ...defect(), stale: { expected: 1, listed: 1 }, heal: null };
		expect(classifyAttempt(r)).toEqual({ outcome: 'indexed', verdict: 'overlap', reproduced: false, against: null });
	});

	test('s1-37-u01 indexed in a bulk attempt: all 10 listed of 10', () => {
		const r = { ...defect(), variant: 'bulk' as const, stale: { expected: 10, listed: 10 }, heal: null };
		expect(classifyAttempt(r).outcome).toBe('indexed');
	});

	test('s1-37-u01 a partial miss in a bulk attempt is a defect when the heal lists all of them', () => {
		const r = { ...defect(), variant: 'bulk' as const, stale: { expected: 10, listed: 6 }, heal: { listed: 10 } };
		expect(classifyAttempt(r)).toEqual({ outcome: 'defect', verdict: 'overlap', reproduced: true, against: null });
	});

	test('s1-37-u01 invalid:early-sync: a scheduled sync started between the upload and the arming click', () => {
		expect(classifyAttempt({ ...defect(), earlySync: true }).outcome).toBe('invalid:early-sync');
	});

	test('s1-37-u01 invalid:field-control: the control word was not listed, so the field did not run queries and no miss means anything', () => {
		const c = classifyAttempt({ ...defect(), fieldControl: false });
		expect(c.outcome).toBe('invalid:field-control');
		expect(c.reproduced).toBe(false);
	});

	test('s1-37-u01 invalid:rest: REST lacks the note, or the note lacks its word', () => {
		expect(classifyAttempt({ ...defect(), rest: { hasNote: false, hasWord: false } }).outcome).toBe('invalid:rest');
		expect(classifyAttempt({ ...defect(), rest: { hasNote: true, hasWord: false } }).outcome).toBe('invalid:rest');
	});

	test('s1-37-u01 invalid:not-quiescent and invalid:not-in-web-list: the stale check is only valid after quiescence and with the note decrypted in the web list', () => {
		expect(classifyAttempt({ ...defect(), quiescent: false }).outcome).toBe('invalid:not-quiescent');
		expect(classifyAttempt({ ...defect(), listedInWeb: false }).outcome).toBe('invalid:not-in-web-list');
	});

	test('s1-37-u01 heal-failed: the stale check missed and one unrelated change plus one retype still does not list the note (a finding, never retried)', () => {
		const c = classifyAttempt({ ...defect(), heal: { listed: 0 } });
		expect(c).toEqual({ outcome: 'heal-failed', verdict: 'overlap', reproduced: false, against: 'heal-failed' });
	});

	test('s1-37-u01 a miss with no heal recorded is heal-failed, never a defect', () => {
		expect(classifyAttempt({ ...defect(), heal: null }).outcome).toBe('heal-failed');
	});

	test('s1-37-u01 a defect with no overlap or an undetermined verdict is not reproduced and is reported against the hypothesis (D7)', () => {
		expect(classifyAttempt({ ...defect(), timelineVerdict: 'no-overlap' })).toEqual({ outcome: 'defect', verdict: 'no-overlap', reproduced: false, against: 'defect-without-overlap' });
		expect(classifyAttempt({ ...defect(), timelineVerdict: 'undetermined' })).toEqual({ outcome: 'defect', verdict: 'undetermined', reproduced: false, against: 'defect-undetermined' });
	});

	test('s1-37-u01 NEG control: an indexed attempt with no overlap is the expected result and carries no "against"', () => {
		const r = { ...defect(), variant: 'neg' as const, timelineVerdict: 'no-overlap' as const, stale: { expected: 1, listed: 1 }, heal: null };
		expect(classifyAttempt(r)).toEqual({ outcome: 'indexed', verdict: 'no-overlap', reproduced: false, against: null });
	});

	test('s1-37-u01 a defect in the NEG or BULKCTL variant is reported against the hypothesis whatever its verdict (D7)', () => {
		expect(classifyAttempt({ ...defect(), variant: 'neg' }).against).toBe('defect-in-control');
		expect(classifyAttempt({ ...defect(), variant: 'bulkctl' }).against).toBe('defect-in-control');
	});

	test('s1-37-u01 the invalid checks come before the miss: a missing field control with a miss is invalid, not a defect', () => {
		expect(classifyAttempt({ ...defect(), fieldControl: false, heal: { listed: 1 } }).outcome).toBe('invalid:field-control');
	});
});
