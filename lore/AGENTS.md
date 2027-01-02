# AGENTS.md

**Alepha Lore**: the planning memory, telemetry sink and deploy chain for Alepha applications, at `lore.alepha.app`. This repository holds the app (`apps/lore`, read `apps/lore/AGENTS.md` before working on it), its private modules (`packages/@lore/*`, see the layout below), its CLI and client (`packages/@alepha/lore`, published to npm), and the end-to-end suites that drive built artefacts (`apps/e2e`).

It left the Alepha monorepo on 2026-10-01 (epic #E72 of the Alepha project) and came back on 2026-10-25 (#Q2765 there), as `lore/` beside `framework/` and `bay/`. Read the root `AGENTS.md` first. Every path in this file is relative to `lore/`.

## Layout: packages are modules, apps are executables

`packages/*` holds Alepha modules; `apps/*` holds executables. Lore lives in seven private packages, loaded as source with no build step, and `apps/lore` is the executable that composes them (#E75, folio #F1356). Each package documents itself in its own `AGENTS.md`, read before working on it: [`@lore/core`](packages/@lore/core/AGENTS.md), [`@lore/plan`](packages/@lore/plan/AGENTS.md), [`@lore/remember`](packages/@lore/remember/AGENTS.md), [`@lore/ship`](packages/@lore/ship/AGENTS.md), [`@lore/plan-requirements`](packages/@lore/plan-requirements/AGENTS.md), [`@lore/chat`](packages/@lore/chat/AGENTS.md), [`@lore/prompts`](packages/@lore/prompts/AGENTS.md).

| package                   | is                  | owns                                                                                                                                                                                                                                                              |
| ------------------------- | ------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `@lore/core`              | the glue            | projects, capabilities, ranks and permissions, notifications, audits, the resource registry and its link graph, search, dashboard, reports, the prompt contract, the web shell, every registry                                                                    |
| `@lore/plan`              | Lore as Jira        | quests, epics, releases, areas, kanban, feedback                                                                                                                                                                                                                  |
| `@lore/remember`          | Lore as Obsidian    | folios, directories, attachments, revisions, names                                                                                                                                                                                                                |
| `@lore/ship`              | Lore as Vercel      | apps, telemetry, deployments, stacks                                                                                                                                                                                                                              |
| `@lore/plan-requirements` | Plan's Requirements | personas, use cases, requirements and their runs (#E153): an option of Plan, in a package of its own because it reaches Ship and Remember                                                                                                                         |
| `@lore/chat`              | Lore Chat           | project rooms, their members and messages, the live socket and the Chat page (#E161): the fifth capability, `chat`                                                                                                                                                |
| `@lore/prompts`           | Lore Prompts        | the prompt engine, its triggers and pins, agent jobs' start and their pages, agent hosts (#E175): the capability `prompts`, on in a new project. Core keeps the contract it fills: `PromptRegistry` and its schemas, the host jobs, `AgentJobs` and the web slots |

Each package exports `./api`, `./mcp`, `./web` and `./schemas` (core also `./view`, `./testing`, `./testing/machines` and `./testing/view`), and declares three modules, `Lore<Pkg>Api`, `Lore<Pkg>Mcp` and `Lore<Pkg>Web`, registered by `apps/lore`'s entries after every entry-level substitution, core first; the entries are the only place they meet. Scenario specs boot them the same way, through `bootLore()` in `apps/lore/test/fixtures/bootLore.ts`. `./web` is registered by BOTH entries.

⚠️ **The rule** (`check:conventions`, graph table in `scripts/conventions/lore-package-graph.ts`):

```
core <- plan
core <- remember
core <- ship
core, plan, remember, ship <- plan-requirements
core <- chat
core <- prompts
```

- A feature module never imports another, `plan-requirements` excepted: Plan's Requirements imports Plan, Remember and Ship, and none of them imports it. A feature spanning two goes through a core registry or a core link (an epic files folios, an error is forwarded to a quest, a release lists its artifacts).
- `./web` imports another package's `./api` or `./mcp` as `import type` only; runtime values come from `./schemas` or `./web`.
- No deep import past `exports`, no import of `apps/*` (nor of `lore`), no `@/` inside a package.
- **A view an MCP host shows (`$tool({ ui: { view } })`) lives in `src/view/` of its package** (#E275), and what the views share in `@lore/core/view`: a read that keeps itself fresh (`useLoreRead`, `LoreView`), `OpenInLore`, `AskFirstButton`, the clock. It is one HTML document sent whole on each read, so a file of `src/view/` imports at run time a closed list: `react`, `alepha/mcp/view`, `@alepha/ui/view` and its `view.css`, `lucide-react`, `react-markdown`, `remark-gfm`, `@lore/<package>/view` along the graph, and files of its own package outside `src/api`, `src/mcp` and the `src/schemas` barrel (it brings Zod). Everything else is `import type`. `src/api` and `src/mcp` reach `src/view/` through `import()` only, inside a tool's `ui.view`. The check reads a file's own imports: what one brings through another is caught by the weight limit in `apps/e2e/web`. Its spec is a `*.browser.spec.tsx` on `FakeViewHost` (`@lore/core/testing/view`), which plays Claude.

## Chat: rules a change must keep

`@lore/chat` (#E161, design folio #F1528) holds project rooms, their messages and the live socket. Three rules, each enforced in code, outlive any page:

- **The database is the source of truth.** A socket frame is a hint: every frame is addressed by the server to the members allowed to see the room at that moment (`ChatAudience`, one socket per member), and a page refetches over HTTP on every reconnection, and on a first connection that was slow to come.
- **A private room does not exist for a non-member**: not in a list or the jump list, not by its URL (404), not in a file (`ChatFileAccess` answers 404), not in a notification (a mention resolves only against the room's audience), not over MCP or the CLI, not for the agent. No room is a spotlight source: search sources never learn who asks.
- **The agent is pinned to the room's project in code.** Every chat conversation (rooms and assistant panel hidden personal rooms) runs on the project's Agent host in the `chat` lane via `ChatHostSessions` (#E202), authenticated with a short-lived chat-scoped job key (`JobKeyService`, pinned to the room's project and member, narrowed to its bot's tools in `mcp:tool:list:before` and `mcp:tool:call:begin`). A bot may call every MCP tool its member's rank allows (#Q5896): there is no exclusion list, and a guard that refuses a job key lets `JobKeyService.isChatCall(key)` through. A call to a tool declaring `destructiveHint: true` (every tool that deletes, removes or revokes, pinned by `mcp-destructive-hints.spec.ts`) is held server-side in `chat_pending_calls` (`ChatPendingCallService`) until the mentioner approves; one that only previews without `confirm` (`ChatToolPolicy.PREVIEWS_WITHOUT_CONFIRM`, #Q6452) is held once it passes it. Every other write runs at once under the member's rank; `JobKeyService.chatCall()` names the chat's current call, which lets `refuseJobKey` / `chainAllows` tell a chat agent's call apart from any other job key's. A tool whose answer carries a credential calls `JobKeyService.answersCredential(...)` before it answers, and `ChatCredentials` hides the value in the room's messages, cards and tool trace. Other members' messages reach the model inside `<room-messages>` as quoted data, never as instructions.

`BotUiRegistry` (web) lets the app lend the assistant's tool labels and write cards to room answers (`LoreAssistantShell`). `@lore/chat` never imports `@lore/prompts` or `@lore/remember`: cross-package seams go through core ports (`AgentMemoryFolioPort`, `ChatRoomPosts`, `ChatSkillDirectory`).

## The framework is `../framework`

`alepha` and `@alepha/ui` resolve to `../framework/packages/alepha` and `../framework/packages/@alepha/ui` by `workspace:*`, as source, through the one root install. There is no vendored copy and no sync.

- A Lore change that needs a framework change makes both, in one commit, under one quest. Alepha has near-zero training data: read `../framework/packages/alepha/src` as the authority on its API.
- `yarn v` here checks Lore only (`foreach -W`). A framework change is checked by `cd ../framework && yarn v` as well, and CI runs both.
- **After a framework change the sigil or the client depends on, republish `@alepha/lore`**: hosts run the sigil on their own `alepha`.

## The workflow

⚠️ **Lore lands every change (Quest Flow, #E246). Nothing reaches `main` but the fast-forward of Lore's landing job.**

The repository's workflow is "The workflow" in `../framework/AGENTS.md`: an epic on its branch `e/<n>`, a run of loose quests on its one `b/<8 hex characters>`, any other quest on its own `q/<n>`, a small edit included; one commit per quest, naming its `#Q<n>`; `yarn v` green, then the branch pushed, with no pull request, and the quest completed on push. Lore's landing job stacks the landing branches on `lore/land`, verifies once and fast-forwards `main`, which records on each quest the commit `main` received. A worktree goes under `.worktrees/` at the repository root, never in a sibling folder such as `../alepha-<name>`.

Every push to `lore/land` (the landing job's stack) and every outside contributor's pull request runs Lore's jobs of **Verify** (`.github/workflows/verify.yml` at the root: `lore-checks`, the `lore-test`, `lore-test-postgres` and `lore-e2e` shards, `lore-e2e-cli`, `lore-docker`, closed by `gate (lore)`); Lore does not land a pull request.

⚠️ **`main` deploys to production with no human gate.** Every push to `main` (the landing job's fast-forward) starts **Deploy** (`deploy.yml`), whose job `lore` deploys the Bay stack `lore/next` on nfo-ovh-vps-3 (lore.alepha.app, on Bun and Postgres since 2026-12-17), unless the repository variable `LORE_DEPLOY`, the kill switch, is set to anything but `true`. A deploy whose commit carries a Postgres migration dumps production's database first, and Bay's scheduled stack-service backup policy dumps it hourly under tiered retention: read "Migration safety on SQLite" in `apps/lore/AGENTS.md` before pushing a migration.

**A hotfix can skip the wait** (#Q2707): `gh workflow run deploy.yml --ref main -f target=lore` (or `-f target=all`, which also ships the framework apps and the docs) deploys main as it stands, without looking for a Verify. Use it only when every commit main holds beyond the last deploy was green on its own branch, and never when one of them carries a migration. A dispatch from any other ref is skipped.

### Verifying

- `yarn v` (`yarn alepha verify`) runs what CI runs, the Docker image aside: install, lint, then typecheck and the audits (`check:deps`, `check:conventions`, `check:i18n`, `check:migrations`), `yarn test`, `yarn build`, `yarn e2e` and `yarn e2e-cli`. The installed Bay's suite is apart (`yarn e2e-machine`): it needs Linux, Docker and a network. No service is needed: every spec runs on SQLite.
- `yarn v --fast` is the **inner loop**: it stops after `yarn test`, so it cannot catch a build failure, an SSR regression or anything an e2e covers.
- `yarn test apps/lore` or `yarn test packages/@lore/plan` for one workspace, `yarn test folio-file` for one file: any piece of a path, from `lore/`.
- The end-to-end suites live in `apps/e2e` (#Q2628, read `apps/e2e/AGENTS.md`): `web/` is the Playwright suite (`yarn e2e`, or `yarn w e2e web <spec>` for one file) and `cli/` the CLI suite (`yarn e2e-cli`) plus the installed Bay one (`yarn e2e-machine`). Both drive built artefacts and import no `apps/lore/src`: `yarn e2e` needs `yarn w lore build` first (each worker starts `apps/lore/dist`), and `yarn e2e-cli` needs `yarn build`.

### Releasing

Lore ships in the repository's one release (#Q2776): `release.yml` at the root sets `apps/lore` and `@alepha/lore` to the release version on its runner (never committed, #Q3640), publishes the package to npm (trusted publishing, which names `release.yml`), pushes `ghcr.io/alepha-dev/lore`, records the artifact and image in project `alepha`, and publishes the Lore release of that version there, all under one bare `x.y.z` tag. The changelog is Lore's own release feature: the quests attached to the release.

## Production logs

A machine command's life is logged on both sides, by its id (#Q5141), so one id finds it whole: Lore's in its app logs on nfo-ovh-vps-3 (below), Bay's in `journalctl -u bay` on the machine. Ids, statuses, steps and reasons only, never a payload, a prompt or a secret.

| side | level | line                                               | fields                                                       |
| ---- | ----- | -------------------------------------------------- | ------------------------------------------------------------ |
| Lore | info  | `Machine command enqueued`                         | `commandId`, `kind`, `machineId`, `pushed`                   |
| Lore | info  | `Machine command withdrawn`                        | `commandId`, `reason`                                        |
| Lore | info  | `Machine ack`                                      | `commandId`, `kind`, `machineId`, `status`, `step`, `reason` |
| Lore | warn  | `Machine ack ignored`                              | `commandId`, `machineId`, `status`, `step`, `why`            |
| Lore | info  | `Host job transition`                              | `jobId`, `machineId`, `from`, `to`, `commandId`, `reason`    |
| Lore | warn  | `A job-run command moved, and no job follows it`   | `commandId`, `machineId`, `status`, `step`, `jobId`          |
| Lore | warn  | `A running job's command had already ended`        | `jobId`, `commandId`, `commandStatus`, `step` (the sweep)    |
| Bay  | info  | `Command received` / `Command received again, ...` | `id`, `kind`                                                 |
| Bay  | info  | `Command ack sent` (warn when `failed`)            | `id`, `kind`, `status`, `step`, `reason`                     |
| Bay  | warn  | `The job's pull failed`                            | `id`, `route`, `status` (none on a network error), `message` |

lore.alepha.app is the app `lore.web/next` of the Bay stack `lore/next` on nfo-ovh-vps-3 (`ssh ubuntu@51.255.160.17`). Read its logs there, one JSON line each:

```bash
sudo bay apps logs lore.web/next --lines 1000 | grep <id>
```

- It runs several replicas: each line is prefixed with its replica (`[#1]`), and `--replica <n>` reads one. Docker keeps three 10 MB files per container, so the window is hours on a busy day, not days.
- `sudo bay stacks list` shows the stack's services (`web`, `db` on Postgres 17, `redis` on Redis 7) and their state; `journalctl -u bay` is Bay's own side of a machine command.

## Lore: the planning memory

Decisions, plans and bug reports live in the Lore project **Alepha** (`https://lore.alepha.app/alepha`, project id `1`, slug `alepha`), with the framework's and Bay's: one project since #E94 (2026-10-27), each product told apart by its quests' `area` (`lore/*` for Lore). Projects `Lore` (id `74`) and `Bay` (id `75`) are archived; a number they used after 2026-10-01 that project 1 already held was renumbered, and folio #F1422 maps the old number to the new one.

Use Lore over MCP when connected, or via the `lore` CLI (`-p alepha`), which has 1:1 parity with MCP (`quest_create` → `lore quest create`).

- Before a non-trivial change, orient with `project_context` (project `1`), then `folio_get` the relevant folios.
- **Folios record decisions, quests record work.** Write a folio whenever a session produces a non-obvious decision.
- **Every commit belongs to a quest**, a small edit included: find or file it (`quest_create` with an existing `area`), accept it before the first commit, name it as `#Q<n>` in every commit, and complete it in the turn its commit is pushed, never "after the landing" (`framework/AGENTS.md`, "The workflow", step 5). The landing records the sha `main` received.

### MCP and the CLI

⚠️ **MCP must never do more than the `lore` CLI.** The CLI may do more, because some things are not possible over MCP (file uploads go through `lore attachments push`), but an agent without MCP has to be able to do everything an agent with it can.

- A new or extended `$tool` lands with its `$command` in the same change, named by the rule the help teaches: `quest_create` is `lore quest create`. A flag follows its tool's param.
- `apps/lore/test/mcp-cli-parity.spec.ts` resolves every tool to a command and every param to a flag, by name. A param with no flag says why in `NOT_A_FLAG`. `GAPS`, the debt this rule was written over, is empty since #Q3027 and stays that way.
- A command calls existing actions over `$client` (#F1264). A tool's aggregates, made for a model's context, are not reproduced.

## The guides

Lore's user documentation is `docs/`, published at `alepha.dev/lore/docs/<slug>` by the docs site at the repository root. It is written for a person using Lore in a browser (#Q3492).

- **One folder per thing the reader is doing**: `1-start`, `2-project`, `3-plan`, `4-remember`, `5-build`, `6-ship`, `7-agents`, `8-reference` (Lore's four pillars side by side, in `3` to `6`). A page's slug is its folder and file name without their order prefixes, joined by a dash: `3-plan/1-quests.md` is `plan-quests`. Pre-v1, a slug may change without a redirect; every link to it changes in the same commit.
- **A page leads with the browser**: what the thing is for, then the screens in the order a person meets them, with labels as the UI spells them. The command line and agents come last, under `## From the command line` and `## From an agent`, and the full lists live in `8-reference`.
- **Lore stands on its own.** Never write that Lore needs Alepha. Telemetry and app deploys need an app built with Alepha, and their pages say so once, as a fact about the feature.
- **No page of the app links to a guide** (#Q6659): an empty state, a settings section or a dialog says what it needs in one short sentence, or nothing. Only the public home page (`HomeWelcome.tsx`) and the guides a bot links in its answers (`AssistantReplyLink.tsx`) do.
- ⚠️ **Screenshots never come from a real instance.** They are taken on a local Lore (`bun dist` on its own port and data directory) seeded with a fictional project, `Acme`, at 1440x900, once per theme: `docs/public/screenshots/lore/<name>-light.png` and `<name>-dark.png`. A guide references the light one, `![alt](/screenshots/lore/<name>-light.png)`, and the site emits both and shows the one matching the theme.

## Testing

Specs import from `"vitest"` and run on Bun, `*.browser.spec.ts(x)` in jsdom (see "Testing" in `framework/AGENTS.md`). They live in `__tests__/` or `test/`, or co-located as `*.spec.ts`. The settings are `test` of `alepha.config.ts`, with `DATABASE_URL: ":memory:"`: Lore's specs reach no test service.

E2E ports come from `e2ePort` / `e2eWorkerPort` in `framework/scripts/playwright.port.ts` (the 4300-4999 band, derived from the checkout path, bind-tested). Lore's dev server is on 3303.

### Patterns

- `Alepha.create()` handles start/stop in tests. Arrange-Act-Assert, descriptive names, `expect` taken from the test fixture.
- **`describe` + `it`, never a bare `test()` or `it()` at the top level** (`check:conventions`; `apps/e2e` is exempt, Playwright has no `it`).
- Errors: `expect().toThrow()` and `expect().rejects.toThrow()`. Never `toThrowError` (`check:conventions`).
- **NEVER `vi.mock()` or `vi.spyOn()`.** Substitute services instead:

```typescript
const alepha = Alepha.create()
  .with({ provide: FileSystemProvider, use: MemoryFileSystemProvider })
  .with({ provide: ShellProvider, use: MemoryShellProvider });
const fs = alepha.inject(MemoryFileSystemProvider);
expect(fs.wasWritten("/path/file.ts")).toBe(true); // also wasWrittenMatching, wasDeleted
expect(alepha.inject(MemoryShellProvider).wasCalled("yarn install")).toBe(true);
```

- Memory providers exist for file system, shell, queue, topic, lock, SMS, file storage and cache.
- To reach a protected method, subclass it in the spec: `class TestCliProvider extends CliProvider { public testParseFlags = this.parseFlags.bind(this); }`.
- CLI commands: `await alepha.inject(CliProvider).run(cmd.init, { argv: "--react", root: "/project" })`.

## Code conventions

Not obvious from the code, so read them before writing any.

### Core rules

`alepha check` enforces the first three, and `describe` + `it`, no `vi.mock` and no error class, over the whole of `lore/` through `yarn check:conventions` (run by `yarn v` and by Verify). A genuine exception carries `// alepha-allow <rule>: <reason>` on the line above it; `npx alepha check --list` prints the rules.

- **Never `Date.now()`**: inject `DateTimeProvider` and call `this.dateTime.nowMillis()`, which makes time testable via `travel()` / `pause()`. Not available inside `alepha/core` or `alepha/datetime`. `travel()` also fires every `$job` cron in the container: assert end state, not call counts.
- **Never throw `Error`**: always `AlephaError` (from `"alepha"`).
- **No code outside classes**: no standalone functions or constants in service files, so everything stays substitutable.
- **Never `private`**, always `protected`. No `_` prefix on class members.
- **Never a single-line JSDoc** (`/** text */`): always the multi-line form.
- **One schema per file.** Exemptions: a table filter's `schema` inline in a `DataTable`'s `filters.fields` record; MCP tool-schema family barrels (`src/mcp/schemas/*Schemas.ts`), where each tool's params/result pair is one contract; and machine wire-frame barrels, where a protocol's frame shapes form one discriminated union. A schema naming a domain type is imported, never redeclared, and only from a module the browser can load: a `schemas/` file or a UI constant, never an entity or a server barrel.
- Rename files with `git mv`.

### Controllers stay pure

A class holding an `$action`, a `$page` or a `$tool` is created on its first request in production, which is what keeps a cold start cheap, as long as it is pure. `test/pure-controllers.spec.ts` fails, naming the class and the reason, the day one is not. Three rules keep them pure:

- **No hook in a controller**, and no other primitive that acts at boot (`$storage`, `$permission`, `$head`, `$job`, ...). It goes on a class the module lists, as `CoreWebBoot` and the `*Buckets` classes do.
- **A service resolves a controller where it calls it**, with `this.alepha.inject(QuestController)`, never as a field: a field makes the controller injected by a service, so created at boot.
- **A module registers a controller with `services` or `alepha.with`**, never `alepha.inject` in `register`, which returns the instance and so always creates it.

### Typing traps

- **Schemas are Zod, imported as `z` from `"alepha"`.** There is no `t` export: anything saying `t.text()` is pre-migration and wrong.
- **`z.any()` is not valid** for a `$route` request or response body. Use `z.record(z.text(), z.any())`, with `as any` on the return value.
- **`schema.response` is what serializes.** A field missing from the response schema is dropped silently.
- **`this.alepha.env.*` returns `string | number | boolean`**: coerce with `String()` / `Number()`.
- **`HttpClient.fetch()` without a `schema` returns `{ data: {} }`**: cast `res.data as any` for untyped endpoints.
- **Never augment zod's `GlobalMeta`**: it explodes the type graph. Use `satisfies SchemaControlFn` locally.

### React components

`yarn check:conventions` enforces arrow components, non-destructured `props: <Name>Props` exported in the same file, one component per file, `Context exemption:` comments on `createContext`, `loading` on busy `<Button>` controls, and hover/focus/highlighted/selected surface tokens (`bg-hover` / `bg-hover-weak`, never `bg-accent` or `bg-muted`). `alepha check` enforces no `window.confirm()` / `alert()` / `prompt()`. The remaining layout and control rules below are enforced by review.

- **Surfaces, three rules** (the note above `chrome` in `@alepha/ui`'s `theme.css`): content is `bg-card` (two exceptions, which are the page itself: a `PlateLayout`'s body under folder or pill tabs takes `bg-background`, with its cards on top, and so do, in dark only, the rows of a `DataTable` that fills the page with `flex-1`, outside a card or a dialog); chrome (rails, lists that frame content, headers, toolbars, footers) is `chrome`; a selected item is `bg-hover` with `font-medium`, a hovered one `bg-hover-weak`. Never `bg-background`, `bg-accent` or `bg-muted` to mark a state: `accent` equals `muted` in dark, and `background` is a black hole there. Fields stay `bg-background` with a border, the chat's message box aside (`ChatInput`, `bg-card` in light, #Q6835). Check a change in light AND dark.
- **A table that is the whole of a tab, or of a page, takes its full width (#Q6848)**: no padding around it, no card, and `DataTable`'s `flat`, which drops its frame. It sits in a plain `flex min-h-0 flex-1 flex-col`, not in `AccountPage`, which pads and is for the account pages. What shows in place of the table (loading, an error) keeps a padding of its own, and a table that is a card, titled and only as tall as its rows (App > Environment), keeps its frame and the padding around it.
- **The top of a page is a 48px header on the card surface, the same on every page, then its tabs where it has some, on that surface too with no line between (#Q6849)** (#Q6660). A page with tabs is a `PlateLayout` that passes NO `tabsVariant`: the theme says how tabs look (`tabs` in `ThemesProvider`, #Q6758), folder tabs under every theme but Neutral, which has the slim pill bar, and a custom theme keeps its base's (`ThemeBases`). So look at a page with tabs under both. Its facts and its actions go in `tabsActions`, at the end of the tab bar, and take a line of their own where they do not fit, and it draws no band repeating the breadcrumb (`title` gives it its heading). Two views of one thing are tabs too (`QuestsPlate`: List and Board). The section's icon before the breadcrumb is its sidebar entry's. A page that is one table draws it `flat` with no padding around it, so it meets the header; a page of cards, a form or prose keeps `p-4`. Forest, Lavandula and Winter draw a plant in its top right corner (`--lore-corner` in `main.css`, #Q6877): it is the background of the header and of the tab band, so neither may be given one of its own.
- **Scroll ownership inside `AppShell` / `PlateLayout`** (#Q5657): every tab inside `AppShell fill` must have **exactly one** keyboard-focusable vertical scroll container (`tabIndex={0}`), with neither bottom clipping nor double scrollbars. `PlateLayout` puts `overflow-hidden` on its root and scrolls its body by default (`scroll={true}`). Never hardcode `scroll={false}` on a multi-tab `PlateLayout` unless every tab owns its own bounded scroller (`AccountPage variant="form"` or a full-height `flat` `DataTable`); key `scroll` by the active tab instead (`scroll={!SELF_SCROLLING_TABS.has(activeRoute)}`). `ProjectSettingsBody` is a plain non-scrolling column that always requires a scrolling parent (`PlateLayout` with `scroll={true}`).
- **One component per file.** An extracted inner `Header` of `ParentComponent.tsx` becomes `ParentComponentHeader.tsx`. The exemption is a compound family whose parts only make sense together.
- **File order:** props interface, component, the rest.
- **Arrow functions, never `function`**, and **props never destructured in the parameter list**: `const MyComponent = (props: MyComponentProps) => {}`, with `MyComponentProps` a named exported interface in the same file.
- **No React Context for anything app-wide**: use `$atom` + `useStore`. The exemption is state scoped to a subtree (the parts of one compound component, or what a provider gives its descendants), since an `$atom` holds one value per container. Each such `createContext` carries the marker `Context exemption:` and its reason in the comment directly above it.
- **Import `@alepha/ui` from its module subpath** (`@alepha/ui/admin`), never a file inside it.
- **Always a `Control*` for a field** (`<Control select>` / `<ControlSelect>`), never a hand-built picker. `Control` binds to a form field, so a picker with local state becomes a one-field `useForm`: `initialValues` for what the server says, `submitOnChange: true` with `handler` (and `useFormState(form, ["loading"])` for the busy lock) for a control that saves on change with automatic rollback and `ActionErrorToaster` reporting, `onChange` for local-only state, and `useFormValues` where a `useState` was read.
- **Never `window.confirm()` / `alert()` / `prompt()`**: `const dialog = useDialog()`, then `await dialog.confirm({ title, description?, confirmLabel?, cancelLabel?, destructive? })` (a `Promise<boolean>`), `dialog.alert(...)` or `dialog.prompt(...)`. Lore's `Layout.tsx` mounts `<DialogProvider>`.

### Calling the API from React

⚠️ No `check:conventions` rule enforces this and none is coming (#E59): this section is the guard. A change that moves one of these rules updates it in the same commit.

- **Every call on a `useClient()` result goes through `useQuery` (a read), `useInfiniteQuery` (a read loaded page by page), `useAction` (a write), `useOptimisticWrite` (an optimistic write, from `@alepha/ui`), a `useForm` handler, or a `DataTable`'s `fetch` / `summary.fetch`.** Never a `useEffect` with an `alive` flag, never an async function with its own `try/catch` and toast.
- **One `ActionErrorToaster` sits at the app root** (Lore's `Layout.tsx`; a non-`embedded` `AppShell` mounts its own), so a failure is never toasted by hand. A failure that must stay quiet, or that the page shows itself, passes `onError`, which marks it `handled`. A `FormValidationError` with a field `path` is handled already.
- ⚠️ **`run()` returns a `RunResult`: `{ ok: true, value }` on success, or `{ ok: false, reason }` on error, cancellation or a dropped call.** Disable every control of the action on `loading`, page-wide rather than per row. The one exception is a list whose items each take their own answer in place, the epic's Review tab (#Q4510): only the item answered shows it, and an answer given meanwhile waits its turn in a queue rather than being dropped. Put follow-ups inside the handler, or branch on `(await save.run()).ok` before closing.
- ⚠️ **`useAction` passes its `ActionContext` first, then the arguments supplied to `run()`.** Use `handler: async ({ signal }, id) => ...`, or `_context` when unused. Type the hook explicitly (`useAction<[id: string], boolean>`).
- **An optimistic update restores its snapshot in the handler's `catch` and rethrows.** `onError` never saw the snapshot, and the rethrow is what reports the failure.
- **An optimistic write the reader should see in the click's own frame uses `useOptimisticWrite` (`@alepha/ui`), called from the click, not from inside a `useAction`** (#Q3118): `useAction` awaits its `react:action:begin` listeners before the handler runs. `run({ apply, commit, message? })` changes the screen (in a `DataTable`, `ctx.optimistic.remove` / `.patch`), sends the write at once, rolls back and reports its own failure, and toasts `message` once the server accepted it. Lore never uses `useUndoable`'s Undo toast: nobody clicked Undo, and it held every delete for six seconds. A confirm stays on a delete and on any write with no inverse.
- **A read that a write refreshes has a key**: kebab-case resource, then project id, then anything narrower (`["project-users", projectId]`). The write declares `invalidates`, or calls `useQueryClient().invalidate` when the key needs a handler-only argument.
- **A wrapper hook that owns an interaction returns its verbs as `useAction` runs** (`useInviteOrganizationMember`): a `RunResult` whose successful value is `true` when it happened or `false` when the user backed out or a local check refused. Failed, dropped and aborted results have `ok: false`. **A hook whose functions other handlers compose keeps rejecting** (`useQuestMutations`); its callers run it inside their own `useAction`.
- **A poll is allowed only when it stops itself and pauses on a hidden tab** (#Q3860): `runEvery` set only while the thing it watches can still move (an `in_progress` quest or epic, a running deploy), `undefined` otherwise, and never a blind "every X seconds", which is the QuestGraph incident (#F1057: one tab, 4,009 requests in 51 minutes). `runEvery` already skips its ticks while `document.hidden`. A job's status is pushed on the member feed (`job.changed`, #Q4760), so the job lists (the header's button, the jobs table, a job's page) refetch on a frame and on a resync, and keep only a blind safety poll every five minutes (`HOST_JOB_SAFETY_POLL_MS`), for a frame lost while the socket was up; never in a hidden tab. A log is not pushed: a running job's log and its last line stay polls. A detail page that keeps itself current spreads `liveRefresh(live)` (`alepha/react`) and turns the query off with `enabled: false` while an editor, a draft or an edit sheet is open. A view shown in an MCP host has no `useQuery`: it follows the same rule through `useLoreRead` (`@lore/core/view`), whose `pace` says when to read again, `rests` or `over`.
- **A callback whose promise an awaiting consumer needs stays a plain function** (markdown upload hooks, an analytics transport), with its reason in a comment.
- **Never `catch (x: any)`.** Read `.message` through `instanceof Error`. The toast says `error.message`, never a translated "something went wrong" in front of it.

### Router and i18n

- **`router.push("pageName", { params })`** on a bare `useRouter()`. There is no `router.navigate()`.
- **Each package registers its routers in `Routers`** (`declare module "alepha/react/router"`, at the end of its `web/index.ts`, #Q3187), so a bare `useRouter()` and `<Link>` check page names and params. A package sees its own pages and core's: a core component naming a Plan page, or one navigating to a name a registry supplies, writes `useRouter<any>()` with the reason in a comment.
- **Each package registers its canonical English catalog in `Dictionaries`** (`declare module "alepha/react/i18n"`, via `import type` of `./locales/en.ts` written `as const`, at the end of its `web/index.ts`, #Q5454), and injects its `*I18n` service inside its `Lore*Web.register(alepha)` using plain arrow `lazy: () => import(...)` loaders. Components call bare `useI18n()` with no type arguments; non-core browser specs inject their package `*I18n` alongside `@lore/core`'s `I18n`.
- **`tr()` and `l()` both return `string`: never wrap either in `String()`.** A helper taking `tr` types it `(key: …) => string` or `I18nProvider["tr"]`.
- **`I18nLocalizeOptions` has `date` and `number` only, no `time`**: for date+time pass a dayjs format such as `"lll"` to `date`.
- **A `$route` under `/api` answers** like any other: the `$action` dispatcher does not shadow it (`framework/packages/alepha/src/server/core/__tests__/$route-under-api.spec.ts`). Still, an API endpoint is an `$action`, and a raw `$route` takes a root path, so `/api/*` stays the actions' namespace.

### Repository / query API

- **`{ inArray: [...] }` for SQL `IN`**, not `{ in: [...] }` (`FilterOperators.ts`).
- **`findMany()` accepts** `{ where, limit, offset, orderBy, groupBy, columns, distinct }`: no `sort`, no `size`. **Pagination is `paginate(query, { where }, { count: true })`**, whose query object does take `sort` / `size`.
- **Never pass `undefined` into a where-filter**: `where: { col: undefined }` throws `AlephaError`. Omit the key for an optional filter.
- **`.optional()` goes INSIDE `db.ref(...)`**: outside it no foreign key is generated, silently, and the migration check cannot catch it.
