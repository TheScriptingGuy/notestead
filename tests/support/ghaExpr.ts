// A GitHub Actions expression evaluator for static workflow rows (docs/test-plans/M5-S3.md §Harness, hx-ex). The rows evaluate a job's
// or step's real `if:` against fixture contexts (event, ref, inputs, needs outputs) instead of matching its text, so "publish never
// runs in a dry run" is checked as GitHub would decide it. Semantics follow GitHub's "Evaluate expressions in workflows and actions"
// (docs.github.com, checked 2026-12-28):
//   - literals: null, true, false, numbers (decimal, 0x hex, exponent), 'strings' with '' as the escaped quote;
//   - operators, highest first: ( ) [ ] . ! < <= > >= == != && ||;
//   - == and != are loose: operands of different types are coerced to numbers (null 0, true 1, false 0, a string by Number(), '' 0,
//     NaN unequal to everything); strings compare case-insensitively; objects and arrays only by identity;
//   - && and || return an operand (the first falsy / truthy one, else the last), not a boolean; falsy: false, 0, -0, '', null, NaN;
//   - a property of null or a missing property is null; `*` filters are not supported (an error, never a guess);
//   - functions: contains, startsWith, endsWith (case-insensitive), format, join, toJSON, fromJSON, and the status functions
//     success(), always(), failure(), cancelled() from the fixture's status;
//   - an `if:` that calls no status function is evaluated as `success() && (<if>)`; a `${{ }}` wrapper is optional there.
// No dependency. Unsupported syntax throws with the position, so a row never passes on an expression the evaluator misreads.

export type Value = null | boolean | number | string | Value[] | { [k: string]: Value };
export interface Status { success: boolean; failure: boolean; cancelled: boolean }
export const allSucceeded: Status = { success: true, failure: false, cancelled: false };

type Tok = { k: 'num'; v: number } | { k: 'str'; v: string } | { k: 'id'; v: string } | { k: 'op'; v: string };

const tokenize = (src: string): Tok[] => {
	const out: Tok[] = [];
	let i = 0;
	while (i < src.length) {
		const c = src[i];
		if (/\s/.test(c)) { i++; continue; }
		if (c === "'") {
			let s = '';
			i++;
			for (;;) {
				if (i >= src.length) throw new Error(`unterminated string in ${JSON.stringify(src)}`);
				if (src[i] === "'") {
					if (src[i + 1] === "'") { s += "'"; i += 2; continue; }
					i++;
					break;
				}
				s += src[i++];
			}
			out.push({ k: 'str', v: s });
			continue;
		}
		const two = src.slice(i, i + 2);
		if (['==', '!=', '<=', '>=', '&&', '||'].includes(two)) { out.push({ k: 'op', v: two }); i += 2; continue; }
		if ('()[].,!<>'.includes(c)) { out.push({ k: 'op', v: c }); i++; continue; }
		const num = /^(0x[0-9a-fA-F]+|-?\d+(\.\d+)?([eE][+-]?\d+)?)/.exec(src.slice(i));
		if (num && !(c === '-' && out.length > 0 && out[out.length - 1].k !== 'op')) { out.push({ k: 'num', v: Number(num[0]) }); i += num[0].length; continue; }
		const id = /^[A-Za-z_][A-Za-z0-9_-]*/.exec(src.slice(i));
		if (id) { out.push({ k: 'id', v: id[0] }); i += id[0].length; continue; }
		throw new Error(`unsupported character ${JSON.stringify(c)} at ${i} in ${JSON.stringify(src)}`);
	}
	return out;
};

type Node =
	| { t: 'lit'; v: Value }
	| { t: 'ctx'; name: string }
	| { t: 'get'; obj: Node; key: Node }
	| { t: 'not'; e: Node }
	| { t: 'bin'; op: string; l: Node; r: Node }
	| { t: 'call'; name: string; args: Node[] };

const parse = (src: string): Node => {
	const toks = tokenize(src);
	let p = 0;
	const peek = (v?: string): boolean => p < toks.length && toks[p].k === 'op' && (v === undefined || toks[p].v === v);
	const expect = (v: string): void => {
		if (!peek(v)) throw new Error(`expected ${v} at token ${p} in ${JSON.stringify(src)}`);
		p++;
	};
	const primary = (): Node => {
		const t = toks[p];
		if (!t) throw new Error(`unexpected end of ${JSON.stringify(src)}`);
		if (t.k === 'num' || t.k === 'str') { p++; return { t: 'lit', v: t.v }; }
		if (t.k === 'op' && t.v === '(') { p++; const e = or(); expect(')'); return e; }
		if (t.k === 'id') {
			p++;
			if (t.v === 'true') return { t: 'lit', v: true };
			if (t.v === 'false') return { t: 'lit', v: false };
			if (t.v === 'null') return { t: 'lit', v: null };
			if (peek('(')) {
				p++;
				const args: Node[] = [];
				if (!peek(')')) {
					args.push(or());
					while (peek(',')) { p++; args.push(or()); }
				}
				expect(')');
				return { t: 'call', name: t.v.toLowerCase(), args };
			}
			return { t: 'ctx', name: t.v };
		}
		throw new Error(`unexpected token ${JSON.stringify(t.v)} at ${p} in ${JSON.stringify(src)}`);
	};
	const postfix = (): Node => {
		let e = primary();
		for (;;) {
			if (peek('.')) {
				p++;
				const t = toks[p];
				if (t?.k === 'op' && t.v === '*') throw new Error(`object filters (.*) are not supported: ${JSON.stringify(src)}`);
				if (!t || t.k !== 'id') throw new Error(`expected a property name at ${p} in ${JSON.stringify(src)}`);
				p++;
				e = { t: 'get', obj: e, key: { t: 'lit', v: t.v } };
			} else if (peek('[')) {
				p++;
				const key = or();
				expect(']');
				e = { t: 'get', obj: e, key };
			} else return e;
		}
	};
	const unary = (): Node => {
		if (peek('!')) { p++; return { t: 'not', e: unary() }; }
		return postfix();
	};
	const level = (next: () => Node, ops: string[]) => (): Node => {
		let l = next();
		for (;;) {
			const t = toks[p];
			if (t?.k !== 'op' || !ops.includes(t.v)) break;
			p++;
			l = { t: 'bin', op: t.v, l, r: next() };
		}
		return l;
	};
	const rel = level(unary, ['<', '<=', '>', '>=']);
	const eq = level(rel, ['==', '!=']);
	const and = level(eq, ['&&']);
	const or = level(and, ['||']);
	const e = or();
	if (p !== toks.length) throw new Error(`unexpected trailing token ${JSON.stringify(toks[p].v)} in ${JSON.stringify(src)}`);
	return e;
};

export const truthy = (v: Value): boolean => !(v === false || v === null || v === '' || (typeof v === 'number' && (v === 0 || Number.isNaN(v))));

const toNumber = (v: Value): number => {
	if (v === null) return 0;
	if (typeof v === 'boolean') return v ? 1 : 0;
	if (typeof v === 'number') return v;
	if (typeof v === 'string') return v.trim() === '' ? 0 : Number(v);
	return Number.NaN;
};

const looseEqual = (a: Value, b: Value): boolean => {
	if (typeof a === 'string' && typeof b === 'string') return a.toLowerCase() === b.toLowerCase();
	if (typeof a === 'object' && a !== null) return a === b;
	if (typeof b === 'object' && b !== null) return false;
	if (typeof a === typeof b && typeof a !== 'string') return a === b;
	const x = toNumber(a);
	const y = toNumber(b);
	return !Number.isNaN(x) && !Number.isNaN(y) && x === y;
};

const compare = (a: Value, b: Value): number => {
	if (typeof a === 'string' && typeof b === 'string') {
		const x = a.toLowerCase();
		const y = b.toLowerCase();
		return x < y ? -1 : x > y ? 1 : 0;
	}
	const x = toNumber(a);
	const y = toNumber(b);
	if (Number.isNaN(x) || Number.isNaN(y)) return Number.NaN;
	return x - y;
};

const str = (v: Value): string => (v === null ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v));

const usesStatus = (n: Node): boolean => {
	if (n.t === 'call') return ['success', 'always', 'failure', 'cancelled'].includes(n.name) || n.args.some(usesStatus);
	if (n.t === 'get') return usesStatus(n.obj) || usesStatus(n.key);
	if (n.t === 'not') return usesStatus(n.e);
	if (n.t === 'bin') return usesStatus(n.l) || usesStatus(n.r);
	return false;
};

const evalNode = (n: Node, ctx: Record<string, Value>, status: Status): Value => {
	switch (n.t) {
	case 'lit': return n.v;
	case 'ctx': {
		// Context names are case-insensitive, like property names.
		const found = Object.keys(ctx).find(x => x.toLowerCase() === n.name.toLowerCase());
		return found === undefined ? null : ctx[found];
	}
	case 'get': {
		const o = evalNode(n.obj, ctx, status);
		const k = evalNode(n.key, ctx, status);
		if (o === null || typeof o !== 'object') return null;
		if (Array.isArray(o)) return typeof k === 'number' ? (o[k] ?? null) : null;
		const key = str(k);
		const found = Object.keys(o).find(x => x.toLowerCase() === key.toLowerCase());
		return found === undefined ? null : o[found];
	}
	case 'not': return !truthy(evalNode(n.e, ctx, status));
	case 'bin': {
		if (n.op === '&&') { const l = evalNode(n.l, ctx, status); return truthy(l) ? evalNode(n.r, ctx, status) : l; }
		if (n.op === '||') { const l = evalNode(n.l, ctx, status); return truthy(l) ? l : evalNode(n.r, ctx, status); }
		const l = evalNode(n.l, ctx, status);
		const r = evalNode(n.r, ctx, status);
		if (n.op === '==') return looseEqual(l, r);
		if (n.op === '!=') return !looseEqual(l, r);
		const c = compare(l, r);
		if (Number.isNaN(c)) return false;
		return n.op === '<' ? c < 0 : n.op === '<=' ? c <= 0 : n.op === '>' ? c > 0 : c >= 0;
	}
	case 'call': {
		const a = n.args.map(x => evalNode(x, ctx, status));
		switch (n.name) {
		case 'success': return status.success;
		case 'always': return true;
		case 'failure': return status.failure;
		case 'cancelled': return status.cancelled;
		case 'contains':
			if (Array.isArray(a[0])) return a[0].some(x => looseEqual(x, a[1]));
			return str(a[0]).toLowerCase().includes(str(a[1]).toLowerCase());
		case 'startswith': return str(a[0]).toLowerCase().startsWith(str(a[1]).toLowerCase());
		case 'endswith': return str(a[0]).toLowerCase().endsWith(str(a[1]).toLowerCase());
		case 'format': return str(a[0]).replace(/\{(\d+)\}/g, (_m, i: string) => str(a[1 + Number(i)] ?? null)).replace(/\{\{/g, '{').replace(/\}\}/g, '}');
		case 'join': return Array.isArray(a[0]) ? a[0].map(str).join(a.length > 1 ? str(a[1]) : ',') : str(a[0]);
		case 'tojson': return JSON.stringify(a[0], null, 2);
		case 'fromjson': return JSON.parse(str(a[0])) as Value;
		default: throw new Error(`unsupported function ${n.name}()`);
		}
	}
	}
};

const unwrap = (src: string): string => {
	const m = /^\s*\$\{\{([\s\S]*)\}\}\s*$/.exec(src);
	return m ? m[1] : src;
};

// The value of one expression (with or without its ${{ }}).
export const evaluate = (expr: string, ctx: Record<string, Value>, status: Status = allSucceeded): Value => evalNode(parse(unwrap(expr)), ctx, status);

// Whether a job or step with this `if:` runs (undefined: no condition, so success()). A boolean or number `if:` is taken as written.
export const runsIf = (cond: unknown, ctx: Record<string, Value>, status: Status = allSucceeded): boolean => {
	if (cond === undefined || cond === null) return status.success;
	if (typeof cond === 'boolean') return status.success && cond;
	if (typeof cond === 'number') return status.success && cond !== 0;
	if (typeof cond !== 'string') throw new Error(`an if: must be a string, boolean or number, not ${JSON.stringify(cond)}`);
	const node = parse(unwrap(cond));
	const v = evalNode(node, ctx, status);
	return usesStatus(node) ? truthy(v) : status.success && truthy(v);
};
