# M4-CI1 test plan: shard the contract layer

- **Story:** M4-CI1 (`docs/backlog/M4.md` §M4-CI1), branch `feat/M4-CI1-contract-shards`, cut from `main` `d8104a5`. Owner: ci-cd-specialist.
- **ADRs:** 0004 R-S2 §10 (sharding scheduled before M4-S6 merges), 0007 (the test layers and CI).
- **Budget context:** `docs/delivery/ci-step-budgets.md`. The contract step's limit is 120 min, and the trigger for this story is 105 min measured.
- **Criteria:** M4-CI1-AC1 (disjoint, covering shards on both runners; a check that fails the workflow; the NEG), M4-CI1-AC2 (each shard under 80 min on the merging run; `ci-step-budgets.md` updated).

## How to run
- **The rows (light, no containers):** `node --test --test-concurrency=1 --test-reporter=spec tests/acceptance/m4-ci1/contract-shards.test.mts`. They are part of `corepack yarn test:acceptance`, which `ci.yml` runs on x64 and arm64. `CS-03` and `CS-06` call `jest -c jest.contract.config.js --listTests`, which lists files without running globalSetup (2 s on the Pi, no containers).
- **AC2** is CI evidence: the e2e run of the merging commit, on both runners.

## Acceptance criteria → tests

| Criterion (part) | Test IDs | Layer | Fixtures | Negative control | Data-level assertion |
|---|---|---|---|---|---|
| AC1: the check's interface exists | `CS-00` | acceptance (node:test) | `.github/scripts/contract-shards.ts` | | the four S2 functions are exported |
| AC1: "fails when a file is in no shard, or in two" (the rule) | `CS-01`, `CS-02` | acceptance | inline maps over inline file lists | `CS-01` positive control: a covering, disjoint map gives `[]` | each fault gives exactly its message (S2 §Messages); a directory entry `m3-s6/` does not cover `m3-s6c/` |
| AC1: the check sees the real contract set | `CS-03` | acceptance | the repository | | `contractFiles(repo)` equals Jest's own `--listTests` set for `jest.contract.config.js` (47 files at `d8104a5`) |
| AC1: the committed shards are disjoint and cover every contract file; at least two | `CS-04`, `CS-06` | acceptance | `.github/contract-shards.json` | | `shardProblems(real set, map)` is `[]`; for each shard, Jest's `--listTests --runTestsByPath <the shard's files>` lists exactly those files; pairwise disjoint; the union is the set; an unknown shard name exits 1 |
| AC1 **NEG:** a fixture contract file left out of the shard lists fails the check | `CS-05` | acceptance | the committed map; `tests/contract/zz-m4ci1-neg/left-out.test.ts` (as data, and as an empty file in a temporary tree) | control: the same temporary tree without it, `check --root <tmp>` exits 0 | as data: exactly `in no shard: tests/contract/zz-m4ci1-neg/left-out.test.ts`; the CLI exits 1 naming it |
| AC1: "on both runners … at least two shards"; "a check fails the workflow" | `CS-07` (the rules, inline), `CS-08` (`e2e.yml`) | acceptance | inline workflows; `.github/workflows/e2e.yml` | `CS-07`: one NEG per rule, and today's unsharded layout flagged (W7) | `e2e.yml` has no W1–W7 finding with the committed shard names |
| AC2: each shard's step time under 80 min on the merging run | CI evidence; `CS-08` W6 bounds it | CI (both runners) | the e2e run of the merging commit | | the step times of every shard on both runners, from the job's step timings, recorded here and in `ci-step-budgets.md` |
| AC2: `ci-step-budgets.md` records the per-shard times and the next trigger | review | docs | | | the table has one row per shard and a trigger in measured minutes |

## Seams (the interface the ci-cd-specialist builds to)
The rows import the script and parse the workflow. Any other place or name is a dispute under `## Disputes`.

- **S1, the shard map** `.github/contract-shards.json`:
  ```json
  { "shards": [ { "name": "a", "paths": ["tests/contract/m3-s2/", "tests/contract/m4-s2/tools.test.ts"] }, { "name": "b", "paths": ["…"] } ] }
  ```
  - An entry is a directory under `tests/contract/` ending in `/`, which covers every contract file below it, or one `.test.ts` file. There are no globs and no regular expressions.
  - Shard names are short ids (`[a-z0-9-]+`), used in the workflow matrix and in artifact names.
  - **A new contract directory fails the check until someone assigns it to a shard.** That is the point: the person adding it decides, using the measured times (rule below).
- **S2, the script** `.github/scripts/contract-shards.ts` (Node type stripping, like the other `.github/scripts`):
  - `contractFiles(root: string): string[]`: every `*.test.ts` below `<root>/tests/contract/`, as sorted POSIX paths relative to `root`. It is the same set as `jest.contract.config.js`'s `testMatch` (`CS-03` compares the two).
  - `loadShardMap(file: string): ShardMap`: reads and validates S1's shape, and throws an error naming the file when the shape is wrong.
  - `shardProblems(files: string[], map: ShardMap): string[]`: `[]` when the map is right. The messages, exactly:
    - `in no shard: <file>`
    - `in more than one shard (<a>, <b>): <file>` (shard names in map order)
    - `entry matches no contract file: <shard>: <entry>`
    - `fewer than two shards: <n>`
    - `duplicate shard name: <name>`
    - `shard has no files: <name>`
    - `invalid entry (a directory ending in / or a .test.ts file under tests/contract/): <shard>: <entry>`
  - `shardFiles(files, map, name): string[]`: the shard's files, sorted.
  - The CLI:
    - `node .github/scripts/contract-shards.ts check [--root <dir>]` exits 0 when there are no problems; otherwise it prints each one on its own line and exits 1.
    - `node .github/scripts/contract-shards.ts files <name> [--root <dir>]` prints the shard's files one per line; an unknown name exits 1.
    - `--root` defaults to the repository root; the map is `<root>/.github/contract-shards.json`.
- **W1–W7, the workflow rules** (`tests/acceptance/support/contractShards.mts`, checked against `e2e.yml` by `CS-08`):
  - **W1:** every job that runs the contract layer has `strategy.matrix.runner: [ubuntu-26.04, ubuntu-26.04-arm]` and `strategy.matrix.shard` equal to the map's shard names.
  - **W2:** the contract step runs `test:contract … --runTestsByPath $(node .github/scripts/contract-shards.ts files "${{ matrix.shard }}")`. `--runTestsByPath` is required because Jest's positional arguments are regular expressions: `tests/contract/m3-s6` would also run `m3-s6c` and `m3-s6d`, so a disjoint map would still run a file twice.
  - **W3:** a `contract-shards.ts check` step comes earlier in the same job. It has no `continue-on-error`, no `if:` other than `${{ !cancelled() }}`, and no `|| true`. Its failure fails the job, which is "a check fails the workflow".
  - **W4:** the E2E layer (`id: e2e`) still runs once per runner: in a job without a shard dimension, or with an `if:` that pins one shard (`matrix.shard == '<name>'`).
  - **W5:** every `actions/upload-artifact` name in a sharded job includes `matrix.shard`, because a second artifact of the same name in one run is refused.
  - **W6:** each shard's contract step has `timeout-minutes` ≤ 80, so a run that passes meets AC2's bound.
  - **W7:** no step runs the contract layer outside the shard matrix.
- **The existing guards stay green:**
  - CI-BG: the browser gate. The contract step's `if:` still requires the browser and setup steps in its own job.
  - CI-T-02/04: one step with `id: e2e`.
  - DNS-2 `guards`/`ac2-ci-wiring`.
  - `check:workflows`: SHA pins and permissions.
  - The job summary (`e2e-summary.ts` reads each shard's `jest-results.json`).
  - The job's `timeout-minutes` must be recomputed from the new step limits (CC-contract-budget comment).

## Proposed split (from e2e 51681036958 at `d8104a5`, the last green run)
The per-file times come from the job logs (Jest's `PASS <file> (<s>)`). There are 47 files and 234 tests. The file times add up to the step: x64 4,458 s of files in a 74.6 min step; arm64 4,751 s in a 79.5 min step. Setup before the step took about 1 min (step timings of job 159756334623).

The split is by story directory, which keeps the map short and a new story's files together. It is balanced on arm64, the slower runner, by largest-first assignment plus swaps:

| Shard | Directories | Files | arm64 file time | x64 file time |
|---|---|---|---|---|
| `a` | `m1-s4`, `m1-s6`, `m2-s12a`, `m3-f4`, `m3-s1`, `m3-s2`, `m3-s4`, `m3-s5`, `m3-s6d`, `m3-s8`, `m3-s9`, `m4-s2` | 27 | 39.6 min | 36.5 min |
| `b` | `dns-1`, `dns-2`, `m1-s5`, `m1-s6a`, `m1-s7`, `m2-s8`, `m3-s3`, `m3-s6`, `m3-s6c`, `m3-s7`, `m4-s1a`, `m4-s1b` | 20 | 39.5 min | 37.7 min |

- **The expected step time per shard** is the file time plus about 0.5 min of globalSetup (the `web` image build) and about 1 min of job setup: about **41 min on arm64**, which leaves 39 min to the 80-minute bound.
- **If E2E stays in one shard's job** (W4's second form), that job is about 41 + 37 (E2E) + 9 (Firefox characterisation) = 87 min, inside the 300-minute job limit. A separate E2E job is also fine.
- **Per-directory arm64 times** (s), for future rebalancing:
  - `m3-s2` 772, `m3-s3` 558, `m3-s6` 499, `m3-s8` 444, `m1-s5` 396, `m3-s4` 332, `m4-s1b` 309, `m3-f4` 251;
  - `m1-s6a` 143, `m4-s2` 142, `dns-2` 142, `m3-s1` 137, `m1-s7` 134, `m1-s6` 109, `dns-1` 104;
  - `m3-s6d` 77, `m3-s5` 51, `m3-s7` 44, `m3-s9` 30, `m4-s1a` 21, `m1-s4` 20, `m3-s6c` 16, `m2-s12a` 12, `m2-s8` 7.
- **Assigning a new directory** (the rule for the strategy): put it in the shard with the lower measured arm64 step time of the last green `main` run. Rebalance when the two differ by more than 15 min.
- **Proposed next trigger for `ci-step-budgets.md`:** a shard's measured step reaching 65 min on either runner (15 min under the 80-minute bound) means adding a third shard or rebalancing.

## Interpretations (QA decisions the tests encode)
- **I1, "a check fails the workflow":** a step that exits 1 fails its job, and so the run. W3 makes sure nothing can skip or mask it. Gating the contract step on it isn't required: a wrong map fails the job either way.
- **I2, "the real set":** Jest's own list for `jest.contract.config.js` is the authority (`CS-03`), so a glob in the script that drifts from `testMatch` fails at once.
- **I3, the effective set per shard:** what Jest actually runs for the arguments the workflow passes (`CS-06`), not only what the map says. That is why W2 requires `--runTestsByPath`.
- **I4, the NEG fixture** is a path that never exists in the repository. It is added as data, and as an empty file in a temporary copy of the tree's file names, so the NEG can't leave a file behind.

## Questions for the architect
1. **Q1, one E2E run per runner.** W4 allows either a separate E2E job, or E2E pinned to one shard. Is either form preferred for the job summary and the upload gate, which today read one job's results? QA is neutral.
2. **Q2, W6's step limit of 80 min.** It makes AC2's bound a hard limit: a shard above 80 min is cut off and fails, instead of passing slowly. QA reads AC2 as wanting exactly that. Confirm, or say that the limit may stay higher and AC2 is only a measurement.

## Out of scope
- Sharding the E2E layer (Playwright), and the nightly characterisation steps.
- Jest's `--shard=i/n`: it splits by path hash, with no time balance and no committed list for the NEG to leave a file out of.
- Caching images across shards.

## RED evidence (arm64, the Pi, 2026-12-25, before implementation)
- `node --test --test-concurrency=1 --test-reporter=spec tests/acceptance/m4-ci1/contract-shards.test.mts`: **8 failed, 1 passed** (9).
  - `CS-00`–`CS-06` fail on the missing seam: `docs/test-plans/M4-CI1.md §Seams S2: .github/scripts/contract-shards.ts does not exist`.
  - `CS-08` fails the same way, before it reads the map.
  - `CS-07` passes: the W rules are proven on inline workflows (two positive controls and eleven NEGs, one per rule, plus W7 on the unsharded layout).
- **Today's `e2e.yml` under the W rules** (shard names `a`, `b`; a one-off script, not committed): W1 (`matrix.shard is []`), W2 (both), W3, W5 (`test-results-e2e-${{ matrix.runner }}`), W6 (120 > 80) and W7. So `CS-08` will fail on exactly these until the workflow is sharded.
- `jest -c jest.contract.config.js --listTests`: 47 files in 2 s; no container was started.
- `eslint` and `tsc -p tests/acceptance/tsconfig.json` are clean on the new files.
  - These light runs used the main checkout's installed `node_modules` through a symlink (removed afterwards), because this worktree has no install.
  - The lockfiles differ (the main checkout is on an older branch); the rows use only `yaml`, Jest's `--listTests` and Node.
  - CI's `ci.yml` acceptance step is the authoritative run.

## Disputes
