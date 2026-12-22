// The lead's M3-S6b r1 B1 (docs/test-plans/M3-S6.md §M3-S6b r1 B1): request notes whose `file:` URL the pinned CLI's POST /notes
// copies from the disk although ADR-0003 A14 §7's normalisation lets them through, found by probing upstream's own code
// (tests/harness/tools/upstream-file-oracle.ts) and confirmed against the real CLI (contract ac12-b1). Each comes with its twin:
// the same note with `file` changed to `fiel` (the trick kept), which upstream copies nothing for. Shared by the unit rows
// (tests/unit/m3-s6b/file-guard-upstream.test.ts) and the contract row, so both check the same list.
//   A  backslash escapes markdown-it removes (`file\:`), through body, body_html (also as `&#92;`, `&bsol;`, `&#x5c`), base_url and a
//      non-string body_html;
//   B  html-minifier's attribute whitespace collapse with convert_to "html" (`<embed src="fi  le:…">`);
//   C  (ADR-0003 A16) HTML references decoded twice: HtmlToMd decodes an `<img>`/`<embed>` src once and writes it into the Markdown,
//      markdown-it decodes the destination again (`file&amp;colon;`, `&amp;#58;`, `&amp;#x3a;`).
export interface FixtureFiles {
	// The directory holding both fixtures, without a trailing slash, and their names (the PDF name ends in .pdf: upstream only
	// extracts PDF links and embeds for such URLs).
	dir: string;
	txtName: string;
	pdfName: string;
}

export interface Bypass {
	id: string;
	cls: 'A' | 'B' | 'C';
	field: 'body' | 'body_html' | 'base_url';
	note: Record<string, unknown>;
	// The same note with `file` changed to `fiel`, the trick kept: upstream copies nothing.
	// The fixture path upstream copies for `note`.
	clean: Record<string, unknown>;
	copies: string;
}

export const fileGuardBypasses = (f: FixtureFiles): Bypass[] => {
	const txt = `${f.dir}/${f.txtName}`;
	const pdf = `${f.dir}/${f.pdfName}`;
	const bs = '\\';
	// Class B: one `<embed>` with convert_to html, the gap `w` inside the scheme.
	const collapse = (id: string, w: string, where: 'inside' | 'before-colon' = 'inside'): Bypass => {
		const scheme = (s: string): string => (where === 'inside' ? `fi${w}${s}:` : `fi${s}${w}:`);
		return { id, cls: 'B', field: 'body_html', note: { title: `fg b1 ${id}`, body_html: `<embed src="${scheme('le')}//${pdf}">`, convert_to: 'html' }, clean: { title: `fg b1 ${id}`, body_html: `<embed src="${scheme('el')}//${pdf}">`, convert_to: 'html' }, copies: pdf };
	};

	return [
		{ id: 'md-bs-colon', cls: 'A', field: 'body', note: { title: 'fg b1 md', body: `![x](file${bs}://${txt})` }, clean: { title: 'fg b1 md', body: `![x](fiel${bs}://${txt})` }, copies: txt },
		{ id: 'md-bs-all-punct', cls: 'A', field: 'body', note: { title: 'fg b1 all', body: `![x](file${bs}:${bs}/${bs}/${txt})` }, clean: { title: 'fg b1 all', body: `![x](fiel${bs}:${bs}/${bs}/${txt})` }, copies: txt },
		{ id: 'md-angle-bs', cls: 'A', field: 'body', note: { title: 'fg b1 angle', body: `![x](<file${bs}://${txt}>)` }, clean: { title: 'fg b1 angle', body: `![x](<fiel${bs}://${txt}>)` }, copies: txt },
		{ id: 'md-title-bs', cls: 'A', field: 'body', note: { title: 'fg b1 title', body: `![x](file${bs}://${txt} "t")` }, clean: { title: 'fg b1 title', body: `![x](fiel${bs}://${txt} "t")` }, copies: txt },
		{ id: 'md-ref-bs', cls: 'A', field: 'body', note: { title: 'fg b1 ref', body: `![x][r]\n\n[r]: file${bs}://${txt}` }, clean: { title: 'fg b1 ref', body: `![x][r]\n\n[r]: fiel${bs}://${txt}` }, copies: txt },
		{ id: 'md-ref-angle-bs', cls: 'A', field: 'body', note: { title: 'fg b1 refangle', body: `![x][r]\n\n[r]: <file${bs}://${txt}> "t"` }, clean: { title: 'fg b1 refangle', body: `![x][r]\n\n[r]: <fiel${bs}://${txt}> "t"` }, copies: txt },
		{ id: 'md-pdf-bs', cls: 'A', field: 'body', note: { title: 'fg b1 pdf', body: `[embedded_pdf](file${bs}://${pdf})` }, clean: { title: 'fg b1 pdf', body: `[embedded_pdf](fiel${bs}://${pdf})` }, copies: pdf },
		{ id: 'html-img-bs', cls: 'A', field: 'body_html', note: { title: 'fg b1 html', body_html: `<img src="file${bs}://${txt}">` }, clean: { title: 'fg b1 html', body_html: `<img src="fiel${bs}://${txt}">` }, copies: txt },
		{ id: 'html-img-bs-unquoted-upper', cls: 'A', field: 'body_html', note: { title: 'fg b1 IMG', body_html: `<IMG SRC=file${bs}://${txt}>` }, clean: { title: 'fg b1 IMG', body_html: `<IMG SRC=fiel${bs}://${txt}>` }, copies: txt },
		{ id: 'html-img-entity-92', cls: 'A', field: 'body_html', note: { title: 'fg b1 ent92', body_html: `<img src="file&#92;://${txt}">` }, clean: { title: 'fg b1 ent92', body_html: `<img src="fiel&#92;://${txt}">` }, copies: txt },
		{ id: 'html-img-entity-bsol', cls: 'A', field: 'body_html', note: { title: 'fg b1 bsol', body_html: `<img src="file&bsol;://${txt}">` }, clean: { title: 'fg b1 bsol', body_html: `<img src="fiel&bsol;://${txt}">` }, copies: txt },
		{ id: 'html-img-entity-hex-nosemi', cls: 'A', field: 'body_html', note: { title: 'fg b1 x5c', body_html: `<img src="file&#x5c://${txt}">` }, clean: { title: 'fg b1 x5c', body_html: `<img src="fiel&#x5c://${txt}">` }, copies: txt },
		{ id: 'html-embed-bs', cls: 'A', field: 'body_html', note: { title: 'fg b1 embed', body_html: `<embed src="file${bs}://${pdf}">` }, clean: { title: 'fg b1 embed', body_html: `<embed src="fiel${bs}://${pdf}">` }, copies: pdf },
		{ id: 'html-array-bs', cls: 'A', field: 'body_html', note: { title: 'fg b1 array', body_html: [`<img src="file${bs}://${txt}">`] }, clean: { title: 'fg b1 array', body_html: [`<img src="fiel${bs}://${txt}">`] }, copies: txt },
		{ id: 'base-url-bs', cls: 'A', field: 'base_url', note: { title: 'fg b1 base', base_url: `file${bs}://${f.dir}/`, body_html: `<img src="${f.txtName}">` }, clean: { title: 'fg b1 base', base_url: `fiel${bs}://${f.dir}/`, body_html: `<img src="${f.txtName}">` }, copies: txt },
		{ id: 'base-url-bs-pdf', cls: 'A', field: 'base_url', note: { title: 'fg b1 basepdf', base_url: `file${bs}://${f.dir}/`, body_html: `<embed src="${f.pdfName}">` }, clean: { title: 'fg b1 basepdf', base_url: `fiel${bs}://${f.dir}/`, body_html: `<embed src="${f.pdfName}">` }, copies: pdf },
		collapse('collapse-2-spaces', '  '),
		collapse('collapse-space-lf-space', ' \n '),
		collapse('collapse-space-tab', ' \t'),
		collapse('collapse-nbsp', '\u00a0\u00a0'),
		collapse('collapse-ideographic', '\u3000\u3000'),
		collapse('collapse-line-separator', '\u2028\u2028'),
		collapse('collapse-bom', '\ufeff\ufeff'),
		collapse('collapse-ff-vt', '\f\v'),
		collapse('collapse-before-colon', '  ', 'before-colon'),
		{ id: 'html-img-double-colon', cls: 'C', field: 'body_html', note: { title: 'fg b1 c colon', body_html: `<img src="file&amp;colon;//${txt}">` }, clean: { title: 'fg b1 c colon', body_html: `<img src="fiel&amp;colon;//${txt}">` }, copies: txt },
		{ id: 'html-img-double-58', cls: 'C', field: 'body_html', note: { title: 'fg b1 c 58', body_html: `<img src="file&amp;#58;//${txt}">` }, clean: { title: 'fg b1 c 58', body_html: `<img src="fiel&amp;#58;//${txt}">` }, copies: txt },
		{ id: 'html-img-double-x3a', cls: 'C', field: 'body_html', note: { title: 'fg b1 c x3a', body_html: `<img src="file&amp;#x3a;//${txt}">` }, clean: { title: 'fg b1 c x3a', body_html: `<img src="fiel&amp;#x3a;//${txt}">` }, copies: txt },
		{ id: 'html-embed-double-colon', cls: 'C', field: 'body_html', note: { title: 'fg b1 c embed', body_html: `<embed src="file&amp;colon;//${pdf}">` }, clean: { title: 'fg b1 c embed', body_html: `<embed src="fiel&amp;colon;//${pdf}">` }, copies: pdf },
	];
};
