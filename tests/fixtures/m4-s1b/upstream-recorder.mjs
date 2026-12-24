// A stand-in for the supervisor's :8090, for the M4-S1b contract suite (docs/test-plans/M4-S1b.md, ac18-strip and ac18-slow). It runs
// in a node container on its own internal network with the alias `headless`, so a `web` container on that network proxies `/mcp` to
// it. For every request it answers 200 with JSON naming the method, the path with its query, and every request header it received
// (names lower case), so a test sees what `web` forwarded. Its own response carries `Cache-Control: max-age=600, public` (the route
// must replace it, not add to it).
// A request with `X-Nst-Delay-S: N` (1..200) is answered N seconds after it arrived: a slow MCP answer, for the response-header
// timeout row (ADR-0003 A6 §4: web's /mcp route has no response-header timeout of 90 s or less).
// The header values it echoes are the test's own throwaway values; nothing here is a real secret.
import { createServer } from 'node:http';

const server = createServer((req, res) => {
	const chunks = [];
	req.on('data', c => chunks.push(c));
	req.on('end', () => {
		const answer = () => {
			const body = JSON.stringify({ method: req.method, url: req.url, headers: req.headers, bodyBytes: Buffer.concat(chunks).length });
			res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'max-age=600, public' });
			res.end(body);
		};
		const delay = Number(req.headers['x-nst-delay-s'] ?? '0');
		if (Number.isInteger(delay) && delay >= 1 && delay <= 200) setTimeout(answer, delay * 1000);
		else answer();
	});
});
server.requestTimeout = 0;
server.listen(8090, '0.0.0.0', () => process.stdout.write('recorder listening on 8090\n'));
