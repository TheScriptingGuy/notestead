// The E2EE "other device" that changes the account's master password, then creates a note, for the M4-S2 M4-AC22 contract row
// (docs/test-plans/M4-S2.md §Fixtures F2; ADR-0003 A10 Verification §3: "after the first success, another device changes the
// master password, then creates a note"). The change is upstream's own (`updateMasterPassword`, run by change-master-password.cjs
// in this profile): every master key is re-encrypted under the new password and synced. A headless that holds only the old password
// then syncs the new note and can't decrypt it (its `e2ee decrypt` exits 1 after the sync's password warning: `e2ee-password`).
// Probed with two local CLI profiles on 2026-12-24 (plan, RED evidence). A first try with `e2ee enable --password <new>` does not
// work: upstream's mergeActiveMasterKeys keeps the account's used key active, so the note is still encrypted with the old key.
// It runs in the M1-S5 device image (tests/fixtures/m1-s5/device, the pinned CLI installed globally with npm) with this directory
// mounted and `node` as the entrypoint, as tests/fixtures/m3-s3/device-join.mjs. Input (stdin, one JSON object; never argv):
//   {"syncUrl","email","password","masterPassword","newMasterPassword","folder","note":{"title","body"}}
// Every sync must succeed (a `Completed:` line, no `Last error:` line), otherwise `CHANGE SYNC FAILED: <line>` on stderr, exit 3.
// Output: the CLI's output with every password removed, then one last line `RESULT {"note":{"id","title"}}`.
import { execFileSync, spawn } from 'node:child_process';
import { mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

const home = '/tmp/home';
const profile = join(home, 'change-profile');
const here = dirname(new URL(import.meta.url).pathname);

const readStdin = async () => {
	const chunks = [];
	for await (const chunk of process.stdin) chunks.push(chunk);
	return JSON.parse(Buffer.concat(chunks).toString('utf8'));
};

const plan = await readStdin();
const secrets = [plan.password, plan.masterPassword, plan.newMasterPassword];
const scrub = text => secrets.reduce((t, s) => t.split(s).join('<secret>'), String(text));

const run = (command, args, input) => new Promise((resolve, reject) => {
	const child = spawn(command, args, { stdio: ['pipe', 'pipe', 'pipe'] });
	let output = '';
	child.stdout.on('data', chunk => {
		output += chunk;
		process.stdout.write(scrub(chunk));
	});
	child.stderr.on('data', chunk => {
		output += chunk;
		process.stderr.write(scrub(chunk));
	});
	child.on('error', reject);
	child.on('close', code => (code === 0 ? resolve(output) : reject(new Error(`${command === 'joplin' ? `joplin ${args[2]}` : 'change-master-password'} exited ${code}`))));
	child.stdin.end(input ?? '');
});
const joplin = (args, input) => run('joplin', ['--profile', profile, ...args], input);

const requireSynced = (output, step) => {
	const lines = output.split('\n');
	const lastError = lines.find(line => line.includes('Last error:'));
	if (lastError !== undefined || !lines.some(line => line.includes('Completed:'))) {
		process.stderr.write(`\nCHANGE SYNC FAILED (${step}): ${scrub(lastError ?? 'no `Completed:` line')}\n`);
		process.exit(3);
	}
};

for (const value of [plan.folder, plan.note.title, plan.note.body]) {
	if (/["\\\n\r]/.test(value)) throw new Error('unsafe batch value');
}

// The harness default (M5-H1 C-H1-1): no geolocation lookup from mknote/mktodo; this container mounts only its own directory.
const cliSettingDefaults = { trackLocation: false }; // mirrors tests/support/cliDefaults.ts
mkdirSync(profile, { recursive: true, mode: 0o700 });
await joplin(['config', '--import'], JSON.stringify({
	'sync.target': 9,
	'sync.9.path': plan.syncUrl,
	'sync.9.username': plan.email,
	'sync.9.password': plan.password,
	'encryption.masterPassword': plan.masterPassword,
	'locale': 'en_GB',
	...cliSettingDefaults,
}));

// Join with the old password: info.json, the master key, the items; decrypt (exit 0 proves the old password loads the key).
requireSynced(await joplin(['sync']), 'join');
await joplin(['e2ee', 'decrypt', '--force']);

// Change the master password (upstream's function, in this profile), then sync the re-encrypted keys up.
const cliDir = dirname(realpathSync(execFileSync('sh', ['-c', 'command -v joplin'], { encoding: 'utf8' }).trim()));
const changed = await run(process.execPath, [join(here, 'change-master-password.cjs'), cliDir, profile], JSON.stringify({ old: plan.masterPassword, new: plan.newMasterPassword }));
if (!changed.includes('CHANGED')) throw new Error('the master password change reported no success');

// Create the note (a new process: it loads the master key with the new password) and sync it up.
const batchFile = join(home, 'change-batch.txt');
writeFileSync(batchFile, `${[
	'sync',
	`mkbook "${plan.folder}"`,
	`use "${plan.folder}"`,
	`mknote "${plan.note.title}"`,
	`set "${plan.note.title}" body "${plan.note.body}"`,
	'sync',
	'sync --use-lock 0',
	'ls --format json',
].join('\n')}\n`, { mode: 0o600 });
const output = await joplin(['batch', batchFile]);
requireSynced(output, 'after the change');
const listed = output.split('\n').filter(line => line.startsWith('[')).pop();
if (!listed) throw new Error('the batch printed no `ls --format json` line');
const item = JSON.parse(listed).find(i => i.title === plan.note.title);
if (!item) throw new Error('the new note is not listed after the batch');
process.stdout.write(`\nRESULT ${JSON.stringify({ note: { id: item.id, title: plan.note.title } })}\n`);
