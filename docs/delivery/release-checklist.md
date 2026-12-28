# Release checklist (M5-S3)

Notestead for Joplin (unofficial, not affiliated with Joplin or JOPLIN SAS). This is the list to walk before a release run and after it.
The workflow is `.github/workflows/release.yml`; the design is in `docs/delivery/channels.md` §8 and ADR-0006 (R-M5-S3). The approvals
(A1, A2, ...) are the numbers of the table in ADR-0006 §"User actions".

## Before the first real run (nothing publishes until all of these are done)

- [ ] A1: the EUIPO TMview (or WIPO) check for "Notestead", classes 9 and 42, is done and clean (a hard precondition, ADR-0010).
- [ ] A2: the trademark review of the upstream Joplin Cloud logo in the sync wizard (L21, nominative use) is done.
- [ ] A5: the npm and Docker Hub accounts `thescriptingguy` are the user's, with 2FA on.
- [ ] A6: Actions settings: allowed actions, read-only default token, "allow Actions to create PRs" (release-please). The release switch is not set here: it comes with A8.
- [ ] A7: rulesets (branch and `v*` tag protection) and the security settings (secret scanning, push protection, private vulnerability reporting).
- [ ] A8: the `release` environment is created with its required reviewer (the user; deployment branch `main`), and immutable releases are on. Only then is the repository variable `NOTESTEAD_RELEASES` set to `on` (release-please runs on pushes to `main` and `publish` may run; until then neither does).
- [ ] A9: the user approves the first real run, `v0.1.0-rc.1`, in the `release` environment. It writes permanent public transparency-log entries (cosign, Rekor) and attestations naming the repository and the workflow.

## After the rc: the order to 0.1.0 (ADR-0006 R-M5-S3 addendum 1)

The order is fixed: A9, A10, the M5-S5 and M5-S6 smokes pass, the `chore(release): 0.1.0` commit is merged, A13, A14, A16, A15.

- [ ] A10: both GHCR packages are made public (irreversible), after M5-S5's smoke passes on the rc.
- [ ] The M5-S5 and M5-S6 smoke tests pass on the rc, on amd64 and arm64.
- [ ] Just before A13, a reviewed config commit `chore(release): 0.1.0` is merged. It removes `prerelease` from `release-please-config.json` and sets `release-as` to `"0.1.0"`.
- [ ] A13 is one approval with two actions: the user puts the npm bootstrap token in the `release` environment secret `NPM_BOOTSTRAP_TOKEN` (typed or pasted by the user only), and ci-cd sets the repository variable `NOTESTEAD_NPM=on`. If A13 is withdrawn, both are undone together: the secret is deleted and the variable is unset or not `on`.
- [ ] A14: the user approves the `v0.1.0` `release` run (GitHub Release, GHCR floating tags, npm, and later the MCP Registry).
- [ ] Right after A14, a second reviewed `chore(release)` commit removes `release-as` from `release-please-config.json`.
- [ ] A16: the user revokes the bootstrap token at npm and ci-cd deletes the `NPM_BOOTSTRAP_TOKEN` secret.
- [ ] A15: ci-cd adds the npm trusted publisher, then "require 2FA and disallow tokens" is set (the user's 2FA).

Note: a future MCP Registry publish step sits behind the same `NOTESTEAD_NPM` guard, so it runs only when npm does.

## Every release

- [ ] Re-pin cloudflared by tag and digest in `deploy/compose.yaml` (`image: docker.io/cloudflare/cloudflared:<tag>@sha256:<digest>`): read the newest stable tag, resolve its digest, check the release notes, and run the M5-S4 deploy rows (`tests/contract/m5-s4/`, shard e) on the change. Do it in its own `deps(deploy)` commit before the release PR is merged.
- [ ] `upstream/joplin-version.json` is the pin you mean to ship (web ref, CLI, tested server tag, syncVersion). A change of the Joplin minor needs a MINOR bump while 0.x and a MAJOR bump from 1.0 (the D7 bump rule; `release:tags` fails otherwise).
- [ ] The main CI run for the commit is green on both architectures: unit, integration, contract shards a to e, E2E.
- [ ] The release PR (opened by release-please) lists the commits you expect and the version you expect; the rc sequence uses `release-as`.
- [ ] Merge the release PR. release-please creates the draft release; the `publish` job waits for the `release` environment: approve it only after reading the gate job's summary (digests, SBOM, notes).
- [ ] After the run: the draft became a release with the assets (`notestead-web-bundle-<version>-joplin<web tag>.tar.zst`, the npm SBOM, `SOURCE.md`, `SHA256SUMS`), and the release notes carry the `Upstream: ...` line and both image digests.
- [ ] `cosign verify` and `gh attestation verify` pass on both images, by index digest (QA's release smoke tests, `tests/release/**`, on amd64 and arm64).

## The dry run

A dry run publishes nothing. Start it from the Actions tab: run `release` with `workflow_dispatch`, and leave `dry_run` at its default, `true`. It
builds both images natively on both architectures (images.yml, no push), packs the npm tarball, runs `npm publish --dry-run`, the
pre-publish gate with the release version on every artifact, the tag computation (`release:tags`), the assets (`release:assets`) and the notes
(`release:notes`), and prints what release-please would do (`release-please release-pr --dry-run`) in the job summary. No job in a dry run has
a write permission, uses the `release` environment, signs, or pushes. Run it before every release PR is merged, and after any change to the workflow.

## Switches (repository variables, set by the user)

| Variable | Value | Effect |
|---|---|---|
| `NOTESTEAD_RELEASES` | `on` | release-please runs on pushes to `main`, and `publish` may run (set after A8 creates the `release` environment with its required reviewer). Unset or anything else: neither does. |
| `NOTESTEAD_NPM` | `on` | `publish` also runs `npm publish` (its step exits early otherwise) (set with A13, together with the bootstrap token; later also guards the MCP Registry step). Without it the rc run publishes GitHub Releases and GHCR only. |
