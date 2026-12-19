// File scan for the M3-S4 contract suite (docs/test-plans/M3-S4.md, M3-AC7 "plaintext secrets exist only in the profile DB, and
// the profile directory is mode 0700"). It runs INSIDE the headless container under test (`podman exec -i <c> node
// /opt/notestead-m3s4/file-scan.mjs`, this directory mounted read-only) as the container's user.
// stdin: {"needles":[{"label","value"}],"skip":["/run/secrets",…],"modes":["/data","/data/profile"]}. Needles come on stdin, never
// argv or env, so the scan cannot find its own copy.
// It reads /proc/self/mountinfo and walks every mount that is writable in this container (the root filesystem is read-only
// under ADR-0008, so these are the only places a running process can have written a secret), skipping the pseudo
// filesystems and the `skip` prefixes (the secret files themselves). Every regular file is read whole and searched for every
// needle's UTF-8 bytes. It prints one line `RESULT <json>`:
//   rootReadOnly, mounts (the writable mount points walked), files (how many were read), hits [{path, label}] (labels only),
//   unreadable [{path, code}], modes {path: {mode (octal string), uid, gid, type}}.
import { lstatSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const input = await new Promise(resolve => {
	const chunks = [];
	process.stdin.on('data', c => chunks.push(c));
	process.stdin.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
});
const config = JSON.parse(input);
const needles = config.needles.map(n => ({ label: n.label, bytes: Buffer.from(n.value, 'utf8') }));
const skip = config.skip ?? [];
const pseudo = new Set(['proc', 'sysfs', 'cgroup', 'cgroup2', 'devpts', 'mqueue', 'securityfs', 'debugfs', 'tracefs', 'bpf', 'fusectl', 'configfs', 'pstore', 'hugetlbfs', 'binfmt_misc']);
const unescape = s => s.replace(/\\([0-7]{3})/g, (_, o) => String.fromCharCode(Number.parseInt(o, 8)));

const mounts = [];
let rootReadOnly = true;
for (const line of readFileSync('/proc/self/mountinfo', 'utf8').split('\n').filter(Boolean)) {
	const [left, right] = line.split(' - ');
	const fields = left.split(' ');
	const point = unescape(fields[4]);
	const options = fields[5].split(',');
	const type = right.split(' ')[0];
	if (!options.includes('rw')) continue;
	if (point === '/') rootReadOnly = false;
	if (pseudo.has(type) || point.startsWith('/proc') || point.startsWith('/sys')) continue;
	if (skip.some(p => point === p || point.startsWith(`${p}/`))) continue;
	mounts.push(point);
}

const hits = [];
const unreadable = [];
const seen = new Set();
let files = 0;
const visit = path => {
	if (skip.some(p => path === p || path.startsWith(`${p}/`))) return;
	if (path.startsWith('/proc/') || path.startsWith('/sys/')) return;
	if (seen.has(path)) return;
	seen.add(path);
	let st;
	try {
		st = lstatSync(path);
	} catch (error) {
		unreadable.push({ path, code: error.code });
		return;
	}
	if (st.isDirectory()) {
		let entries;
		try {
			entries = readdirSync(path);
		} catch (error) {
			unreadable.push({ path, code: error.code });
			return;
		}
		for (const e of entries) visit(join(path, e));
		return;
	}
	if (!st.isFile()) return;
	let bytes;
	try {
		bytes = readFileSync(path);
	} catch (error) {
		unreadable.push({ path, code: error.code });
		return;
	}
	files++;
	for (const n of needles) if (bytes.indexOf(n.bytes) >= 0) hits.push({ path, label: n.label });
};
for (const m of mounts) visit(m);

const modes = {};
for (const p of config.modes ?? []) {
	try {
		const st = lstatSync(p);
		modes[p] = { mode: (st.mode & 0o7777).toString(8), uid: st.uid, gid: st.gid, type: st.isDirectory() ? 'dir' : st.isFile() ? 'file' : 'other' };
	} catch (error) {
		modes[p] = { error: error.code };
	}
}
process.stdout.write(`RESULT ${JSON.stringify({ rootReadOnly, mounts, files, hits, unreadable, modes })}\n`);
