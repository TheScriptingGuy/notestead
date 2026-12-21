// M3-AC11 opt-in and configuration (docs/test-plans/M3-S6.md; ADR-0003 Decision 5 and 6, ADR-0008 assets table).
//   cf01 GUARD: the gateway is off by default: no `gateway_token` secret is needed, and `/api/*` on the supervisor's endpoint
//        answers the endpoint's own 404 even with a token in both forms; nothing reaches the CLI's Data API.
//   cf02 GUARD (control): DATA_API_GATEWAY=false is the same as unset.
//   cf03 DATA_API_GATEWAY=true without the `gateway_token` secret file: the supervisor refuses to start (exit 64, one line naming
//        gateway_token, no CLI command run), as for any missing required secret (I-S6-3).
//   cf04 a gateway token shorter than 32 bytes (31) is refused the same way; the line names gateway_token and 32 and does not
//        contain the value. Control: 32 bytes start (cf05).
//   cf05 DATA_API_GATEWAY=true with a 32-byte token: the gateway answers `/api/ping` through the CLI; /healthz and /status keep
//        their bodies (the gateway adds routes under /api only).
import { afterEach, describe, expect, test } from '@jest/globals';
import { bootServing, call, makeGatewayHarness, marker } from './support.ts';

const g = makeGatewayHarness('m3s6-cfg');

describe('M3-AC11 the gateway is opt-in', () => {
	afterEach(async () => {
		await g.cleanup();
	});

	for (const [id, env] of [['cf01', { DATA_API_GATEWAY: undefined }], ['cf02', { DATA_API_GATEWAY: 'false' }]] as const) {
		test(`${id} GUARD gateway off (${id === 'cf01' ? 'DATA_API_GATEWAY unset' : 'DATA_API_GATEWAY=false'}): no token secret needed, /api/* is the endpoint's own 404, nothing reaches the CLI`, async () => {
			const b = await bootServing(g, { gatewayToken: null, gatewayEnv: env });
			const m = marker(id);
			for (const path of [`/api/ping?${m}`, `/api/notes?fields=id&${m}`]) {
				for (const headers of [{}, { Authorization: `Bearer ${'a'.repeat(64)}` }] as Record<string, string>[]) {
					const r = await call(b.ctx, { path, headers });
					expect(r.status).toBe(404);
					expect(r.text).toBe('{"error":"not found"}');
				}
			}
			expect(b.stub.with(m)).toEqual([]);
			// The endpoint itself is up (control).
			expect((await b.ctx.healthz()).status).toBe(200);
		});
	}
	test('cf03 DATA_API_GATEWAY=true without the gateway_token secret: exit 64, one line naming gateway_token, no CLI command', async () => {
		const r = await g.h.bootRefused({ DATA_API_GATEWAY: 'true' });
		expect(r.exits).toEqual([64]);
		expect(r.returned).toBe(false);
		expect(r.cliStarts).toBe(0);
		expect(r.lines.filter(l => l.includes('gateway_token'))).toHaveLength(1);
	});

	test('cf04 a 31-byte gateway token is refused (exit 64, names gateway_token and 32, no value); control: 32 bytes start', async () => {
		const short = `nstshort${'x'.repeat(23)}`;
		expect(Buffer.byteLength(short)).toBe(31);
		const r = await g.h.bootRefused({ DATA_API_GATEWAY: 'true' }, undefined, { gateway_token: `${short}\n` });
		expect(r.exits).toEqual([64]);
		expect(r.cliStarts).toBe(0);
		const named = r.lines.filter(l => l.includes('gateway_token'));
		expect(named).toHaveLength(1);
		expect(named[0]).toMatch(/\b32\b/);
		expect(r.lines.join('\n')).not.toContain(short);
	});

	test('cf05 a 32-byte token: the gateway serves /api/ping through the CLI; /healthz and /status keep their bodies', async () => {
		const token = `nst32${'k'.repeat(27)}`;
		expect(Buffer.byteLength(token)).toBe(32);
		const b = await bootServing(g, { gatewayToken: `${token}\n` });
		const m = marker('cf05');
		const r = await call(b.ctx, { path: `/api/ping?${m}`, headers: { Authorization: `Bearer ${token}` } });
		expect(r.text).not.toBe('{"error":"not found"}');
		expect(r.status).toBe(200);
		expect(b.stub.with(m)).toHaveLength(1);
		const healthz = await b.ctx.healthz();
		expect(healthz.status).toBe(200);
		expect(healthz.body.state).toBe('ready');
		const status = await b.ctx.status();
		expect(status.body).toHaveProperty('apiUp', true);
		expect(status.body).toHaveProperty('cliVersion');
	});
});
