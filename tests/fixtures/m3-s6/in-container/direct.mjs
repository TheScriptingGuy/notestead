// Direct Data API calls for the M3-S6 contract suite (docs/test-plans/M3-S6.md §Fixtures). It runs INSIDE the headless container
// under test, the only network namespace where the CLI's Data API (127.0.0.1:<port>) exists:
// `podman exec -i -e NST_DATA_API_PORT=<port> <c> node /opt/notestead-m3s6/direct.mjs` with one JSON object on stdin:
//   {"requests": [{"method", "path", "headers"?, "bodyBase64"?, "token"?: false, "digestField"?: "<key>"}],
//    "clipper"?: {"markers": [...], "waitFor": [...]}}
// Each request gets `token=<api.token>` appended (read from the CLI profile at call time) unless "token" is false. The body is
// sent as the given bytes, unchanged: this is the "direct call" the gateway is compared with, and with a raw UTF-8 body it is
// the upstream defect itself (L27, the M3-AC17 NEG). Per request it prints status, Content-Type, Content-Disposition, the body's
// length and sha256, the body as base64 when it is at most 4 MiB, and with "digestField" the sha256/bytes/lines of that string
// field of the JSON answer. "clipper": reads <profile>/log-clipper.txt, polling until it holds every "waitFor" marker or 15 s have
// passed (the CLI appends asynchronously), and reports which "markers" it holds (booleans only).
// One line `RESULT {"responses": [...], "clipper"?: {...}}`; the token is never printed. Any failure prints `RESULT {"error"}`.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

const print = value => process.stdout.write(`RESULT ${JSON.stringify(value)}\n`);
const port = Number(process.env.NST_DATA_API_PORT);
if (!Number.isInteger(port) || port <= 0) {
	print({ error: 'NST_DATA_API_PORT is not set (podman exec -e NST_DATA_API_PORT=<port>; tests/support/dataApiPort.ts)' });
	process.exit(0);
}
const clipperFile = '/data/profile/log-clipper.txt';
const sha = b => createHash('sha256').update(b).digest('hex');

try {
	const chunks = [];
	for await (const c of process.stdin) chunks.push(c);
	const input = JSON.parse(Buffer.concat(chunks).toString('utf8'));
	const responses = [];
	for (const r of input.requests ?? []) {
		let url = `http://127.0.0.1:${port}${r.path}`;
		if (r.token !== false) {
			const token = JSON.parse(readFileSync('/data/profile/settings.json', 'utf8'))['api.token'];
			if (typeof token !== 'string' || token === '') throw new Error('no api.token in /data/profile/settings.json');
			url += `${r.path.includes('?') ? '&' : '?'}token=${encodeURIComponent(token)}`;
		}
		const body = r.bodyBase64 === undefined ? undefined : Buffer.from(r.bodyBase64, 'base64');
		const res = await fetch(url, { method: r.method ?? 'GET', headers: r.headers ?? {}, body, signal: AbortSignal.timeout(120_000) });
		const bytes = Buffer.from(await res.arrayBuffer());
		const out = {
			status: res.status,
			contentType: res.headers.get('content-type'),
			contentDisposition: res.headers.get('content-disposition'),
			length: bytes.length,
			sha256: sha(bytes),
			...(bytes.length <= 4 * 1024 * 1024 ? { bodyBase64: bytes.toString('base64') } : {}),
		};
		if (r.digestField) {
			const value = JSON.parse(bytes.toString('utf8'))[r.digestField];
			out.digest = typeof value === 'string' ? { bytes: Buffer.byteLength(value, 'utf8'), lines: value.split('\n').length, sha256: sha(Buffer.from(value, 'utf8')) } : null;
		}
		responses.push(out);
	}
	let clipper;
	if (input.clipper) {
		const read = () => {
			try {
				return readFileSync(clipperFile, 'utf8');
			} catch (error) {
				return error.code === 'ENOENT' ? '' : '';
			}
		};
		const deadline = Date.now() + 15_000;
		let text = read();
		while (!(input.clipper.waitFor ?? []).every(m => text.includes(m)) && Date.now() < deadline) {
			await new Promise(resolve => setTimeout(resolve, 200));
			text = read();
		}
		clipper = Object.fromEntries((input.clipper.markers ?? []).map(m => [m, text.includes(m)]));
	}
	print({ responses, ...(clipper ? { clipper } : {}) });
} catch (error) {
	print({ error: `${error.name}: ${error.message}${error.cause ? ` (${error.cause.code ?? error.cause.message})` : ''}` });
}
