// Self-test of tests/support/ghaExpr.ts (docs/test-plans/M5-S3.md §Harness, hx-ex): the evaluator the M5-S3 workflow rows use to
// decide whether a job's real `if:` lets it run. Expected values are GitHub's documented semantics (docs.github.com "Evaluate
// expressions in workflows and actions", "Operators" and "Functions", checked 2026-12-28), including the pitfalls a release
// condition can hit: case-insensitive ==, loose coercion, `&&`/`||` returning operands, the string 'false' being truthy, and the
// implicit success() of a job `if:`.
//   hx-ex01 literals and operators;  hx-ex02 loose equality and coercion;  hx-ex03 contexts, missing properties, indexes;
//   hx-ex04 functions;  hx-ex05 runsIf: implicit success(), status functions, ${{ }} wrapper;  hx-ex06 unsupported syntax throws.
import { describe, expect, test } from '@jest/globals';
import { evaluate, runsIf } from '../../support/ghaExpr.ts';
import type { Value } from '../../support/ghaExpr.ts';

const ctx: Record<string, Value> = {
	github: { event_name: 'workflow_dispatch', ref: 'refs/heads/main', event: { inputs: { dry_run: 'false' } } },
	inputs: { dry_run: false, name: 'X' },
	needs: { plan: { result: 'success', outputs: { release_created: 'true', version: '0.3.1', tags: '["0.3.1","latest"]' } } },
};

describe('hx-ex the GitHub expression evaluator', () => {
	test.each([
		['true && false', false], ['true || false', true], ['!true', false], ['!0', true], ["!''", true], ['!null', true],
		['1 < 2', true], ['2 <= 2', true], ["'b' > 'A'", true], ['(1 == 1) && (2 != 3)', true],
		["'' || 'fallback'", 'fallback'], ["'first' && 'second'", 'second'], ['null && 1', null], ['0 || false', false],
		["'it''s'", "it's"], ['0x10 == 16', true], ['1e2 == 100', true], ['-1 < 0', true],
	] as [string, Value][])('hx-ex01 %s', (expr, expected) => {
		expect(evaluate(expr, ctx)).toEqual(expected);
	});

	test.each([
		["'Main' == 'main'", true], ["1 == '1'", true], ['null == 0', true], ["'' == 0", true], ['true == 1', true], ["'abc' == 0", false],
		["'true' == true", false], ['false == 0', true], ["'1.0' == 1", true],
	] as [string, boolean][])('hx-ex02 %s', (expr, expected) => {
		expect(evaluate(expr, ctx)).toBe(expected);
	});

	test.each([
		['github.event_name', 'workflow_dispatch'], ["github['ref']", 'refs/heads/main'], ['github.missing.deeper', null], ['nope', null],
		['inputs.dry_run', false], ['github.event.inputs.dry_run', 'false'], ['needs.plan.outputs.release_created', 'true'],
		['fromJSON(needs.plan.outputs.tags)[1]', 'latest'], ['NEEDS.Plan.Outputs.Version', '0.3.1'],
	] as [string, Value][])('hx-ex03 %s', (expr, expected) => {
		expect(evaluate(expr, ctx)).toEqual(expected);
	});

	test.each([
		["contains('Hello world', 'WORLD')", true], ["contains(fromJSON('[\"a\",\"b\"]'), 'B')", true], ["startsWith(github.ref, 'refs/heads/')", true],
		["endsWith(needs.plan.outputs.version, '-rc.1')", false], ["format('{0}-{1}', 'a', 1)", 'a-1'], ["join(fromJSON('[1,2]'), '+')", '1+2'],
		["fromJSON('true')", true],
	] as [string, Value][])('hx-ex04 %s', (expr, expected) => {
		expect(evaluate(expr, ctx)).toEqual(expected);
	});

	test('hx-ex05 runsIf: implicit success(), status functions, the ${{ }} wrapper, the string-input pitfall', () => {
		const failed = { success: false, failure: true, cancelled: false };
		expect({
			none: runsIf(undefined, ctx),
			noneFailed: runsIf(undefined, ctx, failed),
			plain: runsIf("github.ref == 'refs/heads/main'", ctx),
			plainFailed: runsIf("github.ref == 'refs/heads/main'", ctx, failed),
			always: runsIf('always()', ctx, failed),
			wrapped: runsIf('${{ needs.plan.outputs.release_created == \'true\' }}', ctx),
			boolInput: runsIf('!inputs.dry_run', ctx),
			stringInput: runsIf('!github.event.inputs.dry_run', ctx),
			literalFalse: runsIf(false, ctx),
		}).toEqual({ none: true, noneFailed: false, plain: true, plainFailed: false, always: true, wrapped: true, boolInput: true, stringInput: false, literalFalse: false });
	});

	test.each([['github.*.ref'], ['a ? b : c'], ['hashFiles(\'x\')'], ["'open"], ['(1']])('hx-ex06 %s throws', expr => {
		expect(() => evaluate(expr, ctx)).toThrow();
	});
});
