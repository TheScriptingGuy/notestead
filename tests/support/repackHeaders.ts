// The header rules of /tools/plugin-repack/ (ADR-0011 decision 1; docs/test-plans/M2-S12a.md M2-AC22-C05, M2-AC26-C01, rpk-h-01):
// every response carries exactly one Content-Security-Policy, equal to ADR-0011's string, and never Clear-Site-Data (it would
// also delete the web app's local profile). Pure; the contract tests feed it every response they saw, in both modes.
export const repackCsp = 'default-src \'none\'; script-src \'self\'; style-src \'self\'; img-src \'self\' data: blob:; connect-src \'none\'; form-action \'none\'; frame-ancestors \'none\'; base-uri \'none\'';

export interface SeenResponse {
	// what to name in a problem, for example `GET /tools/plugin-repack/ (off)`
	label: string;
	headers: Record<string, string | string[] | undefined>;
}

const lookup = (headers: SeenResponse['headers'], name: string): (string | string[])[] =>
	Object.entries(headers).filter(([k, v]) => k.toLowerCase() === name.toLowerCase() && v !== undefined).map(([, v]) => v as string | string[]);

export const repackHeaderProblems = (responses: SeenResponse[]): string[] => {
	const problems: string[] = [];
	for (const r of responses) {
		if (lookup(r.headers, 'clear-site-data').length > 0) problems.push(`${r.label}: carries Clear-Site-Data`);
		const csp = lookup(r.headers, 'content-security-policy').flatMap(v => (Array.isArray(v) ? v : [v]));
		if (csp.length === 0) problems.push(`${r.label}: no Content-Security-Policy`);
		else if (csp.length > 1) problems.push(`${r.label}: ${csp.length} Content-Security-Policy headers`);
		// Node joins a repeated header with ", ", so a second policy shows as a different value here.
		else if (csp[0] !== repackCsp) problems.push(`${r.label}: Content-Security-Policy is ${JSON.stringify(csp[0])}, not ADR-0011's`);
	}
	return problems;
};
