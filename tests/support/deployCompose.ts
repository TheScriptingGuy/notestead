// M5-S4 (docs/test-plans/M5-S4.md): QA's static checks of the shipped deployment files. Rules for `deploy/compose.yaml` (raw text,
// or a `compose config` rendering), the compose override the contract harness adds under tests/, and `deploy/.env.example`. Every
// finding starts with its rule tag, so a NEG fixture can require exactly its rule. Pure functions: no engine, no network.
//   D1 topology (ADR-0006): `frontend` (not internal) and `backend` (internal: true); web on both, headless on backend only; only web
//      publishes a port, and only :8080 on 127.0.0.1; no pod.
//      Alternative G (ADR-0006 R-M5-S4 §1, ADR-0012): both networks have an `ipam` subnet and web a fixed `ipv4_address` on each,
//      from .env with defaults (raw: `${BACKEND_SUBNET:-…}`, `${FRONTEND_SUBNET:-…}`, `${WEB_BACKEND_ADDRESS:-…}`,
//      `${WEB_FRONTEND_ADDRESS:-…}`); each address inside its subnet; the default subnets disjoint and outside podman's default
//      allocation (10.88.0.0/16 and the pool 10.89.0.0–10.255.255.255); headless reaches web by its backend address
//      (JOPLIN_SERVER_URL `http://<WEB_BACKEND_ADDRESS>:8089/joplin-server`).
//   D2 secrets (ADR-0006; R-M5-S4 addendum, direction (a)): joplin_password is a compose secret of headless; e2ee_master_password is
//      mounted by headless exactly when the e2ee overlay is in the rendering, and mcp_token exactly when the mcp overlay is (never by
//      another service); web's MCP_ENABLED is "true" exactly with the mcp overlay; no environment value of any service is a password,
//      token or secret (a `*_FILE` path is allowed).
//   X1 deploy/compose.e2ee.yaml alone: only `headless`, only its `secrets` ([e2ee_master_password]), and the top-level secret
//      e2ee_master_password from ./secrets/e2ee_master_password; nothing else.
//   X2 deploy/compose.mcp.yaml alone: services web and headless only; web sets MCP_ENABLED "true" and nothing else; headless mounts
//      mcp_token (and may set MCP_ALLOWED_ORIGINS from .env); no service sets MCP_PUBLIC (an .env setting, M5-AC14); the top-level
//      secret mcp_token from ./secrets/mcp_token; no networks or volumes.
//   D3 hardening (ADR-0006, R-M5-S2 §9): web and headless read_only, cap_drop ALL, no-new-privileges, a memory limit; headless init;
//      every writable path the image's Containerfile declares is a tmpfs or a volume of that service.
//   D4 images (seam I1): web and headless images are `${NOTESTEAD_<KIND>_IMAGE:-ghcr.io/thescriptingguy/notestead-<kind>:<tag>}`.
//   D5 tunnel (M5-AC13): a `tunnel`-profile cloudflared, image pinned by digest, only on frontend at a fixed ipv4_address inside
//      frontend's subnet (raw: `${CLOUDFLARED_ADDRESS:-…}`, not web's frontend address), the token from the secret cf_tunnel_token through TUNNEL_TOKEN_FILE (never TUNNEL_TOKEN); web trusts that
//      address (TRUSTED_PROXIES) with CLIENT_IP_HEADER CF-Connecting-IP.
//   D6 healthcheck (M5-AC16): headless GET /healthz 200, interval 30s, timeout 10s, retries 3, start_period 30m, no start_interval;
//      nothing depends on headless being healthy; no restart-on-unhealthy.
//   D7 time zone (M5-AC19): headless passes TZ and MCP_TIMEZONE from .env.
//   O1 override (M5-AC8): the tests/ override defines neither `headless` nor `backend`.
//   E1 .env.example (M5-AC14, M5-AC19, R-M5-S4 §1): MCP_PUBLIC=false; TZ, MCP_TIMEZONE and alternative G's five address names
//      documented; no secret value.
import { parse } from 'yaml';

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const obj = (v: unknown): Obj => (isObj(v) ? v : {});
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const str = (v: unknown): string | undefined => (typeof v === 'string' ? v : typeof v === 'number' || typeof v === 'boolean' ? String(v) : undefined);

export const parseCompose = (text: string): Obj => obj(parse(text));

// A service's environment as a map, from the map or the `KEY=value` list form.
export const envOf = (service: Obj): Record<string, string | undefined> => {
	const e = service.environment;
	if (Array.isArray(e)) return Object.fromEntries(e.map(x => String(x)).map(x => (x.includes('=') ? [x.slice(0, x.indexOf('=')), x.slice(x.indexOf('=') + 1)] : [x, undefined])));
	return Object.fromEntries(Object.entries(obj(e)).map(([k, v]) => [k, v === null ? undefined : str(v)]));
};

// A service's networks: name → its options (the list form has none).
export const networksOf = (service: Obj): Record<string, Obj> => {
	const n = service.networks;
	if (Array.isArray(n)) return Object.fromEntries(n.map(x => [String(x), {}]));
	return Object.fromEntries(Object.entries(obj(n)).map(([k, v]) => [k, obj(v)]));
};

const secretNames = (service: Obj): string[] => list(service.secrets).map(s => (isObj(s) ? String(s.source) : String(s)));

// "30s", "30m", "1h30m", "10" (seconds) → seconds; undefined when absent or unreadable.
export const seconds = (v: unknown): number | undefined => {
	const s = str(v);
	if (s === undefined) return undefined;
	if (/^\d+$/.test(s)) return Number(s);
	const m = /^(?:(\d+)h)?(?:(\d+)m(?!s))?(?:(\d+)s)?(?:(\d+)ms)?$/.exec(s);
	if (!m || s === '') return undefined;
	return Number(m[1] ?? 0) * 3600 + Number(m[2] ?? 0) * 60 + Number(m[3] ?? 0) + Number(m[4] ?? 0) / 1000;
};

const ipv4ToInt = (ip: string): number => ip.split('.').reduce((a, o) => a * 256 + Number(o), 0);
export const inSubnet = (ip: string, cidr: string): boolean => {
	const [base, bits] = cidr.split('/');
	const n = Number(bits);
	if (!/^\d+\.\d+\.\d+\.\d+$/.test(ip) || !/^\d+\.\d+\.\d+\.\d+$/.test(base) || !(n >= 0 && n <= 32)) return false;
	const mask = n === 0 ? 0 : (0xffffffff << (32 - n)) >>> 0;
	return ((ipv4ToInt(ip) & mask) >>> 0) === ((ipv4ToInt(base) & mask) >>> 0);
};

// `${NAME:-default}` → the default; undefined when the value is not that form.
const defaultOf = (v: string | undefined, name: string): string | undefined => (v === undefined ? undefined : new RegExp(`^\\$\\{${name}:-([^}]+)\\}$`).exec(v)?.[1]);
const range = (cidr: string): [number, number] | undefined => {
	const [b, bits] = cidr.split('/');
	const n = Number(bits);
	if (!/^\d+\.\d+\.\d+\.\d+$/.test(b ?? '') || !(n >= 0 && n <= 32)) return undefined;
	const size = 2 ** (32 - n);
	const start = Math.floor(ipv4ToInt(b) / size) * size;
	return [start, start + size - 1];
};
const overlaps = (a: [number, number], b: [number, number]): boolean => a[0] <= b[1] && b[0] <= a[1];
// podman's default network (10.88.0.0/16) and its default subnet pool (10.89.0.0/16 up to 10.255.255.0/24).
const podmanDefault: [number, number] = [ipv4ToInt('10.88.0.0'), ipv4ToInt('10.255.255.255')];
const subnetOf = (net: Obj): string | undefined => str(obj(list(obj(net.ipam).config)[0]).subnet);

const secretish = /(PASSWORD|PASSWD|TOKEN|SECRET|PASSPHRASE)/i;

export interface DeployOptions {
	// 'raw': the file as committed (interpolations unresolved); 'config': a `compose config` rendering (resolved).
	mode: 'raw' | 'config';
	// The writable paths each image declares (declaredWritable of its Containerfile), for D3.
	writable: { web: string[]; headless: string[] };
	// D5 applies when the rendering includes the tunnel profile (always for 'raw').
	tunnel?: boolean;
	// The overlays merged into the rendering (mergeCompose in raw mode, `-f` files in config mode): D2 follows them.
	e2ee?: boolean;
	mcp?: boolean;
}

const mounts = (service: Obj): string[] => {
	const out: string[] = [];
	for (const t of list(service.tmpfs).length > 0 ? list(service.tmpfs) : str(service.tmpfs) ? [service.tmpfs] : []) out.push(String(t).split(':')[0]);
	for (const v of list(service.volumes)) {
		if (isObj(v)) out.push(String(v.target));
		else {
			const parts = String(v).split(':');
			out.push(parts.length >= 2 ? parts[1] : parts[0]);
		}
	}
	return out;
};
const covered = (path: string, by: string[]): boolean => by.some(m => path === m || path.startsWith(`${m.replace(/\/$/, '')}/`));

export const deployFindings = (doc: Obj, o: DeployOptions): string[] => {
	const f: string[] = [];
	const services = obj(doc.services);
	const networks = obj(doc.networks);
	const web = obj(services.web);
	const headless = obj(services.headless);
	if (!isObj(services.web)) f.push('D1: no `web` service');
	if (!isObj(services.headless)) f.push('D1: no `headless` service');

	// D1 topology.
	if (!isObj(networks.frontend)) f.push('D1: no `frontend` network');
	else if (obj(networks.frontend).internal === true) f.push('D1: `frontend` is internal (web needs egress to the Joplin Server)');
	if (!isObj(networks.backend)) f.push('D1: no `backend` network');
	else if (obj(networks.backend).internal !== true) f.push('D1: `backend` is not `internal: true`');
	const webNets = Object.keys(networksOf(web)).sort();
	if (!(webNets.includes('frontend') && webNets.includes('backend'))) f.push(`D1: web is on [${webNets.join(', ')}], not frontend and backend`);
	const headlessNets = Object.keys(networksOf(headless)).sort();
	if (headlessNets.join(',') !== 'backend') f.push(`D1: headless is on [${headlessNets.join(', ')}], not backend only`);
	for (const [name, s] of Object.entries(services)) {
		const ports = list(obj(s).ports);
		if (name !== 'web' && ports.length > 0) f.push(`D1: ${name} publishes a port`);
		if (name === 'web') {
			for (const p of ports) {
				const text = isObj(p) ? `${str(p.host_ip) ?? ''}:${str(p.published) ?? ''}:${str(p.target) ?? ''}` : String(p);
				if (!/^127\.0\.0\.1:[^:]*:8080$/.test(text)) f.push(`D1: web publishes ${text}, not only 127.0.0.1:<port>:8080`);
			}
		}
	}
	// D1, alternative G.
	const webAddr: Record<'backend' | 'frontend', string | undefined> = { backend: undefined, frontend: undefined };
	const subnetDefault: Record<'backend' | 'frontend', string | undefined> = { backend: undefined, frontend: undefined };
	for (const net of ['backend', 'frontend'] as const) {
		const upper = net.toUpperCase();
		const subnet = subnetOf(obj(networks[net]));
		const address = str(networksOf(web)[net]?.ipv4_address);
		if (subnet === undefined) f.push(`D1: ${net} has no ipam subnet (alternative G)`);
		if (address === undefined) f.push(`D1: web has no fixed ipv4_address on ${net} (alternative G)`);
		if (o.mode === 'raw') {
			const sd = defaultOf(subnet, `${upper}_SUBNET`);
			const ad = defaultOf(address, `WEB_${upper}_ADDRESS`);
			if (subnet !== undefined && sd === undefined) f.push(`D1: ${net}'s subnet is ${JSON.stringify(subnet)}, not \${${upper}_SUBNET:-<cidr>}`);
			if (address !== undefined && ad === undefined) f.push(`D1: web's ${net} address is ${JSON.stringify(address)}, not \${WEB_${upper}_ADDRESS:-<ip>}`);
			const r = sd === undefined ? undefined : range(sd);
			if (sd !== undefined && r === undefined) f.push(`D1: ${net}'s default subnet ${sd} is not a CIDR`);
			if (r && overlaps(r, podmanDefault)) f.push(`D1: ${net}'s default subnet ${sd} is in podman's default allocation (10.88.0.0/16, 10.89.0.0–10.255.255.255)`);
			if (sd !== undefined && ad !== undefined && !inSubnet(ad, sd)) f.push(`D1: web's default ${net} address ${ad} is not in the default subnet ${sd}`);
			subnetDefault[net] = sd;
			webAddr[net] = ad;
		} else {
			if (subnet !== undefined && address !== undefined && !inSubnet(address, subnet)) f.push(`D1: web's ${net} address ${address} is not in ${net}'s subnet ${subnet}`);
			webAddr[net] = address;
		}
	}
	const rb = subnetDefault.backend === undefined ? undefined : range(subnetDefault.backend);
	const rf = subnetDefault.frontend === undefined ? undefined : range(subnetDefault.frontend);
	if (rb && rf && overlaps(rb, rf)) f.push(`D1: the default subnets of backend (${subnetDefault.backend}) and frontend (${subnetDefault.frontend}) overlap`);
	const hUrl = envOf(headless).JOPLIN_SERVER_URL ?? '';
	if (o.mode === 'raw') {
		const m = /^http:\/\/\$\{WEB_BACKEND_ADDRESS(?::-([^}]+))?\}:8089\/joplin-server\/?$/.exec(hUrl);
		if (!m) f.push(`D1: headless's JOPLIN_SERVER_URL is ${JSON.stringify(hUrl)}, not http://\${WEB_BACKEND_ADDRESS}:8089/joplin-server (web by its backend address)`);
		else if (m[1] !== undefined && webAddr.backend !== undefined && m[1] !== webAddr.backend) f.push(`D1: headless's JOPLIN_SERVER_URL default ${m[1]} is not web's default backend address ${webAddr.backend}`);
	} else if (webAddr.backend !== undefined && !new RegExp(`^http://${webAddr.backend.replace(/\./g, '\\.')}:8089/joplin-server/?$`).test(hUrl)) f.push(`D1: headless's JOPLIN_SERVER_URL is ${JSON.stringify(hUrl)}, not http://${webAddr.backend}:8089/joplin-server`);

	if (obj(doc['x-podman']).in_pod !== false) f.push('D1: x-podman in_pod is not false (in a pod, web would reach the Data API on 127.0.0.1)');

	// D2 secrets.
	const topSecrets = obj(doc.secrets);
	if (!isObj(topSecrets.joplin_password)) f.push('D2: no top-level secret joplin_password');
	if (!secretNames(headless).includes('joplin_password')) f.push('D2: headless does not mount the secret joplin_password');
	for (const [s, overlay, on] of [['e2ee_master_password', 'compose.e2ee.yaml', o.e2ee === true], ['mcp_token', 'compose.mcp.yaml', o.mcp === true]] as const) {
		const mounted = secretNames(headless).includes(s);
		if (on && !mounted) f.push(`D2: with ${overlay}, headless does not mount the secret ${s}`);
		if (on && !isObj(topSecrets[s])) f.push(`D2: with ${overlay}, no top-level secret ${s}`);
		if (!on && mounted) f.push(`D2: without ${overlay}, headless mounts the secret ${s} (it belongs in the overlay)`);
		for (const [name, svc] of Object.entries(services)) if (name !== 'headless' && secretNames(obj(svc)).includes(s)) f.push(`D2: ${name} mounts the secret ${s} (headless only)`);
	}
	const mcpEnabled = envOf(web).MCP_ENABLED;
	if (o.mcp === true && mcpEnabled !== 'true') f.push(`D2: with compose.mcp.yaml, web's MCP_ENABLED is ${JSON.stringify(mcpEnabled)}, not "true"`);
	if (o.mcp !== true && mcpEnabled === 'true') f.push('D2: without compose.mcp.yaml, web sets MCP_ENABLED "true" (MCP is opt-in through the overlay)');
	for (const [name, s] of Object.entries(services)) {
		for (const [k, v] of Object.entries(envOf(obj(s)))) {
			// TUNNEL_TOKEN is D5's finding (cloudflared's token as an environment value).
			if (secretish.test(k) && !/_FILE$/.test(k) && k !== 'TUNNEL_TOKEN' && v !== undefined && v !== '') f.push(`D2: ${name} sets ${k} in its environment (a secret belongs in a compose secret)`);
		}
	}

	// D3 hardening.
	for (const [kind, s] of [['web', web], ['headless', headless]] as const) {
		if (s.read_only !== true) f.push(`D3: ${kind} is not read_only`);
		if (!list(s.cap_drop).map(String).includes('ALL')) f.push(`D3: ${kind} does not cap_drop ALL`);
		if (!list(s.security_opt).map(String).some(x => /^no-new-privileges(:true)?$/.test(x))) f.push(`D3: ${kind} lacks no-new-privileges`);
		if (s.mem_limit === undefined && obj(obj(obj(s.deploy).resources).limits).memory === undefined) f.push(`D3: ${kind} has no memory limit`);
		const m = mounts(s);
		for (const p of o.writable[kind]) if (!covered(p, m)) f.push(`D3: ${kind}'s declared writable path ${p} is neither a tmpfs nor a volume`);
	}
	if (headless.init !== true) f.push('D3: headless has no `init: true` (a reaping PID 1)');

	// D4 images.
	for (const kind of ['web', 'headless'] as const) {
		const image = str(obj(services[kind]).image) ?? '';
		const variable = `NOTESTEAD_${kind.toUpperCase()}_IMAGE`;
		if (o.mode === 'raw') {
			if (!new RegExp(`^\\$\\{${variable}:-ghcr\\.io/thescriptingguy/notestead-${kind}:[^}@\\s]+\\}$`).test(image)) f.push(`D4: ${kind}'s image is ${JSON.stringify(image)}, not \${${variable}:-ghcr.io/thescriptingguy/notestead-${kind}:<tag>}`);
		} else if (image === '') f.push(`D4: ${kind} has no image`);
	}

	// D5 tunnel.
	if (o.mode === 'raw' || o.tunnel) {
		const cf = obj(services.cloudflared);
		if (!isObj(services.cloudflared)) f.push('D5: no `cloudflared` service');
		else {
			if (o.mode === 'raw' && !list(cf.profiles).map(String).includes('tunnel')) f.push('D5: cloudflared is not in the `tunnel` profile');
			if (!/^docker\.io\/cloudflare\/cloudflared(:[^@\s]+)?@sha256:[0-9a-f]{64}$/.test(str(cf.image) ?? '')) f.push(`D5: cloudflared's image ${JSON.stringify(str(cf.image))} is not docker.io/cloudflare/cloudflared pinned by digest`);
			const nets = networksOf(cf);
			if (Object.keys(nets).join(',') !== 'frontend') f.push(`D5: cloudflared is on [${Object.keys(nets).join(', ')}], not frontend only`);
			const address = str(obj(nets.frontend).ipv4_address);
			if (!address) f.push('D5: cloudflared has no fixed ipv4_address on frontend');
			const subnets = list(obj(obj(networks.frontend).ipam).config).map(c => str(obj(c).subnet) ?? '');
			if (address && o.mode === 'config' && !subnets.some(s => inSubnet(address, s))) f.push(`D5: cloudflared's address ${address} is in no subnet of frontend [${subnets.join(', ')}]`);
			if (address && o.mode === 'raw' && subnets.length === 0) f.push('D5: frontend has no ipam subnet for cloudflared\'s fixed address');
			if (address && o.mode === 'raw') {
				const cd = defaultOf(address, 'CLOUDFLARED_ADDRESS');
				if (cd === undefined) f.push(`D5: cloudflared's address is ${JSON.stringify(address)}, not \${CLOUDFLARED_ADDRESS:-<ip>}`);
				else if (subnetDefault.frontend !== undefined && !inSubnet(cd, subnetDefault.frontend)) f.push(`D5: cloudflared's default address ${cd} is not in frontend's default subnet ${subnetDefault.frontend}`);
				if (cd !== undefined && cd === webAddr.frontend) f.push(`D5: cloudflared's default address ${cd} is web's frontend address`);
			}
			if (address && o.mode === 'config' && address === webAddr.frontend) f.push(`D5: cloudflared's address ${address} is web's frontend address`);
			if (!secretNames(cf).includes('cf_tunnel_token')) f.push('D5: cloudflared does not mount the secret cf_tunnel_token');
			if (!isObj(topSecrets.cf_tunnel_token)) f.push('D5: no top-level secret cf_tunnel_token');
			const env = envOf(cf);
			if (env.TUNNEL_TOKEN_FILE !== '/run/secrets/cf_tunnel_token') f.push(`D5: cloudflared's TUNNEL_TOKEN_FILE is ${JSON.stringify(env.TUNNEL_TOKEN_FILE)}, not /run/secrets/cf_tunnel_token`);
			if ('TUNNEL_TOKEN' in env) f.push('D5: cloudflared gets TUNNEL_TOKEN as an environment value');
			const webEnv = envOf(web);
			if (address && !(webEnv.TRUSTED_PROXIES ?? '').split(/[\s,]+/).some(t => t === address || t === `${address}/32`)) f.push(`D5: web's TRUSTED_PROXIES ${JSON.stringify(webEnv.TRUSTED_PROXIES)} does not name cloudflared's address ${address}`);
			if (webEnv.CLIENT_IP_HEADER !== 'CF-Connecting-IP') f.push(`D5: web's CLIENT_IP_HEADER is ${JSON.stringify(webEnv.CLIENT_IP_HEADER)}, not CF-Connecting-IP`);
		}
	} else if (isObj(services.cloudflared)) f.push('D5: cloudflared is in a rendering without the tunnel profile (it must be opt-in)');

	// D6 healthcheck.
	const hc = obj(headless.healthcheck);
	const test = list(hc.test).length > 0 ? list(hc.test).map(String).join(' ') : str(hc.test) ?? '';
	// 200 explicitly, or a client that fails on any non-2xx answer (/healthz answers 200 or 503).
	if (!/\/healthz\b/.test(test) || !/\b200\b|\bwget\b|\bcurl\s+(-[a-zA-Z]*f|--fail)\b/.test(test)) f.push(`D6: headless's healthcheck does not require GET /healthz to be 200: ${JSON.stringify(test)}`);
	for (const [k, want] of [['interval', 30], ['timeout', 10], ['start_period', 1800]] as const) if (seconds(hc[k]) !== want) f.push(`D6: headless healthcheck ${k} is ${JSON.stringify(hc[k])}, not ${want} s`);
	if (Number(str(hc.retries)) !== 3) f.push(`D6: headless healthcheck retries is ${JSON.stringify(hc.retries)}, not 3`);
	if (hc.start_interval !== undefined) f.push('D6: headless healthcheck sets start_interval');
	for (const [name, s] of Object.entries(services)) {
		const dep = obj(s).depends_on;
		if (isObj(dep) && obj(dep.headless).condition === 'service_healthy') f.push(`D6: ${name} depends on headless being healthy`);
	}
	const restartOnUnhealthy = /health[-_]on[-_]failure|HealthOnFailure|autoheal/i;
	for (const [name, s] of Object.entries(services)) {
		const labels = obj(s).labels;
		const text = JSON.stringify({ labels, x: Object.fromEntries(Object.entries(obj(s)).filter(([k]) => k.startsWith('x-'))) });
		if (restartOnUnhealthy.test(text)) f.push(`D6: ${name} sets a restart-on-unhealthy action`);
	}
	if (restartOnUnhealthy.test(JSON.stringify(obj(doc['x-podman'])))) f.push('D6: x-podman sets a restart-on-unhealthy action');

	// D7 time zone.
	const henv = envOf(headless);
	for (const k of ['TZ', 'MCP_TIMEZONE']) {
		if (!(k in henv)) f.push(`D7: headless does not pass ${k}`);
		else if (o.mode === 'raw' && !new RegExp(`^\\$\\{${k}(:?-[^}]*)?\\}$`).test(henv[k] ?? '')) f.push(`D7: headless's ${k} is ${JSON.stringify(henv[k])}, not passed through from .env (\${${k}} or \${${k}:-…})`);
	}
	return f;
};

// Compose's merge of `-f base -f overlay…`, as far as these files use it: maps merge key by key, `secrets`/`ports`/`volumes`/
// `profiles` lists append without duplicates, an `environment` list or map merges as a map, scalars are replaced.
const listKeys = new Set(['secrets', 'ports', 'volumes', 'profiles', 'cap_drop', 'security_opt', 'tmpfs']);
const mergeValue = (a: unknown, b: unknown, key: string): unknown => {
	if (key === 'environment') return { ...envOf({ environment: a }), ...envOf({ environment: b }) };
	if (listKeys.has(key) && (Array.isArray(a) || Array.isArray(b))) {
		const out = [...list(a)];
		for (const x of list(b)) if (!out.some(y => JSON.stringify(y) === JSON.stringify(x))) out.push(x);
		return out;
	}
	if (isObj(a) && isObj(b)) return Object.fromEntries([...new Set([...Object.keys(a), ...Object.keys(b)])].map(k => [k, k in b ? (k in a ? mergeValue(a[k], b[k], k) : b[k]) : a[k]]));
	return b === undefined ? a : b;
};
export const mergeCompose = (base: Obj, ...overlays: Obj[]): Obj => overlays.reduce<Obj>((acc, ov) => mergeValue(acc, ov, '') as Obj, base);

// X1 / X2: an overlay file on its own.
export const overlayFindings = (doc: Obj, kind: 'e2ee' | 'mcp'): string[] => {
	const f: string[] = [];
	const services = obj(doc.services);
	const tag = kind === 'e2ee' ? 'X1' : 'X2';
	const secretName = kind === 'e2ee' ? 'e2ee_master_password' : 'mcp_token';
	for (const k of Object.keys(doc)) if (!['services', 'secrets'].includes(k)) f.push(`${tag}: the overlay defines \`${k}\``);
	const allowed = kind === 'e2ee' ? ['headless'] : ['web', 'headless'];
	for (const name of Object.keys(services)) if (!allowed.includes(name)) f.push(`${tag}: the overlay defines the service \`${name}\``);
	const headless = obj(services.headless);
	if (!secretNames(headless).includes(secretName)) f.push(`${tag}: headless does not mount ${secretName}`);
	if (secretNames(headless).some(s => s !== secretName)) f.push(`${tag}: headless mounts other secrets than ${secretName}`);
	const top = obj(doc.secrets);
	if (str(obj(top[secretName]).file) !== `./secrets/${secretName}`) f.push(`${tag}: the top-level secret ${secretName} is not file ./secrets/${secretName}`);
	for (const k of Object.keys(top)) if (k !== secretName) f.push(`${tag}: the overlay defines the top-level secret ${k}`);
	if (kind === 'e2ee') {
		for (const k of Object.keys(headless)) if (k !== 'secrets') f.push(`X1: the overlay sets headless's \`${k}\``);
	} else {
		const web = obj(services.web);
		for (const k of Object.keys(web)) if (k !== 'environment') f.push(`X2: the overlay sets web's \`${k}\``);
		const webEnv = envOf(web);
		if (webEnv.MCP_ENABLED !== 'true') f.push(`X2: the overlay's web MCP_ENABLED is ${JSON.stringify(webEnv.MCP_ENABLED)}, not "true"`);
		for (const k of Object.keys(webEnv)) if (k !== 'MCP_ENABLED') f.push(`X2: the overlay sets web's ${k}`);
		for (const k of Object.keys(headless)) if (!['secrets', 'environment'].includes(k)) f.push(`X2: the overlay sets headless's \`${k}\``);
		for (const [name, s] of Object.entries(services)) if ('MCP_PUBLIC' in envOf(obj(s))) f.push(`X2: the overlay sets ${name}'s MCP_PUBLIC (an .env setting, M5-AC14)`);
	}
	return f;
};

// O1: the harness override adds test-only services and must not redefine the shipped `headless` service or `backend` network.
export const overrideFindings = (doc: Obj): string[] => {
	const f: string[] = [];
	if ('headless' in obj(doc.services)) f.push('O1: the override redefines the service `headless`');
	if ('backend' in obj(doc.networks)) f.push('O1: the override redefines the network `backend`');
	return f;
};

// Alternative G's .env names (R-M5-S4 §1): documented, with their defaults, in .env.example.
export const gAddressNames = ['BACKEND_SUBNET', 'WEB_BACKEND_ADDRESS', 'FRONTEND_SUBNET', 'WEB_FRONTEND_ADDRESS', 'CLOUDFLARED_ADDRESS'];

// E1: `.env.example` lines `KEY=value` (a `# KEY=value` line documents an optional setting).
export const envExampleFindings = (text: string): string[] => {
	const f: string[] = [];
	const lines = text.split(/\r?\n/);
	const set = (k: string): string | undefined => {
		const l = lines.find(x => new RegExp(`^\\s*${k}=`).test(x));
		return l === undefined ? undefined : l.slice(l.indexOf('=') + 1).replace(/\s+#.*$/, '').trim();
	};
	const documented = (k: string): boolean => lines.some(x => new RegExp(`^\\s*#?\\s*${k}=`).test(x));
	if (set('MCP_PUBLIC') !== 'false') f.push(`E1: MCP_PUBLIC is ${JSON.stringify(set('MCP_PUBLIC'))}, not false`);
	for (const k of ['TZ', 'MCP_TIMEZONE', ...gAddressNames]) if (!documented(k)) f.push(`E1: ${k} is not documented`);
	for (const l of lines) {
		const m = /^\s*([A-Z0-9_]+)=(.*)$/.exec(l);
		if (m && secretish.test(m[1]) && !/_FILE$/.test(m[1]) && m[2].replace(/\s+#.*$/, '').trim() !== '') f.push(`E1: ${m[1]} has a value (secrets are compose secrets, never .env values)`);
	}
	return f;
};
