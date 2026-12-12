# Review FLAKE-3, round 1

Verdict: APPROVE

Branch `fix/FLAKE-3-ac14-shared`, head 2e8e0c8, base c22ee93. This is a QA-only test fix. The classification as a test race holds up against the original server and browser logs. The poll is an honest, bounded wait that requires the same facts on one read. The `serverNote` change is safe. I found no blocker or major issues, only minors and nits.

## Code findings

1. **Classification: supported.** I re-read the server and browser logs of run 48091168714 (x64) myself.
   - Browser, 16:35:34.759: "There are more outgoing changes to sync, schedule the sync again". The dialog's link appears right after, before step 5.
   - Server, 16:35:33: `PUT …784d….md:/content` of 2.7 kB, the encrypted copy. This is the sync that was already running when the note was saved as shared.
   - Server, 16:35:35: the runner (`::ffff:10.89.0.2`) logs in, `GET /api/shares`, then one `GET …784d….md:/content` (step 5's single read).
   - Server, 16:35:36: `PUT …784d….md:/content` of 748 B, with no user action. This is the rescheduled sync.
   - The read falls between the two uploads, and the retry passed.
   - The plan states honestly what the logs do not show: why the dialog's own sync uploaded only the revision. It also marks the size inference as inference. I agree on both points.
   - The L20, L22, L25 and L26 exclusions are reasonable. The plan reports no SQLite or lookup lines in this test.
   - The plan quotes line numbers and times that I did not re-verify one by one (e.g. server.log:308–335).
2. **Poll: an honest wait, not a weakened assertion** (`tests/e2e/m2-s8/publish.spec.ts:92-101`).
   - The old step 5 was three expects on one read. The new one requires `{status 200, isShared '1', encryptionApplied '0', markerInClear true}` on a single read, which is at least as strict.
   - The 60 s bound is far below the 5-minute recurrent sync, so a copy that arrives only through the periodic sync, or never, still fails.
   - It has no sleep, no retry and no extra sync. The 500 ms interval is a poll interval, not synchronisation by sleeping.
   - The failure message names the expectation. Only a boolean for the marker is returned, so the note body is never printed.
   - Steps 6 and 8 are unchanged and now start from the converged state.
3. **`serverNote` session parameter: safe** (`tests/e2e/m2-s8/support.ts:29-34`).
   - The inline branch builds the same request as `serverItemContent` (`tests/stack/stack.ts:705-709`): `/api/items/root:/<id>.md:/content` with `X-API-AUTH`.
   - The two other call sites (publish.spec.ts:56 and :195) omit the argument and behave as before.
   - One login for the poll is fine. Server sessions do not expire in 60 s.
   - **minor (nit):** the request line is duplicated from `serverItemContent`. A future change to one will not reach the other. Optional follow-up: let `serverItemContent` take the optional session instead.
4. **"No other one-shot read races": the claim is correct.**
   - Step 0 reads seeded state, which is complete before the test.
   - Step 4 `serverShares` follows `POST /api/shares`, which returns before the link is shown. The log confirms the share was present at 16:35:35.
   - E02 step 3 is an absence check after the syncs have completed. A poll cannot prove an absence, so one read is right.
   - The contract test creates its own state over HTTP.
   - I grep-checked every `serverNote`/`serverShares` call site in `tests/e2e/m2-s8/`. There are no others.
5. **nit:** `linkShownAt` is set at the end of step 3. The annotation's "ms after the link" therefore also includes step 4's read, which is harmless and does not affect correctness.
6. **Evidence:** the plan's CI results come from run 49028752038 on bc68a46. E01 passed at attempt 1 on both runners, with the copy at read 1 after 173 ms (x64) and 163 ms (arm64). One caveat: the passing run never hit the race window, so it shows the poll is harmless but not that it fixes the flake. The fix rests on the log timeline, not on a reproduction. That is acceptable for an occurrence-1 flake, and a recurrence would show in the annotation.
   - I did not re-run lint or tsc. The plan reports `eslint --max-warnings 0` and `tsc` clean on 2026-12-12, and the diff is small and type-consistent.
   - I ran no E2E, per the instruction.

## Process findings

- **Test ownership:** both commits that touch `tests/` carry `Agent: qa-specialist`. Nothing under `tests/` came from the senior engineer. QA owns the plan, strategy and test-plan edits.
- **Trailers:** all three commits have `Agent:`, `Co-Authored-By` and `Claude-Session`. The Co-Authored-By model line differs between commits (Opus 5.5 vs Sonnet 5.5), which is consistent with the changing session attribution. This is not a finding.
- **Commits:** the test fix, the plan and the results are separate and focused, with conventional subjects. The test fix and the plan are separate commits, so this is not a strict test-first story. For a flake fix that is appropriate, since there was no failing test to write first.
- **Discipline:** no `.only`, no skip, no sleep and no weakened assertion. The strategy rule ("server state uploaded after the UI answers is polled, not read once; absence checks stay one-shot") is recorded with an occurrence entry, and M2-S8's feasibility note is amended. The occurrence count is honest (1, below the "twice in a week" rule).
- **Worklog:** none is needed, because there is no engineering change.
- **Scope:** only M2-AC14-E01 step 5, its helper and docs. Firefox arm64 M2-AC18-02 is reported as WEB-SQLITE-1 and kept out of scope. The x64 Firefox "1 flaky" attempt is marked unclassified.
- **minor:** the plan's "Disputes" section is empty, which is correct. No action.

## Follow-ups (not blocking)

- Optionally deduplicate the request in `serverNote` against `serverItemContent` (finding 3).
- Watch the `shared-copy` annotation across the next runs. If the value ever grows to several seconds, or a run needs a second read, revisit it. The plan already routes the user-facing 1 s window to the architect as an upstream matter.
- The x64 Firefox M2-AC18 first-attempt flake is unclassified in this plan. Whoever owns Firefox characterisation should pick it up if it recurs.

## Verification

- `git log --format='%h %an %s%n%b' origin/main..HEAD` and `git diff origin/main...HEAD --stat`: 3 commits; changes only in 2 test files and 3 docs files.
- `git log --format='%h %b' origin/main..HEAD -- tests | grep Agent`: only `qa-specialist`.
- Server log timeline from `~/joplin-web-app-work/ci-evidence/48091168714/x64/test-results/e2e/output/m2-s8-publish-…chromium/server.log` (lines about 300-340) and `browser-console-m2s8.log` ("more outgoing changes" at 16:35:34.759): consistent with the plan's table.
- Grep of all `serverNote`/`serverShares`/`serverItemContent` call sites in the M2-S8 specs, to check the "no other one-shot race" claim.
- No lint, tsc or E2E re-run (light-work instruction; the Pi's heavy slot belongs to another story).
