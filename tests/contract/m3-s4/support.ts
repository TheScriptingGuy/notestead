// Harness for the M3-S4 contract suite (docs/test-plans/M3-S4.md §Fixtures): secrets, the Data API token and redaction, on the
// M1-S5 topology (tests/contract/support/headless.ts). Everything that must see the container from the inside runs there with
// its input on stdin (tests/fixtures/m3-s4/in-container): needles and tokens never travel in argv or env, and the fixtures print
// labels, statuses and booleans, never a value.
// The image scan reads the headless image as published: `podman save --format oci-dir --uncompressed` (every layer as a plain
// tar, the config with Env and history), searched byte for byte. Its negative control is an image derived from it with
// planted markers (ENV, a RUN line, a file's content, a secret-named file).
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tarRecords } from '../../support/tarRecords.ts';
import { direct } from '../support/services.ts';
import type { JoplinServer } from '../support/services.ts';
import { execIn, runLogged, sessionFor } from '../support/headless.ts';
import type { Headless, Secret, User } from '../support/headless.ts';
import { podman, redact, repoRoot, runId, runLabel, testLabel } from '../support/podman.ts';
import { dataApiPortExecArgs } from '../../support/dataApiPort.ts';
import { registerDataApiToken } from '../../support/dataApiTokens.ts';

export const m3s4InContainer = join(repoRoot, 'tests', 'fixtures', 'm3-s4', 'in-container');
export const m3s4Mount = '/opt/notestead-m3s4';
export const mountArgs = ['-v', `${m3s4InContainer}:${m3s4Mount}:ro,Z`];
export const settingsFile = '/data/profile/settings.json';

// The value and its plain core, as the M1-S5 watcher searches (a leak may be escaped).
export const needlesOf = (...secrets: Secret[]): { label: string; value: string }[] =>
	secrets.flatMap(s => [{ label: s.label, value: s.value }, { label: `${s.label}(core)`, value: s.core }]);

// ADR-0008: 32 random bytes. Hex (64 characters) or unpadded base64url (43 characters) both carry exactly 32 bytes.
export const tokenBytes = (token: string): number | null => {
	if (/^[0-9a-f]{64}$/i.test(token)) return 32;
	if (/^[A-Za-z0-9_-]{43}$/.test(token)) return Buffer.from(token, 'base64url').length;
	return null;
};

// A `token=` with any value but the supervisor's redaction mark.
export const unredactedToken = /token=(?!\[redacted\])[^\s&"'<>]+/i;

// Runs `node <fixture>` inside the container with `input` on stdin; returns the parsed `RESULT` line.
export const inContainer = <T>(h: Headless, fixture: string, input: unknown, timeoutMs = 5 * 60_000): T => {
	const r = spawnSync('podman', ['exec', '-i', ...dataApiPortExecArgs(), h.name, 'node', `${m3s4Mount}/${fixture}`], { input: JSON.stringify(input), encoding: 'utf8', timeout: timeoutMs, killSignal: 'SIGKILL', maxBuffer: 64 * 1024 * 1024 });
	const line = (r.stdout ?? '').split('\n').filter(l => l.startsWith('RESULT ')).pop();
	if (!line) throw new Error(`${fixture} in ${h.name} printed no result (exit ${r.status}, signal ${r.signal}): ${redact(`${r.stdout ?? ''}\n${r.stderr ?? ''}`).slice(-1500)}`);
	return JSON.parse(line.slice('RESULT '.length)) as T;
};

// The Data API token the CLI profile holds now (`api.token` in settings.json, where `config --import` stores it). Kept in the
// test's memory only.
export const readApiToken = (h: Headless): string => {
	const r = execIn(h.name, ['cat', settingsFile]);
	if (r.code !== 0) throw new Error(`cannot read ${settingsFile} in ${h.name} (exit ${r.code}): ${redact(r.stderr).slice(-500)}`);
	const token = (JSON.parse(r.stdout) as Record<string, unknown>)['api.token'];
	if (typeof token !== 'string' || token === '') throw new Error(`no api.token in ${settingsFile}`);
	// M4-H1: registered for redaction the moment it is read.
	return registerDataApiToken(token, h.name);
};

export interface TokenCheck {
	ping: boolean;
	statuses: (number | string)[];
	clipperBefore: boolean[];
	clipperAfter: boolean[];
	clipperLines: number;
}

export const tokenCheck = (h: Headless, tokens: string[]): TokenCheck => inContainer<TokenCheck>(h, 'token-check.mjs', { tokens });

export interface FileScan {
	rootReadOnly: boolean;
	mounts: string[];
	files: number;
	hits: { path: string; label: string }[];
	unreadable: { path: string; code: string }[];
	modes: Record<string, { mode?: string; uid?: number; gid?: number; type?: string; error?: string }>;
}

export const fileScan = (h: Headless, needles: { label: string; value: string }[]): FileScan =>
	inContainer<FileScan>(h, 'file-scan.mjs', { needles, skip: ['/run/secrets', '/opt/notestead-test', m3s4Mount], modes: ['/data', '/data/profile'] }, 10 * 60_000);

// The CLI profile's database files, where upstream keeps `secure` settings on Linux (ADR-0008 fact 2).
export const isProfileDb = (path: string): boolean => /^\/data\/profile\/database\.sqlite(-wal|-shm|-journal)?$/.test(path);

// Sets the account's password on the server (the admin API), as a user who fixes a mismatch on the server side would.
export const setServerPassword = async (server: JoplinServer, user: User, password: string): Promise<void> => {
	if (!user.id) throw new Error('the user has no id (createUser returns it since M3-S4)');
	const admin = await sessionFor(server, 'admin@localhost', 'admin');
	const r = await direct(server, `/api/users/${user.id}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json', 'X-API-AUTH': admin }, body: JSON.stringify({ password }) });
	if (r.status !== 200 && r.status !== 204) throw new Error(`PATCH /api/users/${user.id} returned ${r.status}`);
	await sessionFor(server, user.email, password); // control: the new password works
};

// The ISO time at the start of a supervisor log line (`<ISO> <text>`), in ms.
export const lineTime = (line: string): number | undefined => {
	const m = /^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z) /.exec(line);
	return m ? Date.parse(m[1]) : undefined;
};

// ---- Image scan ----

export interface ImageHit {
	label: string;
	// 'config' (the image config: Env, history, labels), 'manifest', or 'layer <n>: <path in the layer>'
	where: string;
}

export interface ImageScan {
	blobs: number;
	layers: number;
	bytes: number;
	hits: ImageHit[];
	// Paths in any layer that only a leaked secret or a baked profile would put there.
	forbiddenPaths: string[];
	// Env variable names of the image config.
	envNames: string[];
	// Env names that look like a credential.
	secretLikeEnv: string[];
}

// A file name that holds a secret or a CLI profile; and paths under the runtime-only directories.
const forbiddenBase = new Set(['joplin_password', 'e2ee_master_password', 'log-clipper.txt', 'database.sqlite']);
const forbiddenPrefix = ['run/secrets/', 'data/profile/', 'data/'];
const isForbidden = (name: string): boolean => {
	const n = name.replace(/^\.\//, '');
	const base = n.split('/').filter(Boolean).pop() ?? '';
	if (forbiddenBase.has(base)) return true;
	return forbiddenPrefix.some(p => n.startsWith(p) && n !== p && n !== p.replace(/\/$/, ''));
};

// Saves `image` uncompressed under test-results (on disk: /tmp may be a RAM disk) and searches every blob for every needle.
export const scanImage = (image: string, needles: { label: string; value: string }[], label: string): ImageScan => {
	const base = join(repoRoot, 'test-results', 'contract', 'm3-s4');
	mkdirSync(base, { recursive: true });
	const dir = mkdtempSync(join(base, `.image-scan-${label}-`));
	try {
		const out = join(dir, 'oci');
		const saved = runLogged(`m3-s4-save-${label}`, 'podman', ['save', '--format', 'oci-dir', '--uncompressed', '-o', out, image], { timeoutMs: 30 * 60_000 });
		if (saved.code !== 0) throw new Error(`podman save ${image} failed (log ${saved.log}): ${saved.stderr.slice(-1000)}`);
		const inspect = JSON.parse(podman(['image', 'inspect', '--format', '{{json .Config}}', image]).stdout) as { Env?: string[] | null };
		const envNames = (inspect.Env ?? []).map(e => e.split('=')[0]);
		const bytesOf = needles.map(n => ({ label: n.label, bytes: Buffer.from(n.value, 'utf8') }));
		const hits: ImageHit[] = [];
		const forbiddenPaths: string[] = [];
		const blobDir = join(out, 'blobs', 'sha256');
		let layers = 0;
		let total = 0;
		const blobs = readdirSync(blobDir);
		for (const blob of blobs) {
			const file = join(blobDir, blob);
			total += statSync(file).size;
			const buf = readFileSync(file);
			const isTar = buf.length >= 512 && buf.subarray(257, 262).toString('latin1') === 'ustar';
			if (!isTar) {
				const text = buf.toString('utf8');
				const where = text.includes('"history"') || text.includes('"rootfs"') ? 'config' : 'manifest';
				for (const n of bytesOf) if (buf.indexOf(n.bytes) >= 0) hits.push({ label: n.label, where });
				continue;
			}
			layers++;
			const entries = tarRecords(buf).entries;
			for (const e of entries) {
				if (isForbidden(e.name)) forbiddenPaths.push(`layer ${layers}: ${e.name}`);
			}
			for (const n of bytesOf) {
				let at = buf.indexOf(n.bytes);
				while (at >= 0) {
					const owner = entries.find(e => at >= e.offset && at < e.offset + e.ext.length + e.header.length + e.data.length);
					hits.push({ label: n.label, where: `layer ${layers}: ${owner?.name ?? '(outside any entry)'}` });
					at = buf.indexOf(n.bytes, at + 1);
				}
			}
		}
		return {
			blobs: blobs.length, layers, bytes: total, hits, forbiddenPaths, envNames,
			secretLikeEnv: envNames.filter(n => /pass(word)?|secret|token|credential|api[_-]?key/i.test(n)),
		};
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
};

export interface PlantedImage {
	image: string;
	markers: { env: string; history: string; content: string; fileName: string };
	remove: () => void;
}

// NEG for the image scan: `image` plus an ENV marker, a RUN line with a marker in its text (the config's history), a file whose
// content is a marker that appears nowhere in the build's text (written from hex), and a file named like a secret.
export const plantImage = (image: string): PlantedImage => {
	const hex = (): string => randomBytes(8).toString('hex');
	const markers = { env: `nstplantedenv${hex()}`, history: `nstplantedhistory${hex()}`, content: `nstplantedcontent${hex()}`, fileName: 'joplin_password' };
	const dir = mkdtempSync(join(repoRoot, 'test-results', 'contract', 'm3-s4', '.plant-'));
	const tag = `localhost/notestead-headless:m3-s4-planted-${runId()}`;
	writeFileSync(join(dir, 'Containerfile'), [
		`FROM ${image}`,
		`ENV NST_PLANTED=${markers.env}`,
		'USER 0:0',
		`RUN echo ${markers.history} > /dev/null`,
		`RUN node -e "require('fs').mkdirSync('/opt/nst-planted',{recursive:true});require('fs').writeFileSync('/opt/nst-planted/content.bin',Buffer.from('${Buffer.from(markers.content).toString('hex')}','hex'));require('fs').writeFileSync('/opt/nst-planted/${markers.fileName}','x')"`,
		'USER 1000:1000',
		'',
	].join('\n'));
	const built = runLogged('m3-s4-build-planted', 'podman', ['build', '--label', `${testLabel}=contract`, '--label', `${runLabel}=${runId()}`, '--layer-label', `${testLabel}=contract`, '-t', tag, dir], { timeoutMs: 20 * 60_000 });
	rmSync(dir, { recursive: true, force: true });
	if (built.code !== 0) throw new Error(`the planted image failed to build (log ${built.log}): ${built.stderr.slice(-1500)}`);
	return { image: tag, markers, remove: () => {
		podman(['rmi', '-f', tag], { allowFail: true });
	} };
};

export const writeJson = (dir: string, label: string, value: unknown, scrubText: (s: string) => string): void => {
	mkdirSync(dir, { recursive: true });
	writeFileSync(join(dir, `${label}.json`), scrubText(JSON.stringify(value, null, 1)));
};

