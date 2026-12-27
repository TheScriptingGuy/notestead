import { DataApiHttpError, DataApiUnreachableError } from './data-api-client/index.ts';
import { stdioDescribeRefusal } from './stdioMapper.ts';

describe('stdioDescribeRefusal', () => {
	const describe_ = stdioDescribeRefusal('http://127.0.0.1:41184');

	test('an unreachable Data API names the address and NOTESTEAD_DATA_API_URL', () => {
		const text = describe_(new DataApiUnreachableError('Data API GET /x did not answer'));
		expect(text).toContain('http://127.0.0.1:41184');
		expect(text).toContain('NOTESTEAD_DATA_API_URL');
	});

	test('a route that answers 404 (a gateway that does not serve this peer, a wrong prefix) is "cannot reach" too', () => {
		expect(describe_(new DataApiHttpError('GET', '/folders', 404))).toContain('cannot reach the Joplin Data API at http://127.0.0.1:41184');
	});

	test('a 403 names the token variable; a 503 passes the gateway\'s own text; anything else is not told', () => {
		expect(describe_(new DataApiHttpError('GET', '/x', 403))).toContain('NOTESTEAD_DATA_API_TOKEN');
		expect(describe_(new DataApiHttpError('GET', '/x', 503, 'The gateway is busy; retry in 5 s'))).toBe('The gateway is busy; retry in 5 s');
		expect(describe_(new DataApiHttpError('GET', '/x', 503))).toBeUndefined();
		expect(describe_(new DataApiHttpError('GET', '/x', 503, 'caf\u00e9'))).toBeUndefined();
		expect(describe_(new DataApiHttpError('GET', '/x', 500, 'SQLITE'))).toBeUndefined();
		expect(describe_(new Error('x'))).toBeUndefined();
	});
});
