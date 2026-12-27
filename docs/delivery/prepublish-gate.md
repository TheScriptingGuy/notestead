# The pre-publish gate and the image recipe (M5-S1)

Nothing is published before `corepack yarn check:prepublish` passes on the artifact itself (M5-AC1, M5-AC2; ADR-0006 R-M5-S1). The gate reads the
exact bytes that would be pushed. It starts no container engine and needs no registry. Its code is `packaging/checks/`; it imports nothing from
`tests/` or `packages/`.

## Running it
```
corepack yarn check:prepublish npm <notestead-mcp-X.Y.Z.tgz>
corepack yarn check:prepublish bundle <web-bundle.tar.zst>                    # bundle-manifest.json sits beside it
corepack yarn check:prepublish web-image <web.oci.tar> --bundle <web-bundle.tar.zst>
corepack yarn check:prepublish headless-image <headless.oci.tar>
```
- Images are `podman save --format oci-archive -o <file> <ref>` files (or `buildx --output type=oci,dest=<file>`).
- `--upstream-repo <git URL or repository>` and `--upstream-commit <sha>` replace the pinned upstream (`upstream/joplin-version.json`); the tests use a throwaway repository.
- Output is one finding per line, `M5-AC1 (a)` to `(g)` or `M5-AC2 (labels | one-commit | full-sha | dirty | dev-build | canonical-url)`. Exit 0: none. Exit 1: findings, or an
  upstream that cannot be read (rule (a) never skips; the fetch retries 3 times, never on a 404). Exit 64: a wrong call.

## What it reads
| Rule | npm | bundle | web-image | headless-image |
|---|---|---|---|---|
| (a) no upstream icon, screenshot, image source or replaced binary | every file | every file | every file of every layer blob | the same |
| (b) `LICENSE` byte-equal to the repository's | `package/LICENSE` | root | `/licenses/LICENSE` and `/srv/www/LICENSE` | `/licenses/LICENSE` |
| (c) the unofficial notice | README and description | `source.html` | description label and `source.html` | description label |
| (d) no name segment starting with "joplin" | name, file name | file name | reference path | reference path |
| (e) `third-party-notices.txt`, linked | | yes | yes | |
| (f) installs and runs `--help`, `--version` with type stripping off | yes | | | |
| (g) no dependency on our workspaces | yes | | | |
| AC2 | | dirty, dev-build, canonical-url, one-commit, full-sha | the same, plus labels | labels, full-sha |

Rule (a)'s upstream set is every blob at the pinned commit under `packages/app-mobile/web/public/icons/`, `.../screenshots/`, `Assets/ImageSources/`, and every upstream path an
`overlay.json` `replace`, `replaceDir` or `remove` rule names (the rule's dist path under `packages/app-mobile/web/public/`). The hashes come from a blobless fetch of that one commit; nothing upstream is stored here.

## The image recipe
```
node packaging/images/build-image.ts <web|headless> --tag <ref> [--bundle <artifact dir>] [--version X.Y.Z] [--engine podman|docker]
node packaging/images/build-image.ts <web|headless> --print-build-args [--version X.Y.Z]
```
It computes the eleven label build arguments (`IMAGE_SOURCE IMAGE_REVISION IMAGE_LICENSES IMAGE_VERSION IMAGE_DESCRIPTION JOPLIN_WEB_REF JOPLIN_WEB_TAG JOPLIN_CLI_VERSION JOPLIN_MINOR
JOPLIN_SERVER_TESTED JOPLIN_SYNC_VERSION`) from `git rev-parse HEAD`, `upstream/joplin-version.json`, the version and the canonical repository URL, and builds with the repository's
Containerfiles. `--print-build-args` prints `NAME=value` lines for a `buildx` step. `web` needs `--bundle`: the directory `web-build package` wrote; it is imported (checked) into the `dist` build context.
Without `--version` the label is `0.0.0-dev.<short sha>`. A dirty tree prints a warning: a release builds from a clean checkout.
The release workflow (M5-S3) and the contract rows rc01 to rc03 call the same recipe.
