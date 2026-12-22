// M3-AC11 opt-in and configuration (docs/test-plans/M3-S6.md; ADR-0003 Decision 5 and 6, A14 §2 and §3; ADR-0008 assets table).
//   cf01 GUARD: the gateway is off by default (DATA_API_GATEWAY unset), off with `false` (cf02) and with the empty value (cf02b): no
//        `gateway_token` secret is needed, and `/api/*` on the supervisor's endpoint answers the endpoint's own 404 even with a
//        token in both forms; nothing reaches the CLI's Data API.
//   cf03 DATA_API_GATEWAY=true without the `gateway_token` secret file: exit 64, one line naming gateway_token, no CLI command.
//   cf04 a `gateway_token` that does not match `^[A-Za-z0-9._~-]{32,512}$` after one trailing newline is stripped (31 and 513
//        characters, a `+`, a space, `%`, `/`, a non-ASCII letter, two trailing newlines) → exit 64, one line naming gateway_token
//        and the rule (32), never the value; no CLI command.
//   cf05 control: 32 and 512 characters of the whole alphabet (`._~-` included), one trailing newline: the gateway serves
//        `/api/ping` through the CLI; /healthz and /status keep their bodies.
//   cf06 DATA_API_GATEWAY other than unset, empty, `true` or `false` (`True`, `TRUE`, `1`, `yes`, `on`, `true `, ` true`) → exit 64,
//        one line naming DATA_API_GATEWAY, no CLI command (compared exactly: no case folding, no trimming).
//   cf07 GATEWAY_ALLOW_FILE_URLS likewise, also while the gateway is off; control: `false` and the empty value start.
import { afterEach, describe, expect, test } from '@jest/globals';
import { bootServing, call, makeGatewayHarness, marker, newGatewayToken } from './support.ts';

const g = makeGatewayHarness('m3s6-cfg');

const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789._~-';
const tokenOf = (n: number): string => Array.from({ length: n }, (_, i) => alphabet[(i * 7) % alphabet.length]).join('');

describe('M3-AC11 the gateway is opt-in; its configuration (ADR-0003 A14 §2, §3)', () => {
	afterEach(async () => {
		await g.cleanup();
	});

	for (const [id, label, env] of [
		['cf01', 'DATA_API_GATEWAY unset', { DATA_API_GATEWAY: undefined }],
		['cf02', 'DATA_API_GATEWAY=false', { DATA_API_GATEWAY: 'false' }],
		['cf02b', 'DATA_API_GATEWAY empty', { DATA_API_GATEWAY: '' }],
	] as const) {
		test(`${id} GUARD gateway off (${label}): no token secret needed, /api/* is the endpoint's own 404, nothing reaches the CLI`, async () => {
			const b = await bootServing(g, { gatewayToken: null, gatewayEnv: env });
			const m = marker(id);
			for (const path of [`/api/ping?${m}`, `/api/notes?fields=id&${m}`, `/api/notes?token=${'a'.repeat(64)}&${m}`]) {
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

	test('cf04 a gateway_token outside ^[A-Za-z0-9._~-]{32,512}$ is refused: exit 64, names gateway_token and the rule, never the value', async () => {
		const bad: [string, string][] = [
			['31 characters', tokenOf(31)],
			['513 characters', tokenOf(513)],
			['a plus', `${tokenOf(40)}+x`],
			['a space', `${tokenOf(20)} ${tokenOf(20)}`],
			['a percent', `${tokenOf(40)}%41`],
			['a slash', `${tokenOf(40)}/x`],
			['a non-ASCII letter', `${tokenOf(40)}é`],
			['two trailing newlines', `${tokenOf(40)}\n`],
		];
		for (const [label, value] of bad) {
			const r = await g.h.bootRefused({ DATA_API_GATEWAY: 'true' }, undefined, { gateway_token: `${value}\n` });
			expect({ label, exits: r.exits, cliStarts: r.cliStarts }).toEqual({ label, exits: [64], cliStarts: 0 });
			const named = r.lines.filter(l => l.includes('gateway_token'));
			expect({ label, named: named.length }).toEqual({ label, named: 1 });
			expect({ label, rule: /\b32\b/.test(named[0]) }).toEqual({ label, rule: true });
			expect({ label, leaked: r.lines.join('\n').includes(value.trim()) }).toEqual({ label, leaked: false });
			await g.cleanup();
		}
	});

	test('cf05 control: 32 and 512 characters of the whole allowed alphabet start; /api/ping is served; /healthz and /status unchanged', async () => {
		for (const n of [32, 512]) {
			const token = tokenOf(n);
			for (const c of '._~-') expect(tokenOf(512).includes(c)).toBe(true);
			const b = await bootServing(g, { gatewayToken: `${token}\n` });
			const m = marker(`cf05${n}`);
			const r = await call(b.ctx, { path: `/api/ping?${m}`, headers: { Authorization: `Bearer ${token}` } });
			expect(r.text).not.toBe('{"error":"not found"}');
			expect({ n, status: r.status }).toEqual({ n, status: 200 });
			const q = await call(b.ctx, { path: `/api/ping?token=${token}&${m}=q` });
			expect({ n, status: q.status }).toEqual({ n, status: 200 });
			expect(b.stub.with(m)).toHaveLength(2);
			const healthz = await b.ctx.healthz();
			expect(healthz.status).toBe(200);
			expect(healthz.body.state).toBe('ready');
			const status = await b.ctx.status();
			expect(status.body).toHaveProperty('apiUp', true);
			expect(status.body).toHaveProperty('cliVersion');
			await g.cleanup();
		}
	});

	test('cf06 DATA_API_GATEWAY other than unset, empty, true or false → exit 64 naming the variable; no CLI command', async () => {
		for (const value of ['True', 'TRUE', '1', 'yes', 'on', 'true ', ' true', 'false ', 'off']) {
			const r = await g.h.bootRefused({ DATA_API_GATEWAY: value }, undefined, { gateway_token: `${newGatewayToken()}\n` });
			expect({ value, exits: r.exits, cliStarts: r.cliStarts }).toEqual({ value, exits: [64], cliStarts: 0 });
			expect({ value, named: r.lines.filter(l => l.includes('DATA_API_GATEWAY')).length }).toEqual({ value, named: 1 });
			await g.cleanup();
		}
	});

	test('cf07 GATEWAY_ALLOW_FILE_URLS other than unset, empty, true or false → exit 64, also with the gateway off; control: false and empty start', async () => {
		for (const gateway of ['true', undefined]) {
			for (const value of ['True', '1', 'yes', 'true ']) {
				const env: Record<string, string> = { GATEWAY_ALLOW_FILE_URLS: value };
				if (gateway) env.DATA_API_GATEWAY = gateway;
				const r = await g.h.bootRefused(env, undefined, { gateway_token: `${newGatewayToken()}\n` });
				expect({ gateway, value, exits: r.exits, cliStarts: r.cliStarts }).toEqual({ gateway, value, exits: [64], cliStarts: 0 });
				expect({ gateway, value, named: r.lines.filter(l => l.includes('GATEWAY_ALLOW_FILE_URLS')).length }).toEqual({ gateway, value, named: 1 });
				await g.cleanup();
			}
		}
		for (const value of ['false', '']) {
			const b = await bootServing(g, { gatewayEnv: { GATEWAY_ALLOW_FILE_URLS: value } });
			const m = marker('cf07');
			const r = await call(b.ctx, { path: `/api/ping?${m}`, headers: { Authorization: `Bearer ${b.token}` } });
			expect({ value, status: r.status }).toEqual({ value, status: 200 });
			await g.cleanup();
		}
	});
});
