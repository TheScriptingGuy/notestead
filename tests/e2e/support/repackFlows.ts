// Flows and probes of the M2-S12a E2E specs (docs/test-plans/M2-S12a.md §M2-AC24…M2-AC27): a request recorder with bodies and the
// worker-update header (M2-AC26), init scripts that count file reads, blob URLs and CSP violations (M2-AC24-E02/E03, M2-AC25-03),
// the profile snapshot (M2-AC26-02), the download into a temp dir (never under test-results/), and the CLI for M2-AC23-X01.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { BrowserContext, Page, Request } from '@playwright/test';
import { waitFor, withTimeout } from '../../support/poll.ts';
import { findRepoRoot } from '../../support/repoRoot.ts';
import type { ObservedRequest } from './outsidePrefix.ts';
import type { AccessEntry } from './accessLog.ts';
import type { RepackTool } from './pages/RepackTool.ts';

export const sha256 = (b: Buffer): string => createHash('sha256').update(b).digest('hex');

// ---- Every request of a context, with whether it had a body and its Service-Worker header ----
// `unread` names the raw header sets that could not be read (see below); absent when both were read.
export interface SeenRequest { at: number; method: string; url: string; hasBody: boolean; serviceWorker?: string; status?: number; contentType?: string; clearSiteData?: string; unread?: ('request headers' | 'response headers')[]; workerScript?: boolean }
export interface RequestLog { entries: () => SeenRequest[]; mark: () => number; since: (mark: number) => SeenRequest[]; settled: () => Promise<void>; stop: () => void }

// Headers are read only once a request has finished (`requestfinished`): reading a request's headers while it is in flight, or
// after it failed (an aborted connection check, a long poll), can wait forever.
// Raw headers come from Chromium's extra-info events. For the service worker's own update check of its script (GET
// /serviceWorker.bundle.js, initiated by the worker), Chromium sometimes never delivers them, and Playwright's `allHeaders()` then
// waits for as long as the worker lives (round-2 flake, docs/test-plans/M2-S12a.md; harness test rr-01). So the request's and the
// response's raw headers are read independently, each bounded by `rawHeaderTimeoutMs`; a set that did not arrive is named in
// `unread`. Nothing is guessed in its place: Playwright's provisional `headers()` omit Clear-Site-Data (checked in Chromium), so an
// unread response is re-requested by `clearSiteDataResponses`, or reported as unproven (rr-02, rr-07), and an unread request has no `serviceWorker` (the
// outside-prefix rule then treats it as no update check, the strict reading). `settled()` keeps its own limit as a backstop and names
// every read still open.
const settleTimeoutMs = 30_000;
const defaultRawHeaderTimeoutMs = 10_000;

export const recordRequests = (context: BrowserContext, opts: { rawHeaderTimeoutMs?: number } = {}): RequestLog => {
	const rawHeaderTimeoutMs = opts.rawHeaderTimeoutMs ?? defaultRawHeaderTimeoutMs;
	const seen: SeenRequest[] = [];
	const byRequest = new Map<Request, SeenRequest>();
	// Each open read, with what it is waiting for, so a read that never finishes is named (method, URL, initiator, stage).
	const pending = new Map<Promise<void>, { what: string; stage: string }>();
	const onRequest = (r: Request): void => {
		const entry: SeenRequest = { at: Date.now(), method: r.method(), url: r.url(), hasBody: r.postDataBuffer() !== null };
		seen.push(entry);
		byRequest.set(r, entry);
	};
	const unread = (entry: SeenRequest, what: 'request headers' | 'response headers'): void => {
		entry.unread = [...(entry.unread ?? []), what].sort();
	};
	const track = (what: string, stage: string, work: Promise<void>): void => {
		const read = work.catch(() => undefined);
		pending.set(read, { what, stage });
		void read.finally(() => pending.delete(read));
	};
	const onFinished = (r: Request): void => {
		const entry = byRequest.get(r);
		if (!entry) return;
		const what = `${entry.method} ${entry.url} (${r.serviceWorker() ? 'service worker' : 'page'}, ${r.resourceType()})`;
		if (r.serviceWorker() && r.resourceType() === 'script') entry.workerScript = true;
		// all request headers, the browser's own included (best effort: Playwright's reporting of worker-script fetches is not a contract, I6)
		track(what, 'request headers', (async () => {
			try {
				const h = await withTimeout(`raw request headers of ${what}`, r.allHeaders(), rawHeaderTimeoutMs);
				if (h['service-worker'] !== undefined) entry.serviceWorker = h['service-worker'];
			} catch {
				unread(entry, 'request headers');
			}
		})());
		track(what, 'response headers', (async () => {
			let response: Awaited<ReturnType<Request['response']>>;
			try {
				response = await withTimeout(`the response of ${what}`, r.response(), rawHeaderTimeoutMs);
			} catch {
				unread(entry, 'response headers');
				return;
			}
			if (!response) return;
			entry.status = response.status();
			try {
				const rh = await withTimeout(`raw response headers of ${what}`, response.allHeaders(), rawHeaderTimeoutMs);
				if (rh['content-type'] !== undefined) entry.contentType = rh['content-type'];
				if (rh['clear-site-data'] !== undefined) entry.clearSiteData = rh['clear-site-data'];
			} catch {
				unread(entry, 'response headers');
			}
		})());
	};
	context.on('request', onRequest);
	context.on('requestfinished', onFinished);
	return {
		entries: () => seen.map(e => ({ ...e, ...(e.unread ? { unread: [...e.unread] } : {}) })),
		mark: () => seen.length,
		since: mark => seen.slice(mark).map(e => ({ ...e, ...(e.unread ? { unread: [...e.unread] } : {}) })),
		settled: async () => {
			try {
				await waitFor('recordRequests: every header read finished', async () => (pending.size === 0 ? true : undefined), { timeoutMs: settleTimeoutMs, intervalMs: 100 });
			} catch (error) {
				throw new Error(`${(error as Error).message}; ${pending.size} open: ${[...pending.values()].map(p => `${p.what} waiting for ${p.stage}`).join('; ')}`);
			}
		},
		stop: () => {
			context.off('request', onRequest);
			context.off('requestfinished', onFinished);
		},
	};
};

// M2-AC22 in the browser: no response the context received carried Clear-Site-Data (docs/test-plans/M2-S12a.md §M2-AC22).
// A response the browser side could not read (rr-02, rr-06: seen for the service worker's own update check of its script) is
// re-requested from the server, the same method and URL, with `Service-Worker: script` for a worker's script, as the browser's
// update check sends it. The answer is checked instead; a Clear-Site-Data in it is reported, and a failed re-request leaves the
// response unproven, which is reported too (never passed). The test origins serve static files (Caddy), so the same request gets the
// same headers.
export type Reprobe = (method: string, url: string, headers: Record<string, string>) => Promise<Record<string, string>>;

const fetchHeaders: Reprobe = async (method, url, headers) => {
	const r = await fetch(url, { method, headers, redirect: 'manual', signal: AbortSignal.timeout(30_000) });
	await r.body?.cancel();
	return Object.fromEntries([...r.headers.entries()].map(([k, v]) => [k.toLowerCase(), v]));
};

export const clearSiteDataResponses = async (log: RequestLog, reprobe: Reprobe = fetchHeaders): Promise<string[]> => {
	await log.settled();
	const report: string[] = [];
	for (const e of log.entries()) {
		if (e.clearSiteData !== undefined) report.push(`${e.method} ${e.url} -> Clear-Site-Data: ${e.clearSiteData}`);
		if (!e.unread?.includes('response headers')) continue;
		// evidence in the run's output: which responses were checked through the server instead of the browser
		process.stdout.write(`[recordRequests] response headers unread in the browser, re-requested: ${e.method} ${e.url}\n`);
		try {
			const h = await reprobe(e.method, e.url, e.workerScript ? { 'service-worker': 'script' } : {});
			if (h['clear-site-data'] !== undefined) report.push(`${e.method} ${e.url} -> response headers unreadable in the browser; the re-request carries Clear-Site-Data: ${h['clear-site-data']}`);
		} catch (error) {
			report.push(`${e.method} ${e.url} -> response headers unreadable in the browser, and the re-request failed (${(error as Error).message}): Clear-Site-Data not proven absent`);
		}
	}
	return report;
};

export const observedFromNetwork = (entries: SeenRequest[]): ObservedRequest[] =>
	entries.map(e => ({ method: e.method, url: e.url, hasBody: e.hasBody, updateCheck: e.serviceWorker === 'script' }));

// The access log has no body length; a body-carrying method is caught by the method rule, and the network log checks bodies.
export const observedFromAccessLog = (entries: AccessEntry[]): ObservedRequest[] =>
	entries.map(e => ({ method: e.method, url: e.path, hasBody: false, updateCheck: e.updateCheck === true }));

// ---- Init scripts (installed on the context before the tool loads; CDP-injected, so the page's CSP does not apply) ----
export interface PageCounters { reads: number; readKinds: string[]; blobUrls: number; violations: string[]; xss: unknown; evaluated: unknown }

// Counts every way a page can read a File: Blob.prototype.{arrayBuffer,text,stream,slice}, FileReader.prototype.readAs*, and
// `new Response(<Blob>)`; counts URL.createObjectURL; records securitypolicyviolation events and the fixtures' globals.
export const installCounters = async (context: BrowserContext, opts: { rejectDigest?: boolean } = {}): Promise<void> => {
	await context.addInitScript((reject: boolean) => {
		const g = globalThis as unknown as Record<string, unknown> & { __nst: { reads: number; readKinds: string[]; blobUrls: number; violations: string[] } };
		g.__nst = { reads: 0, readKinds: [], blobUrls: 0, violations: [] };
		const count = (kind: string): void => {
			g.__nst.reads++;
			g.__nst.readKinds.push(kind);
		};
		const wrap = (proto: Record<string, unknown>, name: string, kind: string): void => {
			const original = proto[name] as ((...a: unknown[]) => unknown) | undefined;
			if (typeof original !== 'function') return;
			proto[name] = function wrapped(this: unknown, ...args: unknown[]): unknown {
				count(kind);
				return original.apply(this, args);
			};
		};
		const win = g as unknown as { Blob: { prototype: Record<string, unknown> }; FileReader: { prototype: Record<string, unknown> }; Response: unknown; URL: { createObjectURL: (o: unknown) => string }; addEventListener: (t: string, f: (e: { violatedDirective: string; blockedURI: string }) => void) => void; crypto: { subtle: unknown } };
		for (const name of ['arrayBuffer', 'text', 'stream', 'slice']) wrap(win.Blob.prototype, name, `Blob.${name}`);
		for (const name of ['readAsArrayBuffer', 'readAsText', 'readAsDataURL', 'readAsBinaryString']) wrap(win.FileReader.prototype, name, `FileReader.${name}`);
		const OriginalResponse = win.Response as new (body?: unknown, init?: unknown) => unknown;
		const CountingResponse = function CountingResponse(body?: unknown, init?: unknown): unknown {
			if (body instanceof (win.Blob as unknown as new () => unknown)) count('new Response(Blob)');
			return new OriginalResponse(body, init);
		} as unknown as { prototype: unknown };
		CountingResponse.prototype = (OriginalResponse as unknown as { prototype: unknown }).prototype;
		g.Response = CountingResponse;
		const createObjectURL = win.URL.createObjectURL.bind(win.URL);
		win.URL.createObjectURL = (o: unknown): string => {
			g.__nst.blobUrls++;
			return createObjectURL(o);
		};
		win.addEventListener('securitypolicyviolation', e => {
			g.__nst.violations.push(`${e.violatedDirective} ${e.blockedURI}`);
		});
		if (reject) {
			const subtle = Object.getPrototypeOf(win.crypto.subtle) as Record<string, unknown>;
			subtle.digest = (): Promise<never> => Promise.reject(new RangeError('test: simulated out of memory'));
		}
	}, opts.rejectDigest === true);
};

export const pageCounters = async (page: Page): Promise<PageCounters> => page.evaluate(() => {
	const g = globalThis as unknown as { __nst?: { reads: number; readKinds: string[]; blobUrls: number; violations: string[] }; __nstXss?: unknown; __nstEvaluated?: unknown };
	if (!g.__nst) throw new Error('the counters init script did not run in this page');
	return { ...g.__nst, readKinds: [...g.__nst.readKinds], violations: [...g.__nst.violations], xss: g.__nstXss, evaluated: g.__nstEvaluated };
});

// Elements that could start a download: a download attribute, or a blob: href.
export const downloadElements = async (page: Page): Promise<number> => page.locator('[download], a[href^="blob:"]').count();

// ---- The download, into the test's temp dir ----
export const downloadRepacked = async (tool: RepackTool, id: string, dir: string): Promise<{ path: string; url: string; suggested: string; bytes: Buffer }> => {
	await tool.acknowledgement(id).check();
	const pending = tool.page.waitForEvent('download', { timeout: 60_000 });
	await tool.downloadButton().click();
	const download = await pending;
	const suggested = download.suggestedFilename();
	if (!/^[A-Za-z0-9._-]+$/.test(suggested)) throw new Error(`unsafe download name ${JSON.stringify(suggested)}`);
	const path = join(dir, suggested);
	await download.saveAs(path);
	return { path, url: download.url(), suggested, bytes: readFileSync(path) };
};

// ---- The profile snapshot (M2-AC26-02): OPFS paths and sizes, IndexedDB names, localStorage keys; never content ----
export interface ProfileSnapshot { opfs: string[]; indexedDb: string[]; localStorage: string[] }

// Read from a same-origin page that runs no app code (/manifest.json), as tests/e2e/support/localProfile.ts does; the caller has
// closed the app page so its OPFS handles are released.
export const profileSnapshot = async (context: BrowserContext, origin: string): Promise<ProfileSnapshot> => {
	const probe = await context.newPage();
	try {
		await probe.goto(new URL('/manifest.json', origin).href);
		return await probe.evaluate(async () => {
			interface Handle { kind: string; entries?: () => AsyncIterable<[string, Handle]>; getFile?: () => Promise<{ size: number }> }
			const g = globalThis as unknown as { navigator: { storage: { getDirectory: () => Promise<Handle> } }; indexedDB: { databases: () => Promise<{ name?: string }[]> }; localStorage: { length: number; key: (i: number) => string | null } };
			const opfs: string[] = [];
			const walk = async (dir: Handle, path: string): Promise<void> => {
				for await (const [name, handle] of dir.entries?.() ?? []) {
					if (handle.kind === 'directory') await walk(handle, `${path}/${name}`);
					else opfs.push(`${path}/${name} ${(await handle.getFile?.())?.size ?? -1}`);
				}
			};
			await walk(await g.navigator.storage.getDirectory(), '');
			const indexedDb = (await g.indexedDB.databases()).map(d => d.name ?? '').sort();
			const keys: string[] = [];
			for (let i = 0; i < g.localStorage.length; i++) keys.push(g.localStorage.key(i) ?? '');
			return { opfs: opfs.sort(), indexedDb, localStorage: keys.sort() };
		});
	} finally {
		await probe.close();
	}
};

// D-SE-2 (docs/test-plans/M2-S12a.md §Disputes): closing the app page does not stop its SQLite worker at once; a write it had
// started (a log `INSERT`, the hot `log.sqlite.sqlite3-journal`) can still land, and be cleaned up, after `page.close()` resolved.
// A snapshot taken in that window is not "the profile as the app left it". So the reference snapshot is taken only once the
// profile is quiet: `runs` consecutive snapshots, at least `intervalMs` apart, are equal. This is a wait for a condition, not a
// filter: nothing is excluded from the snapshot (no journal, WAL or temp file is dropped), and the comparison stays exact.
// The after-snapshot uses the same wait, which can only make the check stricter: a late write by the tool lands before it.
// (Playwright reports no `close` event for the workers of a closed page, so the workers' end cannot be awaited directly.)
export const settledProfileSnapshot = async (context: BrowserContext, origin: string, opts: { runs?: number; intervalMs?: number; timeoutMs?: number } = {}): Promise<{ snapshot: ProfileSnapshot; probes: number }> => {
	const runs = opts.runs ?? 3;
	let last: string | undefined;
	let equal = 0;
	let probes = 0;
	const snapshot = await waitFor(`the profile to stay unchanged over ${runs} consecutive snapshots`, async () => {
		const s = await profileSnapshot(context, origin);
		probes++;
		const key = JSON.stringify(s);
		equal = key === last ? equal + 1 : 1;
		last = key;
		return equal >= runs ? s : undefined;
	}, { timeoutMs: opts.timeoutMs ?? 60_000, intervalMs: opts.intervalMs ?? 1_000 });
	return { snapshot, probes };
};

// ---- The CLI (M2-AC23-X01, M2-AC29-X02: the page and the CLI produce the same bytes; `extra`: --menus, --json) ----
export const cliRepack = (input: string, out: string, extra: string[] = []): { status: number | null; stdout: string; stderr: string } => {
	const root = findRepoRoot();
	const cli = join(root, 'packages', 'plugin-repack', 'bin', 'plugin-repack.ts');
	if (!existsSync(cli)) throw new Error('the CLI packages/plugin-repack/bin/plugin-repack.ts does not exist (docs/test-plans/M2-S12a.md D5)');
	const r = spawnSync(process.execPath, [cli, input, '--out', out, ...extra], { cwd: root, encoding: 'utf8', timeout: 120_000, killSignal: 'SIGKILL' });
	return { status: r.status, stdout: r.stdout, stderr: r.stderr };
};
