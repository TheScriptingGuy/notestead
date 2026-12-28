# CI step budgets (`.github/workflows/e2e.yml`)

`e2e.yml` (M4-CI1, ADR-0007 A7) has four kinds of job. Each test step has its own `timeout-minutes`, and each job's limit covers its
steps plus the setup. Hosted runners allow up to 360 minutes.

| Job (per runner: ubuntu-26.04, ubuntu-26.04-arm) | Job limit | Step limits | Note |
|---|---|---|---|
| `bundle` (x64) | 120 min | none | Unchanged. |
| `shard` (matrix: runner x shard `a`, `b`) | 120 min | contract step 90 | 90 plus about 20 min of setup, the `web` image build and the upload, plus a margin. |
| `test` (E2E, one per runner) | 180 min (was 300 with the contract layer) | E2E 60, nightly characterisation 60, Firefox characterisation 25 | 145 plus about 20 min of setup and the upload. |
| `results` (one, ubuntu-24.04) | 15 min | none | Downloads the result artifacts, writes the run summary, fails on a missing result. |

The old single contract step (75, then 120 min in CC-contract-budget) is gone. The E2E layer (60), the nightly characterisation (60)
and the Firefox characterisation (25) keep their limits. CI-T-02 keeps the E2E step 4 min above the run budget.

## Shards (M4-CI1)

- **The map** is `.github/contract-shards.json`: the test runners and the shards, each a list of `tests/contract/<dir>/` entries (or single
  `.test.ts` files). `node .github/scripts/contract-shards.ts check` runs first in every shard job and fails it when a contract file is in
  no shard or in two.
- **Where a new contract directory goes.** The check fails until the new directory is in a shard. Put it in the shard whose measured contract
  step time was lower on the last green `main` run (arm64 is the slower runner). Rebalance when the two shards differ by more than 15 min.
- **The shard step limit is 90 min.** AC2's 80 min is a measurement on the merging run, not the limit.
- **The re-shard trigger is a measured 70 min** contract step on either runner (job step timings). Then rebalance, or add a shard (a name in
  the map and in the `shard:` list of the workflow; the check and the tests make a mismatch fail), before the next story merges.
- **The initial split** (QA, from e2e run 51681036958): shard `a` has 27 files, 39.6 min of file time on arm64 and 36.5 on x64; shard `b` has
  20 files, 39.5 and 37.7. Expected step time with the image build: about 41 min on arm64.
- **Added since:** `tests/contract/m4-s6/` (1 file, about 3 min on the Pi) went to shard `a`, the shard with the lower arm64 step time (36.5 against 41.7 min in e2e 51701405394).
- **Added since (continued):** `tests/contract/m4-s7/` (about 2 min on CI, QA's estimate) went to shard `b`, because `a` took more on the last run (about 46 against 42 min).
- **Added since (continued):** `tests/contract/m4-s3/` (2 to 3 min, QA's estimate) went to shard `b`: on the last run `a` took about 46 min and `b` about 44, so `b` is still the lower one.
- **Added since (continued):** `tests/contract/m4-s4/` (4 to 6 min, QA's estimate) went to shard `a`: on the last run `a` took about 46 min and `b` about 47 (the job times, which include setup), so `a` is the lower one. Both shards are about 23 min under the 70 min trigger; the next additions should be checked against the measured step times, not these job times.
- **Shard `c` (M4-S5).** `tests/contract/m4-s5/` has two files, `attach-trash` (5 to 7 min) and `e2ee-device` (15 to 18 min), 20 to 25 min in all (QA's estimate).
  - **Measured contract steps** (the step "Contract layer", not job times):

    | Run | a x64 | a arm64 | b x64 | b arm64 |
    |---|---|---|---|---|
    | main `8d0e9cc`, e2e 51816954017 | 45.5 | 38.2 | 41.9 | 37.2 |
    | S4 `2226e7f`, e2e 51825529625 | 41.0 | 43.4 | 41.0 | 36.9 |

    The worst measured step is 45.5 min. Run to run the same shard moves by up to 5 min.
  - **Projection without `c`.** About 46 min worst case, plus `m4-s4` (4 to 6 min) on `a` gives about 52, and `m4-s3` and `m4-s7` (about 5 min together) on `b` gives about 47. Adding both m4-s5 files to `a` gives about 77, over the 70 min trigger. Splitting them (`e2ee-device` to `b`, `attach-trash` to `a`) gives about 65 and 59: under 70, but with 5 min of headroom against a 5 min run-to-run spread, and none for M4-S8 or S9.
  - **The change:** a third shard `c` with `m4-s5/` and `m3-s2/` (12.9 min on arm64, the largest directory of `a` that fits). Projection: `a` about 39, `b` about 47, `c` about 38 min (25 + 13), each under the 70 min trigger by 23 min or more, and within the 15 min rule (the widest gap is 9 min). The shard job runs in parallel, so the run's wall time is unchanged; it costs two more runners per run and about 1.5 min of setup in `c`.
  - To add a shard: a name in `.github/contract-shards.json` and in the `shard:` list of `e2e.yml`. The check, the W1 rule and the `results` job read the map, so a mismatch fails.
- **Shard `d` (M4-S9).** `tests/contract/m4-s9/hostile.test.ts` took about 25 min on the Pi (arm64, 1 worker, 1500.7 s, QA); GitHub runners are usually faster, but I plan with 25.
  - **Projection without `d`.** In `a` (about 39) the file gives about 64, in `c` (about 38) about 63, in `b` (about 47) about 72. All leave 6 min of headroom or less under the 70 min trigger, or none, against a run-to-run spread of up to 5 min.
  - **The change:** a fourth shard `d` holding the file alone, about 27 min with setup. Projection: `a` about 39, `b` about 47, `c` about 38, `d` about 27 min. Every shard is at least 23 min under the trigger. The E2E job (about 44 min on x64) still sets the run's wall time, so `d` does not lengthen the run. It costs two more runners per run and about 1.5 min of setup.
  - The widest gap is 20 min (`b` to `d`). It is above the 15 min rule, but `d` is the lightest shard and has room for M4 additions; the next directory goes to `d` or `c`, not `b`.
- **`tests/contract/m5-s1/` (M5-S1) went to shard `d`.** `prepublish-real.test.ts` builds both release images with the recipe, saves them as OCI archives and runs the gate on them, then serves the web image. My estimate is about 20 min on CI (the `headless` image's production install in the container build is most of it; the web image is about 2 min; the gate reads each archive in about 1 min): not measured. Projection: `d` about 27 + 20 = 47 min, the others unchanged (`a` about 39, `b` about 47, `c` about 38), so every shard stays under the 70 min trigger by 20 min or more. Measure `d` on the first run and replace the estimate. The saved archives are deleted before the upload gate (a step in the shard job), so they are neither scanned nor uploaded.
- **Bundle cache key (M5-S1).** `bundle` and `web-bundle.yml` now key the cached bundle by commit too (`…-${{ github.sha }}`). The bundle records its commit (`source.html`, `bundle-manifest.json`), and rc01 to rc03 need the image's revision label, the bundle's commit and the served page to be one commit; a hit from an earlier commit with the same `packages/web-build` would break that. Cost: the bundle job builds (T90, about 8 to 9 min in `web-bundle.yml` runs) on every commit instead of restoring, so the run's critical path grows by that much. A re-run of the same commit still hits.
- **Shard `e` (M5-S2).** `tests/contract/m5-s2/images-real.test.ts` builds both images twice, with podman (the tag the `ri*`, `ru*`, `bl*` rows run) and with `docker buildx` (the attested OCI archive the `sr*` rows check, seam I2), then runs `check:image inspect` on each (gitleaks over every layer that is not the base's), starts the web image and runs the hardening probes. My estimate is about 28 min on CI (not measured): headless is about 6 min per build on the Pi and less on a runner, the web image about 2 min, the gitleaks scans about 3 min, the rest a few minutes.
  - **Projection without `e`.** In `c` (about 38) the file gives about 66, in `a` about 67, in `d` about 75: at best 4 min under the 70 min trigger, against a run-to-run spread of up to 5 min.
  - **The change:** a fifth shard `e` holding the directory alone, about 30 min with setup. Projection: `a` about 39, `b` about 47, `c` about 38, `d` about 47, `e` about 30; every shard stays 20 min or more under the trigger. It costs two more runners per run. Measure `e` and `d` on the first run and replace the estimates.
  - M5-S2's `images.yml` is not a shard: it is its own workflow (`build-images.yml` on push), so its builds run in parallel with `e2e.yml` and never lengthen a shard.
- **`tests/contract/m5-s4/` (M5-S4) went to shard `e`** (ADR-0006 R-M5-S4 Q2). Three files: `deploy-stack` (the deploy compose file up under podman-compose and docker compose, the e2ee overlay, the two networks; the Pi took 352 s for the e2ee overlay rows alone), `deploy-config` and `access-headers`. My estimate is about 25 min on CI (not measured; QA gave none). Projection: `e` about 28 + 25 = 53 min of contract step, against the 70 min trigger (17 min under) and 90 min limit; the others are unchanged (`a` about 39, `b` about 47, `c` about 38, `d` about 47). `e` is now the longest shard, so measure it on the first run: if it passes 60 min, move `m5-s2/` or `m5-s4/` to a sixth shard `f`. The m5-s2 part is itself an estimate, so replace both with the measured step time.
- **Compose v2 on both runners (M5-S4, Q5).** The shard job runs `.github/actions/docker-compose` after podman. It skips when `docker compose version` already reports v2 or newer; otherwise it installs the official `docker/compose` v2.40.3 binary for the arch as a CLI plugin, checked against its sha256 (per arch, from the release's checksums.txt). Cost: under 10 s when it installs, none when it skips.
- **Per-directory arm64 times** (s): `m3-s2` 772, `m3-s3` 558, `m3-s6` 499, `m3-s8` 444, `m1-s5` 396, `m3-s4` 332, `m4-s1b` 309, `m3-f4` 251.

## Per-shard measurement plan (M4-CI1-AC2)

On the e2e run of the commit that merges M4-CI1, for each of the four shard jobs (`a`, `b` on both runners), take the contract step's duration
from the job's step timings: `gh api repos/<owner>/<repo>/actions/jobs/<job id>`, the step named "Contract layer, this shard's tests/contract
files", `completed_at` minus `started_at`. The E2E job's duration comes the same way. Record the four times in the table below, and compare each
with 80 min (AC2) and 70 min (the trigger).

| Run | Shard | Runner | Contract step | Job | Tests | Files |
|---|---|---|---|---|---|---|
| e2e 51701405394 (`e7b77a7`) | a | ubuntu-26.04 | 40.2 min | 41.1 min | 116 | 27 |
| | a | ubuntu-26.04-arm | 36.5 min | 37.3 min | 116 | 27 |
| | b | ubuntu-26.04 | 38.3 min | 39.1 min | 118 | 20 |
| | b | ubuntu-26.04-arm | 41.7 min | 54.0 min | 118 | 20 |

- Measured from the job step timings (`started_at`, `completed_at` of the step "Contract layer, this shard's tests/contract files"), from the public jobs API.
- **AC2:** every shard's contract step is under 80 min (the slowest is 41.7 min), and under the 70 min trigger by 28 min. The E2E jobs took 37.3 min (x64; E2E step 32.9, Firefox 3.3) and 43.1 min (arm64; E2E step 38.6, Firefox 3.1). The whole workflow took 54 min, down from about 2.5 h.
- **Slowest shard: `b` on arm64.** Its contract step (41.7 min) is the longest, but its job took 54.0 min because "Playwright's Chromium" took 11.6 min that run (the apt step; the same step is under a minute elsewhere), which is not the contract layer. `a` and `b` differ by 1.9 min on x64 and 5.2 min on arm64, inside the 15 min rebalance rule. No rebalance is advisable now. The next look is at the first run where any shard's step passes 55 min, or the two shards differ by more than 15 min; the trigger stays 70 min.
- `results` took 9 s.

## History: the unsharded contract layer (run 51562565200, commit f7e6258)

- The layer is serial. Per-file times add up to the step wall time (x64: 4489 s of file time in 4505 s of step time).
- x64: the step began 11:16:46 and was cut off at 12:31:58 (75.2 min) after 40 of 44 files had passed. The four files still to run
  (`m1-s4/rate-limit`, `m1-s6a/c4-sweep`, `m2-s12a/csp`, `m2-s12a/image`) are short, so the full layer is about 78 min.
- arm64: cut off at 12:32:09 with 32 files done (4496 s). The 12 left include 8 that took about 155 s on x64 and the same four
  short files, so the full layer is about 82 min.
- Largest files: `m3-s6/gateway-container` 509 s, `m3-s2/cycles-container` 491 s, `m1-s5/headless` 367 s, `m3-s8/settings-integrity` 367 s.
- M4-S1b added `m4-s1b/web-route` (about 115 s) and `m4-s1b/slow-answer` (about 192 s; it waits at least 120 s on purpose, ADR-0003 A21).
- The last green unsharded run (e2e 51681036958, 47 files) took 74.6 min on x64 and 79.5 min on arm64. That led to the shards above.
