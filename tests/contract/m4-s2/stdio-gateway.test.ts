// M4-S2 contract row for the stdio bin against our gateway (docs/test-plans/M4-S2.md, carry-forward 3; ADR-0004 R-S1b §6, R-M4 §1;
// ADR-0003 A14 §4, A15 §1, A17). The M3-S6c topology (tests/contract/m3-s6c/lan-only.test.ts): a throwaway joplin/server at the pin;
// `web` with DATA_API_GATEWAY=true, CLIENT_IP_HEADER=CF-Connecting-IP and TRUSTED_PROXIES="<.12>/32 <.10>/32" (nothing runs at .12;
// .10 is the cloudflared stand-in, .11 a LAN peer); one headless container with the gateway on (`gateway_token`, a plain account).
// The bin runs in a node container at the peer address, spawned by the official SDK client (tests/fixtures/m4-s2/stdio-call.mjs,
// input on stdin: the token never in argv), with the repository mounted read-only.
//   gw-01  from the LAN peer, NOTESTEAD_DATA_API_URL=http://<web>:8080/api and the gateway_token: tools/list holds the ten names
//          (the passthrough is unavailable behind the gateway, the REST fallback serves them); list_notebooks lists the notebook
//          created directly in the CLI, and read_note returns the note's body exactly as a direct GET /notes/:id does (data level).
//          Through the gateway, the CLI saw the bin's GET /folders and never a POST /mcp (its request log, read in the container:
//          booleans only).
//   gw-neg control: the same from the tunnel stand-in (.10): every request answers 404 (LAN only), so list_notebooks returns R-S1b §4's
//          "cannot reach" isError naming NOTESTEAD_DATA_API_URL; the token appears in no result or stderr.
import { afterAll, beforeAll, describe, expect, test } from '@jest/globals';
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { connectWebToBack, createBack, createUser, headlessImage, hosts, removeBack } from '../support/headless.ts';
import type { Back, Headless, HeadlessStack } from '../support/headless.ts';
import { containerName, createStack, ipOf, nodeImage, redact, repoRoot, runId, runLabel, teardownStack, testLabel } from '../support/podman.ts';
import type { Stack } from '../support/podman.ts';
import { startJoplinServer, startWeb, webEnvFor } from '../support/services.ts';
import { direct, directJson, makeGatewayToken, removeDir, startGatewayHeadless, startStatusWatch, tempDir, waitReady } from '../m3-s6/support.ts';
import type { GatewaySecret } from '../m3-s6/support.ts';
import { stdioToolNames } from '../../support/m4s3TodoTools.ts';

const minute = 60_000;
const trustedPeer = 10;
const lanPeer = 11;
const unusedProxy = 12;
const urlVar = 'NOTESTEAD_DATA_API_URL';
const tokenVar = 'NOTESTEAD_DATA_API_TOKEN';

interface CallOut {
	isError?: boolean;
	content?: { type: string; text?: string }[];
	rpcError?: string;
}
interface Out {
	ok: boolean;
	tools?: string[];
	calls?: CallOut[];
	error?: string;
	stderr: string;
	raw: string;
}
const text = (c: CallOut | undefined): string => (c?.content ?? []).map(x => x.text ?? '').join('\n');
let counter = 0;

describe('M4-S2 the stdio bin against the gateway through web (contract)', () => {
	let stack: Stack | undefined;
	let back: Back | undefined;
	let dir: string | undefined;
	let gw: GatewaySecret;
	let hs: HeadlessStack;
	let h: Headless | undefined;
	let folderId = '';
	let noteId = '';

	// The bin at `host` on front, through the SDK client fixture; env (the token included) travels on stdin.
	const stdioAt = (host: number, env: Record<string, string>, calls: { name: string; arguments?: Record<string, unknown> }[]): Out => {
		if (!stack) throw new Error('no stack');
		const name = containerName(stack, `stdio${host}-${++counter}`);
		const r = spawnSync('podman', ['run', '--rm', '-i', '--name', name, '--network', stack.net, '--ip', ipOf(stack, host),
			'--label', `${testLabel}=contract`, '--label', `${runLabel}=${runId()}`, '-v', `${repoRoot}:/work:ro`, '-w', '/work',
			nodeImage, 'node', '/work/tests/fixtures/m4-s2/stdio-call.mjs'], {
			input: JSON.stringify({ command: 'node', args: ['/work/packages/mcp/bin/notestead-mcp.ts'], env: { PATH: '/usr/local/bin:/usr/bin:/bin', HOME: '/tmp', ...env }, cwd: '/work/packages/mcp', calls }),
			encoding: 'utf8', timeout: 5 * minute, killSignal: 'SIGKILL', maxBuffer: 16 * 1024 * 1024,
		});
		const line = (r.stdout ?? '').split('\n').filter(l => l.startsWith('RESULT ')).pop();
		if (r.status !== 0 || !line) throw new Error(`the stdio client at .${host} failed (exit ${r.status}, signal ${r.signal}): ${redact(`${r.stdout ?? ''}\n${r.stderr ?? ''}`).split(gw.value).join('<gateway_token>').slice(-2000)}`);
		return { ...(JSON.parse(line.slice('RESULT '.length)) as Omit<Out, 'raw'>), raw: line };
	};

	beforeAll(async () => {
		headlessImage();
		stack = createStack('m4s2gw', 'm4-s2');
		back = createBack(stack);
		dir = tempDir();
		gw = makeGatewayToken(dir);
		const server = await startJoplinServer(stack, { role: 'server', host: hosts.server, testing: true });
		const trusted = { TRUSTED_PROXIES: `${ipOf(stack, unusedProxy)}/32 ${ipOf(stack, trustedPeer)}/32`, CLIENT_IP_HEADER: 'CF-Connecting-IP' };
		const web = await startWeb(stack, { role: 'web', host: hosts.web, env: webEnvFor(server.url, { DATA_API_GATEWAY: 'true', ...trusted }) });
		const webBackIp = connectWebToBack(web, back);
		hs = { stack, back, server, web, webBackIp };
		const user = await createUser(server);
		const watch = startStatusWatch(hs, 'g');
		h = startGatewayHeadless(hs, { label: 'g', env: { JOPLIN_SERVER_URL: 'http://web:8089/joplin-server', JOPLIN_USERNAME: user.email, DATA_API_GATEWAY: 'true' }, password: user.password, master: null, gateway: gw });
		await waitReady(watch, h);
		const t = randomBytes(4).toString('hex');
		const folder = directJson(direct(h, [{ method: 'POST', path: '/folders', body: JSON.stringify({ title: `M4-S2 gw notebook ${t}` }) }]).responses[0]);
		folderId = String(folder.id);
		const note = directJson(direct(h, [{ method: 'POST', path: '/notes', body: JSON.stringify({ title: `M4-S2 gw note ${t}`, parent_id: folderId }) }]).responses[0]);
		noteId = String(note.id);
		direct(h, [{ method: 'PUT', path: `/notes/${noteId}`, body: JSON.stringify({ body: `Gateway body ${t} Grüße` }) }]);
	}, 60 * minute);

	afterAll(() => {
		teardownStack(stack);
		removeBack(back);
		removeDir(dir);
	}, 5 * minute);

	const live = (): Headless => {
		if (!h) throw new Error('the headless container did not start');
		return h;
	};

	test('gw-01 from the LAN peer through web\'s /api with the gateway_token: the ten names, list_notebooks and read_note equal the CLI\'s data; no POST /mcp', () => {
		const hh = live();
		const r = stdioAt(lanPeer, { [urlVar]: `http://${hs.web.ip}:8080/api`, [tokenVar]: gw.value }, [{ name: 'list_notebooks' }, { name: 'read_note', arguments: { id: noteId } }]);
		const directNote = directJson(direct(hh, [{ path: `/notes/${noteId}?fields=body` }]).responses[0]);
		// The CLI's request log (booleans only): the bin's calls reached the CLI as REST (positive control of the scan), never /mcp.
		const clipper = direct(hh, [{ path: '/ping', token: false }], { markers: ['POST /mcp', 'GET /folders'], waitFor: ['GET /folders'] }).clipper ?? {};
		const [list, read] = r.calls ?? [];
		let readBody: unknown;
		try {
			readBody = (JSON.parse(text(read)) as { body?: unknown }).body;
		} catch {
			readBody = undefined;
		}
		expect({
			ok: r.ok, error: r.error, tools: [...(r.tools ?? [])].sort(),
			list: { isError: list?.isError, hasFolder: text(list).includes(folderId) },
			read: { isError: read?.isError, body: readBody },
			clipper: { mcp: clipper['POST /mcp'] === true, folders: clipper['GET /folders'] === true },
			leak: r.raw.includes(gw.value) || r.stderr.includes(gw.value),
		}).toEqual({
			ok: true, error: undefined, tools: [...stdioToolNames].sort(),
			list: { isError: false, hasFolder: true },
			read: { isError: false, body: directNote.body },
			clipper: { mcp: false, folders: true },
			leak: false,
		});
	}, 15 * minute);

	test('gw-neg control from the tunnel stand-in: 404 for every request, so list_notebooks is the "cannot reach" isError naming the URL variable; no token anywhere', () => {
		const r = stdioAt(trustedPeer, { [urlVar]: `http://${hs.web.ip}:8080/api`, [tokenVar]: gw.value }, [{ name: 'list_notebooks' }]);
		const [list] = r.calls ?? [];
		expect({ ok: r.ok, isError: list?.isError, rpcError: list?.rpcError ?? null, cannotReach: /cannot reach/i.test(text(list)), namesVar: text(list).includes(urlVar), leak: r.raw.includes(gw.value) || r.stderr.includes(gw.value) })
			.toEqual({ ok: true, isError: true, rpcError: null, cannotReach: true, namesVar: true, leak: false });
	}, 15 * minute);
});
