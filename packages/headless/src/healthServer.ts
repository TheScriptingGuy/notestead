// The supervisor's HTTP endpoint on :8090 (ADR-0003 Decision 6, ADR-0006): `GET /healthz` and `GET /status`.
// `/healthz` is service health, not "is the Data API up at this instant" (ADR-0003 A6 §2):
//   503 {"state":"starting"} until the initial sync and decryption succeeded and the Data API answers,
//   200 {"state":"ready","lastSync":"<ISO-8601 UTC>"} while it serves,
//   200 {"state":"syncing","lastSync","since"} while it is down inside a cycle, a crash recovery or a serve-back,
//   503 {"state":"stalled","lastSync","since"} when that lasts longer than HEALTH_STALL_AFTER,
//   503 {"state":"degraded","reason":"crash-loop" | "e2ee-password" | "e2ee-decrypt" | "sync-auth"} / {"state":"stopping"} (A9 §4, A11, A13 §6).
// `/status` (backend network only, A7 §5, A13) is the full fact: {state (the /healthz word), reason? (exactly while degraded), apiUp,
// cliVersion, syncVersion, searchReady, outageSince?, lastSync (the last attempt: {startedAt, finishedAt, result, error?}, `error` our
// own label), lastSuccessAt, nextSyncAt, queuedRequests, outageMsP50, outageMsP95}. Values that don't exist yet are null (A13 §2).
// The CLI's Data API is relayed only by the opt-in gateway (gateway.ts, ADR-0003 A14), under /api and /api/*; every other path is 404.
import { createServer } from 'node:http';
import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import { isGatewayPath } from './gateway.ts';
import type { SyncStatus } from './syncStrategy.ts';

export const defaultStallAfterMs = 900_000;

export const healthBody = (status: SyncStatus, nowMs: number = Date.now(), stallAfterMs: number = defaultStallAfterMs): { code: number; body: Record<string, string> } => {
	if (status.state === 'degraded') return { code: 503, body: { state: 'degraded', ...(status.degradedReason ? { reason: status.degradedReason } : {}) } };
	if (status.state === 'stopping') return { code: 503, body: { state: status.state } };
	// Before the first success nothing is served: starting (M1-AC15), however long it takes.
	if (!status.lastSync) return { code: 503, body: { state: 'starting' } };
	if (status.state === 'serving') return { code: 200, body: { state: 'ready', lastSync: status.lastSync } };
	const since = status.outageSince ?? status.lastSync;
	const stalled = nowMs - Date.parse(since) > stallAfterMs;
	return { code: stalled ? 503 : 200, body: { state: stalled ? 'stalled' : 'syncing', lastSync: status.lastSync, since } };
};

export interface StatusInfo {
	// The installed `joplin` package's version and the sync version both it and the pin agree on (the guard has passed).
	cliVersion: string;
	syncVersion: number;
}

// `/status.state` is `/healthz`'s word, from the same snapshot (A13 §0); `reason` only while degraded (M3-AC22).
export const statusBody = (status: SyncStatus, info: StatusInfo, nowMs: number = Date.now(), stallAfterMs: number = defaultStallAfterMs): Record<string, unknown> => {
	const { body } = healthBody(status, nowMs, stallAfterMs);
	return {
		state: body.state,
		...(body.reason ? { reason: body.reason } : {}),
		apiUp: status.apiUp,
		cliVersion: info.cliVersion,
		syncVersion: info.syncVersion,
		searchReady: status.searchReady,
		...(status.outageSince ? { outageSince: status.outageSince } : {}),
		cycle: status.cycle,
		lastSync: status.lastAttempt ?? null,
		lastSuccessAt: status.lastSync ?? null,
		nextSyncAt: status.nextSyncAt ?? null,
		queuedRequests: status.queuedRequests,
		outageMsP50: status.outageMsP50,
		outageMsP95: status.outageMsP95,
	};
};

const sendJson = (res: ServerResponse, code: number, body: unknown, headOnly: boolean, extraHeaders: Record<string, string> = {}): void => {
	const text = JSON.stringify(body);
	res.writeHead(code, {
		'Content-Type': 'application/json; charset=utf-8',
		'Content-Length': Buffer.byteLength(text),
		'Cache-Control': 'no-store',
		'X-Content-Type-Options': 'nosniff',
		...extraHeaders,
	});
	res.end(headOnly ? undefined : text);
};

export type RequestHandler = (req: IncomingMessage, res: ServerResponse) => void;

// The MCP endpoint (ADR-0004 R-M4 §1) is exactly `/mcp`, with or without a query.
export const isMcpPath = (target: string): boolean => target.split('?')[0] === '/mcp';

export const handleRequest = (status: () => SyncStatus, info: StatusInfo, stallAfterMs: number = defaultStallAfterMs, gateway?: RequestHandler, mcp?: RequestHandler) => (req: IncomingMessage, res: ServerResponse): void => {
	if (mcp && isMcpPath(req.url ?? '/')) {
		mcp(req, res);
		return;
	}
	if (gateway && isGatewayPath(req.url ?? '/')) {
		gateway(req, res);
		return;
	}
	const path = (req.url ?? '/').split('?')[0];
	const headOnly = req.method === 'HEAD';
	if (path !== '/healthz' && path !== '/status') {
		sendJson(res, 404, { error: 'not found' }, headOnly);
		return;
	}
	if (req.method !== 'GET' && req.method !== 'HEAD') {
		sendJson(res, 405, { error: 'method not allowed' }, false, { Allow: 'GET, HEAD' });
		return;
	}
	if (path === '/status') {
		sendJson(res, 200, statusBody(status(), info, Date.now(), stallAfterMs), headOnly);
		return;
	}
	const { code, body } = healthBody(status(), Date.now(), stallAfterMs);
	sendJson(res, code, body, headOnly);
};

export const startHealthServer = (options: { host: string; port: number; status: () => SyncStatus; info: StatusInfo; stallAfterMs?: number; gateway?: RequestHandler; mcp?: RequestHandler }): Promise<Server> => {
	const server = createServer(handleRequest(options.status, options.info, options.stallAfterMs, options.gateway, options.mcp));
	// Short timeouts: the endpoint answers at once, and nothing should hold sockets open. With the gateway or MCP a client may upload a
	// body for a while (A14 §6): the whole request may take 5 minutes, but the headers must still arrive within 10 s.
	server.requestTimeout = options.gateway || options.mcp ? 300_000 : 10_000;
	server.headersTimeout = 10_000;
	server.keepAliveTimeout = 5_000;
	return new Promise((resolve, reject) => {
		server.once('error', reject);
		server.listen(options.port, options.host, () => {
			server.off('error', reject);
			resolve(server);
		});
	});
};
