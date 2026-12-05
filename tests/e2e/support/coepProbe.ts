// The COEP probe (docs/test-plans/M2-S7.md D2, H-COI-01): a local HTTPS server that serves the three probe images a note body can
// embed, so the M2-AC17 specs can see what Chromium does with an external image under each effective policy without the internet.
//   - It runs in the Playwright worker process, on 127.0.0.1 and a free port, with a throwaway self-signed certificate made at worker
//     start with `openssl` in a temp directory that teardown removes. Nothing here is committed.
//   - The browser reaches it as https://probe.notestead.test/ (port 443, the reserved .test TLD) through `--host-resolver-rules`,
//     added to the launch options of the specs that use `coepTest` only. Port 443 keeps the URL on the default port, which upstream's
//     page CSP (`img-src … https://*`) allows; `https://127.0.0.1:<port>` would be blocked by the CSP whatever the COEP.
//   - The M2-S7 contexts trust the certificate (`ignoreHTTPSErrors`, set per context by their specs).
//   - Images: one 7 x 5 PNG under /<token>/{nocorp,corp-cross,corp-same}.png, `Cache-Control: no-store`, with no Cross-Origin-Resource-
//     Policy, `cross-origin` and `same-origin`. The hit log keeps, per request, the token, the variant, the time, `sec-fetch-mode` and
//     whether a cookie came: never another header and never a query string.
//   - /plain.html is a page on the probe origin with no COOP and no COEP (the negative control of the isolation reading).
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:https';
import type { Server } from 'node:https';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pngBytes } from './testFiles.ts';
import { test as base } from './fixtures.ts';

export { expect } from './fixtures.ts';

export type ProbeVariant = 'nocorp' | 'corp-cross' | 'corp-same';
export const probeVariants: ProbeVariant[] = ['nocorp', 'corp-cross', 'corp-same'];
export const probeHost = 'probe.notestead.test';

export interface ProbeHit {
	token: string;
	variant: ProbeVariant;
	// epoch ms, when the request reached the server
	at: number;
	secFetchMode: string | null;
	hasCookie: boolean;
}

export interface CoepProbe {
	// the server's real port on 127.0.0.1 (the host map points the probe origin's port 443 at it)
	port: number;
	// https://probe.notestead.test, as the browser reaches it
	origin: string;
	// a fresh per-test token: the images of one test live under /<token>/
	newToken: () => string;
	imageUrl: (token: string, variant: ProbeVariant) => string;
	// a page on the probe origin with no COOP and no COEP
	plainUrl: string;
	hits: (token: string) => ProbeHit[];
}

const corpHeader: Record<ProbeVariant, Record<string, string>> = {
	nocorp: {},
	'corp-cross': { 'Cross-Origin-Resource-Policy': 'cross-origin' },
	'corp-same': { 'Cross-Origin-Resource-Policy': 'same-origin' },
};

export const startCoepProbe = async (): Promise<{ probe: CoepProbe; stop: () => Promise<void> }> => {
	const dir = mkdtempSync(join(tmpdir(), 'nst-coep-'));
	const made = spawnSync('openssl', ['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes', '-days', '1',
		'-subj', `/CN=${probeHost}`, '-addext', `subjectAltName=DNS:${probeHost}`, '-keyout', join(dir, 'key.pem'), '-out', join(dir, 'cert.pem')], { encoding: 'utf8' });
	if (made.error || made.status !== 0) {
		rmSync(dir, { recursive: true, force: true });
		throw new Error(`the COEP probe needs \`openssl\` to make its throwaway certificate (H-COI-01): ${made.error ? made.error.message : `exit ${made.status}: ${made.stderr.slice(-300)}`}`);
	}
	const key = readFileSync(join(dir, 'key.pem'));
	const cert = readFileSync(join(dir, 'cert.pem'));
	const png = pngBytes('coep-probe', { width: 7, height: 5 });
	const hitLog = new Map<string, ProbeHit[]>();
	const server: Server = createServer({ key, cert }, (req, res) => {
		const path = new URL(req.url ?? '/', `https://${probeHost}`).pathname;
		const image = /^\/([0-9a-f]{16})\/(nocorp|corp-cross|corp-same)\.png$/.exec(path);
		if (image) {
			const [, token, variant] = image as unknown as [string, string, ProbeVariant];
			const list = hitLog.get(token) ?? [];
			list.push({ token, variant, at: Date.now(), secFetchMode: (req.headers['sec-fetch-mode'] as string | undefined) ?? null, hasCookie: !!req.headers.cookie });
			hitLog.set(token, list);
			res.writeHead(200, { 'Content-Type': 'image/png', 'Cache-Control': 'no-store', ...corpHeader[variant] });
			res.end(png);
		} else if (path === '/plain.html') {
			res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
			res.end('<!doctype html><html><head><title>probe</title></head><body>probe origin, no COOP, no COEP</body></html>');
		} else {
			res.writeHead(404, { 'Content-Type': 'text/plain' });
			res.end('not found');
		}
	});
	await new Promise<void>((resolve, reject) => {
		server.once('error', reject);
		server.listen(0, '127.0.0.1', () => resolve());
	});
	const address = server.address();
	if (!address || typeof address === 'string') throw new Error('the COEP probe server has no port');
	const origin = `https://${probeHost}`;
	const probe: CoepProbe = {
		port: address.port,
		origin,
		newToken: () => randomBytes(8).toString('hex'),
		imageUrl: (token, variant) => `${origin}/${token}/${variant}.png`,
		plainUrl: `${origin}/plain.html`,
		hits: token => (hitLog.get(token) ?? []).map(h => ({ ...h })),
	};
	return {
		probe,
		stop: async () => {
			await new Promise<void>(resolve => {
				server.close(() => resolve());
				server.closeAllConnections();
			});
			rmSync(dir, { recursive: true, force: true });
		},
	};
};

interface ProbeWorkerFixtures {
	coepProbe: CoepProbe;
}

// `test` of the harness plus the probe, and Chromium launched with the host map. Only the specs that import `coepTest` get the map.
export const coepTest = base.extend<object, ProbeWorkerFixtures>({
	// eslint-disable-next-line no-empty-pattern -- Playwright fixtures take their dependencies as a destructured object
	coepProbe: [async ({}, use) => {
		const started = await startCoepProbe();
		try {
			await use(started.probe);
		} finally {
			await started.stop();
		}
	}, { scope: 'worker' }],
	// Playwright's own `browser` fixture launches with the project's launch options (executable, process locale); `launch()` merges the
	// options given here over them, so only the host map is added (the arguments of the project's launchOptions are kept).
	browser: [async ({ playwright, browserName, launchOptions, coepProbe }, use) => {
		if (browserName !== 'chromium') throw new Error(`the COEP probe's host map is a Chromium launch argument; this project runs ${browserName}`);
		const browser = await playwright.chromium.launch({ args: [...(launchOptions.args ?? []), `--host-resolver-rules=MAP ${probeHost}:443 127.0.0.1:${coepProbe.port}`] });
		await use(browser);
		await browser.close({ reason: 'Test ended.' });
	}, { scope: 'worker', timeout: 0 }],
});
