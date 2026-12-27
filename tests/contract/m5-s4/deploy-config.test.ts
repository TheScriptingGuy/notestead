// M5-AC8 / M5-AC13 / M5-AC16 / M5-AC19 on the engines' own reading of deploy/compose.yaml (docs/test-plans/M5-S4.md): `<engine>
// compose config` resolves the file with a harness .env (tests/contract/support/deployStack.ts), and QA's rules (tests/support/
// deployCompose.ts, config mode) hold on the result. Starts no container. podman rows run on the Pi and CI; docker rows on CI.
//   cf01  podman compose config (no profile): every rule; cloudflared is absent (the tunnel is opt-in).
//   cf02  podman compose --profile tunnel config: every rule including D5 (M5-AC13's "config inspection"): cloudflared pinned by
//         digest, on frontend only at CLOUDFLARED_ADDRESS inside FRONTEND_SUBNET, the token by file, web trusting it.
//   cf03  docker compose config, both renderings (M5-AC8: both engines read the file the same way).
//   (R-M5-S4 addendum) cf01–cf03 render four combinations each: the base alone, base+compose.e2ee.yaml, base+compose.mcp.yaml, and
//         all three; D2 expects e2ee_master_password and mcp_token mounted exactly when their overlay is in.
//   cf05  the collision row (ADR-0006 R-M5-S4 §1, alternative G): rendered with the harness's .env subnets and addresses (not the
//         defaults), web sits at WEB_BACKEND_ADDRESS / WEB_FRONTEND_ADDRESS, headless's JOPLIN_SERVER_URL is web's backend address, and
//         every rule holds; rendered with no address names at all, the shipped defaults hold every rule too.
//   cf04  the .env values reach the services: headless's TZ is the harness's Europe/Amsterdam (M5-AC19), web's image is the image
//         under test's NOTESTEAD_WEB_IMAGE (seam I1).
import { describe, expect, test } from '@jest/globals';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { deployFindings, envOf, gAddressNames } from '../../support/deployCompose.ts';
import { declaredWritable } from '../../support/m5s2.ts';
import { repoRoot } from '../support/podman.ts';
import { compose, prepareRun, renderConfig } from '../support/deployStack.ts';
import type { Engine, Overlay } from '../support/deployStack.ts';

type Obj = Record<string, unknown>;
const writable = { web: declaredWritable(readFileSync(join(repoRoot, 'deploy', 'web', 'Containerfile'), 'utf8')), headless: declaredWritable(readFileSync(join(repoRoot, 'packages', 'headless', 'Containerfile'), 'utf8')) };
const services = (d: Obj): Obj => (d.services ?? {}) as Obj;

describe('M5-S4 deploy/compose.yaml as the engines read it (contract, config only)', () => {
	// R-M5-S4 addendum: the base alone, each overlay with the base, and all three files together.
	const combos: Overlay[][] = [[], ['e2ee'], ['mcp'], ['e2ee', 'mcp']];
	const name = (o: Overlay[]): string => ['base', ...o].join('+');

	test.each(['podman', 'docker'] as Engine[])('cf01/cf03 %s compose config without a profile, for base, base+e2ee, base+mcp and all three: every rule, and no cloudflared', engine => {
		const out = combos.map(o => {
			const d = renderConfig(engine, `cfg-${engine}-${o.join('-') || 'base'}`, { overlays: o });
			return { files: name(o), findings: deployFindings(d, { mode: 'config', writable, tunnel: false, e2ee: o.includes('e2ee'), mcp: o.includes('mcp') }), cloudflared: 'cloudflared' in services(d) };
		});
		expect(out).toEqual(combos.map(o => ({ files: name(o), findings: [], cloudflared: false })));
	});

	test.each(['podman', 'docker'] as Engine[])('cf02/cf03 %s compose --profile tunnel config, for the same four combinations: every rule including the tunnel topology (M5-AC13)', engine => {
		const out = combos.map(o => ({ files: name(o), findings: deployFindings(renderConfig(engine, `cfgt-${engine}-${o.join('-') || 'base'}`, { tunnel: true, overlays: o }), { mode: 'config', writable, tunnel: true, e2ee: o.includes('e2ee'), mcp: o.includes('mcp') }) }));
		expect(out).toEqual(combos.map(o => ({ files: name(o), findings: [] })));
	});

	test('cf05 the collision row: an .env with other subnets and addresses renders a valid config with them; the defaults alone are valid', () => {
		const run = prepareRun('podman', 'cfg-g', {}, { images: false });
		const s = services(parse(compose('podman', ['-p', run.project, '--env-file', run.envFile, '-f', run.composeFile, '--profile', 'tunnel', 'config']).stdout) as Obj);
		const net = (svc: string, n: string): unknown => ((((s[svc] ?? {}) as Obj).networks ?? {}) as Record<string, Obj>)[n]?.ipv4_address;
		const defaults = renderConfig('podman', 'cfg-gdef', { tunnel: true, env: Object.fromEntries(gAddressNames.map(k => [k, ''])) });
		const rendered = renderConfig('podman', 'cfg-gall', { tunnel: true });
		expect({
			web: [net('web', 'backend'), net('web', 'frontend')],
			cloudflared: net('cloudflared', 'frontend'),
			headlessUrl: envOf((s.headless ?? {}) as Obj).JOPLIN_SERVER_URL,
			overridden: deployFindings(rendered, { mode: 'config', writable, tunnel: true }),
			defaults: deployFindings(defaults, { mode: 'config', writable, tunnel: true }),
		}).toEqual({
			web: [run.webBackendIp, run.webFrontendIp],
			cloudflared: run.cloudflaredIp,
			headlessUrl: `http://${run.webBackendIp}:8089/joplin-server`,
			overridden: [],
			defaults: [],
		});
	});

	test('cf04 the .env values reach the services: headless TZ, web image', () => {
		const images = { NOTESTEAD_WEB_IMAGE: 'localhost/nst-m5s4-web:probe', NOTESTEAD_HEADLESS_IMAGE: 'localhost/nst-m5s4-headless:probe' };
		const s = services(renderConfig('podman', 'cfg-env', { env: images }));
		expect({ tz: envOf((s.headless ?? {}) as Obj).TZ, web: ((s.web ?? {}) as Obj).image, headless: ((s.headless ?? {}) as Obj).image })
			.toEqual({ tz: 'Europe/Amsterdam', web: images.NOTESTEAD_WEB_IMAGE, headless: images.NOTESTEAD_HEADLESS_IMAGE });
	});
});
