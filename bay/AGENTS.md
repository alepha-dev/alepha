# AGENTS.md

Bay is Alepha's self-hosted application server, written in TypeScript on Bun
and published to npm as `@alepha/bay`: apps, Compose stacks, metrics and agent
runners on one machine, linked to Lore (design folio #F1595). The Go Bay it
replaced was deleted by #Q4967 (epic #E207); its history is in git.

Start with `README.md`; the user guide is under `docs/` (published at
alepha.dev/bay), the reasons behind the design are in `DESIGN.md`, and the
checks and the code layout in `CONTRIBUTING.md`.

## The package

- A Yarn workspace of the root project. It publishes ONE file, `dist/bay.js`
  (`bun build --target bun`, every dependency inlined), with no runtime
  dependency, run by the Bun its release pins (`bay.bun` in `package.json`),
  never as a compiled binary.
- `scripts/build.ts` reads the bundle's metafile and fails when a Lore
  `src/api/` module, the ORM or a database driver got in: Bay imports Lore's
  controllers with `import type` only, and the wire schemas from the ORM-free
  `@lore/core/machine`.
- `scripts/compile.ts` does compile one, with Bun's AOT (Bun 1.5 or later) and
  the guides inside, and `scripts/smoke-binary.ts` tries it. Nightly's `bay-aot`
  runs both, only to say when a change breaks Bay there: nothing ships it.
- `install.sh` installs the pinned Bun, then `@alepha/bay` at an exact version
  with its provenance checked; `https://alepha.dev/bay/install.sh` redirects to
  it on `main`. `test/installer.spec.ts` runs it against a local registry.

## Checks

- `yarn v` here: lint, typecheck, `bun test`, the bundle, the packed tarball
  smoke. CI runs them as `bay-check`, inside `gate (bay)`.
- Tests use `bun test` (Bun APIs: `Bun.serve`, `bun:sqlite`), never Vitest.
- `yarn test` gives a test 30 seconds, not Bun's 5: the limit is there to catch
  a hang, and a stalled runner took tests of a few milliseconds past 5 (#Q6214).
  A bare `bun test` keeps 5, since `bunfig.toml` cannot set it.
- `bay-e2e-machine` (`gate (bay)`, run from `lore/`, `yarn e2e-machine`)
  installs the packed Bay from a loopback registry with `install.sh` and drives
  it against a real Lore: `lore/apps/e2e/cli/machine.e2e.spec.ts`.

## Releases

Bay ships in the repository's one release (#Q2776): `release.yml` bundles it,
runs the tarball smoke, and publishes `@alepha/bay` with the framework's
packages and `@alepha/lore`, under the shared version, through npm trusted
publishing with provenance. No Bay binary rides on the GitHub release.
`install.sh` and `bay upgrade` refuse a version without provenance.

Every verified push to `main` also publishes a build of the `latest` channel
(#Q6579), `1.8.1-latest.42`: 42 commits after 1.8.0, under npm's `main` tag, for
the machines whose config says `upgrade:channel latest`. `release.yml` publishes
it too, with `channel=latest`, and `scripts/latest-version.ts` names it. So a
commit on `main` is on those machines within minutes, with no release to hold it
back.

## Planning lives in Lore

Decisions, plans and bug reports live in the Lore project **Alepha**
(`https://lore.alepha.app/alepha`, id `1`, slug `alepha`), area `bay`, with the
framework's and Lore's since #E94 (2026-10-27). Every commit names its quest as
`#Q<n>`; record the sha with `quest_commit_add` (or the `lore` CLI). Decisions
go in folios. The project `Bay` (id `75`) is archived: a number it used after
2026-10-01 was renumbered, and folio #F1427 maps the old number to the new one.

## Contracts with the rest of the repository

Nothing here is versioned: Alepha is pre-1.0 and breaking is allowed. When one
of these changes, the other side moves with it.

- **`manifest.json` and the `.tar.zst` archive**, written by `alepha build` and
  `alepha pack` in `../framework`, read by `src/apps/manifest.ts`.
- **The `bay` CLI**, driven over ssh by the framework's `BayAdapter`
  (`../framework/packages/alepha/src/cli/infra-lib/adapters/BayAdapter.ts`)
  through the `bay-control` socket.
- **The names Bay writes itself**, mirrored as `BAY_OWNED_SECRET_KEYS` in the
  framework's `secretKeys.ts`.
- **The machine wire with Lore**: `/ws/machines` frames and the
  `/api/machines/*` actions, typed on both sides by `@lore/core/machine`.
- **Why a resumed ACP chat failed** (`AcpClient.ts`: "could not load the
  session", "no record of the session to resume"), which Lore's
  `ChatSessionResume` reads to start the conversation again.
