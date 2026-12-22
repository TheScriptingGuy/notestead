// A real-process stand-in for the Joplin CLI for the M3-S1 integration tests (docs/test-plans/M3-S1.md, M3-AC2 NEG):
// `node fixture-cli.mjs --profile <dir> <command…>`, spawned by the supervisor's own CliRunner. Every command exits
// at once except `server start`, which serves `GET /ping` → `JoplinClipperServer` on 127.0.0.1:<api.port> until:
//   - SIGTERM (it exits 0 at once, unless control.json says `"serverIgnoresSigterm": true`: then only SIGKILL ends it), or
//   - the file <profile>/server-exit-now appears (it deletes the file and exits 0 on its own: a child that is already
//     gone when the supervisor's next cycle tries to stop it).
// Each process appends {pid, command, t} to <profile>/pids.jsonl so the test can check /proc for leftovers and zombies.
// Steering is by files in the profile, because the CLI runner passes an allow-listed environment only.
// M3-S2 additions (docs/test-plans/M3-S2.md, M3-AC20 serve-back), read from control.json at each process start, so a
// test can change them between cycles (absent keys keep the M3-S1 behaviour):
//   "sync": "ok" | "no-completed" (exit 0 without the report's Completed line: a negative verdict) | "crash" (exit 1);
//   "syncMs": how long `sync` runs before it ends (default 0);
//   "decrypt": "ok" | "crash" (killed by SIGKILL, like the OOM killer: a crash under ADR-0003 A3) | "exit-1" (exit 1: since
//     A9 §4 a configuration failure, `e2ee-decrypt`, not a crash; M3-S3 dispute D2);
//   "serverCrashStarts": [n, …]: the n-th `server start` (1-based, counted in <profile>/server-starts) exits 1 at once.
// `server start` also answers every other path: 200 {"ok":true,"server":<pid>} when ?token= is the api.token it was
// started with (from imported.json), else 403, so a test can tell which server, with which token, answered.
// Each process appends {pid, command, t, code, signal} to <profile>/ends.jsonl when it exits (M3-S2 order checks).
// M3-S4 additions (docs/test-plans/M3-S4.md, M3-AC8 and M3-AC18), also from control.json:
//   "echoTokens": true: the CLI prints its Data API token the way upstream's request log does. `sync` prints
//     `Request: GET /api/items?token=<api.token>` on stdout and on stderr; `server start` prints `Request: <method> <url>` (the
//     URL with its query, token included) on stdout and on stderr for every request but /ping, and appends
//     `<ISO time>: Request: <method> <url>` to <profile>/log-clipper.txt, as upstream's ClipperServer does (ADR-0008 fact 3).
//   "sync": "auth-error": exit 0 with the report's Completed line and upstream's text for a wrong password,
//     `Last error: Error: Invalid email or password` (ADR-0003 A4), which must never be what classifies `sync-auth`.
// M3-S5 additions (docs/test-plans/M3-S5.md, M3-AC9 planted markers), also from control.json:
//   "say": "<text>": every command prints <text> on stdout and on stderr as soon as it starts (text a CLI child can show the
//     supervisor: crash stderr, the sync report, decrypt output);
//   "import": "crash": `config --import` reads its stdin and exits 1 without saving it (a crash under ADR-0003 A3);
//   "syncLastError": "<text>": `sync` prints the report's Completed line with `Last error: Error: <text>` (a negative verdict);
//   "syncLines": [...]: `sync` prints these lines on stdout before its report (for example the password line of A9 §4).
// M3-S6d additions (docs/test-plans/M3-S6d.md, M3-AC25; ADR-0003 A15 §4 (a)), always on:
//   - each pids.jsonl record also holds `tmpdir` (this process's TMPDIR, null when unset) and `tmpEntries` (the sorted names in
//     that directory when the process started; null when TMPDIR is unset, "missing" when it does not exist), so a test can see
//     which TMPDIR every CLI child got and whether it was empty before the child started;
//   - `server start` keeps upstream's leak (A15 §4: the CLI never deletes multipart upload temp files): with the right token,
//     `POST /resources` writes the request body to <os.tmpdir()>/upload_<random> (os.tmpdir() follows TMPDIR) and never removes
//     it, stores a copy as <profile>/fixture-resources/<id> and answers 200 {"id":<id>}; `GET /resources/<id>/file` returns that
//     copy. The body is kept whole (the fixture does not parse multipart); the real CLI's leak of the file part is checked by
//     tests/integration/m3-s6d/cli-tmp.test.ts ac25-i0 and the contract layer.
// M3-S7 additions (docs/test-plans/M3-S7.md, M3-AC14), from control.json:
//   "watchDir": "<absolute path>": each pids.jsonl record also holds `watched`, the sorted entries of that directory when the process
//     started (null if it does not exist), so a test can see whether a snapshot existed before the first CLI child;
//   "corruptDatabase": true: as soon as it starts, the process overwrites <profile>/database.sqlite with a short text, standing for a
//     newer CLI that migrated the profile one way (the pinned CLI then refuses it: SQLITE_NOTADB).
import { appendFileSync, createWriteStream, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const args = process.argv.slice(2);
const at = args.indexOf('--profile');
const profile = args[at + 1];
const command = args.filter((_, i) => i !== at && i !== at + 1);
const name = command.filter(a => !a.startsWith('-')).join(' ');
const control = existsSync(join(profile, 'control.json')) ? JSON.parse(readFileSync(join(profile, 'control.json'), 'utf8')) : {};
const tmpEntries = () => {
	const dir = process.env.TMPDIR;
	if (dir === undefined) return null;
	try {
		return readdirSync(dir).sort();
	} catch {
		return 'missing';
	}
};
const watched = () => {
	if (typeof control.watchDir !== 'string') return undefined;
	try {
		return readdirSync(control.watchDir).sort();
	} catch {
		return null;
	}
};
appendFileSync(join(profile, 'pids.jsonl'), `${JSON.stringify({ pid: process.pid, command: name, t: Date.now(), tmpdir: process.env.TMPDIR ?? null, tmpEntries: tmpEntries(), watched: watched() })}\n`);
if (control.corruptDatabase) writeFileSync(join(profile, 'database.sqlite'), 'nst-m3s7 migrated by a newer CLI\n');
const recordEnd = (code, signal) => appendFileSync(join(profile, 'ends.jsonl'), `${JSON.stringify({ pid: process.pid, command: name, t: Date.now(), code, signal })}\n`);
let endSignal = null;
process.on('exit', code => recordEnd(code, endSignal));
if (name !== 'server start') {
	// Every other command still dies by SIGTERM as before (the supervisor sees a signal, not an exit code): record the
	// end, drop this listener and re-raise.
	process.once('SIGTERM', () => {
		recordEnd(null, 'SIGTERM');
		process.removeAllListeners('exit');
		process.kill(process.pid, 'SIGTERM');
	});
} else {
	process.on('SIGTERM', () => {
		endSignal = 'SIGTERM';
	});
}
const later = ms => new Promise(resolve => setTimeout(resolve, ms));

if (typeof control.say === 'string') {
	process.stdout.write(`${control.say}\n`);
	process.stderr.write(`${control.say}\n`);
}

const readStdin = () => new Promise(resolve => {
	const chunks = [];
	process.stdin.on('data', chunk => chunks.push(chunk));
	process.stdin.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
});

if (name === 'config' && command.includes('--import')) {
	const settings = await readStdin();
	if (control.import === 'crash') process.exit(1);
	writeFileSync(join(profile, 'imported.json'), settings);
} else if (name === 'sync') {
	if (control.syncMs) await later(control.syncMs);
	process.stdout.write('Synchronisation target: Joplin Server (9)\nStarting synchronisation...\n');
	for (const line of control.syncLines ?? []) process.stdout.write(`${line}\n`);
	if (control.echoTokens && existsSync(join(profile, 'imported.json'))) {
		const token = JSON.parse(readFileSync(join(profile, 'imported.json'), 'utf8'))['api.token'];
		process.stdout.write(`Request: GET /api/items?token=${token}\n`);
		process.stderr.write(`Request: GET /api/items?token=${token}\n`);
	}
	if (control.sync === 'crash') process.exit(1);
	if (typeof control.syncLastError === 'string') process.stdout.write(`Completed: 16/12/2026 08:00 (0s) Last error: Error: ${control.syncLastError}\n`);
	else if (control.sync === 'auth-error') process.stdout.write('Completed: 16/12/2026 08:00 (0s) Last error: Error: Invalid email or password\n');
	else if (control.sync !== 'no-completed') process.stdout.write('Completed: 16/12/2026 08:00 (0s)\n');
} else if (name === 'e2ee decrypt') {
	if (control.decrypt === 'crash') {
		recordEnd(null, 'SIGKILL');
		process.removeAllListeners('exit');
		process.kill(process.pid, 'SIGKILL');
	}
	if (control.decrypt === 'exit-1') process.exit(1);
} else if (name === 'server start') {
	const counter = join(profile, 'server-starts');
	const n = (existsSync(counter) ? Number(readFileSync(counter, 'utf8')) : 0) + 1;
	writeFileSync(counter, String(n));
	if ((control.serverCrashStarts ?? []).includes(n)) process.exit(1);
	const settings = JSON.parse(readFileSync(join(profile, 'imported.json'), 'utf8'));
	const token = settings['api.token'];
	const server = createServer((req, res) => {
		if (req.url?.startsWith('/ping')) {
			res.end('JoplinClipperServer');
			return;
		}
		if (control.echoTokens) {
			process.stdout.write(`Request: ${req.method} ${req.url}\n`);
			process.stderr.write(`Request: ${req.method} ${req.url}\n`);
			appendFileSync(join(profile, 'log-clipper.txt'), `${new Date().toISOString()}: Request: ${req.method} ${req.url}\n`);
		}
		const given = new URL(req.url ?? '/', 'http://x').searchParams.get('token');
		const path = new URL(req.url ?? '/', 'http://x').pathname;
		const stored = join(profile, 'fixture-resources');
		if (given === token && req.method === 'POST' && path === '/resources') {
			const id = randomBytes(16).toString('hex');
			const leaked = join(tmpdir(), `upload_${randomBytes(8).toString('hex')}`);
			const chunks = [];
			const out = createWriteStream(leaked);
			req.on('data', chunk => chunks.push(chunk));
			req.pipe(out);
			out.on('finish', () => {
				mkdirSync(stored, { recursive: true });
				writeFileSync(join(stored, id), Buffer.concat(chunks));
				res.writeHead(200, { 'Content-Type': 'application/json' });
				res.end(JSON.stringify({ id }));
			});
			return;
		}
		const file = /^\/resources\/([0-9a-f]{32})\/file$/.exec(path);
		if (given === token && req.method === 'GET' && file && existsSync(join(stored, file[1]))) {
			res.writeHead(200, { 'Content-Type': 'application/octet-stream' });
			res.end(readFileSync(join(stored, file[1])));
			return;
		}
		res.writeHead(given === token ? 200 : 403, { 'Content-Type': 'application/json' });
		res.end(given === token ? JSON.stringify({ ok: true, server: process.pid }) : '{"error":"Invalid token"}');
	});
	server.listen(settings['api.port'], '127.0.0.1');
	const flag = join(profile, 'server-exit-now');
	setInterval(() => {
		if (existsSync(flag)) {
			rmSync(flag, { force: true });
			process.exit(0);
		}
	}, 20);
	process.on('SIGTERM', () => {
		if (control.serverIgnoresSigterm) return;
		process.exit(0);
	});
}
