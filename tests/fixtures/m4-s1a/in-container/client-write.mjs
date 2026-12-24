// M4-AC19 contract writer (docs/test-plans/M4-S1a.md, ac19-client). It runs INSIDE the headless container (the only network namespace
// where the CLI's Data API exists, 127.0.0.1:<NST_DATA_API_PORT>), piped the input on stdin by tests/contract/m4-s1a/support.ts, and
// writes one note through the PRODUCT client, packages/data-api-client as installed in the image (§Seams S1: /app/packages/
// data-api-client/src/index.ts): `post('/notes', { title, parent_id })` (metadata only), then `put('/notes/:id', { body })`.
// Input: { title, parentId, bodyBase64 } (the body is test-made text). The token is read from the CLI profile at call time and never
// printed. Output: `RESULT {"id", "postStatus", "putStatus"}` or `RESULT {"error"}` (exit 0 either way).
import { readFileSync } from 'node:fs';

const clientPath = '/app/packages/data-api-client/src/index.ts';
const print = value => process.stdout.write(`RESULT ${JSON.stringify(value)}\n`);

try {
	const port = Number(process.env.NST_DATA_API_PORT);
	if (!Number.isInteger(port) || port <= 0) throw new Error('NST_DATA_API_PORT is not set');
	const input = JSON.parse(readFileSync(0, 'utf8'));
	let mod;
	try {
		mod = await import(clientPath);
	} catch (error) {
		throw new Error(`Missing seam (M4-S1a §Seams S1): ${clientPath} could not be loaded in the image (${String(error?.message ?? error).split('\n')[0]})`);
	}
	const settings = JSON.parse(readFileSync('/data/profile/settings.json', 'utf8'));
	const access = { baseUrl: `http://127.0.0.1:${port}`, token: settings['api.token'] };
	if (typeof access.token !== 'string' || access.token === '') throw new Error('no api.token in /data/profile/settings.json');
	const client = mod.createDataApiClient();
	const created = await client.post(access, '/notes', { title: input.title, parent_id: input.parentId });
	const id = created.json?.id;
	if (created.status !== 200 || typeof id !== 'string') throw new Error(`POST /notes answered ${created.status}`);
	const body = Buffer.from(input.bodyBase64, 'base64').toString('utf8');
	const updated = await client.put(access, `/notes/${id}`, { body });
	print({ id, postStatus: created.status, putStatus: updated.status });
} catch (error) {
	print({ error: String(error?.message ?? error).replace(/([?&]token=)[^&\s"']+/gi, '$1[REDACTED]').slice(0, 1000) });
}
