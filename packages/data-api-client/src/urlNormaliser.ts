// ADR-0003 A16 §2, the one definition (ADR-0004 R-M4 §6): the normaliser the gateway's `file:` guard and the MCP body sanitizer share.
// A16's principle: a text is judged on what some upstream stage (or a browser) may turn it into by deleting characters and by decoding
// an encoding. One round removes backslashes, whitespace, control and format characters, decodes HTML character references,
// percent-decodes (never throws: invalid UTF-8 becomes U+FFFD) and removes again. Rounds repeat until the text stops changing.
import { decodeHTML } from 'entities';

// A16 §2: the bound. A text that still changes in the 16th round can't be shown clean.
export const normaliserRounds = 16;

const removeDeletable = (text: string): string => text.replace(/[\\\s\p{Cc}\p{Cf}]/gu, '');
const percentDecode = (text: string): string => text.replace(/(?:%[0-9a-fA-F]{2})+/g, run => Buffer.from(run.replace(/%/g, ''), 'hex').toString('utf8'));

// One level of HTML character-reference decoding (what a browser does to an attribute value), for callers that parse markup.
export const decodeHtmlReferences = (text: string): string => decodeHTML(text);

// One A16 §2 round.
export const normaliseRound = (text: string): string => removeDeletable(percentDecode(decodeHTML(removeDeletable(text))));

export interface Normalised {
	// The text after the last round run (the settled text when `settled`).
	text: string;
	// true: a round left the text unchanged. false: it still changed in the last allowed round (or `stop` ended the run).
	settled: boolean;
	// true: `stop` returned true for a round's result, and the run ended there.
	stopped: boolean;
}

// Rounds until the text stops changing. `stop` is asked after each round (for the gateway: "does it hold file:"); a true ends the run.
export const normaliseText = (text: string, stop?: (next: string) => boolean): Normalised => {
	let current = text;
	for (let round = 1; round <= normaliserRounds; round++) {
		const next = normaliseRound(current);
		if (stop?.(next) === true) return { text: next, settled: false, stopped: true };
		if (next === current) return { text: next, settled: true, stopped: false };
		current = next;
	}
	return { text: current, settled: false, stopped: false };
};
