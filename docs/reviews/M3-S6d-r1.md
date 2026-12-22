# Review M3-S6d r1: gateway in-flight budget and the CLI's temp directory (M3-AC24, M3-AC25)

Verdict: APPROVE

Reviewed `7ce7f84..5060e71` in the worktree. The budget is reserved before any body is read and released exactly once under A18 §4's rule. The CLI temp directory is a real `0700` directory that is never followed. It is emptied only while no CLI process runs, and it logs no names. I found no blocker or major. One call you asked for (the release floor) and one interpretation (the `cliTmpDir` default) are judged below, and both are nits.

## Code findings

### M3-AC24, the budget (`gatewayBudget.ts`, `gateway.ts`)
- **Reservation timing and size.**
  - The reservation is fixed after the 403, 404 and 413-by-`Content-Length` checks and before `readBody`.
  - It is `Content-Length`, or the cap for a chunked body. Because Node enforces `Content-Length` and `readBody` enforces the cap, a client cannot send more than it reserved.
  - It is 0 without a body, 4x for a re-escaped JSON `POST`/`PUT`, and 1x for anything else. That matches the escape condition in the same file.
  - A single request at either cap always fits (4 x 10 MiB = 40 MiB, 100 MiB, both under 160 MiB).
- **Refusal.** The answer is a 503 with `Retry-After: 5`, a fixed body and `Connection: close`, before any body is read. Nothing is forwarded and no write debounce is armed. A refused request reserved nothing, because `tryReserve` counts only on success.
- **Release.** `maybeRelease` fires once, when `res` has closed and the gateway's own handling (read, guard, queue and forward) has settled. The `released` flag prevents a double release. All exits run through `.finally`: 413, the guard's 400, a client that left, `internalError`, and a queued call whose client left (it keeps its reservation until the queue entry settles, as A18 §4 rules). A response that closes before the reservation is registered is handled by the `res.closed` check.
- **Floor at 0 (your call): accept, as a nit.** `Math.max(0, reserved - bytes)` cannot make the budget unsafe. A double release would under-count whether or not it is floored, so the floor only hides it. Today the once-only flag prevents it, and `budget-never-releases.test.ts` covers the refusal and abandonment paths. Optional hardening: have `release` log through the supervisor logger when `bytes > reserved`, so an accounting bug shows itself. No change is required.
- **Observation (not a defect).** A slow client holds its reservation for up to the 300 s request timeout. That is the cost of any budget, and the endpoint is authenticated and LAN only.

### M3-AC25, the CLI temp directory (`cliTmp.ts`, `supervisor.ts`, `stopTheWorldStrategy.ts`)
- **Real directory, never followed.** `prepareCliTmpDir` uses `lstat`. A file or a symlink (even to a directory) gets the one log line `cannot create the CLI temp directory <path> (not a directory)` and exit 73 before any CLI child starts. A missing path is created at `0700`, and an existing real directory is `chmod`ed to `0700`. This is A18 §2.
- **Emptying.** `rmSync(..., { recursive: true, force: true })` per entry unlinks symlinks and does not follow links inside subdirectories. A failure logs the error code and the number left, never an entry name.
- **When it runs.** `beforeCli` runs at startup, in `runCli` only when `!this.server_`, and right before `server start`. The server start needs it because the real CLI's `sync` leaves its lock file in the temp directory (the SE's `5ef9a33` fix, found by the real-CLI run).
  - The directory is therefore never emptied while a server could be writing an upload.
  - If the server reference were stale after an unexpected exit, the effect is a skipped emptying, which is a bounded leak and not a deletion race.
- **Environment.** `TMPDIR` goes only to CLI children, through `CliRunner`'s env. The supervisor's own `TMPDIR` is unchanged, as A18 §2 says. The `supervisor.test.ts` expectation `['PATH','TMPDIR']` is the SE's own file and is right.
- **Default (your point): accept.** A18 §5 names `/data/cli-tmp` as the default. The SE derives it as `join(dirname(profileDir), 'cli-tmp')`, and `profileDir` defaults to `/data/profile`, so the shipped value is identical. The only difference is that tests which override `profileDir` get a sibling directory. This follows `profileDir` and adds no setting, so it matches A15's "no new setting". The worklog records it as an interpretation, which is honest. It is a nit and no change is required. `ac25-c1` checks the default in the image.
- **Residual.** Plaintext upload temp files now sit on the data volume between cycles at `0700`. A15 §4 accepts this, and the volume already holds plaintext.

### Nits
- **N1.** The `Math.max` observation above: optional logging when `release` over-releases.
- **N2.** The mis-indented comment inside the `queue` `catch` that I noted in S6b is gone, because `internalError` is now used.

### QA's unrelated change: `tests/contract/m1-s6/ac34-entrypoint.test.ts` (`db68e8e`)
The wait predicate changes from "not running, created or configured" to a set of transient states that adds `stopping`, `stopped` and `initialized`. The assertion that follows is untouched: `status === 'exited'` and `exitCode === 64`. The change only waits out podman's transient state, so it cannot turn a wrong exit code into a pass, and `waitFor` still times out at 60 s. It weakens nothing.

## Process findings
- **P1 (pass).** Test-first order. QA RED (`c2703c5`, `f46ff5a`) and the architect's A18 (`c8a1db9`, merged `39d5f2b`) precede the SE's `6d852f9`, `9219502`, `5ef9a33`, `c5b28bc` and `1d73929`.
- **P2 (pass).** The SE touched no `tests/**` and no ADR. The `tests/` and `docs/adr` commits in range are QA's and the architect's only. The SE's `supervisor.test.ts` edit is in `packages/**`, which the SE owns.
- **P3 (pass).** The worklog reports the interpretation (the default derivation) and the fix found by the real-CLI run, `5ef9a33`. It claims no ADR deviation and no dispute, and none exists.
- **P4 (pass).** Scope: nothing outside M3-AC24 and M3-AC25 is built.
- **P5 (pending).** CI on `5060e71` was running when I wrote this. The orchestrator will confirm it before the merge.

## Verification
- `corepack yarn jest tests/unit/m3-s6d tests/unit/m3-s6 tests/unit/m3-s6b tests/integration/m3-s6d packages/headless`: 29 suites, 183 of 183 passed.
- I read the full diff `7ce7f84..5060e71` for `packages/headless/src`, `ac34-entrypoint.test.ts`, and A18 §2 to §5.
- I ran no contract, E2E or build, per the brief. QA reports arm64 PASS for both criteria.
