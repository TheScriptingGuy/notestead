# CI step budgets (`.github/workflows/e2e.yml`)

The job `test` runs the steps one after the other on each runner (ubuntu-26.04 and ubuntu-26.04-arm). Each test step has its own
`timeout-minutes`, and the job limit covers the sum of them plus the setup.

| Item | Limit | Measured | Note |
|---|---|---|---|
| Job `test` | 300 min (was 240) | not applicable | 120 + 60 + 60 (nightly only) + 25 = 265, plus about 20 min of setup, bundle check and image pulls. GitHub-hosted maximum: 360. |
| Contract layer | 120 min (was 75) | x64 about 78 min, arm64 about 82 min (run 51562565200, 44 files) | See below. |
| E2E layer | 60 min | arm64 1645 s (CC-1); the run budget is 55 min, CI-T-02 keeps the step 4 min above it | Unchanged. |
| E2E characterisation (nightly) | 60 min | not applicable | Unchanged. |
| Firefox characterisation | 25 min | not applicable | Unchanged. |

## Contract layer measurement (run 51562565200, commit f7e6258)

- The layer is serial. Per-file times add up to the step wall time (x64: 4489 s of file time in 4505 s of step time).
- x64: the step began 11:16:46 and was cut off at 12:31:58 (75.2 min) after 40 of 44 files had passed. The four files still to run
  (`m1-s4/rate-limit`, `m1-s6a/c4-sweep`, `m2-s12a/csp`, `m2-s12a/image`) are short, so the full layer is about 78 min.
- arm64: cut off at 12:32:09 with 32 files done (4496 s). The 12 left include 8 that took about 155 s on x64 and the same four
  short files, so the full layer is about 82 min.
- Largest files: `m3-s6/gateway-container` 509 s, `m3-s2/cycles-container` 491 s, `m1-s5/headless` 367 s, `m3-s8/settings-integrity` 367 s.
- M4-S1b added `m4-s1b/web-route` (about 115 s) and `m4-s1b/slow-answer` (about 192 s; it waits at least 120 s on purpose, ADR-0003 A21).
- Headroom: 120 min leaves about 38 min for M4-S2 to S9, which is room for roughly 8 more files of the size of S1b's.

## Sharding

Splitting the contract layer into a matrix shard (for example by directory, 2 shards per runner) would cut the wall time roughly
in half, but it needs a Jest `--shard` or a file list per job, and each shard repeats the setup (bundle, images). It is advisable if
the layer passes about 105 min (a measured value, not an estimate), or when M4 ends. Do not do it before then.
