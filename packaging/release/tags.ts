// `corepack yarn release:tags --version <V> [--previous-version <P> --previous-minor <M>] [--pin <file>]` (M5-S3 seam R3; M5-AC12;
// ADR-0006 "Image tags" and "Bump rule (D7)"). Prints one JSON object {version, prerelease, imageTags, npmDistTag}.
//   X.Y.Z    -> X.Y.Z, X.Y.Z-joplin<minor>, X.Y, joplin<minor>, latest (and X from 1.0); npm `latest`.
//   X.Y.Z-rc.N -> only that exact tag; prerelease; npm `next`.
// The Joplin minor is the pin's. With the previous release's version and its `joplin.minor` label, a changed Joplin minor needs a MINOR
// bump while 0.x and a MAJOR bump from 1.0 (D7): otherwise exit 1 with `M5-AC12 (bump): ...`. An rc is judged by its X.Y.Z.
import { Finding, Usage, one, parseArgs, parseVersion, readPin, run } from './common.ts';

run('release:tags', () => {
	const p = parseArgs(process.argv.slice(2), ['--version', '--previous-version', '--previous-minor', '--pin']);
	if (p.positional.length > 0) throw new Usage(`unexpected argument ${JSON.stringify(p.positional[0])}`);
	const v = parseVersion(one(p, '--version'));
	const previous = one(p, '--previous-version', false);
	const previousMinor = one(p, '--previous-minor', false);
	if ((previous === undefined) !== (previousMinor === undefined)) throw new Usage('--previous-version and --previous-minor go together');
	const minor = readPin(one(p, '--pin', false)).minor;
	if (!/^\d+\.\d+$/.test(minor)) throw new Usage(`the pin's minor ${JSON.stringify(minor)} is not X.Y`);
	if (previous !== undefined && previousMinor !== undefined) {
		const prev = parseVersion(previous);
		const cmp = (a: typeof v, b: typeof v): number => a.major - b.major || a.minor - b.minor || a.patch - b.patch;
		if (cmp(v, prev) <= 0) throw new Finding(`M5-AC12 (bump): ${v.text} is not newer than the previous release ${prev.text}`);
		if (previousMinor !== minor) {
			const need = prev.major >= 1 ? 'MAJOR' : 'MINOR';
			const got = v.major !== prev.major ? 'MAJOR' : v.minor !== prev.minor ? 'MINOR' : 'PATCH';
			const ok = prev.major >= 1 ? got === 'MAJOR' : got === 'MAJOR' || got === 'MINOR';
			if (!ok) throw new Finding(`M5-AC12 (bump): the Joplin minor changes from ${previousMinor} to ${minor}, which needs a ${need} bump${prev.major >= 1 ? ' from 1.0' : ' while 0.x'}, but ${prev.text} to ${v.text} is a ${got} bump`);
		}
	}
	if (v.rc !== undefined) return JSON.stringify({ version: v.text, prerelease: true, imageTags: [v.text], npmDistTag: 'next' });
	const xyz = `${v.major}.${v.minor}.${v.patch}`;
	const imageTags = [xyz, `${xyz}-joplin${minor}`, `${v.major}.${v.minor}`, ...(v.major >= 1 ? [String(v.major)] : []), `joplin${minor}`, 'latest'];
	return JSON.stringify({ version: v.text, prerelease: false, imageTags, npmDistTag: 'latest' });
});
