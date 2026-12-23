// M3-S9 test listener (docs/test-plans/M3-S9.md §Fixtures): "the test HTTP server" and "a LAN host" of M3-AC10. It runs in the
// node image on the contract stack's `front` network (egress allowed, not internal), published to the test runner.
//   :8080  HTTP. Every request is answered with a 1x1 PNG (so an unconfined CLI really downloads an image), except GET /ready.
//   :8443  plain TCP. It stands for the `https://` URLs: the CLI's TLS handshake needs a TCP connection first, so a connection
//          here is a download attempt that left the container; it is closed at once (no TLS is needed to log it).
// One JSON line on stdout per TCP connection on either port, when it opens (before anything is read): {"t","port","remote"};
// and one per HTTP request on :8080, with its path: {"t","port","remote","path"}.
//   :8081  the log barrier, for the runner only: GET /mark/<id> logs {"t","mark":"<id>"} and answers 200; its connections are not
//          logged. `podman logs` lags the process, so the test reads a window only once a fresh mark is in the log; stdout is one
//          ordered stream, so every connection line written before the mark is in the log by then.
// The runner's readiness probe (GET /ready on :8080) is logged like any other connection; the test's windows start after it.
import { createServer as createHttpServer } from 'node:http';
import { createServer as createTcpServer } from 'node:net';

const png = Buffer.from('89504e470d0a1a0a0000000d4948445200000001000000010806000000' + '1f15c4890000000d4944415478da63f8cfc0f01f0005000201a3e7d2c10000000049454e44ae426082', 'hex');
const log = entry => process.stdout.write(`${JSON.stringify({ t: Date.now(), ...entry })}\n`);

const http = createHttpServer((req, res) => {
	// Every request too, with its path: a client may reuse a keep-alive connection, so a request need not open a new one.
	log({ port: 8080, remote: req.socket.remoteAddress, path: req.url });
	if (req.url === '/ready') {
		res.writeHead(200, { 'Content-Type': 'text/plain' });
		res.end('ok');
		return;
	}
	res.writeHead(200, { 'Content-Type': 'image/png', 'Content-Length': png.length });
	res.end(png);
});
http.on('connection', socket => log({ port: 8080, remote: socket.remoteAddress }));
http.listen(8080, '0.0.0.0');

createHttpServer((req, res) => {
	const id = /^\/mark\/([A-Za-z0-9-]{1,64})$/.exec(req.url ?? '')?.[1];
	if (id) log({ mark: id });
	res.writeHead(id ? 200 : 404, { 'Content-Type': 'text/plain' });
	res.end(id ? 'ok' : 'no');
}).listen(8081, '0.0.0.0');

const tcp = createTcpServer(socket => {
	log({ port: 8443, remote: socket.remoteAddress });
	socket.destroy();
});
tcp.listen(8443, '0.0.0.0');
