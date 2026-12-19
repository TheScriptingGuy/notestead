// M3-S3 M3-AC6 with the REAL pinned CLI (docs/test-plans/M3-S3.md; docs/backlog/M3.md §M3-S3). Same harness as
// e2ee-decrypt.test.ts (support.ts): a throwaway joplin/server behind `web`, the E2EE other device, the real supervisor
// in this process. One fresh server user per test. SYNC_INTERVAL and WRITE_DEBOUNCE are 3600 s: cycles run only when the
// test asks (`requestSync`), so "between cycles" is exact.
//   ac6-01 cycle N brings a note from the other device, and a note created through REST before cycle N is synced in it:
//          /status.searchReady turns true ≤ 15 s after the Data API's /ping answers again, and at that moment ONE
//          GET /search finds both (no retry). searchReady is false whenever the Data API is down. Control: a plain search
//          made the moment the cycle ends does not find the new note yet (the index lag the flag exists for, S3).
//          Also after the initial cycle: ≤ 15 s, and one search finds the seeded note.
//   ac6-02 (§Seams 2) a call through withApi(fn, { search: true }) made during the cycle's outage, and one made the moment
//          it ends, run only once /status.searchReady is true, and their one search finds the note. Control: a plain
//          withApi call made at the same moment runs before searchReady.
//   ac6-neg-l6 limitation L6, current behaviour: between cycles a REST-created note is not found by search for 30 s
//          (3 × upstream's 10 s scheduleSyncTables timer) while it is readable by id and older notes are found, and no
//          sync runs; after the next cycle it is found. A pass here is the expected result today; a failure means an
//          upstream change (the CLI indexes in command mode) to report, and L6 to revisit.
import { afterAll, beforeAll, describe, expect, test } from '@jest/globals';
import { join } from 'node:path';
import { holdsFor } from '../../support/poll.ts';
import { createBack, createUser, deviceImage, makeSecret, removeBack, startStack } from '../support/headless.ts';
import type { Back, HeadlessStack, Secret, User } from '../support/headless.ts';
import { createStack, teardownStack, waitFor } from '../support/podman.ts';
import type { Stack } from '../support/podman.ts';
import { apiGet, attachmentBytes, bootSupervisor, createRestNote, folderIdByTitle, joinDevice, searchIds, seedRich, stopSupervisor, tag, uniqueWord } from './support.ts';
import type { RichSeed, Running } from './support.ts';

// M3-AC6: searchReady ≤ 15 s after /ping (S3 measured ~10 s, upstream's scheduleSyncTables timer).
const readyBoundMs = 15_000;

interface Sample {
	t: number;
	up: boolean;
	apiUp?: unknown;
	searchReady?: unknown;
}

// /ping and /status every 100 ms until stopped.
const startSampler = (r: Running): { samples: Sample[]; stop: () => Promise<void> } => {
	const samples: Sample[] = [];
	let on = true;
	const loop = waitFor('the /ping + /status sampler', async () => {
		const [up, status] = await Promise.all([r.pingUp(), r.status().catch(() => undefined)]);
		samples.push({ t: Date.now(), up, apiUp: status?.body.apiUp, searchReady: status?.body.searchReady });
		return on ? undefined : true;
	}, { timeoutMs: 40 * 60_000, intervalMs: 100 });
	return { samples, stop: async () => {
		on = false;
		await loop;
	} };
};

// The first sample at or after `from` where /ping answers, after at least one where it did not.
const pingBackAfter = (samples: Sample[], from: number): number | undefined => {
	const after = samples.filter(s => s.t >= from);
	const down = after.findIndex(s => !s.up);
	if (down < 0) return undefined;
	return after.slice(down).find(s => s.up)?.t;
};

// A missing seam fails at once (searchReady() throws "Missing feature"), not after the wait.
const untilSearchReady = async (r: Running, what: string): Promise<number> => {
	if (await r.searchReady()) return Date.now();
	return waitFor(what, async () => (await r.searchReady() ? Date.now() : undefined), { timeoutMs: 120_000, intervalMs: 100 });
};

describe('M3-S3 M3-AC6 search freshness with the real CLI and a throwaway server (in-process supervisor)', () => {
	let stack: Stack | undefined;
	let back: Back | undefined;
	let hs: HeadlessStack;
	const running: { r: Running; secrets: Secret[] }[] = [];
	const logsDir = (): string => join(stack?.logsDir ?? '/tmp', 'm3-s3');

	beforeAll(async () => {
		stack = createStack('m3s3search', 'm3-s3');
		back = createBack(stack);
		hs = await startStack(stack, back);
		deviceImage();
	}, 60 * 60_000);

	afterAll(async () => {
		for (const { r, secrets } of running) await stopSupervisor(r, logsDir(), secrets);
		teardownStack(stack);
		removeBack(back);
	}, 5 * 60_000);

	const setUp = async (label: string): Promise<{ user: User; master: Secret; seed: RichSeed; r: Running }> => {
		const user = await createUser(hs.server);
		const master = makeSecret('e2ee_master_password');
		const seed = seedRich(hs, user, master, label, logsDir());
		const list: Running[] = [];
		const r = await bootSupervisor(hs, { label, user, master, secrets: [user.password, master], logsDir: logsDir() }, list).finally(() => {
			for (const x of list) running.push({ r: x, secrets: [user.password, master] });
		});
		return { user, master, seed, r };
	};

	const addFromDevice = (user: User, master: Secret, label: string): { id: string; word: string } => {
		const t = tag();
		const word = uniqueWord('m3s3dev');
		const title = `M3-S3 device note ${t}`;
		const joined = joinDevice(hs, user, master, label, { add: {
			folder: `M3-S3 device folder ${t}`,
			notes: [{ title, body: `From the other device ${word}` }],
			tag: { title: `m3s3devtag${t}`, note: title },
			attachment: { note: `M3-S3 device attachment ${t}`, fileName: `m3s3-dev-${t}.bin`, bytes: attachmentBytes() },
		} }, logsDir());
		const id = joined.added?.notes[0]?.id;
		if (!id) throw new Error(`the joining device reported no note: ${JSON.stringify(joined)}`);
		return { id, word };
	};

	test('ac6-01 (M3-AC6) after cycle N, /status.searchReady turns true ≤ 15 s after /ping and one search then finds the other device\'s note and the REST note written before cycle N', async () => {
		const { user, master, seed, r } = await setUp('ac6-01');
		// Two samplers: the device join below runs `podman run` synchronously and blocks this process's event loop for
		// ~20 s, so a /ping in flight across it times out and records a false "down" (dispute D3). The first sampler covers
		// the initial cycle and stops before the join; the second starts after it, before cycle N.
		const initial = startSampler(r);
		let sampler: ReturnType<typeof startSampler> | undefined;
		try {
			// The initial cycle: the seam exists, it turns true within the bound, and one search finds the seeded note.
			const firstUp = initial.samples.find(s => s.up)?.t ?? Date.now();
			const initialReady = await untilSearchReady(r, 'searchReady after the initial cycle');
			expect(initialReady - firstUp).toBeLessThanOrEqual(readyBoundMs + 500);
			expect(await r.withApi(api => searchIds(api, seed.note.word))).toEqual([seed.note.id]);

			// Before cycle N: a REST note and a note from the other device.
			const restWord = uniqueWord('m3s3rest');
			const restId = await createRestNote(r, await folderIdByTitle(r, seed.folder), `M3-S3 REST note ${tag()}`, `Written through REST ${restWord}`);
			await initial.stop();
			const device = addFromDevice(user, master, 'ac6-01');
			sampler = startSampler(r);
			// Control for the measurement: the new sampler sees the old server up before the cycle starts.
			await waitFor('the second sampler\'s first /ping answer', async () => (sampler?.samples.some(s => s.up) ? true : undefined), { timeoutMs: 10_000, intervalMs: 50 });

			const cycleStart = Date.now();
			await r.sup.strategy.requestSync('manual');
			// Control: the moment the cycle ends the index has not caught up (S3: ~10 s after the restart).
			const early = await r.withApi(api => searchIds(api, device.word));
			const ready = await untilSearchReady(r, 'searchReady after cycle N');
			// One search each, no retry: searchReady means the index has caught up.
			const found = await r.withApi(async api => ({ device: await searchIds(api, device.word), rest: await searchIds(api, restWord) }));
			await sampler.stop();

			const pingBack = pingBackAfter(sampler.samples, cycleStart);
			expect(pingBack).toBeDefined();
			expect(found).toEqual({ device: [device.id], rest: [restId] });
			expect(ready - (pingBack ?? 0)).toBeLessThanOrEqual(readyBoundMs + 500);
			expect(early).toEqual([]);
			// searchReady is false whenever the Data API is down (from the cycle's start on).
			const downButReady = sampler.samples.filter(s => s.t >= cycleStart && (s.apiUp === false || !s.up) && s.searchReady === true);
			expect(downButReady).toEqual([]);
		} finally {
			await initial.stop().catch(() => undefined);
			await sampler?.stop().catch(() => undefined);
		}
	}, 30 * 60_000);

	test('ac6-02 (M3-AC6, §Seams 2) search calls made before searchReady wait for it: withApi(fn, { search: true }) during the outage and at its end run once searchReady is true and find the note at once; control: a plain call runs earlier', async () => {
		const { user, master, r } = await setUp('ac6-02');
		await untilSearchReady(r, 'searchReady after the initial cycle');
		const device = addFromDevice(user, master, 'ac6-02');

		interface Held {
			startedAt: number;
			readyAtStart: unknown;
			ids: string[];
		}
		const held = (): Promise<Held> => r.withApi(async api => {
			const startedAt = Date.now();
			const readyAtStart = (await r.status()).body.searchReady;
			return { startedAt, readyAtStart, ids: await searchIds(api, device.word) };
		}, { search: true });

		const cycle = r.sup.strategy.requestSync('manual');
		await waitFor('the Data API down in the cycle', async () => (r.sup.strategy.status().apiUp === false ? true : undefined), { timeoutMs: 120_000, intervalMs: 50 });
		const duringOutage = held();
		await cycle;
		const plainAt = Date.now();
		const plain = r.withApi(async () => Date.now());
		const atEnd = held();
		const results = await Promise.all([duringOutage, atEnd]);
		const plainRanAt = await plain;
		const ready = await untilSearchReady(r, 'searchReady after the cycle');

		expect(results.map(h => ({ readyAtStart: h.readyAtStart, ids: h.ids }))).toEqual([
			{ readyAtStart: true, ids: [device.id] },
			{ readyAtStart: true, ids: [device.id] },
		]);
		// Control: the plain call did not wait for the index (it ran well before the held ones).
		expect(plainRanAt - plainAt).toBeLessThan(2_000);
		expect(Math.min(...results.map(h => h.startedAt)) - plainRanAt).toBeGreaterThan(2_000);
		// …and the held calls were released by readiness, not left hanging: within the AC's bound of the cycle's end.
		expect(Math.max(...results.map(h => h.startedAt)) - plainAt).toBeLessThanOrEqual(readyBoundMs + 1_000);
		expect(ready - plainAt).toBeLessThanOrEqual(readyBoundMs + 1_000);
	}, 30 * 60_000);

	test('ac6-neg-l6 (M3-AC6 NEG, limitation L6, current behaviour) between cycles a REST-created note is not found by search; after the next cycle it is', async () => {
		const { seed, r } = await setUp('ac6-neg-l6');
		// The startup index pass has run: the seeded note is found (polled here, so this test does not depend on searchReady).
		await waitFor('the seeded note found by search (the startup index pass)', async () => ((await r.withApi(api => searchIds(api, seed.note.word))).includes(seed.note.id) ? true : undefined), { timeoutMs: 120_000, intervalMs: 1_000 });
		const word = uniqueWord('m3s3l6');
		const id = await createRestNote(r, await folderIdByTitle(r, seed.folder), `M3-S3 L6 note ${tag()}`, `Not indexed until the next cycle ${word}`);
		const syncs = (): number => r.events.filter(e => e.kind === 'start' && e.name === 'sync').length;
		const syncsBefore = syncs();

		await holdsFor('the REST note is not found by search between cycles (L6)', async () => {
			const probe = await r.withApi(async api => ({ found: await searchIds(api, word), byId: (await apiGet(api, `/notes/${id}?fields=id`)).status, older: await searchIds(api, seed.note.word) }));
			if (syncs() !== syncsBefore) return 'a sync started: the window is no longer between cycles';
			if (probe.byId !== 200) return `GET /notes/:id answered ${probe.byId} (the note must exist)`;
			if (!probe.older.includes(seed.note.id)) return 'the seeded note is no longer found (search itself broken)';
			if (probe.found.length > 0) return `found ${JSON.stringify(probe.found)}: the CLI indexed a REST note between cycles (an upstream change; revisit L6)`;
			return undefined;
		}, { windowMs: 30_000, intervalMs: 2_000 });

		// Positive control: the next cycle indexes it.
		await r.sup.strategy.requestSync('manual');
		await waitFor('the REST note found by search after the next cycle', async () => ((await r.withApi(api => searchIds(api, word))).includes(id) ? true : undefined), { timeoutMs: 120_000, intervalMs: 1_000 });
	}, 30 * 60_000);
});
