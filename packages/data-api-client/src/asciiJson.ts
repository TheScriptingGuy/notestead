// The one JSON encoder for every body sent to the Data API (ADR-0013, L27). The CLI's server can turn non-ASCII bytes of a JSON
// body into mojibake, so a body leaves as ASCII only: every UTF-16 code unit above 0x7f is written as a \uXXXX escape. JSON.parse
// of the output returns the input (a surrogate pair is two escapes that parse back into one character; a lone surrogate stays one).
export const toAsciiJson = (value: unknown): string => {
	const text = JSON.stringify(value);
	if (text === undefined) throw new TypeError('toAsciiJson: the value has no JSON form');
	return text.replace(/[\u0080-\uffff]/g, c => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);
};
