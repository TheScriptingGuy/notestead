# Review M3 close-out r2

Verdict: APPROVE

Reviewed `docs/test-plans/M3-closeout.md` at `db25464`, which adds `094134c` (the fixes for C1 to C4), the merge of `main` with F2 landed, and §3.6 (top-up 2).

Both r1 majors are fixed with honest numbers. F2 is on `main`, and its x64 result confirms the mechanism. No HARD STOP is reached. What remains is minor, with owners. `m3-done` can be tagged.

## Code findings

None. This milestone close-out changes no product code.

### r1 findings, re-checked
- **C1 (fixed).**
  - Nightly 51306718797 is now explained: M2-AC16-03's attempt 1 lasted 1407 s, and its retry was cut off by the step's 3300 s budget.
  - FLAKE-1 x64 is 5, and the new failure shape is recorded in `FLAKE-1.md`.
  - The count matches what I derived.
- **C2 (fixed).**
  - §3.4 sweeps `main` CI and the contract layer of the nightlies, and it matches my sweep of 136 logs.
  - It records `ac8-restart` on 50607620717 as the already-fixed `log-clipper.txt` race.
  - It records `ac14-i05` (ci 51313021672) as **unclassified, with an owner** (QA) and a concrete next step: a test-side diagnostic that puts the batch's last output lines in the failure message, with no assertion change.
  - That is a fair treatment of one occurrence that has passed on every other run.
- **C3 (fixed).** §3.5 states the Pi clauses: L25 Pi count 0 (only QA's diagnostic run, which passed), and L26 no Pi run.
- **C4 (accepted).** Handled in the plan.
- **F2 (landed).** `e138819` is on `main`. In the x64 traces of e2e 51356045788, the two SIGTERM cases show the leader at `Z` with more than one thread for 7 to 9 ms, then reaped within 3 ms. That is exactly the mechanism, and it removes the gap I raised in r1. Both `ac2-sigterm-*` cases pass on both runners in all three e2e runs.

### Re-verified with `gh`
The five new runs are all `success` at attempt 1, with every job green:
- e2e 51329922362 (`ae25128`) and e2e 51345148500 (`169f2d9`);
- ci 51345148107 (`169f2d9`);
- ci 51356045612 and e2e 51356045788 (`45eaa0c`, the F2 branch).

So the merged head `169f2d9` is green on `main` on both runners, and F2's branch is green on x64. The tie counts are unchanged: L20 10 on x64 and 9 on arm64 (never more than 1 per runner in a run), L25 3 on x64 and 1 on arm64 (no both-attempt failure), L26 0, FLAKE-1 trigger 5 on x64, and M2-AC15-02 9 on x64. There is **no HARD STOP**.

### The Firefox smoke (M2-AC18): a known, accepted limitation, with no new owner needed before the tag
- **Why it needs no new action.**
  - ADR-0007 A6 (accepted by the user, 2026-12-01, O9) makes Firefox a non-gating characterisation. The gated step is Chromium only, and a separate `continue-on-error` step runs Firefox on both runners.
  - Its failure (WEB-SQLITE-1 and `locator.waitFor` timeouts) is the documented one, tracked as U24 and L11.
  - The M2 close-out (r1 D6, and the user's decision O13) decided "continue as non-gating, no promotion plan". The failures on `3694571` and in the three new runs are the same ones.
- **Residual gap (minor).** D6 asked that the counting rule include scheduled `main` runs. The M3 audit does not sweep Firefox per run, and says so. This costs nothing for the tag, since the smoke can't gate. It would matter only if a promotion were considered. Suggestion: QA tallies the Firefox record from the same logs in the next milestone's close-out, or the user confirms that no promotion is planned and the tally can be dropped.

## Process findings
- **P1 (pass).** QA addressed every r1 item in `094134c` and `db25464`, kept the "never re-run to green" rule, and gave the unclassified `ac14-i05` an owner instead of a guess.
- **P2 (pass).** The close-out is docs only, with commits by QA and the merge. I found no weakened test and no change under `packages/**`.
- **P3 (minor).** The `ac14-i05` diagnostic is described as the next step. It should land before the next heavy CI use of `m3-s7`, which is also test-only. It is not a blocker for the tag.

## What the user must decide at the milestone review
1. **Accept the tie status.**
   - L20 is 15 % of first attempts (10 on x64, 9 on arm64 over 65 runs), always at or below the HARD STOP rule.
   - M2-AC15-02 on x64 is 9 times (14.5 %) with no classifiable cause, since the diagnostic landed only on 2026-12-23. Confirm that the ties continue.
   - FLAKE-1: 5 x64 triggers, plus the new 1407 s shape. Decide whether to leave the reopened investigation running.
2. **Firefox.** Confirm that it stays non-gating with no promotion, which is the M2 decision, and whether the per-run tally is dropped.
3. **Carry-overs to M4 and M5 (no action for the tag):** M5-AC8's re-run of the `ac10` rows against `deploy/compose.yaml`; the snapshots-hold-the-sync-password warning in the M5 backup guide; the FLAKE-1 artifacts, to be collected before about 2027-01-17; the pin-bump checklists; and the arm64 runner's 300 s upstream fetch timeout.

## Verification
- `gh run view` on the 5 new run ids: all success at attempt 1.
- Read `docs/test-plans/M3-closeout.md` §3.3 to §4, ADR-0007 A6, `M2-closeout-r1.md` D6, and the Firefox lines in STATUS.
- Compared the C1 and C2 fixes with my own r1 findings.
- I ran no tests (docs-only review).
