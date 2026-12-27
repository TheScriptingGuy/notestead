// Part of the import-guard NEG fixture (docs/test-plans/M5-S7.md ig02): a test file, which the guard skips (test files never ship).
import { b } from 'dev-only-dep';

export const used = [b];
