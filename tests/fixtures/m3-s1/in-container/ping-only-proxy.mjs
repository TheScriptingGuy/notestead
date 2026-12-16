// The "ping answers, sync routes fail" sync target for the M3-S1 contract case of ADR-0003 Amendment A1 (docs/test-plans/
// M3-S1.md, ac1-ctr-ping-only). It runs on the official Node image as the headless container's `web` (alias on a
// dedicated internal network) and forwards to the real web's internal listener given in argv[2] (http://<ip>:8089).
// Mode file /tmp/mode (default "pass"):
//   pass       every request is forwarded (the positive control: the headless reaches ready through the proxy);
//   ping-only  `GET …/api/ping` is forwarded, every other request has its socket destroyed (a reset, which upstream's
//              synchroniser treats as retryable and leaves out of the sync report).
// One JSON line per request on stdout: {t, mode, method, path (query dropped), action}.
import { existsSync, readFileSync } from 'node:fs';
import { createServer, request } from 'node:http';

const upstream = new URL(process.argv[2]);
const mode = () => (existsSync('/tmp/mode') ? readFileSync('/tmp/mode', 'utf8').trim() : 'pass');

createServer((req, res) => {
	const m = mode();
	const path = (req.url ?? '/').split('?')[0];
	const isPing = req.method === 'GET' && /\/api\/ping$/.test(path);
	if (m === 'ping-only' && !isPing) {
		process.stdout.write(`${JSON.stringify({ t: Date.now(), mode: m, method: req.method, path, action: 'reset' })}\n`);
		req.socket.destroy();
		return;
	}
	process.stdout.write(`${JSON.stringify({ t: Date.now(), mode: m, method: req.method, path, action: 'forward' })}\n`);
	const out = request({ host: upstream.hostname, port: upstream.port, method: req.method, path: req.url, headers: { ...req.headers, host: `${upstream.hostname}:${upstream.port}` }, agent: false }, up => {
		res.writeHead(up.statusCode ?? 502, up.headers);
		up.pipe(res);
	});
	out.on('error', () => req.socket.destroy());
	req.pipe(out);
}).listen(8089, '0.0.0.0', () => process.stdout.write('LISTENING\n'));
