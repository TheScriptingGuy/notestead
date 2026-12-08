# Review SEARCH-1, round 1 (scope: the M2-AC35 + M2-AC36 increment, b6c4736..ced13ec)

Verdict: APPROVE

Summary: The increment is test-side only (docs, `tests/**`). AC36 loads upstream's own `@joplin/lib` 3.7.1 from the headless package and
drives the real `SearchEngine`; only the clock, one shim rebinding and an unused `nanoid` export are replaced. Its failure modes are loud.
AC35 is a record-only recorder whose writer cannot throw. No upstream source is copied, no dependency is added, and test-first order and
path ownership hold. Only minors and nits remain, listed as follow-ups. The browser campaign (AC37) is out of scope.

## Code findings

1. **nit** `tests/integration/search-1/searchEngineTrigger.test.ts` (I04, `foundBeforeHeal` for the plain variant): it is recorded
   but not asserted, unlike I01. The `plain` row in `ac36-results.json` therefore has no loud check of the "also stuck" claim, only the timer
   count. Fix, optional: assert `false` once the plan says the claim is established.
2. **nit** `tests/e2e/support/pages/joplinWebApp.ts:1056,1060` (`onAttempt` inside `searchUntilFound`'s try): the callback in the success
   path runs inside the `try`, so a throw would be swallowed, and the attempt would be reported as not listed and retried. The only callback
   in use is `testEvents.push(...)`, which cannot throw, so M2-AC6's pass/fail is unchanged today. Moving the success-path call after the
   try/catch (return a flag) would remove the coupling. No action needed now.
3. **nit** `tests/e2e/m2-s3/search.spec.ts` step 6: the added `await search.result(TS).count()` runs after the assertion it records, in
   the test body. It is a real locator call and could fail where the old test would not (page closed). The risk is negligible, and it sits
   after the assertion that decides the step.
4. **minor (follow-up)** Coupling to `packages/headless/node_modules`: `upstreamLib.ts` resolves `@joplin/lib` via
   `createRequire(packages/headless/package.json)`. CI is safe: `.github/actions/setup` runs `corepack yarn install --immutable` on the whole
   workspace (`packages/*`), and `ci.yml` runs `corepack yarn test` (`jest`) after it. A hoisting change (nodeLinker or workspace layout)
   would break resolution, but it fails at once with a module-not-found error and not silently. I06 pins web v3.7.21 / CLI 3.7.1 / lib 3.7.1, so a
   pin bump fails with an instruction to redo P3. Acceptable.

Checks, no finding:
- **Genuinely upstream.** The test calls the real `SearchEngine.scheduleSyncTables/syncTables/search`, `ItemChange`, `ItemChangeUtils` and `Note.save`.
  The spies wrap and call the originals (`origSyncTables`, `originalWait`, `origSelect`, `origDelete`). The only reproduced upstream
  behaviour is the `BaseModel.dispatch` mirror (4 action types, per root.tsx:163-166), and it is documented in the code. No upstream source is copied
  and no upstream file header is present.
- **Loud at a version bump.** If upstream re-arms after the delete, I01 fails (`timerCount` 1, `runs.length` 2, `found` false). If it
  reorders reads and deletes, `assertRunShape` (I05 and every run) fails. If the lib version changes, I06 fails first.
- **Masking.** The fake timers leave `setImmediate`, `nextTick` and `queueMicrotask` real, and the timers shim is rebound, so the engine's 10 s timer is
  counted at `shim.setTimeout` and not faked away. `drive` has a hard cap (200 000) that throws with a message. The `nanoid` mock throws if
  called, and only `customAlphabet` and `nanoid` are mocked, which the search path does not use. Controls I02 and I03 prove that the harness can
  produce "found" and a re-arm. The mock cannot hide a failure.
- **Redaction.** The timeline stores whitelisted parsed fields only (kinds, times, counts, the target id, a fixed `W`/`W+x` label), then
  runs `redactText` with the stack secrets. The word never enters a marker. The tally prints counts and durations. The three
  committed fixture logs contain only SearchEngine/Decryption/Synchronizer performance lines. A grep for token, password and the
  `zqx` word prefix found nothing.
- **Recorder cannot change the verdict.** The `try/finally` records only. `writeSearchTimeline` catches everything and turns errors into an
  annotation, and `passed` is set only after step 7. If an early step fails, `id` is `''` and the classifier returns `undetermined`.
- No new dependency (`package.json`/`yarn.lock` untouched). No `.only`, no skips, no commented-out assertions, no weakened assertions, no fixed sleeps.
  The only timer calls are the eslint-annotated shim rebinds.

## Process findings

1. **Test-first.** `8e85344` (RED harness) precedes `5bb564d` (GREEN). The AC36 test is the first commit of the code, and it
   is itself the characterisation. No implementation exists to precede it. Satisfied.
2. **Ownership.** All 10 commits carry `Agent: qa-specialist` (or `architect` for the backlog). None touches `packages/**`, `deploy/**`,
   `upstream/**` or `patches/**`. The `tests/e2e/support/pages/joplinWebApp.ts` change is in QA-owned `tests/**`.
3. **minor** Worklog: SEARCH-1 has no `docs/worklog/` entry. That is expected for a QA-only investigation, whose record is the test plan
   (`c2a80db`, `ced13ec`). No action, noted so the absence is deliberate.
4. **Planner fix `1523587`** (the explicit 60 s Jest limit) is justified in a comment with the measured 3.2 s / 5.07 s, and it is not a weakening.
5. Commit hygiene: small, imperative, Conventional Commits, trailers present.

## Verification

- `corepack yarn lint` (eslint --max-warnings 0 + 3 tsc projects): clean, no output.
- `corepack yarn jest tests/integration/search-1 tests/unit/harness`: 57 suites passed, 586 tests passed (18 s).
- Not run: e2e (out of scope here; the recorder was reviewed by reading), `ci.yml` (read, not executed).
- `git log main..HEAD` trailers and paths checked as above.
