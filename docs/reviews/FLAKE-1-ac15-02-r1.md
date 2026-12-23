# Review FLAKE-1 M2-AC15-02 first-visit diagnostic r1

Verdict: APPROVE

Reviewed `a7447fb..ee5e38b`, one QA commit that touches `tests/e2e/m2-s5/offline.spec.ts`, a comment in `tests/e2e/support/upgradeFlows.ts`, and two test-plan records. It adds L25's first-visit diagnostic to M2-AC15-02 as the user decided on 2026-12-23. It is diagnostic only, with no HARD STOP. The change never turns a failure into a pass, changes no assertion, timeout or step, and copies M2-AC15-01's F-d pattern exactly. I found no blocker or major.

## Code findings

### Checks you asked for
- **It never turns a failure into a pass.**
  - The spec change has two parts. `startUnlocked(..., 'neg', { recordFirstVisit: true })` records the documents and the CDP timeline. After `mainScreenAfterOnlineLoad`, a `first-visit` annotation is pushed and the recorder is stopped.
  - The failure branch is the existing `waitForCacheFilled` wrapper, which is unchanged. It rethrows the same error with ` | first-visit: …` appended and keeps the original as `cause`.
  - If `firstVisitState` itself threw, the test would still fail. A diagnostic fault can turn a pass into a fail, never the reverse.
- **No assertion, timeout or step changed.**
  - The diff has no `expect(` line added or removed.
  - The online step's poll, the 60 s timeout, the paths, the `caches.delete('v1')` step and its guards, the offline reload and its error match, and `expectNetworkPolicy` are all untouched.
  - The step order is the same. The `if (s.sw)` block sits at the end of the online step, before the cache is deleted, exactly where M2-AC15-01 has it.
  - The recorder is stopped before the deletion, so it cannot influence the offline phase.
  - R1's bans hold: no extra online reload, no longer or repeated poll, and no dropped path.
- **It matches M2-AC15-01's F-d pattern.** It uses the same option, the same `firstVisitState`, the same annotation type and the same stop point. The `upgradeFlows.ts` change is a comment only.
- **The records are accurate.**
  - `FLAKE-1.md`'s new section matches the diff: what changed, what stays unchanged (the L25 tie still qualifies M2-AC15-01 only, and a failure is never re-run to green), the Pi result, and the failure branch not being exercised.
  - It cites e2e 51149954918 and the existing "same cache-fill signature, outside the tie" section, and that section exists (line 863).
  - `M2-S5.md`'s M2-AC15-02 row gains one clause that says "annotation, diagnostic only", which is correct.
  - The Pi log `test-results/flake1-ac1502-qa/offline.log` exists and shows both specs passed. It holds the `first-visit` annotation for each spec and `offline-reload-error` for the NEG.
  - Lint was run, and `tsc --noEmit` is clean in my run.

### Notes (no change requested)
- **Observer effect.** The recorder enables `ServiceWorker` and `Page` CDP events during the NEG's online phase, which the spec did not do before. M2-AC15-01 has run with it in CI since `47693369621` without a verdict change, and the plan says so. If the NEG's failure rate shifts after this merges, QA should note that the recorder is a possible cause. It is a reasonable watch item, not a defect.
- **The failure branch is untested on the Pi.** The plan states it, and it is the same code path that classified occurrences 2 to 7 in M2-AC15-01.

## Process findings
- **P1 (pass).** One focused commit, by QA, with the correct `Agent:` trailer, in QA's own area (`tests/**`, `docs/test-plans/**`). The SE and the ADRs are untouched.
- **P2 (pass).** The user's decision (2026-12-23, "Diagnose, then merge") is recorded with its scope. The plan keeps the tie narrow and states that a future M2-AC15-02 cache-fill failure stays visible and is never re-run to green, which keeps the no-weakening rule intact.
- **P3 (pass).** The Pi run is reported honestly: 2 of 2 passed, 16.7 min, with the log path and the gitignored note. The plan does not claim to have exercised the failure branch.
- **P4 (note).** CI runs of this branch and of `main` will record M2-AC15-02's `first-visit` annotation on both runners. The orchestrator should confirm those before closing the question.

## Verification
- `git diff a7447fb..ee5e38b -- tests`: no added or removed `expect(`.
- `corepack yarn tsc --noEmit -p .`: clean.
- I read `waitForCacheFilled`, `firstVisitState` and `startUnlocked`, the whole `offline.spec.ts` NEG, and the Pi log's annotations.
- I ran no E2E (heavy), per the brief.
