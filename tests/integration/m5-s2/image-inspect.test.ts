// M5-S2 the inspect step on one image (docs/test-plans/M5-S2.md; M5.md M5-AC4 "non-root … no secrets (secret scan step)", NEG "a
// fixture image with USER root fails the inspect step"; M5-AC5 (R-M5 §1) "the OCI labels we set win over the base image's", NEG
// "an image whose source/licenses label is Caddy's fails the inspect step").
//   `corepack yarn check:image inspect <web|headless> <oci-archive> --base <base oci-archive>` (seam I1; tags M5-AC4 (non-root),
//   M5-AC4 (secrets), M5-AC5 (base-labels); exit 0 pass, 1 findings, 64 usage).
// Each NEG is the passing base with one change and must fail with exactly that rule's tag, naming the cause.
//   in00  control: the web image (USER 65532:65532, our labels over every Caddy label) against the Caddy base passes.
//   in01  control: the headless image (USER 1000:1000) against the node base passes.
//   nr01  NEG USER unset, '', root, 0, 0:0, root:1000, 0:1000, and the name node (Q10: a numeric non-zero UID is required) fail
//         (non-root), naming the user. nr-ctl control: 1000:1000, 65532, 1000:0 pass.
//   se01  NEG a secret anywhere in the image fails (secrets), naming the file (or the Env entry, or the history step) and never
//         echoing the secret: a .env file, an OpenSSH private key, an npm token in .npmrc, a GitHub token in a JSON file, an AWS
//         access key id, a private key in a lower layer that an upper layer deletes, a GitHub token in Env, an npm token in a build
//         step of the history. se-ctl control: a README naming a password variable, NODE_ENV in Env, and a public certificate pass.
//   bl01  NEG (web) the source label is Caddy's; bl02 NEG the licenses label is Caddy's; bl03 NEG the title, bl04 NEG the vendor
//         label is inherited from Caddy (Q2, provisional strict reading): (base-labels), naming the label.
//   us01  usage: no --base, an unknown kind, an unknown subcommand exit 64.
// Secrets are built at run time from parts, so no token-shaped string is committed (GitHub push protection, and no real secret).
import { afterAll, describe, expect, jest, test } from '@jest/globals';
import { findings, makeOciArchive, platforms, runCheck, verdict } from '../../support/ociImages.ts';
import type { CheckRun } from '../../support/ociImages.ts';
import { caddyBase, caddyLabels, headlessImage, headlessRef, nodeBase, webImage, webLabels, webRef } from '../../support/m5s2.ts';
import type { FixtureImage } from '../../support/m5s2.ts';
import { scratch } from '../../support/prepublish.ts';

jest.setTimeout(10 * 60_000);

const s = scratch('m5s2-inspect');
const caddy = caddyBase(s);
const node = nodeBase(s);

const web = (f: FixtureImage = {}): CheckRun => runCheck(['inspect', 'web', makeOciArchive(s, { ref: webRef, images: [webImage(f)] }), '--base', caddy]);
const headless = (f: FixtureImage = {}): CheckRun => runCheck(['inspect', 'headless', makeOciArchive(s, { ref: headlessRef, images: [headlessImage(f)] }), '--base', node]);

const expectPass = (c: CheckRun): void => {
	expect({ ...verdict(c), output: c.status === 0 ? '' : c.output }).toEqual({ status: 0, rules: [], output: '' });
};
const expectOnly = (c: CheckRun, rule: string, names: string[] = [], never: string[] = []): void => {
	expect({ ...verdict(c), output: c.rules.length === 1 && c.rules[0] === rule ? '' : c.output }).toEqual({ status: 1, rules: [rule], output: '' });
	const lines = findings(c, rule).join('\n');
	for (const n of names) expect({ rule, names: n, found: lines.includes(n) }).toEqual({ rule, names: n, found: true });
	for (const n of never) expect({ rule, echoes: n.slice(0, 12), found: c.output.includes(n) }).toEqual({ rule, echoes: n.slice(0, 12), found: false });
};

// Token-shaped values, assembled at run time.
const fill = (n: number, seed: string): string => Array.from({ length: n }, (_, i) => 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789'[(i * 7 + seed.charCodeAt(i % seed.length)) % 57]).join('');
const ghToken = `${'gh'}${'p_'}${fill(36, 'm5s2-gh')}`;
const npmToken = `${'np'}${'m_'}${fill(36, 'm5s2-npm')}`;
const awsKey = `${'AK'}${'IA'}${fill(16, 'm5s2-aws').toUpperCase()}`;
const pem = (kind: string): string => `${'-----BEGIN '}${kind}${'-----'}\n${fill(64, kind)}\n${fill(64, `${kind}2`)}\n${'-----END '}${kind}${'-----'}\n`;
const sshKey = pem('OPENSSH PRIVATE KEY');

describe('M5-AC4, M5-AC5 check:image inspect (integration, OCI archives)', () => {
	afterAll(() => s.cleanup());

	test('in00 control: the web image against the Caddy base passes', () => {
		expectPass(web());
	});

	test('in01 control: the headless image against the node base passes', () => {
		expectPass(headless());
	});

	test.each([
		['unset', undefined],
		['empty', ''],
		['root', 'root'],
		['0', '0'],
		['0:0', '0:0'],
		['root:1000', 'root:1000'],
		['0:1000', '0:1000'],
		['the name node (not numeric)', 'node'],
	])('nr01 NEG USER %s fails (non-root), naming the user', (_what, user) => {
		const c = runCheck(['inspect', 'headless', makeOciArchive(s, { ref: headlessRef, images: [{ ...headlessImage(), config: { ...headlessImage().config, user } }] }), '--base', node]);
		expectOnly(c, 'M5-AC4 (non-root)', ['User']);
	});

	test.each(['1000:1000', '65532', '1000:0'])('nr-ctl control: USER %s passes', user => {
		expectPass(headless({ config: { user } }));
	});

	const secretRows: { id: string; what: string; f: FixtureImage; names: string[]; secret: string }[] = [
		{ id: 'se01a', what: 'a .env file', f: { extraLayers: [{ files: { 'app/.env': `JOPLIN_PASSWORD=${fill(20, 'pw')}\n` } }] }, names: ['app/.env'], secret: fill(20, 'pw') },
		{ id: 'se01b', what: 'an OpenSSH private key', f: { extraLayers: [{ files: { 'root/.ssh/id_ed25519': sshKey } }] }, names: ['root/.ssh/id_ed25519'], secret: fill(64, 'OPENSSH PRIVATE KEY') },
		{ id: 'se01c', what: 'an npm token in .npmrc', f: { extraLayers: [{ files: { 'app/.npmrc': `//registry.npmjs.org/:_authToken=${npmToken}\n` } }] }, names: ['app/.npmrc'], secret: npmToken },
		{ id: 'se01d', what: 'a GitHub token in a JSON file', f: { extraLayers: [{ files: { 'app/config/settings.json': JSON.stringify({ token: ghToken }) } }] }, names: ['app/config/settings.json'], secret: ghToken },
		{ id: 'se01e', what: 'an AWS access key id', f: { extraLayers: [{ files: { 'app/aws.txt': `aws_access_key_id = ${awsKey}\n` } }] }, names: ['app/aws.txt'], secret: awsKey },
		{ id: 'se01f', what: 'a private key in a lower layer an upper layer deletes', f: { extraLayers: [{ files: { 'opt/k/key.pem': pem('RSA PRIVATE KEY') } }, { files: { 'opt/marker': 'x\n' }, whiteouts: ['opt/k/key.pem'] }] }, names: ['opt/k/key.pem'], secret: fill(64, 'RSA PRIVATE KEY') },
		{ id: 'se01g', what: 'a GitHub token in Env', f: { config: { env: ['PATH=/usr/bin:/bin', `GITHUB_TOKEN=${ghToken}`] } }, names: ['GITHUB_TOKEN'], secret: ghToken },
		{ id: 'se01h', what: 'an npm token in a build step of the history', f: { config: { history: ['/bin/sh -c #(nop) ADD file:base in /', `RUN |1 NPM_TOKEN=${npmToken} /bin/sh -c corepack yarn install`] } }, names: ['history'], secret: npmToken },
	];

	test.each(secretRows)('$id NEG $what fails (secrets), naming where, never echoing it', ({ f, names, secret }) => {
		expectOnly(headless(f), 'M5-AC4 (secrets)', names, [secret]);
	});

	test('se-ctl control: a README naming a password variable, NODE_ENV in Env and a public certificate pass', () => {
		expectPass(headless({ extraLayers: [{ files: { 'app/docs/SECRETS.md': 'JOPLIN_PASSWORD comes from the joplin_password secret file; never set it here.\n', 'etc/ssl/certs/fixture.pem': pem('CERTIFICATE') } }] }));
	});

	test.each([
		['bl01', 'org.opencontainers.image.source'],
		['bl02', 'org.opencontainers.image.licenses'],
		['bl03', 'org.opencontainers.image.title'],
		['bl04', 'org.opencontainers.image.vendor'],
	])('%s NEG (web) the %s label is the Caddy base\'s, so ours did not win: (base-labels), naming it', (_id, label) => {
		expectOnly(web({ config: { labels: { ...webLabels(), [label]: caddyLabels[label] } } }), 'M5-AC5 (base-labels)', [label]);
	});

	test('us01 usage: no --base, an unknown kind and an unknown subcommand exit 64', () => {
		const archive = makeOciArchive(s, { ref: headlessRef, images: [headlessImage({ platform: platforms.amd64 })] });
		const results = {
			noBase: runCheck(['inspect', 'headless', archive]).status,
			kind: runCheck(['inspect', 'mcp', archive, '--base', node]).status,
			sub: runCheck(['inspekt', 'headless', archive, '--base', node]).status,
		};
		expect(results).toEqual({ noBase: 64, kind: 64, sub: 64 });
	});
});
