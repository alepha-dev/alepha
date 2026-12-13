# AGENTS.md

## Two Bays in one folder, until #E207

Bay is being rewritten in TypeScript on Bun (epic #E205, design folio
#F1595). Until #E207 deletes the Go code, this folder holds both:

- **The TypeScript Bay**, the npm package `@alepha/bay`: `package.json`,
  `src/`, `test/`, `scripts/`. A Yarn workspace of the root project. It
  publishes ONE file, `dist/bay.js` (`bun build --target bun`, every
  dependency inlined), with no runtime dependency, run by the Bun its release
  pins (`bay.bun` in `package.json`), never as a compiled binary.
  - Checks: `yarn v` here (lint, typecheck, `bun test`, the bundle, the packed
    tarball smoke). CI runs them as `bay-ts-check`, inside `gate (bay)`.
  - `scripts/build.ts` reads the bundle's metafile and fails when a Lore
    `src/api/` module, the ORM or a database driver got in: Bay imports
    Lore's controllers with `import type` only, and the wire schemas from the
    ORM-free `@lore/core/machine`.
  - Tests use `bun test` (Bun APIs: `Bun.serve`, `bun:sqlite`), not Vitest.
  - `alepha lint` here skips the Go side (`alepha.config.ts`): the Go
    testdata is pinned byte for byte by copies in Lore.
- **The Go Bay** below, which it replaces: `go.mod`, `cmd/`, `internal/`,
  `docs/`. Its rules follow, unchanged.

The two never import or call each other.

## The Go Bay

Bay is a self-hosted application server in Go: one static binary that does
reverse proxy, deploys, Docker supervision, TLS and backups. Start with
`README.md`; installation is `INSTALL.md`; the user guide is under `docs/`;
the reasons behind the design are in `DESIGN.md`, and the checks and the code
layout in `CONTRIBUTING.md`.

It lived in the Alepha monorepo (`apps/bay`) until 2026-10-01 (epic #E72 of
the Alepha project), and its history came with it.

## Checks

- `go test ./...` on a Mac runs most of the suite, the tests against a real
  Docker daemon included (they skip without one; `BAY_REQUIRE_DOCKER=1`, set
  in CI and `compose.yml`, makes that a failure). The host gauge in
  `internal/connector` has a `//go:build linux` file, which only runs in the
  container, and a `//go:build darwin` one (#Q4641), which runs on a Mac.
- `./test-linux.sh` runs gofmt, vet, build, the tests and the cross-compile in
  a Linux container (`compose.yml`, `Dockerfile`, `ci.sh`). Docker must be
  running.
- CI (**Verify**, `.github/workflows/verify.yml` at the repository root, job
  `bay-check`, closed by `gate (bay)`) runs the same on every pull request.
  It is the gate.
- Two tests skip unless a tool is on PATH, and a skip prints `ok`: the ACME
  issuance test in `internal/tlsconf` needs `pebble` and `pebble-challtestsrv`
  (installed by CI and the container, same version in both), and the backup
  round trip in `internal/backup` needs a `node` with `node:sqlite`.
- One-shot jobs (`cmd/bay/jobs.go`) run as a dedicated Unix user when Bay
  runs as root, and as Bay's own user otherwise (`bay agent`), which is how
  the tests and Lore's `bay.e2e.spec.ts` run them: the e2e records a stub
  `claude` first on the jobs PATH (`bay config jobs --path`). A dev build
  (`version` is `dev`) keeps its workspaces under its root and takes a local
  repository path; a released binary does neither.
- The Go version lives in `go.mod` and in `ARG GO_VERSION` in the `Dockerfile`;
  `ci.sh` fails when they differ.

## Releases

Bay ships in the repository's one release (#Q2776): `release.yml` at the root
tests Bay, builds the linux and darwin (since #Q4641) amd64 and arm64
binaries with the shared version stamped in (`-X main.version`), and attaches
them with `SHA256SUMS` to the GitHub release of that bare `x.y.z` tag. Deploys
(`bay serve`) stay Linux only: a darwin build runs `bay agent`. Bay's version is the framework's, so
it jumped from 0.31.0 to the next shared one. `install.sh` takes the newest
release carrying a Bay binary; 0.34.0 is the oldest one, since the repository
that served the earlier binaries no longer exists. The install address is
`https://alepha.dev/bay/install.sh`, a redirect to `bay/install.sh` on `main`.

## Planning lives in Lore

Decisions, plans and bug reports live in the Lore project **Alepha**
(`https://lore.alepha.app/alepha`, id `1`, slug `alepha`), area `bay`, with the
framework's and Lore's since #E94 (2026-10-27). Every commit names its quest as
`#Q<n>`; record the sha with `quest_commit_add` (or the `lore` CLI). Decisions
go in folios. The project `Bay` (id `75`) is archived: a number it used after
2026-10-01 was renumbered, and folio #F1427 maps the old number to the new one.

## Contracts with the other repositories

Nothing here is versioned: Alepha is pre-1.0 and breaking is allowed. When one
of these changes, the other side moves with it.

- **`manifest.json` and the `.tar.zst` archive**, written by `alepha build` and
  `alepha pack` in `../framework`, read by `internal/manifest` and the
  deploy path.
- **The `bay` CLI**, driven over ssh by the framework's `BayAdapter`
  (`../framework/packages/alepha/src/cli/infra-lib/adapters/BayAdapter.ts`): `bay list`,
  `bay deploy -`, `bay deploy <stack>/<env>/<service> -`, `bay env`,
  `--secrets-file`, `--control-socket`. With a stack it finds the service
  from `bay list`, by the `stackApp` (`x-lore.app`) of the stack's members.
- **The names Bay writes itself** (`internal/deploy/deploy.go`), mirrored as
  `bayOwnedKeys` in the framework's `secretKeys.ts`.
- **The `_headers` conformance fixture** (`internal/headers/testdata/`), which
  the framework's `HeadersFileReader.spec.ts` runs from a copy.
- **The host wire format with Lore** (`internal/connector/testdata/wire-v1`,
  `cmd/bay/testdata/logs-result.json`), pinned by copies in
  `../lore`. Lore's `bay.e2e.spec.ts` builds `bay/` and runs it against a real
  Lore.
