// M5-S7 load recorder (docs/test-plans/M5-S7.md, pk05 and nc01–nc03; tests/support/npmPackage.ts). Loaded with
// `node --no-experimental-strip-types --import <this file> <bin>`: a synchronous resolve hook (module.registerHooks, Node >= 22.15)
// records the URL of every module the process resolves, ESM and require() alike, and writes them, one per line, to the file named by
// NST_LOAD_LOG when the process exits (a crash included). It never changes a resolution or a source: it is not a TypeScript loader.
import { registerHooks } from 'node:module';
import { appendFileSync } from 'node:fs';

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
				// A module that cannot be resolved is recorded by its specifier, so the failure is visible in the log.
				seen.add(`unresolved:${specifier}`);
				throw error;
			}
		},
	});
	process.on('exit', () => {
		appendFileSync(log, `${[...seen].join('\n')}\n`);
	});
}
