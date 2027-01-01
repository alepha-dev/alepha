# Reports

**Reports** measures what happened in a project over a period: what was
completed and how long it took, what shipped, what agents ran, how the apps
behaved. The [dashboard](/lore/docs/project-dashboard) is a page you compose.
Reports is fixed.

**Reports** is a general capability, on by default: it can be switched off in
**Settings ▸ General ▸ Capabilities**, which removes it from the sidebar.
Reading it needs the permission **Read the reports** (`stats:read`), which a
**Member** has by default.

![The Reports page on its Overview tab](/screenshots/lore/reports-light.png)

## The tabs

Each tab appears with the capability behind it. See
[Capabilities](/lore/docs/project-capabilities).

| Tab          | Needs           | Answers                                                                             |
| ------------ | --------------- | ----------------------------------------------------------------------------------- |
| **Overview** | -               | The project at a glance, and what needs a look                                      |
| **Flow**     | Plan            | How quests moved: completed, created, how long they took, what is open              |
| **Releases** | Plan (Releases) | The open release, what each release carried, and its epics                          |
| **Feedback** | Plan (Feedback) | Feedback from received to shipped                                                   |
| **Agents**   | Prompts         | Agent jobs: how many, how they ended, how long they ran, what they used             |
| **Delivery** | Ship            | Deploys and errors                                                                  |
| **Quality**  | Quality option  | Coverage and tests CI pushed: see [Quality](/lore/docs/project-quality)             |
| **Build**    | Build option    | App sizes and verify durations: see [Build report](/lore/docs/project-build-report) |
| **Folios**   | Remember        | What was written and revised, what is linked, what is left to tidy                  |

Four tabs name things that have a permission of their own, and need it beside
**Read the reports**: Feedback (`feedback:read`), Agents (`machine:read`),
Delivery (`error:read`) and Folios (`folio:read`).

**Overview** has a tile for each main figure of what is on, up to eight, and two
more with Build, each opening the tab that explains it. **Needs a look** lists what waits for
somebody: the quest that blocks the most others, open errors, failed agent jobs
and the oldest quests in progress.

## The period and the filters

The toolbar sits above every tab. It lives in the page's address: **Copy link**
gives the page as you see it, and the period stays when you change tab.

- **Period**: 7, 30 or 90 days, 6 months, a year, all time, or a custom range.
  The default is the last 30 days. Charts show one point per day, week or month,
  picked from the period's length.
- **Compare**: the same span just before. Each figure shows its change and each
  chart draws the earlier line. It is on until you turn it off.
- **Filters**: each tab has its own, added from the **Filter** menu. A filter is on
  the toolbar only while it narrows the page; its cross takes it off.

| Tab          | Filters                                          |
| ------------ | ------------------------------------------------ |
| **Flow**     | Area, epic, release, tag, priority, size, member |
| **Releases** | Release                                          |
| **Feedback** | Page, area                                       |
| **Agents**   | Prompt, machine, started by, result              |
| **Delivery** | Error type                                       |
| **Quality**  | Branch                                           |
| **Build**    | Branch, app                                      |

A row of a ranking is a filter too: click an area under **Completed by** and
the whole tab narrows to it. Click it again to remove the filter.

Every tile has a menu. **Copy as CSV** copies what it draws. **Add to
dashboard** adds the matching card to the project's first dashboard, where the
dashboard has one. It needs the permission **Rename the project and
edit its details** (`project:update`), as every change to a dashboard.

## What the figures count

Every report reads the same quests: shelved quests are out, and so are
[drafts](/lore/docs/plan-quests#drafts), the quests not ready to be taken yet,
loose or in a draft epic. A completed quest always counts, wherever it was
filed, since it is never a draft.

| Figure                   | Counts                                                                    |
| ------------------------ | ------------------------------------------------------------------------- |
| **Accepted to done**     | Median time from accepted to completed. Time on hold is taken out         |
| **Created to done**      | Median time from ready to completed. Time on hold stays                   |
| **Open now**             | Quests to do and in progress                                              |
| **Received to answered** | Median time from received to accepted or rejected                         |
| **Received to shipped**  | Median time from received to the last of its quests completed             |
| **Run time**             | Median time an agent job ran, without the time it waited for a machine    |
| **Opened to fixed**      | Median time from an error's first report to the quest that fixed it       |
| **Stale**                | Folios not revised for 90 days                                            |
| **Linked from nowhere**  | Folios that no other folio, quest or epic links to. Pinned folios are out |

**The clock starts when a quest is ready.** Created to done runs from the moment
a quest stopped being a draft, or from its creation if it never was one: a draft
is not waiting on anyone. A quest drafted again after it was ready counts from
the last time it was marked ready.

A median and "85% within" go together: half the work took less than the first,
and 85% less than the second, so one slow quest moves neither much.

**A quest counts under each of its tags,** so tag rows overlap and do not add up
to the project.

**An error is fixed when its quest is completed.** An error somebody resolved
without a quest is closed, and counts as neither fixed nor open.

## A weekly report

For a report every Monday, give the built-in **Weekly status** prompt a
trigger on a schedule: it reads the week's report and mails its answer to the
member you pick. See [Prompts](/lore/docs/agents-prompts).

## From the command line

`lore project report` prints one section as JSON, with the figures as the tab
reads them:

```bash
lore project report overview --project acme --days 7
```

The sections have the tabs' names: `overview` (the default), `flow`,
`releases`, `feedback`, `agents`, `delivery`, `quality`, `build` and `folios`. Without
`--days`, the period is the last 30 days. See
[The lore CLI](/lore/docs/reference-cli).

## From an agent

The `project_report` tool answers the same sections for the last N days. It
needs the same permissions as the page. The **Weekly status**
prompt builds on it, and can mail its answer every Monday: see
[Prompts](/lore/docs/agents-prompts), and
[MCP tools](/lore/docs/reference-mcp-tools) for the full list.

## Next

- [Dashboard](/lore/docs/project-dashboard): pin the figures you check every
  day.
- [Quests](/lore/docs/plan-quests): the work every figure counts.
- [Telemetry](/lore/docs/ship-telemetry): the errors the Delivery tab counts.
