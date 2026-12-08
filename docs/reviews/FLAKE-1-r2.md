# Review FLAKE-1, round 2

Verdict: APPROVE

Branch `feat/FLAKE-1-late-reload-watch`, head `421afce`, against `main`. Reviewer: lead engineer. This reviews the reopened story (F-f, F-g) and the S1, FLAKE-2 and FU-S9 hardening commits.

## Summary
The change is harness, tests and docs only. No product code is touched, which fits a QA-owned story. The watch (`selfReloadWatch.ts`) is bounded, and each wait decides or throws with its parts. The C-stall handling applies the user's reload once and fails on a second stall. The reload is what a user would do (L22), and the stall state is attached before it. I found no blocker or major. The minors are follow-ups.

## Code findings

No blockers or majors.

1. **minor** `tests/e2e/support/selfReloadWatch.ts` (`stalled`, `firstSeen`): the stall clock is keyed by the registered line's full text, which starts with an ISO millisecond time. Two registered lines with identical text would share a clock. Failure scenario: a reload logging a registered line in the same millisecond as the old one. This is practically impossible, and deleting the key on the stall path gives a fresh clock. Expected fix (optional): key by the line's index in the console array.
2. **minor** `selfReloadWatch.ts` (late path): the `waitFor` for the classification window uses `timeoutMs` (180 s) with an inner 60 s bound. That is fine today. If `appStartTimeoutMs` ever drops below `windowMs`, the wait throws before the window elapses. Expected fix: a short comment, or an assertion on the relation.
3. **minor** `tests/unit/harness/spawnKill.test.ts` (sk-01): the guard reads object-literal arguments only. A call with a named options variable bypasses it. The test says so, and the control in sk-02 uses that route on purpose. Calls without a `timeout` (for example `branding.ts:37`, `source-offer.spec.ts:138`) are outside the rule, as intended. The guard is sound for what it claims.
4. **nit** `upgrade.spec.ts`: the whole B/B2 body is re-indented into `try/finally` (`sw?.stop()`), which makes the diff large. The `.catch(() => undefined)` at the two former sites is gone, so a timeout now fails the test.

### Checks asked for
- **Hang beyond bounds:** every wait has `timeoutMs`. The stall branch runs once (`handleStall`), and its second wait throws on `again === 'stall'`. The failFast on a second updated-worker line is in place on both follow-up waits. The user reload has its own timeout.
- **Settling on the old document:** `ready()` returns undefined while `newDocumentStart` is pending. Otherwise it needs `selfReloadSettled`: (i) a registered line after the last commit, (ii) console-order resolution of every "Reloading page to" line, (iii) a version new since the load is active, (iv) all others redundant. It also needs a registration read of controlled, activated, with nothing installing or waiting. A pending self-reload line with no later registered line stays unsettled, so it fails loudly and never passes falsely.
- **Stall-clock deletion:** `firstSeen.delete(start.registered)` runs only after `sw-stall.json` is attached and before the user reload. The reloaded document therefore gets a fresh 60 s, even if it never logs a registered line (the stale key is re-added at `now()`). A second stall is detected and named.
- **M2-AC16-03 meaning:** the user reload is the documented L22 handling (updated by the architect in 6771993 and 964f17a). It must commit, and the app must then start. The "at most one updated-worker line over the whole test" assertion is kept. A product defect would still show as a second stall, a second line, or no commit. This is not a hidden workaround.
- **Leaks:** `sw-stall.json`, the timelines and the access-log extracts hold only kinds, times, ids, paths, parsed `Service-Worker` and `Sec-Fetch-Mode` flags, and part strings. `parseAccessLog` drops the query string. Console lines are never attached. `redactToken` now matches the key percent-decoded and case-insensitive, and a key that does not decode is left as it is. The unit tests cover it.
- **Classifier C':** `navigate` and `updateCheck` are only added as evidence. The container's clock is used inside one stream. `late-committed` still needs a navigation and a `GET /`, and `late-race` needs neither.
- **FU-S9-1:** `syncProbe` adds the app's `Last error:` to the probe text only. It makes no decision on it.

## Process findings

No blockers or majors.

1. **Test-first order:** each fix has its RED commit first (`137ae5a`, `5a51b4f`, `8a2909e`, `f16374e`, `2346363`, `39db737`, `f271b4e`, `e32fe9c`). The matching GREEN commit follows (`8ff63c6`, `83f4b37`, `c50dcce`, `10ef7fd`, `ded98b8`, `85b5e6a`, `3a7f42e`, `ed9aea3`).
2. **Ownership:** every commit is `Agent: qa-specialist` or `Agent: architect`. QA's commits touch `tests/**` and `docs/test-plans/**`, and the architect's touch `docs/architecture/**`. No `senior-engineer` commit exists, and none is needed.
3. **Discipline:** the diff adds no `.only`, skip, `fixme` or `waitForTimeout`. The only `setTimeout` is inside the sk-02 child process, which bounds its own life. No assertion is weakened. The two swallowed `.catch` calls were removed.
4. **Docs:** the test plan records the CI evidence that showed the first fix insufficient (F-f, F-g), the rulings R5 to R11, the planner checks, and the redo notes. L22 now claims only the two shapes the evidence shows. Nothing beyond the evidence is claimed. The M2-S9 and L20 rate data were added as data.
5. **minor:** the worklog is the test plan here. `docs/test-plans/FLAKE-1.md` grew by about 600 lines, which is heavy to audit. A short index at the top would help later reviewers.

## Verification
- `corepack yarn lint`: clean, no output.
- `corepack yarn jest tests/unit/harness tests/integration/harness`: 57 suites, 580 tests passed. This includes the watch tests on a virtual clock, `swTimeline`, `accessLog`, `accessRequests`, `syncPress` and `spawnKill`.
- `git log main..HEAD` with trailers: all `qa-specialist` or `architect`.
- `git diff main...HEAD` grep for `.only`, `.skip`, `fixme`, `waitForTimeout`: no matches in code.
- I did not run the e2e suite (not asked). The CI evidence is as recorded in the test plan.
