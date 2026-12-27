// M5-S2 M5-AC20 (R-M5 §4, ADR-0009 A4): the headless image's sqlite3 binding is compiled from source in the build stage; no prebuilt
// binary is downloaded. "CI: … a static check of the Containerfile. NEG: a fixture Containerfile without the build-from-source setting
// fails the static check."
//   `corepack yarn check:image containerfile headless <Containerfile>` (seam I1). Tags M5-AC20 (build-from-source),
//   M5-AC20 (toolchain). The setting is `npm_config_build_from_source=true` (an ENV in a build stage before the install, or inline on
//   the install's RUN). The toolchain (python3, make, g++ or build-essential) is installed only in a build stage, never in the final
//   stage, which copies the built module.
//   cf-real  the repository's packages/headless/Containerfile passes.
//   cf00a    control: a two-stage fixture with ENV npm_config_build_from_source=true and the toolchain in the build stage passes.
//   cf00b    control: the same with the setting inline on the install RUN passes.
//   cf-n1    NEG (the backlog's) the fixture without the setting: (build-from-source).
//   cf-n2    NEG the setting only in the final stage (after the install): (build-from-source).
//   cf-n3    NEG npm_config_build_from_source=false: (build-from-source).
//   cf-n4    NEG the toolchain also installed in the final stage: (toolchain), naming the package.
//   cf-n5    NEG the repository's Containerfile with every build-from-source setting removed: (build-from-source).
import { afterAll, describe, expect, jest, test } from '@jest/globals';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { findings, runCheck, verdict } from '../../support/ociImages.ts';
import type { CheckRun } from '../../support/ociImages.ts';
import { repo, scratch } from '../../support/prepublish.ts';

jest.setTimeout(10 * 60_000);

const s = scratch('m5s2-containerfile');
const real = join(repo, 'packages', 'headless', 'Containerfile');

const fixture = (opts: { env?: string; inline?: string; finalEnv?: string; finalToolchain?: boolean }): string => `ARG NODE_IMAGE=docker.io/library/node:22.23.3-bookworm-slim

FROM \${NODE_IMAGE} AS install
RUN apt-get update && apt-get install -y --no-install-recommends python3 make g++ && rm -rf /var/lib/apt/lists/*
${opts.env ? `ENV ${opts.env}\n` : ''}WORKDIR /app
COPY package.json yarn.lock .yarnrc.yml ./
COPY packages/ packages/
RUN ${opts.inline ? `${opts.inline} ` : ''}corepack yarn workspaces focus --production headless

FROM \${NODE_IMAGE}
${opts.finalEnv ? `ENV ${opts.finalEnv}\n` : ''}${opts.finalToolchain ? 'RUN apt-get update && apt-get install -y --no-install-recommends zstd g++ && rm -rf /var/lib/apt/lists/*\n' : 'RUN apt-get update && apt-get install -y --no-install-recommends zstd && rm -rf /var/lib/apt/lists/*\n'}COPY --from=install /app /app
USER 1000:1000
ENTRYPOINT ["node", "/app/packages/headless/bin/supervisor.ts"]
`;

const write = (text: string): string => {
	const path = join(s.dir('cf'), 'Containerfile');
	writeFileSync(path, text);
	return path;
};
const check = (path: string): CheckRun => runCheck(['containerfile', 'headless', path]);
const expectPass = (c: CheckRun): void => {
	expect({ ...verdict(c), output: c.status === 0 ? '' : c.output }).toEqual({ status: 0, rules: [], output: '' });
};
const expectOnly = (c: CheckRun, rule: string, names: string[] = []): void => {
	expect({ ...verdict(c), output: c.rules.length === 1 && c.rules[0] === rule ? '' : c.output }).toEqual({ status: 1, rules: [rule], output: '' });
	const lines = findings(c, rule).join('\n');
	for (const n of names) expect({ names: n, found: lines.includes(n) }).toEqual({ names: n, found: true });
};

describe('M5-AC20 the headless Containerfile builds sqlite3 from source (integration, static check)', () => {
	afterAll(() => s.cleanup());

	test('cf-real the repository\'s packages/headless/Containerfile passes', () => {
		expectPass(check(real));
	});

	test('cf00a control: ENV npm_config_build_from_source=true in the build stage passes', () => {
		expectPass(check(write(fixture({ env: 'npm_config_build_from_source=true' }))));
	});

	test('cf00b control: the setting inline on the install RUN passes', () => {
		expectPass(check(write(fixture({ inline: 'npm_config_build_from_source=true' }))));
	});

	test('cf-n1 NEG no build-from-source setting: (build-from-source)', () => {
		expectOnly(check(write(fixture({}))), 'M5-AC20 (build-from-source)', ['npm_config_build_from_source']);
	});

	test('cf-n2 NEG the setting only in the final stage: (build-from-source)', () => {
		expectOnly(check(write(fixture({ finalEnv: 'npm_config_build_from_source=true' }))), 'M5-AC20 (build-from-source)', ['npm_config_build_from_source']);
	});

	test('cf-n3 NEG npm_config_build_from_source=false: (build-from-source)', () => {
		expectOnly(check(write(fixture({ env: 'npm_config_build_from_source=false' }))), 'M5-AC20 (build-from-source)', ['npm_config_build_from_source']);
	});

	test('cf-n4 NEG the toolchain also in the final stage: (toolchain), naming g++', () => {
		expectOnly(check(write(fixture({ env: 'npm_config_build_from_source=true', finalToolchain: true }))), 'M5-AC20 (toolchain)', ['g++']);
	});

	test('cf-n5 NEG the repository\'s Containerfile with every build-from-source setting removed: (build-from-source)', () => {
		const text = readFileSync(real, 'utf8')
			.split('\n')
			.filter(l => !/^\s*ENV\s+npm_config_build_from_source\b/i.test(l))
			.map(l => l.replace(/\bnpm_config_build_from_source=\S+\s*/gi, ''))
			.join('\n');
		expectOnly(check(write(text)), 'M5-AC20 (build-from-source)', ['npm_config_build_from_source']);
	});
});
