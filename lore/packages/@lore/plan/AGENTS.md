# AGENTS.md: @lore/plan

**Plan**, Lore as Jira (#E75, folio #F1356; the pillar since #E143): quests, epics, releases, areas, the kanban and feedback. It imports `@lore/core` only (`check:conventions`, `scripts/conventions/lore-package-graph.ts`), and reaches the other modules only through a core registry or a core link. Read the repository's `AGENTS.md` first, then `packages/@lore/core/AGENTS.md`: the barrels, the registries this package fills, and the conventions every package shares.

## Layout

The source keeps the directory structure it had in `apps/lore/src` (`api/`, `mcp/`, `web/`, `testing/`), so the package's files import each other relatively; everything else reaches it through its barrels, `@lore/plan/api`, `./mcp`, `./web`, `./schemas` and `./testing`, with the rules core's `AGENTS.md` gives for keeping them cheap. A barrel exports only what something outside `src/` imports (the entries, another package, `apps/lore/test`, `apps/e2e`, this package's `test/`): a name that becomes needed outside is added to its barrel then, and nothing is re-exported in advance. Its three modules, `LorePlanApi`, `LorePlanMcp` and `LorePlanWeb`, import core's module first, so booting one boots what it depends on; `LorePlanWeb` injects its router, its shell and its project loader from `register()`, never through `services`.

## Tests

`test/` holds the specs whose subject is Plan, and they boot `LorePlanApi` (and `LorePlanMcp`) alone, through `@lore/plan/testing`: `WorkTestEntities` (core's bag plus the quest tables), `createTestQuest`, `createTestEpic`. A spec that needs another module registered is a scenario and lives in `apps/lore/test`.

Notable:

- `release-changelog.spec.ts`: the changelog reads what is ATTACHED to a release (`quests.releaseId`), not what completed inside a time window.
- `quest-csv-formatter.spec.ts`: the CSV export, read back through a test-only CSV reader (quest import was deleted in #E48).
- `project-reports.spec.ts`, `project-leave.spec.ts`, `quest-objective-history.spec.ts`, `quest-reminder.spec.ts`, `quest-feedback-link.spec.ts`, `my-feedback.spec.ts`, and `feedback-*.spec.ts` for the Feedback module (attachments, rate limits, `source` provenance).
- `user-deletion-hook.spec.ts`, **regression guard**: `UserDeletionHook` refuses `deleteMyAccount` while the account still owns projects, and the account survives the refusal. Load-bearing because `projects.createdBy` has **no foreign key**: deleting an owner cascades nothing and leaves a project failing `assertOwner` for everybody, which nothing in the schema or the migrations can catch. Also pins that the hook's message reaches the client as a 409 with its text intact.

## Routes

Defined in `src/web/app/WorkRouter.ts`. The reporter's own feedback is not a route: it is the `feedback` section of the account dialog, declared in `WorkAccountSections.ts` with `$settingsSection`. A module's project pages join `CoreRouter`'s `project` layout through `$pageProject` (`parent:`). Route names (the `$page` keys) are what `router.path(...)` / `router.push(...)` consume.

| Path                                   | Route name                 | Page (lazy)                                   | Notes                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| -------------------------------------- | -------------------------- | --------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `/:projectSlug/quests`                 | `projectQuests`            | `project/ProjectQuestsTable.tsx`              | Quest list grouped by area. Its loader gates on the **Plan** capability and fetches nothing else; a bare `/:projectSlug` no longer reaches it                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `/:projectSlug/quests` (Board view)    | `projectQuests`            | `project/ProjectKanbanPage.tsx`               | The Kanban board: no route of its own since #Q3724, the Board view of `/quests`, the List's sibling, chosen on the page's tabs (`QuestsPlate`), kept in `questsViewAtom` (a cookie) and rendered by `ProjectQuestsView`. Its first column is Draft (#Q4376)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `/:projectSlug/releases`               | `projectReleases`          | `project/releases/ProjectReleases.tsx`        | Every release in the project, one flat `DataTable`: state chip, tag, progress, date, and a row menu carrying the create entries for the next versions (labelled with the tag they create, offered only from the frontier row of each line by `releaseBumps.ts`, and opening `ReleaseCreateDialog` pre-filled, tag and "Depends on" (the row's release), rather than writing), Set as default / Clear default, and Delete (`useDeleteRelease.ts`, whose confirm names a published release's frozen record and a lost default), plus a bulk Delete over the checkbox selection. Draft, open and released are a FILTER rather than sections, and the **default** release wears a second chip beside the state one (`ReleaseDefaultBadge`) because it is orthogonal to the state. Ordered by parsed tag (`api/releaseOrder.ts`), **never by `tag` as text and no longer by `number`** - semver does not sort as text                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `/:projectSlug/releases/:releaseTag`   | `projectRelease`           | `project/releases/ProjectRelease.tsx`         | One release: a full-width **plate** (tag, state chip, meta line, progress bar, Publish, or Open on a draft) over **five tabs** - Overview, Contents, Flow, Changelog, Artifacts - bound to `?tab=` by `useDetailTab`. Flow (`ReleaseFlow.tsx`, laid out by `releaseFlowLayout.ts`) draws the attached epics as clusters of their own questlines with `epics.dependsOn` as the edges between them, from the same `contents` the shell fetched for Contents, under the questline's pan-and-zoom viewport; the layout's scroll region is off for it, as it is for the changelog. Its cards are links to the quest page, not the epic Flow's dialog: the rows it is drawn from are not full resources. Deliberately **not** `DetailLayout`: a release's identity is four facts wide, and the artifact table and epic cards want the frame. Editing is a dialog (`ReleaseEditDialog`), not an inline card. Artifacts reads the real registry since epic #18 (`GET /api/projects/:projectId/artifacts?tag=`), matched on **tag equality** with no join table and no foreign key - so retagging a release changes what it shows, which is what the edit sheet warns about. `releaseArtifactsPreview.ts` and its "Preview" chip are deleted. Addressed by its TAG (`/alepha/releases/0.28.0`), and the param is `releaseTag` for the reason `:epicNumber` is not `:number`. No loader: the project route already holds every release with its rollup in `currentReleasesAtom` |
| `/:projectSlug/reports/flow`           | `reportsFlow`              | `project/reports/ReportsFlow.client.tsx`      | Quests completed and created, how long they took, what is open. Releases and Feedback sit beside it; Overview and Quality are core's, Agents is Prompts', Delivery is Ship's and Folios is Remember's (#E255)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `/:projectSlug/reports/quests`         | `reportsQuests`            | `shared/RedirectPage.tsx`                     | Redirects to Flow, for the links people hold (#Q3016). `/backlog`, `/planning`, `/support` and `/team` redirect the same way                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `/:projectSlug/reports/members`        | `reportsMembers`           | `shared/RedirectPage.tsx`                     | Redirects to Agents, or to Overview with Prompts off                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `/:projectSlug/feedback`               | `projectFeedback`          | `project/feedback/ProjectFeedback.tsx`        | Owner inbox: triage bug/feature requests                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `/:projectSlug/epics`                  | `projectEpics`             | `project/epics/ProjectEpics.tsx`              | Epic list                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `/:projectSlug/epics/:epicNumber`      | `projectEpic`              | `project/epics/ProjectEpic.tsx`               | Epic detail (param is the per-project `number`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `/:projectSlug/quests/:shortId`        | `projectQuest`             | `project/quest/QuestView.tsx`                 | Quest detail (param is the integer `shortId`, not a UUID). From the board it opens as `ProjectKanbanCard`, its `overlay`: a sheet over the mounted board, and a reload is this full page                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `/:projectSlug/quests/:shortId/graph`  | `projectQuestGraph`        | `project/quest/QuestQuestline.tsx`            | One quest's questline, drawn with the same `Questline` map as the epic's Flow tab. ⚠️ A quest that belongs to an epic never renders here - the loader redirects to `/epics/:epicNumber?tab=flow`, since that map already exists beside the epic's own chrome. The route name and the `/graph` path are kept because they are links people hold                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `/:projectSlug/settings/areas`         | `projectSettingsAreas`     | `…/ProjectSettingsAreasPage.tsx`              | Settings > Quests > Areas (#Q6488): the areas with their stats, bulk merge, and delete of an empty one. Listed with `area:read`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `/:projectSlug/settings/areas/:areaId` | `projectSettingsArea`      | `…/ProjectSettingsAreaPage.tsx`               | One area: rename, merge, delete. Param is the area's `id`, not its name: a rename must not change the URL under the person doing it                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `/:projectSlug/settings/work`          | `projectSettingsWork`      | `…/ProjectSettingsWorkPage.tsx`               | Settings > Quests, first tab (#Q6488): Plan's own options (Estimates, Timer, Reminders, Cost, My quests)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `/:projectSlug/settings/work/board`    | `projectSettingsBoard`     | `…/ProjectSettingsBoardPage.tsx`              | Settings > Quests > Kanban: the columns, card style                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `/:projectSlug/settings/work/tags`     | `projectSettingsTagColors` | `…/ProjectSettingsTagColors.tsx`              | Settings > Quests > Tags: the tag colours                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `/:projectSlug/settings/work/feedback` | `projectSettingsFeedback`  | `…/ProjectSettingsEntriesPage.tsx`            | Settings > Quests > Feedback: the `SettingsEntriesRegistry` sections, `#feedback` (Plan's trusted reporters) then `#errors` (Ship's). Listed while one is visible. `/settings/entries` and `/settings/errors` redirect here                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `/:projectSlug/request`                | `projectFeedbackRequest`   | `project/feedback/ProjectFeedbackRequest.tsx` | First-party feedback form (login required). Top-level, **not** nested under the `project` layout: no membership check                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |

## State atoms

Live in `src/web/app/atoms/`, filled by this module's `ProjectLoaderRegistry` entry or its own route loaders, and cleared on leave.

**Per-project (set by `project` route loader)**

- `currentAssignedQuestsAtom` — quests assigned to the viewer
- `currentReleasesAtom` — release list
- `currentFeedbackCountAtom` — pending-feedback badge for the project header
- `currentQuestCountAtom` — open-quests badge for the project header (new: Quests has no feature gate, unlike Errors/Feedback, so this badge is always on)
- `currentEpicCountAtom` — draft-epics badge beside Epics: the plans still being written. `countOpenQuests` leaves drafts out, so the Quests badge never counts a draft epic's quests; they are listed (the Status filter's Draft, the epic's page, the board's Draft column), and this badge is what says, from the sidebar, that such plans exist. Kept current by `ProjectEpics` and `useCurrentEpicRefs`, and by `useKanbanMove` when a board drop marks an epic ready
- `currentAreasAtom` — every area of the project, and the ONLY list the area pickers read. They used to read `project.areas`, a stored JSON array, which left ten production areas visible on the board and yet unselectable

**Per-resource (set by their route loaders)**

- `currentQuestAtom` — active quest detail
- `currentEpicAtom` - the open epic. It exists for the breadcrumb, which `ProjectView` renders one layer ABOVE the route: the layout only sees `epicNumber`, and a number is not a title. Same arrangement as `currentInstanceAtom`

**Cookie-persisted UI preferences**

Both are `persist: "cookie"`, not `localStorage`, and for the same reason: `ProjectView` decides these layouts during SSR, on first paint, where web storage does not exist. A localStorage-backed atom reads empty on the server, so the preference would lose one frame every load.

- `questLogCollapsedAtom` — whether the Quest Log pane is collapsed to its rail. Deliberately kept out of the deleted `questsViewAtom`, which is why it survived that atom's retirement
- `kanbanFiltersAtom` — the board's filter bar, remembered across navigation and deliberately NOT in the URL: a filter bar writes on every keystroke, which is the write-back half of #156 that made every sidebar link dead. Carries its `projectId` so filters never leak between projects

**Kanban ↔ Header communication (the pattern that needs explaining)**

- `kanbanReloadAtom` — bumped by the Header's create button (`ProjectActionsCreateButton.tsx`) to trigger a board reload

It lives in `atoms/kanbanReloadAtom.ts`.

## The board is a tab of Quests (#Q3724)

The board has no route of its own: List and Board are the two views of `/quests`, switched by the tabs of `QuestsPlate`, the layout page of `projectQuestsLayout` (none on a phone, which has the List only), and `ProjectQuestsView` renders `ProjectQuestsTable` or `ProjectKanbanPage` by `questsViewAtom`. It was `projectKanban` at `/:projectSlug/kanban` (epic #2), then `/quests/board`, before. A card opens as `projectQuest`'s overlay, a sheet over the mounted board.

**`questsViewAtom` holds the choice**, `persist: "cookie"` so SSR draws the right view on first paint, written only by a click on a tab. **A bare `/:projectSlug` lands on the dashboard**, and nothing may send a project URL anywhere else: the `projectQuestsLayout` loader gates on Plan and fetches nothing.

⚠️ **What #156 was, so it does not come back by another route.** #156 was a `useEffect` seeding `?view=` from `localStorage` during render: `useRouterState` is a global store, so it fired on the OUTGOING render of every navigation away, saw the _next_ route's empty query, and bounced the user straight back — every sidebar link was dead while the board was the stored view. Never a `?view=` param with a write-back: the cookie, written by a click, has no outgoing render to misread. `quest.spec.ts`'s "leaving the board actually leaves it" still guards the history.

**Header ↔ board.** `QuestCreateMenuSheet` derives "on the board" from `routerState.name === "projectQuests"` and the `board` view. After creating a quest there it bumps `kanbanReloadAtom`, which `KanbanBoard` watches to reload in place — which is why the board fetches itself rather than taking a route loader's data.

## QuestView Reusability

`QuestView` works in two contexts:

1. **Project page** — rendered as a route (`/:projectSlug/quests/:shortId`), reads from `currentProjectAtom`, navigates via router
2. **Kanban drawer** — rendered inside a `Drawer`, receives `onClose` and `onQuestChange` callbacks

When `onClose` is provided, it's used instead of router navigation. When `onQuestChange` is provided, it's called on quest mutations so the parent can update its state.

## QuestCreate Navigation

`QuestCreate` accepts an optional `onCreated` callback. When provided, it's called instead of the default `router.push("projectQuest", ...)` after creating a quest. Used by the header while the board is open, so creating a quest does not navigate off it. The exception is "Create and accept" whose accept is refused: the form awaits `onCreated`, then opens the quest and says why, unless `onCreated` answered `false` because it did not keep the quest.

## Draft releases (#Q6382)

`releases.draftAt` is a third state beside open and released, never set with
`releasedAt` or `defaultSince`. `ReleaseDraftService` holds every rule:

- **It holds only drafts.** `QuestUpdateService`, `EpicController.updateEpic`
  and `attachQuest` ask it before writing; `ReleaseAttachmentService.resolveTarget`
  hands them the draft release, so a move to an open one reads nothing more. A
  new path that sets a `releaseId` must ask too.
- **An epic and a release given together are judged on the end state**
  (#Q6389): `updateQuestById` takes `epicId`, judges the release with that epic,
  saves the fields, then moves the epic, in one transaction. Never move a
  quest's epic in a second call beside an update.
- **Nothing in it is readied or accepted**: `readyQuest`, `acceptQuest` and
  `setEpicStatus` refuse first, naming the release, before a refusal naming the
  quest or the epic would send the reader to a step the release refuses.
- **It opens with the default**, in `DefaultReleaseService.set`'s one statement,
  and opening readies nothing.
- **Back to draft is a guarded statement** (two `notExists`), so a quest readied
  meanwhile leaves it open.
- **What reads "the open release" leaves drafts out**: the status bar, the
  reports, the outlook metric, a run's current release. Pickers offer them,
  through `useReleaseLabel`, which marks them.

## Releases depend on releases (#Q6321)

`releases.dependsOn` is a self-reference like `epics.dependsOn` (optional,
`ON DELETE SET NULL`), set from the release's edit sheet, `--depends-on` and
`dependsOn_tag`. `ReleaseDependencyService` refuses another project's release,
a self-reference and a cycle on write.

- **It gates the ACCEPT, until the predecessor is PUBLISHED** (`releasedAt`),
  not until its quests are done. `ReleaseGateService` holds the rule, called by
  `QuestLifecycleService.acceptQuest`: the direct predecessor alone, and a
  quest's own release before its epic's. Assigning, holding, shelving, editing
  and work in progress are never refused.
- **`metadata.waitsForRelease`** on a quest nobody started says what it waits
  for: the page, the board, MCP and the CLI all read that, never the rule again.
- **The built-in work prompts leave a waiting quest out** (`PlanPrompts`), or a
  trigger would start a run Lore then refuses.
- **An epic that starts takes no default release that itself waits**
  (`EpicWorkflowService.startableDefault`): its next quests would be refused.

## Epics depend on epics

**The order between epics is recorded, not described.** `epics.dependsOn` is
a self-reference (`ON DELETE SET NULL`, optional, no column default), and the
epic page says "After Epic N" or "Blocked by Epic N" from it. It replaced
prose: "Depends on epic #14 landing first" in a description cannot be
rendered or checked.

⚠️ **It is a GATE since epic #31 (2026-09-04), like `quests.dependsOn`.**
It gates the START: the first quest of a `ready` epic is not accepted
while the predecessor is not `completed`
(`EpicWorkflowService.assertQuestWorkable`). Marking the dependent epic ready
is allowed, so a chain can be specified at once; that moved from Begin to the
start with #Q2223. It shipped advisory on 2026-09-01,
on the reasoning that epics overlap by design and a refusal would make people
stop setting the field; three days later the advisory channel had measured
zero (epic #27 was worked to 9 of 9 while `planned`, by an agent told the
status on every call), and the column comment now records both decisions.
`EpicDependencyService.spec.ts`'s test that was written to go red when the
gate arrived went red as designed and is its own opposite now. **Cycles ARE
refused** on write, which was always a different question: `A → B → A` is an
order nothing can follow. The epic page says "Blocked by" off
`dependsOnStatus`. MCP speaks in per-project
numbers (`dependsOn_number`, `0` clears), the HTTP API in ids, the same split
`quest_*` makes.

**An epic's status is the permission (epic #31), and only two of its five
statuses are set by hand (#Q2223).** `draft | ready | in_progress |
completed | shelved` (`shelved` since #E78, below): `setEpicStatus` moves between `draft` and `ready`, both ways,
and takes no other value; the first quest of a ready epic accepted
moves it to `in_progress` (`EpicWorkflowService.startIfReady`, which
also attaches the default release), and the request that completes or
shelves its last open quest moves it to `completed`
(`completeIfResolved`), which is terminal. Every rule lives on
`EpicWorkflowService`, once: a quest is accepted or completed only
while its epic is `ready` or `in_progress`, and assigned in any status but
`shelved` and `completed` (a plan-only verb, like unshelve and unhold); it enters, leaves or is deleted
only while the epic is `draft` or `ready` (no carve-out for completed
quests, by decision); a ready epic whose quests are all shelved stays ready.
Shelve and unassign are never refused by status, and unshelve is refused
only under `completed`. Folios attach in every status. The refusal strings
are the interface an agent reads, so they name the epic; a draft epic's
refusal deliberately does NOT tell the agent to mark it ready, since whether
a spec is done is the owner's call.

⚠️ **A draft epic's quests are drafts, and no read looks at the epic's status
(#E178, folio #1552).** `quests.draftAt` is set on a loose quest asked to be a
draft and on every quest of a `draft` epic nobody took or finished, its held
and shelved ones included; `QuestDraftService` is its only writer, but for a
quest moved into a draft release (`QuestUpdateService`). Every list,
count and report leaves a draft out with `draftAt IS NULL`, beside the
`shelvedAt IS NULL` it already had: the quest list with no status or with
`statusOp: not` (a status list naming `draft` returns them, and an `epic`
filter keeps its epic's drafts), the `on_hold` filter (a held draft is out),
`OpenQuestScope` and the dashboard tiles (the Board Columns tile has no Draft
pill and never counts one in To do), `ProjectReportsService` and the tag
tally. They are listed, never hidden: the Quests list's Status filter names
`draft` (#Q4375), an epic's Quests tab shows its own, and the kanban has its
Draft column (#Q4376, below). A completed quest is never a draft, so finished work in a
draft epic always counts. `quests_open_idx` names `draft_at` for it. The
read filter on the draft epics' ids that this replaced is gone (#Q4374): do
not bring back a filter on `epic.status` for a quest list.

**Where a draft is drawn and not left out (#Q4380).** An epic's progress
(`EpicProgressService`) and a release's (`ReleaseContentService.progressOf`)
count a draft as open work, in `total` and no other bucket: no fifth bucket,
so no ratio moves. A release row (`releaseContentQuestSchema`) carries
`draftAt`, `questBucket` answers `open` for it and `questStatus` `draft`, for
the Draft chip on `ReleaseQuestRow` and the release Flow. The questline
(`QuestlineLayout.stateOf`) has a `draft` state, tested after `shelved`,
whatever the predecessor; its dependents read `waiting`. A quest whose
predecessor is a draft says so: "Blocked by draft" on its page
(`getQuestLine` carries `draftAt`), and `acceptQuest`'s questline refusal
through `QuestDraftService.blockedBySentence`, which names the epic when the
epic owns the draft.

**The prompts and the draft (#Q4381, #Q4809).** `work-quest`, `work-epic` and
`work-loose-quests` file what they find in passing and will not take as a
loose quest to do, tagged `needs-answer` or `needs-human` when it waits on a
person (`prompts/foundWorkRule.ts`): a draft nobody read piled up in every
project, so a draft is only what a person marks as one; `review-epic` says an
epic's quests are drafts until it is ready. `work-feedback`, `triage` and
the error hand-back still file to-do quests. A run of loose quests lists
`todo` only, and a draft plans none: `PlanPrompts.looseQuests` and
`looseQuestEvent` skip `draftAt`. Marking a draft ready emits no event, so
its run waits for the next event or scheduled check.
`apps/lore/test/prompt-drafts.spec.ts` keeps "hidden", `includeDrafts`
and "backlog gate" out of every built-in and the MCP server instructions.

**Plan's built-in bots (#E240).** `PlanPrompts` registers the job-mode bot
`@reviewer` (#Q5700: `PlanPrompts.REVIEW_BOT`, icon `search-check`, needs
`prompts`, playbook `prompts/reviewBotPlaybook.ts`) on core's
`BuiltinBotRegistry`, and `review-epic` names it with `bot`, so a review is
never `@worker`'s, the author's. The pull request half #Q5700 first carried (bot
columns on PR comments and reviews, the self-review bypass) went with #E246,
which removed Lore pull requests. It registers `@triager` too (#Q5704:
`PlanPrompts.TRIAGE_BOT`, icon `inbox`, needs `plan`, and `prompts` as every
job-mode bot, playbook `prompts/triageBotPlaybook.ts`), which `triage` and
`weekly-status` name; in a project without Plan they
run as `@runner`. And `@lander` (#Q5703: `BuiltinBotRegistry.LANDER`, core's constant;
icon `git-merge`, needs `prompts` and a connected repository via
`needs.repository`, playbook `prompts/landerBotPlaybook.ts`), which `land`
names: every Quest Flow landing job is its session. And `@worker` (#Q5857: `PlanPrompts.WORKER_BOT`, sprite `worker`, needs
`plan`, no playbook of its own), which `work-quest`, `work-epic`,
`work-feedback` and `work-loose-quests` name; in a project without Plan they
run as `@runner`.

⚠️ **`shelved` parks a whole plan (#E78, folio #1365).** `shelveEpic` /
`unshelveEpic` (`epic_shelve` / `epic_unshelve`, Shelve / Unshelve on the
epic page and the list row menu) are its only writers; `setEpicStatus`
still takes `draft` and `ready` alone. Shelve is allowed from `draft`,
`ready` and `in_progress`, refused on `completed`. It writes the epic
FIRST, so `completeIfResolved` (which only fires on `in_progress`) cannot
complete it as its last open quest goes, then hands every open quest back
to `todo` (hold lifted, assignee cleared, through
`QuestShelvingService.release`) and shelves it with
`quests.shelvedWithEpic = true`: `shelvedAt` stays todo-only, which the
derived status and the progress and release buckets rely on. Unshelve
brings back only the marked quests (as `todo`, unassigned), THEN moves the
epic to `in_progress` when `startedAt` is set and `draft` otherwise (#Q3949),
a shelved ready epic included, whose quests `QuestDraftService.draftEpic`
then makes drafts again (#Q4373). Both orders leave a retryable state: a second
call finishes the job. While shelved,
`EpicWorkflowService` refuses every verb that opens work (unshelve and
unhold included) and every plan edit, so the mark cannot go stale; a
dependent epic stays blocked, because the gate tests `completed`. Nothing
counts a shelved epic as done: the dashboard card says "shelved, N done"
rather than a ratio. `quests.shelvedWithEpic` is a plain nullable column
(`20261014204900_quest_shelved_with_epic`); `shelved` itself needed no SQL,
since `epics.status` is `mode: "text"`.

⚠️ **Deleting an epic deletes its quests (#Q2666), and only while it is
`draft` or `ready`** (`EpicWorkflowService.assertEpicDeletable`): a
started, completed or shelved epic is refused, the first pointing at
shelving. Every quest goes through `QuestDeletionService`, the path
`deleteQuest` shares (dependents, registry, links, audit), the epic LAST so
a failure halfway is retryable; it also needs `quest:delete` beside
`epic:write`. Folios are unfiled through the link delete and never deleted.
`quests.epicId` stays `ON DELETE SET NULL`: it only ever meets an already
deleted quest now, and a `CASCADE` would be a rebuild of `quests` that
skips that path. The web offers Delete on draft and ready epics only, with
the quest count in the confirm.

⚠️ **Epic reviews are a record, not chat (#E121, folio #F1460).** Each run
of "Review epic" files ONE `epic_reviews` row with its `epic_review_items`
(`question | decision | change`), and every rule lives on
`EpicReviewService`:

- **Numbers are per epic**, 1-based, from the `$sequence`
  `reviewItemNumber` scoped on the epic id, continuing across reviews and
  unique on `(epicId, number)`. Renaming that property restarts every
  epic's numbering, as with `epicNumber`.
- **Status is the permission**: filing, answering, waiving and overturning
  are allowed only while the epic is `draft` or `ready`
  (`EpicWorkflowService.assertReviewWritable`). From `in_progress` on the
  review set is locked with the quest set, and an open question stays open
  in the record.
- **Overturning a decision files a new decision** (`replaces`) and marks the
  old one (`replacedBy`); the decision log is the answered questions plus
  the decisions with no `replacedBy`. A change item names its quest or epic
  by number in `target`, never by a foreign key, so `quests` gains no child.
- **Readying an epic with open questions asks and never refuses**: the
  `EpicStatusControl` confirm names the count, `epic_set_status` and
  `lore epic set status` report `openQuestions`. Whether a spec is done is
  the owner's call.
- **Every review and every answer is an `epic` audit row** (`review`,
  `answer`, never coalesced), so both show on the epic's Activity tab.
- **Who filed and who answered** (#Q5919): `createdByBot` / `answeredByBot` beside the
  accounts. An answer a person dictated to `@lore` is signed by the bot, with no
  exception, so one it made up is visible; a member's own clears it.
- **Delete order**: `deleteEpic` deletes the reviews explicitly
  (`EpicReviewService.deleteOf`, items then reviews) after the quests and
  before the epic; the `epicId` cascades are only the project deletion's
  backstop. A project merge moves `epic_reviews.project_id` with the epics.
- `epic_get` inlines the open questions and a decision log capped at 30
  lines, read inside `getEpicDetailByNumber` beside the rollup, which keeps
  it at four database trips (`mcp-tool-trips.spec.ts`).

⚠️ It replaced epic #31's `planned | active | done` ratchet, whose Begin and
Conclude clicks carried no decision: the Work-on-it prompt told the agent to
make both, and on 2026-09-10 not one of project 1's 49 epics was `active`.
`active` and `done` were MIGRATED, not relabelled, and `activatedAt` became
`startedAt` (`20260910205427_epic_four_statuses`): the enum is validated on
read, so a row left holding a retired value fails every epic query, the
2026-08-05 shape. `test/epic-status-migration.spec.ts` applies that
migration to seeded rows. The pinned vocabulary folio (#1002) carries the
matrix in its first section.

⚠️ **`planned` became `draft` on 2026-09-11 (#Q2269)**, migrated rather than
relabelled, by `20260911141454_epic_draft_status`. That migration is
hand-written: drizzle generated a rebuild of `epics` to move the column
DEFAULT, and on D1 its `DROP TABLE` would have detached every quest and folio
from its epic. So the physical DEFAULT stays `'planned'` while the snapshot
says `'draft'`, accepted drift:
`EpicController.createEpic` is the only insert path and writes the status
itself. `test/epic-draft-migration.spec.ts` applies it to seeded rows. Why
the name: folio #1290.

⚠️ **A quest's status became `todo | in_progress | on_hold | shelved |
completed` the same day** (#Q2269), where it was `new | accepted | held |
shelved | completed`. The status is derived from timestamps, so no quest row
moved, but `20260911143021_quest_status_names` rewrites the stored copies of
the old values, which are validated on read: `projects.kanbanColumnConfig[*]
.status` (on the projects row, so a stale one fails every project read) and
the Active quests card's `statuses` in `project_dashboard_cards` and
`dashboard_cards`. `test/quest-status-migration.spec.ts` applies it to seeded
rows. `quests.history` keeps its action names (`assigned`, `held`), which are
events, not statuses. Labels go through `QUEST_STATUS_LABEL_KEYS`
(`questChips.ts`), never a key built from the status string.

**A quest says which bot worked it (#E251).** Three nullable columns sit
beside the account that did the act: `createdByBot`, `agentBot` (the assignee's,
set and cleared with `agentName`) and `completedByBot`; each history entry has
its own `bot`. The account columns, and every right, count and filter read from
them, do not change.

- **An entry of `quests.history` is built by `QuestHistoryEntries` only**, for a
  push on a loaded row, a spread and an SQL append alike: `signed(entry)` for
  what somebody did, `own(entry)` for what Lore did by itself (a reminder, a
  dated hold lifted, an ended job's hand back), which may run inside a bot's
  request. `test/quest-bot-signatures.spec.ts` scans the sources for an entry
  built anywhere else.
- **Being named is not having landed (#Q6468).** A pushed commit lands the
  quests its subject carries (`QuestLandingService.carriedBy`). A quest named
  anywhere else, or by a whole-history set (an artifact push, `lore commits
  push`), stays `landing` until each of its own commits is on the default
  branch, itself or a copy told by its subject (`stillToLand`).
- **A landing is signed only when the landing job is known (#Q5921)**, by
  `signedAs`, since no job key makes that write: Lore does, seeing a push. On
  Lore Git the push's git token names its job; another forge's push does not,
  so the running landing job signs the quests that were landing before it
  started. `Lander.landingRun` answers nothing for a job that is not the
  Lander's own on `lore/land`. The entry's `by` is the account that job runs
  for, `completedBy` stays who completed the quest.
- **`QuestResourceMapper` needs the reader**, since a job's id is answered only
  to somebody who may open that job. `mapQuestToResource` resolves the whole
  feed of one quest; `mapQuestsToResources` resolves the assignee's bot of a
  page of rows in one batch, and leaves the others out.

## Assigned is not started (#E196)

**A quest's assignee and its start are two facts.** `acceptedBy` is the
assignee whatever the status (the name is kept, no migration); `acceptedAt`
is the start, and alone makes a quest `in_progress`. So a `todo` or draft
quest may carry an assignee who has not started it.

- **`assignQuest` sets the assignee only**: a `todo` quest stays `todo` (no
  `acceptedAt`, no `kanbanColumn`), a draft stays a draft, a shelved quest
  comes back to `todo`, an `in_progress` one is reassigned with its start
  kept. Whatever `dependsOn` says, and it never starts the epic. Its
  history row carries `started: false` when it started nothing, which the
  flow reports read (`QuestFlowHistory`).
- **`acceptQuest` starts** and is the one gated step (`dependsOn`, the epic
  phase, drafts). On an unassigned quest it assigns the caller; on a quest
  assigned to somebody else it refuses, naming them: the takeover is an
  assign to yourself, then accept. A job's key acts as the account that
  started the job, so this refusal, with `assignQuest` refusing a job's key
  the assign-to-self takeover, keeps runs off a person's quest.
- **What clears the assignee**: `unassignQuest` (an assigned `todo` or draft
  quest included; with `keepAssignee` it clears only the start, a
  `stopped` history row), shelving (whatever the start), member removal.
  A dated hold lifting and a job's hand-back of a quest assigned to it
  before it started clear only the start (`stopped`); an epic sent back to
  draft drafts its not-started quests and keeps their assignees.

## Drag & Drop

Uses `@dnd-kit/core`. Cards are `useDraggable`, columns are `useDroppable`. Status transitions: `todo → in_progress → completed` (named `new → accepted → completed` until #Q2269, folio #1290). Completed quests cannot be moved back. A to-do quest must be accepted before completing.

**Draft (#Q4376).** The frame always has a Draft lane: `KanbanColumnConfig.resolve` synthesizes it FIRST when no configured column carries `draft` (core's `kanbanColumnSchema.status`), as it synthesizes To do and Completed. `KanbanGrouping.laneOf` places a card, a held draft (`heldAt` and `draftAt`, no `acceptedAt`) in Draft rather than To do, and `KanbanController.columnOf` ranks by the same lane. Draft's one door is To do (`useKanbanMove`): a loose card goes Draft → To do (`readyQuest`) and To do → Draft (`draftQuest`); any other drop out of Draft, or into it from anything but a loose to-do card, is refused with a toast saying why. An epic's draft dropped on To do asks "Mark #E12 ready (N quests)" and, confirmed, calls `setEpicStatus` ready, so every draft of the epic moves together; it never moves alone.

## Feedback

User-submitted bug reports / feature requests that the project owner triages. (Renamed from **Petitions** in the 2026-08 great rename — same entity, same lifecycle, new name throughout code, DB, HTTP and MCP.)

**Lifecycle**: `pending → accepted` (promoted to one or more quests, each linked back via `quests.feedbackId` — there is no `promotedQuestId` column) `| rejected`.

**Submission flow (login required)** — both live entry points land on `POST /projects/:projectId/feedback`:

- `/:projectSlug/request` — first-party form on lore (`ProjectFeedbackRequest.tsx`, route `projectFeedbackRequest`). Anonymous visitors see a sign-in CTA. Once logged in, they get the full form (title, description, type bug/feature, file uploads).
- External "report a bug" buttons on third-party sites (`SigilFeedbackButton` in `@alepha/lore`, which opens the form with `window.open(target, "lore-feedback")`) point to `/:projectSlug/request?path=<encoded>&url=<encoded>&type=bug` — no screenshot capture, just a link. The page reads query params, persists them to `sessionStorage` (key `lor.feedback.draft.<projectSlug>` — renamed from `lor.petition.draft` in the same pass, unlike the storage bucket literals below, because this key is not a persisted external reference, just a transient client-side draft), cleans the URL via `history.replaceState`, and re-reads after the OAuth round-trip. Cleared on successful submit. `@alepha/lore` builds this same request URL client-side as `${sink}/${project}/request`, reading the project out of its own `SIGIL_KEY` (tokens are shaped `sg_<project>_<secret>`), so an enrolled app's "report a bug" widget links out to it. **That shape is an external contract**: third-party apps construct it themselves now, which is what let the config round trip disappear. It also means a project rename breaks every enrolled app's feedback link until each key is rotated, where before a re-poll healed it. Reporting itself is unaffected by a rename, and by a key that names no project at all: the sink resolves the project from the token's hash and never from anything the app declares. `packages/@alepha/lore/src/server/__tests__/SigilSinkProvider.spec.ts` asserts the shape; it is the only thing that caught the URL still being id-based after the slug migration.

**Reporter-facing views** — the account dialog's Feedback section (`?account=feedback`, own submissions across projects, detail in a drawer/sheet). There is no separate per-feedback status page (the old one was retired before this rename).

**Attachments**

- Uploaded one-at-a-time via `POST /projects/:projectId/feedback/attachments`. Returns a file id; the client collects ids and includes them in the feedback body.
- Allowed types: png/jpg/jpeg/webp/gif/csv/txt/json/xlsx/xls/pdf. Both MIME and extension are checked (neither alone is trustworthy).
- 10 MB / file, 10 / feedback item.
- Stored in the `petition-attachments` bucket (`alepha/api/files`) — **kept un-renamed on purpose**: it's a value already persisted on every existing `files` row, not just an in-code identifier. Renaming it would orphan every attachment ever uploaded (the bucket lookup would 404 for files stored under the old name). The same reasoning keeps the folio-blob bucket at `archive-blobs` (see Folios section) and the project-icon bucket at `campaign-icons` un-renamed. The feedback row carries `attachments: uuid[]` (mirrors `quests.attachments`).
- `assertAttachmentsBelongToUser` blocks cross-user file id reuse — the controller verifies every claimed attachment was uploaded by the same user.

**Rate limits — `feedbackOptionsAtom`** (lives in `src/api/atoms/`, server-only)

- `maxFeedbackPerUserPerDay: 5` — per user, across all projects. Applies only to non-members; project owners/members submit without limit.
- There is **no per-sigil cap**, and adding one is not a matter of wiring up a counter. `maxFeedbackPerSigilPerDay: 50` sat on the atom unread for months, described as capping a leaked sigil token; it was removed because it cannot be computed. A sigil token opens `POST /sigils/ingest` and nothing else, that route does not accept feedback (`absorb` never reads its own `gates.feedback`), and the only submission path requires a signed-in Lore account and carries no sigil identity - `source.sigilId` is optional exactly because the popup-redirect flow keeps the id server-side, and a browser-supplied one would be forgeable by the very caller the cap was for. `maxFeedbackPerUserPerDay` is what bounds a flood. See the atom's own docstring.
- `maxAttachmentsPerUserPerDay: 50` — per user, across all feedback.
- `maxAttachmentsPerFeedback: 10`, `maxFileSizeBytes: 10 MB`.
- All counts are DB-derived (no in-memory windows) so they survive restarts and are correct across workers.

**Visibility / access**

- Submit: any logged-in Lore user (no membership required), provided the project has Plan with its **Feedback** option on. Its switch on `/settings/capabilities` is the owner's opt-in/out lever.
- List/detail (read): any project member (`assertMember`). Triage — accept/reject/remove: project owner only (`assertOwner`). Same read-vs-mutate split applies to Errors and Insights (members can view the inbox / crash telemetry / analytics; owner-only actions stay gated).

**Where to look**

- Entity: `src/api/entities/feedback.ts`
- Controller: `src/api/controllers/FeedbackController.ts` (submitFeedback, feedbackContext, uploadFeedbackAttachment, listFeedback, getFeedback, getFeedbackAttachment, acceptFeedback, rejectFeedback, removeFeedback, listMyFeedback, listMyFeedbackProjects, updateMyFeedback, deleteMyFeedback)
- Rate limiter: `src/api/services/FeedbackRateLimiter.ts`
- Tunables atom: `src/api/atoms/feedbackOptionsAtom.ts`
- Inbox UI: `src/web/app/components/project/feedback/ProjectFeedback.tsx` (+ `ProjectFeedbackCard.tsx`, `ProjectFeedbackDetail.tsx`)
- Request UI: `src/web/app/components/project/feedback/ProjectFeedbackRequest.tsx`
- Routes: `projectFeedback` (under `project`), `projectFeedbackRequest` (top-level, not under the project layout — public landing), and the account dialog's `feedback` section (declared in `WorkAccountSections`, opened with `?account=feedback`)

## Key dependencies

- `@dnd-kit/core` — drag & drop (kanban, quest board)

## Inventory

What this package holds, with the notes that are not obvious from the code. Moved from `apps/lore/AGENTS.md` with the code (#E75); `yarn w lore inventory` prints the route table and the atoms from the live code.

**Controllers (7)** - `Feedback`, `FeedbackComment`, `Kanban`, `Release`, `ProjectReports`, `Quest`, `QuestComment`. A project export goes through core's `ProjectExportController`, which reads quests and epics from `PlanExportSources`.

**Entities (3)** - `feedback`, `releases`, `quests`. A quest's discussion and a feedback item's thread are rows of core's `comments` since #E185, under the `quest` and `feedback` subjects (`PlanCommentSubjects` registers both; `QuestCommentController` and `FeedbackCommentController` keep their routes, their gates and their resource schemas, and every delete of a quest or of a feedback item removes its thread by hand through `CommentService.deleteForSubjects`). The feedback subject's `load` is not the membership gate: a thread is open to its reporter, and that rule stays in the controller. The old `quest_comments` and `feedback_comments` tables are gone: their rows were copied by `20261126215003_quest_comments_to_comments` and `20261126215004_feedback_comments_to_comments`, and once the counts matched on production (2026-12-10 backup) one migration dropped them with `requirements_comments` (#Q4928).

**Services (7)** - `FeedbackRateLimiter`, `QuestCsvFormatter`, `QuestDeletionService` (the one quest delete, shared by `deleteQuest` and `deleteEpic`), `QuestHistoryEntries` (the one maker of history entries), `QuestResourceMapper`, `QuestService`, `QuestShelvingService` (the quest shelve and unshelve writes, shared with the epic shelve).

**MCP tools (4)** - `EpicTools` (`epic_review_create` / `_answer` and the `review` block on `epic_get` since #E121; `epic_pull_request_add` removed in #E246), `FeedbackTools` (`feedback_comment_add`, plus the thread inlined on `feedback_get`), `ReleaseTools` (`release_list` / `_get` / `_create` / `_update` / `_publish` / `_reopen` / `_attach` / `_detach` / `_changelog` / `_delete`, every one naming the release by its TAG), `QuestTools` (`quest_comment_add`, `quest_objective_set`, `quest_unassign`, `quest_attachment_get` / `_add`, `quest_commit_add`, `quest_pull_request_add` (#Q3707: a quest in an epic with none of its own gets the epic's as `epicPullRequests` on `quest_get`, from the same `getEpicRefs` read), and the discussion inlined on `quest_get`).

## Plan's events and reminders (#E159)

Plan's project events are declared in `WorkProjectEvents` (feedback, releases,
epics, quests) and emitted beside their write through `SourceRepository` or a
`database.transactional(...)` block (`WorkEventSources`, `QuestEventSources`);
see "Project events and subscriptions" in `@lore/core`'s AGENTS for the rule
for adding one.

**Quest reminders are a Plan feature, not a notification rule** (#Q3893). A
quest's assignee sets an interval (`setQuestReminder`, `reminderNextAt` = now +
interval). `QuestReminders`, a check of core's hourly job, reads every due quest
across projects with one indexed query (`quests_reminders_due_idx`, at most 100
per tick), skips projects with Plan or its `reminder` option off and drafts,
and claims each reminder in a `database.transactional(...)` guarded update on
the due date it read: `reminderNextAt` advances from the tick, `reminder_sent`
is written to the history, and `quest.reminder_due` is recorded, all at once.
The assignee is then told in the inbox and by email (`QuestReminderNotifications`),
as their preferences allow. The option only shows the control; it creates
nothing.

Release mail is the `release.published` event: the Releases page's bell
subscribes its viewer, and **Settings ▸ Notifications** notifies anyone else.
