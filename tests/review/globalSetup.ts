// globalSetup of the review runs (tests/review/playwright.review.config.ts): the run's secret registry file, which the redacting
// reporter reads (tests/support/secrets.ts), and the work directory the contract image helpers build in (tests/contract/support/
// headless.ts `work()`; the E2EE device fixture image). Both are set in the environment the workers inherit.
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createSecretsFile } from '../support/secrets.ts';

const globalSetup = (): void => {
	createSecretsFile();
	process.env.NOTESTEAD_CONTRACT_WORK ??= mkdtempSync(join(tmpdir(), 'nst-review-'));
	process.env.NOTESTEAD_CONTRACT_RUN ??= `review${Date.now().toString(36)}${process.pid.toString(36)}`;
};

export default globalSetup;
