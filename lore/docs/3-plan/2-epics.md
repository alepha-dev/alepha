# Epics

An epic is a bounded piece of work made of several quests: a feature, a
migration, a redesign. You write its plan, the team works its quests, and it
ends. It is not a category: an **area** is where work happens and never ends, a
[release](/lore/docs/plan-releases) is when something ships, and an epic is
what is being built.

Epics are the **Epics** option of the **Plan** capability: see
[Capabilities](/lore/docs/project-capabilities).

## The epic list and the epic page

**Epics** in the sidebar lists every epic with its status, its progress, its
release, the epic it depends on and its open review blockers or questions. Click a row to
open the epic.

![An epic's page, with its quests and its progress](/screenshots/lore/epic-light.png)

An epic's page is split into tabs:

- **Overview**: its description.
- **Quests**: the quests in it.
- **Flow**: a map of how those quests depend on each other. A draft is drawn
  as **Draft**, and the quests waiting on it as waiting.
- **Review**: the blockers, questions and decisions of its reviews (see
  [Reviewing an epic](#reviewing-an-epic)).
- **Folios**: the [folios](/lore/docs/remember-folios) filed under it, such as
  a spec or an outcome note. They can be attached and detached in every status.
- **Activity**: what happened to it.

The side panel shows its number, name and status, the epic it depends on, its
release, its progress and the areas it touches. **Up next** counts
its quests, finished ones included: the roots, which wait on no other quest of
the epic, and those downstream, which depend on one. **Timeline** says when the
epic was created and when it last changed. In a project with a repository,
**Branch** names the epic's branch and opens its comparison with `main`. A
completed epic also lists the **Pull requests** it shipped through, if it had
any. When a **Work on epic** run works it, the **Job** row
says whether that job is queued, running or ended, and opens it. An epic is written `#E4`, and `[[#E4]]` links to it from any Markdown.

## Creating an epic

1. On **Epics**, click **+** (**New Epic**), give it a **Title** and a
   **Description**, and click **Create Epic**. It starts as a **Draft**.
2. On its **Quests** tab, write the plan: **+** (**New quest**) creates a quest
   inside the epic, **Attach quest** brings in an existing one, and **Detach** takes
   one out.
3. Set its **Release** in the side panel, if you know where it ships.
4. When the plan is done, click **Mark as ready**.

## The statuses

An epic's status decides what can be done with everything inside it, and
what its quests are. You set the first two; the next three follow from the work.

| Status          | How it gets there                                                                  | What it means                                                           | Its quests                                                                     |
| --------------- | ---------------------------------------------------------------------------------- | ----------------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| **Draft**       | Every new epic.                                                                    | The plan is being written. Nothing in it can be started.                | Every one nobody has taken is a **Draft**.                                     |
| **Ready**       | You click **Mark as ready**.                                                       | The plan is done, and can still be edited.                              | Its drafts are **To do**, open to anyone.                                      |
| **In progress** | On its own, when its first quest is accepted.                                      | Work has started. The list of quests is frozen.                         | Worked one by one, with the usual [statuses](/lore/docs/plan-quests#statuses). |
| **Landing**     | On its own, when its last open quest is resolved and one of its quests is landing. | The work is done, its branch has not landed yet.                        | Completed, landing or shelved.                                                 |
| **Completed**   | On its own, when its last open quest is completed or shelved.                      | Final. Nothing reopens.                                                 | Completed or shelved.                                                          |
| **Shelved**     | You click **Shelve**.                                                              | The whole plan is set aside. See [Shelving an epic](#shelving-an-epic). | Its open ones are shelved with it.                                             |

**Draft.** Quests are filed into the epic, moved in and out, reworded, shelved
and brought back, and the whole plan can be deleted. Its quests are
[drafts](/lore/docs/plan-quests#drafts): listed, and nobody can accept one,
though one can be assigned. The epic's **Quests** tab shows them all; so does the Quests
page when its Status filter names **Draft** or its Epic filter names the
epic, and so does the board's **Draft** column. The default views, the counts and
the reports leave them out, as they leave out every draft. A shelved or held
quest of a draft epic reads **Shelved** or **On hold**, and is a draft again
when it comes back.

**Ready.** Every draft of the epic becomes **To do** at once, open to anyone,
and the plan can still be edited. An epic goes **Back to draft** as long as
nobody has started it, and its quests nobody took are drafts again. **Mark as
ready** asks first, because it changes what everyone else sees in the
backlog, and the first accept after it freezes the plan. Dropping one of the
epic's drafts on the board's To do column offers the same move.

A quest follows the epic it is in. Filed into a draft epic, a quest nobody has
taken becomes a draft; filed into a ready one, a draft becomes To do. A quest
detached from a draft epic stays a draft, now in no epic, except a held one,
which comes back To do when its hold lifts. A quest's own **Mark as ready** and
**Mark as draft** are for quests in no epic: inside one, the epic decides for
all of them, never for one alone.

**In progress.** Quests are accepted, completed, shelved and unassigned, but no
quest enters, none leaves, and none is deleted. The page no longer offers
**Edit** or a status move: the only one left happens when the work is done.

**Completed.** There is nothing to click: an epic completes when every quest in
it is completed or shelved. Shelving a quest records that the work was planned
and declined, the way skipping an objective does on a quest. A quest somebody
accepted and will not finish is shelved too: shelving unassigns it.

**Landing.** A quest completed while its branch (the one recorded when it was
accepted, by its job or with `lore quest accept --branch`, else `e/<n>` for a
quest of epic `n` and `q/<id>` for a loose one) holds commits the default
branch lacks is **Landing**: its work is done and not on the default branch yet. An epic whose
last open quest is resolved while one of its quests is landing is **Landing**
too, and completes once its last landing quest is cleared. On a branch several
quests share, an epic's `e/<n>` or a run's `b/<id>`, those commits have to be
the quest's own: they name it (`#Q12`), are recorded on it, or name no quest at
all. A quest closed there with nothing to change, beside the commits of others,
is Completed at once.

A landing quest is cleared in one of two ways:

- Lore lands the branch (see
  [How work lands](/lore/docs/agents-jobs#how-work-lands)): the push to the
  default branch completes the quests its commits carry, not those they only
  mention, and their epic once none is landing;
- a member marks it landed, when the work reached the default branch another
  way: **Mark landed** on the quest's or the epic's page, a landing card
  dropped on the board's Completed column, `lore quest landed 12`, or
  `lore quest landed E3` for every landing quest of an epic. Each asks first,
  and leaves the branch as it is. An agent job cannot.

A landing epic is refused, like a completed one, by delete, shelve, a status
move and a new quest. This needs the project's repository set.

A ready epic never completes this way, even if all its quests get shelved:
nothing in it was worked, and its plan is still open for a quest that will be.

A completed epic keeps a record that can still be curated. Folios can be filed
under it, which is where an outcome note written after the work shipped
belongs, and an agent or the command line can still correct its title and
description.

### When the plan has started and something is missing

The freeze is on purpose: the plan as committed stays readable, and an
amendment gets its own name and its own dates. There are three ways out,
depending on what was missed.

- **It belongs to a quest already in the plan.** Add an objective to that
  quest. Nothing refuses a new objective.
- **It is new work.** Open a new epic that depends on this one: Feature, then
  Feature V2.
- **It turned out to be unnecessary.** Shelve the quest. The plan keeps the
  record that it was planned and declined; deleting it would not.

Adding a quest to an epic in progress is refused with the first two named:

> Cannot add a quest: Epic #E30 is in progress. Its plan is frozen. File this
> in a new epic, or add an objective to a quest already in it.

## Depending on another epic

**An epic cannot start while the epic it depends on is not completed.** A
landing predecessor still blocks: its work is done, and not landed yet. An
epic may name one predecessor. The epic page shows it in the side panel, as
"Blocked by Epic 7" while it blocks and "After Epic 7" once it does not.

You can still mark the dependent epic ready, which lets you plan a whole chain
at once. What waits is its first quest: accepting it is refused until the
predecessor completes. A quest that depends on another quest is different: it
can start once that quest is completed or landing.

> Cannot accept quest #Q412: Epic #E22 depends on Epic #E20, which is not
> completed.

The predecessor is set by an agent or from the command line (`lore epic update
22 --depends-on 20`), not in the browser. Record one only when the epic cannot
start before the other one ends. An epic that merely overlaps its neighbour
records nothing.

## Shelving an epic

**Shelve** sets a whole plan aside: it will not be worked now. It is offered on
a draft, ready or in-progress epic, and refused on a completed one. It asks
first, naming how many open quests it sets aside.

Every open quest in the epic (to do, in progress, on hold) goes back to to do,
with its assignee cleared and its hold lifted, and is shelved. Completed quests
stay completed, and quests already shelved stay as they were.

A shelved epic is not completed. An epic that depends on it stays blocked, and
nothing inside it can be accepted, completed, moved in or out, or deleted until
it comes back.

**Unshelve** brings back exactly the quests the shelve set aside, unassigned.
A quest that was shelved on its own before stays shelved. The epic returns to
in progress if work on it had started, with its quests to do, and to draft
otherwise, a shelved ready epic included, with its quests drafts: a plan back
from the shelf is reviewed again, and its quests are workable once you mark it
ready.

Shelving one quest at a time is still how a single piece of work is declined.
Shelving them all that way completes an in-progress epic, which says the work
was done. Shelving the epic says it was set aside.

## Deleting an epic

⚠️ **Deleting an epic deletes its quests with it.** This cannot be undone.
The confirmation names how many quests go.

Delete is for a plan created by mistake, abandoned before anyone started it, or
set aside for good. It is offered while the epic is a draft, ready or shelved,
from its row's menu on the **Epics** page and from the epic's own menu. An
epic in progress or completed holds work, and is shelved instead. A shelved
epic that holds a completed quest is not deleted either: that quest is the
record of shipped work, so the epic stays shelved. Deleting several epics at
once leaves out, and names, any it cannot delete.

The epic's folios are kept: they are unfiled from it, never deleted.

## Reviewing an epic

A plan is usually reviewed before anyone works it, often by an agent you hand
the epic's **Review Epic** prompt to (see
[Prompts](/lore/docs/agents-prompts)). A bot that files an epic for you starts
its review by itself (see
[Prompts that run in their own session](/lore/docs/agents-assistant#prompts-that-run-in-their-own-session)).
Each review is kept on the epic's
**Review** tab, as numbered items of four kinds:

- **Blockers**: problems that stop the plan as written, such as a premise the
  code contradicts or a dependency that is gone. They are shaped like
  questions, answered the same way, and drawn in red, listed before the
  questions.
- **Questions** for you to answer. Each one comes with its context (what the
  plan says against what the code does) and two or three suggestions, each with
  its cost, the reviewer's pick marked **Recommended**.
- **Decisions** the reviewer took alone, with the reason.
- **Changes** the review made: an edit to the epic's description, a quest
  created or sharpened, linked to what it touched.

Answer a blocker or a question with **Take this** on one of its suggestions, or **Write an
answer** of your own, or **Waive** it to set it aside. A decision you disagree
with is overturned with **Overturn**: you write the decision that replaces it,
and the old one leaves the log.

The open blockers and questions also show above the message box where the epic
is being discussed: in the session of the job that reviewed it, and in a chat
room when a bot's last answer names the epic. They come one at a time: **Next**
and **Back** move between them, and so do the numbered steps, checked once
their item has an answer. The recommended suggestion is already picked. Pick
another one, write your own words, or **Waive** a question, then click
**Submit** on the last step: the answers to the items you were shown are
recorded on the review, and one message in the conversation says which.

When Agents are enabled for the project (see [Assistant](/lore/docs/agents-assistant)),
each open question also offers **Discuss with Lore**. Clicking it opens a new
read-only conversation with Lore preloaded with the question, its context, and
its candidate options so you can weigh the trade-offs together before deciding.
Lore does not record an answer or modify the epic or its quests; once you
decide, pick an option with **Take this**, **Write an answer**, or **Waive**.
**Discuss with Lore** waits while the assistant is busy with a turn.

Items are numbered per epic, and the numbers continue from one review to the
next, so "answer 3: take B" means the same item in a chat with the agent and on
the Review tab.

The answered blockers and questions and the decisions that stand are the
epic's **Decision log**. The next review reads it before asking anything, and an
agent working the epic treats it as settled. A blocker or question still open
is yours: the agent stops and reports it instead of answering it.

A review with nothing in it is valid: it records that the plan was read and
nothing needed asking. Each review and each answer shows on the **Activity**
tab.

Reviews are written only while the epic is draft or ready. Once its first
quest is accepted, they lock with the plan: what was answered stays answered,
and a question still open stays open in the record.

### Marking it ready with blockers or questions open

The epic list and the Review tab count the blockers and the questions still
open; on the list, open blockers show in red and take the place of the
question count. Marking an epic ready while some are open asks first, naming
the blockers before the questions, and offers **Open the Review tab** as the
way out. You can still choose **Mark as ready anyway**:
whether the plan is done is your call, so nothing refuses.

## From the command line

```bash
lore epic create --title "Billing v2" --description "..."
lore epic set status 22 --status ready
lore epic shelve 22
```

See [The lore CLI](/lore/docs/reference-cli) for every command.

## From an agent

Over MCP the same rules apply, and every refusal is a sentence that names the
epic, so an agent knows what happened.

- `epic_create` opens a draft, and `quest_create` with `epic_number` files
  quests into it, as drafts. `quest_create` with `draft: true` into a ready
  epic is refused, since the epic's status decides.
- `epic_set_status` takes `ready` or `draft` and nothing else. Whether a plan
  is done is the owner's call, so an agent refused because an epic is a draft
  says so rather than marking it ready itself.
- `epic_review_create` files a review, and `epic_review_answer` records an
  answer by item number. `epic_get` carries the open questions and the decision
  log.
- There is no call to complete an epic: it completes with the request that
  resolves its last open quest.
- `epic_get` and `quest_get` still return the pull requests recorded before
  Lore landed work by branch, as history: no tool records new ones.

`quest_list` leaves drafts out, as the Quests page does: `status: "draft"`
lists them, and the epic's id as `epic` reads one epic's quests whatever their
status, drafts included. `quest_ready` and `quest_draft` refuse a quest in an
epic, with a sentence naming the epic. The full list is in
[MCP tools](/lore/docs/reference-mcp-tools).

Going the other way, an epic can hand itself to an agent from the browser:
pin **Review Epic** and **Work on epic** to the Epic view, and its prompts
button copies or runs them with the epic filled in. **Review Epic** shows
while the plan is still open (draft or ready), and **Work on epic**, which
hands the whole epic over, quest by quest, once the epic is ready or in
progress: mark a finished draft ready first.

## Next

- [Quests](/lore/docs/plan-quests): the work inside an epic.
- [Releases](/lore/docs/plan-releases): where an epic ships.
- [Prompts](/lore/docs/agents-prompts): hand an epic to a coding agent.
- [Reports](/lore/docs/project-reports): how the work is flowing.
