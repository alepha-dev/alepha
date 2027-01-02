# AGENTS.md: @lore/core

**The glue of Lore** (#E75, folio #F1356): projects, capabilities, ranks and permissions, notifications, audits, the resource registry and its link graph, search, Home, the dashboard, the Reports shell, the prompt contract (the engine is `@lore/prompts`), and the web shell every module mounts into. It imports no other `@lore` package; `@lore/plan`, `@lore/remember` and `@lore/ship` depend on it (`check:conventions`, `scripts/conventions/lore-package-graph.ts`). Read the repository's `AGENTS.md` first, then `apps/lore/AGENTS.md` for the app itself.

## Layout

The source keeps the directory structure it had in `apps/lore/src` (`api/`, `mcp/`, `web/`, `testing/`), so the package's own files import each other relatively and a move never rewrote them. Everything else reaches the package by name, through five barrels:

| export               | holds                                                                                                                                                                                                                           |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `@lore/core/api`     | `LoreCoreApi`, controllers, services, providers, security, the resource registry: server only                                                                                                                                   |
| `@lore/core/mcp`     | `LoreCoreMcp`, `ProjectTools`, `CapabilityTools`, the attachment commands, `ProjectContextRegistry`                                                                                                                             |
| `@lore/core/web`     | `LoreCoreWeb`, `CoreRouter`, `$pageProject`, components, atoms, registries, the dictionaries' `I18n` service                                                                                                                    |
| `@lore/core/schemas` | browser-loadable values: `api/schemas/*`, `mcp/schemas/*`, the entities, and the isomorphic classes (`CapabilityRegistry`, `DashboardMetricCatalog`, ...)                                                                       |
| `@lore/core/testing` | `projectFixture`, `CoreTestEntities` and the project and member helpers, `ReadCounter` (statements), `TripCounter` (sequential round trips, #E76), `createPresetRanks`, and what specs render that the web barrel must not name |

⚠️ **Three rules keep the barrels cheap.** They are what kept the Worker's boot at or under its pre-split cost (#Q2611's measurements).

- **The package is `sideEffects: false`**, so a barrel tree-shakes: importing `Button`-like pieces from `./web` does not drag the rest in.
- **A lazily loaded module is never re-exported as a value.** A module both statically and dynamically imported is hoisted into the static graph: its route ships no chunk of its own (the build's preload check refuses it) and, on the server, its whole closure lands in every isolate's boot. Re-export its types alone, or a lazy wrapper (`LazyProjectActivityPage`), and give specs `./testing`.
- **`LoreCoreWeb` registers its services from `register()`, never through `services`.** A listed service is tagged with its module, and injecting it anywhere registers the whole module; since every component is imported from this barrel, a spec rendering one would boot the router and the UI module behind it.

Entities are in `./schemas`, not `./api`: a module's entity (an epic) references core's `projects`, and module schemas derived from entities reach the browser. `ProjectAnalytics` is the exception, in `./api`, because `$analytics` pulls the server half of `alepha/api/analytics`.

## Tests

`test/` holds the specs whose subject is core, and they boot `LoreCoreApi` (and `LoreCoreMcp`) alone, through `@lore/core/testing`'s helpers. A spec that needs a module registered (Home's per-module counts, an endpoint of a module) is a scenario and lives in `apps/lore/test`. `CoreTestEntities` is the repository bag a spec constructs before `start()`; a module's fixture extends it, and the helpers find whichever bag the container built.

Notable:

- `project-capabilities.spec.ts` / `project-capabilities-read.spec.ts`: the capability write path, and the cached, memoised read.
- `project-owns-guard.spec.ts` / `project-relations.spec.ts`: `$owns` gating and relational reads.
- `project-slug-service.spec.ts` / `project-slug-controller.spec.ts`: slug derivation (accent folding, separator collapse, the reserved list, the `project-<id>` fallback) and its lifecycle: derived on create, recomputed on rename, 409 on a taken name across _any_ owner, freed on delete.

## Resources: everything linkable (#E75, #Q2610)

`api/resources/ResourceRegistry.ts` is core's registry of linkable kinds. Each module registers its own (`QuestResourceKind`, `EpicResourceKind`, `ReleaseResourceKind`, `FeedbackResourceKind`, `FolioResourceKind`, `DirectoryResourceKind`, listed in each package's api module's `services` because nothing injects them): letter, `resolveNumbers`, `describe`, page, permission, search source, and `create` where another module needs it.

- References: `ResourceLinkService` (the old `FolioLinkService`, still over `folio_links`) resolves `[[#Q12]]` through the kind owning the letter. A letter no module registers writes no row.
- Search: `SearchController` asks every registered search source; ranking stays in `searchRanking.ts`.
- Cross-module actions: an error forward asks the `quest` kind to `create` (`require` refuses by name when absent); a quest delete calls `resources.deleted(...)`, and Deploy's `ProjectErrorQuestHandBack` subscribes with `onDeleted("quest")`.
- Never import another module's table or service to reach one of its rows: register a kind, or add what you need to the kind.

## Registries: core shows what a module owns (#E75, #Q2623)

Core reads no Plan, Remember or Ship table. Where core shows or polices something a module owns, the module registers it, and core asks:

| core registry                                                                                           | what modules register                                                                                                                                                                                                                                                                      |
| ------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `ProjectCountRegistry`                                                                                  | per-project counts: Home's draft epics / open errors / pending feedback, the overview's areas / open quests                                                                                                                                                                                |
| `AssignedWorkRegistry`                                                                                  | the viewer's open work, `getProjectById` / `BySlug`'s `quests` (kept narrow for published CLIs; the web reads `QuestController.getMyActiveQuests`)                                                                                                                                         |
| `ProjectContextRegistry` (`mcp/services`)                                                               | `project_context` / `project_info` sections, merged in `order` so the output is unchanged                                                                                                                                                                                                  |
| `DashboardMetricCatalog` / `DashboardMetricRegistry` / `DashboardScopeService` / `DashboardCardService` | metric descriptors (browser-safe; each module's api module lists its own and its web module injects them), resolvers (they register themselves), the `apps` / `epic` / `release` scope kinds (as generic `subjects`), default cards                                                        |
| `FileAccessRegistry`                                                                                    | who may read each attachment bucket                                                                                                                                                                                                                                                        |
| `ProjectDeletionService.registerStep`                                                                   | what a module deletes with a project                                                                                                                                                                                                                                                       |
| `ResourceRegistry`                                                                                      | linkable kinds, see below                                                                                                                                                                                                                                                                  |
| `BuiltinBotRegistry`                                                                                    | built-in bots (#E240): `lore` and `runner` pre-registered, a module's own job-mode bots (handle, name, lucide `icon`, `tone`, `mode`, `needs`, default playbook and tools), and the readers Chat fills for a project's override and a bot's memory (`memoryOf`, #Q5993: every bot has one) |

Two more cuts are not registries: `$relations` is one value per module (`api/relations/*Relations.ts`), and the analytics datasets are `ProjectAnalytics` (core) and `DeployAnalytics`. `CapabilityRegistry` derives each capability's options schema from its own descriptor; `test/capability-options-schemas.spec.ts` holds it equal to the module's schema. A module's own `$hook` (`QuestMemberRemoval` on `organization:member:removed`) needs no registry at all.

### The web shell's registries (#E75, #Q2624)

The browser side follows the same rule: core's web code (`ProjectView`, the editor, the dashboard, the account area) names no module. Each module fills the registries in `src/web/app/registries/` from one shell service per module (`shell/WorkShell.ts`, `KnowledgeShell.ts`, `DeployShell.ts`) and one project loader (`loaders/`), all injected from the module's web module `register()` because nothing else would construct them.

| core web registry          | what modules register                                                                                                                                                           |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ProjectLoaderRegistry`    | what the `project` page loader fetches, in one `Promise.all`, and clears on leave                                                                                               |
| `ProjectShellRegistry`     | sidebar entries and badges, settings sections and panels, the "+" menu, breadcrumb leaves, the aside pane, palette rows                                                         |
| `ElementReferenceRegistry` | `[[#Q12]]` kinds: rows, picker suggestions, href, hover preview, image upload                                                                                                   |
| `ResourceTabRegistry`      | tabs on another module's page: Artifacts on a release, Folios on an epic                                                                                                        |
| `ResourceRailRegistry`     | rows on another module's rail: where a quest is live (Ship on the quest page, #E154)                                                                                            |
| `DocumentSinkRegistry`     | where a generated document is saved (folios)                                                                                                                                    |
| `DashboardPickerRegistry`  | the dashboard's app, tag, epic and release pickers                                                                                                                              |
| `AccountDeletionRegistry`  | the lines the account deletion dialog warns with                                                                                                                                |
| `SettingsEntriesRegistry`  | the Feedback and Errors sections of Settings > Quests > Feedback: Plan's trusted reporters, Ship's error trust, auto-resolve, Ignore rules and alert threshold (#Q5174, #Q6488) |
| `UserCardActionRegistry`   | footer actions inside `ProjectUserCard` (e.g. Chat's Direct Message button, registered by `ChatShell`, #Q5616)                                                                  |
| `CardBlockViewRegistry`    | a view per card block type, for one another package draws best: the app's diff (#E249, #Q5927)                                                                                  |
| `ComposerTrayRegistry`     | pending input docked above a conversation's composer: Chat's input cards, Plan's epic review                                                                                    |

⚠️ An entry that carries a HOOK (`useReferences`, `useCollection`, `useOptions`, `useLine`, `useTray`...) is called once per entry, in a loop. That is legal only because these registries freeze the first time they are read: register from a shell's constructor, at boot, never later. A badge, a predicate or a breadcrumb reads module state through `ProjectShellContext.get`, never a hook, and declares the atoms it reads in `reads`. A module's account page is its own `$pageAccount` class (`WorkAccountRouter`, `DeployAccountRouter`), and filing across modules goes through core's `ResourceFilingController`. Browser-loadable runtime values (`CapabilityRegistry`, `DashboardMetricCatalog`, `KanbanColumnConfig`, `ProjectSlugService`, constants) live in `api/schemas/`, never in `api/entities` or `api/services`.

## Cards: the format of a bot's card (#E249, #Q5927)

`{ v: 1, title?, blocks }`, shared by a chat answer (`@lore/chat`) and a dashboard tile. The schemas, `CardFormat` (the rules a schema cannot say, and `narrow`) and `CardText` (the text fallback) are in `src/schemas/cards/`, exported by `./schemas`; they import `alepha` only. A write is checked with a strict schema, then `CardFormat.refusalOf`: `cardSentSchema` for what a bot sends in chat, `cardSchema` for a dashboard tile, which takes no `design` block; a stored card is the loose `storedCardSchema`, narrowed block by block. The display views are `src/web/app/components/cards/`: `CardBlockView` draws one block and takes `renderMarkdown` from its caller. ⚠️ `CardChartBlock.client` is loaded with the first chart only: never export it from a barrel nor import it statically, or recharts lands on every page. Input blocks are drawn by chat alone. A `design` block (#Q5989) is a mockup in HTML: chat stores the page as a file and the block keeps its id. ⚠️ `CardDesignFrame` keeps an EMPTY `sandbox`, and `CardDesignDocument` puts its CSP before anything the bot wrote: never loosen either, the page is untrusted.

**On a dashboard** it is the metric `card`, labelled **Bot card** (#E252): `filters.card`, checked by `cardTileFiltersSchema` then `CardTileMetric.checkFilters` (display blocks only), read back loosely through the descriptor's `storedFilters`, and never offered in the Add card panel (`notOffered`). It is a snapshot where every other tile is computed on load, so `ProjectDashboardCardService` keeps two facts of its own, out of `filters`, which the caller writes: `contentAt`, moved by any write of `filters` or `metric`, the same figures included, and by nothing else; and the provenance (`pinnedMessageId`, `pinnedCardIndex`), set by Lore's own pin alone and cleared by new content. ⚠️ `verified` is that provenance as a boolean: never let a caller set it, and never answer the message or the room it came from.

**A card a person adds goes through `ProjectDashboardBoardService`** (#Q5930): Customize, the add action (the web, MCP, the CLI) and chat's pin. A computed board is copied into storage first, as the caller sees it (a dormant project's dormant board included) and under a per-project `$lock`, or the first card stored would replace every tile on screen and two at once would store the board twice; the card is checked before that copy, so a refused one leaves the board computed. `ProjectDashboardCardService.add` alone is storage.

## Comments: one table for every thread (#E185, folio #F1561)

`comments` (`api/entities/comments.ts`) holds every thread: a row names its project (`projectId`, cascade), its subject (`subjectType` and `subjectId`, the subject row's **global** id, no foreign key) and its author. `CommentService` is the only writer.

- **A package registers its subject at start**: `CommentService.registerSubject({ type, load })`. `load(projectId, subjectId)` answers the subject of that project or throws the 404: it is the cross-project guard, and `add` calls it before writing.
- **Core has no comment route.** Each package keeps its endpoints, permissions, mention rules and resource schemas.
- **Nothing cascades from a subject.** Every delete path of a subject calls `deleteForSubjects(type, ids)`. A project's hard delete cascades through `projectId`.
- **One machine mark**: `source` (`commentSourceSchema`, `{ kind: "mcp" | "cli", client? }`). Absent means a person typed it.
- **`CommentService` signs a bot's comment** (#E251), inside the stored `source` (`storedCommentSourceSchema`), so every subject gets it: a body never carries one (`commentSourceSchema` is what a route accepts), and a signed comment always has a `source`. Lore's own line passes `unsigned: true`, `kind: "system"` is never signed, and an edit drops the signature unless the same bot edits. **Answer rows through `withBots(projectId, reader, rows)`**, never as stored: a resource schema derived from `comments.schema` omits `source` and adds `commentSourceSchema` and `signedBotSchema` back.
- **A subject's events are not comments**: a triage or history vocabulary stays in its package, and its page merges the two reads.
- **Project merge**: `CoreProjectMerge` moves the rows by `projectId`; Plan's `WorkProjectMerge` rewrites the `[[#Q12]]` references of every body, whatever the subject.
- **What every thread shares is core's too**: `MentionNotifier` (`@name` to a `mention` event for the member named, with its rules in its class comment), `src/schemas/commentReferences.ts` (`#Q12` and `@member` in a body, and the stretches neither is expanded in, read by the web and by the notifier), and the `DiscussionComment` card and `DiscussionComposer` every feed draws. ⚠️ A `MentionSubject`'s `title` is never text the subject did not write itself: an error's is its kind ("Browser error"), since its `name` and `message` come from an application's runtime and would ride into an inbox and an e-mail.

## Who made a write: the bot's signature (#E251)

A bot's job writes with its owner's rights, so the account on a row is the owner's. Beside it, a **signature** (`botSignatureSchema`: `{ handle, jobId }` for a built-in, `{ botId, jobId }` for a project bot) names the bot.

- **`BotSignatures.current()` is the only source**: the key behind the request (`job_keys.bot`, `chatAgentId`), never a body or a tool parameter. A member, their own agent and a CI job sign nothing. It never throws.
- **What Lore writes itself is not signed**, even inside a bot's request: that caller opts out.
- **`BotSignatures.resolve(projectId, reader, signatures)` is the only way out**: `signedBotSchema`, name and sprite as they are now, in a fixed number of reads. Its `jobId` is there only for a reader who may open that job, so a stored signature never reaches a response as it is.
- **`source` and the signature answer two questions.** A comment's `source` says a machine wrote it (a member's own agent included); its `bot` says which bot, and only Lore's key lookup sets it. `authorKind` on an MCP read stays `human` or `agent`: a bot is an `agent` with a `bot`.
- **A machine reads it too** (#Q5920): MCP answers `writtenByBotSchema` (`handle`, `name`) beside the author, the CLI prints it through `LoreOutput.author`. `project_activity`'s "own" is per bot: a bot reads what its member did, and a member's agent what the bots did.
- `BotSignatures.same` / `keyOf` compare bots, never jobs: "own" and folding are per bot.
- **An audit row is signed in one place**, `LoreAuditService.signed`: the bot in `delegate` (the framework's column, part of what makes two events fold into one), its job in `metadata`. No `$audit` call site does it. The Activity page answers it resolved, and a member picked in its "who" filter is what they did themselves (`delegated: false`).
- **A project event keeps the bot** beside `jobId`, and `ProjectEventDelivery.signed` adds "By Triager." to its message on every channel; a webhook gets `bot: { name, handle }`. No message of the catalog names a bot. `notMine` and the automation loop guard still read `actorId` and `jobId`.
- `ProjectBotDirectory` is the port project bots are read through, filled by `@lore/chat` (`BotEngine`).
- **On the web**, an author prints through `ProjectAuthor`: a person with `ProjectUserCard`, a bot with `BotAuthorCard`.

## Machines (#E205)

A machine is a computer running Bay that a project holds (its home, `machines.projectId`) or borrows (`machine_projects`). It is core's: enrolment and token, the socket (`/ws/machines`), commands, inventory, stats, events, the offline alerts, Agent hosts, and the console and settings pages (`HostRouter`, `MachineShell`). No capability gates any of it. Its API is `ProjectMachineController` (members) and `MachineController` (the machine). Agent jobs are `host_jobs` rows naming a machine, sent as `job-run` commands; the machine posts `log` frames and uploads `outcome.json`, and the ack closes the row.

A package that names a machine tells `MachineUsageRegistry`: what refers to it (a machine is neither deleted nor taken back from a borrower while referenced), and the pins to release or rename. Ship registers its copies and stacks, prompts its pins.

## Quality (#Q3070, core's since #Q4217)

Coverage and test totals CI pushes (`lore quality push`, `QualityController`), the `quality_runs` table, Reports' Quality tab and General > Reports (`QualityRouter`, `QualityShell`), the tiles (`QualityDashboardMetrics`, `QualityNumericCatalog`), the event `coverage.dropped` and the coverage threshold (`CoverageThreshold`). Ship's, then Build's (#E162), and core's since Build went: gated by Reports' `quality` option, off by default. **A push is never gated**: `pushQualityRun` answers whatever the switches say (`capability-gate.spec.ts`). A run may come without `branches` and `statements`, which Bun does not measure (#Q6715): they stay absent everywhere, never 0.

**Build reports** (#Q6817) sit beside it: what `alepha verify --report` measured, pushed by `lore build push` into `build_reports` (`BuildReportController`, `BuildReportService`, `BuildReportJobs`), one row per branch and UTC day, under `quality:push` and never gated either. The machine of a push made with a job's run key is read from that job, whatever the body says: durations of two machines do not compare.

## Capabilities: what a project DOES

Since epic #36 (2026-09-06) a project is not a quest tracker with extras. It is
a container that composes **capabilities**, Lore's four pillars (Plan, Remember,
Build and Ship; Build, the code, is off by default) and the general ones, all
switched in Settings ▸ General ▸ Capabilities. The creation wizard asks for the
pillars only (#Q6651): a new project has Reports and Prompts on
without being asked, and Chat and Plan's Requirements off:

| capability                   | what it brings                                                                                                                                                                                                    |
| ---------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `plan`                       | quests, areas, epics, releases, the board, feedback - options `epics` / `releases` / `estimate` / `chrono` / `reminder` / `feedback`                                                                              |
| `remember`                   | folios, their directories and attachments - no option since #Q3704                                                                                                                                                |
| `ship`                       | deployed copies, sigils, errors, artifacts, deploys - options `track` / `uptime` / `deploy` / `stacks` (#Q4006)                                                                                                   |
| `chat`, `prompts`, `reports` | the General group (#Q4007): Chat's rooms; Prompts, what runs agents (`@lore/prompts`); Reports, a switch on by default that hides its page (404) and sidebar entry; Reports' option `quality` (#Q4217) is Quality |

A pillar is not a thing: an app is still an app and a deploy is still a deploy.
The keys were `work`, `knowledge`, `apps` and `support` until #E143, which
renamed the first three and folded `support` into `plan.feedback`.

A **capability** is a product surface: it owns nav entries, routes, entities,
MCP tools, a settings page, dashboard cards, search kinds, activity kinds and
permissions. An **option** is a switch inside one. The old `projects.features`
column conflated the two, which is what this epic fixed; it was dropped with #E74.

Everything not claimed above is **Core** and always on: project identity,
members, settings, and the three surfaces that _compose_ capabilities - the
dashboard, the activity feed and the command palette. Reports is Core too, and
each of its tabs declares its own capability, because Delivery is Ship
baseline and Agents is Prompts'.

**Where it lives.**

- Declarations: `src/api/schemas/CapabilityRegistry.ts` - one class, browser-safe, holding every capability's options, MCP tools, search kinds, activity kinds, dashboard cards and permission groups. The web reads it through the module-level instance in `src/web/app/helpers/capabilityRegistry.ts`.
- Storage: the `project_capabilities` table, `(projectId, key)` unique, with the options as JSON. **A row exists if and only if the capability is on**; there is no `enabled: false`.
- Server read: `ProjectSecurityService.capabilitiesOf` / `capabilityRowsOf`, memoised per request and cached 30s like the project row. `capabilityRowsForProjects` is the batched form.
- Server gate: `assertCapability`, reached three ways - the `capability` option on `$ownsProject`, a call by hand beside `assertMember` in the controllers that still gate in-handler, and MCP through the controller action's own `use:` chain.
- Web read: `hasCapability` / `capabilityOption` in `src/web/app/helpers/projectCapabilities.ts`, off `currentProjectAtom`. Module-level functions because `$page` loaders read them and a loader cannot inject.
- The sidebar as data: `src/web/app/components/project/capabilityNav.ts`.

**Three rules that are decisions, not accidents.**

- **Disabling HIDES, it never deletes.** Every quest, folio and feedback item survives its capability being turned off, and comes back untouched when it returns. Reads of existing data stay allowed; only writes refuse.
- **A CAPABILITY guards its routes; an OPTION does not.** `/quests`, `/folios` and `/apps` 404 without theirs, and `/feedback` without Plan's `feedback` option: the one option that guards its route, because it was a capability (Support) until #E143. `/kanban`, `/epics` and `/releases` have no guard at all - a saved link keeps resolving and the sidebar is what stops offering them. `test/route-capability-guards.spec.ts` pins both halves. **Settings ▸ Notifications** is Core, owned by no capability: each event is gated by its own `needs` and shows as Unavailable without it.
- **Routes answer 404, the API answers 400.** A page under a disabled capability does not exist; a write into one is a request the project understands and declines, and the refusal names the capability and where to turn it on.

**Settings has no floor.** Every capability may be turned off, the last one
included: a project with none is a legal state and the modularity test
(`apps/e2e/web/capabilities.spec.ts`). The wizard keeps an at-least-one-pillar rule, because a
wizard is asking a question and "none" is not an answer to it.

## Prompts (#E174)

A **prompt** is what Lore hands a coding agent: copied into a session, or run on the project's Agent host as an agent job. One table, `prompts`, holds a project's rows.

Since #E175 the engine (the `prompts` entity, `PromptService`, `PromptRunService`, `PromptTriggers`, the pages) lives in `@lore/prompts`, behind the capability `prompts`, on in a new project (#Q6651); the table below says what each piece is, and "Prompts: the contract" what stays here.

| piece       | where                                                                                                                                                                   |
| ----------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| built-ins   | `PromptRegistry` (server): registered by the module that owns them, Plan's ten in `PlanPrompts` (texts in `@lore/plan`'s `api/prompts/`). A built-in's text is frozen   |
| a row       | configures a built-in (source, trigger, pins, enabled) without copying its words, or is a custom prompt with its own text and typed args                                |
| args        | `epic`, `quest`, `feedback`, `pullRequest`, `member`, `release`..., each with the statuses it accepts; a resolver per type reads the item with the caller's permissions |
| render, run | `PromptService.render` (Copy), `PromptRunService.run` (an agent job recording prompt, args, cause and the agent's final reply)                                          |
| triggers    | `PromptTriggers`: events that fill an arg, a schedule, `check`, ceilings, pause                                                                                         |
| pins        | `prompts.pins`, page keys registered with `PromptRegistry.registerPage`; the web's `PinnedPromptsButton` and `usePinnedPrompts().rowGroup` show what is pinned          |
| the page    | Settings > Prompts: the Prompts tab (`ProjectSettingsPromptsPage`) and the Jobs tab (`ProjectSettingsPromptJobsPage`, with `machine:read`)                              |

Rules a change keeps:

- **No page offers a prompt by itself** (#Q4281): what a page shows is what the project pinned there, and an entry shows only when the page's item has a status its arg accepts. A new project pins nothing, so no robot button shows until someone pins.
- **The source is the prompt's, never asked at a run**: no repository, read-only or read-write.
- **What cannot be undone is confirmed by a member, at each run** (#Q6102): a choice arg's `confirm` options need `confirm: true` (`PromptRunService.assertConfirmed`), never come from a trigger, and need `release:manage` beside a release arg. A run that took none of them is a rehearsal: its job key and run key are minted with `REHEARSAL_PERMISSIONS`, which publish nothing.
- **A run starts one CI pipeline at most, the one its prompt names** (`prompts.pipeline`, #Q6102), on the default branch, its args filling the inputs of the same name (`CiOrchestratorService.promptInputs`); the grant is on the job's key scope, so editing the prompt changes no running job. Such a prompt never has the source `write`, whose git token pushes tags.
- **`prompt:manage` writes; every member reads and copies.** Run needs a ready Agent host and the prompt's own permission.
- A job belongs to the project, not to a host: its list is the Jobs tab, and no host page lists jobs.

`project_prompts`, the web prompt copies, `AgentPromptsMenu`, `AgentPromptRegistry` and Plan's `agentPrompts` option went with #Q4281. Requirements' tests, explores, imports and drafts are built-ins of the registry like every other prompt (#Q4753), so they need the `prompts` capability.

### Prompts: the contract (#E175)

Plan, Ship and Requirements contribute prompts and a feature package never imports another, so core keeps what they write to, and the engine fills it. They import nothing of prompts beyond this list:

- **Server**: `PromptRegistry` (built-ins, args, pages, checks, and `projectUrlOf` for a prompt's `{{projectUrl}}`; a built-in with no arg that still reads the project's items fills bare placeholders with `fill`, gated by `fillPermissions`, #Q4752; `chain`, asked when a run succeeded, starts the next run of a built-in that loops until done, #Q5818; `registerRules`, the one reader of the folios prompts link as their rules, which Remember fills, #Q6670) and the schemas built-ins and job rows are written in: `promptArgSchema`, `promptResourceSchema`, `promptValues`, `renderPromptText`, `agentRunSchema`, `promptJobArgSchema`, `promptJobCauseSchema`.
- **The jobs**: `host_jobs` (an agent job is a row of kind `agent`), `host_job_logs`, `job_keys`, `HostJobs`, `HostJobService` (facade + lifecycle orchestrator over the acyclic DAG `HostJobStateService`, `HostJobSpecService`, `HostJobLogService`, `HostJobPokeService`, `HostJobQueueService`), `HostJobController`, `JobKeyService`, `job_list`/`job_get`/`job_cancel`.
- **`AgentJobs`**, the port a job starts through: the runner (`AgentJobService`) registers on it with `register`. Unfilled, `available` is false, `choices` answers `[]` and `start`/`resolve` throw `AgentJobsUnavailableError` (a 400). The same holds for a project with the `prompts` capability off (#Q4314), read through `AgentJobs.isOn(projectId)`: only the asking project's switch decides, never the host's. `AgentJobs.PREAMBLE_MARKER` is where a prompt wants the run's preamble.
- **`AgentJobSteps`**, the port a job's steps are read through (#Q4433, epic #E181): Plan's `QuestJobSteps` registers on it and reads them from the quests whose `workedByJobId` names the job (set only by a job's key, never cleared), in one query for a list of jobs. Unfilled, every job reads as one with no steps. `HostJobService.end` keeps the count a job ended with on `host_jobs.steps`, read in place of the live one from then on.
- **Agent hosts**: `AgentHostService` registers them on `HostJobs` with `registerAgentHosts`, from a machine's reported agent CLIs.
- **Built-in bots** (#E240): `BuiltinBotRegistry` (descriptor `builtinBotSchema` in `./schemas`). A built-in prompt names the job-mode bot that runs it with `BuiltinPrompt.bot` (answered as `PromptResource.bot`; absent, and for every custom prompt, `runner`). The run resolves it with `jobBotOf`, folds the project's override (`settingsOf`, read through the reader `@lore/chat`'s `BotEngine` registers) under the run body and the prompt and over the project default, passes `bot` to `AgentJobs.start` (stamped on `host_jobs.bot`, copied to `job_keys.bot` at mint) and to `JobSessions.ensureSession` (the session room's `chat_rooms.agent`). A job key carrying `allowedTools` outside chat (a job bot's declared tools) is narrowed on `tools/list` and `tools/call` like a chat key. A bot whose `needs.repository` is set (`@lander`, #Q5703) also needs a connected repository (`ProjectRepositoryService.connectionOf`, read once per `usable()` and only with Prompts on). A job-mode bot is usable only with `prompts` on, whatever its own `needs` (`BuiltinBotRegistry.usable`, #Q5704: `@triager` names `plan`), and a built-in prompt whose bot the project cannot use answers no `bot` and runs as `job` (`PromptService.toResource`, from the `bots` its prompt context reads). A `PromptArg` may be `optional` (a `room`, say): left out, its placeholders read empty and the run carries no item for it.
- **The merge**: prompts move in a step of their own, `PromptMerge`.
- **Web**: `PinnedPromptsButton` and `usePinnedPrompts` draw what is registered on `PinnedPromptsSlot`, nothing while it is unfilled or the project has `prompts` off; `PinnedPromptItem` stays core. The spotlight shows the groups registered on `SpotlightSourceRegistry`; a source naming a `capability` reads nothing and shows nothing while the project has it off. `@lore/prompts`' `PromptsShell` fills the first two.

## Routes

Defined in `src/web/app/CoreRouter.ts`. Lore's sections of the account dialog (Projects, Invitations, Notifications) are not routes: they are `$settingsSection`s in `LoreAccountSections.ts`, opened with `useSettingsDialog("account").open("projects")` in the app or `?account=<section>` from a link made outside it. A module's project pages join `CoreRouter`'s `project` layout through `$pageProject` (`parent:`). Route names (the `$page` keys) are what `router.path(...)` / `router.push(...)` consume.

| Path                                  | Route name                    | Page (lazy)                                | Notes                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| ------------------------------------- | ----------------------------- | ------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `/`                                   | `home`                        | `home/Home.tsx`                            | The signed-in landing page, or the hero. A greeting, a search box whose dropdown searches every project the caller belongs to (`useHomeSearch` runs `SearchController.search` once per project, batched into one request: there is no cross-project action), and one column of recent projects (name, momentum, open counts; five shown, and "Show more" opens the account dialog on Projects). It replaced the projects `DataTable` and its ownership and activity filters. The Recent activity panel beside it was deleted in epic #E64: it read 15,989 audit rows per load to draw twenty lines. The momentum bars left `audits` in epic #E65 and read the `project_activity` `$analytics` dataset instead. ⚠️ That read is best-effort, so `momentum` is **optional on the response**: absent means it could not be read, and the strip renders empty rather than as fourteen quiet days. An empty array would mute every row as inactive. `lastActivity` still reads `audits`, by one index seek per project |
| `/new-project`                        | `projectCreate`               | `project/ProjectCreate.tsx`                | New project form                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `/:projectSlug`                       | `project`                     | `project/ProjectView.tsx`                  | Project layout — sets `currentProjectAtom` + releases/member/quests/feedback-count/error-count/quest-count on load                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `/:projectSlug/activity`              | `projectActivity`             | `project/activity/ProjectActivityPage.tsx` | Every recorded write, newest first, read from `audits` scoped to this project. No sidebar entry and no switch (#Q6830): the dashboard's bar opens it. **Core**, so it survives every capability being off - what it SHOWS is narrowed to the enabled capabilities' audit `type`s, never purged                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `/:projectSlug/reports`               | `projectReports`              | `project/reports/ReportsLayout.tsx`        | Reports layout: the tabs of `ReportsTabRegistry`, the toolbar every tab shares (`ReportsToolbar.tsx`), the active tab. Its index is Overview (`reportsOverview`), whose parts the modules register on `ReportsOverviewRegistry`. Tiles and charts: `project/reports/kit/`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `/:projectSlug/settings`              | `projectSettings`             | `project/settings/ProjectSettings.tsx`     | Settings layout (sub-routes below)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `/:projectSlug/settings/`             | `projectSettingsBanner`       | `…/ProjectSettingsGeneralPage.tsx`         | General > Details: name, banner, danger zone (with the quest export)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `/:projectSlug/settings/capabilities` | `projectSettingsCapabilities` | `…/ProjectSettingsCapabilitiesPage.tsx`    | General > Capabilities (#Q2565): every capability's master switch, and nested under it the options a sidebar entry hangs off (`CAPABILITY_NAV_OPTIONS`: board, epics, releases, track). A module can add a row of its own after an option through `CapabilityRowRegistry` (#Q4184). ⚠️ The only page that turns a capability back on, since an off capability's own settings section leaves the sidebar                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `/:projectSlug/settings/members`      | `projectSettingsMembers`      | `…/ProjectSettingsMembersPage.tsx`         | Members, their ranks and the pending invitations. A rank picker per row, and Transfer ownership in the row menu (owner only, and never a permission - a rank that could be granted the right to take ownership away would make ownership grantable). ⚠️ The list is `member:read`, which every rank holds; the pending invitations are `member:manage`, so the loader skips that read rather than 403ing the whole page                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `/:projectSlug/settings/ranks`        | `projectSettingsRanks`        | `…/ProjectSettingsRanksPage.tsx`           | What each rank may do: permissions down the left, one column per rank, on `@alepha/ui`'s `PermissionMatrix`. The nav entry is gated on `rank:manage`; the ROUTE is not, like every other settings route. A group whose capability is off is dropped entirely rather than greyed, and a group the application never labelled (the framework's own `admin:*`, `api-key:*`, `file:*`) never appears                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `/*`                                  | `notFound`                    | `NotFound`                                 | —                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |

Also top-level under the shared layout: `/auth/login` (`login`), `/oauth/continue` (`oauthContinue`), `/auth/register` (`register`), `/auth/reset-password` (`resetPassword`), and the instance's legal pages (#Q5022) `/legal` (`legalNotice`), `/privacy` (`legalPrivacy`) and `/terms` (`legalTerms`): the Markdown an admin writes in the `lore.legal` parameter, buffered (`stream: false`) so an empty one answers 404 with the not-found page. The three slugs are reserved for projects.

HTTP API routes follow the same vocabulary: `/projects/:id/exports`, `/quests/attachments`, `/kanban/:projectId`, `/projects/:projectId/feedback`. MCP tools are `project_*`, `quest_*`, `release_*`, `folio_*` (also `directory_*` / `folio_attachment_*`), `feedback_*`, `error_*`, `sigil_*`, `insights_*`.

## ⚠️ `/:projectSlug` is a **root-level** param — three consequences

Since 2026-08-13 a project is addressed by a slug derived from its title, at the
root: `/demo/quests/19`, not `/p/2/q/19`. The `/p` prefix is **deleted, not
redirected**, and a rename **frees the old slug** for anyone else to take (the
settings page gates it behind a confirmation that says so). Slugs are unique
across the whole instance, so two projects can never share a title — anywhere,
including across different owners.

**Adding a root-level route means reserving its first segment.**
`ProjectSlugService.reserved` is what stops a project claiming a name the router
already owns. The router tries static children before the param child, so the
route wins and it is the _project_ that becomes unreachable — silently, and only
for whoever picked that name. `test/app-routes.spec.ts` resolves the real route
table and fails if any static root segment is missing from that list.

`account` joined that list when the profile pages moved onto `@alepha/ui`'s
account router, a worked example of the rule, since mounting a shared router
adds a root segment just as surely as writing one by hand. The account is a
dialog now (#E140) and no route owns `/account`, but the slug stays reserved:
a project named `account` would sit beside every old link to it.

**An anonymous typo lands on the login page, not a 404.** `/tpyo` matches
`:projectSlug`, which carries `$secure()`, so a logged-out visitor is redirected
to `/auth/login?redirect=/tpyo`. Unavoidable without a database round-trip ahead
of the guard. A signed-in visitor gets a real 404 from the `project` route's own
`errorHandler` — which exists solely for this and must not be removed.

**Router params are typechecked only where the router is registered** (#Q3187):
a bare `useRouter()` checks a page's own `schema.params`, and still allows the
parent's path params beside them, which it cannot see. `router.path()` takes
`params?: Record<string, any>`, and it merges the _current_ route's params
before yours — so a call site still passing `projectId` keeps working while you
are inside a project (the slug is inherited from state) and breaks only when
navigating in from Home or Spotlight. Renaming a param is therefore a grep job,
not a compile error. The same trap, from the other side, as the `$page`-rename
one below.

## ⚠️ A loader's `query` holds only what `schema.query` declares

`$page`'s loader context carries `query`, and it is **empty** unless the route
declares the param in `schema: { query: z.object({ … }) }`. Nothing says so:
an undeclared param simply reads `undefined`, the loader takes whichever
branch that implies, and the page renders as if the URL had carried nothing.

What makes it hard to see is that `useRouter().query` **inside the component**
is the raw URL query and is unaffected, so the same param is readable three
lines away, in a file the author is also editing. It cost an hour on the
invitation link (`?invitation=`), where the loader has to resolve the token
before the page can decide what it even is.

`login`'s `query.redirect_uri` read (the OAuth bridge) was the same shape and
the proof of the rule: it declared no schema, so it never fired once, and
every sign-in on the way to a consent screen landed on the home page. Fixed
with #Q2217, when the device approval page needed the same bridge.
`test/oauth-login-bridge.spec.ts` renders the page through the router rather
than calling the loader, because calling it directly skips the decode that
lost the value.

⚠️ **The other half of that bridge, `/oauth/continue`, reads its `to` from
`useRouter().query`, never `window.location`.** A push renders the new page
before it writes history, so an effect on arrival still sees the PREVIOUS
URL in the address bar. Any page that acts on its own query in a mount
effect has the same trap.

## ⚠️ Deleting or renaming a `$page` is not typecheck-protected

⚠️ **Partly, since #Q3187.** A literal name passed to a bare `useRouter()` or a `<Link>` is checked against the registered routers, so renaming a page breaks those call sites at compile time. What follows still holds for every name that reaches the router as a plain `string`: nav arrays, registry entries, and the `useRouter<any>()` sites.

`router.path("someRouteName", ...)` / `router.push("someRouteName", ...)` are typed against the live route table — but only while the name exists. The moment a route is renamed or removed, any call site still passing the old name silently widens to the plain `string` overload instead of erroring. The build stays green; the call throws at render time, in production, the first time a user hits that code path. This bit the 2026-08 rename directly (`campaignQuest` → `projectQuest` etc., and the whole `Kanban` board route disappearing in favour of `?view=kanban`). **Deleting or renaming a route name requires grepping the whole `src/` tree for the old string**, including nav arrays like `ProjectSettings.tsx`'s sidebar list and `projectViewRoutes.ts`'s `ROUTES_APP` set, which reference route names as plain strings with nothing in the type system tying them to the routes they name (see the comment on `projectSettingsSigils` in `@lore/ship`'s `ProjectSettingsAppsPage.tsx`). The app half of that set is guarded: `projectViewRoutes.spec.ts` walks the tabs declared under `projectApp` in `DeployRouter` and fails when one is missing from `ROUTES_APP`, `SECTION_HREF_ROUTES` or `SECTION_LABEL_KEYS`, which is how the Explore tab shipped half-registered (quest #1689).

`test/app-routes.spec.ts` is the automated half of that guard, added with the Apps page: it boots the real router and resolves every name the app hands the router **as a plain string** — each `router.path(…)` / `router.push(…)` call site and each `route: "…"` nav array in `src/` — asserting both that the name resolves and that no `:param` is left unsubstituted. A deleted route is a red test rather than a production throw. It is not a census of the route table (a `$page` nobody navigates to by name is not in it, and does not need to be), and it is only as complete as its list: the spec carries the two greps that regenerate it, and a name added to a nav must be added there too.

## State atoms

Live in `src/web/app/atoms/`. The `project` route loader (core's, plus each module's `ProjectLoaderRegistry` entry) fills the `current*` atoms on enter and clears them on leave, so components inside the layout can read them without re-fetching. Each module's atoms live in its own package and are listed in its `AGENTS.md`.

⚠️ **This list and the route table below are generated.** Run `yarn w lore inventory` to print the real route table (booted from the router, not grepped), the real atom names and the real component count, then fold the result in by hand — the prose against each entry is the part no generator can produce. Both had rotted badly before that script existed.

**Per-project (set by `project` route loader)**

- `currentProjectAtom` — project metadata
- `currentProjectMemberAtom` — the viewer's membership row for this project

**Folios index (set by the `projectFolios` loader)**

- `currentFolioPathAtom` — breadcrumb chain for the active directory

**Global (per-user, not per-project)**

- `userProjectsAtom` — sidebar/home project list
- `spotlightOpenAtom` — whether the ⌘K palette is open. An atom because the two openers and the palette sit in different parts of the tree
- `projectNavAtom` — the destinations the palette can offer, published by the sidebar. Strings only: an icon is a React element and cannot live in a schema-validated atom, so `kind` carries enough for the palette to pick its own
- `legalPagesAtom` - which legal pages the instance publishes (#Q5022), for the footers and the sign-up line. Filled by the home, auth and legal loaders, once per store (`loaded`): once per request on the server, once per visit in the browser
- `realmSettingsAtom` — whether self-registration is open. Filled by the `home` loader for an ANONYMOUS visitor only, because the hero's single button is a signup CTA that dead-ends at "Registration is not available" once the switch is off, and the right button has to be in the first paint. Defaults open, so a realm config that could not be read costs a stranger one dead-end page and a legitimate visitor nothing. The gate itself is server-side; this is presentation

## Project access model

Lore projects are private. Every project-scoped endpoint is gated on
**membership AND a permission**, with no exception: no project content is
read without a session. The old `project.public` flag is not coming back: it
was removed, and its column was dropped with #E74.

### Ranks: what a member may do (epic #E39, 2026-09-07)

"Member or owner" is gone as a two-value system. A membership row carries a
**rank**, and a rank is a permission set inside one project:

- **`role` is application-scope, `rank` is project-scope.** The same person is
  `user` everywhere; whether they may publish a release differs per project.
  Never conflate the two in prose either - that conflation is what the name
  was chosen to prevent. (The word `rank` also named the F/C/B/A/S difficulty
  scale erased on 2026-08-20. Unrelated, and the older meaning is dead.)
- **Effective access is application permission AND rank AND capability**,
  narrowing only. A rank can never widen what a role grants, and a capability
  that is off removes its permissions from every rank at once.
- **`projects.createdBy` is not an authorization input.** It cannot be, once
  ownership can be transferred: `organization_members.rank === "owner"` is
  the one answer, and the creator column is history. The old `members` table
  was dropped with #E74.
- **Machines belong to a project**: `machines.projectId` is the home, and
  `machine:read`, `machine:create`, `machine:update`, `machine:delete` and
  `machine:lend` are ordinary project permissions.
- **One act is owner-only, hard-coded**, never grantable to a rank:
  `project:delete` (#Q3736). `capability:manage` was the second until then;
  the built-in Admin holds it now, with everything else. One permission is
  never removable: `project:read`. Both lists are `LoreRankBounds`, in a file the browser can
  import - `LorePermissions` imports `$permission`, whose barrel has no
  browser condition.
- **Ownership is transferred, not assigned.** `assignOrganizationRank`
  refuses `owner`; `MemberService.transfer` swaps the two rows in one
  statement, which is atomic for every caller: a pair of writes outside a
  transaction can leave an organization with zero owners or two.

The vocabulary is `LorePermissions` (38 declarations, names that can never
change - they are stored as data in every rank definition), the active rank
resource and services live in `alepha/api/organizations`, and the presets are
`ProjectRankPresets`. **Every project holds four built-in ranks: owner, admin,
member and viewer** (#Q3661, epic #E151, reversing #Q2511; built in since
#Q3736): each can be renamed and none can be deleted
(`LoreRankBounds.BUILTIN_RANKS`, the framework's
`organizationConfigAtom.builtinRanks`). Admin holds every permission but
`project:delete`, whatever the project's capabilities.

⚠️ **Admin has no row until somebody edits it** (#Q3920). Like Member, it is
read from the code (`organizationConfigAtom.defaultRanks`), so a permission
declared later reaches every Admin nobody edited. It was a stored snapshot
until then, and the Requirements permissions of #E153 reached no existing
Admin. Editing it stores a row that wins from then on; **Reset to default** in
Ranks deletes the row (`RankService.reset`). `createProject` seeds `viewer`
alone after the capability rows (`DefaultRankService`), because its preset is
narrowed by capability, and the nightly `ranks.seed-defaults` job
(`DefaultRankJobs`) adds it to a project that lacks it, never changing an
existing rank, and drops the Admin rows that are only stale snapshots
(`dropStaleAdmins`). A seeded rank is found by key and never by name.

- **There is no Contributor preset.** The built-in Member covers it. A
  project that holds a rank keyed `contributor` keeps it as a custom rank.
- **Viewer is every `:read`** of the enabled capabilities and nothing else
  (`ProjectRankPresets.VIEWER`, #Q3833). It is the rank an admin gives to
  someone they invited: a project has no other way in since public projects
  were withdrawn (folio #F1523). A project created while Viewer was the
  narrower open-project allowlist keeps the Viewer it stores; an admin widens
  it in Ranks. `LoreViewerAllowlist.isReadOnly` is what the CLI and MCP
  read-only refusal reads.
- **Create rank offers three bases, admin, member and viewer**, each as the
  project holds it now (`ProjectRankController.getRankPresets`), the preset
  where the rank is missing, and no blank rank (`OrganizationRanks`'
  `blank={false}`).

A spec needing these ranks on a project made with `createTestProject` creates
them with `createPresetRanks` (`@lore/core/testing`), which also writes the
`contributor` rank an older project may hold (`LEGACY_CONTRIBUTOR`). An e2e
project made through the wizard has them already; a rank no base offers is
written with `saveRank`.

⚠️ **Where a rank is read on the client.** `currentProjectAtom.permissions` is
the effective set, filled by `getProjectBySlug`, and `canInProject` answers
**false** for an absent set. Every writer of that atom must go through
`setCurrentProject`, which carries `permissions` and `rank` forward - a writer
that spreads a plain project resource hides every rank-gated control on the
page, the whole sidebar included, until the next navigation.

**One mechanism now, and a few documented exceptions.**
`$ownsProject` (below) is middleware in a `use:` array; it cannot be
forgotten the way a missing line in a handler can, it runs before the
handler on every transport including MCP, and it hands the rows it read to
the handler. Every project-scoped **action** is on it as of 2026-09-07,
including `ProjectController`'s own seven, which used to build `$owns` by
hand and restate the rule.

`ProjectSecurityService.assertMember` / `assertOwner` are **gone**. What
survives at the documented call sites is the organizations module's imperative check
(`RankService.assert`), each carrying a `ranks: imperative` marker saying why
a `use:` entry cannot serve it. Grep for that marker before adding a seventh:

- `LoreFileAccessProvider.assertReadable` - a `$secure` guard on a file route, deciding which project to ask about per bucket.
- `FeedbackController`'s `ensureOwner` / `ensureMember` - called from handlers, on a project resolved from a feedback row.
- `ProjectTools`'s project resolver - MCP, and it turns the gate's 403 into a 404 on purpose.
- `ProjectController.getProjectBySlug` - `$owns` keys on a primary key, and a slug is not one.
- `ProjectMachineController.lendMachine` / `unlendMachine` - the second project of a loan (`machine:lend` in both), a project the path does not name.

`DashboardScopeService` names `assertMember` and calls neither: a card scoped
to several projects has no single project to gate on, so it proves each id
against the caller's own membership set instead.

`isMember` / `isMemberById` are not going anywhere: they answer questions
that are not gates (branching on membership, or asking about somebody other
than the caller - `assignQuest` checks the assignee).

The single exception is the feedback module: `submitFeedback` and
`uploadFeedbackAttachment` are gated on Plan's **Feedback** option
being on instead of membership, so any logged-in Lore user can submit
feedback to a project that opts in. The feedback module toggle is the
owner's opt-in/out lever.

**Which side of the split an endpoint belongs on is now a PERMISSION, not a
side.** The work / configuration line survives as the shape of the default
`member` rank (`LorePermissions.MEMBER_DEFAULT`): the work is what a plain
member holds - quests, folios with their directories and attachments, kanban
moves, epics - and the configuration is what they do not - areas, releases,
kanban columns, sigils, invitations, project settings and portability, and the
triage decisions on feedback and errors.

⚠️ The difference from before is that the line is now **editable per project**
and the endpoint states its own requirement. Adding an endpoint means naming
the permission it needs in `$ownsProject({ requires })`, and adding that
permission to `MEMBER_DEFAULT` or to `OWNER_TODAY` in `LorePermissions` -
`member-permission-defaults.spec.ts` refuses a permission that lands on
neither.

### `$ownsProject` - the gate, and why it lives outside a class

`src/api/security/$ownsProject.ts` composes `$owns` into Lore's one
authorization rule, so a call site states only what varies:

```typescript
$ownsProject({ param: "projectId", requires: "quest:read" });
$ownsProject({
  repository: () => this.epics,
  param: "id",
  requires: "epic:write",
});
$ownsProject({
  repository: () => this.releases,
  param: "id",
  requires: "release:manage",
});
$ownsProject({ param: "projectId", from: "query", requires: "quest:read" });
```

⚠️ **`owner: true` is gone.** It was a two-value rank system hard-coded across
the app. Every gate is the membership join; what varies is the permission, and
"only the owner" is expressed by naming one on the never-grantable list - so
the refusal says which act was refused rather than that the caller is not
somebody special.

The `via` join onto `members`, both denial messages and
the 30s cache window are constants of this application, not of these
endpoints. `ProjectSecurityService` supplies the repositories.

**The gate is the READ HALF of the handler's check-then-write.** The row it
loads is the row the handler then inspects and writes, outside any transaction
(see "Transactions in Lore" below). So a handler that writes the gate's row
back does it with `save()`, and `db.version()` on `quests` and `folios` turns
a write that landed in between into a 409; one that guards a state change puts
the precondition in the write's WHERE. Never re-read the row in the handler
and write that: the version it carries is not the one the decision was made
on.

`hops` reaches a project through a parent row, for a child that carries no `projectId` of its own (a quest comment did, until the comments moved to core's `comments`, #E185, whose rows carry their project).

```typescript
$ownsProject({
  repository: () => this.reviewItems,
  param: "id",
  hops: [{ column: "epicId", repository: () => this.epics }],
});
```

It is a module-level `const`, which the repo-root convention "never write
code outside classes" otherwise forbids. **This is the documented exception**,
and the reason is mechanical rather than stylistic: an in-class
`this.gates.member(...)` would force `gates = $inject(...)` to be declared
above every action in the file, which is exactly the field-ordering trap
`$owns`'s repository thunk was invented to avoid. A module-level const has no
ordering constraint. Every framework primitive is shaped this way for the
same reason.

## Schemas: derive from the entity, never restate a field

**A field is declared once, on the entity, and every other schema reaches it with `pick` / `omit` / `extend`.** Alepha shares a schema across the entity, the controller and MCP; the only reason to write `z.enum([...])` a second time is that nobody noticed the first one.

This is not hypothetical tidiness. Every duplicate found in the 2026-08 pass had already drifted: `sigils.lastSeenHostname` was capped at 253 chars on the column and unbounded on the resource; an error's `sigilId` was `z.uuid()` on the API and `z.string()` over MCP; a quest's status enum existed in four places, one of which listed three values and another four.

```ts
// The whole entity minus what the caller may not read.
export const sigilResourceSchema = sigils.schema.omit({
  tokenHash: true,
  createdBy: true,
});

// A narrower view of that, for one surface.
const sigilSchema = sigilResourceSchema.pick({
  id: true,
  name: true,
  kinds: true,
});

// One field, where a tool needs just the field.
export const prioritySchema = quests.schema.shape.priority;
```

`db.default(...)` and `db.ref(...)` return the schema itself, so `entity.schema.shape.x` is the plain zod type and `.extend({ x: ... })` re-describes a field without redeclaring its type. A departure from the column is fine when it is one — say so in a comment, the way `objectiveSchema` says why `id` is required on the way out and optional on the way in.

**File layout under `src/mcp/schemas/`.** A schema shared across tools gets its own file, named after it (`prioritySchema.ts`, `entityRefSchema.ts`). A single tool's `xxxParamsSchema` + `xxxResultSchema` pair stays in its family file (`questSchemas.ts`, `feedbackSchemas.ts`, …): the pair IS one contract, and the tool's field descriptions — which are its documentation, read by every agent on connect — belong beside it. `index.ts` re-exports everything, so no call site cares.

## I18n

Two languages: English (`en`) and French (`fr`). Each package owns its own `src/web/locales/{en,fr}.ts` and `*I18n` class, augmenting `alepha/react/i18n`'s `Dictionaries` via `import type` in its `web/index.ts` (#Q5454). Core holds shared keys and `@alepha/ui` overrides (`...uiFr` at line 1 of `fr.ts`). Always use `tr()` from bare `useI18n()` — never hardcode strings.

## De-gamification (2026-07)

Lore has **no gamification currency**: no XP, no gold, no levels, no achievements, no titles, no per-project alias/avatar. All of it was removed in two passes:

- First pass killed the wall: `FeaturePaywallService` / Shop / `requiredLevel` quest gating. Ex-walled features (Reports, Quest Reminder, …) became plain owner toggles, and since epic #36 they are capability options.
- Second pass removed the remaining cosmetic progression and collapsed `characters` into `members` (migration `20260730154120_heavy_nova`: `ALTER TABLE characters RENAME TO members` + column drops — no rebuild, D1-safe). `CharacterInfo`, `AchievementEngine`, `CharacterController`, the character sheet, roster, XP bar and level-up animation are gone.
- Third pass (2026-08-20) erased **quest difficulty and its F/C/B/A/S rank letters** — column, API, MCP, CSV export, UI. This section used to list the ranks under "what survives"; that is reversed. The audit behind it: `difficulty` was a **required** input nothing consumed — no report read it, nothing sorted or filtered by it, and Lore's own code invented the value (error forwarding hardcoded `2`). The migration is the single statement `ALTER TABLE quests DROP COLUMN difficulty` (no index, no FK on that column, so SQLite takes it without a rebuild). CSV import still **accepts and ignores** a `difficulty` header, so pre-erasure exports round-trip.

- Fourth pass reverses part of the third (2026-08-23): **`quests.size`** brings back a 1-5 scale, deliberately not the one that was erased. It is a **t-shirt size** (1 XS, 2 S, 3 M, 4 L, 5 XL) that answers "how big is this" rather than "how hard is this", so it describes the work instead of grading whoever picks it up, and it needs no glossary the way F/C/B/A/S did. Distinct from `estimateMinutes`, which is a duration claim: `L` promises no number of hours, which is what lets an agent pick a bucket honestly instead of inventing a figure. Mandatory, with a column default of 3, so every pre-existing row was backfilled to M and the create form pre-selects it; the migration (`20260823120550_long_payback`) is the single statement `ALTER TABLE quests ADD size integer DEFAULT 3 NOT NULL`, which SQLite takes without a rebuild, so `quest_comments` and the `dependsOn` self-reference are never touched. The ordinal is what is stored, so ordering stays in SQL; the labels live in `web/app/components/project/quest/questSize.ts` and the MCP field description carries the mapping.
  - ⚠️ **It has no reader yet.** Nothing sorts, filters or reports on `size` today, which is the exact charge that killed `difficulty` and the reason mandatory raises the stakes rather than lowering them. Known and accepted at the owner's call, not an oversight to copy: the sort, the filter and a Reports breakdown are what make the field worth its mandatory question.

What survives, deliberately:

- The RPG **vocabulary** for the work inside a project (quests, folios, sigils) — flavor, not mechanics. **This is the whole of it**: the identity principle settled on 2026-08-20 is that Lore's RPG surface is vocabulary only, because "quest" names the agent-facing unit of work better than "task" (which can mean a markdown checkbox, a Jira ticket, anything). Mechanics are not identity. The container itself is deliberately _not_ RPG-flavored — see "The Lore of Lore" above for why it's `project`, not `campaign`.
- One glyph with a game heritage, `Signature` on Accept / "took the quest". The icons read sober since #Q3588: a quest is `SquareCheckBig` everywhere it is shown, and Complete is `CircleCheck`, the done status's glyph.

Do not reintroduce progression mechanics without an explicit decision — the goal is a neutral tool usable with other people; the metaphor describes the work, never the person.

## Key dependencies

- **CodeMirror 6** (`@codemirror/{state,view,commands,language,autocomplete,search,lang-markdown}` + `@lezer/highlight`) — the Edit half of the shared markdown surface lives in `@alepha/ui/markdown-editor` (`MarkdownEditorInner.client.tsx` stays client-only behind `ViteUtils.isClientModule`), and Lore wraps it in `src/web/app/components/shared/markdown-editor/MarkdownEditor.tsx` + `LoreMarkdownEditor.client.tsx` solely to plug in `[[` wiki-link and `@` mention completions and `.lore-md-edit` / `.lore-md-view` styling hooks. So the server bundle carries no CodeMirror at all (1.6 MB with the grammars). It is a **View/Edit toggle**, not a WYSIWYG editor: View renders through `@alepha/ui`'s `MarkdownView`, Edit is raw markdown. Per-context image upload is unchanged (folios → folio blobs; quests → attachments, embedded ids merged server-side by `QuestService.mergeEmbeddedAttachments`), but an upload now inserts `![name](assets/x)` **as text** — no `<img>` is ever written, and there is no live resize. The feedback request form keeps a plain textarea (its own paste/drag attachment flow).
  - Default mode is **content-based**: a folio with content opens in View, an empty one in Edit; quest surfaces always start in Edit. See folio #33.
  - ⚠️ **`@mdxeditor/editor` and the whole Lexical tree were removed.** Anything you read describing a formatting toolbar, `renderToolbar`, an editor "realm", `useEditorRealmCommands`, `normalizeEditorMarkdown` or the `.lore-mdx` CSS predates this and is wrong. The reader-side `rehypeSafeImg` in `@alepha/ui` went with it, so **no raw HTML is rendered as markup anywhere** now.
  - ⚠️ **`yarn dedupe '@codemirror/*'` after touching these deps** — `yarn add` will happily resolve a second `@codemirror/view` alongside the nested copy other packages pin, and two copies means incompatible `KeyBinding` types and a typecheck failure in `keymap.of([...])`.

## Transactions in Lore (#E217)

Lore runs on **SQLite and Postgres**, both of which have real transactions (`database.transactional(...)` / `$transactional()`). Keep transactions narrow and respect Postgres' `25P02` rule:

1. **Keep transactions narrow around the atomic DB core.** Never wrap external calls (HTTP, email, storage, webhooks) or long workflows inside a transaction.
2. **Never catch a failed SQL statement and continue inside a transaction (Postgres `25P02`).** On Postgres, any failed statement aborts the surrounding transaction so every later statement fails with `25P02` (`current transaction is aborted`). Use `ON CONFLICT DO NOTHING` / `ON CONFLICT DO UPDATE` (as `FolioNameService.claim` and `AreaService.ensureArea` do) instead of catching `DbConflictError` in a retry loop inside a transaction.
3. **Defer post-commit side effects with `DatabaseProvider.afterCommit()`.** Callbacks registered via `afterCommit` run in order after the outermost transaction commits (and are discarded on rollback). Outside a transaction they run in place.
4. **Optimistic concurrency and preconditions still apply.** `db.version()` + `save()` on `quests`/`folios`, guarded `WHERE` clauses, and safe write orders on multi-step workflows remain the right tool where a handler reads through `$ownsProject` before writing.

### Writes after the main write are best effort (#Q2555)

Once an action's main write has committed, what follows it (the audit row, a link sync, a mention, a revision) must never fail the action: a 500 for a change that happened invites a retry that repeats it.

- **Audits are best effort and transaction-safe**: `LoreAuditService.record` catches a failed insert, logs it at error level and answers success. When called inside an open transaction (`DatabaseProvider.inTransaction`), it defers to `DatabaseProvider.afterCommit()` so an audit failure never aborts a Postgres transaction and a rolled-back transaction records no audit. Never wrap a `logSuccess` in your own try/catch. `AuditService.create` (the admin API) still throws.
- **`BestEffort.run(label, step)` refuses to run inside an open transaction** (`api/services/BestEffort.ts`): calling it while `DatabaseProvider.inTransaction` is `true` throws an `AlephaError` so a Postgres `25P02` trap fails loudly in tests too. Place best-effort steps outside `database.transactional(...)` or defer them through `DatabaseProvider.afterCommit()`.
- **A step finishes when the client has left** (#Q6942): the write before it stays, so `run` shields it from its request's signal, which refuses every read once the client is gone. A step with a `catch` of its own, or a read needed before the step (the subject of a mention), goes in `BestEffort.finish(...)`, and `report` logs its failure. Never `context.detachSignal` here: that signal aborts as soon as a stop begins. Only work that is a job's own, such as a sweep, passes `{ cancellable: true }`, and its loop checks the signal between two items.
- **An error-level log is an error**: the sigil reports every `log.error` (#Q2557). So a swallowed failure still reaches the errors inbox, and an expected condition logs at `warn`.

## Inventory

What this package holds, with the notes that are not obvious from the code. Moved from `apps/lore/AGENTS.md` with the code (#E75); `yarn w lore inventory` prints the route table and the atoms from the live code.

**Controllers (4)** - `AdminMcp` (`GET /admin/mcp/calls`, behind `admin:analytics:read`: the MCP tool-call timeline and the per-tool leaderboard split by outcome, drawn on `/admin/mcp`. Admin rather than a project page, because a tool call is not scoped to a project and the audience is whoever maintains the tool descriptions), `ProjectRank` (one action: the three bases a new rank starts from, admin, member and viewer; everything else about ranks is `alepha/api/organizations`), `Invitation`, `Project`.

**Entities (6)** - `files`, `folioLinks`, `identities`, `projects`, `sessions`, `users`.

**Services (9)** - `McpCallTimings` (a `$hook` set that tallies the database statements of each request and logs one `MCP tool call` line per tool call: tool, outcome, `wallMs`, reads, writes. The measure #E76 is judged on (#Q2634, folio #F1362). Listed in `LoreCoreMcp`'s services for the reason below), `McpCallRates` (a `$hook` on the framework's `mcp:tool:end`, writing one point per MCP tool call into the `mcp_calls` `$analytics` dataset - the chart of #E65's premise, since a tool READ leaves no row anywhere else in Lore. ⚠️ Nothing injects it, so it is listed in `LoreCoreMcp`'s services; a `$hook` reaches a subscriber only if it was constructed), `LoreAuditService` (the framework's `AuditService` with one addition: every project-scoped audit row also writes a point into the `project_activity` `$analytics` dataset, best effort, skipping the app layer rather than filing it under an empty project - #E65. Substituted in `LoreCoreApi`'s own `register()`, because a substitution has to be recorded before anything resolves what it replaces), `ResourceLinkService`, `ProjectActivityService`, `ProjectLimits`, `ProjectSecurityService`, `ProjectPermissions` (the effective set: application permission AND rank AND capability), `ProjectRankPresets`.

**MCP tools (1)** - `ProjectTools` (including `project_activity`, the one call for everything that moved since a timestamp).

Organization membership, rank definitions, and invitations are owned by `alepha/api/organizations`; Lore's own `members`, `rank_definitions` and `invitations` tables were dropped with #E74.

## Project events and subscriptions (#E159)

Lore tells people and systems that something happened. The automation engine
(graphs, schedules, conditions, actions, shared variables) was deleted by
#E159 (spec #F1526). Do not grow events or subscriptions into rules again: a
subscription notifies or calls a webhook, with no condition, no editable
message, no schedule and no action on Lore data. The one thing that runs on an
event or a schedule is an agent automation (below), by the owner's decision
on #E172.

### Nothing outside a subscription (#Q4802)

⚠️ **Lore never notifies anyone outside a subscription, and never emails by default.** A message (inbox or email) is sent only because an `event_subscriptions` row asks for it. Do not add a `$notification(...).push` that goes around it: add a project event, and let whoever wants it subscribe. The only pushes outside that path are:

- **system messages**: the framework's auth mail (sign-in codes, password resets, address checks) and `InvitationNotifications`;
- **two explicit requests**: `QuestReminders` (only the assignee sets a reminder on their own quest) and `PromptReplyMail` (the member a run's `member` arg names), each saying so in its class comment.

A **mention** is the personal event `mention` (`MentionEvents`, a catalog entry with `personal: "member_id"`): `MentionNotifier` and `ChatMentionNotifier` emit it, one per member named, and only that member's own row delivers it. `SubscriptionService` refuses a channel or another member on it, `PromptTriggers` refuses it as a trigger, `ProjectEventDelivery` hears no listener on it and `ProjectEventReader` (`event_list`) never lists it, so a private room's mention stays in the room. Joining a project (an invitation accepted, a project created, an admin joining) writes the member's `mention` row, `inapp` and `push` (#Q6134), through `MentionEvents.subscribe`; migration `mention_subscriptions` wrote it for every member before. A row the member deletes is never written again while they stay a member.

## Agent runs on events and schedules (#E172, #E174)

The one thing that runs on an event or a schedule is a prompt's trigger (#Q4277, see "Prompts" above): it starts agent jobs, nothing else, with no graph, no steps, no condition language and no action on Lore data. A need for more is a new epic.

### A change and its event: `SourceRepository` and transactions (#Q3899, #Q5332)

A change and its project event commit in one `database.transactional(...)`
transaction:

- `SourceRepository` (`sourceCreate`, `sourceUpdate`, `sourceSave`) wraps the
  repository write and `ProjectEvents.emit(...)` in a transaction, so either
  both commit or neither does. A missed version or `where` predicate throws
  `ConflictError` ("Source transition was already recorded"), which callers
  (epic completion among them) catch outside the transaction.
- Thresholds (`ProjectThresholds.fire`) and reminders (`QuestReminders`) wrap
  their guarded `updateMany` and `ProjectEvents.emit(...)` in
  `database.transactional(...)`, emitting only when the guarded update claimed
  the row.

### Events: `ProjectEvents` and `ProjectEventCatalog` (#Q3889)

- `project_events` holds one row per event: name, subject kind and id, the
  fields its message reads, and when it happened. Kept 30 days, pruned by
  `ProjectEventJobs`.
- `ProjectEvents.emit` joins the caller's open transaction (or opens one via
  `database.transactional(...)`), writes the `project_events` row, and
  enqueues `project-events.deliver` via `JobProvider.push` only when an unmuted
  subscription exists for that event, so an event nobody follows costs one
  insert. `JobProvider.push` inserts the `job_executions` row inside the open
  transaction and dispatches it via `DatabaseProvider.afterCommit()`; the job
  sweep recovers a lost dispatch.
- `ProjectEventCatalog` holds the definitions. Plan registers its own
  (`WorkProjectEvents`), Ship its own (`ShipProjectEvents`); a source injects
  its package's registration class, so a spec booting one package still knows
  its events. Each definition is also a framework `$webhook`, registered by hand
  through `WebhookService.register`.

**Adding an event** takes, in its package's registration class:

1. a catalog entry: `name` (`resource.verb`, matched by the job and webhook
   name rules), `label`, `resource`, `subject`, `fields`;
2. `needs`: the capability, and the option when there is one, so the event is
   **Unavailable** where it cannot fire;
3. `permission`: the read permission a recipient must hold, checked at
   delivery by `ProjectRecipients`;
4. `filter` when it narrows to one subject (`{ field: "host_id", resource:
   "host" }`), with its options for the form;
5. `message(fields, lang)`: the fixed title and text, in English and French;
6. the `emit` beside the write, through `SourceRepository` or inside the same
   `database.transactional(...)`, never after it;
7. the EN and FR labels `notifications.event.<name>`.

### Subscriptions and channels (#Q3890, #Q3891, #Q3900)

- `event_subscriptions`, unique on `(projectId, key)`: `key` is
  `event|filter|member:<id>` or `event|filter|channel:<id>`. A row names a
  member with channels (`inapp`, `email`, `push`) or one project channel, and can be
  muted.
- Permissions: `subscription:read` sees every row, `subscription:manage`
  subscribes another member and manages channels. Without them a member sees
  and changes only their own rows. `ProjectPermissions` special-cases
  `subscription:` only.
- `ProjectRecipients.refusal` is checked at delivery, not at subscription: a
  former member, a disabled account, or a missing read permission receives
  nothing, silently.
- `ProjectEventDelivery` runs one memoised step per subscription and channel.
  Inbox goes to contact `lore-user:<id>`; email through the member's
  preferences (category `notifications`); Discord through the
  `lore:project-event:discord` template; a webhook through
  `WebhookOutbox.enqueueIds`, with the envelope id equal to the event id, so a
  receiver dedups retries on `webhook-id`.
- `notification_channels` (renamed from the automation channels) holds the
  project's Discord and webhook channels; `ProjectChannelService` and
  `ProjectChannelController` (`/projects/:projectId/channels`, secret rotation)
  own them. A webhook channel is backed by a framework `webhook_endpoints` row
  scoped `project:<id>`. A URL never travels through MCP or the CLI.

### The hourly job (#Q3893, #Q3894)

`HourlyJobs` runs `project-events.hourly` on `0 * * * *` and calls every check
registered with `HourlyChecks`: Plan's quest reminders (`QuestReminders`, one
indexed query on `reminderNextAt`, claimed in a guarded batch, `quest.reminder_due`
recorded with it), Plan's dated holds (`QuestHoldLifts`, #Q4408: one indexed
query on `heldUntil`, each lift conditioned on the date it read, the quest back
in To do with a line in its discussion) and Ship's open-errors threshold
(`ProjectThresholds`). A
check must be cheap when nothing is due. Thresholds are edge-triggered: an
armed flag fires once, and rearms when the value comes back or the threshold
changes.

### Surfaces

- Web: **Settings ▸ Notifications** (`ProjectSettingsNotificationsPage`, the
  **Channels** tab `ProjectSettingsNotificationChannelsPage`) and
  `SubscriptionBell`, the bell on a monitor, a host, Apps, Releases and the
  Feedback inbox: a shortcut to the same rows. A click always opens its
  dialog, and nothing is written before it is saved (#Q6808); a bell over
  several events offers them as a multi select, starting from its `defaults`
  for a viewer who has none of them. The Apps bell covers `monitor.down`,
  `monitor.up`, `deploy.failed` and `deploy.succeeded`, of what is on (Uptime,
  deploys), and shows while either is.
- MCP: `event_catalog`, `event_list`, `subscription_list`, `subscription_set`
  (`NotificationTools`); CLI `lore event`, `lore subscription`. They call the
  services the page's actions call.

### The automation tables are gone

#Q3902 dropped the five tables the automation engine wrote. The stored
activity channel value `"automation"` stays: past audit rows carry it.

## The member feed

One socket per signed-in tab (#Q4759), `/ws/feed?roomId=<own user id>`, served by `MemberFeedSocketController` and held by `MemberFeedConnection`, an overlay core mounts at the layout's root on every page. Any package pushes to it: `MemberFeed.emit(userIds, { kind, data })` on the server, naming the members allowed to see the frame (send only on a change, never on a timer); `useMemberFeed(kind, onFrame, onResync)` on the page. A frame a tab sends goes to the handler a package registered for its kind on `MemberFeedHandlers`. A frame is a hint: on every reconnection, and on a first connection slower than half a second (#Q6933), every listener's `onResync` reads again; a prompt one does not, or every page load would read twice. A handler that wants fresh data calls the hub's `refresh(key)`, never `invalidate` itself: in a hidden tab the key is only marked, and invalidated once the tab is visible.
