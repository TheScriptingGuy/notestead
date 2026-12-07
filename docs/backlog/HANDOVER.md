# Orchestrator handover (2026-12-07)

Read `CLAUDE.md` and `docs/backlog/STATUS.md` first. The standing instructions, models, trailers, approvals, gh CLI and RU-16 rules are unchanged from the previous handover (see git history of this file, `8a50b07`).

## Done this session (all on `main`, pushed)
- FLAKE-1 merged (`127ceb3`), R3 docs (L20 x64, L25, U25). M2-S8 merged (`294d868`), architect follow-ups (`2eee52a`). M2-S10 merged (`40e01f2`, r2 APPROVE).
- **User decisions:** O10 ACCEPTED 2026-12-07 (L25, its tie, U25 draft for the user to file).

## Where the work is
- **Branch `feat/M2-S9-single-tab` (checked out, not merged).**
  - The planner's ruling is in `1454663`: E02 redesigned (D4′, block the note PUT), S5 replaced by S5′, F1 healthcheck filter confirmed.
  - **Next for M2-S9:** QA executor (Sonnet) runs WO-5a to 5d, then WO-6, then stops.
  - The **architect must amend L3 and M2-AC19** (two clicks; an edit typed in the last second before closing is lost; H01 lost 5 of 5). It may also draft the next U number for flushing pending edits on unload. **This blocks the merge.**
  - After that comes the lead review.
- **`main` e2e is RED** (run 47813167089): arm64 M2-AC9-02 failed both attempts with the FLAKE-2 signature.
  - **FLAKE-2 runs next.** Branch it from main, as `feat/FLAKE-2-plugin-save-race`, and **cherry-pick `4742182`** first: the completed work order lives in `docs/test-plans/M2-S4.md`.
  - The work order covers Playwright clock control, FLAKE2-N01, the PublishDialog literals and the C02 exact request match.
  - The flow is QA executor, then planner check, then lead, then merge.
- **FLAKE-1 reopens (F-f):** the late self-reload came 1.3 s after the fix stopped watching (arm64 M2-AC16-03, run 47813167089). The reopen work also covers `.catch(() => undefined)` at `upgrade.spec.ts:148`. See `docs/test-plans/FLAKE-1.md` (`4742182`).
- **Architect, after L25 occurrence 2** (x64 `first-visit-claim`, run 47813167089):
  - rewrite L25's "Why" as proven;
  - mark O10 decided in §14.2 and drop "proposed".
  - Also C3: L18's "will say so when it is written" is stale.
- **Counts:** L20 x64 Chromium 3; L25 2; FLAKE-2 3; SEARCH-1 3; x64 Firefox 1 of 3.

## Open questions for the user
- SEARCH-1: give it its own investigation story? Synced notes may be missing from web search on E2EE accounts. Asked several times, no answer yet.
- FLAKE-2 was announced as next to restore `main` green; the user did not object.
- Reminders: file U25 (with U21) and U22–U24 when ready; revoke the PAT shared in chat; CLAUDE.md still says "no gh CLI".

## Story order after this
M2-S9, FLAKE-2 and the FLAKE-1 reopen first (they can be interleaved, one heavy job at a time). Then S11, S12 (1a, then 1b), S13, then M3 to M6.
