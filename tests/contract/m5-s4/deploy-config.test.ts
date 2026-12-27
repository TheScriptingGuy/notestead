// M5-AC8 / M5-AC13 / M5-AC16 / M5-AC19 on the engines' own reading of deploy/compose.yaml (docs/test-plans/M5-S4.md): `<engine>
// compose config` resolves the file with a harness .env (tests/contract/support/deployStack.ts), and QA's rules (tests/support/
// deployCompose.ts, config mode) hold on the result. Starts no container. podman rows run on the Pi and CI; docker rows on CI.
//   cf01  podman compose config (no profile): every rule; cloudflared is absent (the tunnel is opt-in).
//   cf02  podman compose --profile tunnel config: every rule including D5 (M5-AC13's "config inspection"): cloudflared pinned by
//         digest, on frontend only at NOTESTEAD_CLOUDFLARED_IP inside NOTESTEAD_FRONTEND_SUBNET, the token by file, web trusting it.
//   cf03  docker compose config, both renderings (M5-AC8: both engines read the file the same way).
//   cf04  the .env values reach the services: headless's TZ is the harness's Europe/Amsterdam (M5-AC19), web's image is the image
//         under test's NOTESTEAD_WEB_IMAGE (seam I1).
import { describe, expect, test } from '@jest/globals';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { deployFindings, envOf } from '../../support/deployCompose.ts';
import { declaredWritable } from '../../support/m5s2.ts';
import { repoRoot } from '../support/podman.ts';
import { renderConfig } from '../support/deployStack.ts';
import type { Engine } from '../support/deployStack.ts';

type Obj = Record<string, unknown>;
const writable = { web: declaredWritable(readFileSync(join(repoRoot, 'deploy', 'web', 'Containerfile'), 'utf8')), headless: declaredWritable(readFileSync(join(repoRoot, 'packages', 'headless', 'Containerfile'), 'utf8')) };
const services = (d: Obj): Obj => (d.services ?? {}) as Obj;

describe('M5-S4 deploy/compose.yaml as the engines read it (contract, config only)', () => {
	test.each(['podman', 'docker'] as Engine[])('cf01/cf03 %s compose config without a profile: every rule, and no cloudflared', engine => {
		const d = renderConfig(engine, `cfg-${engine}`);
		expect({ findings: deployFindings(d, { mode: 'config', writable, tunnel: false }), cloudflared: 'cloudflared' in services(d) }).toEqual({ findings: [], cloudflared: false });
	});

	test.each(['podman', 'docker'] as Engine[])('cf02/cf03 %s compose --profile tunnel config: every rule including the tunnel topology (M5-AC13)', engine => {
		const d = renderConfig(engine, `cfgt-${engine}`, { tunnel: true });
		expect(deployFindings(d, { mode: 'config', writable, tunnel: true })).toEqual([]);
	});

	test('cf04 the .env values reach the services: headless TZ, web image', () => {
		const images = { NOTESTEAD_WEB_IMAGE: 'localhost/nst-m5s4-web:probe', NOTESTEAD_HEADLESS_IMAGE: 'localhost/nst-m5s4-headless:probe' };
		const s = services(renderConfig('podman', 'cfg-env', { env: images }));
		expect({ tz: envOf((s.headless ?? {}) as Obj).TZ, web: ((s.web ?? {}) as Obj).image, headless: ((s.headless ?? {}) as Obj).image })
			.toEqual({ tz: 'Europe/Amsterdam', web: images.NOTESTEAD_WEB_IMAGE, headless: images.NOTESTEAD_HEADLESS_IMAGE });
	});
});
