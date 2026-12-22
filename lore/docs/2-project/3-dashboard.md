# Dashboard

Every project opens on its **Dashboard**: a page of cards, where each card is a
number, a list or a chart about the project, and a link to the page it came
from. It is what you check to see how the project is doing without opening
anything else.

![The project dashboard with its cards](/screenshots/lore/dashboard-light.png)

Lore sometimes calls the dashboard "the board". It is not the **Board** tab
of [Quests](/lore/docs/plan-quests).

## One dashboard for the whole team

A dashboard belongs to the project, not to you. Everybody in the project sees
the same cards in the same places: add a card and it appears for your
colleagues, remove one and it goes for them too. That is what lets "look at the
dashboard" mean the same thing to two people.

**There is no personal layout.** If two of you want different cards, the
dashboard holds both, or the project holds a
[second dashboard](#several-dashboards).

Two things do follow the reader:

- **The time window**, at the right of the header: **Last 7 days**, **Last 14
  days** or **Last 30 days**. One window applies to the whole dashboard, so the
  cards agree with each other. It starts at 14 days, and your choice is
  remembered in your browser without changing anyone else's.
- **The cards about you.** **Your quests** and **Reminders due** show each
  reader their own.

## Reading it

A card links to the page its figure came from, so the dashboard is also a way
into the project. Three things are worth knowing:

- **A card with nothing to show keeps its place** and says so gently, such as
  "Nothing running right now". Only a card about something you may not read
  stays hidden, and someone editing the dashboard sees it with the reason.
- **The figures are read when the page opens.** Nothing refreshes by itself:
  reload the page for fresh numbers. A [Bot card](#bot-cards) shows what a
  bot last wrote, and says when.
- **Activity is a card.** It shows the project's last recorded writes. The full
  feed, with its filters, is the **Activity** page in the sidebar.

An archived project has no dashboard: the page says so and links to what the
project kept.

## The default dashboard

Until someone edits it, a project's first dashboard is built by Lore, on
every load, from what the project does: its capabilities and its data. What
needs you, your own work, the flow of quests, the plan, the apps and the folios
each get a place when there is something to show, and a card with nothing to
say stays out.

A project with no recorded write in 90 days shows one line under the header,
saying since when it has been quiet, and what it shipped last.

To change the default dashboard, click **Edit** or **Add card**, as on any
other: Lore copies the cards you see into the dashboard on the first click, and
from then on it is yours. A card added from elsewhere (a folio, an answer
pinned from a chat, the CLI or an agent) does the same: the cards on screen are
copied first, and the new one joins them. **Reset to default**, in the
dashboard's menu, goes back to the built one.

**Only the first dashboard has a default.** Any other dashboard opens empty,
and you fill it with **Add card**.

## Editing a dashboard

Editing needs the permission **Rename the project and edit its details**
(`project:update`). The owner has it, and so does a rank created from the
**Admin** preset. A **Member** reads the dashboard and cannot change it: no
**Add card**, no **Edit**, no card menu, no dragging.

To let other members curate the dashboard in your project, tick that permission
for their rank in **Settings ▸ Members ▸ Ranks**. See
[Members](/lore/docs/project-members).

With the permission:

- **Add card** opens a panel. Pick a metric, point it at the thing you care
  about, then **Save card**.
- **Edit** turns edit mode on. Drag a card by its header to move it, drag its
  right edge, bottom edge or bottom-right corner to resize it on wider screens,
  or open its menu for **Change scope**, **Duplicate**, a **Size** (one to
  three columns wide, one or two rows tall) and **Delete card**.
- **Save** leaves edit mode. Each change is stored as you make it, so there is
  nothing to lose by closing the page first.

⚠️ **Delete card** removes the card for everyone in the project. Lore asks
before it does.

An agent or a script edits a dashboard too, with the same permission: the
`lore dashboard` commands of the [CLI](/lore/docs/reference-cli) and the
`dashboard_*` [MCP tools](/lore/docs/reference-mcp-tools) add, change, move and
remove cards.

## Several dashboards

A project can hold several dashboards: one for the work, one for the apps, one
for a release. The selector on the left of the header names the one you are
looking at and lists the others. Pick one to open it.

Each dashboard has its own link. The first one is the project itself (`/acme`),
and every other is under it by name (`/acme/dashboards/apps`), so a link you
paste to a colleague opens the same dashboard for them.

The same menu manages them, for anyone who may edit:

| Entry                | What it does                                                             |
| -------------------- | ------------------------------------------------------------------------ |
| **New dashboard**    | Asks for a name, 1 to 60 characters, and creates it after the last one   |
| **Rename dashboard** | Renames the one on screen                                                |
| **Delete dashboard** | Deletes the one on screen, after a confirmation, and opens the first one |

⚠️ **Renaming a dashboard changes its link**, and a link to the old name stops
working.

⚠️ **Deleting a dashboard deletes its cards with it, for everyone.** The last
dashboard cannot be deleted.

Dashboards keep the order they were created in. The first one stays the page
the project opens on until it is deleted, and the next then takes its place. A
first dashboard nobody named shows as **Dashboard**, in each reader's own
language.

A member who cannot edit sees every dashboard in the selector and none of the
three entries.

## The cards

Which cards you can add depends on the project's capabilities and your
permissions: a card about releases needs releases turned on, a card about apps
needs the Ship capability (see [Capabilities](/lore/docs/project-capabilities)).
Most cards take a scope: the project, an epic, a release, a tag or an app. Flow
cards read the same figures as [Reports](/lore/docs/project-reports) and link
to the tab that explains them.

The **Add card** panel lists them in these groups.

**Project**

| Card              | What it shows                                                                     |
| ----------------- | --------------------------------------------------------------------------------- |
| **Needs you**     | Held, stale and overdue work, crashes and feedback, in one list                   |
| **Activity**      | The project's last recorded writes                                                |
| **Momentum**      | Recorded writes per day, as bars                                                  |
| **Note**          | Markdown you write, for everyone who reads the dashboard                          |
| **Hosts**         | The project's machines, its own and lent ones: online or offline, and last heard  |
| **Host usage**    | One machine's CPU, memory, disk or load now, and its daily means                  |
| **Watched units** | The systemd units a machine watches, and their state now                          |
| **Running jobs**  | The agent jobs queued or running now, their machine and since when. Needs Prompts |

A [Bot card](#bot-cards) belongs to this group too. It is the one card the panel
does not offer: a bot writes it, or you pin it from a chat.

**Quests**

| Card                 | What it shows                                                                               |
| -------------------- | ------------------------------------------------------------------------------------------- |
| **Active quests**    | Open quests in the project: to do plus in progress                                          |
| **On hold**          | How many of those are parked, waiting on something                                          |
| **Tag completion**   | Completed over total for one quest tag                                                      |
| **Your quests**      | What the reader is working on, then what is assigned to them and up next                    |
| **Reminders due**    | The reader's reminders in the next seven days                                               |
| **Due soon**         | Open quests due in the next seven days                                                      |
| **Recently shipped** | The last completions, with their message                                                    |
| **Cost per quest**   | What a quest completed in the window cost, in dollars, on average; with the **Cost** option |
| **Cost by agent**    | The window's dollars by agent and model, dearest first; with the **Cost** option            |

**Flow**

| Card                    | What it shows                           |
| ----------------------- | --------------------------------------- |
| **Burn-up**             | Created against completed, cumulative   |
| **Completed per week**  | The last eight weeks, as bars           |
| **Completed this week** | Against the week before                 |
| **Cycle time**          | Median hours from accepted to completed |
| **Quests by area**      | By area, tag or priority                |
| **Board**               | Open quests per board column, no drafts |

**Epics & releases**

| Card                     | What it shows                                                                                     |
| ------------------------ | ------------------------------------------------------------------------------------------------- |
| **Epic progress**        | How far one epic has got                                                                          |
| **Release progress**     | How far one release has got                                                                       |
| **Release**              | The release this project is heading for, and its pace                                             |
| **Ready to publish**     | Open releases whose every quest is done                                                           |
| **Epics in flight**      | Epics in progress, with their bar                                                                 |
| **Draft epics**          | Epics still being specified                                                                       |
| **Requirement coverage** | Requirements verified, failing, planned in an epic, specified without development, or not covered |
| **Release readiness**    | A release's Must and Should requirements verified, and its failing Musts                          |
| **Use case health**      | Use cases passed, failed, in development and never run, with the stale ones                       |
| **Not covered yet**      | Requirements not verified yet, Musts first                                                        |
| **Personas**             | Each persona's use cases passed, and whether its scope changed since its last run                 |
| **Coverage over time**   | The share of requirements verified, day by day                                                    |

**Folios**

| Card                    | What it shows                                  |
| ----------------------- | ---------------------------------------------- |
| **Folio**               | A folio you pick: a note, rows, or what's next |
| **Pinned**              | The first pinned folio, its summary            |
| **Recently edited**     | The last folios edited, by whom and when       |
| **New folios**          | Folios created in the time window              |
| **Folios by directory** | How many folios each top-level directory holds |

**Inbox**

| Card                   | What it shows                     |
| ---------------------- | --------------------------------- |
| **Untriaged feedback** | Reports waiting for triage        |
| **Open errors**        | For the project or a list of apps |

**Apps**

| Card                                           | What it shows                                                                                                                                               |
| ---------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **App health**                                 | One pill per app instance: its last deploy, and whether it reports                                                                                          |
| **Error occurrences**                          | Occurrences per day, with a mark at each deployment                                                                                                         |
| **Coverage**                                   | Line coverage over the recorded runs                                                                                                                        |
| **Line, Statement, Function, Branch coverage** | One coverage figure for yesterday on a branch, one card each                                                                                                |
| **Total, Passed, Failed, Skipped tests**       | One test count for yesterday on a branch, one card each                                                                                                     |
| **Unique visitors**                            | Human visitors a day, averaged over the board's period, against the one before                                                                              |
| **Web vitals**                                 | LCP, INP and CLS at p75 over the board's period, green, amber or red as on the Vitals page; grey with too few samples                                       |
| **Deployments**                                | The last deploys of each app instance, newest first: the version, failed or rolled back in colour, who and when                                             |
| **Uptime**                                     | Each monitor, up or down, with its availability over the last 24 hours as a bar                                                                             |
| **Response time**                              | One HTTP monitor's last check, and its mean response time per day                                                                                           |
| **Certificates**                               | The TLS certificates the monitors read and your machines serve, and the days each has left                                                                  |
| **Incidents**                                  | Outages and watched unit changes, so restarts and deploys show beside them                                                                                  |
| **Backups**                                    | Each app instance a Bay backs up: the size and age of its last backup, amber when stale or never backed up, red when the last one failed or a restore waits |

### The Folio card

The **Folio** card puts a piece of the project's knowledge on the board: the
team's notes, a shared list, the next dates. In **Add card**, pick the folio
from the project's (search by title or directory), then what to **Show**:

- **The text**: a text folio's Markdown, cut at a heading or a paragraph to fit
  the card, with **Read more** when there is more.
- **First rows**: a [table](/lore/docs/remember-tables)'s first rows, with up
  to four of its columns.
- **What comes next**: a table's next rows by its date column, from today on,
  each with its date. When nothing is ahead the card says so.
- **What fits** chooses for you: the text for a text folio, what comes next
  for a table read as a calendar, the first rows for any other table.

You can also start from the folio: **Add to dashboard…**, in its `…` menu, asks which of
the project's dashboards, and adds the card there. On the default dashboard,
the cards it shows are kept.

The card is read with the reader's own permissions: someone who cannot read
folios sees it collapsed. An encrypted folio cannot go on a card, and a card
whose folio is deleted or encrypted later says it has no folio.

![A dashboard with a Folio card showing what comes next](/screenshots/lore/dashboard-folio-light.png)

### Bot cards

A **Bot card** holds a [card a bot wrote](/lore/docs/agents-assistant#cards):
text, figures, a table, a chart, a progress bar, a diff, live references. It is
for what no other card shows, such as the state of a system outside Lore. Its
header reads the card's own title, or **Bot card** when it has none. A card
with a [mockup](/lore/docs/agents-assistant#mockups) stays in chat.

It is not in the **Add card** panel, since you do not write one by hand. It gets
on a dashboard in two ways, and both need the permission to edit it.

**Pin an answer.** When a bot answers with a card worth keeping, click the pin
at the card's top right, in a room, in the floating assistant or in Agents mode,
and pick the dashboard. Lore copies the card: the tile stays when the message,
the room or the bot is gone.

⚠️ Everyone who can read the project's dashboard sees a pinned card, even when
it comes from a private room or from your own conversation with a bot.

A card that asks something (buttons, options, a form) cannot be pinned.

**Let a bot keep one fresh.** Ask a bot for the card once, then give a
[scheduled prompt](/lore/docs/agents-prompts) the job of refreshing it, naming
the tile by its id. The bot that added it can tell you the id, and
`lore dashboard cards` lists it. For instance, every weekday at eight:

> Read last night's CI runs. Update dashboard card 42 with
> `dashboard_card_update`: the median duration as a `stat`, the failed runs as
> a `table`. Send the whole card even when nothing changed. If card 42 no
> longer exists, say so and stop.

The prompt runs with its owner's rights, so its owner needs the permission to
edit the dashboard. An open page shows the new card the next time it is loaded.
Delete the card when you no longer want it: a prompt that names its id does not
put it back.

**Its age.** A Bot card is a snapshot, so its last line always says when its
content was written: when the bot showed it, for a pinned card, or when it was
last updated. Moving or resizing the card does not change it. An old date on a
card that should be fresh usually means its prompt stopped running.

**Not verified by Lore.** Lore checks a bot's figures only in a chat, where it
sees which tools the bot called. A pinned card keeps that check, so its figures
read "from" the tool they came from. A card written straight to the dashboard,
by a scheduled prompt, an agent or a script, was not checked: its last line and
each of its sources say **not verified by Lore**, and so does a pinned card
once something has updated it. The figures may well be right: it means that
their source is the word of whoever wrote them.

### Rules worth knowing

**On hold is a subset of Active quests.** Both count the same set of open
quests, so "Active quests 12, On hold 3" reads as three of the twelve being
stuck.

**A quest carrying two tags counts in both.** So tag cards do not add up to the
project's quest count, and they are not meant to: a tag says what kind of work
something is, and a quest can be two kinds at once.

⚠️ **The two progress cards leave shelved quests out.** **Epic progress** and
**Release progress** show completed over total, with shelved quests excluded
from the total. A quest you decided against leaves both sides of the division,
so an epic can reach 100% with declined work left in it.

This differs from the tick bar on the Epics list, which draws all four buckets
(done, in progress, open and shelved) over the full total. So the same epic can
read 8 of 10 on its card and show ten ticks on the list, and neither is wrong.
The card says what it divided by, under the number.

**A card can point at something that is finished.** An epic that has completed,
or a release that has been published, keeps its card. Both are done by
definition, so the number is settled rather than stale, and the card says
which. To point it somewhere else, use **Change scope** in the card's menu.

## Presets

The menu at the right of a dashboard's header has **Presets**: ready-made
layouts, for anyone who may change the project.

| Preset              | What it shows                                                          |
| ------------------- | ---------------------------------------------------------------------- |
| **Apps and vitals** | Health, visitors, web vitals, errors and uptime of the project's apps. |
| **Code quality**    | Line coverage over time, the latest coverage and the failing tests.    |
| **Requirements**    | Coverage, what is left to cover, use case and persona health.          |
| **Triage**          | What waits on someone: feedback, errors, held quests, the feed.        |
| **Delivery**        | Where the next releases stand, and the epics and quests in flight.     |

**Apply to this board** replaces every card on the dashboard on screen with the
preset's, for everyone, after Lore asks. To change it again, apply another
preset, or reset the first dashboard to default. **New dashboard from a preset**
starts a new dashboard with the preset's cards and replaces nothing.

A preset whose capability or option is off in the project is listed greyed out,
saying what to turn on. A card the project cannot show (uptime without its
option, say) is left out when the preset is applied.

## Reset to default

A customized first dashboard has **Reset to default** in the menu at the right
of its header.

⚠️ **Reset deletes every card on the dashboard, for everyone.** Every member
then sees the default dashboard again, built from what the project does. Lore
asks before it does.

Reset exists on the first dashboard only, since it is the only one with a
default to return to. Another dashboard is emptied card by card, or deleted.

## Next

- [Reports](/lore/docs/project-reports): the fixed measures behind the flow
  cards.
- [Quests](/lore/docs/plan-quests): the work most cards count.
- [Members](/lore/docs/project-members): who may edit the dashboard.
- [Notifications](/lore/docs/project-notifications): what Lore tells you
  without being asked.
