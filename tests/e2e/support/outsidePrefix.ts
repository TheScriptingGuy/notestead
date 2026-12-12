// The outside-prefix classifier of M2-AC26 (docs/test-plans/M2-S12a.md I6, ruling R8; unit-tested by osp-01…06). From the tool's
// navigation to the download, every request must be a body-less GET under /tools/plugin-repack/ on the app origin. Outside the
// prefix, the only request allowed is the browser's own update check of the upstream worker, and only in a context that worker
// controls: GET, no body, path equal to the path of the registered worker script (`registration.active.scriptURL`,
// /serviceWorker.bundle.js at the pin, F8) and the request header `Service-Worker: script` (the access log's `updateCheck`).
// data:, blob: and about: URLs are local and ignored. Pure: it judges what the network log and the `web` access log recorded.
export type ContextMode = 'never-controlled' | 'worker-controlled';

export interface ObservedRequest {
	method: string;
	// absolute, or a path on the app origin (the access log has paths only)
	url: string;
	hasBody: boolean;
	// the request carried `Service-Worker: script`
	updateCheck: boolean;
}

export const toolPrefix = '/tools/plugin-repack/';

export const outsidePrefixViolations = (requests: ObservedRequest[], opts: { mode: ContextMode; scriptPath: string; origin: string }): string[] => {
	const violations: string[] = [];
	for (const r of requests) {
		let url: URL;
		try {
			url = new URL(r.url, opts.origin);
		} catch {
			violations.push(`${r.method} ${r.url}: unparsable URL`);
			continue;
		}
		if (['data:', 'blob:', 'about:'].includes(url.protocol)) continue;
		const shown = `${r.method} ${url.origin === opts.origin ? url.pathname : `${url.origin}${url.pathname}`}`;
		if (url.origin !== opts.origin) {
			violations.push(`${shown}: another origin`);
			continue;
		}
		if (url.pathname.startsWith(toolPrefix)) {
			if (r.method !== 'GET') violations.push(`${shown}: only GET is allowed under ${toolPrefix}`);
			else if (r.hasBody) violations.push(`${shown}: has a body`);
			continue;
		}
		if (opts.mode === 'never-controlled') {
			violations.push(`${shown}: outside ${toolPrefix} in a never-controlled context (no exception, not even the worker update check)`);
			continue;
		}
		const why: string[] = [];
		if (r.method !== 'GET') why.push('not a GET');
		if (r.hasBody) why.push('has a body');
		if (url.pathname !== opts.scriptPath) why.push(`not the registered worker script ${opts.scriptPath}`);
		if (!r.updateCheck) why.push('no Service-Worker: script header');
		if (why.length > 0) violations.push(`${shown}: outside ${toolPrefix} and not the worker update check (${why.join(', ')})`);
	}
	return violations;
};
