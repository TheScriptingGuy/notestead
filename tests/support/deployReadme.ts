// M5-S4 (docs/test-plans/M5-S4.md): QA's static floor for `deploy/README.md` (M5-AC8 C-M1, AC9, AC14, AC15, AC16). Each rule asks
// for the facts a criterion names, so a missing fact fails with its rule tag; whether the prose is right stays the lead's review.
// Sections are found by their heading text; a rule that names a section looks only inside it (to the next heading of its level).
//   R1 TLS options: Cloudflare Tunnel (the `tunnel` profile, the zone checklist, L16's 100 MB / 74 MB, L17, and R-M5-S4 §1's public
//      hostname service `http://<WEB_FRONTEND_ADDRESS>:8080`), the existing reverse
//      proxy (body size, client-IP header, >= 125 s timeout), Caddy ACME.
//   R2 JOPLIN_SERVER_URL is a direct address, not a Cloudflare-proxied hostname.
//   R3 backup and restore of headless-data, with C-M2's plaintext warning (sync and master password, /data/snapshots/, encrypted or
//      owner-only storage).
//   R4 the rollback runbook: image digest, profile snapshot restore, clear site data and re-sync.
//   R5 a "Known limitations" section.
//   R6 first login: the welcome notebook (L14) and the master password (L18), or a link to deploy/web/README.md "First login".
//   R7 one tab at a time (L3): the two clicks, and that text typed just before the switch can be lost.
//   R8 L23 (M5-AC15, as R-M5-S4 §1 changed it): the affected versions in one line, the recommended versions, the IP-address workaround
//      for JOPLIN_SERVER_URL as the one thing still needed on podman 4.x, and that the fixed `web` addresses (WEB_BACKEND_ADDRESS,
//      WEB_FRONTEND_ADDRESS) cover `web` and the tunnel route. The pre-G text ("does not cover the names `web` and `cloudflared`")
//      fails: with alternative G it is no longer true.
//   R9 C-M1: every front proxy in front of web is listed in TRUSTED_PROXIES.
//   R10 M5-AC14: "Publish MCP through the tunnel", L17 in full before the steps; R-M5-S4 §4: the Access application on `<host>/mcp`
//      has a Service Auth policy and a service token, and claude.ai connectors are pending O4.
//   R12 R-M5-S4 addendum D2: the first `compose … up` command shown uses compose.yaml with compose.e2ee.yaml (E2EE is the default
//      path); the README says accounts without E2EE drop the overlay, and recommends turning E2EE on.
//   R13 R-M5-S4 addendum D3: fake-IP DNS tools (Clash, sing-box, Surge) use 198.18.0.0/15; their users override BACKEND_SUBNET and
//      FRONTEND_SUBNET.
//   R14 M5-AC22: neither the web app nor the headless service saves geolocation with notes.
//   R11 M5-AC16: what `unhealthy` means, and the advice against restart-on-unhealthy.

export interface Section {
	level: number;
	title: string;
	body: string;
}

export const sections = (text: string): Section[] => {
	const lines = text.split(/\r?\n/);
	const heads = lines.map((l, i) => ({ i, m: /^(#{1,6})\s+(.*)$/.exec(l) })).filter(h => h.m);
	return heads.map((h, k) => {
		const level = (h.m as RegExpExecArray)[1].length;
		const end = heads.slice(k + 1).find(n => (n.m as RegExpExecArray)[1].length <= level)?.i ?? lines.length;
		return { level, title: (h.m as RegExpExecArray)[2].trim(), body: lines.slice(h.i + 1, end).join('\n') };
	});
};

// L17's opening sentence, which "the L17 text in full" must contain (ARCHITECTURE §9).
export const l17Opening = 'Cloudflare terminates TLS for the tunnel';

const flat = (s: string): string => s.replace(/\s+/g, ' ');

export const readmeFindings = (text: string): string[] => {
	const f: string[] = [];
	const all = flat(text);
	const secs = sections(text);
	const section = (title: RegExp): string | undefined => {
		const s = secs.find(x => title.test(x.title));
		return s === undefined ? undefined : flat(s.body);
	};
	const need = (tag: string, where: string | undefined, whereName: string, facts: [string, RegExp][]): void => {
		if (where === undefined) {
			f.push(`${tag}: no section ${whereName}`);
			return;
		}
		for (const [name, re] of facts) if (!re.test(where)) f.push(`${tag}: ${whereName} does not say ${name}`);
	};

	// R1
	need('R1', section(/Cloudflare Tunnel/i), '"Cloudflare Tunnel"', [
		['the `tunnel` profile', /--profile tunnel|`tunnel` profile/],
		['Rocket Loader (zone checklist)', /Rocket Loader/],
		['Bot Fight Mode (zone checklist)', /Bot Fight Mode/],
		['L16 (100 MB)', /100 MB/],
		['L16 (74 MB with E2EE)', /74 MB/],
		['L17', new RegExp(l17Opening)],
		['the public hostname service http://<WEB_FRONTEND_ADDRESS>:8080 (R-M5-S4 §1)', /http:\/\/(<WEB_FRONTEND_ADDRESS>|\$\{?WEB_FRONTEND_ADDRESS\}?):8080\b/],
	]);
	need('R1', section(/reverse proxy/i), '"reverse proxy"', [
		['the body size', /body size|request body|client_max_body_size/i],
		['the client-IP header', /CLIENT_IP_HEADER|client[- ]IP header/i],
		['a timeout of at least 125 s', /\b(12[5-9]|1[3-9]\d|[2-9]\d\d)\s?s\b|\b(12[5-9]|1[3-9]\d|[2-9]\d\d) seconds\b/],
	]);
	need('R1', section(/ACME/), '"ACME"', [['Caddy', /Caddy/]]);
	// R2
	if (!/JOPLIN_SERVER_URL[^.]*\bdirect\b/i.test(all) || !/not[^.]*Cloudflare[- ]proxied|Cloudflare[- ]proxied[^.]*\bnot\b/i.test(all)) f.push('R2: the README does not say JOPLIN_SERVER_URL must be a direct address, not a Cloudflare-proxied hostname');
	// R3
	need('R3', section(/backup/i), '"backup"', [
		['headless-data', /headless-data/],
		['restore', /restore/i],
		['plaintext (C-M2)', /plain ?text/i],
		['the sync password (C-M2)', /sync password/i],
		['the E2EE master password (C-M2)', /master password/i],
		['/data/snapshots/ (C-M2)', /\/data\/snapshots\//],
		['encrypted or owner-only storage (C-M2)', /encrypt/i],
		['owner-only access (C-M2)', /owner/i],
	]);
	// R4
	need('R4', section(/rollback/i), '"rollback"', [
		['the image digest', /digest/i],
		['the profile snapshot restore', /snapshot/i],
		['clear site data', /clear site data/i],
		['re-sync', /re-?sync/i],
	]);
	// R5
	if (!secs.some(s => /known limitations/i.test(s.title))) f.push('R5: no section "Known limitations"');
	// R6
	const linksFirstLogin = /web\/README\.md#first-login/.test(text);
	if (!linksFirstLogin && !(/welcome notebook/i.test(all) && /master password[^.]*(first|right after)|(first|right after)[^.]*master password/i.test(all))) f.push('R6: neither the first-login steps (L14 welcome notebook, L18 master password) nor a link to deploy/web/README.md#first-login');
	// R7
	for (const [name, re] of [['"close all other Joplin web client tabs"', /close all other Joplin web client tabs/], ['"refresh"', /\brefresh\b/i], ['that text typed just before the switch can be lost', /typed[^.]*(lost|be lost)/i]] as const) if (!re.test(all)) f.push(`R7: the README does not say ${name}`);
	// R8
	const l23 = section(/L23|DNS|aardvark/i);
	if (l23 === undefined) f.push('R8: no section on L23 (podman DNS stalls)');
	else {
		const versionLine = text.split(/\r?\n/).some(l => /podman 4/i.test(l) && /aardvark-dns 1\.4\.0/.test(l) && /Ubuntu 24\.04/.test(l) && /Debian 12/.test(l));
		if (!versionLine) f.push('R8: no line names the affected versions (podman 4.x, aardvark-dns 1.4.0, Ubuntu 24.04, Debian 12)');
		for (const [name, re] of [['podman >= 5.4', /podman (≥|>=)\s?5\.4/i], ['aardvark-dns >= 1.14', /aardvark-dns (≥|>=)\s?1\.14/], ['Docker', /\bDocker\b/], ['the IP-address workaround for JOPLIN_SERVER_URL', /IP address[^.]*JOPLIN_SERVER_URL|JOPLIN_SERVER_URL[^.]*IP address/], ['that only JOPLIN_SERVER_URL still needs it (R-M5-S4 §1)', /\bonly\b[^.]*JOPLIN_SERVER_URL|JOPLIN_SERVER_URL[^.]*\bonly\b/i], ['the fixed web addresses that cover `web` and the tunnel route (WEB_BACKEND_ADDRESS, WEB_FRONTEND_ADDRESS)', /WEB_BACKEND_ADDRESS[\s\S]*WEB_FRONTEND_ADDRESS|WEB_FRONTEND_ADDRESS[\s\S]*WEB_BACKEND_ADDRESS/]] as const) if (!re.test(l23)) f.push(`R8: the L23 section does not name ${name}`);
		if (/(does not|doesn't|do not|don't|not) cover[^.]*`web`|`web`[^.]*(are|is) not covered/i.test(l23)) f.push('R8: the L23 section still says the names `web` and `cloudflared` are not covered (pre-G text; R-M5-S4 §1)');
	}
	// R9
	if (!/TRUSTED_PROXIES/.test(all) || !/(every|each|all)[^.]*(front|reverse) proxy[^.]*TRUSTED_PROXIES|TRUSTED_PROXIES[^.]*(every|each|all)[^.]*(front|reverse) proxy/i.test(all)) f.push('R9: the README does not say every front proxy must be listed in TRUSTED_PROXIES');
	// R10
	const mcp = section(/Publish MCP through the tunnel/i);
	if (mcp === undefined) f.push('R10: no section "Publish MCP through the tunnel"');
	else {
		for (const [name, re] of [['MCP_PUBLIC=true', /MCP_PUBLIC=true/], ['a Cloudflare Access application', /Cloudflare Access/], ['/mcp', /\/mcp\b/], ['access.required', /access\.required/], ['MCP_ALLOWED_ORIGINS', /MCP_ALLOWED_ORIGINS/], ['a Service Auth policy (R-M5-S4 §4)', /Service Auth/], ['a service token (R-M5-S4 §4)', /service token/i], ['claude.ai connectors pending O4 (R-M5-S4 §4)', /claude\.ai[^.]*\bO4\b|\bO4\b[^.]*claude\.ai/], ['the MCP overlay compose.mcp.yaml (R-M5-S4 addendum)', /compose\.mcp\.yaml/]] as const) if (!re.test(mcp)) f.push(`R10: "Publish MCP through the tunnel" does not name ${name}`);
		const l17At = mcp.indexOf(l17Opening);
		const stepsAt = mcp.indexOf('MCP_PUBLIC=true');
		if (l17At < 0 || (stepsAt >= 0 && l17At > stepsAt)) f.push('R10: L17 is not stated before the steps of "Publish MCP through the tunnel"');
	}
	// R12
	const upCommands = text.split(/\r?\n/).filter(l => /\bcompose\b/.test(l) && /\bup\b/.test(l));
	const first = upCommands[0];
	if (first === undefined) f.push('R12: the README shows no `compose … up` command');
	else if (!/-f\s+\S*compose\.yaml\s+-f\s+\S*compose\.e2ee\.yaml\b/.test(first)) f.push(`R12: the first \`compose … up\` command is not compose.yaml with compose.e2ee.yaml: ${first.trim()}`);
	if (!/(without|no|not use|don't use|do not use)\s+E2EE[^.]*(drop|leave out|omit|without)[^.]*compose\.e2ee\.yaml|compose\.e2ee\.yaml[^.]*(without|no)\s+E2EE/i.test(all)) f.push('R12: the README does not say that accounts without E2EE drop compose.e2ee.yaml');
	if (!/recommend[^.]*E2EE|E2EE[^.]*recommend/i.test(all)) f.push('R12: the README does not recommend turning E2EE on');
	// R13
	for (const [name, re] of [['198.18.0.0/15', /198\.18\.0\.0\/15/], ['Clash', /\bClash\b/], ['sing-box', /sing-box/], ['Surge', /\bSurge\b/], ['fake-IP DNS', /fake[- ]IP/i]] as const) if (!re.test(all)) f.push(`R13: the README does not name ${name} (the fake-IP DNS note)`);
	if (!/(BACKEND_SUBNET[^.]*FRONTEND_SUBNET|FRONTEND_SUBNET[^.]*BACKEND_SUBNET)/.test(all) || !/fake[- ]IP[^.]*overrid|overrid[^.]*fake[- ]IP|198\.18\.0\.0\/15[^.]*overrid/i.test(all)) f.push('R13: the README does not tell fake-IP DNS users to override BACKEND_SUBNET and FRONTEND_SUBNET');
	// R14
	if (!/geo-?location/i.test(all) || !text.split(/(?<=[.!?])\s+/).some(s => /geo-?location/i.test(s) && /web app|web UI/i.test(s) && /headless/i.test(s) && /\b(neither|not|never|no)\b/i.test(s))) f.push('R14: no sentence says that neither the web app nor the headless service saves geolocation with notes');
	// R11
	const health = section(/unhealthy|health/i);
	if (health === undefined) f.push('R11: no section on the healthcheck (unhealthy)');
	else {
		for (const [name, re] of [['degraded', /degraded/], ['stalled', /stalled/], ['stopping', /stopping/], ['/status', /\/status\b/], ['that a down Joplin Server is not unhealthy', /Joplin Server[^.]*not[^.]*unhealthy|not unhealthy[^.]*Joplin Server/i], ['podman --health-on-failure', /health-on-failure/], ['quadlet HealthOnFailure=', /HealthOnFailure/], ['docker autoheal', /autoheal/]] as const) if (!re.test(health)) f.push(`R11: the healthcheck section does not name ${name}`);
	}
	return f;
};
