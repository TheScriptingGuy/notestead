// Data API note-body probe for M2-AC21 (docs/test-plans/M2-S11.md D1). It runs INSIDE a headless container, the only network
// namespace where the CLI's Data API (127.0.0.1:<port>, from NST_DATA_API_PORT) exists, piped to `node -` on stdin by the `dataApi` fixture
// (tests/e2e/support/fixtures.ts). A note body of 1 MiB fits neither in argv (Linux caps one argument at 128 KiB) nor in the
// fixture's stdout buffer, so:
//   - the input comes on stdin too: the fixture prepends one line `const NST_INPUT = <JSON>;` to this source;
//   - the body is digested here and never printed: `RESULT {"status", "id", "title", "is_conflict", "encryption_applied",
//     "bytes", "lines", "sha256"}`.
// Modes (NST_INPUT.mode): `create` ({ requestBody } → POST /notes) and `digest` ({ id } → GET /notes/:id).
// `requestBody` is the note `{ title, parent_id, body }` already encoded by the fixture as ASCII-only JSON (ADR-0013;
// tests/support/asciiJson.ts, docs/test-plans/M2-S11.md D9): this probe sends it verbatim and refuses one with any character
// above U+007F, so a raw UTF-8 body (corrupted upstream, L27) can never reach POST /notes from here by accident.
// The token is read from the CLI profile at call time and never printed. Any failure prints `RESULT {"error"}` and exits 0.
// Bodies are made by the test (text only, never `file:`, `http(s):` or `data:` URLs; CLAUDE.md security rules).
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

const port = Number(process.env.NST_DATA_API_PORT);
if (!Number.isInteger(port) || port <= 0) {
	process.stdout.write(`RESULT ${JSON.stringify({ error: 'NST_DATA_API_PORT is not set (podman exec -e NST_DATA_API_PORT=<port>; tests/support/dataApiPort.ts)' })}\n`);
	process.exit(0);
}
const fields = 'id,title,body,is_conflict,encryption_applied';

const print = value => process.stdout.write(`RESULT ${JSON.stringify(value)}\n`);

const digestOf = (status, note) => {
	const body = typeof note.body === 'string' ? note.body : '';
	return {
		status,
		id: note.id,
		title: note.title,
		is_conflict: note.is_conflict,
		encryption_applied: note.encryption_applied,
		bytes: Buffer.byteLength(body, 'utf8'),
		lines: body.split('\n').length,
		sha256: createHash('sha256').update(body, 'utf8').digest('hex'),
	};
};

try {
	// eslint-disable-next-line no-undef
	const input = NST_INPUT;
	const settings = JSON.parse(readFileSync('/data/profile/settings.json', 'utf8'));
	const token = settings['api.token'];
	if (typeof token !== 'string' || token === '') throw new Error('no api.token in /data/profile/settings.json');
	const url = path => `http://127.0.0.1:${port}${path}${path.includes('?') ? '&' : '?'}token=${encodeURIComponent(token)}`;
	if (input.mode === 'create') {
		const requestBody = input.requestBody;
		if (typeof requestBody !== 'string') throw new Error('create: requestBody must be a string (ASCII-only JSON)');
		for (let i = 0; i < requestBody.length; i++) {
			if (requestBody.charCodeAt(i) > 0x7f) throw new Error(`create: requestBody is not ASCII-only (U+${requestBody.charCodeAt(i).toString(16).padStart(4, '0')} at ${i}; ADR-0013)`);
		}
		const res = await fetch(url('/notes'), { method: 'POST', body: requestBody, headers: { 'Content-Type': 'application/json' }, signal: AbortSignal.timeout(60_000) });
		const text = await res.text();
		if (res.status !== 200) print({ status: res.status, error: `POST /notes returned ${res.status}: ${text.slice(0, 300)}` });
		else print(digestOf(res.status, JSON.parse(text)));
	} else if (input.mode === 'digest') {
		if (!/^[0-9a-f]{32}$/.test(input.id)) throw new Error('a note id is 32 hex characters');
		const res = await fetch(url(`/notes/${input.id}?fields=${fields}`), { signal: AbortSignal.timeout(60_000) });
		const text = await res.text();
		if (res.status !== 200) print({ status: res.status, error: `GET /notes/:id returned ${res.status}: ${text.slice(0, 300)}` });
		else print(digestOf(res.status, JSON.parse(text)));
	} else {
		throw new Error(`unknown mode ${JSON.stringify(input.mode)}`);
	}
} catch (error) {
	print({ error: `${error.name}: ${error.message}${error.cause ? ` (${error.cause.code ?? error.cause.message})` : ''}` });
}
