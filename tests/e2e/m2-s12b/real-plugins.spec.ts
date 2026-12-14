// M2-S12b / M2-AC32, real plugins (docs/test-plans/M2-S12b.md §M2-AC32; ADR-0011 R14). `@network`: nightly and on pin bumps
// (NOTESTEAD_NETWORK_TESTS=1). Each plugin is fetched from the official repository at its pinned commit into a fresh temp dir, checked
// against its sha256 ("plugin changed upstream" otherwise), and removed at the end; its bytes are never attached or kept.
// NET01 and NET02 share one flow (`originalThenRepack`, ADR-0011 R15.3): the original `.jpl` is installed first and is "Incompatible"
// with upstream's message, and the open note's action menu does not list the pinned label (negative control); then the repack (CLI,
// --menus) is installed over it, the app reloaded (R9), and the card shows no "Incompatible", "Error" or "Disabled".
// - NET01 Table Formatter: its pinned command run from the note action menu with the cursor in a table; through REST the table is
//   aligned and its cells are unchanged.
// - NET02 LLM Text Cleaner (R15, replaces Tagging): "Clean LLM Markdown" (an exact match: the second command's label starts with the
//   same words) run on a note seeded with `\(x^2\)`; the body is unchanged through REST before the click; after it, REST's body
//   contains `$x^2$` and no `\(` (substrings only: the pipeline also normalizes whitespace, bullets and typography).
// - NET03 NEG Backup: refused for child_process in index.js; nothing written.
// - NET04 drift: the pins' version and publish hash equal master's manifests.json. Scheduled nightly only (`@plugin-drift`, needs
//   NOTESTEAD_PLUGIN_DRIFT=1 as well), so a plugin release never blocks a Joplin bump (R14).
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { requireUpstreamBundle } from '../support/bundle.ts';
import { ok } from '../support/dataApi.ts';
import { expect, test } from '../support/fixtures.ts';
import { openUnlockedWebApp, syncWebThenHeadless } from '../support/flows.ts';
import { JoplinWebApp, NoteScreen, appStartTimeoutMs } from '../support/pages/joplinWebApp.ts';
import { attachPluginConsole, enablePluginSupport, installPluginFromFile, pluginRepositoryPrefixes, replacePluginFromFile } from '../support/plugins.ts';
import { cliRepack } from '../support/repackFlows.ts';
import { longSpecTimeoutMs } from '../support/timeouts.ts';
import { waitFor } from '../../support/poll.ts';
import { downloadPinned, driftOf, readPins, sha256Hex } from '../../support/realPluginPins.ts';
import type { PluginPin } from '../../support/realPluginPins.ts';
import { syncHeadlessOnce } from '../../stack/stack.ts';
import type { WebApp } from '../support/fixtures.ts';
import type { Account } from '../../stack/stack.ts';

const upstreamMenuItem = 'Delete';
const incompatibleText = 'This plugin doesn\'t support Joplin Mobile.';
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

// ADR-0011 R15.3, both run plugins: install the original (Incompatible with upstream's message; the open note's menu lists the
// upstream item but not `label`), then the repack over it (same id, so the count stays 1), reload, and the repack's card is clean.
// `cardName` is the manifest name; the repack's card is `<cardName> (web repack)`. Leaves the app on the note list.
const originalThenRepack = async (o: { webApp: WebApp; baseURL: string; syncUrl: string; account: Account; folder: string; noteTitle: string; original: string; repack: string; id: string; cardName: string; label: string }): Promise<{ app: JoplinWebApp; note: NoteScreen }> => {
	let app = new JoplinWebApp(o.webApp.page);
	let note = new NoteScreen(o.webApp.page);
	await test.step('NEG: the original installs from file and is "Incompatible", with upstream\'s message', async () => {
		await openUnlockedWebApp(app, o.baseURL, o.syncUrl, o.account);
		const plugins = await enablePluginSupport(app);
		await installPluginFromFile(plugins, o.original);
		await expect(plugins.installedHeading(1)).toBeVisible();
		expect(await plugins.chips(o.cardName)).toContain('Incompatible');
		expect(await plugins.incompatibleMessage(o.cardName)).toBe(incompatibleText);
		await app.backToList();
	});
	await test.step(`NEG: with the original installed, the note action menu does not list "${o.label}"`, async () => {
		await app.openFolder(o.folder);
		await app.openNote(o.noteTitle);
		await note.waitOpen();
		const names = await note.menuItemNames();
		expect(names, 'positive control').toContain(upstreamMenuItem);
		expect(names).not.toContain(o.label);
		await app.backToList();
	});
	await test.step('install the repack over it, reload (R9): one plugin, no "Incompatible", "Error" or "Disabled"', async () => {
		const plugins = await (await app.openConfiguration()).openSection('Plugins');
		await replacePluginFromFile(o.webApp, plugins, o.repack, o.id, sha256Hex(readFileSync(o.repack)), async () => {
			await new JoplinWebApp(o.webApp.page).sidebarButton().waitFor({ timeout: appStartTimeoutMs });
		});
		app = new JoplinWebApp(o.webApp.page);
		note = new NoteScreen(o.webApp.page);
		const after = await (await app.openConfiguration()).openSection('Plugins');
		await expect(after.installedHeading(1)).toBeVisible();
		const chips = await after.chips(`${o.cardName} (web repack)`);
		for (const bad of ['Incompatible', 'Error', 'Disabled']) expect(chips, `the card shows no "${bad}" chip`).not.toContain(bad);
		await app.backToList();
	});
	return { app, note };
};

// The command's label in the open note's action menu, exactly once (polled: it appears once the plugin has registered).
const listedOnce = async (note: NoteScreen, label: string): Promise<void> => {
	const names = await waitFor(`"${label}" in the note's action menu`, async () => {
		const n = await note.menuItemNames();
		return n.includes(label) ? n : undefined;
	}, { timeoutMs: 120_000, intervalMs: 2_000 });
	expect(names, 'positive control').toContain(upstreamMenuItem);
	expect(names.filter(x => x === label)).toHaveLength(1);
};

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

	test('M2-AC32-NET01 Table Formatter (net.rmusin.joplin-table-formatter): the original is Incompatible and lists no command; repacked with --menus, it runs its pinned menu command from the note action menu: through REST the table is aligned', { tag: '@network' }, async ({ stack, joplinServer, e2eeAccount, headlessService, dataApi, webApp, webNetwork }) => {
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

		const { app, note } = await originalThenRepack({ webApp, baseURL: webApp.baseURL, syncUrl: joplinServer.proxiedUrl, account: e2eeAccount, folder, noteTitle: title, original: input.path, repack: out, id: p.id, cardName: 'Table Formatter Plugin', label: command.label });

		await test.step(`"${command.label}" is in the note action menu exactly once (two menu items name it)`, async () => {
			await app.openFolder(folder);
			await app.openNote(title);
			await note.waitOpen();
			await listedOnce(note, command.label);
		});

		await test.step('run it with the cursor in the table; after one web and one headless sync, REST: the table is aligned, its cells and the text around it unchanged', async () => {
			await note.startEditing();
			const frame = await note.editorFrame();
			// At the pin the editor renders a Markdown table as upstream's table widget (editor/CodeMirror/extensions/rendering/
			// renderTables.ts), not as `.cm-line`s; focusing a cell moves the editor's selection into that cell (its `onfocus`), which
			// is the cursor Table Formatter reads. Found at VERIFY (2026-12-14): the `.cm-line` locator never matched.
			await frame.getByRole('cell', { name: 'ccc', exact: true }).click();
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

	test('M2-AC32-NET02 LLM Text Cleaner (io.github.nand0san.llm-text-cleaner): the original is Incompatible and lists no command; repacked with --menus, "Clean LLM Markdown" from the note action menu turns \\(x^2\\) into $x^2$ through REST', { tag: '@network' }, async ({ stack, joplinServer, e2eeAccount, headlessService, dataApi, webApp, webNetwork }) => {
		await requireUpstreamBundle(stack, 'M2-S12b');
		for (const prefix of pluginRepositoryPrefixes) webNetwork.allow(prefix);
		const p = pin('io.github.nand0san.llm-text-cleaner');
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
		const title = `Notestead LaTeX ${p.version} ${Date.now()}`;
		const body = ['Before the formula', '', 'Inline math \\(x^2\\) here.', '', 'After the formula'].join('\n');
		expect(body, 'positive control: the seeded body has the \\( delimiter').toContain('\\(x^2\\)');
		expect(body, 'positive control: the seeded body has no $x^2$').not.toContain('$x^2$');
		const parentId = String(ok(dataApi.get(`/notes/${note1.id}?fields=parent_id`), 'GET the seeded note').parent_id);
		const id = String(ok(dataApi.request('POST', '/notes', { title, body, parent_id: parentId }), 'POST /notes').id);
		const restBody = (): string => String(ok(dataApi.get(`/notes/${id}?fields=body`), 'GET the LaTeX note').body);
		await syncHeadlessOnce(stack, headlessService);

		const { app, note } = await originalThenRepack({ webApp, baseURL: webApp.baseURL, syncUrl: joplinServer.proxiedUrl, account: e2eeAccount, folder, noteTitle: title, original: input.path, repack: out, id: p.id, cardName: 'LLM Text Cleaner', label: command.label });

		await test.step(`"${command.label}" is in the note action menu exactly once (exact label; the second command's label starts with the same words)`, async () => {
			await app.openFolder(folder);
			await app.openNote(title);
			await note.waitOpen();
			await listedOnce(note, command.label);
			await app.backToList();
		});

		await test.step('NEG: before the click, after one web and one headless sync, REST: the body is unchanged', async () => {
			await syncWebThenHeadless(app, webNetwork, stack, headlessService);
			expect(restBody()).toBe(body);
		});

		await test.step('run it in the open note; after one web and one headless sync, REST: the body contains $x^2$ and no \\(', async () => {
			await app.openFolder(folder);
			await app.openNote(title);
			await note.waitOpen();
			await note.startEditing();
			await note.menuAction(command.label);
			await app.backToList();
			await syncWebThenHeadless(app, webNetwork, stack, headlessService);
			const after = await waitFor('$x^2$ in the note\'s body (REST)', async () => {
				const b = restBody();
				return b.includes('$x^2$') ? b : undefined;
			}, { timeoutMs: 60_000, intervalMs: 1_000 });
			expect(after).not.toContain('\\(');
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
