// M5-S4 static rows on the deployment files (docs/test-plans/M5-S4.md; M5.md M5-AC8, AC13, AC14, AC16, AC19). The checker is
// tests/support/deployCompose.ts. Fixture rule (as M5-S1/S2): every NEG is the passing base with ONE change and must give exactly its
// rule's findings; the base passes.
//   dc00  the base compose (raw mode) passes; dc00b the base .env.example passes; dc00c the real override under tests/ passes O1.
//   dc-n* NEGs on the compose (one per rule, the backlog's named ones marked):
//         n1 headless also on frontend (D1); n2 backend not internal (D1); n3 headless publishes a port (D1); n4 web publishes :8089
//         (D1); n5 a password in web's environment (D2); n6 headless without e2ee_master_password (D2); n7 headless not read_only
//         (D3); n8 headless's /data not mounted (D3, R-M5-S2 §9); n9 headless without init (D3); n10 a hard-coded headless image (D4);
//         n11 NEG (backlog AC13) cloudflared attached to backend (D5); n12 NEG (backlog AC13) the token as an environment value (D5);
//         n13 cloudflared's image by tag only (D5); n14 cloudflared outside the tunnel profile (D5); n15 web not trusting cloudflared's
//         address (D5); n16 NEG (backlog AC16) retries: 1 (D6); n17 NEG (backlog AC16) web depends on headless being healthy (D6);
//         n18 a start_interval (D6); n19 an autoheal label (D6); n20 NEG (backlog AC19) no TZ passthrough (D7); n21 MCP_TIMEZONE as a
//         literal (D7).
//   ov-n1 NEG (backlog AC8) an override that redefines `backend` fails O1; ov-n2 one that redefines `headless` fails O1.
//   env-n1 NEG (backlog AC14) `.env.example` with MCP_PUBLIC=true fails E1; env-n2 without TZ; env-n3 a password value.
//   dc-real `deploy/compose.yaml` passes every rule (raw); env-real `deploy/.env.example` passes E1. RED: the files don't exist.
import { describe, expect, test } from '@jest/globals';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { stringify } from 'yaml';
import { deployFindings, envExampleFindings, overrideFindings, parseCompose } from '../../support/deployCompose.ts';
import type { DeployOptions } from '../../support/deployCompose.ts';
import { declaredWritable } from '../../support/m5s2.ts';
import { findRepoRoot } from '../../support/repoRoot.ts';

type Obj = Record<string, unknown>;
const root = findRepoRoot();
const read = (rel: string): string => readFileSync(join(root, rel), 'utf8');
const writable = (): DeployOptions['writable'] => ({ web: declaredWritable(read('deploy/web/Containerfile')), headless: declaredWritable(read('packages/headless/Containerfile')) });
const raw = (): DeployOptions => ({ mode: 'raw', writable: writable() });
const digest = `sha256:${'a'.repeat(64)}`;

// The passing base: the shape the rows require of deploy/compose.yaml.
const base = (): Obj => ({
	'x-podman': { in_pod: false },
	services: {
		web: {
			image: '${NOTESTEAD_WEB_IMAGE:-ghcr.io/thescriptingguy/notestead-web:0.1.0}',
			read_only: true, tmpfs: ['/tmp'], cap_drop: ['ALL'], security_opt: ['no-new-privileges'], mem_limit: '128m',
			environment: { JOPLIN_SERVER_URL: '${JOPLIN_SERVER_URL}', JOPLIN_SERVER_PUBLIC_URL: '${JOPLIN_SERVER_PUBLIC_URL}', TRUSTED_PROXIES: '172.30.240.10/32', CLIENT_IP_HEADER: 'CF-Connecting-IP', MCP_PUBLIC: '${MCP_PUBLIC:-false}' },
			ports: ['127.0.0.1:8080:8080'],
			networks: { frontend: {}, backend: {} },
			healthcheck: { test: 'wget -q -O /dev/null http://127.0.0.1:8080/', interval: '30s', timeout: '5s', retries: 3 },
		},
		headless: {
			image: '${NOTESTEAD_HEADLESS_IMAGE:-ghcr.io/thescriptingguy/notestead-headless:0.1.0}',
			init: true, read_only: true, tmpfs: ['/tmp'], cap_drop: ['ALL'], security_opt: ['no-new-privileges'], mem_limit: '768m',
			environment: { JOPLIN_SERVER_URL: 'http://web:8089/joplin-server', JOPLIN_USERNAME: '${JOPLIN_USERNAME}', TZ: '${TZ:-}', MCP_TIMEZONE: '${MCP_TIMEZONE:-}' },
			secrets: ['joplin_password', 'e2ee_master_password'],
			volumes: ['headless-data:/data'],
			networks: ['backend'],
			healthcheck: { test: "node -e \"fetch('http://127.0.0.1:8090/healthz').then(r=>process.exit(r.status===200?0:1),()=>process.exit(1))\"", interval: '30s', timeout: '10s', retries: 3, start_period: '30m' },
		},
		cloudflared: {
			image: `docker.io/cloudflare/cloudflared:2026.9.3@${digest}`,
			profiles: ['tunnel'],
			command: ['tunnel', '--no-autoupdate', 'run'],
			environment: { TUNNEL_TOKEN_FILE: '/run/secrets/cf_tunnel_token' },
			secrets: ['cf_tunnel_token'],
			networks: { frontend: { ipv4_address: '172.30.240.10' } },
		},
	},
	networks: { frontend: { ipam: { config: [{ subnet: '172.30.240.0/24' }] } }, backend: { internal: true } },
	volumes: { 'headless-data': {} },
	secrets: { joplin_password: { file: './secrets/joplin_password' }, e2ee_master_password: { file: './secrets/e2ee_master_password' }, cf_tunnel_token: { file: './secrets/cf_tunnel_token' } },
});

const baseEnv = ['# Notestead deploy settings', 'JOPLIN_SERVER_URL=http://192.0.2.10:22300', 'JOPLIN_SERVER_PUBLIC_URL=https://joplin.example.test', 'JOPLIN_USERNAME=you@example.com', '# The headless time zone (TZ) and the MCP due-date zone (MCP_TIMEZONE), IANA names', 'TZ=', 'MCP_TIMEZONE=', 'MCP_PUBLIC=false', ''].join('\n');

const svc = (d: Obj, name: string): Obj => (d.services as Obj)[name] as Obj;
const findings = (d: Obj): string[] => deployFindings(parseCompose(stringify(d)), raw());
const rules = (f: string[]): string[] => [...new Set(f.map(x => x.slice(0, x.indexOf(':'))))].sort();

const negs: [string, (d: Obj) => void, string, RegExp][] = [
	['dc-n1 headless also on frontend', d => { svc(d, 'headless').networks = ['backend', 'frontend']; }, 'D1', /headless is on/],
	['dc-n2 backend not internal', d => { (d.networks as Obj).backend = {}; }, 'D1', /backend.*internal/],
	['dc-n3 headless publishes a port', d => { svc(d, 'headless').ports = ['127.0.0.1:8090:8090']; }, 'D1', /headless publishes/],
	['dc-n4 web publishes its internal listener', d => { svc(d, 'web').ports = ['127.0.0.1:8080:8080', '127.0.0.1:8089:8089']; }, 'D1', /8089/],
	['dc-n5 a password in web\'s environment', d => { (svc(d, 'web').environment as Obj).JOPLIN_PASSWORD = 'nst-fixture'; }, 'D2', /JOPLIN_PASSWORD/],
	['dc-n6 headless without e2ee_master_password', d => { svc(d, 'headless').secrets = ['joplin_password']; }, 'D2', /e2ee_master_password/],
	['dc-n7 headless not read_only', d => { delete svc(d, 'headless').read_only; }, 'D3', /headless is not read_only/],
	['dc-n8 headless\'s /data not mounted', d => { svc(d, 'headless').volumes = []; }, 'D3', /\/data/],
	['dc-n9 headless without init', d => { delete svc(d, 'headless').init; }, 'D3', /init/],
	['dc-n10 a hard-coded headless image', d => { svc(d, 'headless').image = 'ghcr.io/thescriptingguy/notestead-headless:0.1.0'; }, 'D4', /NOTESTEAD_HEADLESS_IMAGE/],
	['dc-n11 NEG cloudflared attached to backend', d => { svc(d, 'cloudflared').networks = { frontend: { ipv4_address: '172.30.240.10' }, backend: {} }; }, 'D5', /cloudflared is on/],
	['dc-n12 NEG the tunnel token as an environment value', d => { svc(d, 'cloudflared').environment = { TUNNEL_TOKEN: 'nst-fixture-token' }; svc(d, 'cloudflared').secrets = ['cf_tunnel_token']; }, 'D5', /TUNNEL_TOKEN/],
	['dc-n13 cloudflared by tag only', d => { svc(d, 'cloudflared').image = 'docker.io/cloudflare/cloudflared:2026.9.3'; }, 'D5', /pinned by digest/],
	['dc-n14 cloudflared outside the tunnel profile', d => { delete svc(d, 'cloudflared').profiles; }, 'D5', /tunnel. profile/],
	['dc-n15 web does not trust cloudflared', d => { (svc(d, 'web').environment as Obj).TRUSTED_PROXIES = '172.30.240.11/32'; }, 'D5', /TRUSTED_PROXIES/],
	['dc-n16 NEG retries: 1', d => { (svc(d, 'headless').healthcheck as Obj).retries = 1; }, 'D6', /retries/],
	['dc-n17 NEG web depends on headless being healthy', d => { svc(d, 'web').depends_on = { headless: { condition: 'service_healthy' } }; }, 'D6', /web depends on headless/],
	['dc-n18 a start_interval', d => { (svc(d, 'headless').healthcheck as Obj).start_interval = '5s'; }, 'D6', /start_interval/],
	['dc-n19 an autoheal label', d => { svc(d, 'headless').labels = { autoheal: 'true' }; }, 'D6', /restart-on-unhealthy/],
	['dc-n20 NEG no TZ passthrough', d => { delete (svc(d, 'headless').environment as Obj).TZ; }, 'D7', /TZ/],
	['dc-n21 MCP_TIMEZONE as a literal', d => { (svc(d, 'headless').environment as Obj).MCP_TIMEZONE = 'Europe/Amsterdam'; }, 'D7', /MCP_TIMEZONE/],
];

describe('M5-S4 deploy files: the static rules (unit)', () => {
	test('dc00 the base compose passes every rule', () => {
		expect(findings(base())).toEqual([]);
	});

	test.each(negs)('%s: exactly its rule', (_what, change, rule, names) => {
		const d = base();
		change(d);
		const f = findings(d);
		expect({ rules: rules(f), named: f.some(x => names.test(x)), f: f.some(x => names.test(x)) ? [] : f }).toEqual({ rules: [rule], named: true, f: [] });
	});

	test('dc00b the base .env.example passes; env-n1 NEG MCP_PUBLIC=true, env-n2 no TZ, env-n3 a password value fail E1', () => {
		expect({
			base: envExampleFindings(baseEnv),
			mcpPublic: envExampleFindings(baseEnv.replace('MCP_PUBLIC=false', 'MCP_PUBLIC=true')).filter(x => /MCP_PUBLIC/.test(x)).length,
			noTz: envExampleFindings(baseEnv.replace(/^TZ=\n/m, '')).filter(x => /E1: TZ /.test(x)).length,
			password: envExampleFindings(`${baseEnv}JOPLIN_PASSWORD=nst-fixture\n`).filter(x => /JOPLIN_PASSWORD/.test(x)).length,
		}).toEqual({ base: [], mcpPublic: 1, noTz: 1, password: 1 });
	});

	test('ov-n1 NEG an override that redefines backend fails O1; ov-n2 one that redefines headless fails O1', () => {
		const ok = { services: { server: { image: 'x' } }, networks: { frontend: { external: false } } };
		expect({
			ok: overrideFindings(ok),
			backend: overrideFindings({ ...ok, networks: { backend: { internal: false } } }),
			headless: overrideFindings({ ...ok, services: { ...ok.services, headless: { networks: ['frontend'] } } }),
		}).toEqual({ ok: [], backend: ['O1: the override redefines the network `backend`'], headless: ['O1: the override redefines the service `headless`'] });
	});

	test('dc00c the contract harness\'s override (tests/stack/compose.deploy-override.yaml) passes O1', () => {
		expect(overrideFindings(parseCompose(read('tests/stack/compose.deploy-override.yaml')))).toEqual([]);
	});

	test('dc-real deploy/compose.yaml passes every rule', () => {
		const path = join(root, 'deploy', 'compose.yaml');
		if (!existsSync(path)) throw new Error('Missing feature (M5-AC8): deploy/compose.yaml does not exist');
		expect(deployFindings(parseCompose(read('deploy/compose.yaml')), raw())).toEqual([]);
	});

	test('env-real deploy/.env.example passes E1', () => {
		const path = join(root, 'deploy', '.env.example');
		if (!existsSync(path)) throw new Error('Missing feature (M5-AC14, M5-AC19): deploy/.env.example does not exist');
		expect(envExampleFindings(read('deploy/.env.example'))).toEqual([]);
	});
});
