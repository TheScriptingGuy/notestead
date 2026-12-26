// The one precheck stage (ADR-0004 R-S9 §0): every `tools/call` runs these checks on its arguments before `withApi`, on every transport, against
// the descriptor `tools/list` serves for the tool. The first failure is the answer; every text ends in " Nothing was changed.". Order:
//   1. types (§5), 2. NUL and unpaired surrogates (§6), 3. title length (§7) and list length (§3), 4. the built-in folder ids as a parent (§2).
// Names in the texts are the schema's property names, never a value. The cost is linear in the size of the arguments, and no walk recurses on
// the data's depth (a request may nest 50 000 levels deep).
import { builtInFolders, builtInText } from './toolTable.ts';

type Args = Record<string, unknown>;
type Schema = Record<string, unknown>;

export const maxListItems = 50;
// Upstream's own limit and measure (`BaseModel.ts`: `title.length > 4096`, UTF-16 code units).
export const maxTitleLength = 4096;

const done = ' Nothing was changed.';

const article: Record<string, string> = { string: 'a string', integer: 'an integer', number: 'a number', boolean: 'true or false', array: 'an array', object: 'an object', null: 'null' };

const typesOf = (schema: Schema | undefined): string[] | undefined => {
	const type = schema?.type;
	if (typeof type === 'string') return [type];
	if (Array.isArray(type) && type.every(t => typeof t === 'string')) return type as string[];
	return undefined;
};

const isPlainObject = (value: unknown): value is Args => typeof value === 'object' && value !== null && !Array.isArray(value);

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

const asSchema = (value: unknown): Schema | undefined => (isPlainObject(value) ? value : undefined);

// A description of what a schema accepts ("a string", "an array of strings", "a string or null").
const describeType = (schema: Schema): string => {
	const types = typesOf(schema) ?? [];
	const parts = types.map(t => {
		if (t !== 'array') return article[t] ?? t;
		const item = typesOf(asSchema(schema.items));
		return item && item.length === 1 ? `an array of ${article[item[0]]?.replace(/^an? /, '') ?? item[0]}s` : 'an array';
	});
	return parts.length <= 1 ? (parts[0] ?? 'valid') : `${parts.slice(0, -1).join(', ')} or ${parts[parts.length - 1]}`;
};

// Does `value` fit `schema`? Recursion follows the schema, which is finite, never the data.
const conforms = (value: unknown, schema: Schema, name: string): string | undefined => {
	const types = typesOf(schema);
	if (types === undefined) return undefined;
	if (!types.some(t => matches(t, value))) return `Argument ${name} must be ${describeType(schema)}.${done}`;
	if (Array.isArray(value)) {
		const items = asSchema(schema.items);
		if (items) {
			for (const item of value) {
				const bad = conforms(item, items, name);
				if (bad !== undefined) return bad;
			}
		}
	} else if (isPlainObject(value)) {
		const properties = asSchema(schema.properties);
		if (properties) {
			for (const [key, sub] of Object.entries(properties)) {
				const child = asSchema(sub);
				if (!Object.hasOwn(value, key) || !child) continue;
				const bad = conforms(value[key], child, `${name}.${key}`);
				if (bad !== undefined) return bad;
			}
		}
	}
	return undefined;
};

const typeCheck = (schema: Schema, args: Args): string | undefined => {
	const properties = asSchema(schema.properties);
	if (!properties) return undefined;
	for (const [key, sub] of Object.entries(properties)) {
		const child = asSchema(sub);
		if (!Object.hasOwn(args, key) || !child) continue;
		const bad = conforms(args[key], child, key);
		if (bad !== undefined) return bad;
	}
	return undefined;
};

// The name an argument has in a text: the schema's property name; nothing the caller chose.
const nameIn = (schema: Schema, key: string): string => (Object.hasOwn(asSchema(schema.properties) ?? {}, key) ? key : 'an extra argument');

// Every string in the arguments, at any depth, with the name of the top-level argument it is under. Iterative.
const contentCheck = (schema: Schema, args: Args): string | undefined => {
	for (const [key, top] of Object.entries(args)) {
		const name = nameIn(schema, key);
		const stack: unknown[] = [top];
		while (stack.length > 0) {
			const value = stack.pop();
			if (typeof value === 'string') {
				if (value.includes('\u0000')) return `Argument ${name} contains a NUL character, which Joplin can't store.${done}`;
				if (!wellFormed(value)) return `Argument ${name} is not valid Unicode (it has an unpaired surrogate).${done}`;
			} else if (Array.isArray(value)) {
				for (const item of value) stack.push(item);
			} else if (isPlainObject(value)) {
				for (const [k, v] of Object.entries(value)) {
					// A key is text too.
					if (k.includes('\u0000')) return `Argument ${name} contains a NUL character, which Joplin can't store.${done}`;
					if (!wellFormed(k)) return `Argument ${name} is not valid Unicode (it has an unpaired surrogate).${done}`;
					stack.push(v);
				}
			}
		}
	}
	return undefined;
};

// The tag lists: each item is a tag title (§7), and the list is capped (§3).
const listArguments: Record<string, string[]> = { manage_tags: ['add', 'remove'], create_todo: ['tags'] };

const lengthCheck = (tool: string, args: Args): string | undefined => {
	const tooLong = (name: string, n: number): string => `${name} has ${n} characters; Joplin allows at most ${maxTitleLength}.${done}`;
	if (typeof args.title === 'string' && args.title.length > maxTitleLength) return tooLong('title', args.title.length);
	for (const name of listArguments[tool] ?? []) {
		const list = args[name];
		if (!Array.isArray(list)) continue;
		for (const item of list) if (typeof item === 'string' && item.length > maxTitleLength) return tooLong(name, item.length);
	}
	for (const name of listArguments[tool] ?? []) {
		const list = args[name];
		if (Array.isArray(list) && list.length > maxListItems) return `${name} has ${list.length} items; at most ${maxListItems} are accepted per call. Split the list into several calls.${done}`;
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

export const argumentPrecheck = (tool: string, inputSchema: Schema, args: Args): string | undefined => typeCheck(inputSchema, args) ?? contentCheck(inputSchema, args) ?? lengthCheck(tool, args) ?? builtInCheck(tool, args);
