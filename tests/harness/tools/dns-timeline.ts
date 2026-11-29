// The DNS-2 timeline tool (docs/test-plans/DNS-2.md D6 and D7), read-only:
//   node tests/harness/tools/dns-timeline.ts <dir>... [--out <file>]       (default out: test-results/dns-timeline.json)
// Walks each directory for stacks: a directory that holds a dns-watch probe log (`*_dns-watch_1.log` of a compose stack, or
// `nst-*-dnswatch-*.log` of a contract probe), its `podman-events.jsonl` and the `*_web_1.log` of the same directory. Groups
// them per runner (a `test-results-e2e-<runner>` folder name, else NOTESTEAD_RUNNER, else `local`) and prints one JSON
// report: times, durations, series names, test-network addresses and test container names; never a log line.
// Exit 0 with a report (whatever it says), 1 only when an input cannot be read, 2 on usage.
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { buildReport, runnerOfPath, stackOfPath } from '../../support/dnsTimeline.ts';
import type { StackInput } from '../../support/dnsTimeline.ts';

const probeLogName = /(_dns-watch_1\.log|^nst-.*-dnswatch-.*\.log)$/;

const walk = function* (dir: string): Generator<string> {
	for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
		const path = join(dir, entry.name);
		if (entry.isDirectory()) yield* walk(path);
		else yield path;
	}
};

const args = process.argv.slice(2);
const flag = args.indexOf('--out');
if (flag >= 0 && flag + 1 >= args.length) {
	process.stderr.write('usage: dns-timeline.ts <dir>... [--out <file>]\n');
	process.exit(2);
}
const out = flag >= 0 ? args.splice(flag, 2)[1] : 'test-results/dns-timeline.json';
const dirs = args;
if (dirs.length === 0 || dirs.some(d => d.startsWith('-'))) {
	process.stderr.write('usage: dns-timeline.ts <dir>... [--out <file>]\n');
	process.exit(2);
}

const inputs: StackInput[] = [];
try {
	for (const dir of dirs) {
		const files = [...walk(dir)];
		const probes = files.filter(f => probeLogName.test(f.slice(f.lastIndexOf('/') + 1)));
		for (const probe of probes) {
			const where = dirname(probe);
			const siblings = probes.filter(p => dirname(p) === where);
			const eventsFile = join(where, 'podman-events.jsonl');
			const webResolvFile = join(where, 'web-resolv.conf');
			const web = files.filter(f => dirname(f) === where && f.endsWith('_web_1.log'));
			inputs.push({
				runner: runnerOfPath(probe),
				stack: siblings.length > 1 ? `${stackOfPath(probe)}#${probe.slice(probe.lastIndexOf('/') + 1)}` : stackOfPath(probe),
				probe: readFileSync(probe, 'utf8'),
				probeFile: probe.slice(probe.lastIndexOf('/') + 1),
				events: existsSync(eventsFile) ? readFileSync(eventsFile, 'utf8') : '',
				caddy: web.map(f => readFileSync(f, 'utf8')).join('\n'),
				...(existsSync(webResolvFile) ? { webResolv: readFileSync(webResolvFile, 'utf8') } : {}),
			});
		}
	}
} catch (error) {
	process.stderr.write(`dns-timeline: cannot read the input: ${(error as Error).message}\n`);
	process.exit(1);
}

const text = `${JSON.stringify(buildReport(inputs), null, 2)}\n`;
mkdirSync(dirname(out), { recursive: true });
writeFileSync(out, text);
process.stdout.write(text);
