// A real-process stand-in for the Joplin CLI for the M3-S1 integration tests (docs/test-plans/M3-S1.md, M3-AC2 NEG):
// `node fixture-cli.mjs --profile <dir> <command…>`, spawned by the supervisor's own CliRunner. Every command exits
// at once except `server start`, which serves `GET /ping` → `JoplinClipperServer` on 127.0.0.1:<api.port> until:
//   - SIGTERM (it exits 0 at once, unless control.json says `"serverIgnoresSigterm": true`: then only SIGKILL ends it), or
//   - the file <profile>/server-exit-now appears (it deletes the file and exits 0 on its own: a child that is already
//     gone when the supervisor's next cycle tries to stop it).
// Each process appends {pid, command, t} to <profile>/pids.jsonl so the test can check /proc for leftovers and zombies.
// Steering is by files in the profile, because the CLI runner passes an allow-listed environment only.
import { appendFileSync, existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';

const args = process.argv.slice(2);
const at = args.indexOf('--profile');
const profile = args[at + 1];
const command = args.filter((_, i) => i !== at && i !== at + 1);
const name = command.filter(a => !a.startsWith('-')).join(' ');
const control = existsSync(join(profile, 'control.json')) ? JSON.parse(readFileSync(join(profile, 'control.json'), 'utf8')) : {};
appendFileSync(join(profile, 'pids.jsonl'), `${JSON.stringify({ pid: process.pid, command: name, t: Date.now() })}\n`);

const readStdin = () => new Promise(resolve => {
	const chunks = [];
	process.stdin.on('data', chunk => chunks.push(chunk));
	process.stdin.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
});

if (name === 'config' && command.includes('--import')) {
	writeFileSync(join(profile, 'imported.json'), await readStdin());
} else if (name === 'sync') {
	process.stdout.write('Synchronisation target: Joplin Server (9)\nStarting synchronisation...\nCompleted: 16/12/2026 08:00 (0s)\n');
} else if (name === 'server start') {
	const settings = JSON.parse(readFileSync(join(profile, 'imported.json'), 'utf8'));
	const server = createServer((req, res) => {
		res.end(req.url?.startsWith('/ping') ? 'JoplinClipperServer' : '{}');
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
