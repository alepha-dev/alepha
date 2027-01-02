# Vendor Plugin

Keep local copies of Alepha packages inside your project. Audit source code, apply quick patches, or work offline with a stable snapshot.

## Quick Start

Register the plugin in `alepha.config.ts` with the `vendor()` helper:

```typescript check filename=alepha.config.ts
import { defineConfig } from "alepha/cli/config";
import { vendor } from "alepha/cli/vendor";

export default defineConfig({
  plugins: [
    vendor({
      packages: ["alepha"],
    }),
  ],
});
```

```bash
alepha vendor sync
```

Your `.vendor/` directory now contains the vendored source, plus a `vendor.json` lock file recording the remote and the exact commit that was synced.

## What It Does

The vendor plugin shallow-clones the Alepha repository, copies the packages you specify into your project's vendor directory (`.vendor/` by default), strips test files and build artifacts, records the synced commit in `vendor.json`, runs your package manager's `install` so everything resolves correctly, then builds each synced package (unless `build: false`).

Use cases:

- **Auditing**: review Alepha internals without trusting a published package
- **AI tooling**: give agents the full framework source to read alongside your app
- **Patching**: fix a bug locally before the next release
- **Offline work**: develop without network access to the registry
- **Compliance**: meet corporate policies that require vendored dependencies

## Configuration

`vendor()` accepts the following options:

| Option     | Type       | Default                                  | Description                                                                                                           |
| ---------- | ---------- | ---------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| `packages` | `string[]` | -                                        | Package directory names to vendor (required)                                                                          |
| `remote`   | `string`   | `"https://github.com/alepha-dev/alepha"` | Git remote URL to clone from                                                                                          |
| `branch`   | `string`   | `"main"`                                 | Branch to sync from, when `tag` is `"latest"`                                                                         |
| `tag`      | `string`   | `"latest"`                               | What to follow: `"latest"`, `"release"` or an exact version (see [Choosing What to Follow](#choosing-what-to-follow)) |
| `dir`      | `string`   | `".vendor"`                              | Directory holding the vendored packages (relative to project root); also where `vendor.json` is written               |
| `build`    | `boolean`  | `true`                                   | Build each synced package after the install and point its manifest at `dist`, so Node can load it outside Vite        |

```typescript check filename=alepha.config.ts
import { defineConfig } from "alepha/cli/config";
import { vendor } from "alepha/cli/vendor";

export default defineConfig({
  plugins: [
    vendor({
      branch: "main",
      packages: ["alepha", "@alepha/payments-stripe"],
    }),
  ],
});
```

## Choosing What to Follow

`tag` says which commit a sync goes to:

| `tag`                  | Syncs to                                                              |
| ---------------------- | --------------------------------------------------------------------- |
| `"latest"` (default)   | The last commit of `branch`                                           |
| `"release"`            | The newest release: the highest `x.y.z` git tag, prereleases left out |
| `"1.9.0"`, for example | That release, even when it is older than what you have                |

```typescript check filename=alepha.config.ts
import { defineConfig } from "alepha/cli/config";
import { vendor } from "alepha/cli/vendor";

export default defineConfig({
  plugins: [
    vendor({
      tag: "release",
      packages: ["alepha"],
    }),
  ],
});
```

Any other value (`"1.x"`, `"v1.9.0"`, a prerelease) is refused. A change of `tag` takes effect at the next sync.

**`"release"` never goes backwards.** A project that followed `main` is often ahead of the newest release. The sync then stays at the current commit, says so, and moves to the first release that contains it. `--force` does not change this. A package you add to `packages` meanwhile is copied from the current commit. To go back to an older release on purpose, name its version.

> **Sync Once From `main` First**
>
> The CLI that syncs is the vendored one, and `tag` is unknown to Alepha 1.8.0 and older: their `vendor sync` ignores it and goes to `main`. Before you set `tag`, run one `alepha vendor sync` without it.
>
> For the same reason, a sync to a release of `alepha` that does not know `tag` is refused before anything is written. Pin such a release with `branch: "1.8.0"` and no `tag`.

## Commands

### sync

Replace local vendored packages with the source `tag` points to.

```bash
alepha vendor sync
```

The command:

1. Compares your local copy against the last-synced commit (from `vendor.json`) and aborts if you have local modifications
2. Shallow-clones the remote repository at the commit `tag` gives
3. Replaces each package directory under the vendor directory
4. Removes test files and build artifacts
5. Updates `vendor.json` with the new commit hash and what the project follows
6. Runs the package manager install, after giving a Bun project the hoisted linker (see [With Bun](#with-bun))
7. Builds each synced package and points its manifest at `dist` (skipped with `build: false`). A package that fails to build fails the sync

| Flag            | Description                                                                                                                         |
| --------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| `--force`, `-f` | Skip the local modification check and overwrite                                                                                     |
| `--remote`      | Override the configured remote for this invocation; accepts any git-clone URL, including local paths (`file:///abs/path/to/alepha`) |

> **Local Changes Protection**
>
> If you have local modifications since the last sync, `sync` aborts and shows a diff. Use `--force` to overwrite.

### diff

Show your local modifications since the last sync.

```bash
alepha vendor diff
```

Reads the commit hash from `vendor.json`, clones the remote at that exact commit, and compares your local files against it. Shows file-level changes per package - added, modified, and removed files - with line-level detail for modifications. A package listed in `packages` and absent from the vendor directory is reported as not vendored yet: the next `sync` adds it.

> **Before Syncing**
>
> Run `diff` before `sync` to verify which local patches you still carry - those are exactly what a plain `sync` refuses to overwrite.

### With Bun

The vendored packages are workspaces of your project. Bun's default linker installs each workspace's dependencies apart, under `node_modules/.bun`, so your app and the vendored source can load two copies of one package: two `@playwright/test` stop `alepha e2e` with "Playwright Test did not expect test.describe() to be called here", and two `alepha` split its state in two. The hoisted linker installs them in one `node_modules`:

```toml filename=bunfig.toml
[install]
linker = "hoisted"
```

In a project that installs with Bun, `sync` writes this `bunfig.toml` before its install when the project has none. When you have one that does not set the hoisted linker, it changes nothing in it and tells you to set `linker = "hoisted"` under `[install]`.

## The Lock File

Each sync writes `<dir>/vendor.json`:

```json
{
  "remote": "https://github.com/alepha-dev/alepha",
  "branch": "main",
  "tag": "release",
  "version": "1.9.0",
  "commit": "e55f17563..."
}
```

- `branch` and `tag` are what your configuration asked for at that sync. A file without them was written by an older version, and reads as `latest` on `main`.
- `version` is there when the commit is a release, with `tag: "latest"` too. It is the git tag: the `version` of a vendored `package.json` is not the released one.

This pins the baseline used by `diff` and the local-modification check, and lets any downstream tool (CI script, AI agent) re-fetch the same sources without reading your `alepha.config.ts`.

## Ignored Files

The plugin strips non-production files during sync and ignores them during diff:

**Files:** `*.spec.ts`, `*.spec.tsx`, `LICENSE`

**Directories:** `__tests__/`, `node_modules/`, `dist/`

`tsdown.config.ts` is kept, because a vendored package builds itself with it, but the diff ignores it, as it does the `dist/` that build produces.

What a native build writes in a vendored package is not counted as a local change either: `android/build/`, `android/.gradle/`, `ios/.build/` and `.build/`, at the package's root only.

## Workflow

A typical workflow:

```bash
# Initial vendor
alepha vendor sync

# Check which local patches you carry
alepha vendor diff

# Pull latest (aborts if local patches exist)
alepha vendor sync

# Pull latest (overwrite local patches)
alepha vendor sync --force
```

## Tips

**Run `diff` before `sync`.** Know which local patches you're carrying before pulling - `--force` discards them all.

**Commit after syncing.** Vendor updates should be their own commit. This makes it easy to revert if something breaks.

**Keep patches small.** The fewer local changes, the easier it is to sync upstream updates. File issues for fixes you want upstreamed.

**Use `--force` sparingly.** It discards all local modifications. Make sure you've committed or stashed your patches first.
