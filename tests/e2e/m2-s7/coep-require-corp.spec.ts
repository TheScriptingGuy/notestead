// M2-AC17 with COEP=require-corp (docs/test-plans/M2-S7.md; M2-AC17 as proposed 2026-12-01, ADR-0001 amendment).
// M2-AC17-02: the `web` container starts with COEP=require-corp and upstream's service worker is allowed. Load U's first document is
// require-corp; load W is credentialless although the server says require-corp (F1: the worker overrides the setting); load C is
// require-corp + CORP cross-origin. M2-AC17-04: no service worker (serviceWorkers: block): load B, require-corp from the server alone,
// so the no-CORP image is blocked and the CORP cross-origin one renders (the AC's "blocked unless it carries CORP").
// Needs the real upstream bundle in the web image: NOTESTEAD_WEB_ARTIFACT=<CI artifact dir> (or NOTESTEAD_WEB_IMAGE).
import { coepTest as test } from '../support/coepProbe.ts';
import { longSpecTimeoutMs } from '../support/timeouts.ts';
import { runBlockedFlow, runWorkerFlow } from './support.ts';

test.describe('M2-AC17 COEP=require-corp', () => {
	test.describe.configure({ timeout: longSpecTimeoutMs });

	test('M2-AC17-02 with upstream\'s service worker, the effective policy of loads U, W and C holds in require-corp mode: isolation, OPFS and sync on every load, and the worker overrides the setting on W (F1)', async ({ stack, e2eeAccount, headlessService, dataApi, extraWebs, appContexts, coepProbe }) => {
		await runWorkerFlow({ stack, account: e2eeAccount, service: headlessService, dataApi, extraWebs, appContexts, probe: coepProbe }, 'require-corp');
	});

	test('M2-AC17-04 without a service worker require-corp governs (load B): isolation, OPFS, sync, the no-CORP image is blocked, the CORP cross-origin image renders, same-origin is blocked, also after a reload', async ({ stack, e2eeAccount, headlessService, dataApi, extraWebs, appContexts, coepProbe }) => {
		await runBlockedFlow({ stack, account: e2eeAccount, service: headlessService, dataApi, extraWebs, appContexts, probe: coepProbe }, 'require-corp');
	});
});
