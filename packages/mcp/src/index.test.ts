import { createServer } from 'node:http';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createMcpServer } from './index.ts';
import { createLimiter } from './rateLimit.ts';

describe('mcp', () => {
	describe('createLimiter', () => {
		test('admits up to the limit in a sliding minute, counts nothing it refuses, and gives a whole-second Retry-After', () => {
			const limiter = createLimiter(2);
			limiter.record(0, 1);
			limiter.record(1000, 1);
			expect(limiter.retryAfter(30_000, 1)).toBe(30);
			expect(limiter.retryAfter(30_000, 1)).toBe(30);
			expect(limiter.retryAfter(60_500, 1)).toBeNull();
		});

		test('a retry wait is never above 60 s', () => {
			const limiter = createLimiter(1);
			limiter.record(0, 1);
			expect(limiter.retryAfter(0, 1)).toBe(60);
		});
	});

	describe('createMcpServer authentication', () => {
		let server: Server | undefined;
		afterEach(() => new Promise<void>(resolve => {
			server?.closeAllConnections();
			if (server) server.close(() => resolve());
			else resolve();
		}));

		const start = async (): Promise<string> => {
			const token = 'a'.repeat(40);
			const handler = createMcpServer({
				serverVersion: '9.9.9',
				dataApi: async fn => fn({ baseUrl: 'http://127.0.0.1:1', token: 'x' }),
				config: { token, allowedOrigins: [], readOnly: false, callsPerMinute: 60, writesPerMinute: 10 },
				log: () => undefined,
				budget: { tryReserve: () => true, release: () => undefined, inFlight: () => 0 },
			});
			server = createServer((req, res) => handler.handle(req, res));
			await new Promise<void>(resolve => server?.listen(0, '127.0.0.1', resolve));
			return `http://127.0.0.1:${(server?.address() as AddressInfo).port}/mcp`;
		};

		test('a missing, wrong or query-only token gets 401; a foreign Origin with the right token gets 403', async () => {
			const url = await start();
			const body = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' });
			const post = async (target: string, headers: Record<string, string>): Promise<number> => (await fetch(target, { method: 'POST', body, headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', ...headers } })).status;
			expect(await post(url, {})).toBe(401);
			expect(await post(url, { Authorization: `Bearer ${'b'.repeat(40)}` })).toBe(401);
			expect(await post(`${url}?token=${'a'.repeat(40)}`, {})).toBe(401);
			expect(await post(url, { Authorization: `Bearer ${'a'.repeat(40)}`, Origin: 'https://evil.example' })).toBe(403);
			expect(await post(url, { Authorization: `Bearer ${'a'.repeat(40)}` })).toBe(200);
		});
	});
});
