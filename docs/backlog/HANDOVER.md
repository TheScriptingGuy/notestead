# Orchestrator handover (2026-12-06)

This file is for the next Claude Code session acting as orchestrator. Read `CLAUDE.md` and `docs/backlog/STATUS.md` first; this note only says where the work stopped. Delete or rewrite this file when you pick up.

## Standing instructions from the user
- Continue the plan and stories until a usage limit is hit. When a limit is hit, ask the user any open questions or confirmations.
- **Models:**
  - Opus: orchestrator, QA planner and architect. Pass `model: opus`.
  - Sonnet: QA executor, senior engineer, ci-cd and lead. Pass `model: sonnet`.
- **Commit trailers:**
  - Always `Agent: <role>`.
  - `Co-Authored-By`:
    - Opus agents: `Claude Opus 5.5 (1M context) <noreply@anthropic.com>`
    - Sonnet agents: `Claude Sonnet 5.5 <noreply@anthropic.com>`
    - orchestrator: `Claude Opus 5.5 <noreply@anthropic.com>`
  - `Claude-Session`: the current session's URL.
- **Story order:**
  1. FLAKE-1 (in progress).
  2. M2-S8, S10, S9, S11.
  3. S12: 1a, then 1b.
  4. S13.
  5. M3 to M6.
- **Approvals:**
  - Before each feature-branch push and each `workflow_dispatch`, ask the user.
  - Pushing `main` after a lead-approved `--no-ff` merge is standing-approved.
  - Never force-push.
- **After each merge:** remove dangling notestead test images (label `io.github.thescriptingguy.notestead.test`). Never touch byparr images or containers.
- **gh CLI:** `~/joplin-web-app-work/tools/gh/bin/gh` (not on PATH); see the memory `gh-cli.md`.
  - The token is in the repo's gitignored `.env` (mode 600) as `GH_TOKEN=…`. Load it with `set -a; . /home/wessell/Joplin-Web-App/.env; set +a`. If it has been revoked, ask the user for a fresh fine-grained PAT (Actions/Contents read on TheScriptingGuy/notestead).
  - Never print it, and never write it into the repo.

## Where the work is
- **main** is at `1c02ae4`, pushed.
  - M2-S7 merged on 2026-12-05 as `ece1134` (review `M2-S7-r1` APPROVE).
  - DNS-2 AC4 passed and is signed off (`370ff26`).
- **The first main runs after the M2-S7 merge are green:** e2e 47513283579, web-bundle 47513283606, ci 47513307161.
  - **CC-4 proof is done:** both Firefox records show the runner labels `ubuntu-26.04` and `ubuntu-26.04-arm`. Evidence is in `~/joplin-web-app-work/ci-evidence/47513283579/`.
  - Firefox passed on x64 again, its first pass on `main`, and failed on arm64 again.
  - **To do:** tell the QA planner that the CC-4 proof is done, and that this is x64 Firefox pass 1 of 3 on `main` (D14 / ADR-0007 A6: per-runner promotion after 3 consecutive x64 passes). The planner records it in `docs/test-plans/M2-S7.md`. STATUS should note it too.
- **FLAKE-1** is on branch `feat/FLAKE-1-sqlite-attempt1`, which is checked out.
  - Plan: `docs/test-plans/FLAKE-1.md`. Work orders: `docs/test-plans/FLAKE-1-work-orders.md`, planner commit `ec84147`.
  - Committed so far by the QA executor:
    - `4697293`: WO-F1a RED.
    - `61848a6`: `classifyLateSelfReload`.
    - `a89b86d`: M2-AC16-03 handles a late L22 reload.
  - **Uncommitted work in the tree** from the QA executor, which stopped on the Sonnet 5-hour limit:
    - `M tests/e2e/m2-s5/upgrade.spec.ts`
    - `M tests/e2e/support/swTimeline.ts`
    - `?? tests/e2e/harness/first-visit-cache.spec.ts`: the WO-F2 characterisation FL1-C01.

    Leave these for the QA executor. Do not commit them as the orchestrator.
  - **Next:** dispatch a QA executor (Sonnet) to:
    1. Review the uncommitted diff and finish **WO-F1b**:
       - run M2-AC16-03 twice on the Pi;
       - run the temporary negative-control edit;
       - assert "at most one updated-worker reload line" over the whole test.
    2. Then **WO-F2**: check hypothesis H-d against the F-d trace (CI arm64 run 47020085200), then run FL1-C01.
    3. **HARD STOP** for the planner's ruling. `offline.spec.ts` must not be touched before it.
  - After the ruling come WO-F3 (results, full acceptance, lint, Jest on the Pi), the lead review and the merge.
  - The senior engineer is needed only if the cause turns out to be in the product.
  - If H-d holds, the architect owes a new limitation, an upstream candidate and a decision on the M2-AC15-01 wording.

## Open follow-ups (also in STATUS)
- **Architect, non-blocking:** L20 still says "x64 not measured yet". It is out of date, because FLAKE-1 F-c was an x64 occurrence.
- **Nit:** the M2-AC18 rule "a Firefox pass is flagged for the planner" repeats on every x64 pass.
- **Note for the user:** CLAUDE.md still says "There is no `gh` CLI". gh is now installed under `~/joplin-web-app-work/tools/gh`.

## Reminders to give the user
- Revoke the fine-grained GitHub PAT shared in chat, as they said they would.
- Upstream issues for the user to file:
  - U22 and U23.
  - U24 (Firefox, now scoped to Linux arm64): only if a stock Firefox reproduces the failure on arm64 and not on x64. The manual check with an arm64 row and an x64 row is in `docs/testing/manual/safari.md`.
  - The earlier drafts are still open: WEB-SQLITE-1 issues A, B and C, U20, U21, and the CLI sync lock release in `command-sync.ts:163`.

## Rules learned the hard way
- **RU-16:** before any proof push, run all of the following on the Pi at the exact head being pushed:
  - the full `corepack yarn test:acceptance` (327 tests, about 14 minutes)
  - `corepack yarn lint`
  - `corepack yarn jest tests/unit/harness tests/integration/harness` (421 tests)
  - `corepack yarn check:workflows`
- Run one heavy job at a time, with 1 Playwright worker.
- Foreground `sleep` is blocked. Use background until-loops to wait on CI.
- **Sonnet limits:**
  - When an agent stops on a usage limit, resume that same agent with `SendMessage` after the reset.
  - Agent IDs from the old session will not carry over. Start new agents with a brief that points at the work orders and the uncommitted diff.
