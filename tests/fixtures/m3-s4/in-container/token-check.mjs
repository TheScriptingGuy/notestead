// Data API token check for the M3-S4 contract suite (docs/test-plans/M3-S4.md, M3-AC8). It runs INSIDE the headless container
// under test, the only network namespace where the CLI's Data API (127.0.0.1:<port>) exists:
// `podman exec -i -e NST_DATA_API_PORT=<port> <c> node /opt/notestead-m3s4/token-check.mjs`, with {"tokens":[…]} on stdin (never argv or env).
// In this order: reads <profile>/log-clipper.txt (which of the tokens it contains), `GET /ping`, then for each token
// `GET /notes?fields=id&limit=1&token=<token>` (its HTTP status), then reads log-clipper.txt again, polling until it holds every
// token sent (the CLI's log write is asynchronous) or 15 s have passed. Prints one line
// `RESULT {"ping", "statuses", "clipperBefore", "clipperAfter", "clipperLines"}`: per token a status or a boolean, never a value.
import { readFileSync } from 'node:fs';

const port = Number(process.env.NST_DATA_API_PORT);
if (!Number.isInteger(port) || port <= 0) {
	process.stdout.write(`RESULT ${JSON.stringify({ error: 'NST_DATA_API_PORT is not set (podman exec -e NST_DATA_API_PORT=<port>; tests/support/dataApiPort.ts)' })}\n`);
	process.exit(0);
}
const clipper = '/data/profile/log-clipper.txt';
const input = await new Promise(resolve => {
	const chunks = [];
	process.stdin.on('data', c => chunks.push(c));
	process.stdin.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
});
const { tokens } = JSON.parse(input);
const readClipper = () => {
	try {
		return readFileSync(clipper, 'utf8');
	} catch (error) {
		return error.code === 'ENOENT' ? '' : `unreadable ${error.code}`;
	}
};
const get = async url => {
	try {
		const res = await fetch(url, { signal: AbortSignal.timeout(30_000) });
		const text = await res.text();
		return { status: res.status, body: text.slice(0, 40) };
	} catch (error) {
		return { error: error.cause?.code ?? error.name };
	}
};
const before = readClipper();
const ping = await get(`http://127.0.0.1:${port}/ping`);
const statuses = [];
for (const t of tokens) {
	const r = await get(`http://127.0.0.1:${port}/notes?fields=id&limit=1&token=${encodeURIComponent(t)}`);
	statuses.push(r.status ?? r.error);
}
// The CLI appends to log-clipper.txt without awaiting the write (upstream packages/utils/Logger.ts: a mutex-ordered
// appendFile the caller doesn't await), so the line for a request can land after its response. Poll (100 ms steps, at most
// 15 s) until every token we sent is in the file, instead of reading once: CI arm64 run 50755855667 read it before the flush.
// The NEG is unaffected: `clipperBefore` is read before any request of ours, and the statuses are the CLI's answers.
const sent = tokens;
let after = readClipper();
for (const deadline = Date.now() + 15_000; !sent.every(t => after.includes(t)) && Date.now() < deadline;) {
	await new Promise(resolve => setTimeout(resolve, 100));
	after = readClipper();
}
process.stdout.write(`RESULT ${JSON.stringify({
	ping: ping.status === 200 && ping.body === 'JoplinClipperServer',
	statuses,
	clipperBefore: tokens.map(t => before.includes(t)),
	clipperAfter: tokens.map(t => after.includes(t)),
	clipperLines: after.split('\n').filter(Boolean).length,
})}\n`);
