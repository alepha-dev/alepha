# Quests

A quest is one piece of work in a project: a bug to fix, a feature to build, a
chore to do. It says what has to change, who is on it and how far along it is,
and it keeps the discussion and the commits that went with it.

Quests come with the **Plan** capability, with a list and a board. Estimates,
the timer and reminders are options of it: see
[Capabilities](/lore/docs/project-capabilities).

## The quest list

**Quests** in the sidebar lists the project's quests. Click a row to open the
quest.

![The Quests page, listing the project's quests](/screenshots/lore/quests-light.png)

The bar above the table searches, and filters by **Status**, **Area**, **Tag**,
**Release**, **Epic**, **Assignee**, **Priority**, **Taken over** and
**Completed within** (the last two over 7, 14 or 30 days). Two kinds of quests are left out until you ask for
them: shelved quests, which appear when the Status filter names **Shelved**, and
[drafts](#drafts), which appear when it names **Draft**. Naming an
[epic](/lore/docs/plan-epics) in the Epic filter lists all of its quests,
drafts included. A row's status is a dot under the Status header; a draft's
is a dashed ring and a quest on hold's a pause sign, two bars, so neither
needs its colour to be told apart. The Release and Epic filters both start with **None**, for the quests
that belong to no release or no epic.

A row's menu accepts, edits, shelves or deletes the quest, sets its release and
copies its ID. Tick several rows to assign them, gather them into a new draft
epic (**Epic**), export them, shelve, unshelve or delete them, or add them to a
release, in one go.

## Creating a quest

1. On **Quests**, click **New quest**.
2. Give it a **Name** and an **Area**. The area field lists the project's
   areas, and typing a new name creates one.
3. Add what you know: a **Description**, a **Priority**, a **Size**. Under
   **Advanced** are the tags, the due date, the objectives, the quest it
   depends on and its release.
4. Click **Create quest**. The arrow beside it offers **Create and accept**,
   which also assigns the quest to you, and **Create as draft**, which files
   it as a [draft](#drafts) nobody can take yet.

A new quest is **To do**, ready to be taken, unless you created it as a draft.

### What a quest carries

| Field                 | What it says                                                                                                     |
| --------------------- | ---------------------------------------------------------------------------------------------------------------- |
| **Number**            | Its ID in the project, written `#Q12`. Numbers are per project, so every project has a `#Q1`.                    |
| **Name**              | What changes, in one line.                                                                                       |
| **Description**       | Why, in Markdown.                                                                                                |
| **Area**              | The part of the system it touches. Required, exactly one.                                                        |
| **Priority**          | How urgent: `optional`, `low`, `medium` or `high`, in that order.                                                |
| **Size**              | How big, on a t-shirt scale: XS, S, M, L, XL. It starts at M, which reads as "nobody sized this".                |
| **Tags**              | The nature of the work: `bug`, `feat`, `chore`, ... Lowercased and deduplicated.                                 |
| **Objectives**        | A checklist of at most 10 steps. More than that is more than one quest.                                          |
| **Depends on**        | Another quest that must be completed before this one can start.                                                  |
| **Due date**          | A deadline, independent of any release's.                                                                        |
| **Epic**, **release** | Where it belongs, when the project uses [epics](/lore/docs/plan-epics) and [releases](/lore/docs/plan-releases). |

Area, tags and epic answer three different questions. The **area** is _where_
(a module, a package, a screen), the **tags** are _what kind_ of work, and the
**epic** is the bounded initiative it belongs to, which can span several areas
and ends.

With the **Estimates** option on, a quest also says how long it should take.
With **Timer**, it records how long it actually took, from a timer you start
and pause on the quest. With **Reminders**, whoever holds the quest can ask for
a daily, weekly or monthly nudge, which Lore sends at the top of the hour it
falls due (see [Quest reminders](/lore/docs/project-notifications#quest-reminders)).
All three are switched in **Settings ▸ General ▸ Quests**. **Export**, on
**Settings ▸ General**, takes the project's quests and epics as CSV files and
its folios as Markdown, several kinds together in one zip (see
[Export](/lore/docs/project-export)).

### Areas

Areas are the project's map of itself. The **Areas** section of **Settings ▸ General ▸ Quests** lists them
with their open quests, and lets someone whose rank may manage areas describe,
rename, merge and delete them. Renaming an area onto an existing one merges the
two. An area that still holds quests cannot be deleted: merge it into another
one instead. An area's description is worth writing: it is what an agent reads
to decide where a new quest goes.

⚠️ Area names are matched exactly: `Auth` and `auth` are two areas, and filing a
quest under a name nobody used before creates a new area without asking. Reuse
the existing names.

## The quest page

A quest's page has its description and objectives in the middle, the
**Discussion** underneath, and a side rail with its status, assignee, priority,
size, due date, area, epic, release, commits, pull requests and tags.

![A quest's page, with its objectives, its discussion and its side rail](/screenshots/lore/quest-light.png)

The button at the top is the next step: **Accept the quest**, then **Complete
quest**. On a To do quest assigned to you it reads **Start the quest**; on one
assigned to somebody else it is **Assign to me**, which makes the quest yours,
still To do, to start. The rail holds the rest: the **Assigned** row hands the
quest to another member, or to you, without starting it, and its last rows are **Duplicate**, **Mark as ready** or
**Mark as draft**, **Put on hold**, **Shelve** and **Unassign**. **Edit** opens the same form as creation. When a quest depends
on another, or others depend on it, the page shows what it is blocked by and
what it unlocks.

The Discussion mixes the quest's comments with its history (taken, put on hold,
completed, ...). Mention a member with `@` and the comment lands in their inbox.
A comment written by an AI agent carries an **agent** mark.

A quest tagged `needs-answer` waits on you: an agent stopped on a question and
left it in the Discussion. The composer then shows **Answer** beside
**Comment**. Answer posts your comment and removes the tag, so the quest
leaves **Asks** and the next agent run works it. Use Comment for a reply that
is not the answer yet.

Anywhere Lore renders Markdown (descriptions, comments, folios), `[[#Q12]]`
links to quest 12 of the same project. The same syntax reaches the other kinds:
`[[#F3]]` a folio, `[[#E4]]` an epic, `[[#R2]]` a release, `[[#P120]]` a
feedback item.

## Statuses

A quest is always in one of seven statuses:

| Status          | Meaning                                                                      |
| --------------- | ---------------------------------------------------------------------------- |
| **Draft**       | Specified, not ready to be taken. Nobody can accept it yet.                  |
| **To do**       | In the backlog, nobody on it.                                                |
| **In progress** | Accepted: someone (a person or an agent) is working on it.                   |
| **On hold**     | Blocked on something outside itself: an answer, a credential, a decision.    |
| **Shelved**     | Set aside as out of scope for now. Kept, but hidden from lists and progress. |
| **Landing**     | Done, its pull request not merged yet. Completed once it merges.             |
| **Completed**   | Done.                                                                        |

Agents and the command line name them `draft`, `todo`, `in_progress`,
`on_hold`, `shelved`, `landing` and `completed`.

```mermaid
flowchart LR
  draft -->|mark as ready| todo
  todo -->|mark as draft| draft
  draft -->|shelve| shelved
  todo -->|assign| todo
  todo -->|accept| in_progress
  in_progress -->|complete| completed
  in_progress -->|complete, pull request open| landing
  landing -->|merged, or marked landed| completed
  landing -->|job pull request closed| todo
  in_progress -->|unassign| todo
  todo -->|shelve| shelved
  in_progress -->|shelve| shelved
  shelved -->|unshelve| todo
  shelved -->|unshelve a draft| draft
  todo -->|hold| on_hold
  in_progress -->|hold| on_hold
  on_hold -->|lift hold| back[previous status]
  on_hold -->|until date passes| todo
```

- **Assign** gives the quest an owner without starting it: a To do quest
  stays To do, assigned, a draft stays a draft, and a shelved quest comes
  back to To do. It is allowed whatever the quest depends on, and it never
  starts the quest's epic. Assigning an In progress quest hands it over.
- **Accept** starts the quest: it moves to In progress, assigned to you if
  nobody owned it. It is refused while the quest it depends on is not
  completed, and on a quest assigned to somebody else: to take that one
  over, assign it to yourself first, then accept it. Accepting a shelved
  quest takes it off the shelf.
- **Complete** asks for a short summary of what was done, which you may skip.
  Every objective has to be ticked, or skipped with a reason: the dialog asks
  why for each one still unticked. A skipped objective stays unticked and keeps
  its reason, because it records work that was not done. A quest completed with
  no release joins the project's default release, if it has one.
- **Put on hold** needs a reason, posted to the Discussion. Mention whoever you
  are waiting on with `@` and it lands in their inbox. **Lift hold** restores
  the previous status and assignee. While on hold, a quest can be neither
  accepted nor completed. The dialog also takes an optional **Until** date,
  with quick picks for one day, one, two and three weeks and one month
  (**1D**, **1W**, **2W**, **3W**, **1M**): the date shows beside On hold, and
  within the hour after it the hold lifts on its own and the quest goes back to
  **To do** whatever it was before, still assigned to the same person with
  the same reminder, with a line in the Discussion. Nobody is notified.
- **Shelve** works on any quest not completed. An assigned quest, started or
  not, is unassigned in the same step, its timer stopped and its reminders cleared, and a hold is
  lifted; the history shows each move. Prefer it to deleting when the idea is
  worth keeping.
- **Unassign** sends the quest back to the backlog, nobody's, and stops its
  reminders; it works on an assigned To do quest too. Nothing written on it
  is lost.

### Drafts

A draft is a quest written down and not ready to be taken: an idea nobody
should pick up before you have read it again, a quest whose spec is still
being argued. Only a person makes one: what an agent finds in passing is
filed to do (see [From an agent](#from-an-agent)). It is listed like any other quest, and
it is left out of what is open: the Quests page's default view, the counts in
the sidebar and on the [dashboard](/lore/docs/project-dashboard), and the
open figures of the [reports](/lore/docs/project-reports).

A quest becomes a draft in one of three ways:

- **Create as draft**, under the arrow of **Create quest**, or **Add a card**
  in the board's **Draft** column;
- **Mark as draft** on the page of a quest still to do that is in no epic;
- its [epic](/lore/docs/plan-epics) is a draft: every quest of a draft epic
  that nobody has taken is one.

**Mark as ready** on a draft's page makes it **To do**, open to anyone. Neither
button asks first, since each undoes the other. To mark several at once, tick
them on the **Quests** page: when every ticked quest is a draft, and at least
one of them is in no epic and not shelved, the bar offers **Mark as ready**. It
skips the ones an epic holds and the shelved ones, and says how many. A quest in an epic offers
neither: its rail says **Draft until Epic 12 is ready** instead, linked to the
epic, because the epic's status decides for all of its quests at once.

A draft cannot be accepted or put on hold, and each refusal says how to make
it ready. It can be assigned, and stays a draft. **Accept the quest** on a draft in no epic asks **Mark this
quest as ready?** first, and **Mark as ready and accept** does both. A draft
can be edited, commented on, shelved and deleted; a shelved draft is still a
draft when it is unshelved. A quest that depends on a draft says **Blocked by
draft**, because nothing moves until someone marks it ready.

### A quest an agent job is working

When an [agent job](/lore/docs/agents-jobs) accepts a quest, the quest records
the job as a second assignee: wherever the quest shows who holds it (its
page, the quest list, the board's cards), the icon of the job's agent (Claude
Code, a robot for any other) stands in front of the member it
works for. It links to the job's page, and hovering it opens a card naming
the agent, the job, the member and whether the job is still running. Once the
job has ended the icon turns grey and the card says so: the agent stays on the
quest until it goes back to To do, which is expected. When the job ends, finished or not,
every quest it still holds goes back to **To do**, with a line in its
Discussion saying its job ended. Its comments, commits and pull request stay,
so the next run, or you, can pick it up. Unassigning, completing or shelving
the quest frees it from the job at once. A quest you accept yourself records
no job.

In the quest list, the **Assignee** filter's **An agent** keeps only the
quests a job is working right now.

A quest waiting on _another quest_ is not on hold: set **Depends on** instead,
which also draws the link between the two.

A completed quest does not reopen. Its name, description and objectives are
frozen, and only its area, tags, release, linked feedback and completion
summary can still change. Follow-up work is a new quest.

Quests inside an epic follow its workflow too: they can be accepted only while
the epic is ready or in progress. See [Epics](/lore/docs/plan-epics).

### Deleting a quest

**Delete quest** is in the row's menu on the Quests page.

⚠️ A delete cannot be undone. The quest's
creator can delete it, and so can anyone whose rank may delete quests, which a
**Member** may by default (see [Members](/lore/docs/project-members)). A quest
inside an epic that has started, completed or been shelved cannot be deleted:
shelve the quest instead.

## The board

**Board**, the second tab of **Quests**, shows the same quests as cards in
columns. The page reopens on the tab you used last.

![The Kanban board, with quests as cards in columns](/screenshots/lore/board-light.png)

The board starts with **Draft**, **To do**, **In Progress** and **Completed**.
Someone whose rank may change the project's settings (the owner and Admins, by
default) keeps one to five columns between To do and Completed, adding them
with **Add a column** on the board or under **Board** in **Settings ▸ General ▸ Quests**. A
column's menu on the board renames it, colours it or deletes it once it is
empty, as long as another column remains. The settings page orders the columns and
sets, for each one:

- what a card dropped there means (**Maps to**): **Draft**, **To do**, **In
  progress** (the default) or **Done**. When one of your columns means Draft,
  To do or Done, it replaces the board's own;
- a **WIP limit**. Going over it shows a warning and blocks nothing.

Dragging a card is the same move as on the quest page. From To do into an
in-progress column accepts the quest, and into a completed column completes it.
Back to To do stops it: it is no longer started, and it stays with its
assignee, as up next. To free it, unassign it from the assignee picker. A
quest still to do has to be accepted before it
can be completed, and a completed card cannot be moved.

While a quest is landing, a **Landing** column sits right before the first
Done one, whatever columns you configured: it holds the quests
[landing](/lore/docs/plan-epics#the-statuses), done and waiting on their pull
request to merge. Nothing is dropped into it, since only the merge puts a
quest there and takes it out. A landing card dropped on Completed asks **Mark
Q12 landed?**, naming its pull request: confirmed, the quest completes without
waiting for the merge, and its pull request is left as it is. Any other drop
of a landing card is refused.

The **Draft** column holds the [drafts](#drafts), held ones included, and its
one door is To do:

- a card in no epic dragged from Draft to To do is marked ready, and from To
  do back to Draft is marked draft;
- a draft of an epic dropped on To do asks **Mark Epic 12 ready?**, naming how
  many quests go with it: confirmed, the epic is marked ready and all of its
  drafts move to To do together;
- any other drop into or out of Draft is refused, and the message says why: a
  draft has to be marked ready before it is taken, and an epic's to-do quest
  goes back to draft only with its epic.

Above the board, a search and the area, tag, due date and **Assigned**
filters narrow the cards. **Assigned** offers You, Nobody, An agent and each
member, as the quest list does: on a person, the board shows their To do, In
progress and Completed. The lanes control groups the cards **By area**, **By
epic** or **By assignee**, with an **Unassigned** lane last. A To do card with
an assignee shows their avatar, and dragging it to In progress starts it only
for its assignee: anybody else is refused, with the reason.

The **Quest Log** beside the project lists the quests assigned to you. It
starts folded to a narrow rail showing how many there are: click the rail to
open it, and it stays as you leave it. Those
you have not started wait under **Up next**, below the ones in progress. **Add a card** in a column creates a quest from its title
alone, in the area the board is filtered on or else the project's first area;
in the Draft column, the quest is a draft.

## Commits

Put the quest number in your commit messages (`fix login redirect (#Q12)`) and
record the commits on the quest, so "what shipped for #Q12" is a field rather
than a search through the git log. They show in the quest's side rail, as links
once the project's **Repository** is set in **Settings ▸ General**.

Commits are recorded from the command line or by an agent, one by one or as the
quest is completed. In a project connected to GitHub, a push to the default
branch records the commits that name the quest by itself. A commit already recorded is not added twice, and one can
still be added to a completed quest, since the final sha is often known only
after the merge.

## Pull requests

A pull request is recorded on a quest the same way: its URL, and its number and
title when you have them. The rail lists them under **Pull requests**, linked to
the URL as recorded. A pull request already recorded is not added twice, and one
can still be added to a completed quest.

A quest in an epic usually has none of its own: an epic lands as one pull
request, recorded once on the epic, and each of its quests shows it in its rail,
marked **From the epic**. A quest that records its own shows that one instead.
In a project connected to GitHub, a pull request whose title, description or
branch names the quest (`#Q12`, or a `lore/q12` branch) is recorded by itself; a
bare `#12` names nothing. Each pull request of the connected repository then
shows its state beside its number: **Open**, **Draft**, **In merge queue**,
**Merged** or **Closed**, and a dot for its checks, kept up to date while one is
open.

```bash
lore quest pull-request add 12 --url https://github.com/acme/crm/pull/118 --pr-number 118
```

## Where a quest is live

In a project that deploys its apps with Lore, a done quest says where it runs.
The quest's rail shows a **Live** row with one chip per deployed copy, such as
`my-app/production · since 2 hours`, linked to that copy.

**Live** means the quest's commit is in the history of the commit the copy runs,
as Lore recorded it when that build was pushed: the push reads the `#Q12`
references in the history, and the commits recorded on quests
([What a push records](/lore/docs/ship-artifacts#what-a-push-records)). It
follows the copy's newest successful deployment, so a rollback takes the quests
it removed off at once, and a redeploy of an older build puts them back.

In a repository holding several apps, every app runs the same history, so a
quest would be live on all of them. Declare the paths each app is built from
and a quest is live only on the apps whose paths its commits changed
([A repository holding several apps](/lore/docs/ship-artifacts#a-repository-holding-several-apps)).

- **unverified** beside a chip: that build was pushed from a working tree with
  uncommitted changes, so the copy may run code no commit names.
- **Unknown** is not "not live". A copy deployed before Lore recorded commits,
  or from a build pushed from a shallow clone, cannot say which quests it runs.
  The rail then shows no chip for it, and nothing claims the quest is missing.

The quest list has a **Live** column, and a **Live** filter whose **Completed,
not live yet** lists the done quests, with at least one recorded commit, that
no copy runs. It lists nothing while any copy Lore deployed is unknown or
partial, rather than claim a quest is missing from it.

## What a quest cost

Cost shows in a project that turns on the Plan option **Cost**, in
**Settings ▸ General ▸ Quests**. It is off by default. Usage is recorded either way, by
jobs, `lore quest usage add` and the `quest_usage_add` tool, so turning the
option on later shows the history.

The quest's rail shows a **Cost** row once anything recorded what working it
cost: the dollars, then who spent them, such as `3 sessions: Opus, Copilot,
Antigravity`. Hover it for every entry: the agent and its model, its tokens
(fresh input, output, and the cache read and written apart) or its requests,
and two labels.

- **Where the figures come from.** **job**: an agent job's own totals,
  written by Lore when the job ends; a job that worked several quests gives
  each its share, marked **split by message** (what its transcript says was
  spent while each quest was worked) or **split by time**. **measured**: read
  from an agent session's own log by `lore quest usage add`. **self-reported**:
  what an agent said with nothing to measure, shown as `≈$0.80` and never
  added to the total, which reads `$3.40 + ≈$0.80 self-reported`.
- **What the dollars are.** **billed**: charged to an API-key account.
  **API equivalent**: what the tokens would cost at API prices, for work on a
  subscription. **no price**: the entry has tokens and no price for its
  model, so it reads **unknown** and the total says how many are
  **unpriced**, rather than count it as $0.

Prices come from the instance's price table, **Admin ▸ Model prices**, per
million tokens for each model (cache reads and writes apart) and per request
for a model billed that way, matched on the model's exact id, then on the
row's aliases. An entry is priced when it is recorded; changing a price later
changes nothing already priced, and adding a model's row prices the entries
still unknown for it.

An epic's page shows the cost of its quests under **Cost**, and the
dashboard has a **Cost per quest** and a **Cost by agent** card, offered only
with the **Cost** option.

## From the command line

```bash
lore quest list --status in_progress
lore quest create --title "Add a dark mode toggle" --area web --priority medium --accept
lore quest create --title "Retry the webhook on 502" --area api --priority low --draft
lore quest ready 14
lore quest usage add 12
lore quest complete 12 --message "Redirect fixed" --commit 3f9c2a1
```

`lore quest usage add` reads the log of the agent session it runs in (Claude
Code, Copilot CLI and Gemini CLI by the working directory, Antigravity with
`--session <path>`), counts the model calls since the quest was accepted that
it has not counted before, and records one measured entry per model. Only the
sums leave your machine. `--dry-run` prints what it would record.

A quest can be named `12`, `Q12` or `'#Q12'` (quote it, or the shell reads a
comment). `lore quest get 12` also lists the copies the quest is live on.
`lore project info` lists the project's areas. See
[The lore CLI](/lore/docs/reference-cli#quests) for every command and flag.

## From an agent

An agent connected over MCP works quests under the same rules as a person. It
starts with `project_context` (the areas, the epics, its active quests and the
folio index in one call), accepts a quest with `quest_accept` before its first
commit, ticks objectives with `quest_objective_set` as they are met, and closes
with `quest_complete`, passing a `message` and its `commits`, in the run that
pushes its commit rather than after the merge. It records the
pull request it opened with `quest_pull_request_add`, or with
`epic_pull_request_add` when the quest is part of an epic. `quest_get` carries
`live`, the copies running the quest's commits, as the rail shows them, and
`usage`, what working it cost. An agent in an interactive session records its
usage before `quest_complete` with `lore quest usage add`, and passes
`quest_usage_add` or `quest_complete`'s `usage` figures as `self-reported` only
when nothing can be measured. An agent job records nothing: Lore writes the
job's own entry when it ends, and refuses a job a measured or self-reported
one.

`quest_list` leaves drafts out unless `status` names `draft`. Work an agent
finds in passing and will not take in the same run is filed as a quest to do,
after a search shows nobody asked for it yet. It is tagged **`needs-answer`**
when it waits on a decision only you can take, with the question at the end of
its description (it shows under the **Asks** preset), and **`needs-human`**
when it needs a person's hand (it shows under **Human**): a deploy, a secret,
money, the security model, another repository. A draft is
only what a person marks as one; `quest_ready` and `quest_draft` are the
page's two buttons, and an agent
refused because a quest is a draft is told which one applies.

The full list is in [MCP tools](/lore/docs/reference-mcp-tools). To hand a
quest to an agent from the browser, see [Prompts](/lore/docs/agents-prompts).

## Next

- [Epics](/lore/docs/plan-epics): group quests into a plan that starts and
  ends.
- [Releases](/lore/docs/plan-releases): say what ships when.
- [Attachments](/lore/docs/remember-attachments): files on a quest.
- [Dashboard](/lore/docs/project-dashboard): see the project's quests at a
  glance.
