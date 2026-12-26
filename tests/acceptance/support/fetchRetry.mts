// A bounded retry for fixture fetches from upstream hosts (C-Q10, docs/test-plans/M4-closeout.md; plan: docs/test-plans/M1-S1.md).
// A 5xx, a 429 or a network error is retried after 1, 2, 4 and 8 s (5 attempts in all, about 15 s of waiting), through
// the harness's timing primitive `retryWithBackoff` (tests/support/poll.ts). Any other status, a 404 included, ends at
// once. When every attempt fails, the error says "upstream outage", so an outage of the host is never read as a
// finding of the check under test.
import { retryWithBackoff } from '../../support/poll.ts';

export const defaultDelaysMs: readonly number[] = [1000, 2000, 4000, 8000];

export interface FetchRetryOptions {
	delaysMs?: readonly number[];
	sleep?: (ms: number) => Promise<void>;
	fetchImpl?: typeof fetch;
}

export class UpstreamOutageError extends Error {
	public readonly attempts: number;
	public constructor(url: string, attempts: number, last: string) {
		super(`upstream outage: ${url} ${last} after ${attempts} attempts`);
		this.name = 'UpstreamOutageError';
		this.attempts = attempts;
	}
}

export const isRetryableStatus = (status: number): boolean => status === 429 || (status >= 500 && status <= 599);

// Returns the body of the first 200 answer. Throws UpstreamOutageError once the retryable attempts are used up, and a
// plain Error naming the status for an answer that is not retried (404 and every other non-200, non-retryable status).
export const fetchBytesWithRetry = async (url: string, options: FetchRetryOptions = {}): Promise<Buffer> => {
	const doFetch = options.fetchImpl ?? fetch;
	const r = await retryWithBackoff<Buffer>(async () => {
		let res: Response;
		try {
			res = await doFetch(url);
		} catch (error) {
			return { retry: `failed: ${error instanceof Error ? error.message : String(error)}` };
		}
		if (res.status === 200) return { value: Buffer.from(await res.arrayBuffer()) };
		if (isRetryableStatus(res.status)) return { retry: `answered ${res.status}` };
		throw new Error(`fetching ${url} answered ${res.status} (not retried)`);
	}, { delaysMs: options.delaysMs ?? defaultDelaysMs, sleep: options.sleep });
	if ('value' in r) return r.value;
	throw new UpstreamOutageError(url, r.attempts, r.exhausted);
};
