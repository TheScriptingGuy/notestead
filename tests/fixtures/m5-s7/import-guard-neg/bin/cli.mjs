#!/usr/bin/env node
// Part of the import-guard NEG fixture (docs/test-plans/M5-S7.md ig02): a bin, scanned like src. Never run.
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
export const resolved = require.resolve('dev-only-dep'); // FLAGGED: only in devDependencies
