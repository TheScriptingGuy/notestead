// Rule (f)'s load recorder (M5-S1; ADR-0006 R-M5-S7 §8). Loaded as `node --no-experimental-strip-types --import <this file> <bin>`: a
// synchronous resolve hook (module.registerHooks, Node >= 22.15) records the URL of every module the process resolves, ESM and require()
// alike, and writes them, one per line, to the file named by NST_LOAD_LOG when the process exits (a crash included). The gate then names
// every TypeScript source the bin needed. It never changes a resolution or a source.
import { appendFileSync } from 'node:fs';
import { registerHooks } from 'node:module';

const log = process.env.NST_LOAD_LOG;
const seen = new Set();
if (log) {
	registerHooks({
		resolve(specifier, context, nextResolve) {
			try {
				const resolved = nextResolve(specifier, context);
				seen.add(resolved.url);
				return resolved;
			} catch (error) {
				seen.add(`unresolved:${specifier}`);
				throw error;
			}
		},
	});
	process.on('exit', () => {
		appendFileSync(log, `${[...seen].join('\n')}\n`);
	});
}
