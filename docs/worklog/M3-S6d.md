# Worklog M3-S6d: gateway in-flight budget and the CLI's temp directory (M3-AC24, M3-AC25; ADR-0003 A15 §4, A18)

Branch `feat/M3-S6d-gateway-budgets` (worktree `~/joplin-web-app-work/worktrees/M3-S6d`), started at `f46ff5a` (QA RED). Engineer: senior-engineer.

## Approach
- **`gatewayBudget.ts`**: `createInFlightBudget(limit)` returns `{ tryReserve, release, inFlight }`; 0 bytes always fit, a refused reservation counts nothing.
- **`gateway.ts`**: `gatewayInFlightBudgetBytes` = 160 MiB is exported; `createGateway` makes one budget per call. After authentication, the route and the `Content-Length` cap check, and before the body is read, the request reserves: 0 without a body, else the `Content-Length` (the cap when chunked) times 4 for a re-escaped JSON `POST`/`PUT` and times 1 otherwise. If it does not fit: `503`, `Retry-After: 5`, `Connection: close`, the A15 JSON body, no read, no forward, no arming; the access line comes from the existing `close` handler. Release happens once, when `res` has closed **and** the handling chain has settled (`readBody(...).then(...).catch(internalError).finally(...)`; `queue` now returns the `withApi` promise), which is A18 §4's rule: a queued request whose client left keeps its reservation until its queue entry settles.
- **`cliTmp.ts`** + `supervisor.ts`: `prepareCliTmpDir` `lstat`s the path (never follows): absent means `mkdir` 0700; a real directory is `chmod`ed to 0700; anything else (file, symlink even to a directory) logs `cannot create the CLI temp directory <path> (not a directory)` and the supervisor exits 73 before any CLI child; other failures log the error code. `emptyCliTmpDir` removes each entry with `rmSync(recursive, force)` (a symlink is unlinked, nothing is followed); a failure logs the code and the number left, never names. `CliRunner` gets `env: { ...options.env, TMPDIR: cliTmpDir }` (its allow-list already passes `TMPDIR`); the supervisor's own environment is untouched. `SupervisorOptions.cliTmpDir` defaults to `cli-tmp` next to the profile directory, i.e. `/data/cli-tmp` in the image, the plan's default; deriving it keeps the earlier unit tests, which pass a temporary `profileDir`, from touching `/data`. The image needs no change: `/data` is the user's 0700 volume.
- **When it is emptied**: at the supervisor's start, and by `StopTheWorldStrategy.beforeCli`, called in `runCli` whenever no server runs (so before the cycle's first child, after the old server stopped) and right before `server start`. The second call was needed: the real CLI's `sync` leaves a `synclock_<md5>` file in its temp directory, so `/data/cli-tmp` was not empty at ready (first contract run, `ac25-c1`).
- **README** (`packages/headless/README.md`): the budget and the temp directory.
- **Own tests**: `supervisor.test.ts` expects `TMPDIR` among the child's environment names now.

## Commands and outcomes
Logs in `test-results/verify/m3-s6d-se/` (first round) and `m3-s6d-se2/` (after the fix), gitignored.
| Command | Result |
|---|---|
| `corepack yarn jest tests/unit/m3-s6d tests/unit/m3-s6/ tests/unit/m3-s6b` (after the budget) | 84 of 84 |
| `corepack yarn jest tests/unit/m3-s6d tests/integration/m3-s6d packages/headless` (after the temp directory) | first run 1 failure: `supervisor.test.ts` env names (`TMPDIR` now there); fixed, then green |
| round 1: lint / `corepack yarn test` | exit 0 / 174 of 174 suites, 1490 of 1490 |
| round 1: `test:contract tests/contract/m3-s6d` | FAIL: `ac25-c1` `entriesAtReady` held `synclock_...` (the real `sync` leaves it) |
| fix: `beforeCli` also before `server start`; `jest tests/unit/m3-s6d tests/integration/m3-s6d tests/unit/m3-s2 packages/headless` | 155 of 155 |
| round 2: `corepack yarn lint` | exit 0 |
| round 2: `corepack yarn test` | exit 0 (full Jest, incl. `tests/unit/m3-s6d`, `tests/integration/m3-s6d`) |
| round 2: `test:contract --verbose tests/contract/m3-s6d` | exit 0 (`ac25-c1`) |
| round 2: `test:contract --verbose tests/contract/m3-s6/` | exit 0 (the M3-S6 gateway file, S6a-S6c) |

## ADR deviations
None. No disputes. The one interpretation: `cliTmpDir`'s default is derived from `profileDir` (same `/data/cli-tmp` in the image).

## Follow-ups
- L33 (the guard's CPU cost) is accepted by A18 §1; no change here.
