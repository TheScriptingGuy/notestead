// The `rest-shape` snapshots (ADR-0007 §Contract suites; docs/test-plans/M3-S6.md §Fixtures): the *shape* of each Data API answer we
// use (keys and value types, not values), keyed by a route name such as `GET /notes/:id`. One snapshot file,
// tests/contract/rest-shape/shapes.json, shared by every suite that calls these routes: M3-S6 checks that a direct call to the CLI
// and the same call through the gateway both have the recorded shape (M3-AC11), and M6-AC3's bump gate diffs it.
// The file is written only from DIRECT calls to the pinned CLI, and only when NST_REST_SHAPE_UPDATE=1 (a deliberate re-record, for
// example at a pin bump); otherwise a route missing from it fails the test, so the snapshot never records itself silently.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { repoRoot } from './podman.ts';

export const shapesFile = join(repoRoot, 'tests', 'contract', 'rest-shape', 'shapes.json');
export const updating = (): boolean => process.env.NST_REST_SHAPE_UPDATE === '1';

export type Shape = string | Shape[] | { [key: string]: Shape };

// Keys (sorted) and types; an array is the sorted, de-duplicated list of its elements' shapes ([] when empty).
export const shapeOf = (value: unknown): Shape => {
	if (value === null) return 'null';
	if (Array.isArray(value)) {
		const seen = new Map<string, Shape>();
		for (const v of value) {
			const s = shapeOf(v);
			seen.set(JSON.stringify(s), s);
		}
		return [...seen.keys()].sort().map(k => seen.get(k) as Shape);
	}
	if (typeof value === 'object') {
		const out: Record<string, Shape> = {};
		for (const k of Object.keys(value as object).sort()) out[k] = shapeOf((value as Record<string, unknown>)[k]);
		return out;
	}
	return typeof value;
};

// The shape of an HTTP answer: status, the media type, and the JSON body's shape ('text'/'binary' otherwise).
export interface AnswerShape {
	status: number;
	type: string;
	body: Shape;
}

export const answerShape = (status: number, contentType: string | null, body: Buffer): AnswerShape => {
	const type = (contentType ?? '').split(';')[0].trim();
	if (type === 'application/json') {
		try {
			return { status, type, body: shapeOf(JSON.parse(body.toString('utf8'))) };
		} catch {
			return { status, type, body: 'invalid-json' };
		}
	}
	return { status, type, body: type.startsWith('text/') ? 'text' : 'binary' };
};

const load = (): Record<string, AnswerShape> => (existsSync(shapesFile) ? JSON.parse(readFileSync(shapesFile, 'utf8')) as Record<string, AnswerShape> : {});

// Records a direct call's shape (NST_REST_SHAPE_UPDATE=1 only).
export const recordShape = (route: string, shape: AnswerShape): void => {
	if (!updating()) return;
	const all = load();
	all[route] = shape;
	mkdirSync(dirname(shapesFile), { recursive: true });
	const sorted = Object.fromEntries(Object.keys(all).sort().map(k => [k, all[k]]));
	writeFileSync(shapesFile, `${JSON.stringify(sorted, null, '\t')}\n`);
};

export const snapshotShape = (route: string): AnswerShape => {
	const shape = load()[route];
	if (!shape) throw new Error(`rest-shape: no snapshot for ${route} in ${shapesFile}; record it from direct calls with NST_REST_SHAPE_UPDATE=1`);
	return shape;
};
