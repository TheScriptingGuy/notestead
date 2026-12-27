// M5-S4 static floor for deploy/README.md (docs/test-plans/M5-S4.md; M5.md M5-AC8 C-M1, AC9, AC14, AC15, AC16). The checker is
// tests/support/deployReadme.ts. Fixture rule: the base README passes; each NEG removes ONE fact and fails with exactly its rule.
//   rd00  the base passes.
//   rd-n1 NEG (backlog AC15) the L23 version line removed: R8, naming the affected versions.
//   rd-n2 C-M2's plaintext warning removed: R3.   rd-n3 L17 after the steps in "Publish MCP through the tunnel": R10.
//   rd-n4 the TRUSTED_PROXIES sentence removed (C-M1): R9.   rd-n5 the 125 s timeout removed: R1.
//   rd-n6 "clear site data" removed: R4.   rd-n7 the autoheal advice removed: R11.   rd-n8 the one-tab clicks removed: R7.
//   rd-n9 the direct-address rule removed: R2.   rd-n10 the first-login link and text removed: R6.
//   R-M5-S4 (ADR-0006, alternative G and Q4):
//   rd-n11 NEG the pre-G L23 text ("does not cover the names `web` and `cloudflared`"): R8.
//   rd-n12 the "only JOPLIN_SERVER_URL" sentence removed: R8.   rd-n13 the fixed web addresses not named in L23: R8.
//   rd-n14 no Service Auth policy: R10.   rd-n15 no service token: R10.   rd-n16 no claude.ai/O4 line: R10.
//   rd-n17 no public-hostname service http://<WEB_FRONTEND_ADDRESS>:8080: R1.
//   R-M5-S4 addendum and addendum 2: rd-n18 the first up command without compose.e2ee.yaml (R12); rd-n19 no "accounts without
//   E2EE drop the overlay" (R12); rd-n20 no fake-IP DNS note (R13); rd-n21 no geolocation sentence (R14); rd-n22 the MCP section
//   without compose.mcp.yaml (R10).
//   rd-real deploy/README.md passes every rule. RED: the file doesn't exist.
import { describe, expect, test } from '@jest/globals';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { readmeFindings } from '../../support/deployReadme.ts';
import { findRepoRoot } from '../../support/repoRoot.ts';

const root = findRepoRoot();

const l17 = 'Cloudflare terminates TLS for the tunnel, so it can see the web login (your Joplin Server password), session ids, the MCP bearer token and the decrypted notes that MCP returns.';
const versionLine = '- Affected: podman 4.x with aardvark-dns 1.4.0 (the distribution podman of Ubuntu 24.04 and Debian 12).';

const base = [
	'# Deploying Notestead for Joplin (unofficial)',
	'Set `JOPLIN_SERVER_URL` to a direct address of your server, not a Cloudflare-proxied hostname.',
	'Every front proxy in front of `web` (cloudflared, a reverse proxy) must be listed in `TRUSTED_PROXIES`.',
	'## Start',
	'`podman compose -f compose.yaml -f compose.e2ee.yaml up -d` starts the stack for an E2EE account.',
	'Accounts without E2EE drop compose.e2ee.yaml; we recommend turning E2EE on.',
	'Some proxy or VPN tools use 198.18.0.0/15 for fake-IP DNS (Clash, sing-box, Surge): if you run one, override BACKEND_SUBNET and FRONTEND_SUBNET.',
	'## Privacy',
	'Neither the web app nor the headless service saves geolocation with notes.',
	'## TLS',
	'### Cloudflare Tunnel (default)',
	'Start with `podman compose --profile tunnel up -d`. Zone checklist: Rocket Loader off, Bot Fight Mode off.',
	'Set the public hostname\'s service to `http://<WEB_FRONTEND_ADDRESS>:8080`.',
	'Request bodies are capped at 100 MB (Free/Pro), so attachments up to about 74 MB sync with E2EE (L16).',
	`${l17} (L17)`,
	'### Your existing reverse proxy',
	'Raise the request body size, send the client-IP header named in `CLIENT_IP_HEADER`, and use a timeout of at least 125 s.',
	'### Caddy ACME (option)',
	'Caddy can get a certificate itself.',
	'## Backup and restore',
	'Back up the `headless-data` volume and restore it the same way.',
	'Warning: the volume and its profile snapshots (`/data/snapshots/`) hold the sync password and the E2EE master password in plaintext. Store a backup encrypted or with owner-only access.',
	'## Rollback runbook',
	'Roll the images back by digest, restore the profile snapshot, then in the browser clear site data and re-sync.',
	'## First login',
	'See [First login](web/README.md#first-login).',
	'## One tab at a time',
	'In the new tab click "close all other Joplin web client tabs", then "refresh". Text typed just before the switch can be lost.',
	'## Healthcheck: what unhealthy means',
	'After startup `unhealthy` means `degraded` (with its reason), `stalled` or `stopping`. A down Joplin Server is not unhealthy; see `/status`.',
	'Do not restart on unhealthy: no podman `--health-on-failure=restart`, no quadlet `HealthOnFailure=`, no docker autoheal.',
	'## Publish MCP through the tunnel',
	`${l17}`,
	'1. Set `MCP_PUBLIC=true`. 2. Create a Cloudflare Access application on `<host>/mcp` with a Service Auth policy, and a service token for Claude Code or Claude Desktop. 3. Set `access.required` on the `/mcp` ingress. 4. Add the tunnel hostname to `MCP_ALLOWED_ORIGINS` where needed.',
	'claude.ai connectors: pending, see O4; not yet supported through the tunnel.',
	'Add compose.mcp.yaml to your command.',
	'## Known limitations',
	'### L23: name lookups on podman 4 (aardvark-dns)',
	versionLine,
	'- Recommended: podman ≥ 5.4 with aardvark-dns ≥ 1.14, or Docker.',
	'- Workaround: the compose file gives `web` fixed addresses (`WEB_BACKEND_ADDRESS`, `WEB_FRONTEND_ADDRESS`), so `headless` and the tunnel route need no lookup.',
	'- On podman 4.x only `JOPLIN_SERVER_URL` still needs an IP address.',
	'',
].join('\n');

const tags = (f: string[]): string[] => [...new Set(f.map(x => x.slice(0, x.indexOf(':'))))].sort();
const negs: [string, (t: string) => string, string, RegExp][] = [
	['rd-n1 NEG the L23 version line removed', t => t.replace(`${versionLine}\n`, ''), 'R8', /affected versions/],
	['rd-n2 the plaintext warning removed', t => t.replace(/^Warning: .*\n/m, ''), 'R3', /plaintext/],
	['rd-n3 L17 after the steps', t => t.replace(`## Publish MCP through the tunnel\n${l17}\n1.`, '## Publish MCP through the tunnel\n1.').replace('MCP_ALLOWED_ORIGINS` where needed.\n', `MCP_ALLOWED_ORIGINS\` where needed.\n${l17}\n`), 'R10', /before the steps/],
	['rd-n4 the TRUSTED_PROXIES sentence removed', t => t.replace(/^Every front proxy .*\n/m, ''), 'R9', /TRUSTED_PROXIES/],
	['rd-n5 the 125 s timeout removed', t => t.replace(', and use a timeout of at least 125 s', ''), 'R1', /125/],
	['rd-n6 "clear site data" removed', t => t.replace(', then in the browser clear site data and re-sync', ', then re-sync'), 'R4', /clear site data/],
	['rd-n7 the autoheal advice removed', t => t.replace(', no docker autoheal', ''), 'R11', /autoheal/],
	['rd-n8 the one-tab clicks removed', t => t.replace('In the new tab click "close all other Joplin web client tabs", then "refresh". ', ''), 'R7', /close all other/],
	['rd-n9 the direct-address rule removed', t => t.replace(/^Set `JOPLIN_SERVER_URL` .*\n/m, ''), 'R2', /direct address/],
	['rd-n10 the first-login link removed', t => t.replace('See [First login](web/README.md#first-login).', 'See the web guide.'), 'R6', /first-login/],
	['rd-n11 NEG the pre-G L23 text', t => t.replace('- On podman 4.x only', '- It does not cover the names `web` (for headless) and `cloudflared`.\n- On podman 4.x only'), 'R8', /pre-G/],
	['rd-n12 the "only JOPLIN_SERVER_URL" sentence removed', t => t.replace('- On podman 4.x only `JOPLIN_SERVER_URL` still needs an IP address.', '- On podman 4.x use an IP address in `JOPLIN_SERVER_URL`.'), 'R8', /only JOPLIN_SERVER_URL/],
	['rd-n13 the fixed web addresses not named in L23', t => t.replace(' (`WEB_BACKEND_ADDRESS`, `WEB_FRONTEND_ADDRESS`)', ''), 'R8', /WEB_BACKEND_ADDRESS/],
	['rd-n14 no Service Auth policy', t => t.replace(' with a Service Auth policy,', ','), 'R10', /Service Auth/],
	['rd-n15 no service token', t => t.replace(' and a service token for Claude Code or Claude Desktop', ' for Claude Code or Claude Desktop'), 'R10', /service token/],
	['rd-n16 no claude.ai/O4 line', t => t.replace(/^claude\.ai connectors: .*\n/m, ''), 'R10', /O4/],
	['rd-n18 the first up command without the e2ee overlay', t => t.replace('`podman compose -f compose.yaml -f compose.e2ee.yaml up -d`', '`podman compose -f compose.yaml up -d`'), 'R12', /first/],
	['rd-n19 no "drop the overlay" sentence', t => t.replace('Accounts without E2EE drop compose.e2ee.yaml; we', 'We'), 'R12', /drop/],
	['rd-n20 no fake-IP DNS note', t => t.replace(/^Some proxy or VPN tools .*\n/m, ''), 'R13', /fake-IP/],
	['rd-n21 no geolocation sentence', t => t.replace(/^Neither the web app .*\n/m, ''), 'R14', /geolocation/],
	['rd-n22 the MCP section without compose.mcp.yaml', t => t.replace(/^Add compose\.mcp\.yaml to your command\.\n/m, ''), 'R10', /compose\.mcp\.yaml/],
	['rd-n17 no public-hostname service address', t => t.replace(/^Set the public hostname's service .*\n/m, ''), 'R1', /WEB_FRONTEND_ADDRESS/],
];

describe('M5-S4 deploy/README.md: the static floor (unit)', () => {
	test('rd00 the base README passes every rule', () => {
		expect(readmeFindings(base)).toEqual([]);
	});

	test.each(negs)('%s: exactly its rule', (_what, change, rule, names) => {
		const changed = change(base);
		expect(changed).not.toBe(base);
		const f = readmeFindings(changed);
		expect({ rules: tags(f), named: f.some(x => names.test(x)), f: f.some(x => names.test(x)) ? [] : f }).toEqual({ rules: [rule], named: true, f: [] });
	});

	test('rd-real deploy/README.md passes every rule', () => {
		const path = join(root, 'deploy', 'README.md');
		if (!existsSync(path)) throw new Error('Missing feature (M5-AC9): deploy/README.md does not exist');
		expect(readmeFindings(readFileSync(path, 'utf8'))).toEqual([]);
	});
});
