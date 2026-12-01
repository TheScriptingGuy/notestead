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

## CC-5: the runner move (ADR-0012 §1, 2026-11-30)
- **Stop and resume:** the first pass stopped at the podman action. Runner image 20261122.9.1 (`actions/runner-images`, `images/ubuntu/Ubuntu2604-Readme.md`) ships Python 3.14.4 and Podman 5.7.0, and `requirements.txt` held only the cp312 PyYAML wheels (`--only-binary=:all: --require-hashes`), so pip had no wheel. The user approved two cp314 hashes on 2026-11-30. Commit `ci(deps)`: the manylinux x86_64 and aarch64 cp314 hashes of pyyaml 6.0.3 from `https://pypi.org/pypi/pyyaml/6.0.3/json` (cp312 hashes kept and re-verified equal to the 2026-10-15 ones).
- **Other pins:** podman-compose 1.3.0 is a `py2.py3-none-any` wheel without `Requires-Python`; python-dotenv 1.2.4 has `Requires-Python >=3.10`. Neither needs a new pin. The action already prints `python3 --version` first.
- **apt layout:** `images/ubuntu/scripts/build/configure-apt-sources.sh` treats everything except 22.04 alike: `/etc/apt/sources.list.d/ubuntu.sources` rewritten to `mirror+file:/etc/apt/apt-mirrors.txt`, so the existing step ("keep apt to the Ubuntu archive") matches (`URIs:.*apt-mirrors\.txt`) and is unchanged. I did not run it on a 26.04 image; E1/E2 will show it.
- **Matrix:** `e2e.yml` job `test` only: `runner: [ubuntu-26.04, ubuntu-26.04-arm]`. `bundle`, `ci.yml`, `web-bundle.yml` untouched.
- **Deviation:** pinned actionlint 1.7.12 rejects the two labels as unknown. Added `.github/actionlint.yaml` declaring them under `self-hosted-runner.labels` (actionlint's only extra-label mechanism), with a removal note.
- **Evidence:** `node --test … dns-2 m1-s8 ci-m2-s2`: 90 tests, 90 pass. `check:workflows` OK, `lint` exit 0. Full `test:acceptance`: 298 tests, 50 suites, 298 pass, 0 fail, 0 skipped.
