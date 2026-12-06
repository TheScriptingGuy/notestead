// The public front of the Joplin Server in the M2-S8 specs (docs/test-plans/M2-S8.md D2): a stand-in for what the user has in front of
// their server (Cloudflare Tunnel or their own proxy), so a real browser can follow a published-note link off the app origin without
// the test reaching any real server and without routing the browser's requests.
//   - An HTTPS server in the Playwright worker on 127.0.0.1 and a free port, with a throwaway self-signed certificate
//     (tests/e2e/support/selfSigned.ts). It answers for the host `joplin.example.test` only (421 for any other Host) and forwards every
//     request to the stack server's published port with method, path, query, body and `Host: joplin.example.test` unchanged: the
//     server checks the Host against its APP_BASE_URL.
//   - The browser reaches it as https://joplin.example.test/ (port 443, the reserved .test TLD) through `--host-resolver-rules`, added to
//     the launch options of the specs that use `publishTest` only (as `coepTest` does for the COEP probe). The M2-S8 contexts trust the
//     certificate (`ignoreHTTPSErrors`, set per context by their specs).
//   - The hit log keeps, per request: method, path without query, status, time. Never a header, a cookie or a body.
import { request as httpRequest } from 'node:http';
import type { IncomingHttpHeaders } from 'node:http';
import { createServer } from 'node:https';
import type { Server } from 'node:https';
import { makeSelfSigned } from './selfSigned.ts';
import { test as base } from './fixtures.ts';

export { expect } from './fixtures.ts';

export const frontHost = 'joplin.example.test';

export interface FrontHit {
	method: string;
	// the request path without its query string
	path: string;
	status: number;
	// epoch ms, when the response was complete
	at: number;
}

export interface PublicFront {
	// the front's real port on 127.0.0.1 (the host map points https://joplin.example.test:443 at it)
	port: number;
	// https://joplin.example.test, as the browser reaches it
	origin: string;
	hits: () => FrontHit[];
}

export interface FrontIncoming {
	method: string;
	url: string;
	headers: Record<string, string | string[] | undefined>;
}

export interface FrontOutgoing {
	host: '127.0.0.1';
	port: number;
	method: string;
	path: string;
	headers: Record<string, string | string[]>;
}

const hopByHop = new Set(['connection', 'keep-alive', 'proxy-connection', 'transfer-encoding', 'upgrade']);

// Pure: what the front sends to the stack server for an incoming request, or null when the request is not for `joplin.example.test`
// (the front answers 421). Header names arrive lower-case from Node.
export const frontRequestFor = (incoming: FrontIncoming, serverPort: number): FrontOutgoing | null => {
	const rawHost = incoming.headers.host;
	const host = Array.isArray(rawHost) ? rawHost[0] : rawHost;
	if (host !== frontHost && host !== `${frontHost}:443`) return null;
	const headers: Record<string, string | string[]> = {};
	for (const [name, value] of Object.entries(incoming.headers)) {
		if (value === undefined || hopByHop.has(name.toLowerCase())) continue;
		headers[name.toLowerCase()] = value;
	}
	return { host: '127.0.0.1', port: serverPort, method: incoming.method, path: incoming.url, headers };
};

export const startPublicFront = async (serverPort: number): Promise<{ front: PublicFront; stop: () => Promise<void> }> => {
	const tls = makeSelfSigned(frontHost, 'the public front (M2-S8 H01)');
	const hits: FrontHit[] = [];
	const server: Server = createServer({ key: tls.key, cert: tls.cert }, (req, res) => {
		const outgoing = frontRequestFor({ method: req.method ?? 'GET', url: req.url ?? '/', headers: req.headers }, serverPort);
		const record = (status: number): void => {
			hits.push({ method: req.method ?? 'GET', path: (req.url ?? '/').replace(/\?.*$/, ''), status, at: Date.now() });
		};
		if (!outgoing) {
			record(421);
			res.writeHead(421, { 'Content-Type': 'text/plain' });
			res.end('misdirected request');
			return;
		}
		const upstream = httpRequest({ host: outgoing.host, port: outgoing.port, method: outgoing.method, path: outgoing.path, headers: outgoing.headers, agent: false }, answer => {
			const headers: IncomingHttpHeaders = { ...answer.headers };
			for (const name of Object.keys(headers)) if (hopByHop.has(name)) delete headers[name];
			res.writeHead(answer.statusCode ?? 502, headers);
			answer.pipe(res);
			answer.on('end', () => record(answer.statusCode ?? 502));
		});
		upstream.on('error', () => {
			record(502);
			if (!res.headersSent) res.writeHead(502, { 'Content-Type': 'text/plain' });
			res.end('bad gateway');
		});
		req.pipe(upstream);
	});
	await new Promise<void>((resolve, reject) => {
		server.once('error', reject);
		server.listen(0, '127.0.0.1', () => resolve());
	});
	const address = server.address();
	if (!address || typeof address === 'string') throw new Error('the public front has no port');
	const front: PublicFront = { port: address.port, origin: `https://${frontHost}`, hits: () => hits.map(h => ({ ...h })) };
	return {
		front,
		stop: async () => {
			await new Promise<void>(resolve => {
				server.close(() => resolve());
				server.closeAllConnections();
			});
			tls.remove();
		},
	};
};

interface FrontWorkerFixtures {
	publicFront: PublicFront;
}

// `test` of the harness plus the front, and Chromium launched with the host map. Only the specs that import `publishTest` get the map.
export const publishTest = base.extend<object, FrontWorkerFixtures>({
	publicFront: [async ({ stack }, use) => {
		if (!stack.serverUrl) throw new Error('the stack has no server URL');
		const started = await startPublicFront(Number.parseInt(new URL(stack.serverUrl).port, 10));
		try {
			await use(started.front);
		} finally {
			await started.stop();
		}
	}, { scope: 'worker' }],
	// As coepTest: Playwright's own `browser` fixture launches with the project's launch options; `launch()` merges the options given
	// here over them, so only the host map is added.
	browser: [async ({ playwright, browserName, launchOptions, publicFront }, use) => {
		if (browserName !== 'chromium') throw new Error(`the public front's host map is a Chromium launch argument; this project runs ${browserName}`);
		const browser = await playwright.chromium.launch({ args: [...(launchOptions.args ?? []), `--host-resolver-rules=MAP ${frontHost}:443 127.0.0.1:${publicFront.port}`] });
		await use(browser);
		await browser.close({ reason: 'Test ended.' });
	}, { scope: 'worker', timeout: 0 }],
});
