// M2-S12b / M2-AC32, real plugins (docs/test-plans/M2-S12b.md §M2-AC32; ADR-0011 R14). `@network`: nightly and on pin bumps
// (NOTESTEAD_NETWORK_TESTS=1). Each plugin is fetched from the official repository at its pinned commit into a fresh temp dir, checked
// against its sha256 ("plugin changed upstream" otherwise), and removed at the end; its bytes are never attached or kept.
// - NET01 Table Formatter: repacked with the CLI's --menus, installed, its pinned command run from the note action menu with the
//   cursor in a table; through REST the table is aligned and its cells are unchanged.
// - NET02 Tagging: not written. WO-N0 found no runnable command on web (both commands are disabled there: their enabledCondition
//   `noteListHasNotes` is a desktop-only when-clause key); open question Q-A6 to the architect.
// - NET03 NEG Backup: refused for child_process in index.js; nothing written.
// - NET04 drift: the pins' version and publish hash equal master's manifests.json. Scheduled nightly only (`@plugin-drift`, needs
//   NOTESTEAD_PLUGIN_DRIFT=1 as well), so a plugin release never blocks a Joplin bump (R14).
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { requireUpstreamBundle } from '../support/bundle.ts';
import { ok } from '../support/dataApi.ts';
import { expect, test } from '../support/fixtures.ts';
import { openUnlockedWebApp, syncWebThenHeadless } from '../support/flows.ts';
import { JoplinWebApp, NoteScreen } from '../support/pages/joplinWebApp.ts';
import { attachPluginConsole, enablePluginSupport, installPluginFromFile, pluginRepositoryPrefixes } from '../support/plugins.ts';
import { cliRepack } from '../support/repackFlows.ts';
import { longSpecTimeoutMs } from '../support/timeouts.ts';
import { waitFor } from '../../support/poll.ts';
import { downloadPinned, driftOf, readPins } from '../../support/realPluginPins.ts';
import type { PluginPin } from '../../support/realPluginPins.ts';
import { syncHeadlessOnce } from '../../stack/stack.ts';

const upstreamMenuItem = 'Delete';
const pin = (id: string): PluginPin => {
	const p = readPins().plugins.find(x => x.id === id);
	if (!p) throw new Error(`no pin for ${id} in tests/fixtures/plugins/real-plugins.json`);
	return p;
};

// A Markdown table: its lines, whether they are aligned (same length, pipes in the same columns), and its cells without the
// separator row.
const tableLines = (body: string): string[] => body.split('\n').filter(l => l.trimStart().startsWith('|'));
const pipeColumns = (line: string): string => [...line].map((c, i) => (c === '|' ? String(i) : '')).filter(Boolean).join(',');
const aligned = (lines: string[]): boolean => lines.length >= 3 && new Set(lines.map(l => l.length)).size === 1 && new Set(lines.map(pipeColumns)).size === 1;
const cells = (lines: string[]): string[][] => lines.filter(l => !/^\s*\|[\s:|-]+\|\s*$/.test(l)).map(l => l.trim().slice(1, -1).split('|').map(c => c.trim()));

test.describe('M2-S12b real plugins (nightly)', () => {
	test.describe.configure({ timeout: longSpecTimeoutMs });
	let dir = '';

	test.beforeEach(() => {
		dir = mkdtempSync(join(tmpdir(), 'nst-real-plugins-'));
	});

	test.afterEach(async ({ webApp }, testInfo) => {
		rmSync(dir, { recursive: true, force: true });
		await attachPluginConsole(webApp, testInfo);
	});

	test('M2-AC32-NET01 Table Formatter (net.rmusin.joplin-table-formatter), repacked with --menus, runs its pinned menu command from the note action menu: through REST the table is aligned', { tag: '@network' }, async ({ stack, joplinServer, e2eeAccount, headlessService, dataApi, webApp, webNetwork }) => {
		await requireUpstreamBundle(stack, 'M2-S12b');
		for (const prefix of pluginRepositoryPrefixes) webNetwork.allow(prefix);
		const p = pin('net.rmusin.joplin-table-formatter');
		if (p.role !== 'run' || !p.command) throw new Error(`the pin of ${p.id} has no command to run`);
		const command = p.command;
		const input = await downloadPinned(p, dir);
		const out = join(dir, `${p.id}-web-repack.jpl`);

		await test.step('the CLI repacks it with --menus: exit 0, menusOffered', async () => {
			const r = cliRepack(input.path, out, ['--menus', '--json']);
			expect(r.status, r.stderr).toBe(0);
			expect((JSON.parse(r.stdout) as { menusOffered?: unknown }).menusOffered).toBe(true);
		});

		const folder = e2eeAccount.folder;
		const note1 = e2eeAccount.notes?.[0];
		if (!folder || !note1) throw new Error('the account has no seeded folder and note');
		const title = `Notestead table ${p.version} ${Date.now()}`;
		const body = ['Before the table', '', '| a | bb |', '|---|---|', '| ccc | d |', '', 'After the table'].join('\n');
		expect(aligned(tableLines(body)), 'positive control: the seeded table is not aligned').toBe(false);
		const parentId = String(ok(dataApi.get(`/notes/${note1.id}?fields=parent_id`), 'GET the seeded note').parent_id);
		const id = String(ok(dataApi.request('POST', '/notes', { title, body, parent_id: parentId }), 'POST /notes').id);
		await syncHeadlessOnce(stack, headlessService);

		const app = new JoplinWebApp(webApp.page);
		const note = new NoteScreen(webApp.page);
		await test.step('install it from file: no "Incompatible"', async () => {
			await openUnlockedWebApp(app, webApp.baseURL, joplinServer.proxiedUrl, e2eeAccount);
			const plugins = await enablePluginSupport(app);
			await installPluginFromFile(plugins, out);
			await expect(plugins.installedHeading(1)).toBeVisible();
			const chips = await plugins.chips('Table Formatter Plugin');
			for (const bad of ['Incompatible', 'Error', 'Disabled']) expect(chips, `the card shows no "${bad}" chip`).not.toContain(bad);
			await app.backToList();
		});

		await test.step(`"${command.label}" is in the note action menu exactly once (two menu items name it)`, async () => {
			await app.openFolder(folder);
			await app.openNote(title);
			await note.waitOpen();
			const names = await waitFor(`"${command.label}" in the note's action menu`, async () => {
				const n = await note.menuItemNames();
				return n.includes(command.label) ? n : undefined;
			}, { timeoutMs: 120_000, intervalMs: 2_000 });
			expect(names, 'positive control').toContain(upstreamMenuItem);
			expect(names.filter(x => x === command.label)).toHaveLength(1);
		});

		await test.step('run it with the cursor in the table; after one web and one headless sync, REST: the table is aligned, its cells and the text around it unchanged', async () => {
			await note.startEditing();
			const frame = await note.editorFrame();
			await frame.locator('.cm-line', { hasText: 'ccc' }).click();
			await note.menuAction(command.label);
			await app.backToList();
			await syncWebThenHeadless(app, webNetwork, stack, headlessService);
			const after = await waitFor('the table to be aligned in the note\'s body (REST)', async () => {
				const b = String(ok(dataApi.get(`/notes/${id}?fields=body`), 'GET the table note').body);
				return aligned(tableLines(b)) ? b : undefined;
			}, { timeoutMs: 60_000, intervalMs: 1_000 });
			expect(cells(tableLines(after))).toEqual(cells(tableLines(body)));
			expect(after.split('\n').filter(l => !l.trimStart().startsWith('|'))).toEqual(body.split('\n').filter(l => !l.trimStart().startsWith('|')));
		});
	});

	test('M2-AC32-NET03 NEG Backup (io.github.jackgruber.backup) is refused for child_process in index.js: exit 3, nothing written, no install', { tag: '@network' }, async () => {
		const p = pin('io.github.jackgruber.backup');
		if (p.role !== 'refused' || !p.module || !p.entry) throw new Error(`the pin of ${p.id} is not a refused pin with module and entry`);
		const input = await downloadPinned(p, dir);
		const out = join(dir, 'out.jpl');
		const plain = cliRepack(input.path, out, ['--menus']);
		expect(plain.status).toBe(3);
		expect(plain.stderr).toContain(p.module);
		expect(plain.stderr).toContain(p.entry);
		const json = cliRepack(input.path, out, ['--menus', '--json']);
		expect(json.status).toBe(3);
		const result = JSON.parse(json.stdout) as { status?: string; code?: string; module?: string; entry?: string };
		expect({ status: result.status, code: result.code, module: result.module, entry: result.entry }).toEqual({ status: 'refused', code: 'blocked', module: p.module, entry: p.entry });
		expect(existsSync(out), 'nothing is written at --out').toBe(false);
	});

	test('M2-AC32-NET04 drift: each pin\'s version and publish hash equal master\'s manifests.json (scheduled nightly only)', { tag: ['@network', '@plugin-drift'] }, async () => {
		const response = await fetch('https://raw.githubusercontent.com/joplin/plugins/master/manifests.json', { signal: AbortSignal.timeout(120_000), headers: { 'user-agent': 'notestead-tests' } });
		expect(response.ok, `manifests.json: HTTP ${response.status}`).toBe(true);
		const manifests = await response.json() as Record<string, { version?: string; _publish_hash?: string }>;
		expect(driftOf(readPins().plugins, manifests)).toEqual([]);
	});
});
