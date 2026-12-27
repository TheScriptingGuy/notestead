// NEG fixture for the M5-S7 import guard (docs/test-plans/M5-S7.md ig02). Scanned as text by tests/support/importGuard.ts; never
// installed, resolved or run. Each import says whether the guard must flag it.
import { readFileSync } from 'node:fs'; // allowed: a builtin with the node: prefix
import path from 'path'; // allowed: a builtin without it
import { a } from 'prod-dep'; // allowed: in this workspace's dependencies
import { c } from 'nst-import-guard-fixture/sub'; // allowed: a self-reference
import './local.mjs'; // allowed: relative, inside the workspace
import { b } from 'dev-only-dep'; // FLAGGED: only in devDependencies (the F3 shape)
export { d } from 'never-declared'; // FLAGGED: declared nowhere
import { f } from '../../outside-the-workspace.mjs'; // FLAGGED: a relative import that leaves the workspace
// import { g } from 'commented-out'; (not an import: a comment)

export const deep = () => import('dev-only-dep/deep'); // FLAGGED: a subpath of a devDependency-only name, dynamically
export const used = [readFileSync, path, a, b, c, f];
