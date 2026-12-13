// M2-S12a / M2-AC23-E01 (docs/test-plans/M2-S12a.md F1, R1, R3): the real web gate, every run. The web app at the pin reports
// `web.appVersion` (upstream/joplin-version.json), not the tag: a ["desktop", "mobile"] plugin needing exactly that version runs
// (positive control: its start-up marker note reaches REST), and one needing the next patch version is "Incompatible" with
// upstream's message and never runs. This is the authority the library's `needs-joplin` refusal follows (M2-AC23-N02).
import { randomBytes } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { requireUpstreamBundle } from '../support/bundle.ts';
import { notesTitled } from '../support/dataApi.ts';
import { expect, test } from '../support/fixtures.ts';
import { openUnlockedWebApp, syncWebThenHeadless } from '../support/flows.ts';
import { JoplinWebApp } from '../support/pages/joplinWebApp.ts';
import { attachPluginConsole, enablePluginSupport, installPluginFromFile, pluginRepositoryPrefixes } from '../support/plugins.ts';
import { clearSiteDataResponses, recordRequests } from '../support/repackFlows.ts';
import { longSpecTimeoutMs } from '../support/timeouts.ts';
import { findRepoRoot } from '../../support/repoRoot.ts';
import { ustar } from '../../support/ustar.ts';

const pinnedAppVersion = (): string => {
	const pin = JSON.parse(readFileSync(join(findRepoRoot(), 'upstream', 'joplin-version.json'), 'utf8')) as { web?: { appVersion?: unknown } };
	const v = pin.web?.appVersion;
	if (typeof v !== 'string' || !/^\d+\.\d+\.\d+$/.test(v)) throw new Error('upstream/joplin-version.json has no web.appVersion (docs/test-plans/M2-S12a.md R1)');
	return v;
};

const nextPatch = (v: string): string => {
	const [major, minor, patch] = v.split('.').map(Number);
	return `${major}.${minor}.${patch + 1}`;
};

// The M2-S4 probe source (tests/fixtures/plugins/probe/): on start it creates one note titled with its marker.
const buildGateProbe = (dir: string, kind: 'at' | 'above', appMinVersion: string, run: string): { path: string; name: string; marker: string } => {
	const source = join(findRepoRoot(), 'tests', 'fixtures', 'plugins', 'probe');
	const base = JSON.parse(readFileSync(join(source, 'manifest.base.json'), 'utf8')) as Record<string, unknown>;
	const id = `org.notestead.test.gate-${kind}`;
	const name = `Notestead gate probe ${kind}`;
	const marker = `nst-gate-probe-${kind}-${run}`;
	const manifest = { ...base, id, name, app_min_version: appMinVersion, platforms: ['desktop', 'mobile'] };
	const template = readFileSync(join(source, 'index.js'), 'utf8');
	const placeholder = '\'__NST_MARKER__\'';
	if (!template.includes(placeholder)) throw new Error('the probe index.js has no marker placeholder');
	const path = join(dir, `${id}.jpl`);
	writeFileSync(path, ustar([
		{ name: 'manifest.json', data: Buffer.from(`${JSON.stringify(manifest, null, '\t')}\n`, 'utf8') },
		{ name: 'index.js', data: Buffer.from(template.replace(placeholder, JSON.stringify(marker)), 'utf8') },
	]));
	return { path, name, marker };
};

test.describe('M2-S12a the real web gate', () => {
	test.describe.configure({ timeout: longSpecTimeoutMs });

	test.afterEach(async ({ webApp }, testInfo) => {
		await attachPluginConsole(webApp, testInfo);
	});

	test('M2-AC23-E01 a plugin needing web.appVersion runs; one needing the next patch is "Incompatible" with upstream\'s message and never runs', async ({ stack, joplinServer, e2eeAccount, headlessService, dataApi, webApp, webNetwork }) => {
		await requireUpstreamBundle(stack, 'M2-S12a');
		for (const prefix of pluginRepositoryPrefixes) webNetwork.allow(prefix);
		const v = pinnedAppVersion();
		const above = nextPatch(v);
		const log = recordRequests(webApp.context);
		const dir = mkdtempSync(join(tmpdir(), 'nst-gate-'));
		try {
			const run = randomBytes(4).toString('hex');
			const at = buildGateProbe(dir, 'at', v, run);
			const over = buildGateProbe(dir, 'above', above, run);
			const app = new JoplinWebApp(webApp.page);
			const count = (marker: string): number => notesTitled(dataApi, marker, { includeDeleted: true }).length;

			await openUnlockedWebApp(app, webApp.baseURL, joplinServer.proxiedUrl, e2eeAccount);
			const plugins = await enablePluginSupport(app);
			await installPluginFromFile(plugins, at.path);
			await installPluginFromFile(plugins, over.path);

			await test.step(`the probe needing ${v} has no "Incompatible" chip; the one needing ${above} has it, with upstream's message`, async () => {
				expect(await plugins.chips(at.name)).not.toContain('Incompatible');
				expect(await plugins.chips(over.name)).toContain('Incompatible');
				expect(await plugins.incompatibleMessage(over.name)).toBe(`Please upgrade Joplin to version ${above} or later to use this plugin.`);
			});
			await app.backToList();

			await test.step('after up to three cycles the first probe\'s marker is in REST (positive control); the second\'s never is', async () => {
				let n = count(at.marker);
				for (let i = 1; i <= 3 && n === 0; i++) {
					const { webMs, headlessMs } = await syncWebThenHeadless(app, webNetwork, stack, headlessService);
					test.info().annotations.push({ type: 'cycle', description: `${i}: web ${webMs} ms, headless ${headlessMs} ms` });
					n = count(at.marker);
				}
				expect(n, `the probe needing ${v} ran`).toBe(1);
				expect(count(over.marker), `the probe needing ${above} never ran`).toBe(0);
			});
			expect(await clearSiteDataResponses(log), 'no response with Clear-Site-Data').toEqual([]);
		} finally {
			log.stop();
			rmSync(dir, { recursive: true, force: true });
		}
	});
});
