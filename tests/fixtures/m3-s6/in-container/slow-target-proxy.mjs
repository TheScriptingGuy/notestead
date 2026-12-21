// The "slow sync" target for the M3-S6 contract suite (docs/test-plans/M3-S6.md §Fixtures; M3-AC11's cycle cases). It runs on the
// official Node image on the internal `back` network; the headless container under test syncs through it
// (JOPLIN_SERVER_URL=http://<this>:8089/joplin-server) and it forwards to the real web's internal listener given in argv[2]
// (http://<ip>:8089). Mode file /tmp/mode:
//   pass        (default) every request is forwarded at once;
//   slow <ms>   the first request whose path is a sync route (`/api/items…` or `/api/locks…`) is held <ms> before it is forwarded,
//               then the mode returns to `pass` by itself. The supervisor's target check (`GET /api/ping`, `POST /api/sessions`,
//               ADR-0003 A2) is never held, so the cycle passes its check, stops `server start` and then syncs slowly: the Data
//               API's outage lasts at least <ms>.
// One JSON line per event on stdout: {t, mode, method, path (query dropped), action: forward|delayed|released}.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer, request } from 'node:http';

const upstream = new URL(process.argv[2]);
const mode = () => (existsSync('/tmp/mode') ? readFileSync('/tmp/mode', 'utf8').trim() : 'pass');
const log = event => process.stdout.write(`${JSON.stringify({ t: Date.now(), ...event })}\n`);
const syncRoute = path => /\/api\/(items|locks)(\/|$|:)/.test(path);

const forward = (req, res, path, m) => {
	log({ mode: m, method: req.method, path, action: 'forward' });
	const out = request({ host: upstream.hostname, port: upstream.port, method: req.method, path: req.url, headers: { ...req.headers, host: `${upstream.hostname}:${upstream.port}` }, agent: false }, up => {
		res.writeHead(up.statusCode ?? 502, up.headers);
		up.pipe(res);
	});
	out.on('error', () => req.socket.destroy());
	req.pipe(out);
};

createServer((req, res) => {
	const m = mode();
	const path = (req.url ?? '/').split('?')[0];
	const slow = /^slow (\d+)$/.exec(m);
	if (slow && syncRoute(path)) {
		writeFileSync('/tmp/mode', 'pass\n');
		const ms = Number(slow[1]);
		log({ mode: m, method: req.method, path, action: 'delayed', ms });
		req.pause();
		setTimeout(() => {
			log({ mode: m, method: req.method, path, action: 'released' });
			req.resume();
			forward(req, res, path, m);
		}, ms);
		return;
	}
	forward(req, res, path, m);
}).listen(8089, '0.0.0.0', () => process.stdout.write('LISTENING\n'));
