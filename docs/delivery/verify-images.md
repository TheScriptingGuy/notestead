# Verifying the Notestead images

These are the commands that check a published image. They are **documentation only in M5-S2**: nothing is published yet. The release
workflow signs and attests the images (M5-S3, M5-AC21) and the release smoke tests run these commands on every published image (M5-S5).
Until a first release exists (approval A9), there is nothing to verify.

Notestead for Joplin is unofficial and is not affiliated with Joplin or JOPLIN SAS.

Images (lower-case, the registry's rule):

- `ghcr.io/thescriptingguy/notestead-web`
- `ghcr.io/thescriptingguy/notestead-headless`

Both are multi-arch (linux/amd64 and linux/arm64). Replace `<tag>` with a release tag such as `1.0.0`. Better, pin a digest:
`docker buildx imagetools inspect ghcr.io/thescriptingguy/notestead-web:<tag>` prints it.

## 1. The keyless signature (cosign, Sigstore)

The signature's certificate names the workflow that built the image, so a copy built anywhere else fails.

```sh
cosign verify ghcr.io/thescriptingguy/notestead-web:<tag> --certificate-identity-regexp '^https://github.com/TheScriptingGuy/notestead/\.github/workflows/release.yml@' --certificate-oidc-issuer https://token.actions.githubusercontent.com
cosign verify ghcr.io/thescriptingguy/notestead-headless:<tag> --certificate-identity-regexp '^https://github.com/TheScriptingGuy/notestead/\.github/workflows/release.yml@' --certificate-oidc-issuer https://token.actions.githubusercontent.com
```

Exit 0 and a JSON line per signature mean the image is the one `release.yml` of `TheScriptingGuy/notestead` built and signed.

## 2. The build provenance (GitHub artifact attestation, SLSA)

```sh
gh attestation verify oci://ghcr.io/thescriptingguy/notestead-web:<tag> -R TheScriptingGuy/notestead
gh attestation verify oci://ghcr.io/thescriptingguy/notestead-headless:<tag> -R TheScriptingGuy/notestead
```

Exit 0 means GitHub's attestation for the image digest names this repository's workflow as the builder.

## 3. The SBOM and the BuildKit provenance inside the image

Each image's index carries an SPDX SBOM and a SLSA provenance attestation per platform (BuildKit, written in `images.yml`):

```sh
docker buildx imagetools inspect ghcr.io/thescriptingguy/notestead-headless:<tag> --format '{{ json .SBOM }}'
docker buildx imagetools inspect ghcr.io/thescriptingguy/notestead-headless:<tag> --format '{{ json .Provenance }}'
```

## 4. Labels: the exact source

```sh
docker buildx imagetools inspect ghcr.io/thescriptingguy/notestead-web:<tag> --format '{{ json .Image }}'
```

`org.opencontainers.image.source` is the repository and `org.opencontainers.image.revision` the full commit the image was built from
(the AGPL source offer, section 13); `io.github.thescriptingguy.notestead.joplin.*` name the pinned upstream Joplin version.

## What the CI already checks before any release

`images.yml` (run on every push by `build-images.yml`) builds both images natively on x64 and arm64 and runs, with no registry involved:
`check:image inspect` (non-root numeric USER, no secrets in any layer, `Env` or history, our labels over the base image's),
`check:image sbom` (the headless SBOM lists the whole production closure from `yarn.lock`), `check:image containerfile` (sqlite3 built from
source) and `check:image index` (both platforms, one build, SBOM and provenance attached to each image).
