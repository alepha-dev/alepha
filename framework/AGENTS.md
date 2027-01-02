# AGENTS.md

Alepha is a convention-driven TypeScript framework for end-to-end type-safe applications. Yarn workspaces monorepo: `packages/*` is the framework, `apps/*` the applications. Docs: https://alepha.dev/llms.txt

For verbose CLI output: `LOG_FORMAT=pretty LOG_LEVEL=trace yarn w @alepha/ui build`.

## The workflow

⚠️ **Lore lands every change (Quest Flow, #E246). Nothing reaches `main` but the fast-forward of Lore's landing job: open no pull request, never merge, and never push to `main`.**

**Which branch** (#E246):

| The work                         | Branch                                  |
| -------------------------------- | --------------------------------------- |
| an epic                          | `e/<n>`, the epic's number              |
| a run of "Work the loose quests" | `b/<8 hex characters>`, one for the run |
| any other quest                  | `q/<n>`, the quest's number             |

A run of "Work the loose quests" puts all its quests on its one `b/` branch, one commit per quest, never one `q/<n>` each. A Lore job's branch is `b/` and the first 8 characters of the job's id; a local session makes its own (`b/$(openssl rand -hex 4)`) and names it when it accepts each quest (`quest_accept`'s `branch`, `lore quest accept --branch`), or Lore looks for each on its `q/<n>`. Never two quests on one `q/` branch.

**One quest is one commit, always**: Lore lands by fast-forward, so `main` receives each quest's commit as it is, and a bad quest is reverted alone. Never squash an epic.

1. **One branch, one worktree.** Cut the branch from the latest main: `git fetch && git worktree add -b <branch> .worktrees/<name> origin/main`, under `.worktrees/` at the repository root (gitignored), never as a sibling folder such as `../alepha-<name>`. Never edit the primary checkout: parallel sessions share it.
2. **One commit per quest, naming it.** Staged by explicit path (never `git add -A`), its message in commit form naming the Lore quest as `#Q<n>` (and the epic as `#E<n>`, in an epic): see "Every commit belongs to a quest". A later fix to a quest goes into that quest's commit, never into the next one's: `git commit --fixup=<sha>` then `GIT_SEQUENCE_EDITOR=: git rebase -i --autosquash origin/main`, and push with `--force-with-lease`.
3. **Verify, then push the branch.** `yarn v` (see "Verifying") is the gate before every push, then `git push -u origin <branch>`. An epic pushes after every quest. Open no pull request.
4. **Leave the landing to Lore.** A quest completed while its branch holds commits `main` lacks reads `landing` (an epic once its last quest is resolved). Five minutes after the last one, Lore's built-in `land` job stacks every landing `e/<n>`, `b/<run>` and `q/<n>` branch onto today's `main` on `lore/land`, verifies the stack once, fixes what goes red, fast-forwards `main` and deletes the branches it landed; that push completes the landing quests and their epics. `lore job land-now` lands without the wait. A branch the job cannot land is skipped, with a comment on its quests, tagged `needs-answer`: fix it on the same branch, remove the tag, and the next landing takes it. Never merge `main` into the branch (rebase it onto `origin/main` when it conflicts), never update it just to catch up with `main` (the landing job does that), and never push to `main`.
5. **Complete the quests on push, never on the landing (#Q3982).** Every quest completes in the turn its commit is pushed, without waiting for the landing (so a quest that depends on it can be accepted), and an epic's last quest too. The landing comes after the turn has ended, and nothing wakes a session on it, so a quest left "for after the landing" stays open. A completed quest is done, not live: Lore reads where it is live from the `#Q` references a deployment's history carries. ⚠️ **Never end a turn with a quest you accepted still open**, unless you are waiting on the user's answer. Do not record the branch's sha, which the landing may replace: the push to `main` records the commit `main` received on each quest it names. Then remove the worktree and delete the local branch.

**Outside contributors' pull requests** stay GitHub's: Verify still runs on every pull request into `main` (`verify.yml`'s `pull_request` trigger), and Lore does not land them. Merging one is the owner's call, on GitHub.

### Small edits get a quest too

Lore lands the branches of landing quests only, so every change, however small, has a quest: a `.gitignore` entry, a typo, a comment or a sentence of this file is filed, accepted and completed like any other, on its own `q/<n>`. Run only the check that can see the change (see "Verifying"), push, and complete the quest.

### Verifying

- `yarn v` (`yarn alepha verify`) is the **inner loop, not the gate**: install, `yarn gen` (the docs generators), `yarn lint`, then typecheck and the four `check:*` audits in parallel, then `test` and `test:broker` (the MQTT contract on Mosquitto). About 3 minutes. **It cannot catch a build failure, an SSR regression, or anything an e2e covers.**
  - Needs Docker running (postgres, redis, versitygw, mosquitto).
  - ⚠️ **It rewrites the generated docs, and fails until you stage them.** `yarn gen` regenerates `docs/2-reference`, `docs/3-packages` and every public package's `README.md` from the JSDoc, and `check:docs` refuses any that differs from the index. A JSDoc change is a two-part commit: review the pages, stage them, run again.
  - One run per machine across every worktree: a second `yarn v` queues, since every run drives the one postgres on 15432. `ALEPHA_NO_EXCLUSIVE=1` bypasses the queue.
  - Skip it when it has nothing to read: nothing for a `.gitignore` line, `yarn lint` for markdown prose (about 6 seconds for everything), plus `yarn check:docs` when the file is a guide or a README with code samples. Never a bare `oxfmt`: with no config file in the repository it formats at 100 columns, where `alepha lint` passes it 80.
- **Verify on `lore/land`** is the real gate: the landing job pushes its stack there, and Verify (`checks`, the `test` shards, `mqtt-broker`, `e2e-apps`, `e2e-a11y` and `e2e-cli`, summed up by `gate (framework)`) runs on it before `main` is fast-forwarded. It runs on outside contributors' pull requests too. There is no full local pipeline, and a pushed `e/`, `b/` or `q/` branch runs nothing by itself.
- `alepha` ships `@redis/client`, `dayjs`, `jose`, `openid-client`, `oauth4webapi`, `s3mini` and `ws` in its own `dist/vendor/<library>/` (#Q6163, #Q6475), one copy each, listed in `VENDORED` (`scripts/build-package.ts`). They are devDependencies, so the public API never names their types: it uses a local interface (`security/interfaces/Jose.ts`, `S3Client`, `OAuthClientConfiguration`, `NodeRedisClient`, `NodeWebSocket`), and the build refuses a declaration or an import that names the package. A new subpath import goes in `VENDORED` too, and so does a new name taken from a CommonJS library (`exports`). `@redis/client` and `ws` are imported with `import()`, on connect and on start, never at the top of a file: Bun uses neither. Upgrading one is an Alepha release: nobody else can.
- `yarn clean` removes generated files and `packages/*/node_modules`, including the `dist` a following command may need. `yarn v` never runs it.
- Every published package's `build` ends in `scripts/check-dts.ts`, which compiles its `dist/**/*.d.ts` without `skipLibCheck` and fails on a name none of them imports. A new package's `build` ends in it too.
- Also: `yarn w <workspace> <command>` (one workspace), `yarn build` (tsdown), `yarn test` (Bun, then Vitest for the `*.node.spec` files), `yarn lint` (oxlint `--fix`, then oxfmt), `yarn typecheck`.

**After a code change: `yarn v`, then push the branch.** Fix a `yarn v` failure before pushing. A green `yarn v` is never reported as "verified". Inside one package, `yarn w <workspace> typecheck` and `yarn w <workspace> test` are cheaper.

### Workspace checks

`yarn check:deps` (depcheck), `check:migrations`, `check:docs` (`../docs/scripts/check-docs.ts`, run in the docs workspace: doc code samples against the source, generated pages against the index, meaningful only after `yarn gen`) and `check:conventions` (`scripts/check-conventions.ts`). The first three fan out to every workspace exposing the script. ⚠️ A root fan-out script must keep at least one workspace exposing it: with none left, `yarn workspaces foreach -Apt run <name>` runs the root's own script, which calls itself, and the recursion filled 48 GB of memory in seconds when `check:i18n` lost its last workspace (#E72). It was removed then; remove the root script with the last workspace that needs it. A new cross-app check follows the same shape: workspace script, root aggregator, and a line in the `verify` command in `scripts/commands.ts`.

### One artifact, N runtimes

- Four commands: `alepha build --runtime node,workerd` (one `dist/`, two slices), `alepha compile --output my-app` (a binary, from the bun slice), `alepha pack` (`<project>-<tag>.tar.zst`), `alepha image --tag` (a container image).
- `dist/` holds `index.<runtime>.js` per slice over `server/<runtime>/`, plus `public/` and `manifest.json`. There is no `index.js`: the manifest is the discovery mechanism.
- ⚠️ **Declared order is the decision.** The first runtime is the primary: `manifest.runtimes[0].runtime`, `dist/package.json`'s `main`, and what a deployer spawns.
- ⚠️ **`--target` is gone.** A `workerd` slice writes the Cloudflare config, `runtime: ["static"]` makes a static site, Docker is `alepha image`.
- The archive root is the contents, not a `dist/` wrapper, and it is zstd with a pinned `windowLog` (25, so 32 MiB). At the default window two slices do not dedup.
- `alepha image` writes its Dockerfile into the app directory, to be committed, and builds with `dist/` as the context. It needs the docker CLI.
- `image:` is a top-level config key, not `build.docker`. `build.cloudflare` stays under `build`.

## Architecture

Hook names follow `namespace[:subject]:verb[:phase]`, with lower camel case
inside each segment. Interceptable operations end in `before` and their later
observers in `after`. Observed operations use `begin`, `success`, `error` and
`end`. Facts use a past participle without a phase, for example
`payments:captured` or `cache:hit`. No `onX` or `beforeX` segment is allowed.
The only bare names are `configure`, `start`, `ready` and `stop`; log entries use
`log:entry`. The explicitly preserved job lifecycle/control family remains
`job:begin`, `job:success`, `job:error`, `job:end` and `job:cancel`.
`check:conventions` checks every `Hooks` declaration, tests and apps included.
Retired framework names fail immediately and name their replacement.

- Primitives carry a `$` prefix (`$action`, `$entity`, `$repository`), services are wired by the DI container (`$inject()`), React hooks are `use` + noun.
- **`alepha`** (`packages/alepha/src/`) exports 50+ sub-modules, imported as `alepha/<module>` (`alepha/server`, `alepha/api/users`).
- **`@alepha/ui`**: Base UI + Tailwind components in twenty-four modules, `src/<module>/` with an `index.ts` barrel each. `@alepha/ui` itself is `src/core`; the subpaths are `form`, `settings`, `table`, `tree`, `markdown`, `markdown-editor` (opt-in CodeMirror 6 editor with optional peer deps), `lightbox`, `shell`, `auth`, `account`, `admin`, `organizations`, `ai`, `swagger` (the API explorer, `$uiSwagger`), the opt-in wrappers `chart`, `command`, `calendar`, `otp`, `resizable`, `sortable`, `view` (the primitives an MCP Apps view may import, which reach no `alepha` module, with `view.css` as its stylesheet), and the catalogues `i18n/en` and `i18n/fr`. Edited in place, no registry. `check:conventions` guards the map: `core` imports no other module, `organizations` only `core`, `form`, `table`, `settings`, `ai` only `core`, `markdown`, `form`, `lightbox` and `markdown-editor` only `core`, `markdown`, the wrappers, `view` and `i18n/*` only `core`, and there is no cycle.
- **`lore`**: the Lore CLI, from the npm package `@alepha/lore` (a root devDependency, so `yarn lore` resolves). CI uses it for `yarn lore releases publish` (`release.yml`) and `yarn lore quality push` (`nightly.yml`), both against project `alepha`. It is the workspace `../lore/packages/@alepha/lore` (`workspace:*`), run from source, as are the `lore()` deploy adapters of `apps/ui`, `apps/examples/shop` and `../docs`: the repository dogfoods the CLI on `main`, so a broken CLI on `main` breaks release, nightly and those deploys.
- Others: `@alepha/commerce`, `@alepha/payments-stripe`, `@alepha/discord`, `@alepha/protobuf`, `@alepha/smtp` (SMTP email, on nodemailer), `@alepha/mqtt` (MQTT 5 client and `$topic` provider), `create-alepha`.

### Deploys

This folder is the framework. Lore (`../lore`) and Bay (`../bay`) sit beside it in the same repository since 2026-10-25 (#Q2765, see the root `AGENTS.md`), with workflows of their own. Every path in this file is relative to `framework/`.

`main` auto-deploys the showcase (`apps/ui`) and the shop example to Cloudflare with no human gate: every push to `main` starts **Deploy** (`deploy.yml`), which ships them after Lore's own deploy, whatever the commit touched; **Verify** (`verify.yml`) ran on that commit's tree first, on the pull request Lore merged. The docs site lives in `../docs` since #Q2766 and deploys the same way (target `docs`) and from **Release**: its framework section is always built from the latest release tag, so `main` never publishes an unreleased API. `yarn gen` and `check:docs` here still run the site's generators, which write this folder's `docs/`. A deploy replaced while waiting by a newer push leaves that commit undeployed; the newer one ships both.

### Lore: the planning memory

Decisions, plans and bug reports for the framework, this repository, live in the **Alepha project, id `1`** (slug `alepha`). Lore's and Bay's work live there too since #E94 (2026-10-27), told apart by area (`lore/*`, `bay`); their old projects `74` and `75` are archived, and folios #F1422 and #F1427 map their renumbered post-split numbers. Projects `2` and `64` are empty shells from the 2026-08-18 merge: never file there. A reference above 1000 in an older note was a Lore number (`n - 1000`); shop feedback carries +2000.

Use Lore over MCP when connected, or via the `lore` CLI (`-p alepha`): every MCP tool maps 1:1 to a CLI command (`project_context` → `lore project context`, `quest_create` → `lore quest create`, etc.).

- Before a non-trivial change, orient with `project_context` (project `1`), then `folio_get` the relevant folios.
- **Folios record decisions, quests record work.** Write a folio (`folio_create` with a good `summary`) whenever a session produces a non-obvious decision or design note.

#### Every commit belongs to a quest

A session that commits works under a quest, named or not, a session started from a suggested task included. A small edit too: Lore lands quest branches only (see "Small edits get a quest too").

1. **Find the quest or file it**: `quest_list` / `quest_get`, else `quest_create` with `accept: true`, a title saying what changes, a description saying why, and an existing `area`.
2. **Accept it before the first commit** (`quest_accept`).
3. **Name it in every commit** as `#Q<n>` and record each sha with `quest_commit_add`.
4. **Complete it in the turn you push it** (`quest_complete`), noting what shipped and what was left out: never "after the landing", which comes once you are gone (see "The workflow", step 5).

One piece of work is one quest, never a quest per commit. **Before raising a background task** (a subagent, worker, or spawned session), file its quest and put its `#Q<n>` in the task's prompt, so the session that takes it accepts that quest instead of filing a second one.

#### Filing folios

⚠️ **Check the pinned folio directory map in `project_context` (or run `directory_list`) before filing** and always pass `directory_shortId` to `folio_create`: never create a folio at the project root. **Top-level directories are subjects, not document types**: `framework/*`, `lore/*`, `bay`, `repository/*`, `reviews`, `agents`, `ideas`, and `archive`. Pick the deepest matching subject directory; only use a parent (`framework` or `lore`) when a folio genuinely spans multiple sub-areas. The kind of document (design, decision, outcome, runbook, review, audit) goes in the `summary`. Never create type-based folders (`specs/`, `plans/`, `prompts/`).

**Lifecycle.** When work ships, the outcome folio survives and the superseded spec or scratchpad moves to `archive`. `folio_delete` is permanent, so nothing is deleted outright, and `archive` is never emptied without being asked.

⚠️ **Session plans and specs are also persisted as folios.** Local plan files (such as gitignored `docs/superpowers/` notes or agent-local artifacts) die with their worktree or session. File them under their subject with a `summary` naming them a plan or a spec: what is being built, the constraints, the decisions taken with their reasons. Update them when the plan changes materially, and mark them done or superseded when the work ships.

## Testing

Specs live in `__tests__/` or co-located as `*.spec.ts`, import `describe`, `it` and the rest from `"vitest"`, and run on **Bun** (#E278): `bun test` runs them as they are. **The file's name says what runs it**, and `yarn test` runs all of it:

| name                                | runs on                                                              |
| ----------------------------------- | -------------------------------------------------------------------- |
| `*.spec.ts(x)`, `*.bun.spec.ts`     | Bun, one process a file. The `.bun` ones are about Bun itself        |
| `*.browser.spec.ts(x)`              | Bun, in jsdom, with the `browser` entries of the packages            |
| `*.node.spec.ts`                    | Vitest on Node.js: a provider, a socket or a process of Node.js only |
| `*.workerd.spec.ts`                 | Bun, which starts a real `workerd`                                   |
| `*.broker.spec.ts`, `*.e2e.spec.ts` | their own commands: `yarn test:broker`, `yarn e2e-cli`               |

- All: `yarn test`. Part of it: `yarn test packages/alepha/src/orm`, any piece of a path, several at once. One test by name: `BUN_TEST_ARGS="-t 'the name'" yarn test <file>`. Coverage: `yarn test --coverage` (lines and functions).
- A workspace has no `test` script and no test config: `test` of `alepha.config.ts`, from `scripts/test-command.ts`, holds the settings of the framework, Lore and docs (services, Paris timezone, timeout), and `vitest.config.ts` is for the `*.node.spec` files alone. Never run `vitest` or `bun test` by hand: without those settings a green run means nothing.
- A spec reaches the runtime's own provider by its abstract name (`ServerProvider`, `DatabaseProvider`), never `NodeHttpServerProvider`. Node.js keeps the specs dedicated to it: write a `*.node.spec.ts` only for code that runs on Node.js alone.
- The Bun is the one the CLI pins (`packages/alepha/assets/tools-bun.json`): the machine's when it is that version, else a copy the command installs.

### Ports

| band                                  | owner                                                                                                                                                                        |
| ------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `3300-3399`                           | dev servers, `dev.port` in `alepha.config.ts`: docs 3302, shop 3305, totp 3307, ui 3308, ssr 3311, 3312 reserved, mobile 3313, calculator 3314, ai 3315, oidc 3316, mcp 3317 |
| `5173+`                               | dev servers with no `dev.port`, and `alepha dev` in multi-app mode (`5173 + index` via `SERVER_PORT`, which **overrides `dev.port`**)                                        |
| `4300-4999`                           | **the suites with a Playwright config, and nothing else**                                                                                                                    |
| `7200-7899`                           | `alepha e2e`, which picks and holds its own port                                                                                                                             |
| `11883` / `15432` / `16379` / `19090` | `compose.yml` test services (mosquitto / postgres / redis / versitygw)                                                                                                       |

⚠️ `check:conventions` reads this table: every dev port must appear in the `3300-3399` row.

An app's browser tests run with `alepha e2e` (#Q6513), configured by the `e2e` key of its `alepha.config.ts`: docs, shop, totp, ai and oidc do. A suite it does not fit keeps a Playwright config (`ui`, `ssr`, `mobile`, Lore's): never write one for a new app without a reason it needs one.

Every Playwright config takes its port from `e2ePort("<app>")` in `scripts/playwright.port.ts`, which binds this repository's registry (`E2E_SLOTS`) to `createE2ePortAllocator` from `alepha/testing/playwright`. The argument is the app name, never a port. Port logic goes in the package, suite names in `E2E_SLOTS`, and a new suite needs a slot or it will not typecheck. The slot derives from the checkout path, so two worktrees never collide, and is bind-tested. `reuseExistingServer` is `false` everywhere: an e2e run must never adopt a dev server. `E2E_PORT` overrides it all.

### Patterns

- `Alepha.create()` handles start/stop in tests. Arrange-Act-Assert, descriptive names, `expect` taken from the test fixture.
- **`describe` + `it`, never a bare `test()` or `it()` at the top level** (`check:conventions`; `e2e/` is exempt, Playwright has no `it`).
- Errors: `expect().toThrow()` and `expect().rejects.toThrow()`. Never `toThrowError` (`check:conventions`).
- **NEVER `vi.mock()` or `vi.spyOn()`** (`check:conventions`, also `vi.doMock`, `vi.useFakeTimers` and `vi.setSystemTime`). Substitute services instead:

```typescript
const alepha = Alepha.create()
  .with({ provide: FileSystemProvider, use: MemoryFileSystemProvider })
  .with({ provide: ShellProvider, use: MemoryShellProvider });
const fs = alepha.inject(MemoryFileSystemProvider);
expect(fs.wasWritten("/path/file.ts")).toBe(true); // also wasWrittenMatching, wasDeleted
expect(alepha.inject(MemoryShellProvider).wasCalled("yarn install")).toBe(true);
```

- Memory providers exist for file system, shell, queue, topic, lock, SMS, file storage, cache and the outbound HTTP client (`MemoryHttpClient`, substituted for `HttpClient`).
- To reach a protected method, subclass it in the spec: `class TestCliProvider extends CliProvider { public testParseFlags = this.parseFlags.bind(this); }`.
- CLI commands: `await alepha.inject(CliProvider).run(cmd.init, { argv: "--react", root: "/project" })`.

## Code conventions

Not obvious from the code, so read them before writing any.

### Core rules

- **Never `Date.now()`**: inject `DateTimeProvider` and call `this.dateTime.nowMillis()`, which makes time testable via `travel()` / `pause()`. Not available inside `alepha/core` or `alepha/datetime`. `travel()` also fires every `$job` cron in the container: assert end state, not call counts.
- **Never throw `Error`**: `AlephaError` (from `"alepha"`) for a plain failure, an `$error` constant for one a caller can act on. **Never write an error class**: declare it with `$error({ name, schema })` or `Parent.extend({ name })` (`check:conventions`).
- **No code outside classes**: no standalone functions or constants in service files, so everything stays substitutable.
- **Prefer `protected` to `private`** where you can, so a subclass or a spec can reach the member. `private` is for the specific cases that need it. No `_` prefix on class members.
- **Never a single-line JSDoc** (`/** text */`): always the multi-line form.
- **One schema per file.** The one exemption is a table filter's `schema`, inline in a `DataTable`'s `filters.fields` record. A schema naming a domain type is imported, never redeclared, and only from a module the browser can load: a `schemas/` file or a UI constant, never an entity or a server barrel (hence `orderStatusSchema.ts` in `@alepha/commerce`).
- Rename files with `git mv`.
- A public API or behavior change updates `docs/1-guides/`. `2-reference` and `3-packages` are generated: fix the JSDoc, never those files.

### Typing traps

- **Schemas are Zod, imported as `z` from `"alepha"`.** There is no `t` export: anything saying `t.text()` is pre-migration and wrong.
- **`z.any()` is not valid** for a `$route` request or response body. Use `z.record(z.text(), z.any())`, with `as any` on the return value.
- **`schema.response` is what serializes.** A field missing from the response schema is dropped silently.
- **`this.alepha.env.*` returns `string | number | boolean`**: coerce with `String()` / `Number()`.
- **`HttpClient.fetch()` without a `schema` returns `{ data: {} }`**: cast `res.data as any` for untyped endpoints.
- **Never augment zod's `GlobalMeta`**: it explodes the type graph. Use `satisfies SchemaControlFn` locally.

### React components

⚠️ In `packages/@alepha/ui/src`, `check:conventions` enforces the component shape, one component per file, the context rule and the busy button. Everywhere else, apps included, they are enforced by review.

- **Surfaces, three rules** (the note above `chrome` in `@alepha/ui`'s `theme.css`, which `styles.css` and `view.css` import): content is `bg-card` (two exceptions, which are the page itself: a `PlateLayout`'s band and body under folder or pill tabs take `bg-background`, and so do, in dark only, the rows of a `DataTable` that fills the page with `flex-1`, outside a card or a dialog); chrome (rails, lists that frame content, headers, toolbars, footers) is `chrome`; a selected item is `bg-hover` with `font-medium`, a hovered one `bg-hover-weak`. Never `bg-background`, `bg-accent` or `bg-muted` to mark a state: `accent` equals `muted` in dark, and `background` is a black hole there. Fields stay `bg-background` with a border. Check a change in light AND dark.
- **Scroll ownership inside `AppShell` / `PlateLayout`**: every view inside `AppShell fill` must have **exactly one** keyboard-focusable vertical scroll container (`tabIndex={0}`). `PlateLayout` uses `overflow-hidden` on its root and scrolls its body by default (`scroll={true}`). Never hardcode `scroll={false}` on a multi-tab `PlateLayout` unless every tab renders its own bounded scroll container (`min-h-0 flex-1 overflow-y-auto`, `AccountPage variant="form"`, or a full-height `DataTable`): key `scroll` per active tab (`scroll={!SELF_SCROLLING_TABS.has(activeRoute)}`), and do not nest `AccountPage variant="form"` inside a scrolling `PlateLayout` (double scrollbar).
- **One component per file.** An extracted inner `Header` of `ParentComponent.tsx` becomes `ParentComponentHeader.tsx`. The exemption is a compound primitive family (`UI_COMPOUND_FILES` in the script, such as `src/core/DropdownMenu.tsx`).
- **File order:** props interface, component, the rest.
- **Arrow functions, never `function`**, and **props never destructured in the parameter list**: `const MyComponent = (props: MyComponentProps) => {}`, with `MyComponentProps` a named exported interface in the same file.
- **No React Context for anything app-wide**: use `$atom` + `useStore`. The exemption is state scoped to a subtree (the parts of one compound component, or what a provider gives its descendants), since an `$atom` holds one value per container. Each such `createContext` carries the marker `Context exemption:` and its reason in the comment directly above it.
- **Inside `@alepha/ui`, imports are relative and name a concrete file** (`../core/Button.tsx`), never `@alepha/ui` or a module's `index.ts`. Outside it, import from the module subpath (`@alepha/ui/admin`), never a file inside. `check:conventions` refuses both.
- **Always a `Control*` for a field** (`<Control select>` / `<ControlSelect>`), never a hand-built picker. `Control` binds to a form field, so a picker with local state becomes a one-field `useForm`: `initialValues` for what the server says, `submitOnChange: true` with `handler` (and `useFormState(form, ["loading"])` for the busy lock) for a control that saves on change with automatic rollback and `ActionErrorToaster` reporting, `onChange` for local-only state, and `useFormValues` where a `useState` was read.
- **A button that starts async work takes `loading={pending}`**: `Button.loading` shows one centred spinner, keeps the label in the layout, sets `aria-busy` and disables the button. `disabled` stays for validity (`!dirty`, `!ready`). No hand-placed `Loader2` beside the label, and no label that changes to "Saving…" while it runs.
- **Never `window.confirm()` / `alert()` / `prompt()`**: `const dialog = useDialog()`, then `await dialog.confirm({ title, description?, confirmLabel?, cancelLabel?, destructive? })` (a `Promise<boolean>`), `dialog.alert(...)` or `dialog.prompt(...)`. The shop's `Layout.tsx` mounts `<DialogProvider>`.

### Calling the API from React

⚠️ No `check:conventions` rule enforces this and none is coming (#E59): this section is the guard. A change that moves one of these rules updates it in the same commit.

- **Every call on a `useClient()` result goes through `useQuery` (a read), `useInfiniteQuery` (a read loaded page by page), `useAction` (a write), `useOptimisticWrite` (an optimistic write without an Undo window, from `@alepha/ui`), `useUndoable` (an optimistic write with an Undo toast), a `useForm` handler, or a `DataTable`'s `fetch` / `summary.fetch`.** Never a `useEffect` with an `alive` flag, never an async function with its own `try/catch` and toast.
- **One `ActionErrorToaster` sits at the app root** (the shop's `Layout.tsx`; a non-`embedded` `AppShell` mounts its own), so a failure is never toasted by hand. A failure that must stay quiet, or that the page shows itself, passes `onError`, which marks it `handled`. A `FormValidationError` whose `path` names a field the form can show is handled already (`ActionErrorPolicy` is the rule every emitter starts from); one the form cannot show (a key of a record, a union variant, an unknown key) is reported unhandled, so it is toasted.
- **The handler takes `(ctx, ...args)`**: `useAction` passes `{ signal }` FIRST, then `run()`'s arguments (`handler: async (_ctx, id: string) => ...`).
- ⚠️ **`run()` never rejects and resolves a `RunResult`**: `{ ok: true, value }`, `{ ok: false, reason: "error", error }`, or `reason: "dropped"` (a run already in flight, a superseded debounce) / `"aborted"` (cancel, unmount, a newer run) / `"cancelled"` (a wrapper hook's user backed out). A throwing listener or `onError` never rejects `run()` either: a throwing `onError` is reported as a second, unhandled `react:action:error`. Branch on it, `if ((await save.run()).ok) close()`, and disable every control of the action on `loading`, page-wide rather than per row. `run` is never an event handler: `onClick={() => save.run()}`, not `onClick={save.run}`.
- **An optimistic update restores its snapshot in the handler's `catch` and rethrows.** `onError` never saw the snapshot, and the rethrow is what reports the failure.
- **An optimistic write the reader should see in the click's own frame uses `useOptimisticWrite` or `useUndoable`, called from the click, not from inside a `useAction`** (#Q3118): `useAction` awaits its `react:action:begin` listeners before the handler runs. `useOptimisticWrite().run({ apply, commit, message? })` changes the screen (in a `DataTable`, `ctx.optimistic.remove` / `.patch`), sends the write at once, rolls back and reports its own failure, and toasts `message` once the server accepted it. `useUndoable().run({ apply, commit, undo? })` adds an Undo toast: with `undo` the write is sent now and Undo sends the inverse; without it the write is HELD until the toast closes, which is the mode for a write with no inverse or a lossy one. A confirm stays only on a delete.
- **A read that a write refreshes has a key**: kebab-case resource, then project id, then anything narrower (`["project-users", projectId]`). The write declares `invalidates`, or calls `useQueryClient().invalidate` when the key needs a handler-only argument.
- **A wrapper hook that owns an interaction returns a `RunResult` too** (`useInviteOrganizationMember`, `useConfirmedAction`, `usePanier`): `reason: "cancelled"` when the user backed out or a local check refused. **A hook whose functions other handlers compose keeps rejecting** (Lore's `useQuestMutations`); its callers run it inside their own `useAction`.
- **A callback whose promise an awaiting consumer needs stays a plain function** (markdown upload hooks, an analytics transport), with its reason in a comment.
- **Never `catch (x: any)`.** Read `.message` through `instanceof Error`. The toast says `error.message`, never a translated "something went wrong" in front of it.

### Router and i18n

- **`router.push("pageName", { params })` or `router.push("/a/path", { query })`** on `useRouter<T>()`, nothing else: a relative path, a bare `?query` or an `https://` URL is refused, and an unknown name throws. Type a dynamic path `` `/${string}` `` (`RouterPath`) where it is produced. There is no `router.navigate()`.
- **A package writes `useRouter<any>()`, never a bare `useRouter()`** (`check:conventions`, #Q3187). An app registers its routers in `Routers` (`declare module "alepha/react/router"`), and a bare `useRouter()` is typed against them, so in a package, whose source every importing app compiles, it would be typed against whichever app compiles it. Apps and specs may rely on the registration.
- **`tr()` and `l()` both return `string`: never wrap either in `String()`.** A helper taking `tr` types it `(key: …) => string` or `I18nProvider<any, any>["tr"]`.
- **`I18nLocalizeOptions` has `date` and `number` only, no `time`**: for date+time pass a dayjs format such as `"lll"` to `date`.
- **A `$route` under `/api` answers** like any other: the `$action` dispatcher does not shadow it (`server/core/__tests__/$route-under-api.spec.ts`). Still, an API endpoint is an `$action`, and a raw `$route` takes a root path, so `/api/*` stays the actions' namespace.

### Repository / query API

- **`{ inArray: [...] }` for SQL `IN`**, not `{ in: [...] }` (`FilterOperators.ts`).
- **`findMany()` accepts** `{ where, limit, offset, orderBy, groupBy, columns, distinct }`: no `sort`, no `size`. **Pagination is `paginate(query, { where }, { count: true })`**, whose query object does take `sort` / `size`.
- **Never pass `undefined` into a where-filter**: `where: { col: undefined }` throws `AlephaError`. Omit the key for an optional filter.

### CLI internals (`packages/alepha/src/cli`)

- **Two Alepha instances.** `this.alepha` is the CLI's own container; the `alepha` passed as an argument is the user's app. Confusing them is the most common CLI bug.
- **Build tasks live in `cli/core/tasks/`**, named `BuildXxxTask`, with no `index.ts` there.
- **`run` (RunnerMethod) is passed to tasks as an argument**, not injected: a task decides whether to call it.
- **`FileSystemProvider` via `$inject`**, never raw `fs/promises`, so tasks stay testable with `MemoryFileSystemProvider`.
