// The body an `update_note` call produces, in upstream's order (ADR-0004 R-S7 §1; upstream:packages/lib/services/ai/tools/global/updateNote.ts
// at cli-v3.7.1): a full `body` wins; otherwise `prepend`, then `append`, then `replace_text` on the result of both, which must match exactly once
// (counted with overlap). An empty `prepend` or `append` is skipped. The fallback writes this body, and the sanitizer judges it, so what is judged is
// what is written; the contract row `ac7-drift` compares it with what upstream stores.
import { ToolError } from './sdkServer.ts';

export interface BodyArgs {
	body?: unknown;
	prepend?: unknown;
	append?: unknown;
	replace_text?: unknown;
}

const optionalString = (value: unknown, name: string): string | undefined => {
	if (value === undefined) return undefined;
	if (typeof value !== 'string') throw new ToolError(`"${name}" must be a string`);
	return value;
};

// Whether the call changes the body at all.
export const changesBody = (args: BodyArgs): boolean => args.body !== undefined || !!args.prepend || !!args.append || args.replace_text !== undefined;

// Whether the body is computed from the stored one (some partial operation, and no full `body`).
export const isPartial = (args: BodyArgs): boolean => args.body === undefined && (!!args.prepend || !!args.append || args.replace_text !== undefined);

export const computeUpdatedBody = (stored: string, args: BodyArgs): string => {
	const body = optionalString(args.body, 'body');
	const prepend = optionalString(args.prepend, 'prepend');
	const append = optionalString(args.append, 'append');
	if (body !== undefined) return body;
	let next = stored;
	if (prepend) next = `${prepend}${next}`;
	if (append) next = `${next}${append}`;
	if (args.replace_text !== undefined) {
		const op = args.replace_text as { find?: unknown; replace?: unknown } | null;
		if (typeof op !== 'object' || op === null || typeof op.find !== 'string' || (op.replace !== undefined && typeof op.replace !== 'string')) throw new ToolError('"replace_text" must be an object with "find" and "replace" strings');
		if (!op.find) throw new ToolError('"replace_text.find" must not be empty');
		const first = next.indexOf(op.find);
		if (first < 0) throw new ToolError('replace_text: "find" string not found in body');
		if (next.indexOf(op.find, first + 1) >= 0) throw new ToolError('replace_text: "find" string appears more than once; pass more context to make it unique');
		next = `${next.slice(0, first)}${op.replace ?? ''}${next.slice(first + op.find.length)}`;
	}
	return next;
};
