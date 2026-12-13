# Orchestrator handover (2026-12-13)

Read this first, then `docs/backlog/STATUS.md` (last bullets). Standing instructions, models, trailers and approvals: `CLAUDE.md`, the earlier versions of this file (`8a50b07`), and memory. Agent IDs from the previous session don't carry over: start fresh agents and point them at the commits below.

## Rules added in the previous session (user, 2026-12-12; in CLAUDE.md)
- Light docs-only agents may run alongside the one heavy job, each in its own worktree under `~/joplin-web-app-work/worktrees/<story-id>` (`bf54c39`).
- Standing approval to push `feat/*`, `fix/*`, `docs/*` story branches so the CI runners carry heavy runs (`cfd594f`). CI results: `set -a; . ./.env; set +a; ~/joplin-web-app-work/tools/gh/bin/gh run list -R TheScriptingGuy/notestead -b <branch>`.

## `main` (worktree `~/joplin-web-app-work/orch-main-wt`)
- `origin/main` = `c22ee93` (SEARCH-1 merged). Local `main` holds **4 unpushed commits**: `bf54c39`, `cfd594f` (CLAUDE.md rules), `5b5301d` (STATUS) and this handover. They go out with the next lead-approved merge.

## M2-S11: empty and large note bodies, branch `feat/M2-S11-note-bodies` (main checkout `/home/wessell/Joplin-Web-App`)
- State: **arm64 PASS, CI green**: `ci` 48978902541 and `e2e` 48978902550 (x64 + arm64) on head `947b789`, both success. Branch pushed.
- Finding F1 (upstream: the Data API decodes request chunks separately, so long non-ASCII bodies are corrupted). User decided **O12 (a)**: ASCII-only JSON bodies in our clients (ADR-0013 Accepted), no patch; user files **U28**. M2-AC21 reworded; new M2-AC40 (raw canary + escaped half); M4-AC19 and M3-AC17 added.
- **Next:**
  1. QA records the x64 rows from e2e 48978902550 in `docs/test-plans/M2-S11.md` and signs off.
  2. Lead review `docs/reviews/M2-S11-r1.md`.
  3. Merge `--no-ff` in `orch-main-wt`, update STATUS, push `main`.
- No SE work in this story.

## M2-S12a: plugin repackager, manifest step, branch `feat/M2-S12a-plugin-repack-manifest` (worktree `~/joplin-web-app-work/worktrees/M2-S12a`)
- Plan `67498c2` + `a3ea9f0` + `344d48a`; architect rulings R1–R8 (`2c3123e`, `66888e4`, `09df7aa`, `d22dda9`, `53869f9`). User: S12-UD1 yes (repeating-todos `.jpl` stays as a named fixture exception, git repo only), S12-UD2 yes (offline cached tool is a documented limitation, no test).
- The heavy step (failing tests, WO-0..9) was **cut off by the usage limit** part-way. Committed so far: `8e2807e`..`f696982` (harness, unit/integration/acceptance tests for AC23/24/28, contract tests for AC22/26/28).
- **Uncommitted in the worktree:** `tests/e2e/m2-s12a/`, `tests/e2e/support/pages/RepackTool.ts`, `tests/e2e/support/repackFlows.ts` (the E2E specs, unfinished). Not pushed.
- **Next:** a new QA agent in that worktree reviews and finishes the uncommitted E2E specs, commits them failing-first, records the RED evidence in the test plan, and writes the SE brief (library API, CLI exit codes, DOM contract, off page, `web.appVersion` in `upstream/joplin-version.json`, ADR-0005 checklist line) and the ci-cd brief CC-JPL (`!**/*.jpl` in every artifact upload). Then the SE implements and ci-cd does CC-JPL.
- Merge note: after S11 merges, the §10 upstream ledger will conflict (U28 from S11, U29 from S12a); keep both, U28 first.

## For the user (not blocking)
- File upstream: **U28** (Data API UTF-8 chunk bug; read the forum thread "DATA API and encoding problem" first), **U27** (search trigger, L26), **U23** (its suggested fix should say `serviceWorker.bundle.js` first; architect to correct), optionally **U29** (web plugin gate uses 3.7.0).

## Small follow-ups
- Architect: the U23 draft at `ARCHITECTURE.md:447` says `serviceWorker.js`, and `docs/backlog/M1.md:120` has the same slip (wording only; the test matches by pattern). Also annotate M2.md:129 (old O11 line).
- L26 tie: consider an L25-style HARD STOP at the first milestone review (user decision). arm64 L26 rate 1/6.
- QA: `search-timeline-tally.ts` checks the verdict only. ci-cd: L26 job-summary line; no workflow sets `NOTESTEAD_CHARACTERISATION_TESTS`.
- Next stories after S11/S12a: S12b (menus), S13.
