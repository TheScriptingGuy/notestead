// The gateway's budget for request bodies in flight (ADR-0003 A15 §4 (b), A18 §4). A request reserves the memory its buffered body
// will need before the body is read, and gives it back exactly once when the exchange has ended. A reservation that doesn't fit is
// refused and counts nothing; 0 bytes always fit (a request without a body is never refused for the budget).
export interface InFlightBudget {
	tryReserve: (bytes: number) => boolean;
	release: (bytes: number) => void;
	// What is reserved now (read-only observer).
	inFlight: () => number;
}

export const createInFlightBudget = (limitBytes: number): InFlightBudget => {
	let reserved = 0;
	return {
		tryReserve: bytes => {
			if (bytes <= 0) return true;
			if (reserved + bytes > limitBytes) return false;
			reserved += bytes;
			return true;
		},
		release: bytes => {
			reserved = Math.max(0, reserved - bytes);
		},
		inFlight: () => reserved,
	};
};
