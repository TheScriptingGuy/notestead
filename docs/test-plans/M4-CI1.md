# M4-CI1 test plan: shard the contract layer

- **Story:** M4-CI1 (`docs/backlog/M4.md` §M4-CI1), branch `feat/M4-CI1-contract-shards`, cut from `main` `d8104a5`. Owner: ci-cd-specialist.
- **ADRs:**
  - 0004 R-S2 §10: sharding scheduled before M4-S6 merges.
  - 0007: the test layers and CI.
  - **0007 A7** (`2c16e11`, merged `234cf6f`): the Q1/Q2 rulings. E2E gets its own job, an aggregating job reads every result, the shard step limit is 90 min, and the re-shard trigger is 70 min measured.
- **Budget context:** `docs/delivery/ci-step-budgets.md`. The unsharded contract step had a 120 min limit and a 105 min trigger.
- **Criteria:**
  - **M4-CI1-AC1:** disjoint, covering shards on both runners; a check that fails the workflow; the NEG.
  - **M4-CI1-AC2:** each shard under 80 min on the merging run; `ci-step-budgets.md` updated. A7 adds the note in `docs/backlog/M4.md`: E2E has its own job, and the aggregating job fails on a missing result artifact.

## How to run
- **The rows (light, no containers):** `node --test --test-concurrency=1 --test-reporter=spec tests/acceptance/m4-ci1/contract-shards.test.mts`.
  - They are part of `corepack yarn test:acceptance`, which `ci.yml` runs on x64 and arm64.
  - `CS-03` and `CS-06` call `jest -c jest.contract.config.js --listTests`. It lists files without running globalSetup: 2 s on the Pi, no containers.
- **The other e2e.yml guards that the A7 layout touches** (run with the rows above):
  - `tests/acceptance/dns-2/*.test.mts`
  - `tests/acceptance/m1-s8/ac22-e2e-workflow.test.mts`
  - `tests/acceptance/ci-e2e-browser-gate/*.test.mts`
  - `tests/acceptance/m2-s7/ac18-firefox-ci.test.mts`
  - `tests/acceptance/cc-char/nightly-characterisation.test.mts`
  - `tests/acceptance/ci-m2-s2/timeouts.test.mts`
- **AC2** is CI evidence: the e2e run of the merging commit, on both runners.

## Acceptance criteria → tests

| Criterion (part) | Test IDs | Layer | Fixtures | Negative control | Data-level assertion |
|---|---|---|---|---|---|
| AC1: the check's interface exists | `CS-00` | acceptance (node:test) | `.github/scripts/contract-shards.ts` | | the six S2 functions are exported |
| AC1: "fails when a file is in no shard, or in two" (the rule) | `CS-01`, `CS-02` | acceptance | inline maps over inline file lists | `CS-01` positive control: a covering, disjoint map gives `[]` | each fault gives exactly its message (S2); a directory entry `m3-s6/` does not cover `m3-s6c/` |
| AC1: the check sees the real contract set | `CS-03` | acceptance | the repository | | `contractFiles(repo)` equals Jest's own `--listTests` set for `jest.contract.config.js` (47 files at `d8104a5`) |
| AC1: the committed shards are disjoint and cover every contract file; at least two; both runners | `CS-04`, `CS-06` | acceptance | `.github/contract-shards.json` | an unknown shard name exits 1 | `shardProblems(real set, map)` is `[]`; `runners` is exactly the two ADR-0012 test runners (the same as DNS-2 g2); per shard, Jest's `--listTests --runTestsByPath <its files>` lists exactly those files; pairwise disjoint; the union is the set |
| AC1 **NEG:** a fixture contract file left out of the shard lists fails the check | `CS-05` | acceptance | the committed map; `tests/contract/zz-m4ci1-neg/left-out.test.ts` (as data, and as an empty file in a temporary tree) | control: the same temporary tree without it, `check --root <tmp>` exits 0 | as data: exactly `in no shard: tests/contract/zz-m4ci1-neg/left-out.test.ts`; the CLI exits 1 naming it |
| AC1: "on both runners … at least two shards"; "a check fails the workflow"; E2E in its own job (A7 §1) | `CS-07` (W1–W9 inline), `CS-08` (`e2e.yml`) | acceptance | inline workflows built as objects; the DNS-2 steps from `tests/fixtures/dns-2/workflows/valid.yml.fixture`; `.github/workflows/e2e.yml` | `CS-07`: two positive controls, 37 NEGs (at least one per rule, among them E2E pinned inside a shard job), and today's unsharded layout flagged (W1, W4, W7, W8) | `e2e.yml` has no W1–W9 finding with the committed shard names |
| AC2 / A7 §1: the aggregating job fails when an expected result artifact is missing | `CS-07` (W8), `CS-09`, `CS-10` | acceptance | inline maps; temporary download trees laid out as `actions/download-artifact` writes them (one directory per artifact, plus an ignored `web-bundle`) | `CS-09`/`CS-10` control: a complete tree gives `[]` and exits 0 | `expectedArtifacts` names every shard × runner plus E2E × runner; a missing shard artifact, a missing E2E artifact, no Jest result, a Jest result with no test, a truncated Jest result, only the Firefox JUnit, and an artifact of a shard not in the map each give exactly their message; the CLI exits 1 naming the missing artifact |
| AC2: each shard's step time under 80 min on the merging run | CI evidence. W6 holds the limit at ≤ 90 (A7 §2); it does not enforce 80. | CI (both runners) | the e2e run of the merging commit | | the contract step time of every shard job on both runners, from the job's step timings (`gh api …/jobs/<id>`), recorded under `## Results` and in `ci-step-budgets.md` |
| AC2: `ci-step-budgets.md` records the per-shard times and the next trigger | review | docs | | | one row per shard and runner, the 90 min step limit, and the 70 min measured trigger (A7 §2) |

## Seams (the interface the ci-cd-specialist builds to)
The rows import the script and parse the workflow. Any other place or name is a dispute under `## Disputes`.

- **S1, the shard map** `.github/contract-shards.json`:
  ```json
  { "runners": ["ubuntu-26.04", "ubuntu-26.04-arm"],
    "shards": [ { "name": "a", "paths": ["tests/contract/m3-s2/", "tests/contract/m4-s2/tools.test.ts"] }, { "name": "b", "paths": ["…"] } ] }
  ```
  - `runners` is the test runners, in this order. It is the single source for the expected artifact names. `CS-04` holds it equal to DNS-2 g2's runners.
  - An entry in `paths` is either a directory under `tests/contract/` ending in `/`, which covers every contract file below it, or one `.test.ts` file. There are no globs and no regular expressions.
  - Shard names are short ids (`[a-z0-9-]+`). They are used in the workflow matrix and in artifact names.
  - **A new contract directory fails the check until it is assigned to a shard.** That is the point: whoever adds it chooses the shard, using the measured times (see the split below).
- **S2, the script** `.github/scripts/contract-shards.ts` (Node type stripping, like the other `.github/scripts`):
  - `contractFiles(root: string): string[]`: every `*.test.ts` below `<root>/tests/contract/`, as sorted POSIX paths relative to `root`. It must be the same set as `jest.contract.config.js`'s `testMatch`; `CS-03` compares them.
  - `loadShardMap(file: string): ShardMap`: reads S1 and validates its shape. It throws an error naming the file when the shape is wrong.
  - `shardProblems(files: string[], map: ShardMap): string[]` returns `[]` when the map is right. Otherwise it returns these messages, exactly:
    - `in no shard: <file>`
    - `in more than one shard (<a>, <b>): <file>` (shard names in map order)
    - `entry matches no contract file: <shard>: <entry>`
    - `fewer than two shards: <n>`
    - `duplicate shard name: <name>`
    - `shard has no files: <name>`
    - `invalid entry (a directory ending in / or a .test.ts file under tests/contract/): <shard>: <entry>`
  - `shardFiles(files, map, name): string[]`: the shard's files, sorted.
  - `expectedArtifacts(map): string[]`: `test-results-contract-<shard>-<runner>` for every shard × runner, plus `test-results-e2e-<runner>` for every runner.
  - `resultProblems(dir: string, map: ShardMap): string[]` reads a download tree: one directory per artifact, which is what `actions/download-artifact` writes when given no name and no `merge-multiple`.
    - It returns `[]` when every expected artifact has its result.
    - A contract artifact needs a file whose path ends in `contract/jest-results.json`, parsing as JSON with `numTotalTests` ≥ 1. The suffix match allows for the upload's common ancestor.
    - An E2E artifact needs a file whose path ends in `/e2e/junit.xml` or is `e2e/junit.xml`, containing `<testsuite`. `e2e-firefox/junit.xml` doesn't count.
    - Directories not named `test-results-*` are ignored (for example `web-bundle-…`).
    - The messages, exactly:
      - `missing result artifact: <name>`
      - `no contract/jest-results.json with at least one test in artifact: <name>` (also for a truncated or unparsable file)
      - `no e2e/junit.xml with a <testsuite> in artifact: <name>`
      - `unexpected result artifact: <name>` (a `test-results-*` directory that isn't expected)
  - The CLI (each command also takes `[--root <dir>]`; the default is the repository root, and the map is `<root>/.github/contract-shards.json`):
    - `node .github/scripts/contract-shards.ts check`: exits 0, or prints each problem on its own line and exits 1.
    - `node .github/scripts/contract-shards.ts files <name>`: prints the shard's files, one per line. An unknown name exits 1.
    - `node .github/scripts/contract-shards.ts results --dir <dir>`: exits 0, or prints each result problem on its own line and exits 1.
- **W1–W9, the workflow rules** (`tests/acceptance/support/contractShards.mts`, checked against `e2e.yml` by `CS-08`). The A7 layout is three kinds of job:
  - **W1, the shard jobs:** every job that runs the contract layer has `strategy.matrix` with exactly `runner: [ubuntu-26.04, ubuntu-26.04-arm]` and `shard:` equal to the map's shard names, and no other key.
  - **W2:** each shard's contract step runs, for example, `corepack yarn test:contract --verbose --json --outputFile=test-results/contract/jest-results.json --runTestsByPath $(node .github/scripts/contract-shards.ts files "${{ matrix.shard }}")`.
    - `--runTestsByPath` is required because Jest's positional arguments are regular expressions: `tests/contract/m3-s6` would also run `m3-s6c` and `m3-s6d`.
    - `--json --outputFile=test-results/…` stays required by M1-S8-E03.
    - M1-S8-E03 now reads this form: the step covers what `files <shard>` prints for each shard of its job, and passes no other path filter.
  - **W3:** a `contract-shards.ts check` step comes earlier in each shard job. It has no `continue-on-error`, no `if:` other than `${{ !cancelled() }}`, and no `|| true` or `set +e`. Its failure fails the job, which is what "a check fails the workflow" means.
  - **W4, the E2E job** (A7 §1):
    - exactly one step with `id: e2e`, in the job with id **`test`** (DNS-2 g2 and the DNS-2 step rows read job `test`);
    - its matrix is `runner` only, over both runners;
    - that job runs no contract step;
    - no shard job contains an `e2e` step. E2E pinned to one shard (`matrix.shard == 'a'`) is a NEG.
  - **W5, the artifact names:** each shard job uploads exactly `test-results-contract-${{ matrix.shard }}-${{ matrix.runner }}`, and job `test` uploads exactly `test-results-e2e-${{ matrix.runner }}`. These are the names `expectedArtifacts` builds. M1-S8-E08 still requires each producing job's upload to come after its own upload gate.
  - **W6** (A7 §2): each shard's contract step has `timeout-minutes` present and ≤ 90. AC2's 80 min is measured on the merging run, not enforced here.
  - **W7:** no job runs the contract layer outside the shard matrix.
  - **W8, the aggregating job** (A7 §1): exactly one job runs `contract-shards.ts results`. That job:
    - `needs:` every shard job and job `test`;
    - has a job-level `if: ${{ !cancelled() }}` (the default `success()` would skip it exactly when a shard failed);
    - has no `strategy`;
    - has an `actions/download-artifact` step before the results step, with no `name`, `pattern` absent or `test-results-*`, no `merge-multiple: true`, no `continue-on-error`, and `path` equal to the results step's `--dir`;
    - runs the results step once, with no `continue-on-error`, no conditional `if:` (absent, `!cancelled()` or `always()`), and nothing masking its exit;
    - builds the summary after the download with `.github/scripts/e2e-summary.ts … >> "$GITHUB_STEP_SUMMARY"`, over every shard's and E2E's results (how `e2e-summary.ts` takes several inputs is the ci-cd-specialist's choice);
    - uploads no artifact.
  - **W9:** every shard job carries the DNS-2 steps, as DNS-2 checks job `test`:
    - `runner-dns-evidence` after `podman` and before the job's first test step;
    - `dns-timeline` after `gate`;
    - `aardvark-journal`;
    - both before the upload.

    Each job is a fresh runner VM that starts containers, so each records its own evidence. The DNS-2 checks now take a job id; their defaults are unchanged.
- **The existing guards that bind the new layout:**
  - **CI-BG:** each job's contract or E2E step requires its own job's browser install.
  - **CI-T-02/04:** one `e2e` step.
  - **M1-S8:**
    - E01: every job has permissions and `timeout-minutes`, recomputed from its steps per the CC-contract-budget comment;
    - E05: every test job needs the bundle job and checks its SHA256SUMS;
    - E08: the upload gate per producing job.
  - **M2-S7 F-rules and CC-char:** in job `test`.
  - **`check:workflows`:** SHA pins and permissions, including the `actions/download-artifact` pin.

## Proposed split (from e2e 51681036958 at `d8104a5`, the last green run)
The per-file times come from the job logs (Jest's `PASS <file> (<s>)`). There are 47 files and 234 tests. The file times add up to the step: x64 4,458 s of files in a 74.6 min step; arm64 4,751 s in a 79.5 min step. Setup before the step took about 1 min (step timings of job 159756334623).

The split is by story directory, which keeps the map short and a new story's files together. It is balanced on arm64, the slower runner, by largest-first assignment plus swaps:

| Shard | Directories | Files | arm64 file time | x64 file time |
|---|---|---|---|---|
| `a` | `m1-s4`, `m1-s6`, `m2-s12a`, `m3-f4`, `m3-s1`, `m3-s2`, `m3-s4`, `m3-s5`, `m3-s6d`, `m3-s8`, `m3-s9`, `m4-s2` | 27 | 39.6 min | 36.5 min |
| `b` | `dns-1`, `dns-2`, `m1-s5`, `m1-s6a`, `m1-s7`, `m2-s8`, `m3-s3`, `m3-s6`, `m3-s6c`, `m3-s7`, `m4-s1a`, `m4-s1b` | 20 | 39.5 min | 37.7 min |

- **The expected step time per shard** is the file time plus about 0.5 min of globalSetup (the `web` image build) and about 1 min of job setup: about **41 min on arm64**, which leaves 39 min to the 80-minute bound.
- **The E2E job** (A7 §1) takes about 37 min (E2E) + 9 min (Firefox characterisation) + setup, about 47 min on arm64. With the shards in parallel, the run's test phase ends with its longest job: about 47 min, down from about 2.5 h for the whole run.
- **Per-directory arm64 times** (s), for future rebalancing:
  - `m3-s2` 772, `m3-s3` 558, `m3-s6` 499, `m3-s8` 444, `m1-s5` 396, `m3-s4` 332, `m4-s1b` 309, `m3-f4` 251;
  - `m1-s6a` 143, `m4-s2` 142, `dns-2` 142, `m3-s1` 137, `m1-s7` 134, `m1-s6` 109, `dns-1` 104;
  - `m3-s6d` 77, `m3-s5` 51, `m3-s7` 44, `m3-s9` 30, `m4-s1a` 21, `m1-s4` 20, `m3-s6c` 16, `m2-s12a` 12, `m2-s8` 7.
- **Assigning a new directory** (the rule for the strategy): put it in the shard with the lower measured arm64 step time of the last green `main` run. Rebalance when the two differ by more than 15 min.
- **The next trigger for `ci-step-budgets.md`** (A7 §2): a shard's measured step reaching **70 min** on either runner means rebalancing or adding a shard before the next story merges. The step limit is 90 min.


## Interpretations (QA decisions the tests encode)
- **I1, "a check fails the workflow":** a step that exits 1 fails its job, and so the run. W3 makes sure nothing can skip or mask it. Gating the contract step on it isn't required: a wrong map fails the job either way.
- **I2, "the real set":** Jest's own list for `jest.contract.config.js` is the authority (`CS-03`), so a glob in the script that drifts from `testMatch` fails at once.
- **I3, the effective set per shard:** this is what Jest actually runs for the arguments the workflow passes (`CS-06`), not only what the map says. That is why W2 requires `--runTestsByPath`.
- **I4, the NEG fixture:** a path that never exists in the repository. It is added as data, and as an empty file in a temporary copy of the tree's file names, so the NEG can't leave a file behind.
- **I5, the names of the expected artifacts:**
  - The aggregating job learns them from the committed map, through `expectedArtifacts`, never from what was downloaded. That way a shard that never uploaded is a missing name, not a smaller green.
  - The producing jobs' upload names are pinned to the same scheme (W5), so the map, the matrix and the downloads can't drift apart unseen.
- **I6, "evaluates the upload gate" (A7 §1):**
  - The redaction gate stays in each producing job, before its own upload, as M1-S8-E08 already requires. It has to run where the unredacted files are.
  - The aggregating job reads only artifacts that passed their job's gate, and uploads nothing (W8). Its gate is the results check: every expected artifact present, with its result.
- **I7, a result:** an artifact without a parsable Jest result with at least one test, or without the E2E JUnit, counts as missing. A shard that crashed after uploading only its logs therefore fails the aggregating job.
- **I8, the DNS-2 guard change** (QA-owned harness, needed by A7). `runnerEvidence.mts` read only job `test` and required the evidence "before `contract`", so moving the contract step out of job `test` would have failed dns2-a1-01 for a layout A7 requires. Now:
  - The checks take a job id (default `test`).
  - The evidence must precede the job's first test step (`contract` or `e2e`).
  - All DNS-2 rows still pass on today's `e2e.yml`, and their NEG fixtures keep their single violation.

## Questions for the architect
- **Q1 and Q2:** ruled in ADR-0007 A7 (`2c16e11`). The tests were changed accordingly (W4, W6, W8). No open questions.

## Out of scope
- Sharding the E2E layer (Playwright), and the nightly characterisation steps.
- Jest's `--shard=i/n`: it splits by path hash, with no time balance and no committed list for the NEG to leave a file out of.
- Caching images across shards.


## RED evidence (arm64, the Pi, 2026-12-25, before implementation)
- **RED2 (A7), the M4-CI1 rows** together with the DNS-2 and CI-BG rows:
  - Command: `node --test --test-concurrency=1 --test-reporter=spec tests/acceptance/m4-ci1/contract-shards.test.mts tests/acceptance/dns-2/*.test.mts tests/acceptance/ci-e2e-browser-gate/*.test.mts`.
  - Result: **53 tests, 43 pass, 10 fail.**
  - The 10 failures are `CS-00`–`CS-06` and `CS-08`–`CS-10`. All fail on the missing seam: `docs/test-plans/M4-CI1.md §Seams S2: .github/scripts/contract-shards.ts does not exist`. `CS-08` fails the same way, before it reads the map.
  - `CS-07` passes: W1–W9 are proven on inline workflows (two positive controls, 37 NEGs, and the unsharded layout).
  - Every DNS-2 and CI-BG row passes, including after the DNS-2 job-id change.
- **Today's `e2e.yml` under W1–W9** (committed shard names `a`, `b`; a one-off script, not committed):
  - `W1: no job runs the contract layer as a shard matrix`
  - `W4: job test also runs the contract layer`
  - `W7: test step 11 (contract) runs the contract layer outside the shard matrix`
  - `W8: 0 jobs run contract-shards.ts results`

  `CS-08` will fail on these until the workflow follows A7.
- **The other e2e.yml guards on today's workflow** (M1-S8 `ac22` with the E03 shard form, CC-char, M2-S7 Firefox, CI-T timeouts, M2-S4 network tag, M2-S12b drift tag): **47/47 pass**.
- **The first RED (before A7):** 9 tests, 8 failed for the same missing seam.
- `jest -c jest.contract.config.js --listTests`: 47 files in 2 s. No container was started.
- `eslint --max-warnings 0` and `tsc -p tests/acceptance/tsconfig.json` are clean on every changed file.
  - These light runs used the main checkout's `node_modules` through a temporary symlink (removed afterwards), because this worktree has no install.
  - The rows use only `yaml`, Jest's `--listTests` and Node. CI's `ci.yml` acceptance step is the authoritative run.

## Results (VERIFY, 2026-12-25)
- **What was verified:**
  - branch head `c7699ff`;
  - implementation commits `9c0552c` (map and script), `a58f0b7` (`e2e.yml` and `e2e-summary.ts`), `e7b77a7` and `c7699ff` (docs);
  - CI on `e7b77a7`: e2e 51701405394 (green, 54 min), ci 51701405370 (green), web-bundle 51701405466 (green). No test file changed since then: `c7699ff` is docs only.
- **`tests/**` untouched by the implementer:** `git log --format='%h %s%n%b' f48c543..c7699ff -- tests/` is empty.
- **Local runs (arm64, the Pi, light; no container):**
  - The M4-CI1 rows and every `e2e.yml` guard: **117/117 pass**, 191 s. Log: `test-results/acceptance/m4-ci1/verify.log`. The guards are:
    - DNS-2 (`ac1`, `ac2`, `guards`), CI-BG;
    - M1-S8 `ac22` (with E03's shard form) and `ac30-ac32`;
    - CC-char, M2-S7 Firefox, CI-T timeouts, M2-S4 network tag, M2-S12b drift tag.
  - After the W8 tightening (F1 below), the M4-CI1 file again: **11/11 pass**, 9 s. Log: `test-results/acceptance/m4-ci1/verify-cs.log`.
  - eslint and `tsc -p tests/acceptance/tsconfig.json`: clean.
  - These runs used the main checkout's `node_modules` through a temporary symlink, removed afterwards.
- **ci.yml 51701405370:**
  - CS-00 to CS-10 pass on `ubuntu-24.04` and `ubuntu-24.04-arm`: acceptance 391/391 on each, unit 1693/1693.
  - **`fu-s6a-1-lint-sleep-modules`** (M1-S8-L01, L02-require/import/scheduler/atomics, L03-allowed) passes on both runners. The worklog's local failure came from the borrowed `node_modules`, not from the change.
  - The one red node:test block in the arm64 job is the designed T90 interlock NEG (the build must refuse to start), and its step is green.

| Criterion | Result | Evidence | Command | Duration |
|---|---|---|---|---|
| **M4-CI1-AC1:** at least two shards per runner, disjoint, covering every contract file | **PASS** | CS-03, CS-04, CS-06, CS-08 (local and ci.yml, both runners). In e2e 51701405394, the four `jest-results.json` files list, per runner, shard `a` = 27 files / 116 tests and `b` = 20 files / 118 tests, each set equal to `contract-shards.ts files <shard>`. The union is the 47 files, each exactly once (no duplicate, none missing), on both runners: 234/234 passed, none pending. | the `node --test …` command above; the artifact comparison: `gh run download 51701405394 -n test-results-contract-<shard>-<runner>`, then the file lists of `testResults[].name` compared with `files a`/`files b` | 191 s local; contract steps below |
| **AC1:** a check fails the workflow when a file is in no shard or in two; **NEG** | **PASS** | CS-01, CS-02, CS-05 (the NEG: `check --root` exits 1 naming `tests/contract/zz-m4ci1-neg/left-out.test.ts`; control exits 0), CS-07 W3. In the run, the step "Check the shard map covers every contract file once" ran in each of the four shard jobs before the bundle download, with no `if:` and no `continue-on-error`. Locally, `node .github/scripts/contract-shards.ts check` exits 0. | same | |
| **AC2:** each shard's step under 80 min on the merging run | **PASS** (on `e7b77a7`; the orchestrator re-reads the merge commit's run) | Contract step (job): `a` x64 40.2 (41.1), `a` arm64 36.5 (37.3), `b` x64 38.3 (39.1), `b` arm64 41.7 (54.0) min. The step limit is 90 (W6) and the trigger is 70. `b` arm64's job took 54.0 min because "Playwright's Chromium" took 11.6 min in that run (apt), outside the contract step. E2E jobs: x64 37.3 min (E2E 32.9), arm64 43.1 min (E2E 38.6). | `gh api repos/TheScriptingGuy/notestead/actions/jobs/<id>` step timings for jobs 159823500530, 159823500461, 159823500428, 159823500560, 159823500503, 159823500413 | run 54 min end to end |
| **AC2:** `ci-step-budgets.md` records the per-shard times and the next trigger | **PASS** | The shard row (90 min step limit), the 70 min trigger, the four measured rows of 51701405394, the slowest-shard note and the rebalance rule. | review of `docs/delivery/ci-step-budgets.md` at `c7699ff` | |
| **A7 §1:** the aggregating job reads every result and fails on a missing one | **PASS** | CS-07 W8, CS-09, CS-10. In the run, job `results` needed `[bundle, shard, test]` and ran with `if: !cancelled()`. It downloaded 6 artifacts, filtered by `pattern: test-results-*` out of 7 (the `web-bundle-x64` artifact was left out). `BUNDLE_RESULT` was `success`, so the check ran rather than the skip branch, and it exited 0. **Replayed on the run's own six artifacts:** exit 0; with `test-results-contract-b-ubuntu-26.04-arm` removed, exit 1 with `missing result artifact: test-results-contract-b-ubuntu-26.04-arm`; with the x64 E2E JUnit also removed, it adds `no e2e/junit.xml with a <testsuite> in artifact: test-results-e2e-ubuntu-26.04`. | `node .github/scripts/contract-shards.ts results --dir <copy of the downloaded artifacts>` | < 1 s |
| **W9:** the DNS-2 evidence in every shard job | **PASS** | All four shard jobs and both E2E jobs ran `runner-dns-evidence` (podman 5.7.0; `netavark 1.16.1` with the runner's own arch package; event logger `journald`; aardvark-dns), `dns-timeline` and `aardvark-journal`. Each shard artifact has `test-results/dns-timeline.json`. | job logs of the six jobs | |

### Review of the ci-cd-specialist's choices (QA view; the lead decides)
- **The file list before `--json` with `# shellcheck disable=SC2046`:** accepted.
  - The word splitting is the intent: one path per word.
  - Jest accepts options after the paths. CS-06 proves the shard's exact set, and M1-S8-E03 reads this form.
  - No contract path contains whitespace (0 of 47). See F2 for the empty-list case.
- **The skipped-bundle handling in `results`:** accepted.
  - The bundle job is skipped only on a same-repo pull request, whose push run carries the tests. The shard and E2E jobs are then skipped too.
  - The early exit is taken only when `needs.bundle.result` is exactly `skipped`. A failed bundle job leaves the artifacts missing, so `results` goes red.
  - In this run `BUNDLE_RESULT` was `success`.
  - W8 now pins exactly this form (F1).
- **The upload gate kept per producing job:** accepted, and required. The gate has to run where the unredacted files are, before the upload. M1-S8-E08 is green for each shard and E2E job, and `results` uploads nothing (W8).

### Findings
- **F1 (QA, fixed in this VERIFY):**
  - **The gap:** W8 would have accepted an unconditional `exit 0` placed before `contract-shards.ts results`, making the aggregating job green without reading a result.
  - **The fix:** W8 now allows an `exit` in the results step only as `if [ "$BUNDLE_RESULT" = skipped ]; then …; exit 0; fi`, with `BUNDLE_RESULT: ${{ needs.bundle.result }}`.
  - **The tests:** CS-07 gains that form as a positive control, and three NEGs: an unconditional exit, an exit guarded by another variable, and one guarded by another value.
  - **The mutation check:** `exit 0` inserted into the real `e2e.yml` text, in memory only, gives `W8: results step 5 (?) can exit before the check: exit 0`. The current `e2e.yml` passes.
- **F2 (ci-cd-specialist, minor, not blocking AC1):**
  - **The problem:** `$(node .github/scripts/contract-shards.ts files "${{ matrix.shard }}")` sits inside the argument list. If `files` exits 1 (an unknown name, or a map that doesn't parse), the substitution is empty and the step still runs: `--runTestsByPath` with no path runs every contract file. Verified locally: `jest -c jest.contract.config.js --listTests --runTestsByPath $(… files nst-no-such)` lists **47** files.
  - **Why it's minor today:** W1 binds the matrix names to the map, and the shard-check step comes first. But the contract step's `if:` doesn't require `steps.shard-check.outcome == 'success'`, so with a malformed map every shard runs the whole layer. The job is red either way, but it wastes about 80 min per job and may hit the 90 min limit.
  - **Suggested fix:** either assign the list first (`files=$(node … files "$SHARD")`, which fails the step under `bash -e`) and pass `$files`, or add the shard-check outcome to the contract step's `if:`.
  - **Follow-up** `F-CI1-1`, before or after the merge, as the lead decides.
- **F3 (ci-cd-specialist, cosmetic):** `results` prints nothing on success. A line such as `6 of 6 expected result artifacts present` would make the run log show what was checked, without a replay. Follow-up `F-CI1-2`.
- **Process:** the worklog states that `fu-s6a-1` wasn't run locally, and names ci.yml as the authority. That is confirmed above: it is green on both runners.

**QA sign-off: M4-CI1 PASS** (AC1, AC2 and A7 §1), with F2 and F3 as follow-ups.

## Disputes
