# Test plan M3-S6d: upload memory bounds (M3-AC24, M3-AC25)

**Story:** `docs/backlog/M3.md` § M3-S6d. **Decisions:** ADR-0003 A15 §4 (the budget, (b); the CLI's `TMPDIR`, (a)), A14 §6–§9 (caps, the order of checks, arming, access lines), ADR-0006 (the hardened image: `/tmp` a tmpfs, a volume at `/data`), ADR-0008 (the `0700` data volume).

**Branch:** `feat/M3-S6d-gateway-budgets` (from `7ce7f84`, M3-S6c's head). **VERIFY filter:** `-t 'ac24|ac25'`, with `corepack yarn test` (unit and integration) and `corepack yarn test:contract tests/contract/m3-s6d` (M3-AC25's contract row).

## Criterion → tests

### M3-AC24: the gateway keeps request bodies in flight under a budget *(unit)*
All rows are in `tests/unit/m3-s6d/budget.test.ts`, except `ac24-09`, which is in `tests/unit/m3-s6d/budget-never-releases.test.ts` because it needs its own module mock.

**Fixtures:**
- The M3-S6 unit harness (`tests/unit/m3-s6/support.ts`): the real supervisor under fake timers, the gateway as it is wired in, the scripted FakeCli, and a real HTTP stub of the CLI's Data API that records what is forwarded.
- `tests/unit/m3-s6d/support.ts`:
  - `openRequest`/`open` send the headers at once (`Content-Length` or chunked) and write the body only when the test says so, or never. A request with a reservation that sends no body holds that reservation, so the budget is filled without moving body bytes.
  - `serverSide` takes the supervisor's own request and response from the health server's `'request'` event. The health server hands `/api/*` to the gateway synchronously, so when this listener runs the gateway has made its synchronous decision: `res.headersSent` true means "refused at once", before any of the body was read.
  - `fill(total)` opens holders adding up to exactly `total` reserved bytes: multipart `POST /api/resources` with a `Content-Length` and no body, at most 100 MiB each.
  - `expectInFlightZero` checks that nothing is in flight. Holders adding up to the whole budget are all accepted, so nothing was left reserved. A 1-byte upload next to them is refused, so nothing was released twice.

| AC part | Test ID | What | Negative control | Data-level assertion |
|---|---|---|---|---|
| `gatewayInFlightBudgetBytes` = 167 772 160 is exported | `ac24-01` | the export's value | n/a | n/a |
| Two concurrent 100 MiB multipart `POST /resources`: the second gets the 503, with 0 of its bytes read. **Control:** the same upload after the first has finished gets 200 | `ac24-02` | The first holds 100 MiB. The second is answered at once, before any of its body has been written, with exactly: `503`, `Retry-After: 5`, `Connection: close`, `application/json`, `{"error":"The gateway is busy with other large requests; retry in 5 s"}`. It gets one `gateway POST /api/resources 503 … ms` access line. No cycle starts in the next 60 s (`WRITE_DEBOUNCE=10`): it arms nothing | The first then completes with 200, and its forwarded write starts one cycle within 15 s, so the arming probe can see arming. After that cycle the same 100 MiB upload gets 200 | The stub never received the second's marker. It received the first's and the control's 104 857 600 bytes |
| Four concurrent 10 MiB JSON `PUT`s pass, a fifth gets the 503 | `ac24-03` | Four `PUT /notes/:id` holders of 10 MiB (4 × 40 MiB = the whole budget) are accepted. A fifth 10 MiB `PUT` and a 1-byte `PUT` (4 bytes reserved) get the exact 503 at once | The four then complete with 200 | The stub received each of the four bodies byte for byte, and neither refused marker |
| A `GET` passes while the budget is full | `ac24-04` | With holders of the whole budget, and a 1-byte upload confirmed refused, the requests without a body pass: `GET`, `DELETE` without a body, `POST` with `Content-Length: 0` | the 1-byte upload's 503 in the same state | each was forwarded once and answered 200 |
| A lone request at either cap always passes | `ac24-05` (**control**, passes before the feature) | With nothing in flight: a multipart 100 MiB upload; a JSON 10 MiB `POST /notes` and `PUT`; a chunked JSON `PUT` (reserves 4 × 10 MiB); a chunked multipart upload (reserves 100 MiB). Each gets 200 | guards against a budget that refuses valid requests | the stub received each body's full length |
| The reservation: 0 without a body; 4 × for a non-multipart `POST`/`PUT`; 1 × for any other body; the cap when chunked | `ac24-06` | Eight rows, each at the exact boundary. With 1 byte less than its reservation left, the request is refused at once. With exactly its reservation left, it is accepted and answered by the route once its body arrives. Rows: JSON `POST /notes` and JSON `PUT` (4 × 1 MiB); multipart `POST /resources` and multipart `PUT /resources/:id` (1 × 1 MiB); JSON `DELETE` with a body (1 × 1 MiB: "any other body"); chunked JSON `PUT` (4 × 10 MiB); chunked multipart `POST /resources` (100 MiB); chunked multipart `POST /notes` (10 MiB, the notes route's cap, 1 × because it is not re-escaped; answered with the guard's 400). The 0 reservation is `ac24-04` | each row's "1 byte short" half is its NEG | the accepted request's answer is the route's (200, or the multipart-notes 400) |
| The reservation is fixed after authentication, the route and the cap check; 403, 404 and a `Content-Length` 413 come before any reservation | `ac24-07` | With the whole budget reserved (a 1-byte upload confirmed refused): a wrong token of the right length gets the 403 body, `POST /api/master_keys` the gateway's 404, and a `Content-Length` over the cap the 413. None of them gets the 503 | the 1-byte 503 | `expectInFlightZero` afterwards: none of them held a reservation |
| Released exactly once, when the exchange ends, including every refusal after the reservation | `ac24-08` | `expectInFlightZero` after boot, then after each of: a 503 for the budget; a chunked 413 (a chunked body over 10 MiB); an abandoned upload (1 MiB of 100 MiB sent, then the client goes); the guard's 400 (`file:`); the multipart `POST /notes` 400; a 502 (the stub resets the connection); a client gone while the CLI holds its request (the stub holds it, the client goes); a 200 | a double release breaks the "1 byte refused" half, and a missed release breaks the "whole budget accepted" half (both checked against a throwaway prototype, below) | the forwarded requests reached the stub (the held one is waited for in the stub) |
| … a cycle's 503 | `ac24-08b` | `CYCLE_QUEUE_TIMEOUT=1` and a 20 s sync: a 1 MiB JSON `PUT` made while the Data API is down gets the A6 §4 syncing 503. Once the API is up, nothing is in flight | the same check before the cycle | n/a |
| **NEG:** a test-only build that never releases refuses the next upload | `ac24-09` | `gatewayBudget.ts` is swapped (a Jest module mock) for one whose `release` does nothing. A 100 MiB upload gets 200, and the same upload next gets the exact 503 | The real build gets 200 for the same sequence (`ac24-02`'s control). The mock records that the gateway created its budget of 167 772 160 through the module and called its `release`, so the NEG can't pass by the gateway not using the module | n/a |
| The seam on its own | `ac24-10` | `createInFlightBudget(limit)`: reserves up to the limit exactly; refuses beyond it without counting the refused bytes; 0 always fits, even when full; `release` gives bytes back. With the real budget, 100 MiB + 40 MiB + the remaining 20 MiB fit, and 1 byte more does not | n/a | n/a |

### M3-AC25: the CLI's temp files live on the data volume and are removed every cycle *(integration)*
The integration rows are in `tests/integration/m3-s6d/cli-tmp.test.ts`. A contract row in `tests/contract/m3-s6d/cli-tmp.test.ts` repeats the AC's own check in the image as built, because only there is `/tmp` a memory-backed tmpfs and `/data/cli-tmp` the default path.

**Fixtures (integration):**
- The real supervisor (`runSupervisor` with its own `CliRunner`) drives real child processes of the fixture CLI (`tests/fixtures/m3-s1/fixture-cli.mjs`), with real timers.
- The fixture's M3-S6d additions:
  - Each child's `pids.jsonl` record holds its `TMPDIR` and the entries that directory had when the child started.
  - Its `server start` keeps upstream's leak. `POST /resources` writes the body to `os.tmpdir()/upload_<random>`, never removes it, and keeps a copy that `GET /resources/:id/file` returns.
- The supervisor's own `TMPDIR` is a directory of the test's own (`sup-tmp`), which stands for the container's tmpfs `/tmp`. Its data directory comes through the seam `cliTmpDir` (§Seams 2).
- `ac25-i0` uses the real pinned CLI (`packages/headless/node_modules/joplin`, a fresh profile, its own port), as M2-AC40's integration test does.

**Fixtures (contract):**
- A throwaway `joplin/server` at the pin.
- `web` with the gateway on.
- One headless container of the image as built: hardened, a fresh volume at `/data`, `WRITE_DEBOUNCE=60`. Its entrypoint is gated so that entries can be planted, as the container's user, before the supervisor starts.

| AC part | Test ID | What | Negative control | Data-level assertion |
|---|---|---|---|---|
| (premise) upstream's CLI never deletes multipart upload temp files | `ac25-i0` (passes before the feature) | The real pinned CLI's `server start`, given `TMPDIR=<dir>`, answers a multipart `POST /resources` of a 3 000 000-byte file with 200 and leaves exactly one file of that size in `<dir>`, with the file's sha256 | **Canary:** if it fails at an unchanged pin, report it. At a pin bump, upstream may have fixed the leak, and the architect amends M3-AC25 first | the resource reads back with the original sha256 |
| `/data/cli-tmp` is created with mode `0700`; every CLI child has `TMPDIR=/data/cli-tmp`; the supervisor's own `TMPDIR` is unchanged | `ac25-i1` | `cliTmpDir` did not exist before the boot. After the boot and two cycles it is a directory with mode `0700`. Every child in `pids.jsonl` had `TMPDIR = cliTmpDir`, and `config`, `sync` and `server start` were all seen. The env object given to the supervisor and `process.env` keep their `TMPDIR` | Before the feature, the children get the supervisor's `TMPDIR` (`sup-tmp`) through the allow-list | n/a |
| | `ac25-c1` (contract, first part) | `/data/cli-tmp` has mode `700` at ready. The running `server start` process has `TMPDIR=/data/cli-tmp` in `/proc/<pid>/environ`, and the supervisor's process does not. Only `TMPDIR` lines are read, inside the container | n/a | n/a |
| Before any CLI process starts while none is running (the supervisor's start), every entry is removed. **Control:** a file planted before the start is gone once `/healthz` reads `ready` | `ac25-i2` | Planted before the start: a file, a dot file, a non-empty subdirectory, and a symlink to a file outside. All are gone once `/healthz` reads `ready`, and the first CLI child saw an empty directory | is the control. The symlink's target outside is untouched: removal unlinks, it never follows (Q-S6d-3) | n/a |
| | `ac25-c1` (contract, control) | Planted in `/data/cli-tmp` (a file, a dot file, a subdirectory) by the container's user while the entrypoint is gated. All are gone at ready | is the control | n/a |
| *(A18 §2)* An existing `/data/cli-tmp` is set to `0700` | `ac25-i4` | A `cliTmpDir` planted with mode `0755` and one entry reads `0700` at ready, is still a real directory, and is empty | the planted mode `755` is checked before the boot | n/a |
| *(A18 §2)* **NEG:** a path that is not a real directory (here a symlink to a directory holding a marker) gives the line `cannot create the CLI temp directory <path> (not a directory)` and exit 73, before any CLI child starts, without following it | `ac25-i5` | `cliTmpDir` is a symlink to a `0755` directory holding a `0644` marker. The supervisor exits 73 (once), logs the line once (in this test the path is the test's own `cliTmpDir`; in the image it is `/data/cli-tmp`), and `pids.jsonl` holds no CLI child. The wait fails fast if a child starts | is the NEG. `ac25-i1` is the control: an absent `cliTmpDir` starts CLI children | the link is still a link; the target holds only the marker, with the same content and mode `644`; the target directory's mode is still `755` |
| … and in each cycle after the server has stopped. **Check:** after a multipart `POST /resources` of a 3 000 000-byte marker file, `/tmp` holds no file of that size and `/data/cli-tmp` holds one (the **NEG**). After the next cycle `/data/cli-tmp` is empty, and the resource still reads back with an equal sha256 | `ac25-i3` | After an upload of a 3 000 000-byte marker: `sup-tmp` holds no file of that size, and `cliTmpDir` holds one with the marker's sha256 while the server runs. After `requestSync('manual')`: `cliTmpDir` is empty, and the cycle's first child started after the old server had ended and saw it empty. Twice (two uploads, two cycles) | **NEG:** the leaked file in `cliTmpDir` is upstream's leak, made visible where we put it. Before the feature it is in `sup-tmp`, the tmpfs stand-in | the resource reads back with the original sha256 |
| | `ac25-c1` (contract) | The AC's check, literally, in the image: the upload goes through `web`'s gateway; `find /tmp -xdev -size 3000000c` finds nothing; `/data/cli-tmp` holds one such file. The cycle comes from the upload's write debounce, and it is waited for on `/healthz` (a later `ready` with a new `lastSync`). Then `/data/cli-tmp` is empty | the NEG as in the AC | `GET /api/resources/:id/file` through the gateway returns the original sha256 |

## Seams for the SE
1. **`packages/headless/src/gatewayBudget.ts`** exports `createInFlightBudget(limitBytes: number)`. It returns `{ tryReserve(bytes: number): boolean; release(bytes: number): void; inFlight(): number }`:
   - `tryReserve(0)` is always true.
   - A refused reservation counts nothing.
   - `gateway.ts` creates its budget through this module (one per `createGateway` call, so each test's boot starts at 0) with `gatewayInFlightBudgetBytes`, and gives each reservation back through `release`, exactly once.

   This is what lets `ac24-09` build the never-releasing variant without any test-only code in production. Any internal shape is fine as long as this module is the one place the gateway reserves and releases.
2. **`SupervisorOptions.cliTmpDir?: string`**, default `/data/cli-tmp`: the directory the supervisor creates (`0700`), empties, and gives the CLI children as `TMPDIR`. The image never sets it, and `ac25-c1` checks the default.

## Not in scope
- **Memory measurements** (RSS under concurrent uploads). A15 §4's sizing is arithmetic, and S3's baseline is a measured number. The budget's behaviour is what M3-AC24 asks for.
- **MCP's `attach_file`.** It inherits M3-AC25 through the CLI's `TMPDIR`, and M4's stories test it.
- **SQLite's temp files** follow `TMPDIR` too (A15 §4 (a)). No row: they are transient and not observable reliably.
- **The guard's cost (lead nit N1, M3-S6b r2).** Neither AC asks for a bound. ADR-0003 A18 §1 accepts it as limitation **L33**, with the AC of a future story kept ready there; see Q-S6d-1.

## Secrets and data
- The gateway token is generated per run (`makeGatewayToken`, `newGatewayToken`).
- Marker files are random bytes generated per run: no note content.
- The integration test's real CLI runs on a fresh temp profile; its output is not kept (the request lines carry its token).
- The contract row reads only `TMPDIR=` lines out of `/proc/<pid>/environ`, inside the container.
- No real server or note is used.

## RED evidence (arm64, the Pi, at `7ce7f84` + these tests)
- **Full Jest** (`corepack yarn test`, 209 s, `test-results/s6d-red-qa/full-jest.log`): 13 failed, 1475 passed, 1488 total. The 13 are exactly the new rows below. 1475 = the 1473 that passed before, plus `ac24-05` and `ac25-i0`, so the fixture CLI's additions break no earlier test.
- **`corepack yarn lint`:** exit 0 (153 s).

| Test | RED result | Reason (the missing feature) |
|---|---|---|
| `ac24-01` | FAIL | `gatewayInFlightBudgetBytes` is `undefined` |
| `ac24-02`, `ac24-03`, `ac24-06` | FAIL | "…was not answered at once; the gateway waited for its body instead of refusing it for the budget" |
| `ac24-04`, `ac24-07` | FAIL | a 1-byte upload with the whole budget reserved was answered 200 by the stub, not the budget's 503 |
| `ac24-08`, `ac24-08b` | FAIL | `expectInFlightZero`: the 1-byte upload next to holders of the whole budget got 200 (`busy: false`) |
| `ac24-09`, `ac24-10` | FAIL | missing seam: `packages/headless/src/gatewayBudget.ts` does not exist |
| `ac24-05` | PASS (control) | lone requests at the caps pass today, and must still pass |
| `ac25-i0` | PASS (premise) | the pinned CLI leaves the 3 000 000-byte upload in its `TMPDIR` (upstream's leak, confirmed at 3.7.1) |
| `ac25-i1` | FAIL | `cliTmpDir` does not exist after the boot and two cycles |
| `ac25-i2` | FAIL | the four planted entries are still there at ready |
| `ac25-i3` | FAIL | `{inSupervisorTmp: 1, inCliTmp: 0}`: the leaked file is in the supervisor's `TMPDIR`, the tmpfs stand-in |
| `ac25-c1` (contract, 342 s, `test-results/s6d-red-qa/contract.log`) | FAIL | `entriesAtReady` is `[".nst-dot", "nst-dir", "upload_nstplanted"]` (the mode was `700`, as planted) |

**The harness can go green (QA's throwaway prototypes, reverted).** Each prototype lived only in the working tree; `git status` showed `packages/` clean afterwards, and no prototype is committed.
- **M3-AC24.** A `gatewayBudget.ts` and a dozen lines in `gateway.ts`: unit 11/11 (`s6d-unit-proto2.log`). Mutants:
  - releasing twice fails 4 rows (`mut1.log`);
  - reserving 1 × for JSON fails `ac24-03` and `ac24-06` (`mut2.log`).
- **M3-AC25.** A `cliTmpDir` in `supervisor.ts`, and a wrapper that empties it before a CLI child starts while none runs:
  - integration 4/4 (`s6d-int-proto.log`);
  - the image built with it, `ac25-c1` 1/1 in 371 s (`contract-proto.log`);
  - a mutant that empties the directory only at the start fails `ac25-i3` with the upload still in `cliTmpDir` (`s6d-int-mut.log`).
- **A18 rows (`ac25-i4`, `ac25-i5`, at `39d5f2b` + these tests; `test-results/s6d-red-qa/a18-red.log`).** Both FAIL:
  - `ac25-i4`: mode `755` and the planted entry still there at ready.
  - `ac25-i5`: "a CLI child started: it did not refuse the symlinked cliTmpDir (exits []; CLI children 1)".

  With a throwaway prototype (an `lstat` check before `mkdir`/`chmod`, reverted), the whole integration file passes 6/6 (`a18-proto.log`).
- **Harness bug found and fixed while doing this:** right after boot the fake clock still reads the instant of the initial sync, so `ac24-02`'s "arms nothing" now counts sync starts instead of filtering them by time.

## Disputes / questions (ruled by ADR-0003 A18, 2026-12-22)
### Q-S6d-1: lead nit N1 (the A16 guard costs about 2.1 s of synchronous work for an adversarial 10 MiB field)
**Not covered, by the AC text.** M3-AC24 bounds memory (bytes in flight). It says nothing about event-loop time, and M3-AC25 is about temp files. So no S6d row asserts a guard-cost bound.

The budget makes the worst case concrete: four concurrent 10 MiB JSON `POST /notes` fit (4 × 40 MiB = 160 MiB). Four adversarial ones block the event loop for roughly 4 × 2.1 s ≈ 8.4 s on the Pi, during which `/healthz` and `/status` can't answer.

A bound would be testable as a unit row with a real clock ("`/healthz` answers within N ms while four adversarial 10 MiB `POST /notes` are in flight"). It would need an architect decision on N and on the remedy (yield between rounds, or a worker), and an AC.

**For the orchestrator:** route this to the architect as a possible follow-up story; QA writes the row once an AC names the bound.

**Ruled (A18 §1):** accepted as limitation **L33**. There is no bound in S6d and no story now. A18 §1 names what would make it a story, and keeps that story's AC ready. QA's not-covered note stands.

### Q-S6d-2: an existing `/data/cli-tmp` with a wider mode
The AC says the supervisor "creates `/data/cli-tmp` with mode `0700`". It does not say whether an existing directory with another mode is set to `0700`, as the supervisor does for the profile directory (`chmodSync`). The rows create it absent (`ac25-i1`) or plant it with `0700` (`ac25-i2`, `ac25-c1`), so they don't depend on the answer.

**QA's reading:** setting it to `0700` would match the profile directory and ADR-0008. A row is added if the architect says so.

**Ruled (A18 §2):** an existing directory is set to `0700`. If the path is not a real directory (a file, or a symlink, even to a directory), the supervisor logs `cannot create the CLI temp directory /data/cli-tmp (not a directory)` and exits 73 before any CLI child starts, never following it. **Done:** `ac25-i4` and `ac25-i5`.

### Q-S6d-3: entries that are symlinks
`ac25-i2` asserts that a symlink planted in the directory is removed and its target outside is untouched. "Every entry is removed" means the entry itself, never what it points to. QA reads this as implied by A15 §4 (a) and ADR-0008; the row stays unless the architect rules otherwise.

**Confirmed (A18 §3).** `ac25-i2` stands.

### Q-S6d-4: "the client has gone and any forward has ended"
`ac24-08` checks that the reservation of a client that left mid-forward is released. It does not check that the release waits for the forward to end, because the gateway destroys the forward when the client goes (`forward`'s `res` `close` handler) and the gap is not observable without a further seam. QA accepts this; no seam is requested.

**Confirmed (A18 §4).** A reservation is released once the exchange with the client is over *and* the gateway's own handling has settled. A request queued during a cycle whose client leaves keeps its reservation until its queue entry settles. No row; `ac24-08` and `ac24-08b` stand. A18 §5 accepts both seams.

## Results (VERIFY M3-S6d, 2026-12-22, arm64 on the Pi)
**Head under test:** `db68e8e`. That is the SE's `6d852f9` (budget), `9219502` (CLI `TMPDIR`), `c5b28bc` (README), `5ef9a33` (fix) and `1d73929` (worklog), plus QA's M1-AC34 flake fix `db68e8e`, which only touches `tests/contract/m1-s6`.

All runs were sequential, one heavy job at a time, with logs in `test-results/s6d-verify-qa/` (gitignored); `summary.txt` lists every command, its exit code and its duration.

| AC | Tests | Result | Command | Duration | Log |
|---|---|---|---|---|---|
| M3-AC24 | `ac24-01` … `ac24-10`, `ac24-08b` (11) | **PASS**, 3 of 3 repeats | `corepack yarn jest tests/unit/m3-s6d tests/integration/m3-s6d` (×3) | 32 s each | `s6d-rows-{1,2,3}.log` |
| M3-AC25 (integration) | `ac25-i0` … `ac25-i5` (6) | **PASS**, 3 of 3 repeats | the same | (same run) | the same |
| M3-AC25 (contract) | `ac25-c1` | **PASS** (the test itself 80 s) | `corepack yarn test:contract tests/contract/m3-s6d` | 415 s | `contract-m3-s6d.log`; container logs in `test-results/contract/m3-s6d/m3s6d/` |

**Regression checks:**

| Layer | Result | Duration | Log |
|---|---|---|---|
| Full Jest (`corepack yarn test`) | 174/174 suites, **1490/1490** | 189 s | `full-jest.log` |
| `corepack yarn lint` | exit 0 | 150 s | `lint.log` |
| Contract M3-S6c (`tests/contract/m3-s6c`, M3-AC23) | 5/5 | 319 s | `contract-m3-s6c.log` |
| Contract M3-S6 (`tests/contract/m3-s6/`, the gateway) | 15/15 | 1305 s | `contract-m3-s6.log` |
| Contract M1-S4 (web) | 29/29 | 120 s | `contract-m1-s4.log` |
| Contract M1-S6 (web and stack; `ac34-entrypoint` with `db68e8e`) | 34/34 | 1207 s | `contract-m1-s6.log` |

No test container or volume was left behind, and no `cli-tmp` directory was left under `/tmp` by the unit or integration runs.

### The SE's deviation: the default of `cliTmpDir`
The SE made the default `cli-tmp` next to the profile directory (`join(dirname(profileDir), 'cli-tmp')`), where the plan said a fixed `/data/cli-tmp`. **QA: acceptable.**
- **In the image they are the same path.** The image sets neither option, so the profile is `/data/profile` and the temp directory `/data/cli-tmp`. `ac25-c1` checks exactly that path in the built image, its mode, its emptying, and the CLI server's `TMPDIR=/data/cli-tmp`.
- **It is consistent with A18 §5**, which accepts the seam "matching `profileDir`" with no environment setting. A derived default introduces no new setting.
- **It is the safer default for tests.** A fixed `/data/cli-tmp` would make every unit or integration boot that passes a temporary `profileDir` and no `cliTmpDir` try `/data` on the host and exit 73.
- The worklog records it under "ADR deviations".
- **For the architect, no action needed:** A15 §4 (a) and M3-AC25 name `/data/cli-tmp` as a path, and that stays true for the shipped image.

### The SE's fix `5ef9a33`: also empty right before `server start`
- **Why it was needed.** The real CLI's `sync` leaves `synclock_<md5>` in its `TMPDIR`. That is why the SE's first `ac25-c1` failed with `entriesAtReady` holding it, which shows the contract row catching something the fixture CLI could not. Emptying after `sync` has ended and before `server start` happens while no CLI process runs, so it is within the AC ("before any CLI process starts while none is running").
- **What the integration rows show.** `ac25-i3` (the cycle's first child saw an empty directory, after the old server ended) and `ac25-i2` (the first child saw it empty) still hold.

### Leak review
All 140 container and build logs this run wrote under `test-results/contract/` were scanned: M3-S6d, M3-S6c, M3-S6, M1-S4 and M1-S6.
- **No token in the logs.**
  - No 64-hex value appears other than podman's image digests and container/image ids (build and compose output).
  - Every `token=` value is `REDACTED` or `[REDACTED]`: 6 hits, 0 values of any other shape.
  - All 175 logged `Authorization` values are `"REDACTED"`.
- **No temp-file names.** No log line names an entry of the temp directory (no `synclock_`, no `upload_<hex>`). No `cannot empty the CLI temp directory` line appears, so emptying never failed. A18 §2 allows only a count and a code in that line, never names.
- **The S6d headless log.** It holds exactly the two gateway access lines of `ac25-c1` (`POST /api/resources 200`, `GET /api/resources/<id>/file 200`), and `web`'s two `/api` access lines carry no query.
- **What the 503s are.** The four `gateway … 503` lines in this run's logs are M3-S6's cycle-queue and search-index 503s (`ac11-cycle-503`, `ac11-search-503`), not budget refusals: no contract row fills the budget.
- **The code.** The budget's 503 body is a constant, and the access line is the existing A14 §9 one; neither carries request content. `cliTmp.ts` logs only the path, a reason (`not a directory` or an error code) and a count.

### Changes to `tests/**` by anyone but QA
None. `git log f46ff5a..db68e8e -- tests/` holds only QA's `db68e8e`.

### Observation O-S6d-1 (for the lead, not a failure)
`gatewayBudget.ts`'s `release` clamps at 0 (`Math.max(0, reserved - bytes)`).
- **The cost.** A gateway that released twice while nothing else is in flight would leave the count at 0 instead of below it, and `ac24-08`'s "1 byte refused next to the whole budget" half would not see it. QA's RED-step mutant (release twice, no clamp) failed 4 rows; with the clamp, only double releases made while other reservations are in flight remain visible.
- **Why it is not a defect now.** The gateway guards its release with a `released` flag (once per reservation, A18 §4), which `ac24-08` exercises through every release path.
- **Up to the lead:** whether the clamp is wanted as defence in depth or should go, so that a future double release stays detectable.

### Disputes
None were raised.

### CI (on `5060e71`, recorded by QA 2026-12-22)
| Workflow | Run | Job | Result |
|---|---|---|---|
| `ci` | 51149955034 | `test (ubuntu-24.04)`, `test (ubuntu-24.04-arm)` | success, both |
| `e2e` | 51149954918 | `bundle (x64 build, ubuntu-24.04)` | success |
| `e2e` | 51149954918 | `test (ubuntu-26.04-arm)` | success: contract 185 of 185, E2E 92 passed |
| `e2e` | 51149954918 | `test (ubuntu-26.04)` | **failure**: contract 185 of 185, E2E 91 passed and 1 failed: `M2-AC15-02 NEG` at both attempts (below) |

**The x64 failure, `tests/e2e/m2-s5/offline.spec.ts:141` `M2-AC15-02 NEG without the worker's cache the offline reload fails`:**
- **Where:** both attempts fail at the step `online: the same load, the cache is filled`. The cache-fill poll (`waitForCacheFilled`) times out after 60 s with `/` missing from Cache Storage `v1`. Every other wanted path is cached, and the worker controlled the page (the earlier poll passed).
- **The evidence** is in `~/joplin-web-app-work/ci-evidence/51149954918/test-results-e2e-ubuntu-26.04/test-results/e2e/output/m2-s5-offline-M2-S5-offlin-39809-…{,-retry1}/` (traces, console, web, server and supervisor logs).
  - In both traces the first `/` document comes from the network, then `COOP/COEP Service Worker registered` and `Reloading page to make use of updated COOP/COEP Service Worker.`
  - The reloaded `/` document is network-served too: a server address, header bytes, and no worker-side fetch for it, while the worker's script fetches have one.
  - That is L25's `N N` shape (ARCHITECTURE §9).
- **Classification:** the L25 shape, **unclassified**, and outside the L25 tie.
  - M2-AC15-02 has no `first-visit` diagnostic (it doesn't record the CDP timeline, so FL1-U02's activation-time part can't be checked).
  - The user did not bring M2-AC15-02 under the tie (2026-12-16; `FLAKE-1.md` "FLAKE-1 reopened").
  - It is the **4th** occurrence of M2-AC15-02's cache-fill signature, and the **first on both attempts**. Recorded in `FLAKE-1.md` §"M2-AC15-02: the same cache-fill signature, outside the tie".
- **Not L20:** `l20-scan.json` has 0 occurrences.
- **Not FLAKE-1's trigger:** M2-AC16-03 passed on both runners.
- **Not caused by M3-S6d.** S6d changes only the headless gateway's budget and the supervisor's CLI `TMPDIR` (`packages/headless/**`). The web bundle, the proxy and the service worker are untouched. The same signature occurred 3 times before S6d existed (46141997311, 47646950299, 49129361057), and arm64 passed in the same run.
- **The L25 HARD STOP**, by its wording (M2-AC15-01 `first-visit-claim` on both attempts on one runner), **is not met**: this is M2-AC15-02, which has no classification. Its reason (a rate much higher than assumed) applies in substance, so QA asks the orchestrator to escalate it as a decision, not to treat it as a pass. No re-run to green.

### QA sign-off (arm64)
- **M3-S6d: YES on arm64.** M3-AC24 and M3-AC25 pass every row at every layer: unit, integration (3 repeats each) and contract. The M3-S6, M3-S6c, M1-S4 and M1-S6 contract suites, full Jest and lint show no regression.
- **x64: NO for the run as a whole; YES for M3-S6d's criteria.** In `ci` 51149955034 and `e2e` 51149954918, every M3-AC24 and M3-AC25 row ran in the contract layer (185 of 185) and passed. The one red row is the M2-AC15-02 occurrence above, which S6d didn't cause. Whether that run is accepted for the merge is the orchestrator's decision under the escalation above.
