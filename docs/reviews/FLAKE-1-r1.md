# Review FLAKE-1, round 1

Verdict: APPROVE

Branch `feat/FLAKE-1-sqlite-attempt1`, head `5ce7e2b`, against `main` `1c02ae4`. Reviewer: lead engineer.

## Summary
FLAKE-1 changes harness and tests only (`tests/**`, `docs/**`), with no product code. That fits the story, which had no senior-engineer step.
- The F-b fix (`classifyLateSelfReload` and the extra watch in `upgrade.spec.ts`) is strict and does not mask a real regression.
- The F-d work (`classifyFirstVisitCache`, the recorder seam, the `offline.spec.ts` diagnostic) obeys every planner R1 constraint.
- Test-first order holds for both fixes. I found no `.only`, skip, weakened assertion or fixed sleep.
- There are minors only. They are listed as follow-ups.

## Code findings

No blockers or majors.

### R1 constraints on `offline.spec.ts` (checked against the diff)
- **Extra online reload:** none.
- **Poll:** the same 60 s timeout, the same 1 s interval, and the same predicate (`wanted` minus `have` must equal `[]`).
- **Wanted list:** `cacheableLoadPaths` is unchanged, so no path is dropped.
- **Catch:** it rethrows the original message plus ` | first-visit: …` (with `cause`). Every path ends in `throw`, so it cannot turn a failure into a pass.
- **M2-AC15-02:** untouched. `startUnlocked` without the option behaves as before (no recorder, no `sw`).
- **Diagnostic:** only added annotations and a message suffix. Nothing in it decides pass or fail.

### Late-race classification
- Correct and strict:
  - No late line gives `none`.
  - Two or more lines give `late-twice`, which the spec rejects.
  - One line plus both a committed navigation and a `GET /` gives `late-committed`.
  - One line with neither gives `late-race`.
  - A mixed signal gives `late-unknown`, which the spec also rejects, because it asserts `['late-race','late-committed']`.
- `late-race` is not a free pass: the documented user reload must then commit (`expect(reload.committed)`).
- The whole-test "at most one updated-worker line" check and the unchanged data steps still catch a real regression. A second reload, or a reload that never commits, still fails.

### Minors and nits
- **minor** `tests/e2e/m2-s5/offline.spec.ts` (`firstVisitState`, the catch block and the success path):
  - Problem: the diagnostic runs `swController`, `swCacheKeys` and `documentPolicies` on the page. In the catch block, if one of them throws (page or context closed), the thrown error replaces the real cache-fill failure. On the success path the same call could fail a test that passed.
  - Fix: wrap `firstVisitState` so it returns `'not recorded: <reason>'` on error. The diagnostic must never change the verdict or hide the original error.
- **minor** `tests/e2e/m2-s5/upgrade.spec.ts` (the late-L22 watch, around line 142):
  - Problem: the watch ends once the Sidebar is visible. A late `updatefound` reload after that, during the data steps, is not handled. It would still fail the test (a later assertion or the final "at most one" check), so it is never a false pass. It is just a narrower window than the comment suggests.
  - Fix: either note this in the comment, or keep watching through the note-2 `Y` step.
- **nit** `tests/e2e/m2-s5/upgrade.spec.ts`: `sw!.stop()` now runs only at the end of the step. A failure earlier leaves the CDP recorder to be cleaned up by context teardown. This is harmless, but the stop could go in a `finally`.
- **nit** `swTimeline.ts` `classifyFirstVisitCache`: the 100 ms `slack` is shared with the self-reload classifier. It is covered by fl1-u02-7. No change needed.

### S1 hang (R4)
- The open observation is recorded honestly as a hypothesis (`spawnSync` with `timeout` sends only SIGTERM). Per R4 that is acceptable.
- Follow-up, not blocking: the hardening is `killSignal: 'SIGKILL'` on the `spawnSync` calls in `stack.ts`. It needs its own QA work order.
- Per R4, any recurrence is a HARD STOP.

## Process findings

- **Test-first (OK):**
  - F-b: RED `4697293`, then GREEN `61848a6`, then the spec `a89b86d`.
  - F-d: RED `a2be9be`, then GREEN `ff975f7`, then the diagnostic `90ccfa3`.
  - The characterisation spec `f22b8f0` is gated by `NOTESTEAD_CHARACTERISATION_TESTS`.
  - The sensitivity controls S1 and S2 were run and reverted, with no residue (clean tree, no `SENSITIVITY` or `__flake1_s2__` strings).
- **Ownership (OK):** no commit carries `Agent: senior-engineer`. All test and harness commits are `qa-specialist`. The STATUS commit is `orchestrator`.
- **minor, RED quality:** `a2be9be` did not add the import line. The red state is a `ReferenceError`, not the type error a proper import would give. The executor disclosed this, and GREEN changed no assertion. Accepted. Next time the RED commit should include the import.
- **Commits (OK, with one nit):**
  - Subjects are Conventional Commits and imperative, with an `Agent:` trailer and a `Claude-Session` trailer.
  - nit: the `Co-Authored-By` model line varies between commits (Opus 5.5 (1M context), Opus 5.5, Sonnet 5.5). That follows the per-dispatch reminders. It is cosmetic.
- **Record accuracy (OK):**
  - The unit count (32 cases) and the harness jest count (49 suites, 436 tests) match my re-run.
  - The deviations are disclosed: the RED import, `watchDocuments` newly enabled on the `off` context (a passive response listener), the lost run-1 annotation (closed by run 3), and the S1 hang.
  - The H-d wording stays at "consistent, not proven", and the "Pi < ~10 %" bound is stated correctly.
- **Scope (OK):** nothing outside the work orders. The F-c, F-a and F-e L20 and L22 records are docs only.
- **Pending proofs (not defects):**
  - R2: the CI proof of the F-b fix is the first `main` e2e run that contains this branch.
  - R3: Q2a and Q2b are for the architect.
  - A `first-visit-claim` classification must be recorded in STATUS and never re-run to green. A second one makes R3 blocking for the next milestone review.

## Verification
- `git log main..HEAD` and `git diff main...HEAD`, read in full for `tests/e2e/support/*`, `tests/e2e/m2-s5/*` and the unit test additions.
- `grep` for `.only`, `.skip`, `xit(` in the touched specs: none.
- `git log -- tests/` filtered for `senior-engineer`: 0.
- `corepack yarn jest tests/unit/harness/swTimeline.test.ts`: 32 passed.
- `corepack yarn jest tests/unit/harness tests/integration/harness`: 49 suites, 436 tests passed.
- `corepack yarn lint`: no output, exit 0.
- Not re-run by me: the E2E specs, the acceptance suite (327) and FL1-C01. They are heavy Pi jobs, and I rely on the executor's logs under `test-results/verify/flake-1/`. The diff and the unit evidence are consistent with them.
