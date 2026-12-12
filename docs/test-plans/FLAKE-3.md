# FLAKE-3: M2-AC14-E01 step 5 read the server copy before the shared copy arrived

**Story type:** test fix (QA owns all of it; no production change). Branch `test/FLAKE-3-ac14-shared` from `main` `c22ee93`.

## The flake
- Run 48091168714 (`main` `5558e5e`, 2026-12-08), job `test (ubuntu-26.04)`, x64 Chromium. M2-AC14-E01 attempt 1 failed at step 5, `tests/e2e/m2-s8/publish.spec.ts:87`: `expect(after.isShared).toBe('1')`, received `'0'`. The retry passed (`1 flaky`). arm64 Chromium in the same run: 75/75 at attempt 1.
- Evidence: `~/joplin-web-app-work/ci-evidence/48091168714/x64/test-results/e2e/output/m2-s8-publish-M2-S8-publis-97098-the-server-renders-the-note-chromium/` (`server.log`, `browser-console-m2s8.log`, `trace-m2s8.zip`, `error-context.md`). The job log is from `gh run view 48091168714 --log`, lines 3374 to 3427.
- **History:** this is the only occurrence. Across the saved `main` e2e evidence since the M2-S8 merge (runs 47704875993 to 48861242551, both runners), the only `m2-s8-publish` failure directory is this run's. The M2-S8 Pi runs passed 2 of 2, and STATUS.md records no other failure. It is occurrence 1, so the "flaky twice in a week" rule has not triggered. The root cause is fixed anyway, because the evidence shows it.

## Classification: a test race (the test read the server once, too early)
It is not a product defect, because Notestead has no code on this path. It is not an L20, L22, L25 or L26 occurrence:
- No `sqlite3_step() rc=`, `Could not save` or `openDatabase` line appears in the test's browser console (L20).
- There is no `lookup server` line.
- Not M2-AC15 (L25), not M2-AC6 (L26).

Timeline from the attempt's own logs (server times in UTC; the browser logs both UTC and local +1 h):

| UTC | Source | Event |
|---|---|---|
| 16:35:31.8 to 16:35:32.1 | browser | the DecryptionWorker decrypts the account's items; note A (`784d75d2…`) is opened |
| 16:35:33.062 | browser | a scheduled sync starts (not the dialog's: the two `Refreshed shares` lines inside it, at .172 and .318, still list 0 shares) |
| 16:35:33 | server.log:308 | `POST /api/shares` (the dialog's `ShareService.shareNote`), after those two share refreshes |
| 16:35:33.494 | browser | that running sync: `updateRemote: local has changes: Note … 784d75d2…` |
| 16:35:33 | server.log:312 | `PUT …/784d75d2….md:/content`, **2.7 kB**, the size of the encrypted copy |
| 16:35:33.589 | browser | that sync ends; the dialog was in `waitForSyncToFinish`, which polls every 1 s |
| 16:35:34.374 to 16:35:34.707 | browser | the dialog's own sync (`waitForSyncFinishedThenSync` → `scheduleSync(0)`): it uploads one item, a **Revision** (`createRemote: 1`), and does not upload note A |
| 16:35:34.759 | browser | upstream's `Synchronizer`: **"There are more outgoing changes to sync, schedule the sync again"** (`reg.scheduleSync(syncAsYouTypeInterval)`) |
| 16:35:34.769 | browser | the dialog's closing `refreshShares`; the link is now on screen (steps 3 and 4 pass) |
| 16:35:35 | server.log:326-328 | the test, from the runner (`::ffff:10.89.0.2`): step 4 `GET /api/shares` (1 share, correct), then step 5's **single** read of `784d75d2….md`, which still has `is_shared: 0` |
| 16:35:36 | server.log:335 | the rescheduled sync: `PUT …/784d75d2….md:/content`, **748 B**, the size of the plaintext shared copy, with no user action |

**Why.** Upstream's `useOnShareLinkClick` (`packages/lib/components/shared/ShareNoteDialog/useOnShareLinkClick.ts:56-64`) runs these steps:
1. `shareNote`, which does `POST api/shares` and then `Note.save({ is_shared: 1 })`.
2. `await reg.waitForSyncFinishedThenSync()`.
3. It shows the link.

Here a sync was already running when the note was saved as shared. The dialog waited for that sync, then for one more. Upstream's own end-of-sync check logged that the shared change was still outgoing, and it uploaded the change in the next sync about 1.3 s later (`syncAsYouTypeInterval` is 1 s outside Electron, `packages/lib/registry.ts:72-77`).

So the link on screen does not mean the server already has the unencrypted copy. The server converges by itself within seconds. The M2-S8 plan's feasibility note (item 2) assumed the dialog's sync always carries the change. That holds in the usual order (arm64 75/75, the Pi 2/2, every other x64 run) but not when a sync is already running.

**Not established from these logs:** why the dialog's own sync at 16:35:34 uploaded only the revision. The browser log has no per-item upload lines, and this is inside upstream's `Synchronizer`. It does not change the classification. The test waits for upstream's documented end state, and upstream itself reports the pending change and sends it.

**The sizes are an inference.** 2.7 kB (encrypted) against 748 B (plaintext) matches the before and after copies of a seeded note. The decisive facts are the logged ones: the 16:35:35 read saw `is_shared: 0`, the "more outgoing changes" line comes before the link, and the retry passed.

## The fix (test only)
- **`tests/e2e/m2-s8/publish.spec.ts` step 5** now waits for the server's copy with `expect.poll` instead of reading it once:
  - One read must show all four together: `{ status: 200, isShared: '1', encryptionApplied: '0', markerInClear: true }`.
  - The poll reads every 500 ms and gives up after `sharedCopyTimeoutMs` = 60 s. The failure message says what was expected and within how long.
  - The poll logs in once and reuses the session (`serverNote(…, session)`).
  - A `shared-copy` annotation records how long after the link the copy arrived, and at which read, so CI shows the distribution.
- **`tests/e2e/m2-s8/support.ts`:** `serverNote` takes an optional `session`. Without it, it behaves as before.

**Why this does not weaken the assertion:**
- The same three facts are still required: `is_shared` 1, `encryption_applied` 0, and the marker in clear. They must now hold on the same read; before, they were three expects on one read. The marker check is a boolean, so a failure message never prints the note body.
- The 60 s bound is far below upstream's recurrent sync (`sync.interval`, 5 min by default) and far above the observed 1.3 s. So a shared copy that only arrives through the periodic sync, or never arrives, still fails.
- Steps 6 (headless sync, then the Data API shows `is_shared` 1) and 8 (the server renders the note behind the link) run after step 5. They now start from the converged server state they always assumed, and they are unchanged.
- No retry, no sleep and no extra sync is added. The test does not trigger the upload; upstream's own rescheduled sync does.

## Other one-shot server reads in the M2-S8 specs
| Read | Race? | Decision |
|---|---|---|
| E01 step 0, `serverNote` and `serverShares` before publishing | no: the seeded state is complete before the test (`enableE2ee` checks every seeded item) | unchanged |
| E01 step 4, `serverShares` | no: `POST /api/shares` returns before `shareNote` continues, and the link is only shown after it | unchanged |
| E01 step 6, the headless Data API after `syncHeadlessOnce` | it depended on the same race, and is fixed by step 5's wait | unchanged |
| E02 step 3, no share, notes still encrypted, after one web and one headless sync | no: it is an absence check after the syncs complete, and a poll cannot prove an absence | unchanged |
| `tests/contract/m2-s8/published-links.test.ts` | no: it uploads the note itself with `PUT` and creates the share over HTTP; no upstream client is involved | unchanged |

## Acceptance criteria → tests
| Criterion | Test | Layer | Negative control | Data-level assertion |
|---|---|---|---|---|
| M2-AC14 (unchanged) | M2-AC14-E01, step 5 now waits for the server copy | E2E Chromium | M2-AC14-E02 (unchanged); a copy that is never shared fails step 5 at 60 s | the server's `root:/<id>.md:` read: `is_shared` 1, `encryption_applied` 0, marker in clear, on one read |

## Verification still needed (CI, not the Pi)
- Push the branch so the `e2e` workflow runs on both runners. M2-AC14-E01 must pass at attempt 1 on `ubuntu-26.04` and `ubuntu-26.04-arm`, with its `shared-copy` annotation recorded per runner.
- Local checks done on 2026-12-12: `eslint --max-warnings 0` on both files and `tsc -p tsconfig.json`, both clean. No E2E run on the Pi (its heavy slot belongs to another story).

## Out of scope
- **Upstream UX, for the architect.** A user who follows the link in the ~1 s window may reach the server before the shared copy does. This was not observed in any run (step 8 runs later). It is upstream behaviour; if it matters, it becomes an upstream issue, not a Notestead change.

## Disputes
