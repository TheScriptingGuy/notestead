# images.yml, the image build in CI (M5-S2)

`.github/workflows/images.yml` is a reusable workflow (`workflow_call`). `build-images.yml` calls it on every push; M5-S3's `release.yml`
will call it for a release. Its design is ADR-0006 R-M5-S2.

## What it does

| Job | Runner | Work |
|---|---|---|
| `bundle` | ubuntu-24.04 (x64) | The web bundle of this commit: restore web-bundle.yml's cache entry, or build it (T90) and cache it. The same steps and key as `e2e.yml`'s `bundle` job. Uploads `image-web-bundle`. |
| `build` (matrix: runner x kind) | ubuntu-26.04 and ubuntu-26.04-arm, kinds `web` and `headless` | `packaging/images/build-image.ts <kind> --oci-out ... --skip-local`: one native `docker buildx build --platform linux/<arch>` into a local OCI archive with `--attest type=sbom,generator=docker/buildkit-syft-scanner@sha256:...` and `--attest type=provenance,mode=max`. Then `check:image index --platforms linux/<arch>`, `inspect`, and for headless `sbom` and `containerfile`. |
| `merge` (matrix: kind) | ubuntu-26.04 | `packaging/images/merge-oci.ts` unions the two per-arch archives into one multi-arch OCI archive (an index blob with both platforms and all attestation manifests); `check:image index` runs on it. |

There is no QEMU and no multi-platform build: each arch builds on its own hardware, so a mislabelled or emulated build cannot pass
(`check:image index`, rule M5-AC4 (arch)).

## What it does not do

It pushes nothing. There is no registry login, no `docker push`, no `cosign sign`, no `actions/attest*`, and no job has `packages: write`,
`id-token: write` or `attestations: write` (QA's row wf08 checks this). Signing, the attestation upload and the push are in
`release.yml`'s `publish` job in environment `release` (M5-S3); their verification is documented in `verify-images.md` and run in M5-S5.

## Pins

| Pin | Where | How to change |
|---|---|---|
| BuildKit (`moby/buildkit` v0.35.2, by digest) | `packaging/images/build-image.ts` | Look up the index digest of the new tag in the registry; change both pins in one commit. |
| SBOM generator (`docker/buildkit-syft-scanner` 1.13.0, by digest) | the same file | Same. |
| gitleaks 8.30.1 and the sha256 of each linux archive | `packaging/checks/gitleaks.json` | Take the hashes from the release's `gitleaks_<version>_checksums.txt`. |
| Third-party actions | `images.yml`, by commit SHA | As in the other workflows (`check:workflows` enforces it). |

## The image checks (`corepack yarn check:image`)

- `inspect <web|headless> <archive> --base <base archive>`: a numeric non-zero USER (M5-AC4 non-root); gitleaks `--no-git --redact` over every layer that is not the base's, over `Env` and over the history, plus a path rule for `.env`, SSH keys and private-key files (M5-AC4 secrets); every `org.opencontainers.image.*` label the base sets carries our value (M5-AC5 base-labels).
  - A finding names the rule and the place (layer digest and path, `Env` or `history`), never the value.
  - A legitimate finding (a test key a dependency ships) goes in `packaging/checks/secret-allowlist.json` as `{ path, sha256, reason }`: one file, its sha256 and a reason. A directory or an entry without a reason is a usage error (exit 64), and the same path with other content still fails.
  - Layers that are the base image's own (same digest) are not scanned: they are a pinned upstream image.
- `index <archive> [--platforms ...]`: the platforms, each image's own architecture, the same labels across images, and an SBOM and a provenance attestation bound to each image manifest.
- `sbom <spdx.json | archive> --workspace headless [--platform linux/<arch>]`: the production closure from `yarn.lock` (dependencies and optionalDependencies, following `workspace:`; packages the lock's `conditions` exclude for that CPU are not required) is in the SBOM.
- `containerfile headless <path>`: `npm_config_build_from_source=true` on the install in a build stage, and the compiler toolchain in a build stage only.
