// The "target fails mid-sync" sync target for the M3-AC20 contract case (docs/test-plans/M3-S2.md, ac20-serve-back). It
// runs on the official Node image as the headless container's `web` (alias on a dedicated internal network) and
// forwards to the real web's internal listener given in argv[2] (http://<ip>:8089). Mode file /tmp/mode:
//   pass   (default) every request is forwarded (the control: cycles succeed through the proxy);
//   arm    requests are forwarded until a `POST …/api/sessions` has been answered 200: that is the supervisor's own A2
//          session probe (the CLI logs in only after it), so the cycle's check passes. Then the proxy switches itself to
//          `reset` (and writes it to /tmp/mode);
//   reset  every request, /api/ping included, has its socket destroyed: the CLI's sync fails after the check, its
//          post-sync ping fails (a negative verdict, ADR-0003 A1), and every later check fails before the stop (A2).
// One JSON line per request on stdout: {t, mode, method, path (query dropped), action}; and {t, action:"armed"} when
// `arm` turns into `reset`.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer, request } from 'node:http';

const upstream = new URL(process.argv[2]);
const mode = () => (existsSync('/tmp/mode') ? readFileSync('/tmp/mode', 'utf8').trim() : 'pass');
const log = event => process.stdout.write(`${JSON.stringify({ t: Date.now(), ...event })}\n`);

createServer((req, res) => {
	const m = mode();
	const path = (req.url ?? '/').split('?')[0];
	if (m === 'reset') {
		log({ mode: m, method: req.method, path, action: 'reset' });
		req.socket.destroy();
		return;
	}
	log({ mode: m, method: req.method, path, action: 'forward' });
	const isSession = req.method === 'POST' && /\/api\/sessions$/.test(path);
	const out = request({ host: upstream.hostname, port: upstream.port, method: req.method, path: req.url, headers: { ...req.headers, host: `${upstream.hostname}:${upstream.port}` }, agent: false }, up => {
		res.writeHead(up.statusCode ?? 502, up.headers);
		up.pipe(res);
		up.on('end', () => {
			if (m === 'arm' && isSession && up.statusCode === 200 && mode() === 'arm') {
				writeFileSync('/tmp/mode', 'reset\n');
				log({ action: 'armed' });
			}
		});
	});
	out.on('error', () => req.socket.destroy());
	req.pipe(out);
}).listen(8089, '0.0.0.0', () => process.stdout.write('LISTENING\n'));
