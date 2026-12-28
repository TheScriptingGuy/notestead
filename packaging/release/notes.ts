// `corepack yarn release:notes --version <V> --digest web=sha256:<64> --digest headless=sha256:<64> [--pin <file>]` (M5-S3 seam R5; M5-AC6;
// channels.md §6; the M5-S4 rollback runbook pins the digests listed here). Prints the Markdown the release job appends to
// release-please's notes: the one upstream line, and both images by digest.
import { registryPrefix, Usage, one, parseArgs, parseVersion, readPin, run, unofficialNotice } from './common.ts';

run('release:notes', () => {
	const p = parseArgs(process.argv.slice(2), ['--version', '--digest', '--pin']);
	if (p.positional.length > 0) throw new Usage(`unexpected argument ${JSON.stringify(p.positional[0])}`);
	const version = parseVersion(one(p, '--version')).text;
	const digests = new Map<string, string>();
	for (const d of p.flags.get('--digest') ?? []) {
		const m = /^(web|headless)=(sha256:[0-9a-f]{64})$/.exec(d);
		if (!m) throw new Usage(`--digest ${JSON.stringify(d)} is not web=sha256:<64 hex> or headless=sha256:<64 hex>`);
		if (digests.has(m[1])) throw new Usage(`--digest ${m[1]} given twice`);
		digests.set(m[1], m[2]);
	}
	for (const kind of ['web', 'headless']) if (!digests.has(kind)) throw new Usage(`--digest ${kind}=sha256:<64 hex> is required`);
	const pin = readPin(one(p, '--pin', false));
	const server = pin.server.image.replace(/^docker\.io\//, '');
	return [
		`Upstream: web \`${pin.web.tag}\` (\`${pin.web.commit.slice(0, 9)}\`), CLI \`${pin.cli.version}\`, tested with \`${server}:${pin.server.tag}\`, syncVersion ${pin.syncVersion}`,
		'',
		`Images of ${version} (multi-arch, by index digest):`,
		'',
		`- \`${registryPrefix}web@${digests.get('web')}\``,
		`- \`${registryPrefix}headless@${digests.get('headless')}\``,
		'',
		`${unofficialNotice}.`,
	].join('\n');
});
