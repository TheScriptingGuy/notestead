# DNS-2 worklog: ci-cd-specialist (CC-1, CC-2)

## Approach
Orders CC-1 and CC-2 of `docs/test-plans/DNS-2-work-orders.md`, edited only in `.github/workflows/e2e.yml` (job `test`).

- `runner-dns-evidence` sits right after `id: podman` (before the apt cleanup and `browser`, so before every test). `continue-on-error: true`, no `if:`. The commands run inside one `{ …; } 2>&1 | tee -a "$GITHUB_STEP_SUMMARY"` group, each with an `|| echo "… exit $?"` fallback. Two labelled throwaway networks (`nst-runner-evidence-front`, and `nst-runner-evidence-back` with `--internal`), each name the last argument of its `create` line; one labelled `--rm` container on both; container and `type=network` events; `podman network rm` of both names at the end.
- `dns-timeline` and `aardvark-journal` sit between `l20` and `Job summary`, so after `gate` and before the upload.
- Trap found: the checker's file-modify rule matches the word `rm` followed by a space anywhere in a logical line, including the text of an `echo` fallback. The fallback for `podman network rm` therefore says `network-remove exit $?`.
- RU-D4 (5), the gate duration: no workflow change is needed. The duration of the `Upload gate` step is in the job log and in the jobs API (`steps[].started_at/completed_at`). CC-4 records it for both runners and compares it with run 46125470188.

## Commands
- `node --test --test-concurrency=1 --test-reporter=spec 'tests/acceptance/dns-2/*.test.mts'`: 18 pass, 0 fail (RED before: dns2-a1-01, dns2-a2-01..03).
- `corepack yarn check:workflows`: OK. `corepack yarn lint`: exit 0.
- `corepack yarn test:acceptance`: 282 tests, 49 suites, 282 pass, 0 fail, 0 cancelled, 0 skipped.
