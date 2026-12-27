// `check:image sbom <spdx.json | oci-archive> --workspace <name> [--platform linux/<arch>]` (M5-S2 seam I1; ADR-0006 R-M5 §3, C-P3;
// M5.md M5-AC5): the SBOM lists the workspace's whole production dependency closure from yarn.lock. Tag M5-AC5 (closure).
// The closure: the workspace's `dependencies` and `optionalDependencies`, each resolved through yarn.lock, following `workspace:`
// dependencies the same way; a registry package whose yarn.lock `conditions` exclude linux on the platform's CPU is not installed there.
// Packages the SBOM lists beyond the closure (the base image's) pass. Node's type stripping runs it: erasable syntax only.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { UsageError, repoRoot } from './common.ts';
import { openArchive, platformName } from './image-oci.ts';

interface LockEntry {
	version?: string;
	resolution: string;
	dependencies?: Record<string, string>;
	conditions?: string;
}

export interface ClosurePackage {
	name: string;
	version: string;
}

const nameOf = (locator: string): string => {
	const at = locator.indexOf('@', locator.startsWith('@') ? 1 : 0);
	return at < 0 ? locator : locator.slice(0, at);
};

const allowed = (conditions: string | undefined, cpu: string): boolean => {
	if (!conditions) return true;
	return conditions.split('&').map(t => t.trim()).every(term => {
		const [key, value] = term.split('=').map(x => x.trim());
		if (key === 'os') return value === 'linux';
		if (key === 'cpu') return value === cpu;
		if (key === 'libc') return value === 'glibc';
		return true;
	});
};

const descriptorOf = (name: string, range: string): string => (/^(npm|patch|workspace|file|link|portal|git|http|https|exec):/.test(range) ? `${name}@${range}` : `${name}@npm:${range}`);

export const productionClosure = (workspace: string, cpu: 'arm64' | 'x64', root: string = repoRoot): ClosurePackage[] => {
	const lock = parse(readFileSync(join(root, 'yarn.lock'), 'utf8')) as Record<string, LockEntry>;
	const byDescriptor = new Map<string, LockEntry>();
	for (const [keys, entry] of Object.entries(lock)) {
		if (keys === '__metadata') continue;
		for (const k of keys.split(',').map(s => s.trim())) byDescriptor.set(k, entry);
	}
	const start = [...byDescriptor.values()].find(e => e.resolution.startsWith(`${workspace}@workspace:`));
	if (!start) throw new UsageError(`yarn.lock has no workspace ${JSON.stringify(workspace)}`);
	const out = new Map<string, ClosurePackage>();
	const seen = new Set<string>();
	const queue = [start];
	while (queue.length > 0) {
		const entry = queue.shift() as LockEntry;
		if (seen.has(entry.resolution)) continue;
		seen.add(entry.resolution);
		let deps = Object.entries(entry.dependencies ?? {});
		const ws = /@workspace:(.+)$/.exec(entry.resolution);
		if (ws) {
			const manifest = JSON.parse(readFileSync(join(root, ws[1] === '.' ? '' : ws[1], 'package.json'), 'utf8')) as { dependencies?: Record<string, string>; optionalDependencies?: Record<string, string> };
			const prod = new Set([...Object.keys(manifest.dependencies ?? {}), ...Object.keys(manifest.optionalDependencies ?? {})]);
			deps = deps.filter(([name]) => prod.has(name));
		} else {
			if (!allowed(entry.conditions, cpu)) continue;
			const name = nameOf(entry.resolution);
			out.set(`${name}@${entry.version ?? ''}`, { name, version: entry.version ?? '' });
		}
		for (const [name, range] of deps) {
			const next = byDescriptor.get(descriptorOf(name, range));
			if (!next) throw new Error(`yarn.lock has no entry for ${descriptorOf(name, range)} (a dependency of ${entry.resolution})`);
			queue.push(next);
		}
	}
	return [...out.values()].sort((a, b) => (`${a.name}@${a.version}` < `${b.name}@${b.version}` ? -1 : 1));
};

interface SpdxDocument {
	spdxVersion?: string;
	packages?: { externalRefs?: { referenceType?: string; referenceLocator?: string }[] }[];
}

export const npmPackages = (doc: SpdxDocument): Set<string> => {
	const out = new Set<string>();
	for (const p of doc.packages ?? []) {
		for (const r of p.externalRefs ?? []) {
			const m = r.referenceType === 'purl' ? /^pkg:npm\/(.+)@([^@?#]+)(?:[?#].*)?$/.exec(r.referenceLocator ?? '') : null;
			if (m) out.add(`${decodeURIComponent(m[1])}@${decodeURIComponent(m[2])}`);
		}
	}
	return out;
};

const hostCpu = (): 'arm64' | 'x64' => (process.arch === 'arm64' ? 'arm64' : 'x64');

export const checkClosure = (target: string, workspace: string, platform: string | undefined): string[] => {
	const wanted = platform ?? `linux/${process.arch === 'arm64' ? 'arm64' : 'amd64'}`;
	if (!/^linux\/(amd64|arm64)$/.test(wanted)) throw new UsageError(`--platform must be linux/amd64 or linux/arm64, not ${JSON.stringify(wanted)}`);
	const cpu = wanted === 'linux/arm64' ? 'arm64' : wanted === 'linux/amd64' ? 'x64' : hostCpu();
	let doc: SpdxDocument | undefined;
	let text: string | undefined;
	try {
		text = readFileSync(target, 'utf8');
	} catch {
		throw new UsageError(`${target} cannot be read`);
	}
	if (text.trimStart().startsWith('{')) {
		try {
			doc = JSON.parse(text) as SpdxDocument;
		} catch {
			throw new UsageError(`${target} is not JSON`);
		}
		if (typeof doc.spdxVersion !== 'string' || !Array.isArray(doc.packages)) throw new UsageError(`${target} is not an SPDX JSON document (no spdxVersion and packages)`);
	} else {
		const archive = openArchive(target);
		const image = archive.images.find(i => platformName(i.platform) === wanted);
		if (!image) return [`M5-AC5 (closure): the archive has no ${wanted} image to read an SBOM from`];
		const statement = archive.attestations.filter(a => a.forDigest === image.manifestDigest).flatMap(a => a.statements)
			.find(s => (s.predicateType === 'https://spdx.dev/Document' || s.predicateType.startsWith('https://spdx.dev/Document/')) && s.subjectDigests.includes(image.manifestDigest));
		if (!statement) return [`M5-AC5 (closure): the ${wanted} image has no SPDX SBOM attestation bound to its manifest`];
		doc = statement.predicate() as SpdxDocument;
	}
	const listed = npmPackages(doc);
	return productionClosure(workspace, cpu).filter(p => !listed.has(`${p.name}@${p.version}`))
		.map(p => `M5-AC5 (closure): the ${wanted} SBOM lacks ${p.name}@${p.version}, part of the ${workspace} production closure in yarn.lock`);
};
