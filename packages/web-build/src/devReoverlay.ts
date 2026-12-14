// `web-build dev-reoverlay <dist>` (M2-AC34; ADR-0010 F4): for development loops only. On a dist `overlay` already processed it
// re-applies the overlay's CSS and regenerates source.html (with the generator `overlay` uses, so the output is byte-identical
// to `overlay`'s at the same HEAD and dirty state), then adds the development marker that `package` refuses. Nothing else is
// touched. It is never called from `build` or `package`.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { OverlayConfig } from './overlay.ts';
import { devMarkerFile, devMarkerText } from './sourceOfferCheck.ts';
import { requireDirectory } from './tree.ts';

const cssName = 'notestead-overlay.css';
const sourceName = 'source.html';

export interface DevOverlayContext {
	config: OverlayConfig;
	baseDir: string;
	templates: Record<string, (dist: string) => string>;
}

export const devOverlayRefusal = (dist: string): string | null => {
	const missing = [cssName, sourceName].filter(name => !existsSync(join(dist, name)));
	return missing.length === 0
		? null
		: `${dist} was not overlaid (${missing.join(' and ')} missing); run \`overlay\` on it first. dev-reoverlay only refreshes an overlaid dist and changed nothing`;
};

export const devOverlay = (dist: string, context: DevOverlayContext): string[] => {
	requireDirectory(dist, 'dist');
	const refusal = devOverlayRefusal(dist);
	if (refusal !== null) throw new Error(refusal);
	const cssRule = context.config.rules.find(rule => rule.path === cssName && rule.action === 'generate' && rule.source !== undefined);
	const sourceRule = context.config.rules.find(rule => rule.path === sourceName && rule.action === 'generate' && rule.template !== undefined);
	if (!cssRule?.source || !sourceRule?.template) throw new Error(`overlay.json has no generate rule for ${cssName} (source) and ${sourceName} (template); dev-reoverlay cannot refresh them`);
	const template = context.templates[sourceRule.template];
	if (!template) throw new Error(`unknown template ${JSON.stringify(sourceRule.template)}`);
	// Everything is computed before the first write.
	const css = readFileSync(join(context.baseDir, ...cssRule.source.split('/')));
	const html = Buffer.from(template(dist), 'utf8');
	writeFileSync(join(dist, cssName), css);
	writeFileSync(join(dist, sourceName), html);
	writeFileSync(join(dist, devMarkerFile), devMarkerText);
	return [`rewrote ${cssName} from ${cssRule.source}`, `regenerated ${sourceName}`, `wrote the development marker ${devMarkerFile}`];
};
