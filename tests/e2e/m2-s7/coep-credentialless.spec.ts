// M2-AC17 with COEP=credentialless, the image's default (docs/test-plans/M2-S7.md; M2-AC17 as proposed 2026-12-01, ADR-0001 amendment).
// M2-AC17-01: upstream's service worker is allowed; the `web` container starts WITHOUT a COEP variable, so a changed default fails
// the first reading (D8). Loads U (first document, not controlled), W (a reload while the worker runs: credentialless from the
// worker) and C (a reload after the worker was stopped: require-corp + CORP cross-origin from the worker), each with isolation, the
// OPFS-backed database, a sync both ways and the three probe images in the note viewer (F1). M2-AC17-03: no service worker at
// all (serviceWorkers: block): load B, the server's header alone, before and after a reload.
// Needs the real upstream bundle in the web image: NOTESTEAD_WEB_ARTIFACT=<CI artifact dir> (or NOTESTEAD_WEB_IMAGE).
import { coepTest as test } from '../support/coepProbe.ts';
import { longSpecTimeoutMs } from '../support/timeouts.ts';
import { runBlockedFlow, runWorkerFlow } from './support.ts';

test.describe('M2-AC17 COEP=credentialless (the default)', () => {
	test.describe.configure({ timeout: longSpecTimeoutMs });

	test('M2-AC17-01 with upstream\'s service worker, the effective policy of loads U, W and C holds: isolation, OPFS and sync on every load, and external images behave per F1', async ({ stack, e2eeAccount, headlessService, dataApi, extraWebs, appContexts, coepProbe }) => {
		await runWorkerFlow({ stack, account: e2eeAccount, service: headlessService, dataApi, extraWebs, appContexts, probe: coepProbe }, 'credentialless');
	});

	test('M2-AC17-03 without a service worker the server\'s credentialless governs (load B): isolation, OPFS, sync, no-CORP and cross-origin images render, same-origin is blocked, also after a reload', async ({ stack, e2eeAccount, headlessService, dataApi, extraWebs, appContexts, coepProbe }) => {
		await runBlockedFlow({ stack, account: e2eeAccount, service: headlessService, dataApi, extraWebs, appContexts, probe: coepProbe }, 'credentialless');
	});
});
