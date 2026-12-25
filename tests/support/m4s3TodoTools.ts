// The M4-S3 to-do tools, one source for the unit and contract rows (docs/test-plans/M4-S3.md §Tool table; ADR-0004 Decision 3 rows
// `create_todo`, `set_todo_due`, `set_todo_completed`; R-M4 §1; R-S7 §2; ADR-0003 A10 §3 / M4-AC22). A later ruling changes this file only.
// Upstream's /mcp has none of them at cli-v3.7.1 (`packages/lib/services/ai/tools/global/`: create_note takes `is_todo`, update_note takes
// `todo_completed`, nothing takes a due date), so they are gap tools: served by our REST implementation in every mode (passthrough,
// fallback, stdio), never forwarded to /mcp.
//   write  every one changes data: hidden by MCP_READ_ONLY, counted by the writes limit, one withApi(fn, { write: true }) (R-M4 §1).
//   guard  M4-AC22's probe: the argument holding an existing item's id and the kind its text names (QA's I4 for create_todo's notebook).
import { allowList, loadSnapshot, neverServed } from './m4s2Tools.ts';
import { folderTagReadNames, folderTagToolNames, folderTagTools } from './m4s4FolderTagTools.ts';
import { s5ReadNames, s5ToolNames, s5Tools } from './m4s5Tools.ts';
import { syncToolNames } from './m4s6SyncTools.ts';

export interface TodoToolRow {
	name: 'create_todo' | 'set_todo_due' | 'set_todo_completed';
	write: true;
	guard: { arg: string; kind: 'Note' | 'Notebook' };
	annotations: { readOnlyHint: boolean; destructiveHint: boolean; idempotentHint: boolean; openWorldHint: false };
}

export const todoTools: TodoToolRow[] = [
	// Two calls make two to-dos.
	{ name: 'create_todo', write: true, guard: { arg: 'notebook_id', kind: 'Notebook' }, annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false } },
	// Setting the same due date twice is setting it once; clearing removes an alarm the call can set again (not destructive).
	{ name: 'set_todo_due', write: true, guard: { arg: 'note_id', kind: 'Note' }, annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false } },
	// QA's I6: completing an already completed to-do keeps its completion time, so a repeat changes nothing.
	{ name: 'set_todo_completed', write: true, guard: { arg: 'note_id', kind: 'Note' }, annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false } },
];
export const todoToolNames = todoTools.map(t => t.name);

// Every gap tool (ours on every transport): the to-do tools (M4-S3), the notebook, tag and ordering tools (M4-S4,
// tests/support/m4s4FolderTagTools.ts) and the attachment, trash, revision and conflict tools (M4-S5, tests/support/m4s5Tools.ts). The rows
// that list our tools take their names and annotations from here.
export const gapTools: { name: string; write: boolean; annotations: TodoToolRow['annotations'] }[] = [...todoTools, ...folderTagTools, ...s5Tools];
export const gapToolNames: string[] = [...todoToolNames, ...folderTagToolNames, ...s5ToolNames];
// The gap tools MCP_READ_ONLY still lists (M4-S4: list_all_tags; M4-S5: list_trash, list_note_revisions, list_conflicts).
export const gapReadNames: string[] = [...folderTagReadNames, ...s5ReadNames];

// Every tools/list: the ten S2 names plus the gap tools; the supervisor (HTTP) adds the two sync tools, stdio doesn't (R-M4 §1).
export const stdioToolNames = [...allowList, ...gapToolNames];
export const httpToolNames = [...allowList, ...gapToolNames, ...syncToolNames];

// The R-S2 bump gate's companion (ADR-0004 "If upstream adds gap tools"): a gap tool's name must not be one upstream serves or we never
// serve. A pinned-CLI bump that adds `create_todo` upstream then fails here as well as in the snapshot gate, and the switch is reviewed.
export const gapNameCollisions = (): string[] => {
	const upstream = [...loadSnapshot().tools.map(t => t.name), ...neverServed];
	return todoToolNames.filter(n => upstream.includes(n));
};

// M4-AC5 NEG (mirrors upstream's Note.needAlarm, cli-v3.7.1 packages/lib/models/Note.ts:1077: is_todo && !todo_completed &&
// todo_due >= now && !is_conflict). The result carries this as its own text content item (QA's I3).
export const pastDueWarning = 'warning: due date is in the past; no alarm will fire';

// R-S7 §2 (M4-AC24): create_todo's text when the note exists but its body was not saved is create_note's text (QA's I7: "the same text").
export const bodyNotSavedText = (id: string, reason: string): string =>
	`Note ${id} was created with its title, but its body was not saved: ${reason}. Call update_note with id ${id} to set the body.`;

// R-S3 §2 (M4-AC24): the body was not saved and tags were requested (no tag step ran).
export const bodyAndTagsNotSavedText = (id: string, tags: string[], reason: string): string =>
	`Note ${id} was created with its title, but its body was not saved and its tags ${tags.join(', ')} were not added: ${reason}. Call update_note with id ${id} to set the body, then manage_tags to add the tags.`;
// R-S3 §2: the body was saved (or none given) and the tags failed part-way; `clauses` are the non-empty ones, in R-S3's order.
export const tagsPartText = (id: string, clauses: string[], reason: string): string =>
	`Note ${id} was created, but not all its tags were added: ${clauses.join('; ')}: ${reason}. Call manage_tags on note ${id} for the rest.`;
// R-S3 §4: a date without a time.
export const noTimeHint = (due: string): string => `due "${due}" has no time; give one, for example ${due}T09:00`;
// R-S3 §5: set_todo_completed on a plain note.
export const notATodoText = (id: string): string => `Note ${id} is not a to-do. Use set_todo_due to make it one. Nothing was changed.`;
// R-S3 §6: set_todo_due with a future date on a completed to-do (at most one warning item; a past date gives pastDueWarning instead).
export const completedWarning = 'warning: the to-do is completed; no alarm will fire unless it is reopened';

// The epoch ms of a wall-clock time in an IANA zone, computed here without the code under test: the zone's offset at a first guess, then
// at the corrected instant (two passes settle every time outside a DST gap or overlap; the gap and overlap rows are literal).
const offsetMs = (epoch: number, timeZone: string): number => {
	const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' })
		.formatToParts(new Date(epoch)).filter(p => p.type !== 'literal').map(p => [p.type, Number(p.value)]));
	return Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second) - Math.floor(epoch / 1000) * 1000;
};
export const zonedEpoch = (y: number, mo: number, d: number, h: number, mi: number, timeZone: string): number => {
	const wall = Date.UTC(y, mo - 1, d, h, mi);
	const first = wall - offsetMs(wall, timeZone);
	return wall - offsetMs(first, timeZone);
};

// Today's date in a zone, plus `days`, as YYYY-MM-DD and its parts.
export const dateIn = (timeZone: string, days: number, now = Date.now()): { iso: string; y: number; mo: number; d: number } => {
	const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date(now)).filter(x => x.type !== 'literal').map(x => [x.type, Number(x.value)]));
	const t = new Date(Date.UTC(p.year, p.month - 1, p.day + days));
	const y = t.getUTCFullYear();
	const mo = t.getUTCMonth() + 1;
	const d = t.getUTCDate();
	return { iso: `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`, y, mo, d };
};

// The `due` table (seam T1, parseDue(due, timeZone)). `expect` is the epoch ms, or 'refused'. `q` marks a row that depends on an open
// question (docs/test-plans/M4-S3.md §Questions); the architect's ruling changes the row, nothing else.
export interface DueRow {
	id: string;
	what: string;
	due: unknown;
	zone: string;
	expect: number | 'refused';
	q?: string;
}

const ams = 'Europe/Amsterdam';
export const dueRows: DueRow[] = [
	{ id: 'd01', what: 'no offset, winter (CET, +01:00)', due: '2027-01-15T09:00', zone: ams, expect: Date.UTC(2027, 0, 15, 8, 0) },
	{ id: 'd02', what: 'no offset, summer (CEST, +02:00)', due: '2027-07-15T09:00', zone: ams, expect: Date.UTC(2027, 6, 15, 7, 0) },
	{ id: 'd03', what: 'seconds', due: '2027-07-15T09:00:30', zone: ams, expect: Date.UTC(2027, 6, 15, 7, 0, 30) },
	{ id: 'd04', what: 'milliseconds', due: '2027-07-15T09:00:30.250', zone: ams, expect: Date.UTC(2027, 6, 15, 7, 0, 30, 250) },
	{ id: 'd05', what: 'an explicit offset is honoured as given, whatever the zone', due: '2027-07-15T09:00+02:00', zone: 'America/New_York', expect: Date.UTC(2027, 6, 15, 7, 0) },
	{ id: 'd06', what: 'Z', due: '2027-07-15T09:00Z', zone: ams, expect: Date.UTC(2027, 6, 15, 9, 0) },
	{ id: 'd07', what: 'a negative half-hour offset', due: '2027-07-15T09:00-05:30', zone: ams, expect: Date.UTC(2027, 6, 15, 14, 30) },
	{ id: 'd08', what: 'another zone (America/New_York, EST)', due: '2027-01-15T09:00', zone: 'America/New_York', expect: Date.UTC(2027, 0, 15, 14, 0) },
	{ id: 'd09', what: 'a half-hour zone (Asia/Kolkata)', due: '2027-01-15T09:00', zone: 'Asia/Kolkata', expect: Date.UTC(2027, 0, 15, 3, 30) },
	{ id: 'd10', what: 'UTC', due: '2027-01-15T09:00', zone: 'UTC', expect: Date.UTC(2027, 0, 15, 9, 0) },
	{ id: 'd11', what: 'epoch ms (a number) is taken as is', due: Date.UTC(2027, 0, 15, 8, 0), zone: 'Asia/Kolkata', expect: Date.UTC(2027, 0, 15, 8, 0) },
	{ id: 'd12', what: 'the day DST starts, after the change (CEST)', due: '2027-03-28T09:00', zone: ams, expect: Date.UTC(2027, 2, 28, 7, 0) },
	{ id: 'd13', what: 'the day DST ends, after the change (CET)', due: '2027-10-31T09:00', zone: ams, expect: Date.UTC(2027, 9, 31, 8, 0) },
	// R-S3 §3 (confirmed): the "compatible" rule.
	{ id: 'd14', what: 'a time in the spring gap (02:30 does not exist) moves forward by the gap: 03:30 CEST', due: '2027-03-28T02:30', zone: ams, expect: Date.UTC(2027, 2, 28, 1, 30), q: 'R-S3 §3' },
	{ id: 'd15', what: 'a time in the autumn overlap (02:30 happens twice) is the earlier one: 02:30 CEST', due: '2027-10-31T02:30', zone: ams, expect: Date.UTC(2027, 9, 31, 0, 30), q: 'R-S3 §3' },
	{ id: 'd16', what: 'refused: words', due: 'tomorrow at nine', zone: ams, expect: 'refused' },
	{ id: 'd17', what: 'refused: empty', due: '', zone: ams, expect: 'refused' },
	{ id: 'd18', what: 'refused: a day that does not exist (no roll-over to March)', due: '2027-02-30T09:00', zone: ams, expect: 'refused' },
	{ id: 'd19', what: 'refused: month 13', due: '2027-13-01T09:00', zone: ams, expect: 'refused' },
	{ id: 'd20', what: 'refused: hour 24', due: '2027-01-15T24:00', zone: ams, expect: 'refused' },
	{ id: 'd21', what: 'refused: minute 60', due: '2027-01-15T09:60', zone: ams, expect: 'refused' },
	{ id: 'd22', what: 'refused: an offset beyond ±14:00', due: '2027-01-15T09:00+25:00', zone: ams, expect: 'refused' },
	{ id: 'd23', what: 'refused: a date without a time', due: '2027-01-15', zone: ams, expect: 'refused', q: 'R-S3 §4' },
	{ id: 'd24', what: 'refused: a day-first local format', due: '15/01/2027 09:00', zone: ams, expect: 'refused' },
	{ id: 'd25', what: 'refused: a negative number', due: -1, zone: ams, expect: 'refused' },
	{ id: 'd26', what: 'refused: a fraction of a millisecond', due: 1799999999999.5, zone: ams, expect: 'refused' },
	{ id: 'd27', what: 'refused: beyond the Date range', due: 8.64e15 + 1, zone: ams, expect: 'refused' },
	{ id: 'd28', what: 'refused: a boolean', due: true, zone: ams, expect: 'refused' },
	{ id: 'd29', what: 'refused: an object', due: { at: '2027-01-15T09:00' }, zone: ams, expect: 'refused' },
];
