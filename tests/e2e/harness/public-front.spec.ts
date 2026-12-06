// M2-S8-H01 (docs/test-plans/M2-S8.md D2): the `publicFront` stand-in for the server's public URL, proven on its own before the M2-AC14
// specs rely on it.
//   - a page opened on https://joplin.example.test/api/ping shows the real server's {"status":"ok",...}: the host map, the throwaway
//     certificate and the kept Host (`Invalid origin` otherwise) all work, and the request is in the front's hit log (positive control);
//   - a page on https://other.example.test/ (not mapped) does not resolve: the map is exact (negative control).
// Needs the real upstream bundle in the web image: NOTESTEAD_WEB_ARTIFACT=<CI artifact dir> (or NOTESTEAD_WEB_IMAGE).
import { requireUpstreamBundle } from '../support/bundle.ts';
import { publishTest as test, expect } from '../support/publicFront.ts';
import { longSpecTimeoutMs } from '../support/timeouts.ts';

test.describe('M2-S8 H01 the public front harness', () => {
	test.describe.configure({ timeout: longSpecTimeoutMs });

	test('M2-S8-H01 a page on https://joplin.example.test shows the real server\'s ping through the front, and an unmapped host does not resolve', async ({ stack, appContexts, publicFront }) => {
		await requireUpstreamBundle(stack, 'M2-S8');
		if (!stack.webUrl) throw new Error('the stack has no web URL');
		const ctx = await appContexts.open(stack.webUrl, 'front', { ignoreHTTPSErrors: true });
		ctx.network.allow(`${publicFront.origin}/`);
		ctx.network.allow('https://other.example.test/');
		const response = await ctx.page.goto(`${publicFront.origin}/api/ping`);
		expect(response?.status(), 'the front answers with the server\'s status').toBe(200);
		const ping = JSON.parse(await ctx.page.locator('body').innerText()) as { status?: string };
		expect(ping.status, 'the body is the server\'s ping').toBe('ok');
		expect(publicFront.hits().filter(h => h.method === 'GET' && h.path === '/api/ping').map(h => h.status), 'the request is in the hit log').toEqual([200]);
		await expect(ctx.page.goto('https://other.example.test/'), 'a host that is not mapped does not resolve').rejects.toThrow(/ERR_NAME_NOT_RESOLVED/);
		expect(publicFront.hits().filter(h => h.path === '/'), 'the unmapped host never reached the front').toEqual([]);
	});
});
