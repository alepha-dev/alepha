# AGENTS.md

This repository holds three products side by side (#Q2765, folio #F1398 of the Alepha project):

| folder       | product                                             | read first            | Lore areas                     |
| ------------ | --------------------------------------------------- | --------------------- | ------------------------------ |
| `framework/` | Alepha, the framework (`alepha`, `@alepha/ui`, ...) | `framework/AGENTS.md` | `alepha/*`, `@alepha/*`, `cli` |
| `lore/`      | Lore, the app, its CLI and its modules              | `lore/AGENTS.md`      | `lore/*`                       |
| `bay/`       | Bay, the application server (`@alepha/bay`, on Bun) | `bay/AGENTS.md`       | `bay`                          |
| `docs/`      | alepha.dev, the site documenting all three          | this file             | `docs`                         |

All three products are planned in ONE Lore project, **Alepha** (`https://lore.alepha.app/alepha`, id `1`), since #E94 (2026-10-27): a quest says which product it is for by its `area`. A change spanning two products takes the area of the one it is for, and names the other in its description. The projects `Lore` (id `74`) and `Bay` (id `75`) are archived; a number either used after 2026-10-01 that project 1 already held was renumbered, and folios #F1422 (Lore) and #F1427 (Bay) map the old number to the new one.

## One install, three checks

- **One Yarn project.** The root `package.json` lists `framework`, `lore`, `bay` and `docs` as workspaces; `framework`, `lore` and `docs` each declare their own `workspaces`, which makes them Yarn **worktrees**, and `bay` is a plain workspace. There is one `yarn.lock` and one `node_modules`, at the root. Never add a `yarn.lock` or a `.yarnrc.yml` under a product.
- **`yarn v` is scoped by the folder you run it in.** Every fan-out uses `yarn workspaces foreach -W` (the current worktree), never `-A`, which would reach every product. `cd framework && yarn v` checks the framework only, `cd lore && yarn v` Lore only.
- **Lore builds on the framework's source.** `alepha` and `@alepha/ui` resolve to `framework/packages/*` by `workspace:*`: there is no vendored copy and no sync. A framework change and the Lore change that needs it land in one commit.
- `resolutions`, `packageManager` and `.yarnrc.yml` exist at the root only: Yarn ignores them anywhere else.
- Bay is a workspace, `@alepha/bay`, TypeScript on Bun (`cd bay && yarn v`). Its tests run with `bun test`, not Vitest.

## CI

Four workflows, in the root `.github/workflows/` (#Q3832): **Verify**, **Deploy**, **Release** and **Nightly**. A product's jobs run their steps in its folder (`defaults.run.working-directory`).

- **Verify** (`verify.yml`) only verifies (#Q3869): every pull request into `main`, once, never a push to `main`. Every run checks every product (`framework-*`, `lore-*`, `bay-check`, `docs-check`), with no detection of what the change touches. Each product ends in its `gate` job, which always reports: the `main` ruleset requires `gate (framework)`, `gate (lore)`, `gate (bay)` and `gate (docs)`, and nothing else (#Q3633). A new job joins its product's gate `needs`, or the ruleset never waits for it, and carries its product's `if`, or it runs on a dispatch narrowed to another product. By hand it takes two inputs: `product` narrows the run (`gh workflow run verify.yml --ref <branch> -f product=framework`), and `deploy`, from `main` only, calls Deploy once every gate is green (`gh workflow run verify.yml --ref main -f deploy=all`); with neither it runs every product and deploys nothing.
- **Deploy** (`deploy.yml`) only deploys (#Q3869): lore.alepha.app (`lore`), ui.alepha.dev and shop.alepha.dev (`framework`), and alepha.dev (`docs`). A push to `main` deploys all of them, whatever the commit touched. Its `verified` job first looks for the green Verify of the pull request Lore merged, whose tree is that commit's (#Q5208): a push nobody verified deploys nothing and the run is red, saying to dispatch Verify with `-f deploy=all`. The order is `lore`, then `docs`, `ui` and `shop` together: the others deploy through Lore with the commit's own `lore` CLI. The three in the middle run at the same time on purpose, as dogfooding: a deploy that fails because Lore was busy is a Lore bug, never a reason to chain them again (#Q3843 did, without finding the cause). alepha.dev documents `main`: every section is built from the commit being deployed, and there is no release pin. By hand, from `main` only, it ships `main` as it stands without looking for a Verify: `gh workflow run deploy.yml --ref main -f target=all` (or `lore`, `framework`, `docs`); never over a Lore migration Verify has not run on `main`. No deploy is ever cancelled. Bay is deployed by no workflow.

**Lore runs on a VPS since 2026-12-17, not on Cloudflare Workers.** lore.alepha.app (and its alias lore.alepha.dev) is the `web` service of the Bay stack `lore/next` on nfo-ovh-vps-3, on Bun, beside the stack's Postgres 17 and Redis 7; uploads stay in R2, and Cloudflare is only the ingress, through the machine's tunnel. The `lore` job deploys it with `bay()` over ssh (`alepha deploy --env next`: the stack keeps the name it had as the Bay rewrite's sandbox, and another name would make a new, empty stack). lore-next.alepha.app no longer exists. The Worker `lore-production` was deleted; its D1 database is a stale copy, never a fallback. The repository variable `LORE_DEPLOY_TARGET` is read by nothing any more.
- **Verify once, then merge** (epic #E213): `main` has no merge queue; its ruleset requires the four `gate (<product>)` checks, and Lore's lander rebase-merges (#Q3706). Lore merges only a pull request whose head holds the tip of `main` (#Q5207): one verified on an older `main` goes to the landing job, which stacks the ready pull requests on today's `main` in one landing pull request and lets Verify run on it. So a pair green alone and red together never reaches `main`, Verify runs once, and the merge leaves the verified tree unchanged: the push that follows starts Deploy, not another Verify.
- **Nightly** (`nightly.yml`): every product's Verify, then the coverage the Quality tab reads, pushed to Lore, Lore's whole suite on Postgres, and the CLI on Windows.

**Setup** (`.github/actions/setup`) restores every `node_modules` folder from a cache keyed on `yarn.lock`, and installs only on a miss (#Q3883). A hit skips the install that refuses a stale lockfile, so the three checks jobs run that refusal themselves (`check-lockfile`). One job per workflow saves the cache (`save-cache`): `framework-checks` in Verify, `lore` in Deploy, whose run on `main` writes the copy every pull request reads. A workspace anywhere but one or two levels under a product's `apps/` or `packages/` needs its `node_modules` added to the action's paths; the saving job fails until it is.

**A flaky deploy on `main`**: "Re-run failed jobs" on the Deploy run reruns it. Read the app's `/version` first: a red deploy job may have deployed.

**Release writes nothing to `main`** (#Q3640): it is tag-driven, so it dispatches no Verify and no deploy either, because the commit it tags was verified and deployed when it landed.

**One release for everything** (#Q2776): `release.yml`, dispatched by hand, gives the framework, Lore and Bay one version and one bare `x.y.z` tag. The version is the latest release tag plus the bump, set in the published `package.json` files on the runner only and never committed: the `version` fields on `main` are not the released version, the tag is. It publishes the framework's packages, `@alepha/lore` and `@alepha/bay` to npm (trusted publishing names `release.yml` for all of them), pushes `ghcr.io/alepha-dev/lore`, creates the GitHub release (no Bay binary rides on it), publishes the Lore release of that version in projects `alepha`, `lore` and `bay`, and deploys alepha.dev again, so its changelog lists the new release. The release notes are the Lore release (alepha.dev/changelog reads them too); there is no `CHANGELOG.md`. The one thing it pushes is the tag. `dry_run: true` runs every check and build and publishes nothing, listing what would have shipped in the run summary: `gh workflow run release.yml --ref main -f dry_run=true`.

A step's own `working-directory` is relative to the repository root, so it names the product folder (`framework/apps/ui`).

## The workflow

The framework's rules apply to the whole repository (#Q3706): one pull request for an epic, one for a run of loose quests, one per quest otherwise; one commit per quest, staged by explicit path and naming its quest as `#Q<n>`; every pull request opened ready and landed by **Lore's lander, the only merger** (#Q5201): it rebase-merges it once Verify is green on a head holding the tip of `main`, so CI runs before the merge and `main` receives one commit per quest. A session never merges: no `gh pr merge`, no auto-merge. Nothing is pushed to `main` directly. A worktree goes under `.worktrees/<name>` at the repository root, never in a sibling folder of the checkout. See "The workflow" in `framework/AGENTS.md`.

## What the repository may name

The repository is public. Two rules hold in every file, in every product (#Q3117):

- **Never name an external project.** No app, client or side project outside this repository appears anywhere: not in docs, JSDoc, comments, CLI help, error messages, UI strings, test names or fixtures, AGENTS.md files or workflow comments. Lore, Bay and Alepha are the only projects that may be named. Say what the case is instead ("a downstream app", "a multi-tenant app", "a point-of-sale app"), and use neutral slugs in examples and fixtures (`acme`, `myapp`, `crm`, `example.app`), never a real project's name, domain or tenant.
- **Lore references stay out of user docs.** `#Q`, `#E`, `#F`, `Q2607`, "epic E9" and links to `lore.alepha.app/alepha/{quests,epics,folios}` are welcome in code comments and commit messages, and never in what a user reads as documentation: the guides under every product's `docs/`, README files, and the JSDoc that generates `framework/docs/2-reference` and `framework/docs/3-packages`. Lore's own guides may show the `#Q12` syntax, since documenting it is their subject. Internal planning (who reserved what, which epic gates which) is not user documentation either, with or without a number.
