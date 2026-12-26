// The one precheck stage (ADR-0004 R-S9 §0): every `tools/call` runs these checks on its arguments before `withApi`, on every transport, against
// the descriptor `tools/list` serves for the tool. The first failure is the answer; every text ends in " Nothing was changed.". Order:
//   1. types (§5), 2. NUL and unpaired surrogates (§6), 3. title length (§7) and list length (§3), 4. the built-in folder ids as a parent (§2).
// Names in the texts are the schema's property names, never a value. The cost is linear in the size of the arguments, and no walk recurses on
// the data's depth (a request may nest 50 000 levels deep).
import { attachPathText, builtInFolders, builtInText } from './toolTable.ts';

type Args = Record<string, unknown>;
type Schema = Record<string, unknown>;

export const maxListItems = 50;
// Upstream's own limit and measure (`BaseModel.ts`: `title.length > 4096`, UTF-16 code units).
export const maxTitleLength = 4096;

const done = ' Nothing was changed.';

const article: Record<string, string> = { string: 'a string', integer: 'an integer', number: 'a number', boolean: 'a boolean', array: 'an array', object: 'an object', null: 'null' };

// The declared types of a schema node, in its order: `type`, or the types of a typed `anyOf`/`oneOf`. undefined when it declares none we can read.
const typesOf = (schema: Schema | undefined): string[] | undefined => {
	if (!schema) return undefined;
	const type = schema.type;
	if (typeof type === 'string') return [type];
	if (Array.isArray(type) && type.every(t => typeof t === 'string')) return type as string[];
	for (const key of ['anyOf', 'oneOf']) {
		const options = schema[key];
		if (!Array.isArray(options)) continue;
		const all = options.map(o => typesOf(asSchema(o)));
		if (all.length > 0 && all.every(t => t !== undefined)) return [...new Set(all.flat() as string[])];
	}
	return undefined;
};

function isPlainObject(value: unknown): value is Args {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function asSchema(value: unknown): Schema | undefined {
	return isPlainObject(value) ? value : undefined;
}

const matches = (type: string, value: unknown): boolean => {
	switch (type) {
	case 'string': return typeof value === 'string';
	case 'integer': return typeof value === 'number' && Number.isSafeInteger(value);
	case 'number': return typeof value === 'number' && Number.isFinite(value);
	case 'boolean': return typeof value === 'boolean';
	case 'array': return Array.isArray(value);
	case 'object': return isPlainObject(value);
	case 'null': return value === null;
	default: return true;
	}
};

// String.prototype.isWellFormed (Node 20+) is not in the compiler's lib.
const wellFormed = (text: string): boolean => (text as string & { isWellFormed: () => boolean }).isWellFormed();

// "a string", "a string or null", "a string, an integer or null" (R-S9 P1).
const words = (types: string[]): string => {
	const w = types.map(t => article[t] ?? t);
	return w.length <= 1 ? (w[0] ?? 'valid') : `${w.slice(0, -1).join(', ')} or ${w[w.length - 1]}`;
};

// Does `value` fit `schema`? The first failing value, in argument order, depth first. Recursion follows the schema, which is finite, never the data.
// A name is built only when something fails, so a long list costs no allocation per item (R-S9 review C1).
const conforms = (value: unknown, schema: Schema, path: string, index = -1): string | undefined => {
	const types = typesOf(schema);
	if (types === undefined) return undefined;
	let fits = false;
	for (const t of types) {
		if (matches(t, value)) {
			fits = true;
			break;
		}
	}
	if (!fits) return `Argument ${index >= 0 ? `${path}[${index}]` : path} must be ${words(types)}.${done}`;
	if (Array.isArray(value)) {
		const items = asSchema(schema.items);
		if (items) {
			const here = index >= 0 ? `${path}[${index}]` : path;
			// Items of a primitive type are tested in place; only a failing item goes through the full path (and builds its name).
			const itemTypes = typesOf(items);
			const primitive = itemTypes !== undefined && itemTypes.every(t => t === 'string' || t === 'integer' || t === 'number' || t === 'boolean' || t === 'null');
			for (let i = 0; i < value.length; i++) {
				if (primitive) {
					let fitsItem = false;
					for (let k = 0; k < itemTypes.length; k++) {
						if (matches(itemTypes[k], value[i])) {
							fitsItem = true;
							break;
						}
					}
					if (fitsItem) continue;
				}
				const bad = conforms(value[i], items, here, i);
				if (bad !== undefined) return bad;
			}
		}
	} else if (isPlainObject(value)) {
		const properties = asSchema(schema.properties);
		if (properties) {
			for (const [key, sub] of Object.entries(properties)) {
				const child = asSchema(sub);
				if (!Object.hasOwn(value, key) || !child) continue;
				const bad = conforms(value[key], child, `${index >= 0 ? `${path}[${index}]` : path}.${key}`);
				if (bad !== undefined) return bad;
			}
		}
	}
	return undefined;
};

const typeCheck = (schema: Schema, args: Args): string | undefined => {
	const properties = asSchema(schema.properties);
	if (!properties) return undefined;
	// Argument order: the order the caller sent them in.
	for (const [key, value] of Object.entries(args)) {
		const child = asSchema(properties[key]);
		if (!Object.hasOwn(properties, key) || !child) continue;
		const bad = conforms(value, child, key);
		if (bad !== undefined) return bad;
	}
	return undefined;
};

// Every string in the arguments, at any depth. The name is the declared path (never an undeclared member's name). Iterative, depth first, in order.
const contentCheck = (schema: Schema, args: Args): string | undefined => {
	const bad = (text: string, name: string): string | undefined => {
		if (text.includes('\u0000')) return `Argument ${name} contains a NUL character, which Joplin can't store.${done}`;
		if (!wellFormed(text)) return `Argument ${name} is not valid Unicode (it has an unpaired surrogate).${done}`;
		return undefined;
	};
	interface Entry { value: unknown; name: string; schema?: Schema }
	const stack: Entry[] = [];
	const top = asSchema(schema.properties);
	const entries = Object.entries(args);
	for (let i = entries.length - 1; i >= 0; i--) {
		const [key, value] = entries[i];
		const declared = top !== undefined && Object.hasOwn(top, key);
		stack.push({ value, name: declared ? key : 'an argument', schema: declared ? asSchema(top[key]) : undefined });
	}
	// A top-level key is text too.
	for (const [key] of entries) {
		const refused = bad(key, top !== undefined && Object.hasOwn(top, key) ? key : 'an argument');
		if (refused !== undefined) return refused;
	}
	while (stack.length > 0) {
		const { value, name, schema: node } = stack.pop() as Entry;
		if (typeof value === 'string') {
			const refused = bad(value, name);
			if (refused !== undefined) return refused;
		} else if (Array.isArray(value)) {
			const items = asSchema(node?.items);
			// A list of strings is scanned in place, in order: no entry and no name per item (R-S9 review C1).
			let onlyStrings = true;
			for (let i = 0; i < value.length; i++) {
				if (typeof value[i] !== 'string') {
					onlyStrings = false;
					break;
				}
			}
			if (onlyStrings) {
				for (let i = 0; i < value.length; i++) {
					const text = value[i] as string;
					if (text.length === 0) continue;
					const refused = bad(text, node ? `${name}[${i}]` : name);
					if (refused !== undefined) return refused;
				}
				continue;
			}
			for (let i = value.length - 1; i >= 0; i--) stack.push({ value: value[i], name: node ? `${name}[${i}]` : name, schema: items });
		} else if (isPlainObject(value)) {
			const properties = asSchema(node?.properties);
			const own = Object.entries(value);
			for (let i = own.length - 1; i >= 0; i--) {
				const [k, v] = own[i];
				const declared = properties !== undefined && Object.hasOwn(properties, k);
				const refusedKey = bad(k, name);
				if (refusedKey !== undefined) return refusedKey;
				stack.push({ value: v, name: declared ? `${name}.${k}` : name, schema: declared ? asSchema(properties[k]) : undefined });
			}
		}
	}
	return undefined;
};

// The tag lists: the list is capped (§3), and each item is a tag title (§7, Q-S9-8).
const listArguments: Record<string, string[]> = { manage_tags: ['add', 'remove'], create_todo: ['tags'] };

const lengthCheck = (tool: string, args: Args): string | undefined => {
	const tooLong = (name: string, n: number): string => `${name} has ${n} characters; Joplin allows at most ${maxTitleLength}.${done}`;
	if (typeof args.title === 'string' && args.title.length > maxTitleLength) return tooLong('title', args.title.length);
	for (const name of listArguments[tool] ?? []) {
		const list = args[name];
		if (Array.isArray(list) && list.length > maxListItems) return `${name} has ${list.length} items; at most ${maxListItems} are accepted per call. Split the list into several calls.${done}`;
	}
	for (const name of listArguments[tool] ?? []) {
		const list = args[name];
		if (!Array.isArray(list)) continue;
		for (let i = 0; i < list.length; i++) {
			const item = list[i];
			if (typeof item === 'string' && item.length > maxTitleLength) return tooLong(`${name}[${i}]`, item.length);
		}
	}
	return undefined;
};

// R-S9 §2: the new parents; the rest of the notebook tools refuse the ids in `folderTagPrecheck` (R-S4 §7).
const parentArguments: Record<string, string[]> = { create_note: ['notebook_id'], create_todo: ['notebook_id'], update_note: ['notebook_id'], create_notebook: ['parent_id'] };

const builtInCheck = (tool: string, args: Args): string | undefined => {
	for (const name of parentArguments[tool] ?? []) {
		const value = args[name];
		if (typeof value === 'string' && Object.hasOwn(builtInFolders, value)) return builtInText(value, builtInFolders[value]);
	}
	return undefined;
};


// R-S9 addendum 2: at most this many UTF-8 bytes of note text (body, append, prepend, replace_text.replace) in one call.
export const maxNoteTextBytes = 4_194_304;

const noteText = (tool: string, args: Args): unknown[] => {
	if (tool === 'create_note' || tool === 'create_todo') return [args.body];
	if (tool !== 'update_note') return [];
	return [args.body, args.append, args.prepend, isPlainObject(args.replace_text) ? args.replace_text.replace : undefined];
};

const capCheck = (tool: string, args: Args): string | undefined => {
	let bytes = 0;
	for (const text of noteText(tool, args)) if (typeof text === 'string') bytes += Buffer.byteLength(text, 'utf8');
	return bytes > maxNoteTextBytes ? `The note text in this call is ${bytes} bytes; Notestead accepts at most ${maxNoteTextBytes} bytes of note text per MCP call. Split it into several calls, for example update_note with append.${done}` : undefined;
};

// Step 0 (addendum 2): with `additionalProperties: false` an undeclared argument (or member of a declared object) refuses the call, without naming it.
// The recursion follows the schema, never the data's depth.
const hasUndeclared = (value: unknown, schema: Schema): boolean => {
	if (Array.isArray(value)) {
		const items = asSchema(schema.items);
		// Only a list of objects can hold an undeclared member: a list of strings is never walked (R-S9 review C1).
		return items !== undefined && asSchema(items.properties) !== undefined && value.some(v => hasUndeclared(v, items));
	}
	if (!isPlainObject(value)) return false;
	const properties = asSchema(schema.properties);
	if (!properties) return false;
	for (const [key, v] of Object.entries(value)) {
		if (!Object.hasOwn(properties, key)) {
			if (schema.additionalProperties === false) return true;
			continue;
		}
		const child = asSchema(properties[key]);
		if (child && hasUndeclared(v, child)) return true;
	}
	return false;
};

// Otherwise undeclared arguments are dropped: not forwarded, not passed to a tool, not checked.
const prune = (value: unknown, schema: Schema): unknown => {
	if (Array.isArray(value)) {
		const items = asSchema(schema.items);
		return items && (asSchema(items.properties) || asSchema(items.items)) ? value.map(v => prune(v, items)) : value;
	}
	const properties = asSchema(schema.properties);
	if (!isPlainObject(value) || !properties) return value;
	const out: Args = {};
	for (const [key, v] of Object.entries(value)) {
		if (Object.hasOwn(properties, key)) {
			const child = asSchema(properties[key]);
			out[key] = child ? prune(v, child) : v;
		}
	}
	return out;
};

export type StageResult = { refused: string; args: Args } | { args: Args };

// `args` is always what survives step 0: the declared arguments (the audit line reads its ids from them, R-S9 addendum 3).
export const argumentStage = (tool: string, inputSchema: Schema, args: Args): StageResult => {
	const cleaned = prune(args, inputSchema) as Args;
	// Step 0: attach_file's `path` is refused with its own text whatever it holds (never inspected or echoed); then the strict schemas.
	if (tool === 'attach_file' && Object.hasOwn(args, 'path')) return { refused: attachPathText, args: cleaned };
	if (inputSchema.additionalProperties === false) {
		const properties = asSchema(inputSchema.properties) ?? {};
		const refused = `${tool} doesn't take one of the arguments it was given; see its schema in tools/list.${done}`;
		for (const key of Object.keys(args)) if (!Object.hasOwn(properties, key)) return { refused, args: cleaned };
		for (const [key, value] of Object.entries(args)) {
			const child = asSchema(properties[key]);
			if (child && hasUndeclared(value, child)) return { refused, args: cleaned };
		}
	}
	const checked = typeCheck(inputSchema, cleaned) ?? contentCheck(inputSchema, cleaned) ?? lengthCheck(tool, cleaned) ?? capCheck(tool, cleaned) ?? builtInCheck(tool, cleaned);
	return checked !== undefined ? { refused: checked, args: cleaned } : { args: cleaned };
};
