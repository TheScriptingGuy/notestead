import { describeTargetFailure, labelDetail } from './stopTheWorldStrategy.ts';

describe('labels for /status (ADR-0003 A7 §5): our own words, never a server\'s text', () => {
	test.each([
		['auth:403', 'auth:403'],
		['rate-limited:30', 'rate-limited:30'],
		['unreachable:ECONNRESET', 'unreachable:ECONNRESET'],
		['HTTP 502', 'http:502'],
		['ECONNREFUSED', 'unreachable:ECONNREFUSED'],
		['timed out', 'unreachable:timeout'],
		['status "<script>note title</script>"', 'unexpected'],
		['not a Joplin Server ping response', 'unexpected'],
	])('%s → %s', (detail, label) => {
		expect(labelDetail(detail)).toBe(label);
	});

	test('the log line names the request and the status or code, and a 429\'s Retry-After', () => {
		expect(describeTargetFailure('auth:403')).toBe('POST /api/sessions answered 403 (auth:403)');
		expect(describeTargetFailure('rate-limited:3')).toBe('POST /api/sessions answered 429 (rate-limited:3; Retry-After 3 s)');
		expect(describeTargetFailure('unreachable:timeout')).toBe('POST /api/sessions failed (unreachable:timeout)');
		expect(describeTargetFailure('HTTP 502')).toBe('GET /api/ping failed (HTTP 502)');
		expect(describeTargetFailure('ECONNREFUSED')).toBe('GET /api/ping failed (ECONNREFUSED)');
	});
});
