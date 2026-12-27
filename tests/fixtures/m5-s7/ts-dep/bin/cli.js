#!/usr/bin/env node
// M5-S7 NEG fixture nc02 (docs/test-plans/M5-S7.md): the bin itself is JavaScript, but it needs a TypeScript module.
import { usage } from './usage.ts';

process.stdout.write(`${usage}\n`);
