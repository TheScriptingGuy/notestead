// M3-S3 M3-AC5 unit cases for the resource hold (ADR-0003 A9 §1 option A, user decision O16 = A; docs/test-plans/M3-S3.md):
// withApi(fn, { resource: id }) holds fn while the resource reads encryption_applied 0 and encryption_blob_encrypted 1,
// polling the injected `probeResource` every 1 s, inside the call's one CYCLE_QUEUE_TIMEOUT bound from its arrival (A9 §3).
//   rh01 the blob turns decrypted 5 s after the call: fn has not run at 4.9 s and has run by 6.1 s; the probe got the id.
//   rh02 the blob stays encrypted: refused at CYCLE_QUEUE_TIMEOUT (not at 59 s) with the 503 shape, an integer Retry-After
//        in [5, 60] and the text "still being downloaded"; fn never ran.
//   rh03 NEG a resource whose blob is decrypted is not held: fn runs without any fake time passing.
import { afterEach, describe, expect, test } from '@jest/globals';
import { advance, makeHarness } from '../m3-s2/support/harness.ts';
import type { Ctx } from '../m3-s2/support/harness.ts';
import { advanceTo, holdWithApi, quiet } from './support.ts';
import type { ResourceProbe } from './support.ts';

const h = makeHarness('m3s3-resource-hold');
const rid = 'a1b2c3d4e5f60718293a4b5c6d7e8f90';

const bootWith = async (probe: ResourceProbe): Promise<Ctx> => {
	const ctx = await h.boot({ env: quiet, options: { probeResource: probe } });
	await ctx.untilState('serving', 30_000);
	await advance(15_000);
	return ctx;
};

describe('M3-AC5 resource hold (ADR-0003 A9 §1, O16 = A; fake timers)', () => {
	afterEach(async () => {
		await h.cleanup();
	});

	test('rh01 a held file read runs once the resource reads encryption_blob_encrypted 0 (not before)', async () => {
		let decryptedFrom = Number.POSITIVE_INFINITY;
		const ids: string[] = [];
		const ctx = await bootWith(async (_api, id) => {
			ids.push(id);
			return { encryption_applied: 0, encryption_blob_encrypted: Date.now() >= decryptedFrom ? 0 : 1 };
		});
		const t0 = Date.now();
		decryptedFrom = t0 + 5_000;
		let ranAt: number | undefined;
		const call = holdWithApi(ctx)(async () => {
			ranAt = Date.now();
		}, { resource: rid });
		await advanceTo(t0 + 4_900);
		const early = ranAt;
		await advanceTo(t0 + 6_100);
		await call;
		expect({ early: early === undefined ? 'held' : `ran at +${early - t0}`, ran: ranAt !== undefined, ids: [...new Set(ids)] }).toEqual({ early: 'held', ran: true, ids: [rid] });
	});

	test('rh02 a blob that stays encrypted: refused at CYCLE_QUEUE_TIMEOUT with the 503 shape and "still being downloaded"; fn never ran', async () => {
		const ctx = await bootWith(async () => ({ encryption_applied: 0, encryption_blob_encrypted: 1 }));
		const t0 = Date.now();
		let ran = false;
		let rejection: { status?: number; retryAfter?: number; body?: { error?: string } } | undefined;
		const call = holdWithApi(ctx)(async () => {
			ran = true;
		}, { resource: rid }).catch((error: unknown) => {
			rejection = error as typeof rejection;
		});
		await advanceTo(t0 + 59_000);
		const early = { ran, rejected: rejection !== undefined };
		await advanceTo(t0 + 61_100);
		await call;
		const ra = rejection?.retryAfter ?? Number.NaN;
		expect(early).toEqual({ ran: false, rejected: false });
		expect({ ran, status: rejection?.status, integer: Number.isInteger(ra), inRange: ra >= 5 && ra <= 60 }).toEqual({ ran: false, status: 503, integer: true, inRange: true });
		expect(rejection?.body?.error).toMatch(/still being downloaded/);
	});

	test('rh03 NEG a resource whose blob is decrypted is not held', async () => {
		const ctx = await bootWith(async () => ({ encryption_applied: 0, encryption_blob_encrypted: 0 }));
		const t0 = Date.now();
		let ranAt: number | undefined;
		const call = holdWithApi(ctx)(async () => {
			ranAt = Date.now();
		}, { resource: rid });
		await advance(0);
		await call;
		expect(ranAt).toBe(t0);
	});
});
