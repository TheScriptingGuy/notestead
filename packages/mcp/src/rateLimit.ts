// A sliding-minute limiter (ADR-0004 R-S1a §3). Only calls that were let through are recorded, so a refused call counts nothing.
const windowMs = 60_000;

export interface Limiter {
	// Seconds to wait (whole, 1..60) when `count` more calls don't fit; null when they do.
	retryAfter: (now: number, count: number) => number | null;
	record: (now: number, count: number) => void;
}

export const createLimiter = (limit: number): Limiter => {
	let stamps: number[] = [];
	const prune = (now: number): void => {
		stamps = stamps.filter(t => t > now - windowMs);
	};
	return {
		retryAfter: (now, count) => {
			if (count <= 0) return null;
			prune(now);
			if (stamps.length + count <= limit) return null;
			// The window has room again when enough of the oldest calls have left it.
			const needed = stamps.length + count - limit;
			const frees = needed <= stamps.length ? stamps[needed - 1] + windowMs : now + windowMs;
			return Math.min(60, Math.max(1, Math.ceil((frees - now) / 1000)));
		},
		record: (now, count) => {
			for (let i = 0; i < count; i++) stamps.push(now);
		},
	};
};
