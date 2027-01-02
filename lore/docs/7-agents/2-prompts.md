# Prompts

A prompt is a ready-made instruction for a coding agent: "review this epic",
"work on this quest", "triage the inbox". You can **copy** it, filled in for
the item you picked, and paste it into your agent. When the project has an
[Agent host](/lore/docs/agents-jobs), you can also **run** it there: Lore
starts the agent on the host and streams its progress into a shared job
session in **Bots** mode (`/<project>/sessions/<sessionId>`).

## Turning Prompts on

Prompts is a capability, **on** in a project the wizard creates. No agent runs
by itself for that: a prompt runs when you start it, or once you set a trigger
on it. An older project, or one made with `lore project create` (Ship only), may
have it off. Switch it in **Settings ▸ General ▸ Capabilities**, under
**General**.

Prompts is what runs every agent in a project. While it is off, no agent runs
there: no prompt, no trigger, no pin on a page, and none of the agent work the
other pages offer either, such as working a quest, reviewing an epic's plan
or triaging the feedback inbox. Its pages, its commands and its tools answer
that the project does not have Prompts.

Turning it off **deletes nothing**: your prompts, their triggers and pins, and
every job and its log stay, and turning it back on finds them where you left
them. A job already running when you turn it off finishes, but tells nobody
that it ended. A trigger that falls due while it is off does not run later: it
waits for its next time.

## Where prompts live

Every prompt lives in **Settings ▸ Prompts**, in two tabs:

- **Prompts**: every prompt of the project, built-in or your own, what it
  takes, where its code comes from, when it runs on its own, and its last run.
  The rail beside the list narrows it in one click: **Scheduled** and **Event**
  list the prompts that will run on their own, **Custom** those written in the
  project. Your filters are kept, for each project, when you come back;
- **Jobs**: every run, newest first, searched by what its row says and filtered
  by prompt, status and host.

![Settings, Prompts: the built-in prompts, their args, source and trigger](/screenshots/lore/prompts-light.png)

A prompt's title, or **View** in its row's menu, opens its own page, with
its args, where its code comes from, its trigger, where it is pinned and its
last run beside three tabs:

- **Prompt**: its content, and the rules it links under it;
- **Jobs**: its runs, newest first, with the same search, filtered by status
  and host;
- **Settings**, for whoever manages prompts: where it is pinned (**Pinned
  on**), its **Source**, the folio of its **Rules**
  ([below](#a-projects-own-rules)), and where it runs: **Machine** (**Auto**,
  or a machine), **Agent account** (signed-in **`<Agent> (host)`** options included, with live quota
  bars) and **Model**. A prompt with a `room` arg also has **Bot**, the bot that posts
  its reply into the room. Every prompt has **Available in chat**, which lists
  it for the agents of chat sessions, to follow or to start as a session of
  its own. Each of these is saved as soon
  as you pick it. The **Trigger** follows, set in place and saved with
  **Save**, with the switch that turns it on or off.

Its toolbar holds **Copy**, **Run** and, for whoever manages prompts,
**Duplicate**, and **Edit** on your own prompt.

Every member can read and copy a prompt. Changing one, setting its trigger
and pinning it needs **Manage the project's prompts**, which the Admin rank
holds. Running one needs to see the project's machines, and the permission the
prompt itself asks for (working a quest needs to update quests).

## The built-in prompts

| Prompt                         | Takes                                | Code       | What it does                                                                    |
| ------------------------------ | ------------------------------------ | ---------- | ------------------------------------------------------------------------------- |
| **Review Epic**                | an epic, draft or ready              | read-only  | sharpens a plan before anyone works it, and files one review on the epic        |
| **Work on epic**               | an epic, ready or in progress        | read-write | works the epic quest by quest, on its branch `e/<n>`                            |
| **Work on quest**              | a quest, to do or in progress        | read-write | one quest, one branch `q/<id>`, one commit                                      |
| **Work on feedback**           | a feedback item, pending or accepted | read-write | accepts the report, files the quest, does the work, tells the reporter          |
| **Triage feedback and errors** | nothing                              | read-only  | accepts, rejects or asks about every pending report, and files real defects     |
| **Work on loose quests**       | nothing                              | read-write | up to 6 to-do quests in no epic, taken at the start, on one branch `b/<job>`    |
| **Weekly status**              | a member (you, unless you pick one)  | none       | reads the week's report and answers with what shipped, moved and needs you      |
| **Security check**             | nothing                              | read-only  | runs each package manager's audit, and files one quest per vulnerable package   |
| **Dependency update**          | nothing                              | read-write | files a quest, updates what is a minor or a patch behind on its `b/<job>`       |
| **Vendor sync**                | nothing                              | read-write | files a quest, moves `.vendor` to what the project follows on its `b/<job>`     |
| **Land**                       | nothing                              | read-write | stacks the landing branches onto `lore/land`, verifies once, fast-forwards main |

**Review Epic** runs as the built-in
[`@reviewer` bot](/lore/docs/project-bots#built-in-bots), in its own sessions in
**Bots** mode, so the work `@worker` wrote is reviewed by another identity.
**Triage feedback and errors** and **Weekly status** run as
the built-in [`@triager` bot](/lore/docs/project-bots#built-in-bots) when the
project has Plan on, and as `@runner` otherwise. **Land** runs as the
built-in [`@lander` bot](/lore/docs/project-bots#built-in-bots) when the
project has a connected repository. **Work on quest**, **Work on epic**,
**Work on feedback** and **Work on loose quests** run as the built-in
[`@worker` bot](/lore/docs/project-bots#built-in-bots) when the project has
Plan on. The others run as `@runner`.

**Land** lands the project's landing branches: Lore starts it on the branch
`lore/land` once a quest or an epic is landing. It stacks every landing
branch (`e/<n>`, `q/<id>`, `b/<job>`) onto the latest default branch, verifies the batch once, and
fast-forwards the default branch. A quest it cannot land is dropped, with a
comment on it, and the rest of its branch lands; the quest waits for its fix.

With **Ship** on, one more:

| Prompt                | Takes           | Code      | What it does                                                                     |
| --------------------- | --------------- | --------- | -------------------------------------------------------------------------------- |
| **Investigate error** | a trusted error | read-only | reads one error against the code, answers on its thread, and forwards a real fix |

With **Chat** on, a prompt of your own can take a `room` arg. It posts its
succeeded reply into that room as the prompt's configured **Bot** (`@lore` by
default), verifying room access at post time. Answering that message in chat
resumes the prompt run's session in its original workspace.

Set `room=personal` to post into a private session of yours kept for that prompt
and named after it. The first run creates it, the next ones add to it, and it
shows in **Bots** mode with your other sessions, one per bot when you change
the prompt's **Bot**. Replying there resumes the latest run.
A conversation you started yourself never receives a prompt's reply. Each run
also keeps a session of its own, which **Bots** mode lists for a run you started
by hand.

**Investigate error** answers with a comment on the error's page: the likely
cause, the evidence and a proposed fix. When a fix is needed it files a quest
carrying that finding and forwards the error to it, but only if the member who
started the run may triage errors; otherwise the comment is the whole answer.
It changes no code, and never resolves, trusts or deletes an error. Its key
reaches that one error, and no agent runs on an error no member trusted.

With **Requirements** on, ten more:

| Prompt                               | Takes                                 | Code       | What it does                                                                            |
| ------------------------------------ | ------------------------------------- | ---------- | --------------------------------------------------------------------------------------- |
| **Test a use case**                  | a use case, draft, ready or validated | read-only  | plays it as its personas, fixing nothing, and records one run                           |
| **Test a persona's use cases**       | a persona                             | read-only  | plays every use case the persona acts in, one run each                                  |
| **Test a persona's stale use cases** | a persona                             | read-only  | the same, for its stale use cases only                                                  |
| **Test every stale use case**        | nothing                               | read-only  | plays every stale use case of the project, one run each                                 |
| **Write the end-to-end spec**        | a use case, draft, ready or validated | read-write | files a quest, writes one test per criterion on its `b/<job>`, recorded on the use case |
| **Prepare a demo**                   | a use case, ready or validated        | read-only  | writes the demo script and the data it needs, filed as a folio                          |
| **Explore as a persona**             | a persona                             | read-only  | uses the app in their shoes and comments every friction on the persona                  |
| **Import a specification**           | a folio                               | none       | turns every requirement the folio states into a requirement                             |
| **Draft use cases**                  | a requirement                         | none       | drafts the use cases that would verify it, left in draft                                |
| **Draft an epic's use cases**        | an epic, draft, ready or in progress  | none       | drafts the use cases the epic delivers, left in draft                                   |

Lore never holds a password, and nobody answers a run. So the tests and
**Explore as a persona** never play a deployed copy: the agent builds the app
and starts it on `127.0.0.1` with the environment the prompt carries
(throwaway secrets and the personas it plays), then signs in on its login
page, with **Use a test account** or the form it posts, with no password and no
sign-up. The app's realm must take test accounts
(`features: { testAccounts: true }`, see
[Signing in as a persona](/lore/docs/plan-personas#signing-in-as-a-persona)):
without them, every criterion that needs a role is recorded as not run. So is
anything else the agent cannot reach that way, with the reason. See
[Tests and runs](/lore/docs/plan-verify). They need the **Prompts** capability,
like every prompt.

**Dependency update** is written to run unattended, every day if you schedule
it. It uses the package manager the lockfile at the repository's root names,
and that one only, under the repository's own configuration (an age gate on
new releases included). It never writes a second lockfile. It takes patches
and minors only, and only patches for a `0.x` package. It skips prereleases
and deprecated versions, and leaves alone what is pinned on purpose. It also
refreshes the indirect dependencies, the ones no manifest names, inside the
ranges that ask for them: only the lockfile changes. Once the checks are green
it pushes its branch and leaves it for Lore to land, the way every work prompt
does (below). Where the repository vendors a source in `.vendor`, it leaves
that folder as it is, its `package.json` files included.

**Vendor sync** is for a project that keeps a copy of Alepha's source in
`.vendor`, and can run unattended too. It reads what the project follows in
`vendor()` of `alepha.config.ts`: the last commit, the newest release or one
version. With nothing to sync, it says so in one line and files no quest.
Otherwise it runs `alepha vendor sync`, adapts the project's code to what
changed, generates the migrations, runs the checks and pushes its branch. When
`.vendor` holds local patches it syncs nothing: it lists them in a quest tagged
**`needs-answer`**, and you decide whether they are dropped. It never uses
`--force`, and never changes what the project follows.

A prompt that works a quest, an epic or a feedback item never leaves the quest
half done: it completes it, or, when it stops on a question for you, it says
why in a comment, tags the quest **`needs-answer`** and hands it back, so it
reads **To do** again. Answer in the quest's Discussion: the next run reads
the thread of every `needs-answer` quest, and works the ones you answered. A run
that asked you in its own session (below) hands nothing back: your answer there
resumes it.

A quest assigned to somebody is theirs to start. No built-in prompt takes,
accepts or works a quest assigned to another member: **Work on loose quests**
and **Work on epic** leave it to its owner and name it in their reply,
**Work on quest** stops and says whose it is, and Lore refuses the accept
anyway. A run acts as the member who started it, so a quest assigned to you
is one a run you start may take. A quest that was assigned to you before the
run started it goes back to **To do** still yours when the run stops on a
question. **Triage** and **Weekly status** report an assigned quest nobody
started as planned work, with how long it has waited.

A built-in's content cannot be edited. Lore improves it over time, and a
project that keeps its own copy would stop following. To change what it does
in your project, give it [rules](#a-projects-own-rules): it keeps following
Lore's. Duplicate it, and edit the copy, only for a job of another shape.

When Lore gains a built-in whose name one of your own prompts already has, the
built-in takes the name, with the trigger and the settings your prompt had.
Your words are kept in a prompt named after it, `vendor-sync-custom` for
example, with no trigger: run it, duplicate it or delete it like any other. When
the built-in cannot take the trigger, because it needs an arg or an option your
project has off, your prompt is only renamed, and its trigger goes on.

The prompts are written in English on purpose: their words are the names of
the tools an agent calls. The menus around them follow your language.

## A project's own rules

A built-in is written for every project. What is particular to yours goes in a
folio: a plain text folio, listing the project's own rules for that prompt.
**Dependency update**, for example, takes patches and minors only. A project
that wants more writes a folio such as:

```md
- Take every version, majors included.
- Never update `acme-db`: its major is migrated by hand.
- When a major asks for changes in more than one package, leave it, and file a
  quest for it.
```

Link it in the prompt's **Settings** tab, under **Rules**: search the folio by
its number or its title. Any prompt takes one, a built-in or your own, and one
folio can serve several prompts. Clear the select to go back to the prompt
alone. Linking one needs **Manage the project's prompts** and to be able to read
folios.

From then on every run and every copy carries the folio's text after the
prompt's own words. It is read again each time, so an edit counts from the next
run. A bot that follows the prompt in a chat follows its rules too.

- **The rules win** where they differ from the prompt's words.
- **They change nothing else**: not what a run may access, not where it may
  write, not how its work lands.
- ⚠️ **Whoever edits the folio steers the runs.** Everyone who can edit the
  project's folios can change what the prompt's agent is told, without managing
  prompts. Keep that in mind before you link one to a prompt that writes code.

A copy made with **Duplicate** keeps the link.

### When the rules cannot be read

A prompt never runs without the rules it links. A run and a copy are refused
when the folio is deleted, encrypted, empty, longer than 32,768 characters or
not a text folio, when **Remember** is off in the project, or when the member
the run acts for cannot read folios.

The **Prompt** tab shows the reason in place of the rules. You also read it when
you click **Run** or **Copy**; for a run nobody watches, triggered or queued,
it is in the **Last run** column. Fix the folio, or clear **Rules**, and the next
run starts.

⚠️ **Land** is a prompt like the others: a folio it cannot read stops every
landing of the project until it is fixed.

### Rules or a copy

Give a prompt rules to change its choices: what to take, what to leave, what to
file. Duplicate it to change its steps, its args or what it is for: the copy is
yours, and no longer follows the built-in.

## Copying a prompt

**Copy**, in a prompt's row, asks one question per arg it takes, each a list
of the items it accepts (the epics that are draft or ready for **Review
Epic**), then puts the text on your clipboard. A prompt that takes nothing,
or only a member, copies at once.

Paste it into your agent. The agent needs access to the project to act on it:
see [Connecting an agent](/lore/docs/agents-connecting).

A copy reads each item with your own permissions, and a prompt never reads
text written outside the team that no member trusted: a report from outside
is named, never quoted, until a member trusts it.

## Pinning a prompt to a page

A prompt shows on a page only where the project pinned it. **Pin**, in a
prompt's row, lists the pages it can go on, and **Pinned on** shows where it
is:

| Page          | Fills                  |
| ------------- | ---------------------- |
| Quest list    | nothing                |
| Quest view    | the quest              |
| Epic list     | nothing                |
| Epic view     | the epic               |
| Feedback list | nothing                |
| Feedback view | the open feedback item |
| Release list  | nothing                |
| Release view  | the release            |
| Error list    | nothing                |
| Error view    | the error              |

With **Build** on, **Dependencies**, the tab of **Code**, joins the list. It
fills nothing.

With Plan's **Requirements** option on, its pages join the list:

| Page             | Fills           |
| ---------------- | --------------- |
| Use case list    | nothing         |
| Use case view    | the use case    |
| Persona view     | the persona     |
| Requirement list | nothing         |
| Requirement view | the requirement |

A page with something pinned shows a prompts button (the terminal icon): its
menu lists two entries per pinned prompt, **Run "Work on quest"** and **Copy
"Work on quest"**. Run stays greyed out, saying no Agent host is ready, until
the project has one, and is absent for whoever may not run the prompt. On a
view, the page's item fills the prompt's arg of that type, so **Work on quest**
pinned on the Quest view copies in one click. A prompt whose arg does not accept the item's
status is not offered on it: **Work on quest** does not show on a completed
quest. A row of a list offers, in its menu, what is pinned on its item's view,
the row's item filled in.

The built-ins come pinned to their pages, until you change where they show:

| Built-in                   | Pinned on                    |
| -------------------------- | ---------------------------- |
| Review Epic, Work on epic  | Epic view                    |
| Land                       | Epic view (landing)          |
| Work on quest              | Quest view                   |
| Work on feedback           | Feedback view                |
| Triage feedback and errors | Feedback list                |
| Work on loose quests       | Quest list                   |
| Investigate error          | Error view                   |
| Weekly status              | nowhere                      |
| Dependency update          | Dependencies (with Build on) |
| Vendor sync                | Dependencies (with Build on) |
| Security check             | nowhere                      |

Requirements' built-ins, with that option on, come pinned the same way: **Test
a use case**, **Write the end-to-end spec** and **Prepare a demo** on the Use
case view, the two persona tests and **Explore as a persona** on the Persona
view, **Test every stale use case** on the Use case list, **Draft use cases**
on the Requirement view and **Draft an epic's use cases** on the Epic view.
**Import a specification** takes a folio, and no folio page can be pinned, so
it is pinned on the Requirement list, and its dialog asks the folio.

Unpin one from every page and it stays unpinned. A prompt of your own starts
pinned nowhere. **Pinned on**, `lore prompt list` and `prompt_list` show where
each one is, defaults included.

Every prompt, pinned or not, is also in the search palette (⌘K): type "Copy
prompt" or "Run prompt" and its title. On a view, the page's item is filled in
there too.

A release with no quest, or with quests still open, is offered with **Run job**
greyed out and the reason beside it. A prompt whose release arg accepts `open`
only is not offered on a draft or published release.

## Running a prompt

**Run** is offered when the project has an Agent host that is ready. It asks
the args, then the **Machine** and the **Agent account**, which open on the
prompt's own choices, else on **Auto** and the project's default account (see
[Agent jobs](/lore/docs/agents-jobs#agent-accounts)). **Auto** names the machine
it would take now, or says that the run would wait for one; each machine shows
its free slots, or why it cannot run the prompt (see
[New runs](/lore/docs/project-hosts#new-runs)). Signed-in host agents
appear directly in the **Agent account** list as **`<Agent> (host)`** (for
example **Antigravity (host)** or **Claude (host)**), with a compact 5-hour and
weekly quota indicator when the host reports quota. Next comes **Model**:
`claude-haiku`, `claude-sonnet`, `claude-opus` or `claude-fable` for Claude,
Copilot's model choices, or the host's live Antigravity model list (such as
`gemini-4-neon-high`, `gemini-4-carbon-high`, `gemini-pro-orchestrator-neon`).
Left on **The host's default**, the run takes the model the host's agent CLI
settings name. A project with no agent accounts can still run whenever the
chosen machine, or on Auto any Auto or Spare one, offers a signed-in
`<Agent> (host)`; otherwise the dialog says so,
links to Settings and offers no Run. The code the run finds is the prompt's own
setting.

The run leaves you on the page you were on. **Jobs** (the terminal button in
the project footer status bar) briefly announces the queued job, counts the
jobs in flight (`1 job`, `2 jobs`, or `0 jobs` when idle; the number alone on a
phone) with a live running dot, and announces the job's name again when it ends. Clicking it
opens an upward list of the project's jobs in flight and those that ended in
the last 15 minutes, each with its host, its time and, while it runs, the last
line of its transcript; a row opens its job session in **Bots** mode
(a CI job opens its run), in a new tab with a middle or Ctrl/Cmd click, where
you can watch live tool steps and the CI runs it starts, steer a
running job with messages or files, or reply afterward to resume in the same
workspace and branch. **Run again** in the session toolbar starts and opens the
new job session. See [Agent jobs](/lore/docs/agents-jobs).

A prompt that takes a **member** emails its final reply to that member when
the run succeeds: **Weekly status** run every Monday lands in your mailbox.
The member is you unless you pick another.

A run with nothing to tell ends its reply with the line `NOTHING_TO_REPORT`:
then neither its **member** nor its **room** hears of it, and the reply stays
in the job's session. A scheduled prompt that says so in its words writes only
on the nights something happened:

```md
When you merged nothing, end your reply with the line NOTHING_TO_REPORT.
Otherwise reply with one line per package: `name from -> to`.
```

### A second run while one is going

A prompt runs once at a time for the same args: **Work on quest** on #Q12 and
on #Q13 run side by side, but a second run on #Q12 waits or is refused while
the first one is going, depending on the prompt:

- **Waits**: the run is queued, and starts when the running one ends. Ask
  again while it waits and nothing more is added, since the next run reads
  everything anyway. **Run** says **Queued**.
  **Triage**, **Work on loose quests** and **Land** wait, and
  so does a prompt of your own unless its editor says otherwise.
- **Is refused**: **Run** says which job is already running. Every other
  built-in is refused, since a second run on the same epic or quest would
  redo the same work.

### The code a run finds

Each prompt says where its code comes from, set on the prompt, never at a run:

- **No repository**: the run works from Lore alone.
- **Read-only**: the repository at its default branch (or the branch, tag or
  commit the prompt names), already checked out, never cloned by the agent.
- **Read-write**: a worktree on a branch Lore names, from which the agent
  pushes its work.

A built-in comes with its own; you may change it on the prompt's
**Settings** tab (**Source**), as you may your own prompt's, which its
editor sets too.

### How long a run may take

A run is stopped at its time: four hours for every prompt, a built-in or one
of your own, and twelve for **Work on epic** and **Work on loose quests**,
which work a whole set. Set another time on a prompt from the command line or
an agent, any prompt included, within the ceiling every agent job has, twelve
hours:

```bash
lore prompt update npm-update --timeout-seconds 7200
```

`--timeout-seconds 0` returns to the default.

### When a run goes silent

A run whose agent writes nothing for twenty minutes is poked once: it is told
it has been quiet, and asked to check the background task it may be waiting
on. An agent that is still working answers and carries on. One that answers
nothing within as long again, ten minutes at most, is stopped, and the job
ends **Timed out** with the reason "no output for 20 min". A run is poked once:
an agent that answered and then falls silent again is stopped without a
second poke once it has written nothing for the idle time plus the poke window
(30 minutes by default). Twenty minutes is twice the longest command Claude
Code runs in the foreground, so a slow build or test run is never mistaken for
a stuck agent.

A run that has written its last reply is done, even when its agent does not
exit: a minute later Bay stops it, and the job ends as that reply says.

A prompt that runs something long and quiet on purpose takes a longer window,
from a minute up to its whole time:

```bash
lore prompt update nightly-build --idle-seconds 3600
```

`--idle-seconds 0` returns to the default. Under ten minutes, a long build or
test command that prints nothing may be taken for a stuck agent.

## Writing your own

**+** (**New prompt**) opens the editor: a name, a title, a description, up to four
args, the source, what **A second run** does while one is going, and the
**Content**. To adapt a built-in to your project, start with
[rules](#a-projects-own-rules) rather than a copy. **Duplicate** starts from any
prompt, a built-in included; the copy no longer follows the built-in.

An arg has a name, a type (epic, quest, feedback item, member, use case, persona, requirement, folio, error, release, room or choice) and, for
an epic, a quest, a feedback item, a use case, an error or a release, the
statuses it accepts. A release is given by its tag (`0.31.0`), and is `draft`,
`open` or `published`. A **choice**
takes no item: its list is its options instead, at least two, each lowercase
letters, digits and dashes (`minor, patch, major`, or
`--arg bump:choice:minor|patch|major` from the command line). **Copy** and
**Run** offer them in a list, and the content reads the one picked as
`{{bump.value}}`. An event or a schedule cannot pick one, so a triggered run
takes the first option, unless the trigger stores a value for it. The content
reads an arg through placeholders, which the editor lists:

| Placeholder           | What it renders                                        |
| --------------------- | ------------------------------------------------------ |
| `{{project}}`         | the project's **title**                                |
| `{{slug}}`            | the project's URL **slug**                             |
| `{{projectUrl}}`      | a link to the project                                  |
| `{{quest.reference}}` | an arg's reference, `#Q12` (and `.title`, `.url`, ...) |

⚠️ **`{{project}}` and `{{slug}}` are not interchangeable.** An agent's tools
find the project by its **title**, never by its slug. Use `{{project}}`
wherever you name the project to a tool, and `{{slug}}` only where you build a
URL by hand.

A placeholder Lore does not know is left as you wrote it, so a typo shows in
what you paste.

### Asking for a confirmation

An option that does something you cannot take back, such as a real release,
can ask for a confirmation. End it with `!` in the arg's **Accepts** list:
`dry-run, real!`, or `--arg "mode:choice:dry-run|real!"` from the command line.

- **Run** asks once more before it starts, naming the item and the option. The
  command line takes `--confirm`, and an agent passes `confirm`; without it the
  run is refused. In a chat, the bot's call waits for you on a card.
- The first option is the default, so it can never be the one to confirm.
- A trigger never takes such an option: nobody is there to confirm it.
- With a release arg, taking it needs the permission to manage releases.
- A run that did not take it is a **dry run**, and Lore holds it to that: its
  keys read the project, write quests and folios and start its pipeline, and
  are refused everything else, such as publishing a release or deploying.

### Starting a CI pipeline

**Pipeline**, in the editor (`--pipeline` from the command line), names the one
[CI pipeline](/lore/docs/build-ci) the prompt's runs may start, on the default
branch. The agent starts it with `ci_dispatch`, follows it with `ci_run_get`
and reads its logs with `ci_job_logs`. A run that names no pipeline starts none.

The pipeline's inputs named like the prompt's args are filled by Lore with what
the member picked, and the agent cannot change them: a dry run always starts a
dry run. An arg with an option to confirm must be an input of the pipeline, or a
run that was not confirmed is refused it.

Running such a prompt needs the permission to run pipelines. A prompt that names
a pipeline, or has an option to confirm, cannot have the **Read-write** source.

## Triggers: runs that start on their own

A prompt's trigger runs it without anyone clicking. It is set on the
**Settings** tab of the prompt's page, or from **Trigger** in its row: **Runs**
picks **By hand only**, **On events**, **On a schedule** or **On events and a
schedule**, then the events and the schedule (**Every hour**, **Every 6
hours**, **Every day** or **Every week**, at an hour in UTC). The rest of the
trigger shows once the prompt runs on its own. **As written** takes the word
the command line takes, as text:

- **On project events** (`event:<key>`), the events of **Settings ▸
  Notifications**: `quest.created`, `feedback.created`, `epic.ready`
  and the others. An event about a quest fills the prompt's quest arg, one
  about a feedback item its feedback arg, one about an epic its epic arg: one
  run per item. A prompt that takes nothing waits out its **Wait after the first
  event**, set on the trigger, so a burst of events starts one run that reads
  all of them: 300 seconds for **Triage feedback and errors** and **Work on
  loose quests**, 60 for **Security check**, **Dependency update** and **Vendor
  sync**, 0 (at once) for a prompt of your own. The wait counts from the first event of the
  burst, and later events do not start it again. The events that arrive while
  a run is going start one more run when it ends. A run by hand or on a
  schedule never waits.
- **On a schedule**: `hourly`, `6h` (00:00, 06:00, 12:00 and 18:00 UTC),
  `daily@<hour>` or `weekly@<day>@<hour>`, hours in UTC. A schedule fills no
  arg, so each arg gets a stored value: the member **Weekly status** mails,
  the epic a nightly **Work on epic** works.
- **Both**, joined by a comma: `event:feedback.created,hourly`.

**Only when there is something to do** checks first, so an idle project
spends nothing: pending feedback, errors, loose quests or epics to work.

A triggered run is its owner's, the member who set the trigger last, whoever
caused the event. An event a run's own work raises starts no run of that
prompt. A triggered run also skips, saying why in the **Last run** column:

- an item its arg does not accept;
- a quest tagged **`needs-human`**;
- a quest or a feedback item written outside the team, until a member confirms
  the quest or trusts the feedback, and an error no member trusted yet;
- a quest or an epic that is landing, unless it waits on a fix: Lore lands it;
- for **Work on quest**, a quest whose release
  [waits for another](/lore/docs/plan-releases#chaining-releases) to be
  published;
- for **Work on epic**, an epic whose predecessor is not completed, whose open
  quests all wait for a release, or that holds a quest born of outside text no
  member confirmed.

### A project that works on its own

These events let the built-ins hand work to each other:

| Prompt                         | Trigger                                                   | Only when            |
| ------------------------------ | --------------------------------------------------------- | -------------------- |
| **Triage feedback and errors** | `event:feedback.created,feedback.commented,error.trusted` | `feedback`, `errors` |
| **Work on loose quests**       | `event:quest.created`                                     | `quests`             |
| **Work on epic**               | `event:epic.ready`                                        |                      |

- `feedback.commented` is a new comment on a feedback item.
- `error.trusted` is an error a member trusted, or a new server error trusted
  on arrival: once per error, never for each time it happens again.
- `epic.ready` is an epic marked ready. Its run works that epic: one run per
  epic.
- **Work on loose quests** hears `quest.created` only for a quest it would
  take: under no epic, still to do (not a draft, on hold or shelved), assigned
  to nobody, not tagged **`needs-human`**, not born of outside text no member
  confirmed, and not in a release that
  [waits for another](/lore/docs/plan-releases#chaining-releases). Any other
  quest starts nothing and records no skip. Marking a draft ready starts no
  run either, nor does publishing the release others wait for: the quests it
  frees wait for the next run.

Feedback then starts a triage, the quest that triage files starts one run on
loose quests, and no event that run raises starts another.

When a run of **Work on loose quests** or **Work on epic** ends having
completed at least one quest, and work is left, the next run starts at once,
through the same trigger, with the same checks and ceilings. **Work on epic**
stays on its epic. A backlog longer than one run is worked to the end without
waiting for a new event. A run that completed nothing, failed, timed out or was
cancelled starts none, and neither does a prompt whose trigger is **manual**.

To keep a quest you
file from being worked on its own, create it as a draft, tag it
**`needs-human`** or file it under an epic when you create it: a run starts as
soon as a loose quest is filed. A shelved quest is never taken either. A new project starts with every
trigger set to **manual**.

### When something goes wrong

A triggered prompt runs unattended, so it stops by itself:

- **Ceilings**: 6 runs an hour and 48 a day by default, set on the trigger. A
  run past one is skipped, and the event **Prompt ceiling reached** says so
  once. A run started after the previous one counts toward them. A burst a
  ceiling held back is kept, and runs as soon as the hour or the day has room
  again.
- **Three failed runs in a row** turn the trigger off, and the event **Prompt
  disabled** says why. A successful run resets the count. A trigger that is
  off says **off** in the **Trigger** column; **Enable trigger** in the row's
  menu turns it back on, and **Disable trigger** turns one off by hand.
- **An Agent host that cannot take a run** skips it without counting a failure.
- **Several at once**: tick the prompts' checkboxes, then **Enable trigger** or
  **Disable trigger** in the bar that appears. A prompt run by hand is left
  alone.
- **Freezing the project's jobs** stops every trigger at once, and cancels
  the jobs that wait, in the queue or for their machine: the snowflake **Freeze jobs** button in the
  **Jobs** tab's toolbar. A run by hand still works. See [Freezing the jobs](/lore/docs/agents-jobs#freezing-the-jobs).

To hear about a run that ended, subscribe to **Agent job succeeded** or
**Agent job failed** in **Settings ▸ Notifications**, for every prompt or
only one. Nobody is told without a subscription, not even for a run you
started by hand.

## How the work lands

Every prompt that changes code pushes a branch and leaves it for Lore to
land, with no pull request (see
[How work lands](/lore/docs/agents-jobs#how-work-lands)). Which branch depends
on how the work was handed over:

| Handed over as                | Branch                                      |
| ----------------------------- | ------------------------------------------- |
| **Work on epic**              | `e/<n>`, one for the whole epic             |
| **Work on quest**             | `q/<id>`, the quest's own                   |
| **Work on loose quests**      | `b/<job>`, one for the run, one commit each |
| **Work on feedback**          | `b/<job>`, for the quest it files           |
| **Dependency update**         | `b/<job>`, for the quest it files           |
| **Vendor sync**               | `b/<job>`, for the quest it files           |
| **Write the end-to-end spec** | `b/<job>`, for the quest it files           |

`b/<job>` is the first eight characters of the job's id (`b/28ae8ade`). Each
quest the run accepts keeps the branch, so Lore knows where to land it from.
When you paste the prompt into a session of your own, the agent makes up the
eight characters and names the branch as it accepts each quest.

A run of **Work on loose quests** takes its list once, when it starts: at most
6 to-do quests in no epic, by priority, all accepted before the first one is
worked, and never a draft. A quest filed while it runs waits for the next run,
which starts as soon as this one ends, so a run always ends.

What an agent finds in passing and will not take in the same run (a bug next to
the one it fixes, a follow-up its work revealed) is filed as a
quest to do in no epic, after a search shows no open quest asks for it. It is
tagged **`needs-answer`** when it waits on a decision only you can take (it
shows under Asks, and no run works it until you answer), and **`needs-human`**
when it needs a person's hand (it shows under Human): a deploy, a secret,
money, legal texts, personal data, the security model, a migration that drops
data, or another repository. Any other is taken by the next run of **Work on loose quests**.
None is filed as a [draft](/lore/docs/plan-quests#drafts): a draft is only
what you mark as one. **Work on quest**, **Work on epic** and **Work on loose quests** all
work this way. A note that belongs to the quest at hand stays a comment on it,
and inside an epic in progress, work that belongs to the epic is an objective
on one of its quests.

Whatever the shape, one quest is one commit, and Lore lands by fast-forward,
so main receives every quest's commit as it is and a bad quest can be
reverted alone. The flow:

1. A branch cut from the latest main, in a git worktree of the agent's own.
   Never on main.
2. For each quest, the project's local checks, then one commit that names it.
   A later fix to a quest goes into that quest's commit, never into the next
   one's. The branch is pushed after every quest.
3. The project's local checks are the gate: the agent does not wait on remote
   CI after pushing. Lore's landing job verifies the stacked batch once.
4. Before the branch lands, a reviewer sub-agent reads it cold: the diff, the
   quests and their objectives, and the repository's `AGENTS.md` (or
   `CLAUDE.md`), never the author's reasoning. The agent fixes what holds in
   the quest's own commit, runs the checks again and pushes, and its reply says
   what the review found and fixed.
5. The agent never pushes to main, never merges, and never merges main into
   its branch. When a local check fails and main fails the same check, the
   fault is main's: the agent files its fix as a ready quest of high priority.
   A check still red after three rounds is left for you: the agent says why in
   a comment on its quests and tags them `needs-answer`.
6. Every quest completes once its commit is pushed, in the same run. A quest
   completed while its branch is not on main yet reads **Landing**, and the
   landing completes it; in an epic or a run, the quests that depend on it
   can start at once, and the epic's last quest moves the epic to landing.
   Lore records on every quest the commit main received.

A quest or an epic that is landing and tagged `needs-answer` was dropped by a
landing run. **Work on quest** and **Work on epic** take it too: the run works
on the branch the quest was worked on (a run's `b/<job>` included), replays
only the quests of it still landing, fixes what kept it out, removes the tag
and says what changed, and never accepts nor completes it again. Its new push lets the next landing
run take it. Neither prompt takes a landing item that is not tagged so, and no
trigger starts one on it.

An agent never stops with a quest it accepted still open, unless it stopped
on a question for you. A job started on a quest or an epic to change code can
ask one: its run ends on the question, and your answer resumes it (see
[Live steering and resuming a job session](/lore/docs/agents-jobs#live-steering-and-resuming-a-job-session)).
Any other run (loose quests, feedback, a dependency update, triage, a review, a
landing) cannot ask, and never ends on something waiting for you: a decision it
needs is a comment on its quest, tagged `needs-answer`. A follow-up a run will
not take is a loose quest to do, tagged when it waits on you, which an epic's
run may file too.

## From the command line

```bash
lore prompt list
```

```bash
lore prompt render work-quest --quest Q12
```

```bash
lore prompt run triage --wait
```

```bash
lore prompt trigger weekly-status --on weekly@mon@7 --set member=<your id>
```

```bash
lore prompt update morning-notes --on daily@8 --set room=personal --chat-agent ops
```

```bash
lore prompt pin work-quest --on quest
```

```bash
lore prompt update dependency-update --rules F12
```

`--rules ""` clears the link, and `lore prompt get` shows the rules, or why they
cannot be read.

`lore prompt create`, `update`, `duplicate` and `delete` manage your own
prompts; `enable` and `disable` the triggers. The
full list is in the [CLI reference](/lore/docs/reference-cli). Every `lore
prompt` command needs Prompts on in the project.

## From an agent

`prompt_list`, `prompt_get`, `prompt_create`, `prompt_update` (its words, its
source, its rules, its trigger, its pins and its time in one call), `prompt_duplicate`,
`prompt_delete`, `prompt_render` and `prompt_run` are the twins of `lore
prompt`. Called with an agent job's
own key, every write and `prompt_run` are refused: a job never starts a job.
With Prompts off in the project, every one of them is refused, with a message
that names the capability.

## Next

- [Agent jobs](/lore/docs/agents-jobs): the machines a prompt runs on, and a
  job's session.
- [Connecting an agent](/lore/docs/agents-connecting): what an agent needs
  before a pasted prompt can do anything.
- [Epics](/lore/docs/plan-epics): drafts, reviews and marking an epic ready.
- [MCP tools](/lore/docs/reference-mcp-tools): the tools the prompts name.
