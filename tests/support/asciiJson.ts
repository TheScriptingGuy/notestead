// The harness's ASCII-only JSON encoder (ADR-0013 point 4; docs/test-plans/M2-S11.md D9). Upstream's ClipperServer decodes a
// request body per chunk (L27, U28), so a multi-byte UTF-8 character split across two chunks becomes U+FFFD. A body whose
// every byte is below 0x80 can't be split that way. `toAsciiJson` is `JSON.stringify` with every UTF-16 code unit from U+0080
// to U+FFFF written as `\u` and four lowercase hex digits (astral characters become a surrogate pair of escapes). Non-ASCII
// can only appear inside JSON strings, so the escape is lexical and JSON.parse returns the same value.
// This is QA's own copy of the rule, not the product encoder (M4-AC19, notestead-mcp/data-api-client): the harness must not
// depend on the code it checks. Unit-tested by M2-S11-U02 (tests/unit/harness/asciiJson.test.ts).

export const isAsciiOnly = (text: string): boolean => {
	for (let i = 0; i < text.length; i++) if (text.charCodeAt(i) > 0x7f) return false;
	return true;
};

export const toAsciiJson = (value: unknown): string => {
	const json = JSON.stringify(value) as string | undefined;
	if (json === undefined) throw new Error(`toAsciiJson: a ${typeof value} is not serialisable as JSON`);
	return json.replace(/[\u0080-\uffff]/g, c => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);
};
