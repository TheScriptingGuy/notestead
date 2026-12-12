Verdict: APPROVE

# SEARCH-1 review, round 3 (lead engineer, 2026-12-12)

Branch `docs/SEARCH-1-ac38-finding`, `main..HEAD` = `ebaaff7..d4d0798` (12 commits, docs only).

## Summary
This branch closes SEARCH-1 on paper. It adds L26, the U27 draft and the M2-AC38 brief. It records the user's O11 decision of 2026-12-12 and writes the L26 test-run tie into ARCHITECTURE §9, M2.md, strategy §6 and M2-S3. It also closes WO-T with L26 occurrence 1 and adds QA's sign-off. The tie reads the same in all four documents and in the STATUS entry for the user's decision. I re-derived occurrence 1 and every Wilson interval from the CI evidence and the tally JSON, and they match. Each agent stayed inside the files it owns. The trailers are correct. I found no blockers and no majors. Two nits are listed as follow-ups.

## Code findings
No code, test, harness or workflow file changed (`git diff --name-only main...HEAD` lists only `docs/**`). The findings below are about the documents.

- **nit**: `docs/backlog/M2.md:129`. The dated progress entry from 2026-12-08 still says "The user decides O11 (ARCHITECTURE §14.2)". The next line (`:130`) supersedes it, and O11 is now in §14.3, so nobody is misled today. But a reader who searches for "O11" lands on a line that points to the wrong section. *Fix (architect, optional):* add "(decided 2026-12-12, §14.3)", the way M2-S8's routing note was marked superseded.
- **nit**: `docs/test-plans/M2-S3.md:1084` and `docs/architecture/ARCHITECTURE.md:361-366`. The L20 and L25 ties each have a HARD STOP. The L25 tie stops when the test fails on both attempts on one runner. The L26 tie has none. QA states this correctly ("The decision sets no HARD STOP count. The review below is its only rate limit"), and it matches the brief and the user's decision. So the text is faithful, not wrong. *Failure scenario:* M2-AC6 fails `overlap` on both attempts on arm64. The `main` run is red, and under the tie nothing escalates until the milestone close. arm64 already reads 1 in 6. *Fix:* nothing on this branch. At the first milestone-close review, the architect should consider whether a "both attempts on one runner" stop like L25's belongs in the tie. That would be a new user decision.

Checks that passed:
- **The tie is the same in all four documents and matches the user's decision in STATUS (`12255cf`).** I compared ARCH §9 L26 "Test-run policy", M2.md brief (b), strategy §6 "L26 tie" and M2-S3 "L26 tie for M2-AC6" on each point:
  - What qualifies: a failure at the search poll, verdict `overlap`, and nothing else failing in the test. An L20 failure is counted separately.
  - The A2 rule: a `no-overlap` failure, an `undetermined` verdict or a missing timeline makes the failure ordinary, and a `no-overlap` failure reopens L26. A pass with `overlap` is counted but never used either way.
  - Never re-run to get green.
  - Review at each milestone close, per runner: more than about 1 in 10 first attempts reopens (a).
  - The tie ends at the pin bump that brings U27's fix, with S1-36-I01 and S-36a as the signal.

  M2-S3's added rules stay within the decision. "Never avoided by a retype, extra sync or longer timeout" is SEARCH-1's out-of-scope list. A re-run CI job counts as a new run. "Does not block a merge" is what a tie means, by the L20 and L25 precedent. M2-AC6's wording, timeout and `retries: 1` are explicitly unchanged.
- **No document still says O11 is open, or that M2-AC6 is "not tied".** The O11 row is only in §14.3 (`ARCHITECTURE.md:609`), and the §14.2 row was removed in `5d09719`. The text at `:597` now says O10 and O11 were both decided. I grepped `docs/` and `tests/` for "not tied", "not retried or tied", "pending O11" and "Mitigation pending". Three places still match, and all three are history or conditional:
  - M2-S8:283 is marked superseded.
  - M2.md:126 says "while SEARCH-1 is open".
  - M2.md:158 is AC35's tally rule "while SEARCH-1 is open", and WO-T is closed.
- **L26 and the brief match the evidence.** I recomputed the Wilson intervals for 8/25 (17.2–51.6 %), 8/8 (67.6–100 %), 0/50 (0–7.1 %) and 0/24 (0–13.8 %). The 3.7–5.4 s margin is in SEARCH-1.md:458/510/622. The SEARCH-1 L20 occurrence (`ebaaff7`) matches Results part 3 (`:460`, `:487`, `:514-520`): BULK attempt 10, `rc 10`, `SELECT notes`, the `main` database, startup not failed, a failed WS-1 teardown, and no re-run.
- **The U27 draft shows the upstream line references and a fix shape. It copies no upstream source.** No `patches/` entry was added, which is consistent with decision (a).

## Process findings
None.

- **Ownership:** every commit stays inside its agent's files:
  - architect: `docs/architecture/**` and `docs/backlog/M2.md`
  - orchestrator: `docs/backlog/STATUS.md` only
  - qa-specialist: `docs/testing/strategy.md` and `docs/test-plans/**`

  No commit touches `tests/**`, code or config.
- **Trailers:** all 12 commits have Conventional Commits subjects and an `Agent:` trailer that matches their files. The five earlier architect commits (`ebaaff7`..`06a24be`) carry the earlier session's URL and the "(1M context)" form from CLAUDE.md. The seven later ones carry this session's attribution. Both forms are correct for when they were made.
- **Order:** the commits follow the decision. The brief and O11 come first (`c8b54c9`, `06a24be`), then the user's decision in STATUS (`12255cf`), then the architect's record (`5d09719`, `d785b51`), then QA (`2181b58`, `51e9b99`, `a41a4ff`), then the architect's follow-up to QA's routed note (`d4d0798`). QA routed the L26 "In CI" text to the architect instead of editing it, which is correct.
- **Honest reporting:** QA flagged that occurrence 1 had gone unclassified for four days. QA classified it by the FLAKE-1/L25 precedent and did not use it to argue either way. The architect did not reopen (a) on 6 attempts, and the documents give the reason (the interval spans the line on both sides).

## Verification
- `git log --format='%h %an %s%n%b' main..HEAD` gave 12 commits. For each one I listed its files (`git show --name-only`) and checked them against the `Agent:` trailer. All are consistent.
- `git diff --name-only main...HEAD | grep -v '^docs/'` gave no output, so the branch is docs only. I did not re-run lint, type checks or the test layers, because no file they cover changed.
- `~/joplin-web-app-work/ci-evidence/search-1-tally.json`:
  - 13 files
  - `ubuntu-26.04` `no-overlap` 6 pass / 0 fail
  - `ubuntu-26.04-arm` `no-overlap` 6 pass / 0 fail, and `overlap` 0 pass / 1 fail
  - both D8 counts 0
  - overlap headless cycle 6691 ms

  This matches the table in SEARCH-1.md Results part 4.
- I ran `find` over the six run directories. Each runner has one first-attempt `search-index-timeline.json` per run, and there is one `-retry1` (48082814196 arm64). That gives 12 first attempts, 6 per runner, as stated.
- In `48082814196/test-results-e2e-ubuntu-26.04-arm/.../m2-s3-search-…-chromium/search-index-timeline.json`:
  - verdict `overlap`
  - `decryptStartInRunMs` 121, `decryptEndAfterRunEndMs` −126
  - `headlessCycleMs` 6691, `gapMs` 9115
  - the last index run is 570300→570802, and no run comes after it

  Converted to UTC, `targetCreateLocal` is 15:09:29.360, the decryption 15:09:30.421→30.676, and the run 15:09:30.300→30.802 with inserted 1. All of these match M2-S3's occurrence row and ARCH L26 "In CI".
- `error-context.md` has exactly one error: `timed out after 180000 ms waiting for the search to list the note titled …`, the search-poll timeout. The attempt's attachments contain no `web-sqlite` file. `l20-scan.json` (arm64) shows 0 qualifying and 0 non-qualifying. The retry timeline says `no-overlap`, and the junit `search` property is `3 attempt(s), 11628 ms`. That confirms "3 search attempts, 11.6 s".
- Wilson 95 % (z = 1.96), recomputed: 1/6 gives 3.0–56.4 % and 0/6 gives 0–39.0 %. Both match ARCH L26 "Rate so far" and M2-S3's "Window so far".
- I checked that the referenced files and sections exist: `docs/test-plans/FLAKE-1.md` "FL1-E02 handling under L25", S-36a in SEARCH-1.md:113, `test-results/verify/search-1/wo-t/tally-final.log`, and S1-36-I01 inside `corepack yarn test` (the `jest.config.js` testMatch covers `tests/integration/**/*.test.ts`).
