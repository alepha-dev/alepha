# Reports

**Reports** measures what happened in a project over a period: how much work
was completed, how long it took, what is waiting, how the apps behaved. The
[dashboard](/lore/docs/project-dashboard) is a page you compose. Reports is
fixed, and every figure says what it counts behind an info mark.

**Reports** is a general capability, on by default: it can be switched off in
**Settings ▸ General ▸ Capabilities**, which removes it from the sidebar.
Reading it needs the permission **Read the reports** (`stats:read`), which a
**Member** has by default.

![The Reports page on its Summary tab](/screenshots/lore/reports-light.png)

## The tabs

Each tab appears with the capability behind it, so a project with everything
off still has Summary and Team. See
[Capabilities](/lore/docs/project-capabilities).

| Tab           | Needs           | Answers                                                                  |
| ------------- | --------------- | ------------------------------------------------------------------------ |
| **Summary**   | -               | Each figure's period against the one before, grouped by what it measures |
| **Flow**      | Plan            | How work moved: throughput, cycle and lead time, WIP, what is aging      |
| **Backlog**   | Plan            | The open work as it stands: by area, tag, priority, size, age, blockers  |
| **Planning**  | Plan            | Epics and releases: timeline, burn-up, scope change, forecast, slip      |
| **Support**   | Plan (Feedback) | Feedback from intake to shipped                                          |
| **Knowledge** | Remember        | Folio activity, stale pages, orphans, the link graph                     |
| **Delivery**  | Ship            | The four DORA keys and reliability: errors, incidents, uptime            |
| **Quality**   | Quality option  | Coverage and tests CI pushed: see [Quality](/lore/docs/project-quality)  |
| **Team**      | -               | Load and contribution per member, how work arrives, agents               |

Start with **Summary**. Its figures are grouped by what they measure:
**Work** (quests, cycle time, epics, releases), **Feedback**,
**Operations** (deploys, errors, uptime), **Knowledge** (folios) and
**Quality** (coverage), each there when its capability is on. Each figure
links to the tab that explains it, and **Copy as status update** copies the
whole summary as Markdown, under the same group titles, ready to paste into a
message.

## Choosing the period and the filters

The filter bar sits above every tab. It lives in the page's address, so a
report can be linked, and moving between tabs keeps your filters. The default
is the last 30 days.

- **Period**: 7, 30 or 90 days, 6 months, a year, all time, or a custom range.
- **Grain**: daily, weekly or monthly, picked from the period's length unless
  you choose. Weekly starts on Monday.
- **Compare to previous**: the same span just before, shown as deltas.
- **Area**, **Epic**, **Release**, **Tag**, **Priority**, **Member**: narrow
  the quests.

A tab shows the filters it does not honour as disabled, rather than quietly
ignoring them. Team honours the period alone, because its activity data
carries no area or epic.

A tag or a segment of a chart links to the quest list narrowed the same way.
That list has no period, epic, priority or member filter, so it can show more
than the chart counted.

Sections with a table or a chart offer **CSV**.

## What the figures count

Every report reads the same quests: shelved quests are out, and so are
[drafts](/lore/docs/plan-quests#drafts), the quests not ready to be taken yet,
loose or in a draft epic. A completed quest always counts, wherever it was
filed, since it is never a draft. Three places count drafts, each apart from
the rest: the cumulative flow draws them as a **Draft** band, the Backlog tab
counts them as **Drafts** beside **Open quests** and in none of its open
figures, and an epic's burn-up counts them in its scope.

| Figure                 | Counts                                                 | Divides by or notes                                                                       |
| ---------------------- | ------------------------------------------------------ | ----------------------------------------------------------------------------------------- |
| **Throughput**         | Quests completed in the period                         |                                                                                           |
| **Cycle time**         | Median time from accepted to completed                 | Hold time is taken out                                                                    |
| **Lead time**          | Median time from ready to completed                    | Hold time stays: the requester waited                                                     |
| **WIP**                | Quests accepted and not completed, now                 | Held quests are left out                                                                  |
| **Net growth**         | Created minus completed                                |                                                                                           |
| **Waived**             | Objectives waived                                      | Objectives decided, on completed quests                                                   |
| **Progress**           | Quests done                                            | Total, with shelved quests left out                                                       |
| **Scope change**       | Quests added or cut after the epic started             | What it started with                                                                      |
| **Triage time**        | Median time from received to accepted or rejected      | Reports received in the period                                                            |
| **Conversion**         | Accepted reports whose quests are all completed        | Accepted reports                                                                          |
| **Deploy frequency**   | Successful deploys per week                            |                                                                                           |
| **Lead time (deploy)** | Median time from a quest completed to its first deploy | Matched by release tag or commit                                                          |
| **Change failure**     | Failed deploys and rollbacks                           | Finished deploys. A rollback is inferred: a deploy back to a tag the instance already ran |
| **Time to restore**    | Median time from an incident starting to it ending     | From monitors                                                                             |
| **Uptime**             | Monitor time outside an incident                       | The period                                                                                |

**The clock starts when a quest is ready.** Lead time runs from the moment a
quest stopped being a draft, or from its creation if it never was one: a draft
is not waiting on anyone, so the time it spent as one is not counted. Cycle
time and aging start when the quest is accepted, which a draft never is. A
quest drafted again after it was ready counts from the last time it was marked
ready.

A median and a p85 go together: half the work took less than the first, and
85% less than the second, so one slow quest moves neither much.

**A quest counts under each of its tags,** so tag rows overlap and do not add up
to the project.

**Past states are rebuilt.** The cumulative flow is exact from the day Lore
began taking nightly snapshots of the project. For earlier days it is
reconstructed from timestamps and quest history. Its bands are **Draft**, To
do, In progress, On hold and Done; snapshots taken before drafts were counted
show no Draft band.

**The forecast is a simulation:** a Monte Carlo over the last twelve weeks of
the project's throughput, not of the release. Half the simulated futures finish
by the date shown.

**Some counts have a starting day.** Deploys and MCP calls are counted per
project from the day Lore began recording them, so an older period can read
zero there.

## The Team tab

Team shows what each member carries now (in progress, held, overdue) and what
they did in the period: quests created and completed, comments, folio edits,
feedback triaged, deploys. The table sorts **By name** or **By load**. A quest
assigned to a member that they have not started is not load: it counts under
**Up next**, and **Waiting** says how many days the oldest of them has waited
since it was assigned.

**It never ranks people by output.** The columns differ because the work does:
a triager or a folio writer completes no quest and is not idle.

### Telling agents apart

An agent writes as the owner of its API key, so the author's name cannot tell
the two apart. What can is the channel a write arrived on, which Lore records
with every write:

| Channel          | Is                                                            |
| ---------------- | ------------------------------------------------------------- |
| **Web**          | The browser                                                   |
| **MCP (agents)** | An agent over MCP                                             |
| **CLI**          | The `lore` CLI, recognised by its user agent, so a best guess |
| **API**          | Anything else with a token                                    |
| **Automations**  | An automation rule, which Lore no longer has                  |
| **System**       | Lore itself                                                   |
| **Not recorded** | Written before channels were recorded                         |

**How work arrives** shows the writes per channel, and the **Agents** column of
the member table is the share of that member's writes that came over MCP.

### The rest of the tab

- **When work happens**: writes per weekday and hour in UTC, over the last 30
  days of the period at most, because older activity is kept per day.
- **MCP tools**: calls per tool that reached this project. A call refused
  before a permission check names no project, so a stranger's probing shows
  nowhere.
- **Explore**: a query builder over the project's activity and MCP calls, for
  the questions nobody anticipated.

## A weekly report

For a report every Monday, give the built-in **Weekly status** prompt a
trigger on a schedule: it reads the week's report and mails its answer to the
member you pick. See [Prompts](/lore/docs/agents-prompts).

## From the command line

`lore project report` prints one section as JSON, with the figures as the tab
reads them:

```bash
lore project report summary --project acme --days 7
```

Sections are `summary` (the default), `flow`, `backlog`, `planning`, `support`,
`knowledge`, `delivery`, `quality` and `team`. Without `--days`, the period is
the last 30 days. See [The lore CLI](/lore/docs/reference-cli).

## From an agent

The `project_report` tool answers the same sections for the last N days. It
needs the same `stats:read` permission as the page. The **Weekly status**
prompt builds on it, and can mail its answer every Monday: see
[Prompts](/lore/docs/agents-prompts), and
[MCP tools](/lore/docs/reference-mcp-tools) for the full list.

## Next

- [Dashboard](/lore/docs/project-dashboard): pin the figures you check every
  day.
- [Quests](/lore/docs/plan-quests): the work every figure counts.
- [Telemetry](/lore/docs/ship-telemetry): the errors and occurrences the
  Delivery tab counts.
