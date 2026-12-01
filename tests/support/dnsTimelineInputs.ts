// Reads the stack inputs of the DNS-2 timeline from artifact or results directories (shared by tests/harness/tools/dns-timeline.ts
// and dns2-gate.ts): a stack is a directory that holds a dns-watch probe log (`*_dns-watch_1.log` of a compose stack, or
// `nst-*-dnswatch-*.log` of a contract probe), with its `podman-events.jsonl`, `web-resolv.conf` and the `*_web_1.log` beside it.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { runnerOfPath, stackOfPath } from './dnsTimeline.ts';
import type { StackInput } from './dnsTimeline.ts';

const probeLogName = /(_dns-watch_1\.log|^nst-.*-dnswatch-.*\.log)$/;

export const walkFiles = function* (dir: string): Generator<string> {
	for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
		const path = join(dir, entry.name);
		if (entry.isDirectory()) yield* walkFiles(path);
		else yield path;
	}
};

// Throws when a directory cannot be read.
export const collectTimelineInputs = (dirs: string[]): StackInput[] => {
	const inputs: StackInput[] = [];
	for (const dir of dirs) {
		const files = [...walkFiles(dir)];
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
	return inputs;
};
