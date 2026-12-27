// M5-S4 header-echo upstream (docs/test-plans/M5-S4.md, M5-AC18): stands in for BOTH upstreams of `web` at once, the Joplin Server
// (JOPLIN_SERVER_URL) and the supervisor (`headless:8090`, the container's network alias), and answers every request with what it
// received: method, URL and the raw headers in order. GET /ready answers 200 for the runner's readiness probe. Runs on the official
// Node image; no dependencies. The port is NST_ECHO_PORT (default 8090).
import http from 'node:http';

http.createServer((req, res) => {
	req.resume();
	req.on('end', () => {
		res.writeHead(200, { 'Content-Type': 'application/json' });
		res.end(JSON.stringify({ method: req.method, url: req.url, peer: req.socket.remoteAddress, rawHeaders: req.rawHeaders }));
	});
}).listen(Number(process.env.NST_ECHO_PORT ?? 8090), '0.0.0.0');
