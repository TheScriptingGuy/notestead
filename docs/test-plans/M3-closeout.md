# M3 close-out: acceptance matrix and milestone-review data (DRAFT)

QA specialist, 2026-12-23. Written on `feat/M3-S9-egress-confinement` at `9f2007d`: every M3 story through S8 is merged to `main` (`3b37698`), and S9 is lead-approved (`docs/reviews/M3-S9-r1.md`) but not merged. This is docs-only; no test run was made for it. **Draft:** S9's x64 cell is pending (CI on `aef3bb8` is running), and the tie audit of §3 is not done yet (§4, item 1).

## 0. Summary
- **Product:** every M3 acceptance criterion (M3-AC1 to M3-AC25) passes on arm64.
- **x64:** every criterion except M3-AC10 passes on x64, in one CI run on `3694571`, a head that contains every M3 story through S8: ci `51307135817` and e2e `51307135783`.
  - The M3 Jest suites (unit and integration) pass on both runners: 175 suites, 1504 tests each.
  - Every M3 contract suite passes on both runners: 40 suites, 191 tests each.
  - Gated Chromium E2E: 92/92 at attempt 1 on both.
- **M3-AC10 (S9):** PASS on the Pi at `aef3bb8`. x64 is pending CI.
- **Gaps in the record** (§2.1): M3-S2 and M3-S3 signed off with an x64 condition on their final heads, and those rows were never written into their plans. The `3694571` run above meets both conditions, and this matrix records it.
- **Ties:** in the `3694571` run, no gated Chromium test needed a retry on either runner, so it has no L20, L25 or L26 occurrence. The e2e runs since `m2-done` (2026-12-16) have **not** been audited per tie, so the counts in §3 are only what was recorded per story.
- **Test ownership:** all 69 commits to `tests/` from `m2-done` to `9f2007d` (merges excluded) carry `Agent: qa-specialist`.

## 1. Sources and method
- **Story plans:**
  - `docs/test-plans/M3-S1.md` … `M3-S9.md` and `M3-F4.md`;
  - `M3-S6.md` holds both S6a and S6b;
  - `FLAKE-1.md` (the L25 list and M2-AC15-02).
- **STATUS:** `docs/backlog/STATUS.md` on `main` at `ae25128`.
- **CI job logs**, read with `gh run view --job <id> --log`:
  - `3694571`: `~/joplin-web-app-work/ci-evidence/s8-3694571-logs/`;
  - `315318e` (S7): `…/s7-315318e-logs/`;
  - each suite's PASS line, and the Jest, contract and Playwright totals, are read from the logs.
- **Artifacts:** e2e `51289111226` (the M2-AC15-02 annotations) and `51291234247`, both in `~/joplin-web-app-work/ci-evidence/<run>/`.
- **"Current evidence"** is the `3694571` run. Every M3 test file except `tests/contract/m3-s9/` was in it, and each passed on both runners: the job logs list all 55 M3 unit and integration files and all 17 M3 contract files as PASS.

## 2. Acceptance matrix
Columns:
- **Tests:** the files; the test IDs are in each plan's "Acceptance criteria → tests" section (S8 and S9: "Rows").
- **arm64:** the Pi sign-off.
- **Story CI:** the run on the story's head.
- **Current:** ci `51307135817` and e2e `51307135783` on `3694571`, x64 and arm64.
- **Recorded:** whether the x64 row is written in the story's own plan.

| Criterion | Story | Tests (layer) | arm64 | Story CI (x64 + arm64) | Current | Recorded? |
|---|---|---|---|---|---|---|
| M3-AC1 state machine | S1 | `unit/m3-s1/supervisor-lifecycle` (unit) | PASS (Pi `3020b89`) | e2e 49843179065, ci on `e1faa47`; F1 test fix after 49859218560 | PASS | yes, `M3-S1.md` §Results |
| M3-AC2 SIGTERM, no zombie | S1 | `integration/m3-s1/*`, `contract/m3-s1/shutdown` | PASS | as above | PASS | yes |
| M3-AC3 cycle order | S2 | `unit/m3-s2/cycle-order`, `config-and-check`; `contract/m3-s2/cycle-real-cli`, `cycles-container` | PASS (Pi `02e4ee0`) | e2e on `0794e10`, ci on `9957b37` (not the final head) | PASS | **no** for the final head (**G1**) |
| M3-AC4 queueing, 503 `Retry-After` | S2 | `unit/m3-s2/queue`, `triggers`, `rate-limited`; contract as above | PASS | as above | PASS | **no** (**G1**) |
| M3-AC19 `/healthz` during cycles | S2 | `unit/m3-s2/healthz`; contract `cycles-container` | PASS | as above | PASS | **no** (**G1**) |
| M3-AC20 serve-back (A8) | S2 | `unit/m3-s2/serve-only`; `integration/m3-s2/serve-back`, `probe-log-and-429` | PASS | as above | PASS | **no** (**G1**) |
| M3-AC5 decrypted after one cycle | S3 | `unit/m3-s3/resource-hold`; `contract/m3-s3/e2ee-decrypt` | PASS (Pi `2080173`) | e2e 50426863539, ci 50426863554 on `5ee82e1` (contract and E2E on the final product code; Jest before the D1–D3 test fixes) | PASS | **partly** (**G2**) |
| M3-AC6 search freshness | S3 | `unit/m3-s3/search-ready`, `search-probe`; `contract/m3-s3/search-freshness` | PASS | as above | PASS | **partly** (**G2**) |
| M3-AC21 no-E2EE accounts, E2EE errors | S3 | `unit/m3-s3/e2ee-classify`; `contract/m3-s3/e2ee-config` | PASS | as above | PASS | **partly** (**G2**) |
| M3-AC7 secrets via stdin | S4 | `unit/m3-s4/token-secrets`; `contract/m3-s4/secrets-container` | PASS | ci 50498295871, e2e 50498295859 on `a1a77e6` | PASS | yes, `M3-S4.md` §Results |
| M3-AC8 fresh token per start | S4 | `contract/m3-s4/token-rotation`; `integration/m3-s4/relay-and-clipper` | PASS | as above | PASS | yes |
| M3-AC18 `sync-auth` | S4 | `unit/m3-s4/sync-auth`, `session-probe-shape`; `integration/m3-s4/sync-auth`; `contract/m3-s4/sync-auth` | PASS | as above (the arm64 failure there was F4, fixed in M3-F4) | PASS | yes |
| F4-AC1–AC4 (the port fix) | F4 | `unit/m3-f4/port-check`; `contract/m3-f4/port-squat` | PASS | e2e 50537473329 | PASS | yes, `M3-F4.md` §CI |
| M3-AC9 `/healthz`, `/status` | S5 | `unit/m3-s5/*`; `integration/m3-s5/status-markers`, `pin-refusal`; `contract/m3-s5/status-container` | PASS | ci 50755855733, e2e 50755855667 on `0f7b484` (an arm64 M3-S4 test race, fixed test-side) | PASS | yes, `M3-S5.md` §Results |
| M3-AC22 degraded `reason` | S5 | `unit/m3-s5/reason*`, `e2ee-log`; `integration/m3-s5/reason` | PASS | as above | PASS | yes |
| M3-AC11 gateway routing | S6a | `unit/m3-s6/gateway-*`; `contract/m3-s6/gateway-container` | PASS | ci 51045235701, e2e 51045235639 on `73fa489` | PASS | yes, `M3-S6.md` §CI on `73fa489` |
| M3-AC13 no token in access logs | S6a | `unit/m3-s6/access-log`; contract as above | PASS | as above | PASS | yes |
| M3-AC12 `file:` guard | S6b | `unit/m3-s6b/file-guard`, `file-guard-upstream`; contract as above | PASS | as above | PASS | yes |
| M3-AC17 re-escaping | S6b | `unit/m3-s6b/escape`, `gateway-bodies`, `gateway-buffering`; contract as above | PASS | as above | PASS | yes |
| M3-AC23 LAN only | S6c | `contract/m3-s6c/lan-only` | PASS (Pi `6477b89`) | ci 51111317121, e2e 51111317128 on `6477b89` | PASS | yes, `M3-S6c.md` §CI |
| M3-AC24 in-flight body budget | S6d | `unit/m3-s6d/budget`, `budget-never-releases` | PASS (Pi `5060e71`) | ci 51149955034, e2e 51149954918 on `5060e71` (the x64 E2E failure was M2-AC15-02, outside S6d; §3) | PASS | yes (`eeadb9b`) |
| M3-AC25 CLI temp files on the volume | S6d | `integration/m3-s6d/cli-tmp`; `contract/m3-s6d/cli-tmp` | PASS | as above | PASS | yes |
| M3-AC14 profile snapshots | S7 | `integration/m3-s7/snapshots`; `contract/m3-s7/snapshot-image` | PASS (Pi `315318e`) | ci 51291234436, e2e 51291234247 on `315318e` | PASS | yes (`cabf7df`, this branch) |
| M3-AC15 conflicts (A19 wording) | S8 | `contract/m3-s8/conflicts` | PASS (Pi `3694571`; mutation run `ae076d2`) | ci 51307135817, e2e 51307135783 on `3694571` | PASS | yes (`26ebe2f`, this branch) |
| M3-AC16 settings integrity, NEG | S8 | `contract/m3-s8/settings-integrity` | PASS | as above | PASS | yes (`26ebe2f`) |
| M3-AC10 egress confinement (A20 wording) | S9 | `contract/m3-s9/egress` | PASS (Pi `aef3bb8`, 6/6, 418 s) | **PENDING**: CI on `aef3bb8` running | not in `3694571` | **PENDING** |

### 2.1 Gaps found (with owners)
- **G1 (QA): M3-S2's final head.** `M3-S2.md` signs off "conditional on CI x64 and arm64 passing on `02e4ee0`". That row was never written. The suites are unchanged in substance since then and pass on both runners at `3694571` (Current column). **Proposed:** a one-paragraph addendum in `M3-S2.md` that points to this run.
- **G2 (QA): M3-S3's Jest layer on x64.** `M3-S3.md` asks for "one CI run on the pushed `6ff91d4` or later" for the Jest layer. `3694571` is later and is green on both runners (175/175 suites). **Proposed:** the same kind of addendum in `M3-S3.md`.
- **G3 (orchestrator, then QA): S9's x64 rows.** CI on `aef3bb8` is running. QA records the rows in `M3-S9.md` and here.

## 3. Milestone-review data for the standing ties
**Not audited yet** (§4, item 1). The e2e runs since `m2-done` have not been swept per tie the way M2's close-out did (§1 there: every run, `parse.py`/`l20.py`). What follows is only what the story plans recorded.

| Tie / item | Recorded since `m2-done` | Source |
|---|---|---|
| **L20** (web SQLite) | 1 recorded: the retry of 50810881928 (arm64, the S6 branch) failed on L20 only. No run is recorded with three on one runner, so no HARD STOP is recorded. | `FLAKE-1.md` L25 list, row 7 |
| **L25** (first visit not cached; M2-AC15-01) | Occurrence 7: 50810881928, `ubuntu-26.04-arm`, `first-visit-claim`, attempt 1 only. No HARD STOP. The total is 7 (arm64 6, x64 1), but runs between 2026-12-16 and 2026-12-21 are not audited. | `FLAKE-1.md` |
| **M2-AC15-02** (outside the tie; diagnostic added by the user's decision of 2026-12-23) | 51149954918 x64: failed **both** attempts, L25-shaped, not classifiable (before the diagnostic). Since the diagnostic, e2e 51289111226: attempt 1 on both runners, `worker-served (documents N N W; …)`. Classified M2-AC15-02 cache-fill failures: 0. | `FLAKE-1.md` (`eeadb9b`, `f5cd4c1`) |
| **L26** (web search) | none recorded | — |
| **FLAKE-1 reopen** (user decision 2026-12-16) | open: classify the three x64 M2-AC16-03 runs, FU-F1-4/5/6. Artifacts expire **2027-01-08 to 2027-01-13**. | `FLAKE-1.md` §"FLAKE-1 reopened" |
| **Firefox smoke** (M2-AC18, not gating) | `3694571`: x64 1 failed (M2-AC18-01); arm64 1 failed and 1 flaky (M2-AC18-02) | e2e 51307135783 job logs |
| **QA flake queue** | M2-AC28-C02-PROMISOR (x64, 50371647700), NET01-OPFS-WALK (arm64), M2-AC20-E03, H-COI-02 | STATUS on `main` |

## 4. Open follow-ups (each with an owner)
1. **QA: tie audit before `m3-done`.** Sweep every e2e run from 2026-12-16 to the M3 merge head, both runners, as M2's §1 did. Count L20, L25, L26, M2-AC15-02 and the FLAKE-1 trigger; fill §3; give the rates against the review lines.
2. **QA: G1 and G2,** the addenda in `M3-S2.md` and `M3-S3.md`.
3. **Orchestrator, then QA: G3,** S9's x64 rows once CI on `aef3bb8` finishes, and the first `main` run after the S9 merge.
4. **QA, in M5-S4: M5-AC8's re-run** of `ac10-c1` to `c4` and `c6` against `deploy/compose.yaml` (ADR-0003 A20 §3). It needs a way to start that file's `headless` on the test stack. Lead S9 r1 M1: keep `c1` paired with `c2` and `c6`.
5. **QA, by 2027-01-08: FLAKE-1's artifacts** (49009638682 arm64 is not collected yet; FU-F1-6).
6. **Pin bumps (QA, per bump):**
   - the A16 `fg10` oracle procedure (`M3-S6.md`);
   - the O-S6c-1 `git grep`;
   - the A19 re-check of `BaseItem.itemsThatNeedSync` (`M3-S8.md`);
   - the A20 markup-language extraction (`M3-S9.md`, Q-S9-1).
7. **Architect, carried from M3-S3:** a note on M3-AC20 pointing to the A9 §4 exception (`M3-S3.md` §Sign-off). Check it is done.
8. **SE / CI, carried from M3-S3:** the arm64 runner's 300 s upstream fetch timeout (`M3-S3.md` §Sign-off). Together with M2-AC28-C02-PROMISOR, the same theme: fetching the upstream cache in CI.

## Disputes
(none)
