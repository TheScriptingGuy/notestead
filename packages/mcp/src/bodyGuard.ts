// Where the sanitizer meets the tools (ADR-0004 R-S7 §1). Two checks, both with the same refusal text:
//   - `bodyPrecheck`: every body argument on its own, before the call's `withApi` (a refusal arms nothing and sends nothing);
//   - `partialRefusal`: inside the call, the body a partial `update_note` produces, judged on the targets it adds to the stored body.
import { findNewRefusal, findRefusal, refusalText } from './sanitizer.ts';
import type { SanitizerOptions } from './sanitizer.ts';

// R-S7 §1: a full `body` is argument-only, so the way to keep a target the note already has is the partial operations.
export const fullBodyHint = 'To edit a note that already holds such a target, use append, prepend or replace_text to keep targets the note already has.';

// The body-carrying arguments of a tool, as [argument name, text]. Only strings: anything else is the tool's own validation error.
const bodyArguments = (tool: string, args: Record<string, unknown>): [string, string][] => {
	const out: [string, string][] = [];
	const add = (name: string, value: unknown): void => {
		if (typeof value === 'string') out.push([name, value]);
	};
	if (tool === 'create_note' || tool === 'create_todo') add('body', args.body);
	if (tool === 'update_note') {
		add('body', args.body);
		add('append', args.append);
		add('prepend', args.prepend);
		const replace = args.replace_text;
		if (typeof replace === 'object' && replace !== null) add('replace_text.replace', (replace as { replace?: unknown }).replace);
	}
	return out;
};

export const bodyPrecheck = (tool: string, args: Record<string, unknown>, options: SanitizerOptions): string | undefined => {
	for (const [name, text] of bodyArguments(tool, args)) {
		const refusal = findRefusal(text, options);
		if (refusal) return `${refusalText(refusal, name)} Nothing was changed.${tool === 'update_note' && name === 'body' ? ` ${fullBodyHint}` : ''}`;
	}
	return undefined;
};

export const partialRefusal = (stored: string, computed: string, options: SanitizerOptions): string | undefined => {
	const refusal = findNewRefusal(stored, computed, options);
	return refusal ? `${refusalText(refusal, 'the edited body')} Nothing was changed.` : undefined;
};
