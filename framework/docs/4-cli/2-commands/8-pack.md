# Pack Command

Pack a built workspace into a deployable `tar.zst`. The archive contains everything a remote runner needs to deploy the app - Alepha Bay, Lore Deploy, or `alepha deploy --prebuilt` in the app's checkout - and nothing else.

## Quick Start

```bash
alepha build --runtime node,workerd
alepha pack --tag 0.0.2
# → my-app-0.0.2.tar.zst
```

## What's Inside

The build's contents are at the **archive root**. There is no `dist/` wrapper:

```txt
public/               client bundle and prerendered HTML
server/node/          one chunk directory per server slice
server/workerd/
index.node.js         one entry wrapper per slice
index.workerd.js
manifest.json         what the build declared
migrations/           SQL migration files (if present)
```

No source, no `alepha.config.ts`, no `package.json` - the deploy side reads everything it needs from `manifest.json` (which slices are inside, detected resources, declared env keys, platform options) and never touches source. Excluded: `node_modules`, the `.alepha` build cache, `e2e`, `playwright-report`, `test-results`, `coverage`, source maps (`*.map`, see below), every `snapshot.json` under `migrations/` (a deploy applies the SQL files only) and OS junk files (`.DS_Store`, `._*`).

## Why zstd, and why the window is pinned

A multi-slice artifact holds near-identical copies of the same bundle, megabytes apart. DEFLATE's match window is 32 KB, so gzip never sees the second copy and the archive is simply twice the size. zstd with long-range matching does see it, but only if its window spans the distance between the two.

Measured on Lore's node slice, duplicated (7.94 MB, then 15.88 MB uncompressed):

|                              | one slice | two slices | ratio     |
| ---------------------------- | --------- | ---------- | --------- |
| `gzip -9`                    | 1.72 MB   | 3.44 MB    | **2.00x** |
| zstd, default window         | 1.45 MB   | 2.88 MB    | **1.99x** |
| zstd, pinned window (32 MiB) | 1.45 MB   | 1.47 MB    | **1.02x** |

On a real two-slice build of Lore, 61 MB uncompressed, the archive is 7.14 MB at the default window and 5.69 MB at the pinned one.

At the default window nothing fails: the second copy is just stored again, at gzip-like ratios with extra machinery. The window is pinned explicitly and the ratio is asserted in a spec, because a pinned value alone drifts as apps outgrow it and an assertion alone never sets it.

Source maps are excluded from the artifact: no runtime reads them from it.

## Options

| Flag             | Description                                                                                     |
| ---------------- | ----------------------------------------------------------------------------------------------- |
| `--tag`, `-t`    | Tag suffix for the artifact name, Docker-style (default: `latest` → `<project>-latest.tar.zst`) |
| `--output`, `-o` | Output directory for the archive (default: the project directory)                               |
| `--name`, `-n`   | Project name for the artifact filename (default: `package.json` `name`)                         |

The project name comes from `package.json` `name`, slugified for the filename (`@acme/app` → `acme-app`).

`--name` is what a deploy passes when the app is known by another name: `infra({ name })` sets the identity the deploy side uses, and it is free to differ from the package name. The Bay adapter of `alepha deploy` passes it for you (`alepha pack --name <project>`), so `pack` writes the file the deploy then looks for. Unlike the `package.json` default it is used verbatim, so it has to be a plain filename: letters, digits, `.`, `_` and `-`. `--tag` follows the same rule, since the filename is built from it too: `1.2.3+build.5` is refused.

## Refusals

`pack` checks what it is about to archive and stops, rather than produce an artifact that fails later on the deploy side:

- **A `--name` or `--tag` that is not a plain filename** (letters, digits, `.`, `_` and `-`, starting with a letter or a digit).
- **No `dist/`**: run `alepha build` first.
- **No `dist/manifest.json`**: the build predates the manifest. Rebuild with the current `alepha`.
- **A database but no `migrations/`**: the manifest says the app has a database and there is no `migrations/` next to `dist/`, so the deploy would boot with no schema. Generate them with `alepha db migrations create`, or make them reachable from this workspace when they live in another one.

## Deploying a Packed Artifact

`alepha deploy --prebuilt` reads its environments from `alepha.config.ts`: an environment names an adapter class, which no manifest can carry. Extract the archive into the `dist/` of a checkout that holds that config:

```bash
mkdir -p dist
tar -xf my-app-0.0.2.tar.zst -C dist
alepha deploy --prebuilt
```

`--prebuilt` skips the Vite bundle steps and reads the detected resources from `dist/manifest.json`, so the app's source is never imported. Only the deploy config (`wrangler.jsonc`) is regenerated.

Extracted on its own, the archive has no environments, and `alepha deploy --prebuilt` stops on "Missing infra configuration". An orchestrator that deploys the bare artifact (Lore Deploy) supplies the environments itself. This is the workflow those orchestrators run: build once, pack once, deploy the same artifact to many environments or tenants.
