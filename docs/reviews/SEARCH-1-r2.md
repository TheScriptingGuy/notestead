# Review SEARCH-1, round 2 (scope: the M2-AC37 increment, `85e7c6c..98eb103`)

Verdict: APPROVE

Summary: The increment is test-side only (docs, `tests/**`, one comment-only edit in `playwright.config.ts`); no product code, no dependency, no
upstream copy. The AC37 spec is a gated `@characterisation` campaign over the real bundle, server, headless and browser. It asserts only controls
and records outcomes. The CI-T-03 exemption is exact (file plus expression), is guarded by four conditions with real negative controls, and is not a
weakening of any CI-run spec's bound. The record matches the raw attempt files in every rate, interval and classification; a few descriptive
timing ranges in the finding are wrong (below, minors) and one Wilson bound is off by 0.2 points. None changes a verdict or a rate. Test-first order and
path ownership hold. Only minors and nits remain; they are follow-ups, to be corrected before the architect cites the finding in M2-AC38.

## Code findings

1. **minor (follow-up)** `docs/test-plans/SEARCH-1.md:609-610` (finding, "defect pattern" table): two ranges do not match
   `wo6/held-attempts.json`. Recomputed from its `events` (decrypt-start/decrypt-end/run-end of the arming run):
   - Row 1 (8 defects): "ended 0.59 to 1.28 s before the run ended" is the decryption's **start** before the run end (0.595 to 1.279 s). The decryption's
     **end** was 0.23 to 0.56 s before the run end.
   - Row 2 (4 attempts, began inside the run, ended after it: attempts 2, 6, 14, 24): "ended 0.20 to 0.30 s after" is 0.32 to 1.02 s after.
   The row membership (8 / 4 / 13), the defect counts, "second run 9.4 to 9.8 s after the decryption's end" (rows 2) and "7.7 to 9.7 s" (row 3),
   "scheduled sync 0.22 to 0.93 s after the decryption's end", "press sync ended 0.89 to 1.14 s before", "stale check about 33 s later" all re-compute correctly.
   Failure scenario: the architect copies "ended 0.2 to 0.3 s after the run" into M2-AC38 and the numbers cannot be reproduced from the evidence.
   Fix: correct the two ranges and the wording ("began" vs "ended") in place, marked as a correction like the planner's earlier ones.
2. **minor (follow-up)** `docs/test-plans/SEARCH-1.md:630,641`: "0/50 (Wilson 0 to 7.3 %)". Wilson 95 % for 0/50 is 0 to 7.1 % (7.3 % is 0/49). It errs on the
   conservative side. Fix the two figures.
3. **minor (follow-up)** `docs/test-plans/SEARCH-1.md:614`: the sentence "This is the dropped trigger: the call arrived while `scheduleSyncTablesIID_` still held the
   running run's handle." is stated flatly, and only the next sentence says it is "a reading of upstream combined with the console, not a direct trace of the
   call". The hedge is present and correct (and the evidence supports it: the `Starting scheduled sync` after each decryption, a following run in 17 of 17
   indexed attempts and none in 8 of 8 defects). But the finding's headline ("confirmed ... exactly as `scheduleSyncTables` predicts") and "What the campaign
   proves" 2 rest on the inference together with AC36's Node trace. Fix: put the hedge first ("the inferred dropped trigger: ...") and say in "proves" 2 that the
   dropped call is inferred in the browser and traced in Node (AC36 only). Also "after its last read" (8 of 8) is inferred from `Inserted: 0`; say so.
4. **nit** `tests/e2e/search-1/search-index-overlap.spec.ts:260,269`: `waitFor(... () => Date.now() >= releaseAt, { intervalMs: 20 })` is a timed
   wait expressed as polling. It is acceptable here, because the release offset is the experimental variable (D5), not a synchronisation with an
   event, and the others (quiescence, run end, heal run) poll on observed markers. Noted so it is not copied elsewhere.
5. **nit** `tests/e2e/support/holdRequest.ts:61-67`: `release()` and `dispose()` `await Promise.all(pending)`; if `route.continue()` rejects because the context
   closed first, `dispose()` in the spec's `finally` would throw and mask the attempt's own error. Unit-tested paths do not cover it. Optional: catch in
   `work`.

Checks, no finding:
- **Hold and target id.** `holdRequest` holds exactly one request (first match), passes later matches at once, and `dispose()` releases and unroutes in
  `finally`; U02 covers the release-first race. The held request is the service worker's GET; CAL asserts it arrived held and that every response came after
  the release. Only delivery time is shaped; the data and the app are real.
- **POST /notes with a test-chosen id.** The `dataApi` fixture is the per-test headless container's Data API, reached from inside its network, against the
  throwaway `joplin/server` of the stack (same fixture other specs use for `POST /notes`). Nothing in the spec can name another host, and the token never
  leaves the container. `plainBody` allows only `[A-Za-z0-9 .-]`, so no `:`, `/`, `<`, `(`, `!` can occur: no `file:`/`http(s):`/`data:` URL, no markdown image or
  link, no HTML. Bodies are built from a fixed template plus hex words, and the guard throws before the request. The spec also checks the Data API kept the chosen id.
  The server-side check proves the word is not in clear on the server (E2EE on).
- **Isolation.** A fresh headless, browser context and OPFS per test through the fixtures; one test per variant; per-attempt unique words and notebooks; the
  index must be quiet before each attempt; invalid attempts are reported, never replaced.
- **Evidence hygiene.** `attempts.json` is written through `redactText` with the stack's secrets after every attempt (so a capped run keeps its rows). A grep of
  `wo5`, `wo6`, `wo7`, `planner`, `g2` for `token=<8+ chars>` finds nothing; `test-results/` is git-ignored.
- **Assertions.** The spec asserts controls only (data preconditions, hold proof, attempt count) and records outcomes (0 of 20 is valid per the story). No
  `.only`, `skip`, `fixme` in the new files. `classifyAttempt` orders invalid conditions before any outcome, so a failed control can never count as a defect.
- **Page object.** `createNotebook(title, { onSave })` is an optional observer called just before Save; default behaviour unchanged.
- **Playwright config.** The `playwright.config.ts` diff is comment-only (the "nightly in CI" claim for `@characterisation` was never wired; the comment now says so).

### The CI-T-03 exemption (judged on the questions asked)

- **Narrow.** One entry: the exact (file, expression) pair of the AC37 spec. A different expression in that file, or the same expression elsewhere, is
  bounded as before (CI-T-03b asserts both, and that an unlisted `90 * 60_000` evaluates to over the bound). Every other spec's timeouts are unchanged and still
  evaluated (CI-T-03 passes on them). The tag-detection regex is conservative (a describe-level tag does not count; only a per-test `{ tag }` does).
- **Cannot silently cover a CI-run spec.** CI runs `corepack yarn playwright test` with the config's `grepInvert` for `@characterisation`; the exemption holds only
  while (E2) every test in the file carries the tag, (E3) the config excludes it by default locally and with `CI` set (loaded with the variable unset,
  whatever the shell has), (E4) nothing under `.github/` or in a `package.json` script mentions `NOTESTEAD_CHARACTERISATION_TESTS`, `--grep-invert` or
  `grepInvert`. Residual gaps, accepted: a repository-level Actions variable or secret that sets the env var is not visible in files; a test declared through an
  alias of `test` would not be counted by E2. Both need deliberate effort and the planner's A5 ask (a CI budget if CI ever runs them) stands.
- **Negative control is real.** CI-T-03b feeds synthetic inputs and requires a named problem for 11 distinct failures (gone, edited, untagged, other tag, untagged
  `test.only`, no test, config runs it locally, no CI exclusion, workflow enables, workflow replaces the exclusion, script enables). Its sensitivity was shown
  (`planner/cit03b-sens.log`: with `exemptionProblems` forced to `[]`, CI-T-03b fails); step 1 was committed red (`009fbe5`) before the wiring (`f1d9e3c`); sensitivities
  a (tag removed) and b (expression edited) on the real spec fail CI-T-03 and CI-T-03a with the named condition (`cit03-sens-{a,b}.log`).
- **Not a weakening.** The bound for CI-run specs is untouched; the previous code was refactored (`specTimeouts` returns checked and exempt, parenthesis-matched
  `setTimeout` arguments, which fixes a truncated-expression bug). The exemption was ruled by the planner, recorded in the plan and in
  `docs/testing/strategy.md`, and added in test-first order. QA owns this file; no engineer touched it.

## Process findings

1. **minor (follow-up)** `docs/test-plans/SEARCH-1.md` (WO-6 deviation 2, accepted by the planner): no trace or raw console was kept for HELD's first defect, only
   the AC35 marker reduction in `held-attempts.json`, because the fixture keeps them for failed tests only and the planner's order could not be carried out as written.
   The planner owns the error and says so. I accept it: the reduction was checked line by line against full consoles three times (CAL attempt 5, the G2 smoke, BULK's
   failed run). Consequence for the finding: the "dropped trigger" is inferred and cannot be re-read from raw console lines for the 8 defect attempts (see code finding 3).
2. **nit** Deviation 1 (`test:acceptance` run twice): the first run's M1-AC1 NEG failure was the executor editing `docs/testing/strategy.md` during the run; the second run
   was not a re-run to green (CI-T-03 still failed and was reported, both logs kept). Accepted. The rule "no tracked file is edited during an acceptance run" is now written.
3. **nit** CI-T-03 went red at `43c7f8c` (spec added) and stayed red on the branch until the planner's `f1d9e3c`; the executor ran the acceptance layer only in WO-7 and reported it
   as a finding instead of fixing it (the test is QA-owned and needed a ruling). Correct handling; the gap was the work order not asking for the acceptance run earlier.
   Merging only the whole increment (it is green at the head) avoids a red `main`.

Checks, no finding:
- **Test-first.** `005ad5f` (unit RED) before `c98f915`; `43c7f8c` (spec RED) before `5774834` (calibration green); `009fbe5` (CI-T-03b red against the unwired rule) before `f1d9e3c`.
- **Ownership.** `git log 85e7c6c..HEAD -- tests/ playwright.config.ts` shows only `Agent: qa-specialist`; no `senior-engineer` commit. The architect's `767e9e3` touches only
  `docs/backlog/M2.md`. The executor's WO-6/WO-7 commits (`fab7a5c..99259ae`) touch no tests, as the planner verified and I confirmed.
- **The planner's own WO error** (ordering a trace the fixture cannot produce) is disclosed, accepted, and corrected in the record; the other planner corrections (BULK ranges,
  NEG table header, "second L20") were checked: the corrected values match the raw files (BULK `runInserted` = N in 25 of 25, run lengths 7.2 to 17.3 s, decryption start
  3.0 to 11.9 s into the run, ended 3.7 to 5.4 s before the run end).
- **Record against evidence.** From `wo6/*-attempts.json`: HELD 17 `no-overlap`/`indexed` and 8 `overlap`/`defect`; NEG 25 and BULKCTL 25 `no-overlap`/`indexed`; BULK 24 `overlap`/`indexed`
  and 1 `overlap`/`invalid:not-in-web-list`; `against` null in all 100 rows; per-cell k/n and Wilson intervals match (1/5, 2/5, 4/5, 1/5, 0/5; 8/25 = 17.2 to 51.6 %; 0/24 = 13.8 %; 0/25 = 13.3 %).
  HELD runs: `Inserted: 0`, run 1.39 to 2.49 s for defects and 0.18 to 1.39 s for indexed, decryption start 0.48 to 1.21 s into the run: all match. No claim of a field rate; the "what it does not
  prove" list is honest (arm64 only, E2EE only, bulk not shown safe, natural rate unknown). The L20 occurrence (BULK attempt 10) is recorded under the flake rules and not re-run.
- **CI facts.** Main run 48027924330 (e2e) and 48027924287 (ci) after the increment-1 merge concluded success, including the ci unit job (as given by the orchestrator; I did not re-query CI). The x64
  AC36/AC35 reads in the record come from that run's evidence and are worded as such.
- **Licensing, upgrade safety.** No new dependency, no upstream source copied, no patch; the upstream citations are file:line references only.
- **Commit hygiene.** Conventional subjects, `Agent:` trailers present; commits small and per-run.

## Verification

Run on the Pi (arm64), clean tree at `98eb103`, one heavy job at a time. Logs in `test-results/verify/search-1/wo8/` (git-ignored).

| Command | Result |
|---|---|
| `corepack yarn test:acceptance` (background, until-loop) | 331 of 331 pass (CI-T-03, CI-T-03a, CI-T-03b included), 874 s, `wo8/acceptance.log` |
| `corepack yarn lint` (eslint, `tsc` root, acceptance and `.github/scripts`) | exit 0, 101 s, `wo8/lint.log` |
| `corepack yarn jest tests/unit/harness tests/integration/harness tests/integration/search-1` | 62 suites, 613 tests pass, `wo8/jest.log` |
| Recompute from `wo6/*-attempts.json` and `held-attempts.json` (python, not committed) | rates, verdict by outcome and `against` as above; the two ranges of code finding 1 differ |

These match the planner's RU-16 (331/331, lint clean, 613 tests). Not run: the AC37 campaign, E2E, containers (as instructed). `git status` clean afterwards.
