// `corepack yarn release:assets --version <V> --commit <40-hex> --bundle <web-bundle-<web tag>.tar.zst> --out <dir> [--asset <file>]...`
// (M5-S3 seam R4; M5-AC6; ADR-0006 R-M5-S1 §8, R-M5-S3 §4): writes the release's assets into <dir>: the bundle renamed to
// notestead-web-bundle-<V>-joplin<web tag without v>.tar.zst (same bytes), each --asset by its base name, SOURCE.md (the AGPL source
// offer) and SHA256SUMS over all of them (sha256sum format, sorted, not listing itself). Exit 1: a bundle built for another web tag.
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { canonicalRepo, Finding, Usage, one, parseArgs, parseVersion, readPin, run, unofficialNotice } from './common.ts';

const sha256 = (data: Buffer): string => createHash('sha256').update(data).digest('hex');

run('release:assets', () => {
	const p = parseArgs(process.argv.slice(2), ['--version', '--commit', '--bundle', '--out', '--asset']);
	if (p.positional.length > 0) throw new Usage(`unexpected argument ${JSON.stringify(p.positional[0])}`);
	const version = parseVersion(one(p, '--version')).text;
	const commit = one(p, '--commit') as string;
	if (!/^[0-9a-f]{40}$/.test(commit)) throw new Usage(`--commit ${JSON.stringify(commit)} is not a full 40-hex SHA`);
	const bundle = resolve(one(p, '--bundle') as string);
	const out = resolve(one(p, '--out') as string);
	if (!existsSync(bundle)) throw new Usage(`--bundle ${bundle} does not exist`);
	const assets = (p.flags.get('--asset') ?? []).map(a => resolve(a));
	for (const a of assets) if (!existsSync(a)) throw new Usage(`--asset ${a} does not exist`);
	const pin = readPin();
	const expected = `web-bundle-${pin.web.tag}.tar.zst`;
	if (basename(bundle) !== expected) throw new Finding(`release:assets: the bundle is named ${basename(bundle)}, expected ${expected} (the bundle of the pinned web tag ${pin.web.tag})`);
	const names = [`notestead-web-bundle-${version}-joplin${pin.web.tag.replace(/^v/, '')}.tar.zst`, ...assets.map(a => basename(a)), 'SOURCE.md', 'SHA256SUMS'];
	if (new Set(names).size !== names.length) throw new Usage(`two assets would have the same name: ${names.join(', ')}`);
	mkdirSync(out, { recursive: true });
	if (readdirSync(out).length > 0) throw new Usage(`--out ${out} is not empty`);
	copyFileSync(bundle, join(out, names[0]));
	for (const a of assets) copyFileSync(a, join(out, basename(a)));
	const upstream = pin.web.repo.replace(/\.git$/, '');
	writeFileSync(join(out, 'SOURCE.md'), [
		`# Source of Notestead ${version}`,
		'',
		`${unofficialNotice}. Licensed under AGPL-3.0-or-later.`,
		'',
		'This is the source offer (AGPL section 13) for the files of this release.',
		'',
		`- Source: ${canonicalRepo}`,
		`- Release tag: v${version}`,
		`- Commit: ${commit} (${canonicalRepo}/tree/${commit})`,
		`- License: AGPL-3.0-or-later (the LICENSE file at that commit)`,
		`- Patches to upstream, if any: patches/ at that commit`,
		'',
		'The web bundle is built from upstream Joplin at a pinned commit, with our overlay:',
		'',
		`- Upstream: ${upstream}`,
		`- Pinned tag ${pin.web.tag}, commit ${pin.web.commit} (${upstream}/tree/${pin.web.commit})`,
		'',
	].join('\n'));
	const sums = readdirSync(out).filter(f => f !== 'SHA256SUMS').sort().map(f => `${sha256(readFileSync(join(out, f)))}  ${f}`);
	writeFileSync(join(out, 'SHA256SUMS'), `${sums.join('\n')}\n`);
	return `release:assets: wrote ${names.join(', ')} to ${out}`;
});
