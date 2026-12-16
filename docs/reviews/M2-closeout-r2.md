# Review: M2 close-out (branch `docs/M2-closeout`, head `2da4e73`), round 2

Verdict: APPROVE

**Summary.**
- My four r1 blockers (C1 to C4) and the pending-run item are closed, with records in the plans where they belong. No code changed except one QA fixture re-pin.
- The product has no open M2 gap. Every gating M2 criterion passes on arm64 and x64, and `main` e2e 49278873188 is green (92 of 92 Chromium per runner, no retry).
- Two items are open and neither blocks `m2-done`: NET04's first green nightly, and CC-CHAR (characterisation on the nightly). Both have conditions below.

## Verification of r1 items
| r1 item | Status | Evidence |
|---|---|---|
| Pending run 49278873188 | Closed | `M2-closeout.md` §7: green, no L20, L25 or L26 occurrence, no FLAKE-1 trigger |
| C1 / G5 M2-AC32 on CI | Closed for the behaviour | NET01 to NET03 pass at attempt 1 on both runners in nightlies 49372849270 and 49672125360 (`M2-S12b.md`). The user approved a dispatch, which was not needed. |
| C2 x64 record for S1 to S3 | Closed | "x64 (CI) record (M2 close-out, 2026-12-14)" in `M2-S1.md`, `M2-S2.md`, `M2-S3.md`. The PENDING-CI lines are marked superseded. |
| C3 S12b confirming run | Closed | ci 49238129845 (and e2e 49238129869) recorded in `M2-S12b.md` |
| C4 tie data in home plans | Closed | Occurrences are in `M2-S3.md`. The orchestrator corrected STATUS (`340c534`). The architect updated §9 L20, L22, L25, L26 and recorded O13 (`be501a0`..`b94f426`). |
| C5 / C8 | Closed | S13 "not pushed" cells removed (`M2-S13.md:193`); superseded marks added to the other plans |

- **Test ownership:** since `664ff72`, the only commit touching `tests/` is `d2e93e6`, and it carries `Agent: qa-specialist`.
- **Re-pin:** `d2e93e6` changes only the Backup entry (version, sha256, publishHash, commit). `role`, `module` and `entry` are unchanged. QA first checked on the Pi that 1.6.0 is still refused for `child_process` (three plugin-repack runs, each exit 3, nothing written), and that `driftOf` against live master is `[]`. This is the right order, and it does not weaken NET03.
- **NET04 drift:** the failure was the ADR-0011 R14 alarm working as designed (upstream published 1.6.0 after our pin). QA classified it as drift, not as a flake, and re-pinned instead of retrying.
- I did not re-run the tests (docs and fixture only, no heavy jobs), and I did not re-derive the new windows (L20 9 of 41 on x64, L25 4 of 22 on arm64, L26 1 of 15). I rely on QA's scripts, which reproduced exactly in r1.

## Code findings
None. There is no product code in this branch.

## Process findings
**P-r2-1, minor (follow-up): the P1 prevention was not selected by the user.** The tie ledger, per-run tie summary and weekly run review stay off. That is the user's call, and I record it without objection. The risk from r1 stands. The L20 x64 HARD STOP and the L26 HARD STOP can fire only if someone reads each run. Until that changes, I will check "latest `main` and nightly runs read" in my own story reviews, and I will report a trigger I find. Owner: orchestrator, to raise the question again if a run goes unread.

**P-r2-2, nit: the QA plan for M2-AC20-E03** (arm64 nightly, unclassified) sits in the flake queue with no owner date. It does not block.

## Decisions asked of the lead
**1. Does NET04's first green nightly have to precede the tag? No.**
- The criterion is M2-AC32's behaviour (NET01 to NET03), and it passes on both runners. NET04 is a drift guard and it did its job.
- The re-pin is verified on the Pi against live master with the test's own comparison. The residual risk is another upstream publish before the next nightly.
- Condition: the first nightly on a `main` that contains `d2e93e6` is read by QA. If NET04 is red for any reason except new upstream drift, that is a QA defect to fix before M3's first story merges. If it is new drift, re-pin again (the alarm works). The result goes into `M2-S12b.md`.
- Merging the re-pin to `main` is what starts that clock, so merge this branch before tagging or just after. The order does not matter for the tag.

**2. Is taking CC-CHAR off the tag path acceptable? Yes, with conditions.**
- In r1 I classed G7 as non-blocking. `M2-AC37` is a characterisation criterion, not a gating one. The user's decision is "put them on the nightly", and nothing says "before the tag".
- ci-cd's finding is specific and is a real constraint: the `S1-37-*` campaign cannot fit CI's 60-minute step, and the flag breaks QA's CI-T-03 and CI-T-03a budget tests (condition E4). Enabling it in a hurry would trade a non-gating signal for a gating test failure. Scoping first is the sound order.
- What the tag gives up: no x64 data for L22 and L25 shapes from characterisation specs, and AC37 stays without a CI result. Both were already the case at r1.
- Conditions:
  1. **STATUS records CC-CHAR as an open follow-up with owners and order**: QA scopes which specs run nightly (H-SWU-01 and FL1-C01 first, and `S1-37-*` only if a subset fits the step budget) and revises E4. Then ci-cd adds the flag. It must not be left as a line in a plan only.
  2. The user is told the characterisation request is deferred past the tag, with the reason, since they asked for it explicitly. This is a report to the user, not a request for approval.
  3. Target: before M3's first story merges, or the user is told why not.

## What is needed for the `m2-done` tag
1. The orchestrator merges `docs/M2-closeout` with `--no-ff`, and the user approves the push as usual.
2. STATUS records the CC-CHAR follow-up and the NET04 watch (conditions above).
3. Tag `m2-done`.

**Remaining conditions after the tag (not blocking it):**
- NET04 first green nightly on `main` with `d2e93e6` (QA).
- CC-CHAR: QA scope and E4 revision, then ci-cd (before M3's first story, or explain).
- FLAKE-1 reopened with M3, QA. Collect 49009638682's artifacts before 2027-01-08 (FU-F1-6).
- G8: DNS-2 web-log read, before M3 (ci-cd with QA).
- M2-AC20-E03 and H-COI-02 flake queue (QA).
- The user's upstream filings and the SE and architect carry-overs from r1.

## Verification
| Command | Result |
|---|---|
| `git log --format='%h %an %s' 36999b9..HEAD` | 15 commits: QA records, architect §9 and O13, orchestrator STATUS; one QA fixture commit |
| `git diff --stat 664ff72..HEAD` | 22 files; only docs plus `tests/fixtures/plugins/real-plugins.json` |
| `git diff 664ff72..HEAD -- tests/fixtures/plugins/real-plugins.json` | only the Backup version, hashes and commit change |
| `git log 664ff72..HEAD -- tests` trailers | one commit, `Agent: qa-specialist` |
| `grep` of `x64 (CI)` in `M2-S1/S2/S3.md`, `49238129845` in `M2-S12b.md`, "not pushed" in `M2-S13.md` | C2, C3 and C8 records present |
| Read `M2-closeout.md` §7 and `M2-S12b.md` re-pin section | 49278873188 green; NET01 to NET03 pass on both runners in both nightlies; NET04 drift classified; Pi check of the re-pin recorded |
| Lint, types, test layers | not re-run: docs and fixture metadata only. The last CI (ci 49278873123) is green on both runners. |
