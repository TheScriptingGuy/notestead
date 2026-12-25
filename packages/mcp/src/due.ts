// The due date of a to-do (ADR-0004 Decision 3, R-S3 §1, §3, §4): ISO-8601 with an offset, ISO-8601 without one (read in the configured zone),
// or epoch milliseconds. Pure: no clock, no `process.env`; the zone is a parameter.
//   - A wall-clock time that falls in a DST gap moves forward by the gap, and one in an overlap takes the earlier instant (Temporal's
//     `compatible` rule, what `Date` does in the process's zone).
//   - A date without a time is refused with a hint: an alarm needs a time.
//   - Nothing rolls over: 30 February, hour 24 and minute 60 are refused.
// `canonicalTimezone` and `processTimezone` are the zone rules of MCP_TIMEZONE and NOTESTEAD_TIMEZONE (R-S3 §1).

const maxEpoch = 8.64e15;

// The name Intl knows a zone by, or undefined for anything it rejects. A name with whitespace around it is not a zone. R-S3 §1, QA's I10: only an
// Area/Location name (it holds a `/`) or UTC/GMT is accepted, because Intl silently maps the legacy abbreviations and links without a `/` to
// another zone (`EST` to America/Panama, `CET` to Europe/Brussels, `PST` to America/Los_Angeles).
export const canonicalTimezone = (name: string): string | undefined => {
	if (name === '' || name !== name.trim()) return undefined;
	if (!name.includes('/') && !/^(?:utc|gmt)$/i.test(name)) return undefined;
	try {
		return new Intl.DateTimeFormat('en-US', { timeZone: name }).resolvedOptions().timeZone;
	} catch {
		return undefined;
	}
};

// The process's own zone (it follows `TZ`), or UTC when Intl has none to give.
export const processTimezone = (): string => {
	// `TZ` names the zone when it is an IANA name (the container's setting); otherwise Intl's own answer (the system's zone) is used.
	const fromEnv = process.env.TZ === undefined ? undefined : canonicalTimezone(process.env.TZ);
	if (fromEnv !== undefined) return fromEnv;
	try {
		return canonicalTimezone(Intl.DateTimeFormat().resolvedOptions().timeZone) ?? 'UTC';
	} catch {
		return 'UTC';
	}
};

const formatters = new Map<string, Intl.DateTimeFormat>();
// The zone's offset from UTC at an instant, in ms.
const offsetAt = (epoch: number, timeZone: string): number => {
	let f = formatters.get(timeZone);
	if (!f) {
		f = new Intl.DateTimeFormat('en-US', { timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' });
		formatters.set(timeZone, f);
	}
	const p: Record<string, number> = {};
	for (const part of f.formatToParts(new Date(epoch))) if (part.type !== 'literal') p[part.type] = Number(part.value);
	return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - Math.floor(epoch / 1000) * 1000;
};

// The instant of a wall-clock time (given as that time read as UTC) in a zone, by the `compatible` rule.
const instantIn = (wall: number, timeZone: string): number => {
	const day = 86_400_000;
	const before = offsetAt(wall - day, timeZone);
	const after = offsetAt(wall + day, timeZone);
	const candidates = [...new Set([before, after])].map(o => wall - o).filter(t => wall - t === offsetAt(t, timeZone)).sort((a, b) => a - b);
	// One instant, or two (an overlap: the earlier). None is a gap: the offset from before it, which moves the time forward.
	return candidates.length > 0 ? candidates[0] : wall - before;
};

const daysIn = (year: number, month: number): number => new Date(Date.UTC(year, month, 0)).getUTCDate();

const shown = (due: unknown): string => {
	try {
		return typeof due === 'string' ? JSON.stringify(due.length > 80 ? `${due.slice(0, 80)}...` : due) : (JSON.stringify(due) ?? String(due));
	} catch {
		return String(due);
	}
};

const iso = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?(Z|[+-]\d{2}(?::?\d{2})?)?$/;

export const parseDue = (due: unknown, timeZone: string): number => {
	const refuse = (): never => {
		throw new Error(`Invalid due ${shown(due)}: use ISO-8601 such as 2027-01-15T09:00 (read as ${timeZone} time) or 2027-01-15T09:00+02:00, or epoch milliseconds`);
	};
	if (typeof due === 'number') return Number.isInteger(due) && due >= 0 && due <= maxEpoch ? due : refuse();
	if (typeof due !== 'string') return refuse();
	if (/^\d{4}-\d{2}-\d{2}$/.test(due)) throw new Error(`due "${due}" has no time; give one, for example ${due}T09:00`);
	const m = iso.exec(due);
	if (!m) return refuse();
	const [year, month, day, hour, minute] = [m[1], m[2], m[3], m[4], m[5]].map(Number);
	const second = m[6] === undefined ? 0 : Number(m[6]);
	const ms = m[7] === undefined ? 0 : Number(m[7].padEnd(3, '0'));
	if (month < 1 || month > 12 || day < 1 || day > daysIn(year, month) || hour > 23 || minute > 59 || second > 59) return refuse();
	const wall = Date.UTC(year, month - 1, day, hour, minute, second, ms);
	let result: number;
	const zone = m[8];
	if (zone === undefined) {
		result = instantIn(wall, timeZone);
	} else if (zone === 'Z') {
		result = wall;
	} else {
		const digits = zone.slice(1).replace(':', '');
		const hours = Number(digits.slice(0, 2));
		const minutes = digits.length > 2 ? Number(digits.slice(2)) : 0;
		if (hours > 14 || minutes > 59 || (hours === 14 && minutes > 0)) return refuse();
		result = wall - (zone[0] === '-' ? -1 : 1) * (hours * 60 + minutes) * 60_000;
	}
	return result >= 0 && result <= maxEpoch ? result : refuse();
};
