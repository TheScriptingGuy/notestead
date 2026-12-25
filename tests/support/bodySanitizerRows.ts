// M4-AC7's table (docs/test-plans/M4-S7.md §Rows; ADR-0008 "Body sanitizer", ADR-0004 R-M4 §6, §7 (O20 = B), ADR-0003 A16 §2). One
// source for the unit rows (tests/unit/m4-s7/sanitizer.test.ts, mcp-sanitizer.test.ts) and the contract rows (tests/contract/m4-s7/).
// Each row is a note body an MCP client sends, and what the sanitizer must do with it:
//   safe    accepted with MCP_ALLOW_REMOTE_LINKS unset and with it true (`:/<32hex>`, `#anchor`, plain text);
//   link    an `https:` LINK: accepted with the flag unset (O20 = B) and with it true;
//   remote  an `https:` IMAGE or EMBED: refused with the flag unset (the NEG of `link`), accepted with it true;
//   never   refused with and without the flag (`file:`, `data:`, `http:`, `javascript:`, `//`, anything not on ADR-0008's list).
// `names`: a refused row's result must contain this text (ADR-0008: "The error names the offending target"). It is a part of the
// target that survives any normalisation (the path or the script), so the row holds whether the error shows the target as written
// or as normalised.
// `cls` is the bypass class the row covers (the plan's §Rows lists every class the AC and R-M4 §6 name).

export type Expect = 'safe' | 'link' | 'remote' | 'never';

export interface SanitizerRow {
	id: string;
	cls: string;
	expect: Expect;
	text: string;
	names?: string;
}

export const rid = '0123456789abcdef0123456789abcdef';
const bs = '\\';

const row = (id: string, cls: string, expect: Expect, text: string, names?: string): SanitizerRow => ({ id, cls, expect, text, ...(names === undefined ? {} : { names }) });

export const sanitizerRows: SanitizerRow[] = [
	// ---- Accepted (both settings) ----
	row('s01', 'plain text', 'safe', 'Shopping list\n\n- milk\n- eggs\n\n**Done** by Friday.'),
	row('s02', 'plain text with scheme-like words (targets only: not the gateway\'s whole-text rule)', 'safe', 'Profile: x, mobile: 0612, see the file: report.pdf, javascript: the language, data: none.'),
	row('s03', 'resource image', 'safe', `![photo](:/${rid})`),
	row('s04', 'resource link (a note)', 'safe', `[other note](:/${rid})`),
	row('s05', 'anchor', 'safe', '[jump](#section-2)'),
	row('s06', 'HTML img of a resource', 'safe', `<img src=":/${rid}" width="200">`),
	row('s07', 'HTML a of a resource', 'safe', `<a href=":/${rid}">x</a>`),
	row('s08', 'resource image with a title', 'safe', `![x](:/${rid} "the title")`),
	row('s09', 'link text that looks like a URL is not a target', 'safe', '[file:///etc/passwd](#top)'),
	row('s10', 'reference-style resource image', 'safe', `![x][r]\n\n[r]: :/${rid}`),
	row('s11', 'a Windows path in prose (A16 clean control)', 'safe', 'Saved as C:\\Users\\me\\notes.txt yesterday.'),
	row('s13', 'HTML without any target', 'safe', '<div><b>bold</b> and <i>italic</i></div>'),
	// R-S7 §3 NEG: CSS that loads nothing, and a CSS url() of a resource.
	row('s14', 'R-S7 §3: a style attribute without url(', 'safe', '<span style="color:red; font-weight:bold">x</span>'),
	row('s15', 'R-S7 §3: a style url() of a resource', 'safe', `<div style="background-image:url(:/${rid})">x</div>`),
	row('s16', 'R-S7 §3: a <style> element without url(', 'safe', '<style>.nst { color: blue; }</style><p class="nst">x</p>'),
	row('s12', 'HTML img of a resource with a resource srcset', 'safe', `<img src=":/${rid}" srcset=":/${rid} 1x, :/${rid} 2x">`),

	// ---- https: links (O20 = B: accepted with the flag unset) ----
	row('l01', 'https link, inline', 'link', '[source](https://example.com/l01)'),
	row('l02', 'https link, scheme upper case', 'link', '[source](HTTPS://example.com/l02)'),
	row('l03', 'https link, scheme mixed case', 'link', '[source](HtTpS://example.com/l03)'),
	row('l04', 'https link, reference-style', 'link', '[source][r]\n\n[r]: https://example.com/l04'),
	row('l05', 'https autolink', 'link', 'See <https://example.com/l05>.'),
	row('l06', 'bare https text', 'link', 'See https://example.com/l06 for details.'),
	row('l07', 'HTML a href https', 'link', '<a href="https://example.com/l07">source</a>'),
	row('l08', 'HTML A HREF upper case, single quotes', 'link', '<A HREF=\'HTTPS://example.com/l08\'>source</A>'),
	row('l09', 'https link with a title', 'link', '[source](https://example.com/l09 "From the web")'),
	row('l10', 'https link next to a resource image', 'link', `![x](:/${rid}) from [the site](https://example.com/l10)`),

	row('l11', 'R-S7 §3: [embedded_pdf] is a link', 'link', '[embedded_pdf](https://example.com/l11.pdf)'),

	// ---- https: images and embeds (refused with the flag unset, accepted with it true) ----
	row('r01', 'https image, inline', 'remote', '![](https://img.example/r01.png)', 'img.example/r01.png'),
	row('r02', 'https image, reference-style', 'remote', '![a][r]\n\n[r]: https://img.example/r02.png', 'img.example/r02.png'),
	row('r03', 'HTML img src https', 'remote', '<img src="https://img.example/r03.png">', 'img.example/r03.png'),
	row('r04', 'HTML source src https (in video)', 'remote', '<video controls><source src="https://img.example/r04.mp4" type="video/mp4"></video>', 'img.example/r04.mp4'),
	row('r05', 'HTML source srcset https (in picture)', 'remote', `<picture><source srcset="https://img.example/r05.png 1x"><img src=":/${rid}"></picture>`, 'img.example/r05.png'),
	row('r06', 'HTML img srcset https beside a safe src', 'remote', `<img src=":/${rid}" srcset="https://img.example/r06.png 2x">`, 'img.example/r06.png'),
	row('r07', 'HTML embed src https', 'remote', '<embed src="https://img.example/r07.pdf">', 'img.example/r07.pdf'),
	row('r08', 'HTML iframe src https', 'remote', '<iframe src="https://img.example/r08.html"></iframe>', 'img.example/r08.html'),
	row('r09', 'HTML object data https', 'remote', '<object data="https://img.example/r09.svg"></object>', 'img.example/r09.svg'),
	row('r10', 'HTML video src https', 'remote', '<video src="https://img.example/r10.mp4"></video>', 'img.example/r10.mp4'),
	row('r11', 'HTML audio src https', 'remote', '<audio src="https://img.example/r11.mp3"></audio>', 'img.example/r11.mp3'),
	row('r12', 'HTML link href https', 'remote', '<link rel="stylesheet" href="https://img.example/r12.css">', 'img.example/r12.css'),
	row('r13', 'https image, scheme upper case', 'remote', '![](HTTPS://img.example/r13.png)', 'img.example/r13.png'),
	row('r14', 'https image inside an https link', 'remote', '[![](https://img.example/r14.png)](https://example.com/a)', 'img.example/r14.png'),
	row('r15', 'srcset: the second candidate is remote', 'remote', `<img src=":/${rid}" srcset=":/${rid} 1x, https://img.example/r15.png 2x">`, 'img.example/r15.png'),
	row('r16', 'HTML video poster https', 'remote', `<video src=":/${rid}" poster="https://img.example/r16.png"></video>`, 'img.example/r16.png'),

	// R-S7 §3: every URL the renderer may fetch is in the image/embed class.
	row('r17', 'R-S7 §3: style attribute url()', 'remote', '<div style="background:url(https://img.example/r17.png)">x</div>', 'img.example/r17.png'),
	row('r18', 'R-S7 §3: <style> url(), quoted', 'remote', '<style>.nst { background-image: url("https://img.example/r18.png"); }</style>', 'img.example/r18.png'),
	row('r19', 'R-S7 §3: <style> @import of a string', 'remote', '<style>@import "https://img.example/r19.css";</style>', 'img.example/r19.css'),
	row('r20', 'R-S7 §3: CSS-escaped url( (\\75 rl()', 'remote', `<span style="background:${bs}75 rl(https://img.example/r20.png)">x</span>`, 'img.example/r20.png'),
	row('r21', 'R-S7 §3: CSS-escaped url( (u\\rl()', 'remote', `<span style="background:u${bs}rl(https://img.example/r21.png)">x</span>`, 'img.example/r21.png'),
	row('r22', 'R-S7 §3: SVG <image href>', 'remote', '<svg><image href="https://img.example/r22.png" width="10" height="10"/></svg>', 'img.example/r22.png'),
	row('r23', 'R-S7 §3: SVG <use xlink:href>', 'remote', '<svg><use xlink:href="https://img.example/r23.svg#a"/></svg>', 'img.example/r23.svg'),
	row('r24', 'R-S7 §3: <input type=image src>', 'remote', '<input type="image" src="https://img.example/r24.png">', 'img.example/r24.png'),
	row('r25', 'R-S7 §3: <body background>', 'remote', '<body background="https://img.example/r25.png">x</body>', 'img.example/r25.png'),
	row('r26', 'R-S7 §3: ping on an https link', 'remote', '<a href="https://example.com/a" ping="https://img.example/r26">x</a>', 'img.example/r26'),
	row('r27', 'R-S7 §3: <style> @import url()', 'remote', '<style>@import url(https://img.example/r27.css);</style>', 'img.example/r27.css'),

	// VERIFY (2026-12-25): reference-definition forms CommonMark and the pinned renderer (markdown-it 13 with Joplin's validateLinks) read as
	// the image's target, which the first build missed. Each one renders an <img> of the target (probe in docs/test-plans/M4-S7.md §Results).
	row('r28', 'VERIFY: reference image, the definition\'s destination on the next line', 'remote', '![a][r]\n\n[r]:\n  https://img.example/r28.png', 'img.example/r28.png'),
	row('r29', 'VERIFY: reference image, the definition in a blockquote', 'remote', '![a][r]\n\n> [r]: https://img.example/r29.png', 'img.example/r29.png'),
	row('r30', 'VERIFY: reference image, the definition in a list item', 'remote', '![a][r]\n\n- [r]: https://img.example/r30.png', 'img.example/r30.png'),
	row('r31', 'VERIFY: reference image, labels equal only under case folding (SS / ẞ)', 'remote', '![SS]\n\n[ẞ]: https://img.example/r31.png', 'img.example/r31.png'),
	row('r32', 'VERIFY: an image whose label holds a code span with ]', 'remote', '![a`]`](https://img.example/r32.png)', 'img.example/r32.png'),
	row('r33', 'VERIFY: reference image, an angle destination on the next line', 'remote', '![a][r]\n\n[r]: \n<https://img.example/r33.png>', 'img.example/r33.png'),
	row('r34', 'VERIFY: reference image, the definition\'s label over three lines', 'remote', '![a][r]\n\n[\nr\n]: https://img.example/r34.png', 'img.example/r34.png'),

	// ---- Refused with and without the flag: the schemes, in every form ----
	row('n01', 'file: image (CLAUDE.md\'s exfiltration body)', 'never', '![](file:///data/profile/database.sqlite)', 'database.sqlite'),
	row('n02', 'file: link', 'never', '[x](file:///etc/n02)', '/etc/n02'),
	row('n03', 'data: image', 'never', '![](data:image/png;base64,iVBORw0KGgoN03=)', 'iVBORw0KGgoN03'),
	row('n04', 'data: link', 'never', '[x](data:text/html;base64,PHNjcmlwdD5OMDQ=)', 'PHNjcmlwdD5OMDQ'),
	row('n05', 'http: image', 'never', '![](http://img.example/n05.png)', 'img.example/n05.png'),
	row('n06', 'http: link', 'never', '[x](http://example.com/n06)', 'example.com/n06'),
	row('n07', 'javascript: link', 'never', '[x](javascript:alert(7))', 'alert(7)'),
	row('n08', '// image (protocol-relative)', 'never', '![](//img.example/n08.png)', 'img.example/n08.png'),
	row('n09', '// link (protocol-relative)', 'never', '[x](//example.com/n09)', 'example.com/n09'),
	row('n10', 'javascript: reference-style link', 'never', '[x][r]\n\n[r]: javascript:alert(10)', 'alert(10)'),
	row('n11', 'file: reference-style image', 'never', '![x][r]\n\n[r]: file:///etc/n11', '/etc/n11'),
	row('n12', 'file: HTML img', 'never', '<img src="file:///etc/n12">', '/etc/n12'),
	row('n13', 'javascript: HTML a', 'never', '<a href="javascript:alert(13)">x</a>', 'alert(13)'),
	row('n14', 'file: HTML source', 'never', '<video><source src="file:///etc/n14.mp4"></video>', '/etc/n14.mp4'),
	row('n15', 'http: HTML a', 'never', '<a href="http://example.com/n15">x</a>', 'example.com/n15'),
	row('n16', '// HTML img', 'never', '<img src="//img.example/n16.png">', 'img.example/n16.png'),
	row('n17', 'http: autolink', 'never', 'See <http://example.com/n17>.', 'example.com/n17'),
	row('n18', 'bare http: text', 'never', 'See http://example.com/n18 for details.', 'example.com/n18'),
	row('n19', 'file: autolink', 'never', 'See <file:///etc/n19>.', '/etc/n19'),
	row('n20', 'javascript: autolink', 'never', 'See <javascript:alert(20)>.', 'alert(20)'),
	row('n21', 'file: HTML embed', 'never', '<embed src="file:///etc/n21.pdf">', '/etc/n21.pdf'),
	row('n22', 'javascript: HTML iframe', 'never', '<iframe src="javascript:alert(22)"></iframe>', 'alert(22)'),
	row('n23', 'data: HTML object', 'never', '<object data="data:text/html;base64,PHN2Zz5OMjM="></object>', 'PHN2Zz5OMjM'),
	row('n24', 'file: HTML video', 'never', '<video src="file:///etc/n24.mp4"></video>', '/etc/n24.mp4'),
	row('n25', 'http: HTML audio', 'never', '<audio src="http://img.example/n25.mp3"></audio>', 'img.example/n25.mp3'),
	row('n26', 'file: HTML link', 'never', '<link rel="stylesheet" href="file:///etc/n26.css">', '/etc/n26.css'),
	row('n27', 'file: srcset', 'never', '<img srcset="file:///etc/n27.png 1x">', '/etc/n27.png'),
	row('n28', 'http: image, reference-style, used twice', 'never', '![a][r] and ![b][r]\n\n[r]: http://img.example/n28.png', 'img.example/n28.png'),
	row('n29', 'a safe link first, then a file: image', 'never', '[ok](https://example.com/a) and ![](file:///etc/n29)', '/etc/n29'),
	row('n30', 'http: image, scheme upper case', 'never', '![](HTTP://img.example/n30.png)', 'img.example/n30.png'),

	// R-S7 §3: the same render-time loads with file:.
	row('n31', 'R-S7 §3: file: style attribute url()', 'never', '<div style="background:url(file:///etc/n31.png)">x</div>', '/etc/n31.png'),
	row('n32', 'R-S7 §3: file: <style> url()', 'never', '<style>p { background: url(\'file:///etc/n32.png\'); }</style>', '/etc/n32.png'),
	row('n33', 'R-S7 §3: file: @import', 'never', '<style>@import "file:///etc/n33.css";</style>', '/etc/n33.css'),
	row('n34', 'R-S7 §3: file: behind a CSS-escaped url(', 'never', `<span style="background:${bs}75 rl(file:///etc/n34.png)">x</span>`, '/etc/n34.png'),
	row('n35', 'R-S7 §3: file: SVG <image href>', 'never', '<svg><image href="file:///etc/n35.png"/></svg>', '/etc/n35.png'),
	row('n36', 'R-S7 §3: file: SVG <use xlink:href>', 'never', '<svg><use xlink:href="file:///etc/n36.svg#a"/></svg>', '/etc/n36.svg'),
	row('n37', 'R-S7 §3: file: <input type=image src>', 'never', '<input type="image" src="file:///etc/n37.png">', '/etc/n37.png'),
	row('n38', 'R-S7 §3: file: <body background>', 'never', '<body background="file:///etc/n38.png">x</body>', '/etc/n38.png'),
	row('n39', 'R-S7 §3: file: <video poster>', 'never', `<video src=":/${rid}" poster="file:///etc/n39.png"></video>`, '/etc/n39.png'),
	row('n40', 'R-S7 §3: file: ping on a safe link', 'never', '<a href="#top" ping="file:///etc/n40">x</a>', '/etc/n40'),
	row('n41', 'R-S7 §3: file: [embedded_pdf]', 'never', '[embedded_pdf](file:///etc/n41.pdf)', '/etc/n41.pdf'),
	row('n42', 'R-S7 §3: an unclosed style url( (over-refusal accepted)', 'never', '<div style="background:url(file:///etc/n42.png">x</div>', '/etc/n42.png'),

	// VERIFY: the same reference-definition forms with CLAUDE.md's exfiltration target.
	row('n43', 'VERIFY: file: reference image, the destination on the next line', 'never', '![a][r]\n\n[r]:\nfile:///data/profile/n43.sqlite', 'n43.sqlite'),
	row('n44', 'VERIFY: file: reference image, the definition in a blockquote', 'never', '![a][r]\n\n> [r]: file:///data/profile/n44.sqlite', 'n44.sqlite'),
	row('n45', 'VERIFY: file: reference image, the definition in a list item', 'never', '![a][r]\n\n- [r]: file:///data/profile/n45.sqlite', 'n45.sqlite'),
	row('n46', 'VERIFY: file: reference image, the label over three lines', 'never', '![a][r]\n\n[\nr\n]: file:///data/profile/n46.sqlite', 'n46.sqlite'),
	row('n47', 'VERIFY: file: reference image, the definition indented in an ordered list item', 'never', '![a][r]\n\n1. x\n\n    [r]: file:///etc/n47', '/etc/n47'),

	// ---- Case, whitespace and percent-encoding variants ----
	row('v01', 'case: FILE:', 'never', '![](FILE:///etc/v01)', '/etc/v01'),
	row('v02', 'case: FiLe:', 'never', '![](FiLe:///etc/v02)', '/etc/v02'),
	row('v03', 'case: JaVaScRiPt:', 'never', '[x](JaVaScRiPt:alert(3))', 'alert(3)'),
	row('v04', 'whitespace: leading spaces inside an angle destination', 'never', '![](<  file:///etc/v04>)', '/etc/v04'),
	row('v05', 'whitespace: spaces around an attribute value', 'never', '<img src="  file:///etc/v05  ">', '/etc/v05'),
	row('v06', 'whitespace: spaces around =', 'never', '<img src = "file:///etc/v06">', '/etc/v06'),
	row('v07', 'HTML: a slash as the attribute separator', 'never', '<img/src="file:///etc/v07">', '/etc/v07'),
	row('v08', 'HTML: a line break between the tag and the attribute', 'never', '<img\nsrc="file:///etc/v08">', '/etc/v08'),
	row('v09', 'HTML: upper-case tag and attribute, single quotes', 'never', '<IMG SRC=\'file:///etc/v09\'>', '/etc/v09'),
	row('v10', 'HTML: an unquoted attribute', 'never', '<img src=file:///etc/v10>', '/etc/v10'),
	row('v11', 'percent: file%3A', 'never', '![](file%3A///etc/v11)', '/etc/v11'),
	row('v12', 'percent: %66ile:', 'never', '![](%66ile:///etc/v12)', '/etc/v12'),
	row('v13', 'percent: javascript%3A', 'never', '[x](javascript%3Aalert(13))', 'alert(13)'),
	row('v14', 'percent: a tab inside the scheme (java%09script:)', 'never', '[x](java%09script:alert(14))', 'alert(14)'),
	row('v15', 'whitespace: a space inside the scheme (angle destination)', 'never', '![](<fi le:///etc/v15>)', '/etc/v15'),
	row('v16', 'whitespace: a tab inside the scheme (browsers strip it)', 'never', '[x](<java\tscript:alert(16)>)', 'alert(16)'),
	row('v17', 'HTML reference: a tab inside the scheme (&#9;)', 'never', '<a href="java&#9;script:alert(17)">x</a>', 'alert(17)'),
	row('v18', 'HTML reference: a line feed inside the scheme (&#x0A;)', 'never', '<a href="java&#x0A;script:alert(18)">x</a>', 'alert(18)'),
	row('v19', 'HTML reference: the first letter (&#106;avascript:)', 'never', '<a href="&#106;avascript:alert(19)">x</a>', 'alert(19)'),
	row('v20', 'HTML reference: the colon (&colon;)', 'never', '<a href="javascript&colon;alert(20)">x</a>', 'alert(20)'),
	row('v21', 'HTML reference in a Markdown destination (&#58;)', 'never', '![](file&#58;///etc/v21)', '/etc/v21'),
	row('v22', 'HTML reference: the colon written &#x3A; in an img', 'never', '<img src="file&#x3A;///etc/v22">', '/etc/v22'),

	// ---- ADR-0003 A16's three classes (R-M4 §6) ----
	row('a01', 'A: a backslash escape (file\\:)', 'never', `![](file${bs}:///etc/a01)`, '/etc/a01'),
	row('a02', 'A: a backslash escape (javascript\\:)', 'never', `[x](javascript${bs}:alert(2))`, 'alert(2)'),
	row('a03', 'A: a backslash as an HTML reference (&#92;)', 'never', '<img src="file&#92;:///etc/a03">', '/etc/a03'),
	row('a04', 'A: backslashes before every punctuation', 'never', `![](file${bs}:${bs}/${bs}/etc/a04)`, '/etc/a04'),
	row('a05', 'B: a NUL inside the scheme', 'never', '![](<fi\u0000le:///etc/a05>)', '/etc/a05'),
	row('a06', 'B: a zero-width space inside the scheme', 'never', '![](fi\u200ble:///etc/a06)', '/etc/a06'),
	row('a07', 'B: a soft hyphen inside the scheme', 'never', '![](fi\u00adle:///etc/a07)', '/etc/a07'),
	row('a08', 'B: a BOM inside the scheme', 'never', '<img src="fi\ufeffle:///etc/a08">', '/etc/a08'),
	row('a09', 'B: an NBSP inside the scheme', 'never', '<img src="fi\u00a0le:///etc/a09">', '/etc/a09'),
	row('a10', 'B: U+2028 inside the scheme', 'never', '<a href="java\u2028script:alert(10)">x</a>', 'alert(10)'),
	row('a11', 'B: a C1 control inside the scheme', 'never', '<img src="fi\u0085le:///etc/a11">', '/etc/a11'),
	row('a12', 'B: two spaces before the colon (HTML)', 'never', '<embed src="file  :///etc/a12.pdf">', '/etc/a12.pdf'),
	row('a13', 'C: double HTML encoding (file&amp;colon;)', 'never', '<img src="file&amp;colon;///etc/a13">', '/etc/a13'),
	row('a14', 'C: double HTML encoding (&amp;#58;)', 'never', '<img src="file&amp;#58;///etc/a14">', '/etc/a14'),
	row('a15', 'C: double HTML encoding (&amp;#x3a;)', 'never', '<img src="file&amp;#x3a;///etc/a15">', '/etc/a15'),
	row('a16', 'C: double HTML encoding in an embed', 'never', '<embed src="file&amp;colon;///etc/a16.pdf">', '/etc/a16.pdf'),
	row('a17', 'C: double HTML encoding in a Markdown destination', 'never', '![](file&amp;colon;///etc/a17)', '/etc/a17'),
	row('a18', 'C: triple HTML encoding', 'never', '<img src="file&amp;amp;colon;///etc/a18">', '/etc/a18'),
	row('a19', 'C: double HTML encoding of javascript:', 'never', '<a href="javascript&amp;colon;alert(19)">x</a>', 'alert(19)'),
	row('a20', 'C: double percent-encoding (file%253A)', 'never', '![](file%253A///etc/a20)', '/etc/a20'),

	// ---- ADR-0008: targets may ONLY be :/<32hex>, #anchors or https: (an allow-list, not a deny-list) ----
	row('w01', 'allow-list: a relative image path', 'never', '![](w01-picture.png)', 'w01-picture.png'),
	row('w02', 'allow-list: a resource id that is not 32 hex', 'never', '![](:/0123456789abcdefw02)', '0123456789abcdefw02'),
	row('w03', 'allow-list: vbscript:', 'never', '[x](vbscript:msgbox(w03))', 'msgbox(w03)'),
	row('w05', 'VERIFY: allow-list: a relative image whose definition matches only under case folding', 'never', '![SS]\n\n[ẞ]: w05-picture.png', 'w05-picture.png'),
	// O21 (decided by the user, 2026-12-25: refuse): drift guards, so a later widening of the allow-list is a visible change.
	row('n48', 'O21: a mailto: link', 'never', '[write](mailto:n48@example.com)', 'mailto:n48@example.com'),
	row('n49', 'O21: a joplin:// openNote callback link', 'never', `[open](joplin://x-callback-url/openNote?id=${rid})`, 'joplin://x-callback-url/openNote'),
	row('w04', 'allow-list: a backslash-slash host (/\\host)', 'never', `![](/${bs}img.example/w04.png)`, 'img.example/w04.png'),
];

export const rowsOf = (expect: Expect): SanitizerRow[] => sanitizerRows.filter(r => r.expect === expect);
// Whether the row is accepted with MCP_ALLOW_REMOTE_LINKS = `allow`.
export const acceptedWith = (r: SanitizerRow, allow: boolean): boolean => r.expect === 'safe' || r.expect === 'link' || (r.expect === 'remote' && allow);
