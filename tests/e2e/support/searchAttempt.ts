// SEARCH-1 M2-AC37 (docs/test-plans/SEARCH-1.md D4, D7, H3): the outcome of one browser attempt, from what the spec observed. Pure: no Playwright import.
// The outcome is what the retype protocol saw: `defect` (the stale check lists fewer notes than REST holds and the heal lists them all), `indexed`,
// `heal-failed`, or `invalid:<reason>` when a control failed, in which case no miss means anything. Whether a defect was caused by an overlap is the
// timeline's `verdict`, kept beside it; a defect that was not an `overlap` (or sits in a control variant) is reported in `against` (D7), never hidden.
import type { Verdict } from './searchIndexTimeline.ts';

export type AttemptVariant = 'held' | 'neg' | 'bulk' | 'bulkctl';

export interface AttemptRecord {
	variant: AttemptVariant;
	timelineVerdict: Verdict;
	// a `Starting scheduled sync` between the headless upload and the arming click
	earlySync: boolean;
	// the word of an already indexed note was listed in the same field
	fieldControl: boolean;
	// no search-index run started for 30 s and none is due
	quiescent: boolean;
	// REST holds the note(s) and the word(s)
	rest: { hasNote: boolean; hasWord: boolean };
	// the web note list shows the target decrypted
	listedInWeb: boolean;
	// the stale check: the notes REST holds that were checked, and how many the search listed
	stale: { expected: number; listed: number };
	// the heal's retype: how many were listed; null when no heal ran
	heal: { listed: number } | null;
}

export type AttemptOutcome =
	| 'defect' | 'indexed' | 'heal-failed'
	| 'invalid:early-sync' | 'invalid:field-control' | 'invalid:rest' | 'invalid:not-quiescent' | 'invalid:not-in-web-list';

export interface AttemptClass {
	outcome: AttemptOutcome;
	verdict: Verdict;
	// a defect with an overlap in a variant that is not a control (D7: "reproduced in the browser")
	reproduced: boolean;
	// "against the hypothesis" (D7), or null
	against: string | null;
}

export const classifyAttempt = (r: AttemptRecord): AttemptClass => {
	const result = (outcome: AttemptOutcome, against: string | null = null, reproduced = false): AttemptClass => ({ outcome, verdict: r.timelineVerdict, reproduced, against });
	if (r.earlySync) return result('invalid:early-sync');
	if (!r.fieldControl) return result('invalid:field-control');
	if (!r.rest.hasNote || !r.rest.hasWord) return result('invalid:rest');
	if (!r.quiescent) return result('invalid:not-quiescent');
	if (!r.listedInWeb) return result('invalid:not-in-web-list');
	if (r.stale.listed >= r.stale.expected) return result('indexed');
	if (r.heal === null || r.heal.listed < r.stale.expected) return result('heal-failed', 'heal-failed');
	const control = r.variant === 'neg' || r.variant === 'bulkctl';
	if (control) return result('defect', 'defect-in-control');
	if (r.timelineVerdict === 'overlap') return result('defect', null, true);
	return result('defect', r.timelineVerdict === 'no-overlap' ? 'defect-without-overlap' : 'defect-undetermined');
};
