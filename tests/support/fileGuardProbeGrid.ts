// The probe grid of the lead's M3-S6b r1 B1 (docs/test-plans/M3-S6.md §M3-S6b r1), kept in the repository for ADR-0003 A16 §5's
// pin-bump review: every request note here goes through upstream's own POST /notes media path at the pin
// (tests/harness/tools/upstream-file-oracle.ts), and unit row fg15 requires the gateway to refuse every one that upstream copies.
// The grid crosses spellings of the scheme with note shapes over the four guarded fields, plus targeted cases (Unicode whitespace
// runs, cross-field joins, non-string values) and A16's class C. Not a list of known bypasses (tests/support/fileGuardBypasses.ts
// is): most cases here are copied by nobody or refused already; the grid is wide so that a pin bump that opens one shows up.
export interface GridCase {
	id: string;
	note: Record<string, unknown>;
}

export const fileGuardProbeGrid = (dir: string, txtName: string, pdfName: string): GridCase[] => {
	const txt = `${dir}/${txtName}`;
	const pdf = `${dir}/${pdfName}`;
	const bs = '\\';
	const out: GridCase[] = [];
	const add = (id: string, note: Record<string, unknown>): void => {
		out.push({ id, note });
	};
	const schemes: Record<string, string> = {
		'plain': 'file://', 'upper': 'FILE://', 'mixed': 'FiLe://',
		'bs-colon': `file${bs}://`, 'bs-slash1': `file:${bs}//`, 'bs-slashes': `file:${bs}/${bs}/`, 'bs-i': `f${bs}ile://`, 'bs-lead': `${bs}file://`,
		'bs-colon-upper': `FILE${bs}://`,
		'pct-e': 'fil%65://', 'pct-colon': 'file%3A//', 'pct-colon-lower': 'file%3a//', 'pct-f': '%66ile://',
		'ent-colon': 'file&colon;//', 'ent-num-colon': 'file&#58;//', 'ent-hex-f': '&#x66;ile://', 'ent-bs': 'file&#92;://',
		'dbl-ent-colon': 'file&amp;colon;//', 'dbl-ent-58': 'file&amp;#58;//', 'dbl-ent-x3a': 'file&amp;#x3a;//', 'tri-ent-colon': 'file&amp;amp;colon;//',
		'nul': 'fi\u0000le://', 'space-lead': ' file://', 'pct20-lead': '%20file://', 'tab-in': 'fi\tle://',
		'two-spaces': 'fi  le://', 'space-nl-space': 'fi \n le://', 'nl': 'fi\nle://',
		'bs-ent-colon': `file${bs}&colon;//`, 'shy': 'fi\u00adle://', 'zwsp': 'fi\u200ble://',
	};
	for (const [k, s] of Object.entries(schemes)) {
		const u = s + txt;
		const p = s + pdf;
		add(`md-img/${k}`, { body: `![x](${u})` });
		add(`md-angle/${k}`, { body: `![x](<${u}>)` });
		add(`md-ref/${k}`, { body: `![x][r]\n\n[r]: ${u}` });
		add(`md-ref-angle/${k}`, { body: `![x][r]\n\n[r]: <${u}>` });
		add(`md-title/${k}`, { body: `![x](${u} "t")` });
		add(`md-pdf/${k}`, { body: `[embedded_pdf](${p})` });
		add(`md-html-img/${k}`, { body: `<img src="${u}">` });
		add(`mdlang2-img/${k}`, { body: `<img src="${u}">`, markup_language: 2 });
		add(`mdlang2-img-sq/${k}`, { body: `<img src='${u}'>`, markup_language: 2 });
		add(`mdlang2-embed/${k}`, { body: `<embed src="${p}">`, markup_language: 2 });
		add(`html-img/${k}`, { body_html: `<img src="${u}">` });
		add(`html-img-unq/${k}`, { body_html: `<img src=${u}>` });
		add(`html-IMG/${k}`, { body_html: `<IMG SRC="${u}">` });
		add(`html-embed/${k}`, { body_html: `<embed src="${p}">` });
		add(`html-conv-img/${k}`, { body_html: `<img src="${u}">`, convert_to: 'html' });
		add(`html-conv-img-sq/${k}`, { body_html: `<img src='${u}'>`, convert_to: 'html' });
		add(`html-conv-embed/${k}`, { body_html: `<embed src="${p}">`, convert_to: 'html' });
		add(`html-array/${k}`, { body_html: [`<img src="${u}">`] });
		const base = `${s}${dir}/`;
		add(`base-rel/${k}`, { body_html: `<img src="${txtName}">`, base_url: base });
		add(`base-abs/${k}`, { body_html: `<img src="/${txtName}">`, base_url: `${s}${dir}` });
		add(`base-rel-conv/${k}`, { body_html: `<img src="${txtName}">`, base_url: base, convert_to: 'html' });
		add(`base-md/${k}`, { body: `![x](${txtName})`, base_url: base });
		add(`base-pdf/${k}`, { body_html: `<embed src="${pdfName}">`, base_url: base });
		add(`image-data-url/${k}`, { image_data_url: u });
	}
	const ws: Record<string, string> = {
		'nbsp2': '\u00a0\u00a0', 'sp2': '  ', 'sp-tab': ' \t', 'nl-sp': '\n ', 'ideo2': '\u3000\u3000', 'ls2': '\u2028\u2028', 'bom2': '\ufeff\ufeff',
		'ff2': '\f\f', 'vt2': '\v\v', 'sp1': ' ', 'nbsp1': '\u00a0',
	};
	for (const [k, w] of Object.entries(ws)) {
		add(`conv-embed/${k}`, { body_html: `<embed src="fi${w}le://${pdf}">`, convert_to: 'html' });
		add(`conv-object/${k}`, { body_html: `<object data="fi${w}le://${pdf}"></object>`, convert_to: 'html' });
		add(`conv-embed-colon/${k}`, { body_html: `<embed src="file${w}://${pdf}">`, convert_to: 'html' });
		add(`conv-embed-slash/${k}`, { body_html: `<embed src="file:/${w}/${pdf}">`, convert_to: 'html' });
		add(`conv-embed-entity/${k}`, { body_html: `<embed src="file&co${w}lon;//${pdf}">`, convert_to: 'html' });
	}
	add('base-split/fil+e', { body_html: `<img src="e://${txt}">`, base_url: 'fil' });
	add('base-split/file+colon', { body_html: `<img src="://${txt}">`, base_url: 'file' });
	add('base-protorel/bs', { body_html: `<img src="/${txt}">`, base_url: `file${bs}://x` });
	add('base-protorel/plain', { body_html: `<img src="/${txt}">`, base_url: 'file://x' });
	add('base-double-entity', { body_html: `<img src="${txtName}">`, base_url: `file&amp;colon;//${dir}/` });
	add('html-array/tab-string-only', { body_html: [`<img src="fi\tle://${txt}">`] });
	add('html-number', { body_html: 5 });
	return out;
};
