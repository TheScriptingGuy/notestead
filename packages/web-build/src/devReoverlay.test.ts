import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { devOverlay, devOverlayRefusal } from './devReoverlay.ts';
import { applyOverlay, parseOverlayConfig } from './overlay.ts';
import { devMarkerFile } from './sourceOfferCheck.ts';
import { distFixture, removeTempDirs, tempDir, writeFiles } from './testing/fixtures.ts';

const config = parseOverlayConfig({
	rules: [
		{ path: 'notestead-overlay.css', action: 'generate', source: 'overlay/style.css' },
		{ path: 'source.html', action: 'generate', template: 'sourceOffer' },
	],
});

const setup = (): { baseDir: string; version: { n: number }; context: Parameters<typeof devOverlay>[1] } => {
	const baseDir = tempDir('base');
	writeFiles(baseDir, { 'overlay/style.css': 'a { color: red; }\n' });
	const version = { n: 1 };
	return { baseDir, version, context: { config, baseDir, templates: { sourceOffer: () => `<html>offer ${version.n}</html>\n` } } };
};

describe('devOverlay', () => {
	afterAll(removeTempDirs);

	test('refuses a dist overlay has not processed and changes nothing', () => {
		const dist = distFixture();
		const before = readdirSync(dist).sort();
		const { context } = setup();
		expect(devOverlayRefusal(dist)).toMatch(/was not overlaid/);
		expect(() => devOverlay(dist, context)).toThrow(new RegExp(`${dist}.*not overlaid`));
		expect(readdirSync(dist).sort()).toEqual(before);
	});

	test('rewrites the CSS and source.html with the overlay\'s own generators and adds the marker; nothing else changes', () => {
		const dist = distFixture();
		const { context, version } = setup();
		applyOverlay(dist, config, context);
		const index = readFileSync(join(dist, 'index.html'), 'utf8');
		writeFileSync(join(context.baseDir, 'overlay', 'style.css'), 'a { color: blue; }\n');
		version.n = 2;
		devOverlay(dist, context);
		expect(readFileSync(join(dist, 'notestead-overlay.css'), 'utf8')).toBe('a { color: blue; }\n');
		expect(readFileSync(join(dist, 'source.html'), 'utf8')).toBe('<html>offer 2</html>\n');
		expect(existsSync(join(dist, devMarkerFile))).toBe(true);
		expect(readFileSync(join(dist, 'index.html'), 'utf8')).toBe(index);
		// Running it again is fine.
		devOverlay(dist, context);
	});
});
