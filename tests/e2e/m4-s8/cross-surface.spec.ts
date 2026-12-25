// M4-S8 cross-surface E2E (docs/backlog/M4.md §M4-S8: M4-AC15, M4-AC16; docs/test-plans/M4-S8.md). ADR-0004 (the MCP tools, Decision 3;
// sync_now, R-S6; MCP_TIMEZONE, R-S3 §1), ADR-0003 (the headless supervisor), ADR-0007 (harness rules).
// The real stack: a throwaway joplin/server behind `web` (the real upstream bundle), a fresh E2EE account (the "other device" turned
// E2EE on and seeded a folder and one note), a fresh headless service for it with its MCP endpoint on (headlessMcp: mcp_token,
// MCP_TIMEZONE, WRITE_DEBOUNCE 3600: no cycle unless the test asks), and a fresh browser context (own OPFS) whose timezoneId is the
// same zone as MCP_TIMEZONE. MCP is real JSON-RPC over HTTP to the supervisor's /mcp (tests/e2e/support/mcp.ts).
// The zone is Pacific/Kiritimati (UTC+14, no DST, plan D4): no CI runner or dev machine is in it, so a due date read in the runner's zone,
// in UTC or in the user's Europe/Amsterdam names another day and hour and fails the wall-clock rows.
//   M4-AC15-E01  MCP → web: create_notebook X, create_todo "Test <uuid>" due tomorrow (in the zone) 09:00 in X with tag Y; REST (data) has
//                is_todo 1, todo_due = the epoch of that wall clock in the zone (computed by the harness), parent_id X, tag Y; the server
//                does NOT hold the to-do yet (control: WRITE_DEBOUNCE 3600, so the next upload is sync_now's); sync_now → done/ok; the
//                server holds the to-do, X and Y, encrypted; one web sync; the web UI shows the to-do in X (unchecked to-do), under tag
//                Y, and its alarm dialog shows tomorrow 09:00 (datetime-local value, and the page reads it back as the same epoch);
//                the web app's own database holds the title.
//   M4-AC16-E01  web → MCP: the seeded note's body replaced in the web UI (typed like a user), one web sync; the server copy changed;
//                NEG (M4-AC16-N01): before sync_now, read_note (and REST) still return the old body, and no cycle ran since the
//                baseline; sync_now → done/ok, a later cycle; read_note returns the new body (REST too), same title, no conflict copy.
// Needs the real upstream bundle in the web image: NOTESTEAD_WEB_ARTIFACT=<CI artifact dir> (or NOTESTEAD_WEB_IMAGE).
import { randomUUID } from 'node:crypto';
import { requireUpstreamBundle } from '../support/bundle.ts';
import { notesTitled, ok, pick, restGet } from '../support/dataApi.ts';
import { datetimeLocalValue, partsIn } from '../support/dueDate.ts';
import { expect, test } from '../support/fixtures.ts';
import type { DataApi } from '../support/fixtures.ts';
import { openUnlockedWebApp, syncWebOnce } from '../support/flows.ts';
import { expectStoredLocally } from '../support/localProfile.ts';
import { createdId, cycleOf, expectMcpOk, mcpJson, mcpText, syncNowDone } from '../support/mcp.ts';
import type { McpClient } from '../support/mcp.ts';
import { JoplinWebApp, NoteScreen } from '../support/pages/joplinWebApp.ts';
import { noteTagTitles } from '../support/restQueries.ts';
import { longSpecTimeoutMs } from '../support/timeouts.ts';
import { dateIn, zonedEpoch } from '../../support/m4s3TodoTools.ts';
import { containerLog, serverItemContent, serverItemNames } from '../../stack/stack.ts';

const zone = 'Pacific/Kiritimati';
const neededTools = ['create_notebook', 'create_todo', 'read_note', 'sync_now', 'sync_status'];

// Preconditions shared by both rows: the supervisor took MCP_TIMEZONE, and its tools/list serves what the rows call (the passthrough
// serves upstream's tools once it captured upstream's list, so this polls; every 3 s, under the default 60 calls a minute).
const mcpReady = async (container: string, logOf: (c: string) => string, mcp: McpClient): Promise<void> => {
	expect(logOf(container), 'the supervisor read the zone from MCP_TIMEZONE').toContain(`timezone: ${zone} (MCP_TIMEZONE)`);
	await expect.poll(() => {
		const names = (mcp.call('tools/list').result?.tools ?? []).map(t => t.name);
		return neededTools.filter(n => !names.includes(n));
	}, { message: 'tools/list serves every tool the row calls', timeout: 3 * 60_000, intervals: [3_000] }).toEqual([]);
};

// A Data API read that may meet a cycle (the Data API is down while one runs): polled until it answers.
const pollGet = async (dataApi: DataApi, path: string, what: string): Promise<Record<string, unknown>> => {
	await expect.poll(() => {
		const r = dataApi.get(path);
		return r.status ?? r.error;
	}, { message: `${what}: the Data API answers`, timeout: 2 * 60_000, intervals: [1_000] }).toBe(200);
	return ok(dataApi.get(path), what);
};

test.describe('M4-S8 cross-surface: MCP and the web app through one Joplin Server', () => {
	test.describe.configure({ timeout: longSpecTimeoutMs });
	test.use({ webTimezone: zone, headlessMcp: { timezone: zone } });

	test('M4-AC15-E01 a to-do created through MCP (due tomorrow 09:00 in notebook X with tag Y), then sync_now, shows in the web UI in X, under Y, with that due date after a web sync', async ({ stack, joplinServer, e2eeAccount, headlessService, dataApi, mcpClient, webApp, webNetwork }) => {
		await requireUpstreamBundle(stack, 'M4-S8');
		const mcp = mcpClient;
		const app = new JoplinWebApp(webApp.page);
		const note = new NoteScreen(webApp.page);
		const uuid = randomUUID();
		const title = `Test ${uuid}`;
		const X = `M4-S8 X ${uuid.slice(0, 8)}`;
		// Joplin stores tag titles in lower case; Y is lower case so the UI, REST and MCP all name it the same.
		const Y = `m4s8 y ${uuid.slice(0, 8)}`;
		const tomorrow = dateIn(zone, 1);
		const wanted = `${tomorrow.iso}T09:00`;
		const due = zonedEpoch(tomorrow.y, tomorrow.mo, tomorrow.d, 9, 0, zone);
		let folderId = '';
		let todoId = '';
		let tagId = '';

		await test.step('0. preconditions: MCP up in the zone; the page in the same zone; the zone differs from the runner\'s', async () => {
			await mcpReady(headlessService.container, c => containerLog(stack, c), mcp);
			// Sensitivity (plan D4): the wall clock the row asserts is not what the runner's own zone, UTC or Europe/Amsterdam would show.
			for (const other of [Intl.DateTimeFormat().resolvedOptions().timeZone, 'UTC', 'Europe/Amsterdam']) {
				expect(datetimeLocalValue(partsIn(due, other)), `the due instant reads differently in ${other}, so a zone mistake fails this row`).not.toBe(wanted);
			}
			expect(datetimeLocalValue(partsIn(due, zone)), 'the harness\'s own epoch is 09:00 tomorrow in the zone').toBe(wanted);
			await openUnlockedWebApp(app, webApp.baseURL, joplinServer.proxiedUrl, e2eeAccount);
			expect(await webApp.page.evaluate(() => Intl.DateTimeFormat().resolvedOptions().timeZone), 'the page\'s time zone').toBe(zone);
		});

		await test.step('1. MCP: create_notebook X, then create_todo "Test <uuid>" due tomorrow 09:00 in X with tag Y', async () => {
			folderId = createdId(mcp.tool('create_notebook', { title: X }), 'create_notebook X');
			const created = mcp.tool('create_todo', { title, notebook_id: folderId, due: wanted, tags: [Y] });
			todoId = createdId(created, 'create_todo');
			expect(mcpText(created), 'a future due date carries no past-due warning').not.toContain('warning: due date is in the past');
		});

		await test.step('2. data level (REST, MCP): the to-do as created; the server does not hold it yet', async () => {
			expect(pick(await pollGet(dataApi, `/notes/${todoId}?fields=id,title,is_todo,todo_due,todo_completed,parent_id`, 'GET the to-do'), ['id', 'title', 'is_todo', 'todo_due', 'todo_completed', 'parent_id']))
				.toEqual({ id: todoId, title, is_todo: 1, todo_due: due, todo_completed: 0, parent_id: folderId });
			expect(noteTagTitles(restGet(dataApi), todoId), 'the to-do carries tag Y only').toEqual([Y]);
			const tags = (ok(dataApi.get(`/notes/${todoId}/tags?fields=id,title`), 'GET the to-do\'s tags').items ?? []) as { id: string; title: string }[];
			tagId = String(tags.find(t => t.title === Y)?.id ?? '');
			expect(tagId).toMatch(/^[0-9a-f]{32}$/);
			const read = mcpJson(expectMcpOk(mcp.tool('read_note', { id: todoId }), 'read_note'));
			expect(pick(read, ['id', 'title', 'notebook_id', 'notebook_title', 'tags', 'is_todo', 'todo_completed'])).toEqual({ id: todoId, title, notebook_id: folderId, notebook_title: X, tags: [Y], is_todo: true, todo_completed: false });
			// Control for step 3: WRITE_DEBOUNCE is 3600 s and no cycle runs by itself, so the upload is sync_now's.
			expect(await serverItemNames(stack, e2eeAccount), 'the server does not hold the to-do before sync_now').not.toContain(`${todoId}.md`);
		});

		await test.step('3. sync_now: done, ok; the server holds the to-do, X and Y, end-to-end encrypted', async () => {
			const s = await syncNowDone(mcp);
			test.info().annotations.push({ type: 'sync_now', description: `cycle ${s.cycle}, ${s.state}, ${s.ms} ms` });
			const names = await serverItemNames(stack, e2eeAccount);
			expect([todoId, folderId, tagId].filter(id => !names.includes(`${id}.md`)), 'every new item is on the server').toEqual([]);
			const content = await serverItemContent(stack, e2eeAccount, `${todoId}.md`);
			expect(content.status).toBe(200);
			expect(content.text, 'the server copy is encrypted').toMatch(/^encryption_applied: 1$/m);
			expect(content.text.includes(uuid), 'the server copy carries no clear text of the to-do').toBe(false);
		});

		await test.step('4. one web sync', async () => {
			const web = await syncWebOnce(app, webNetwork);
			test.info().annotations.push({ type: 'web-sync', description: `${web.durationMs} ms, ${web.presses} press(es)` });
		});

		await test.step('5. the web UI: the to-do is in notebook X, an open to-do', async () => {
			await app.openFolder(X);
			await expect.poll(() => app.noteInList(title).isVisible(), { message: 'the to-do is in X\'s note list', timeout: 2 * 60_000, intervals: [1_000] }).toBe(true);
			await expect(app.todoCheckbox(title), 'it is a to-do, not done').toHaveAttribute('aria-checked', 'false');
			await expectStoredLocally(webApp, title, 'the to-do\'s title');
		});

		await test.step('6. the web UI: the to-do is under tag Y', async () => {
			const tags = await app.openTagsScreen();
			await tags.openTagNotes(Y);
			await expect(app.noteInList(title), 'the to-do is in tag Y\'s note list').toBeVisible({ timeout: 60_000 });
		});

		await test.step('7. the web UI: the alarm dialog shows tomorrow 09:00 in the zone', async () => {
			await app.openNote(title);
			await note.waitOpen();
			await expect(note.titleField()).toHaveValue(title);
			const alarm = await note.openAlarm();
			// Upstream fills the datetime-local input with the note's todo_due in the page's zone (SelectDateTimeDialog: YYYY-MM-DDTHH:mm:ss);
			// Chromium drops zero seconds from the value.
			const value = await alarm.input().inputValue();
			expect(value.replace(/^(\d{4}-\d\d-\d\dT\d\d:\d\d)(:00(\.000)?)?$/, '$1'), `the alarm dialog's date and time (value "${value}")`).toBe(wanted);
			expect(await webApp.page.evaluate(v => new Date(v).getTime(), value), 'the page reads the shown wall clock as the due epoch').toBe(due);
			await alarm.cancel();
			await app.backToList();
		});

		await test.step('8. data level after: nothing the web app did changed the to-do', async () => {
			expect(pick(await pollGet(dataApi, `/notes/${todoId}?fields=id,is_todo,todo_due,parent_id`, 'GET the to-do again'), ['id', 'is_todo', 'todo_due', 'parent_id'])).toEqual({ id: todoId, is_todo: 1, todo_due: due, parent_id: folderId });
			expect(notesTitled(dataApi, title).map(n => n.id), 'exactly one note with this title (no conflict copy)').toEqual([todoId]);
		});
	});

	test('M4-AC16-E01 a note body edited in the web UI and synced reaches MCP read_note after sync_now, and (NEG M4-AC16-N01) not before', async ({ stack, joplinServer, e2eeAccount, headlessService, dataApi, mcpClient, webApp, webNetwork }) => {
		await requireUpstreamBundle(stack, 'M4-S8');
		const mcp = mcpClient;
		const app = new JoplinWebApp(webApp.page);
		const note = new NoteScreen(webApp.page);
		const seeded = e2eeAccount.notes?.[0];
		if (!seeded) throw new Error('the account has no seeded note');
		const uuid = randomUUID();
		const newBody = `M4-S8 web edit ${uuid}`;
		let c0 = 0;
		let beforeEdit = '';

		await test.step('0. baseline: MCP up; read_note and REST return the seeded body; the cycle counter', async () => {
			await mcpReady(headlessService.container, c => containerLog(stack, c), mcp);
			expect(pick(await pollGet(dataApi, `/notes/${seeded.id}?fields=id,title,body`, 'GET the seeded note'), ['id', 'title', 'body'])).toEqual({ id: seeded.id, title: seeded.title, body: seeded.body });
			expect(pick(mcpJson(expectMcpOk(mcp.tool('read_note', { id: seeded.id }), 'read_note (baseline)')), ['id', 'title', 'body'])).toEqual({ id: seeded.id, title: seeded.title, body: seeded.body });
			c0 = cycleOf(mcp);
		});

		await test.step('1. the web app, unlocked; the server copy before the edit', async () => {
			await openUnlockedWebApp(app, webApp.baseURL, joplinServer.proxiedUrl, e2eeAccount);
			const content = await serverItemContent(stack, e2eeAccount, `${seeded.id}.md`);
			expect(content.status).toBe(200);
			beforeEdit = content.text;
		});

		await test.step('2. replace the body in the web UI, typed like a user', async () => {
			await app.openNote(seeded.title);
			await note.waitOpen();
			await note.typeBody(newBody, { replace: true });
			await app.backToList();
			await expectStoredLocally(webApp, newBody, 'the edited body');
		});

		await test.step('3. one web sync: the server copy changed, still encrypted', async () => {
			const web = await syncWebOnce(app, webNetwork);
			test.info().annotations.push({ type: 'web-sync', description: `${web.durationMs} ms, ${web.presses} press(es)` });
			await expect.poll(async () => (await serverItemContent(stack, e2eeAccount, `${seeded.id}.md`)).text !== beforeEdit, { message: 'the server holds a new version of the note', timeout: 60_000, intervals: [1_000] }).toBe(true);
			const after = await serverItemContent(stack, e2eeAccount, `${seeded.id}.md`);
			expect(after.text, 'the server copy is encrypted').toMatch(/^encryption_applied: 1$/m);
			expect(after.text.includes(uuid), 'the server copy carries no clear text of the edit').toBe(false);
		});

		await test.step('4. NEG (M4-AC16-N01): before sync_now, read_note and REST return the old body, and no cycle ran', async () => {
			expect(pick(mcpJson(expectMcpOk(mcp.tool('read_note', { id: seeded.id }), 'read_note (before sync_now)')), ['id', 'title', 'body'])).toEqual({ id: seeded.id, title: seeded.title, body: seeded.body });
			expect(pick(ok(dataApi.get(`/notes/${seeded.id}?fields=id,body`), 'GET the note before sync_now'), ['id', 'body'])).toEqual({ id: seeded.id, body: seeded.body });
			expect(cycleOf(mcp), 'no headless cycle since the baseline').toBe(c0);
		});

		await test.step('5. sync_now: done, ok, a later cycle', async () => {
			const s = await syncNowDone(mcp);
			test.info().annotations.push({ type: 'sync_now', description: `cycle ${s.cycle}, ${s.state}, ${s.ms} ms` });
			expect(s.cycle, 'sync_now ran a cycle after the baseline').toBeGreaterThan(c0);
		});

		await test.step('6. read_note returns the new body; REST too; the same title and no conflict copy', async () => {
			expect(pick(mcpJson(expectMcpOk(mcp.tool('read_note', { id: seeded.id }), 'read_note (after sync_now)')), ['id', 'title', 'body'])).toEqual({ id: seeded.id, title: seeded.title, body: newBody });
			expect(pick(await pollGet(dataApi, `/notes/${seeded.id}?fields=id,title,body,is_conflict`, 'GET the note after sync_now'), ['id', 'title', 'body', 'is_conflict'])).toEqual({ id: seeded.id, title: seeded.title, body: newBody, is_conflict: 0 });
			expect(notesTitled(dataApi, seeded.title).map(n => n.id), 'exactly one note with this title (no conflict copy)').toEqual([seeded.id]);
		});
	});
});
