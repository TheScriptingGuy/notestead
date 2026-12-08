// FLAKE-1 S1 hardening (docs/test-plans/FLAKE-1.md D7, FL1-U06): a `spawnSync` with a `timeout` stops its child with `killSignal`, which defaults to
// SIGTERM. A child that ignores SIGTERM (a blocked `podman`, a wedged CLI) then outlives the timeout and `spawnSync` does not return: the 90-minute
// S1 hang of WO-F1b. So every call in tests/** that sets a `timeout` sets `killSignal: 'SIGKILL'` too. sk-01 reads the sources; sk-02 proves the
// mechanism on this Node with a child that ignores SIGTERM and exits by itself after 6 s (so no run can hang).
import { spawnSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, test } from '@jest/globals';
import ts from 'typescript';

const testsRoot = join(__dirname, '..', '..');
const repoRoot = join(testsRoot, '..');

const sourceFiles = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
	if (entry.name === 'node_modules') return [];
	const path = join(dir, entry.name);
	if (entry.isDirectory()) return sourceFiles(path);
	return /\.m?ts$/.test(entry.name) && !entry.name.endsWith('.d.ts') ? [path] : [];
});

const propertyName = (p: ts.ObjectLiteralElementLike): string | undefined => (p.name && (ts.isIdentifier(p.name) || ts.isStringLiteral(p.name)) ? p.name.text : undefined);

// every `spawnSync(...)` call (a bare identifier or a property access) with an object-literal argument that has `timeout` but no `killSignal: 'SIGKILL'`
const offenders = (): string[] => {
	const found: string[] = [];
	for (const file of sourceFiles(testsRoot)) {
		const source = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true);
		const visit = (node: ts.Node): void => {
			if (ts.isCallExpression(node)) {
				const callee = node.expression;
				const isSpawnSync = (ts.isIdentifier(callee) && callee.text === 'spawnSync') || (ts.isPropertyAccessExpression(callee) && callee.name.text === 'spawnSync');
				if (isSpawnSync) {
					for (const arg of node.arguments) {
						if (!ts.isObjectLiteralExpression(arg)) continue;
						if (!arg.properties.some(p => propertyName(p) === 'timeout')) continue;
						const kill = arg.properties.find(p => propertyName(p) === 'killSignal');
						const ok = kill !== undefined && ts.isPropertyAssignment(kill) && ts.isStringLiteral(kill.initializer) && kill.initializer.text === 'SIGKILL';
						if (!ok) found.push(`${relative(repoRoot, file)}:${source.getLineAndCharacterOfPosition(node.getStart()).line + 1}`);
					}
				}
			}
			ts.forEachChild(node, visit);
		};
		visit(source);
	}
	return found;
};

describe('spawnSync timeouts kill (FLAKE-1 S1)', () => {
	test('sk-01 guard: every spawnSync with a timeout in tests/** also sets killSignal: \'SIGKILL\'', () => {
		// the failure lists every offender as path:line
		expect(offenders()).toEqual([]);
	});

	// The child ignores SIGTERM and exits by itself after 6 s.
	const child = ['-e', 'process.on(\'SIGTERM\', () => {}); setTimeout(() => process.exit(0), 6000)'];

	test('sk-02 mechanism: SIGTERM does not bound spawnSync, SIGKILL does', () => {
		// the SIGTERM options are passed by name on purpose: sk-01 reads object literals only, and this call is the control, not a call site
		const termOptions = { timeout: 2000, killSignal: 'SIGTERM' as const };
		const t0 = Date.now();
		spawnSync(process.execPath, child, termOptions);
		const termMs = Date.now() - t0;
		// with SIGTERM the child outlives the timeout and spawnSync waits for it
		expect(termMs).toBeGreaterThanOrEqual(5500);

		const t1 = Date.now();
		const killed = spawnSync(process.execPath, child, { timeout: 2000, killSignal: 'SIGKILL' });
		const killMs = Date.now() - t1;
		// with SIGKILL spawnSync returns at the timeout
		expect(killMs).toBeLessThan(5000);
		expect(killed.signal).toBe('SIGKILL');
	}, 30_000);
});
