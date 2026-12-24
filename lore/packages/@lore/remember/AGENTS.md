# AGENTS.md: @lore/remember

**Remember**, Lore as Obsidian (#E75, folio #F1356; the pillar since #E143; the pages as they stand since #E254): folios, their directories, attachments, revisions and names. A **folio** is anything at a path in a project: a text, a table, a calendar or a file, each with its `#F` number, its history and its links. It imports `@lore/core` only (`check:conventions`, `scripts/conventions/lore-package-graph.ts`), and reaches the other modules only through a core registry or a core link. Read the repository's `AGENTS.md` first, then `packages/@lore/core/AGENTS.md`: the barrels, the registries this package fills, and the conventions every package shares.

## Layout

The source keeps the directory structure it had in `apps/lore/src` (`api/`, `mcp/`, `web/`, `testing/`), so the package's files import each other relatively; everything else reaches it through its barrels, `@lore/remember/api`, `./mcp`, `./web`, `./schemas` and `./testing`, with the rules core's `AGENTS.md` gives for keeping them cheap. Its three modules, `LoreRememberApi`, `LoreRememberMcp` and `LoreRememberWeb`, import core's module first, so booting one boots what it depends on; `LoreRememberWeb` injects its router, its shell and its project loader from `register()`, never through `services`.

## Tests

`test/` holds the specs whose subject is Remember, and they boot `LoreRememberApi` (and `LoreRememberMcp`) alone, through `@lore/remember/testing`: `KnowledgeTestEntities` (core's bag plus `folios` and `folio_directories`), `createTestFolio`, `filedEpicOf`. An epic's filing lives in core's link graph, so a spec reads it with `filedEpicOf`, never a column. A spec that needs Plan registered is a scenario and lives in `apps/lore/test`.

Notable:

- `folio-protected-history.spec.ts`, **regression guard**: no plaintext is left in `folio_revisions` after encrypting, and pinned revisions are not exempt.
- `folio-*.spec.ts`: tidy, pinning, permissions, history, activity, directories. The link and reference specs (`folio-broken-link`, `folio-reference-grammar`, `folio-link-source`, `folio-asset-link`, ...) need Work and live in `apps/lore/test`.

## Routes

Defined in `src/web/app/KnowledgeRouter.ts`. A module's project pages join `CoreRouter`'s `project` layout through `$pageProject` (`parent:`). Route names (the `$page` keys) are what `router.path(...)` / `router.push(...)` consume.

| Path                            | Route name           | Page (lazy)                        | Notes                                                                                                                                                                                                                 |
| ------------------------------- | -------------------- | ---------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `/:projectSlug/folios`          | `projectFolios`      | `folios/FoliosLayout.tsx`          | The home: the graph, the field that opens or creates, the pinned and the recent folios. `?dir=<shortId>` opens that directory in the tree; on a phone it is the directory's own screen, and `?view=graph` the graph's |
| `/:projectSlug/folios/new`      | `projectFoliosNew`   | `folios/FolioCreatePage.tsx`       | A text not saved yet: the one page with a Save button                                                                                                                                                                 |
| `/:projectSlug/folios/:shortId` | `projectFoliosFolio` | `folios/editor/FolioWorkspace.tsx` | One folio, edited where it is read and saved by itself                                                                                                                                                                |

## State atoms

Live in `src/web/app/atoms/`, filled by this module's `ProjectLoaderRegistry` entry or its own route loaders, and cleared on leave.

**Per-resource (set by their route loaders)**

- `currentFolioAttachmentsAtom` — that folio's attachments. Folio-scoped, not project-scoped, since attachments stopped being rows in the folio tree

**Folios index (set by the `projectFolios` loader)**

- `userFoliosAtom`
- `projectDirectoriesAtom` — folio directory tree
- `folioTreeSeedAtom` — which project the two lists above currently hold, and when. Written by `KnowledgeRouter.seedFolioTree` and read by nothing else: without it, entering `/folios/:shortId` from outside ran the layout loader and the route loader back to back, in separate ticks, so the duplicate could not even be folded into the client's batch window

**Preferences and state of the page**

- `folioTextSizeAtom`: the reading size, in a cookie, so the first paint has it
- `folioSourceAtom`: whether a text shows its Markdown source (⌘E)
- `folioTreeCollapsedAtom`: the directories folded in the tree
- `folioTreeRefreshingAtom`: whether the tree's Refresh is in flight, for the menu item inside its memoised rows

> `folioTagsAtom` and `currentFolioContentsAtom` are **gone** — the first with the tag feature (feedback #62), the second with the directory table the workspace replaced.

## Folios are this project's memory for agents

Folios are notes, tables and files scoped to a **project** and shared across all its members (they were per-user before quest #65): they mirror a per-repo agent memory file (`MEMORY.md`) but at the project level: persistent across sessions, exportable, readable over MCP and the `lore` CLI. Treat them as the canonical place where any agent working on a Lore project should look for context and write down what it learns.

Since the 2026-08 great rename, Folios also absorbed the standalone **Archive** module — the directory tree + binary blobs that used to have their own URL path, entities (`archiveDirectories`/`archiveBlobs`/`archiveNames`) and MCP tool class (`ArchiveTools`). Folios live in a directory tree rather than nesting under each other. `folioDirectories` is the tree (depth-capped at 8), `folioAttachments` holds binary attachments, and `folioNames` backs name-uniqueness. `folios.directoryId` is `undefined` for the project root and **cascades on directory delete** — removing a directory removes everything in it, folios included. Surfaced at `/:projectSlug/folios` and over MCP via `FolioTools` (`directory_*`, `folio_attachment_*` tools live in this same file now).

**Conventions** (apply when curating folios — yourself or via an agent):

- One topic per folio. The title is the topic and the `summary` is the taxonomy — folios carry no tags (the tag feature was removed in feedback #62, and `folios.tags` dropped with #E74). Say what kind of note it is in the summary's first clause, since that is the line `project_context` shows.
- Keep folios short and self-contained. A folio that needs scrolling is two folios.
- When an agent creates a folio (via MCP or the `lore` CLI), it should always provide a `summary` (1-2 sentences, ~200 chars) so future `folio_list` / `folio_search` calls stay precise and `project_context` returns a self-explanatory index. It is the only orientation field there is now. Web-created folios may leave `summary` empty — the index falls back to the title.
- Cross-link with the typed grammar of epic #32, and nothing else: `[[#F12]]` a folio, `[[#Q12]]` a quest, `[[#E3]]` an epic, `[[#P120]]` a feedback item, `[[#R12]]` a release, the number being the per-project id. A title, a path, a `quest:` prefix or a `#anchor` between the brackets is not a reference and renders as a broken link. Links re-sync on every save; agents see them as `links.outbound` / `links.inbound` on `folio_get` and humans see them in the Links tab of the inspector.

**Agent orientation flow** (every AI client should follow this on a fresh task, via MCP or the equivalent `lore` CLI commands):

1. `project_context` — one-shot orientation: project metadata + active quests + folio index (~2K tokens, no folio bodies).
2. `folio_get` / `quest_get` on the specific entries that look relevant.
3. `folio_create` / `folio_update` when the agent decides something worth remembering long-term.
4. A folio that belongs to an epic is filed with `epic_number` on `folio_create` / `folio_update` (0 detaches), exactly like quests. `epic_get` lists the attached folios, `folio_list` takes an `epic` filter, and every folio row carries its `epic` ref. A design folio left unattached is how an epic's Folios tab ends up reading 0.

The MCP tool descriptions in `src/mcp/tools/ProjectTools.ts` and `src/mcp/tools/FolioTools.ts` are the public-facing version of this convention — every agent reads them on connect. Keep them sharp.

**Where to look**

- Entity: `src/api/entities/folios.ts` (project-scoped, `searchText` blob for cheap LIKE search — blank for protected folios, `summary` for agent-readable orientation)
- Attachment / directory entities: `src/api/entities/folioAttachments.ts`, `folioDirectories.ts`, `folioNames.ts`
- Link table: `src/api/entities/folioLinks.ts` (derived; re-synced from `[[...]]` references on every folio save)
- Link sync: `src/api/services/ResourceLinkService.ts`
- Attachment / directory services: `src/api/services/FolioAttachmentService.ts`, `FolioDirectoryService.ts`, `FolioNameService.ts`
- Controller: `src/api/controllers/FolioController.ts` (list, listFolioRefs, getByShortId, get, getLinks, create, update, delete, listProjectActivity, listHistory, revertHistory, pinHistory)
- Directory / attachment controllers: `src/api/controllers/DirectoryController.ts`, `src/api/controllers/FolioAttachmentController.ts`
- History: `src/api/services/FolioHistoryService.ts` (append, retention sweep, protection-domain purge)
- MCP tools: `src/mcp/tools/FolioTools.ts` (folio, directory and attachment tools) + `ProjectTools.ts` (`project_context`)
- UI, all under `src/web/app/components/folios/editor/`:
  - `FolioWorkspaceShell.tsx`: the tree and the pane state, mounted by `FoliosLayout` so they survive a folio switch, which remounts the page below (#Q2349). Pane visibility, the drawer breakpoints and focus mode (⌘.) are `useFolioPanes.ts`.
  - `header/`: the one header of every kind of folio: its path to copy (`folioPath.ts`), the save status, and one menu, declared in `folioMenuModel.ts` (what a table, a file or a locked folio refuses is there) and drawn by `FolioMoreMenu.tsx`. `useFolioShortcuts.ts` reads its bindings from the same model.
  - `document/`: a text is `@alepha/ui`'s editor in live preview (`markdown-editor/live/`): the marks show on the caret's line only, and ⌘E shows the source. ⚠️ **⌘F is CodeMirror's own search** there, from anywhere in the page: the editor virtualizes its viewport, so a walk of the DOM misses every match scrolled out of sight. `useFolioFind.ts` serves a reader without `folio:write`, whose text is rendered, and paints through the CSS Custom Highlight API.
  - `home/`, `graph/`, `inspector/` (Outline, or Info for a file; History; Links), `table/`, `tree/`.
  - `phone/`: under 768 px the tree and the inspector are not drawn: Browse, a directory and the graph are screens of their own, the inspector is a sheet behind `FolioPhoneTabs`, and `FolioPhoneFormatBar` sits over the keyboard. `useIsMobile()` is `false` on the server, so a phone's first paint is the wide one.
- E2E: `apps/e2e/web/folio-workspace.spec.ts`: the home, one folio, a file of any kind, the phone, and the live refresh through a second client. Tables are `folio-table.spec.ts`. A tree drag is a fire-and-forget `update`: arm `waitForResponse` BEFORE the drop, or navigating cancels it in flight and the drop looks like it did nothing

**Bucket literals kept un-renamed** — `FOLIO_ATTACHMENT_BUCKET = "archive-blobs"` (`FolioAttachmentService.ts`, `LoreFileAccessProvider.ts`, `FolioAttachmentController.ts`, `uploadFolioFile.ts`). Same reasoning as the `petition-attachments` bucket in the Feedback section: it's a value already persisted on every existing `files` row, and renaming it would orphan every folio image/blob ever uploaded.

### Live refresh (#Q5959)

Every write of a folio, a row, a directory or a file calls `FolioLive.changed`, after the commit, which sends a `folioChangedFrame` over `MemberFeed` to the members who hold `folio:read`. The frame says what changed and carries no content: the page reads again, through the same permission as any read.

- **A new writer has to call `FolioLive`.** Nothing derives it from the entity; a service that skips it leaves the open pages stale.
- Pages listen with `useFolioChanged`. `useFolioLiveRefresh` reads a text again once nothing is left to save: a member mid-sentence keeps their text, their save is the last one, and **the last save wins**. There is no co-editing and no conflict dialog, on purpose.
- An open table (`useFolioTable`) signs its writes with a random `page` mark, which the frame carries back: only that page drops the frame as its own echo. A write to a table that is unsigned (the CSV import, the CLI, MCP) is read again by every page. A frame with `updatedAt` is the folio's own row (a title) and leaves the rows alone, unless it says `rows: true`, as a table's revert does.
- `FolioWriteSource` tells a tool call or the CLI from a person typing. It is the revision's `source` in History, and it keeps an agent's edits from folding into its owner's revision.

### File folios (#Q5961)

`folios.type: "file"`: any file, kept as the folio's one row in `folioAttachments`. Its `content` stays `""`: it cannot be written, encrypted or pinned. It is served as a download only, whatever its type: `FolioPdfPreview` fetches it and frames a blob, and `FolioPreviewPolicy` adds `blob:` to `frame-src` for the day Lore sends a CSP (it sends none today). MCP moves no bytes: `folio_file_add` answers the `lore` command to run.

### Table folios (#E144)

`folios.type` is `text` (Markdown in `content`), `file`, or `table` and `calendar`, one model with two faces: typed columns in `folio_columns` and rows in `folio_rows`, with `content` kept `""` so every reader expecting Markdown sees an empty folio. `FolioTableService` owns both tables; `FolioCellCodec` decides what a cell means. Rules that are not obvious from the code:

- **Writes strict, reads lenient, one function.** `FolioCellCodec.coerce` is what a write stores (and refuses with a 400 naming the row, the column and the type); `read` is the same coercion answering `null` instead. A retype therefore converts nothing: every stored value that still fits reads, the rest reads as empty, and the row never fails to decode.
- **A removed column leaves its key in `cells`.** Reads ignore it, and the row's next write drops it. There is no sweep job; `searchText` alone is rebuilt in one batch after a retype, an option change or a removal (`version` and `updatedAt` untouched).
- **Rows are numbered by the `folioRowNumber` sequence scoped to the folio** and never reuse a number. `position` is a real: an insert or a move takes the midpoint, and no other row is written.
- **Filter and sort run in the service**, over the folio's rows (2,000 at most), never in SQL: `cells` is JSON on three dialects.
- Caps: 50 columns, 2,000 rows, 2,000 characters per text cell, 50 options per select, 100 rows per write.

### ⚠️ Protected folios: the protection-domain invariant

A folio with `protected: true` stores a client-side `BrowserCryptoProvider` envelope in `content`. The server never sees the passphrase or the plaintext.

**Invariant: `folio_revisions` never holds a snapshot from a different protection domain than the folio's current one.** Crossing the boundary in either direction purges the folio's revision history (`FolioHistoryService.purgeRevisions`, called from `FolioController.update` when `isProtected !== existing.protected`).

This is a **confidentiality requirement**, not a tidiness one. Before it existed, encrypting a folio blanked `searchText` and wiped the outbound links but left every pre-encryption plaintext snapshot in `folio_revisions` — readable by any project member through `GET /folios/:id/history`. Encrypting protected nothing already written. It also meant `revertHistory` could write a plaintext snapshot into a folio still flagged `protected`, leaving it undecryptable in the UI.

**A revision is folded per account AND per bot** (`FolioHistoryService.openRevision`, #Q5919): a bot's edit writes its own row (`folio_revisions.bot`), never into its member's open one, and two jobs of one bot share a session. A table's row keeps the bot that last changed it (`folio_rows.updatedByBot`), cleared by a member's own change; its API answers it resolved, and no screen draws it.

`pinned` revisions are exempt from the retention sweep but **not** from this purge. Regression guard: `test/folio-protected-history.spec.ts`.

**`FolioController.update` refuses both ways of crossing the boundary without saying what is crossing it.** The server cannot re-encode `content` itself, so the caller has to be the one that keeps the flag and the bytes in the same domain, and there are two ways to fail at it:

- **`content` without `protected`, on a protected row.** A stale tab writing its plaintext buffer. Refused since the workspace's Save action landed.
- **`protected` without `content`.** Refused since 2026-08-28. `content` falls back to `existing.content`, so the row keeps a value from the domain it just left. Turning protection ON this way is the serious direction: the folio holds readable plaintext while every signal around it agrees it is encrypted (`searchText` blanked, outbound links wiped, the editor offering a passphrase prompt), and `purgeRevisions` has just deleted the history, so there is nothing to recover from. Turning it OFF is the cheap direction, publishing the raw envelope as markdown.

Restating the state a folio is already in is not a crossing and stays allowed, so a rename, a move or a pin may still assert it. The web client always sends both fields together, so this only ever closed the API path. Regression guard: `test/folio-protected-update-guard.spec.ts`.

## Inventory

What this package holds, with the notes that are not obvious from the code. Moved from `apps/lore/AGENTS.md` with the code (#E75); `yarn w lore inventory` prints the route table and the atoms from the live code.

**Controllers (5)** - `Directory`, `Folio`, `FolioAttachment`, `FolioTable`, `FoliosReports`.

**Entities (8)** - `folioAttachments`, `folioColumns`, `folioDirectories`, `folioNames`, `folioRevisions`, `folioRows`, `folios`, `folioViews`.

**Services (24)** - `FolioAttachmentService`, `FolioBundleWriter`, `FolioCellCodec`, `FolioDeletion`, `FolioDirectoryService`, `FolioHistoryService`, `FolioLinkResolver`, `FolioLive`, `FolioNameService`, `FolioPreviewPolicy`, `FolioReadService`, `FolioRecentlyDeleted`, `FolioRevisionService`, `FolioRevisionStatsService`, `FolioSearchTerms`, `FolioTableCellService`, `FolioTableColumnService`, `FolioTableQueryService`, `FolioTableRowService`, `FolioTableService`, `FolioTableSnapshotService`, `FolioWriteService`, `FolioWriteSource`, `PinnedFolioFolder`.

**MCP tools (2)** - `FolioTools` (absorbed the old `ArchiveTools`: `directory_*` / `folio_attachment_*` live here now), `FolioTableTools`.
