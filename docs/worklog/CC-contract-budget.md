# CC-contract-budget (ci-cd-specialist)

Run 51562565200 (f7e6258) failed on both runners: the contract step hit its 75-minute limit. All the files that ran passed.

## Approach
- Measured the per-file Jest times from the saved logs (`PASS ... (N s)` lines) and compared them with the 44 files under `tests/contract`.
- Raised the contract step `timeout-minutes` 75 to 120 and the job `timeout-minutes` 240 to 300 in `.github/workflows/e2e.yml`.
- Recorded the numbers in `docs/delivery/ci-step-budgets.md`.

## Commands
- `grep -oE "(PASS|FAIL) tests/contract/\S+( \([0-9.]+ s)?" <log>` for the file times; `find tests/contract -name '*.test.ts'` for all 44 files.
- Checks: `corepack yarn jest`-style unit run of the workflow-reading tests (see the report); no test needed a change.
