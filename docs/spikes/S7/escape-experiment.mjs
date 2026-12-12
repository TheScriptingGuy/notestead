// Spike S7 (M2-S11 Finding F1, option 3), architect, 2026-12-12. Real pinned CLI 3.7.1, fresh temp profile, own port, no container.
// Compares a raw UTF-8 JSON body with a pure-ASCII JSON body (every non-ASCII UTF-16 unit escaped as \uXXXX)
// on POST /notes, PUT /notes/:id, POST /folders, the upstream /mcp create_note/update_note tools, and multipart `props`.
import { spawn, spawnSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

// Run from anywhere: node docs/spikes/S7/escape-experiment.mjs (Node >= 22.18, for the .ts import). Uses the repo's pinned CLI.
const repo = fileURLToPath(new URL('../../../', import.meta.url));
const { largeBody } = await import(join(repo, 'tests/e2e/support/noteBodies.ts'));
const cli = join(repo, 'packages/headless/node_modules/joplin/main.js');
const sha = s => createHash('sha256').update(s, 'utf8').digest('hex').slice(0, 12);
const fffd = s => [...s].filter(c => c === '\uFFFD').length;
export const asciiJson = v => JSON.stringify(v).replace(/[\u0080-\uffff]/g, c => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);

const bodies = {
	'3byte ✓ ~1MiB': `${'✓'.repeat(174_762)}\n${'✓'.repeat(174_762)}`,
	'M2-AC21 largeBody': largeBody('f1e00001').body,
	'astral 😀𝄞 ~1MiB': ('😀 𝄞 \u{1F468}‍\u{1F469}‍\u{1F467} é́ Ж 日本語 \n').repeat(20_000),
	'controls+quotes+backslash': ('tab\t "q" \\ back   ls   ps ✓\n').repeat(30_000),
};
const profile = mkdtempSync(join(tmpdir(), 'nst-f1-'));
const port = 41000 + Math.floor(Math.random() * 2000);
const token = randomBytes(16).toString('hex');
for (const [k, v] of [['api.token', token], ['api.port', String(port)], ['mcp.enabled', 'true'], ['ai.tool.create_note.enabled', 'true'], ['ai.tool.update_note.enabled', 'true']]) {
	const r = spawnSync(process.execPath, [cli, '--profile', profile, 'config', k, v], { encoding: 'utf8' });
	if (r.status !== 0) throw new Error(`config ${k}: ${r.stderr}`);
}
const server = spawn(process.execPath, [cli, '--profile', profile, 'server', 'start'], { stdio: 'ignore' });
process.on('exit', () => { try { server.kill('SIGKILL'); } catch {} rmSync(profile, { recursive: true, force: true }); });
const base = `http://127.0.0.1:${port}`;
for (let i = 0; ; i++) {
	try { if ((await (await fetch(`${base}/ping`)).text()) === 'JoplinClipperServer') break; } catch {}
	if (i > 240) throw new Error('no ping'); await new Promise(r => setTimeout(r, 250));
}
const req = async (method, path, payload, ct = 'application/json') => {
	const res = await fetch(`${base}${path}${path.includes('?') ? '&' : '?'}token=${token}`, { method, body: payload, headers: payload === undefined ? undefined : { 'Content-Type': ct } });
	const text = await res.text();
	if (res.status !== 200) throw new Error(`${method} ${path} ${res.status} ${text.slice(0, 200)}`);
	return text ? JSON.parse(text) : null;
};
const enc = { raw: v => JSON.stringify(v), ascii: asciiJson };
const readBody = async id => (await req('GET', `/notes/${id}?fields=title,body`));
const folder = await req('POST', '/folders', enc.ascii({ title: 'F1 experiment' }));

const out = [];
const check = (label, mode, original, stored) => out.push({ label, mode, bodyJsonBytes: (mode === 'ascii' ? Buffer.byteLength(asciiJson({ body: original })) : Buffer.byteLength(JSON.stringify({ body: original }))), equal: stored === original, origSha: sha(original), storedSha: sha(stored), fffd: fffd(stored) });

for (const [label, body] of Object.entries(bodies)) {
	for (const mode of ['raw', 'ascii']) {
		for (let rep = 0; rep < 3; rep++) {
			const title = `Τίτλος ✓ 😀 ${rep}`;
			const n = await req('POST', '/notes', enc[mode]({ title, parent_id: folder.id, body }));
			const got = await readBody(n.id);
			check(`POST /notes ${label}`, mode, body, got.body);
			if (got.title !== title) out.push({ label: 'title mismatch', mode });
			// PUT: replace the body with a reversed-lines variant
			const body2 = body.split('\n').reverse().join('\n');
			await req('PUT', `/notes/${n.id}`, enc[mode]({ body: body2 }));
			check(`PUT /notes ${label}`, mode, body2, (await readBody(n.id)).body);
		}
	}
}
// upstream /mcp tools/call create_note and update_note
const mcpCall = async (mode, name, args, id) => req('POST', '/mcp', enc[mode]({ jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args } }));
for (const mode of ['raw', 'ascii']) {
	const body = bodies['M2-AC21 largeBody'];
	const r = await mcpCall(mode, 'create_note', { title: 'mcp ✓', body, parent_id: folder.id }, 1);
	const text = JSON.stringify(r);
	const id = (text.match(/[0-9a-f]{32}/g) || []).find(x => x !== folder.id);
	if (!id) { out.push({ label: 'mcp create_note: no id', mode, resp: text.slice(0, 300) }); continue; }
	check('MCP create_note M2-AC21 body', mode, body, (await readBody(id)).body);
	const body2 = bodies['astral 😀𝄞 ~1MiB'];
	const u = await mcpCall(mode, 'update_note', { id, note_id: id, body: body2 }, 2);
	check('MCP update_note astral body', mode, body2, (await readBody(id)).body);
	if (mode === 'raw') out.push({ label: 'update_note resp', resp: JSON.stringify(u).slice(0, 200) });
}
// multipart/form-data, field `props` (StringDecoder in multiparty), raw UTF-8
{
	const body = bodies['M2-AC21 largeBody'];
	const fd = new FormData(); fd.append('props', JSON.stringify({ title: 'multipart ✓', parent_id: folder.id, body }));
	const res = await fetch(`${base}/notes?token=${token}`, { method: 'POST', body: fd });
	const n = await res.json();
	check('POST /notes multipart props (raw UTF-8)', 'multipart', body, (await readBody(n.id)).body);
}
server.kill('SIGTERM');
await new Promise(r => server.once('exit', r));
rmSync(profile, { recursive: true, force: true });
console.table(out);
