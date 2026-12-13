// SPDX-License-Identifier: AGPL-3.0-or-later
// The committed page script (deploy/web/tool/app/js/) is exactly what `build:tool` generates from the sources, and the page's
// static text matches the library's cap. The `web` image is built from deploy/web only, so a stale copy would ship old code.
import { describe, expect, test } from '@jest/globals';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { buildTool } from '../bin/toolBuild.ts';
import { MAX_INPUT_BYTES } from './index.ts';

const root = join(__dirname, '..', '..', '..');
const committed = join(root, 'deploy', 'web', 'tool', 'app');

describe('the plugin-repack page assets', () => {
	test('the committed js/ equals a fresh build (run `corepack yarn workspace plugin-repack build:tool` after any change to the library, the page script, the pin or the version)', () => {
		const built = buildTool(root);
		expect(readdirSync(join(committed, 'js')).sort()).toEqual(built.map(f => f.name).sort());
		for (const file of built) expect({ file: file.name, same: readFileSync(join(committed, 'js', file.name), 'utf8') === file.content }).toEqual({ file: file.name, same: true });
	});

	test('the page states the size cap', () => {
		expect(MAX_INPUT_BYTES / 1024 / 1024).toBe(128);
		expect(readFileSync(join(committed, 'index.html'), 'utf8')).toContain('128 MiB');
	});

	test('the page loads exactly one script, a module under its own prefix', () => {
		const html = readFileSync(join(committed, 'index.html'), 'utf8');
		expect([...html.matchAll(/<script\b[^>]*>/gi)].map(m => m[0])).toEqual(['<script type="module" src="js/page.js">']);
	});
});
