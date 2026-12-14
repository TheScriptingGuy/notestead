# M2-S12b worklog (ci-cd-specialist)

## ci-cd (CC-DRIFT)
- Change: `.github/workflows/e2e.yml`, gated step `E2E layer, every Playwright spec`, adds `NOTESTEAD_PLUGIN_DRIFT: ${{ github.event_name == 'schedule' && '1' || '0' }}`. The Firefox step is unchanged.
- `workflow_dispatch` with `network=true` does not need it: NET04 is nightly-only by R14, so a manual network run gets NET01/NET03 and not NET04. If a manual drift run is wanted later, add a dispatch input.
- Uploads: the existing `!**/*.jpl` exclusion (M2-AC28-R03) covers NET01/NET03; no change.
- Evidence (symlinked node_modules, removed afterwards): `corepack yarn check:workflows` OK; `eslint --max-warnings 0 .github` clean; `node --test` on PD-01, PD-02, m1-s3 ac8, m1-s8 ac22/ac30-32/shellcheck, dns-2, M2-AC28 (R01 to R03), ci-m2-s2: 106/106 pass.
