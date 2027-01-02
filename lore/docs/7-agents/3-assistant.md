# Assistant

The assistant is a chat beside the page, inside a Lore project. Ask it what you
would otherwise click through: what is still open, what this epic lacks, what
is missing in this use case, how a feature works, or questions about the
project's codebase. It can also file a quest, write a folio, save a reusable
prompt, or start a prompt run when you ask it to.

Every chat conversation — in the assistant panel or in a chat room — runs on
the project's **Agent host** using a session-capable runner: an agent account
(**Claude Code** or **GitHub Copilot CLI**) or a host-signed-in runner such as
**Antigravity** (`agy acp`), which requires no agent account in Lore. There are
no server-side model API keys to configure on Lore itself. The assistant does
not need **Chat**: when a project has no ready Agent host, the assistant button
is hidden and `@lore` mentions explain what is needed.

## Opening it

There are two ways to talk to the assistant, sharing the same live
conversation:

- **Floating card (over Project or Chat).** Click **Talk to Lore** (the agent
  button in the top bar). Lore opens in a floating card over the bottom corner
  of the page (clearing the desktop footer status bar), and the page under it
  stays usable so a link in a reply opens beside the conversation. Drag the
  card by its header to move it out of the way (a double click puts it back in
  its corner), or click **Open in Agents** to move the conversation onto its
  full page. Closing the card fades it out without stopping the agent: an
  answer on its way keeps streaming, a dot on **Bots** in the sidebar says that
  the agent is still working, then that an answer is waiting, and reopening
  shows the conversation where it was.
- **Bots mode (`/<project>/sessions`).** Switch the sidebar to **Bots** using
  the **Project / Chat / Bots** mode switch, or click **Open in Agents** in
  the floating card. The switch opens a new session; an open one stays in the
  sidebar's list. Bots mode is available whenever the project can run
  bots, Chat on or off, or **Prompts** is enabled (with **Prompts** on, Bots
  mode also shows the built-in **`Runner`** bot to members holding
  `machine:read`). Each session
  has a shareable URL (`/<project>/sessions/<conversationId>`, and
  `/<project>/sessions/new` for a fresh one). Clicking **Float over project** (or
  the top-bar agent button while in Bots mode) returns to your last Project
  page with your `Lore` or custom-bot conversation open in the floating card.

![The floating assistant card over the project dashboard](/screenshots/lore/assistant-float-light.png)

### Bots mode

Bots mode gives longer sessions a dedicated page with its own URL, built on
two panes beside the project sidebar:

- **New session**: the button at the top of the sidebar starts a session with
  the bot shown on its right, **`Lore`** until you pick another. The arrow
  beside the bot opens the list of bots: **`Lore`** first, then the
  [job bots](/lore/docs/project-bots#built-in-bots) the project can use, such
  as **`Runner`**, then the project's own bots. Picking one opens its
  new-session page. With a job bot, the button reads **Run prompt** and opens
  that bot's prompts. **New bot**, at the end of the list for members who may
  manage bots, creates one and opens its settings. If you can talk to one bot
  only and cannot create any, there is just the button.
- **When a bot cannot answer**: with **Prompts** on, `Lore` stays in the list
  while the project has no machine or account able to run it, or while its
  machine is offline. Its new-session page then says why above the message box,
  with a link to the settings that solve it, and the box is off until it can
  answer again.
- **Sessions**: one list holds the sessions of every bot, grouped into
  collapsible sections: **Pinned**, **Today**, **Yesterday**, the five previous
  local days, and **Older** (which loads earlier sessions when expanded). Each
  row starts with its bot's picture; hover it to read the bot's name and who
  sees the session, **Only you** for a chat or **Project** for a job's. Opening
  a session of another bot leaves the bot of the **New session** button as it
  is. Loading a session from a link or its URL unfolds the section that holds it
  and folds the others.
  - The list shows your own chats, the jobs started by hand, and the automated
    jobs that are not over, wait on a person, or failed. Turn **Automated** on
    to add the automated runs that ended well: those started by an event, a
    schedule, a landing, or another run. A pinned session always shows.
  - A new session starts under **Pinned**. Your own chat stays there until you
    unpin it. A job's session leaves it when its job ends, whatever the outcome,
    unless the job waits on an answer; continuing the session pins it again.
  - Drag a session onto **Pinned** to pin it where you drop it, and out of it to
    unpin it. Drag one inside **Pinned** to reorder it: with a mouse, by touch
    after a long press, or from the keyboard with Space, the arrow keys, and
    Space again (Escape puts it back). The order is yours alone, even for a
    job's session. One you never placed comes first.
  - The **All bots** menu narrows the list to one bot, which turns **Automated**
    on. Going back to **All bots** turns it off.
  - Job sessions show to members holding `machine:read`, on a project with
    **Prompts** on.
- **A session's row**: a job's session is titled by its prompt and what it ran
  on, or by how many items it was given ("Triage feedback and errors · 2
  feedback, 1 error"), until somebody renames it. The bot names your own session
  after its first answer; a name you give it always wins. On a job's session the
  bot carries a small bolt, whose look says how the job is doing: outlined when
  queued, pulsing while it runs, amber when it waits on a person, gray once done,
  red and split when it failed; a cancelled job's bot is faded. Hover the bot to
  read it. Your own session shows a live status dot instead (`running`,
  `paused`, `warm`). A row ends with how long ago its session was last active
  (`5m`, `23h`, `3d`); hover the row for the exact date. Each row has a **`...`** menu to
  **Rename**, **Pin** or **Unpin** it, which on a job's session takes
  `machine:update`. A collapsed group carries a dot whenever a session inside it
  is running or waiting on confirmation.
- **Toolbar and session strip**: sits at the top of the conversation with the
  active session title, machine and model summary, warm indicator, and **Float
  over project** (on `Lore` and custom bots) or operational job actions (**Run
  again**, **Start fresh**, **Move to…**, **Download log**, **Prompt**, **Copy
  prompt**, and **Cancel** on job sessions).
- **Conversation column**: centered at a readable measure, with a **Copy**
  icon (raw Markdown) and the reply's age (`2 minutes ago`, the exact date on
  hover) under every completed reply. What the bot
  writes in Lore shows as [cards](#what-the-bot-writes-in-lore). On job
  sessions, a CI run the job starts renders as a card under the call that
  started it, the same for a Lore CI pipeline and a GitHub workflow: its steps
  or jobs as they go, the time left by the last run that passed, and a link to
  the run. A Lore CI step opens on its log; a failed GitHub step links to its
  own. While the run goes on, the toolbar, a strip above the message box and the
  sessions list say which run the job waits on.
- **Right inspector** (collapsible to a rail on desktop, remembered in the
  browser; opens in a sheet on narrow screens):
  - **Touched**: every Lore entity (`#Q`, `#E`, `#F`) of the session, then the
    files it changed, each with the lines added and removed, and the files it
    only read. On job sessions, this pane also surfaces live step progress and
    usual runtime bars.
  - **Workspace**: the session's workspace directory, checked-out branch/ref,
    short commit SHA, source mode (`write`, `read`, or `none`), and session
    files.
  - **Session**: machine, runner, account (or _signed in on the host_ for
    host-signed-in runners), model, warm state, turn count, token usage, cost,
    last turn duration, context usage meter, and **Restart warm session** (on
    warm chat sessions), which recycles the host process while keeping the
    conversation history.
  - **Files beside the conversation**: a file in the **Touched** tab, in a step
    or on an edit's card opens in the pane. An edited file shows its change
    (**Diff**) or the whole file (**File**), with the edits the bot has not
    pushed yet. Files you open stay as tabs under it, and the back arrow
    returns to your tab. While a bot works, **Follow** keeps the pane on the
    file it is working on, until you pick another. **Open in Code** goes to the
    file's page, when the project's repository is on Lore.
  - **References**: a click on a `#Q`, `#F`, or `#E` link, in an answer or in
    the **Touched** tab, opens the page of that quest, folio, or epic.
    Cmd/Ctrl-click and middle-click open it in a new tab, and hovering the link
    shows a card without leaving the conversation.

![Bots mode with grouped sessions in the sidebar, conversation trace, and right inspector](/screenshots/lore/assistant-harness-light.png)

A new session with Lore or one of the project's bots opens on one block in the
middle of the page: the bot's picture, "What should Lore do?", the message box,
and a few questions as small chips, **Explore the codebase** among them when
the bot reads the code. A chip fills the message box without sending it.
With the first message, the box moves down to the bottom of the page.

### Composer, overrides, and queued follow-ups

Each conversation with the assistant is stored as a private personal room
visible only to you (hidden from the project's room list and unread counts).
Reopen an earlier conversation from the Bots sidebar, or from the floating
card's history menu, which lists your conversations in this project with whoever
answers now, `@lore` or the project agent you picked. Moving to another project closes
the floating card.

A prompt run with `room=personal` posts its reply into a session of its own, named
after the prompt, never into a conversation you started (see
[Prompts](/lore/docs/agents-prompts)).

The box sends with **Enter**; **Shift+Enter** starts a new line, and the
round button stops an answer while it runs. The microphone, where the
browser offers speech recognition, types what you say.

- **`/` commands and skills**: type `/` at the start of the box to open the
  menu. **`/clear`** starts a new conversation (leaving the current one in
  history; hidden while a turn is running). The project's chat-enabled prompts
  are listed as skills too, even while a turn runs: picking one inserts
  `/<name> ` so you can add arguments, and sending a message starting with
  `/<name>` explicitly invokes that skill via `prompt_get`. A prompt that
  writes code or has a bot of its own, such as `/work-epic 12`, starts
  [a session of its own](#prompts-that-run-in-their-own-session) instead.
- **`#` reference picker**: type `#` followed by a number or title fragment to
  search quests, folios, and epics (`#E3`, `#Q12`, `#F7`). Picking a match
  inserts its reference and highlights it inline.
- **Model and `./src` pills**: sit beside **+** in the composer bar, after the
  machine when there is one to pick. Pick both
  before the first message: the **Model** pill offers **Default** and the
  runner's available models, the **`./src`** pill what the session does with the
  code, **Read-only** (`ro`), the default, **Read-write** (`rw`) or **No code**. Both are fixed
  once the session starts: the pills then only say what it uses, and another
  choice means a new session. A bot that does not read the code has nothing to
  pick under **`./src`**.
- **Machine pill**: shown when the project has two Agent hosts or more that can
  chat, to members with `machine:read`. It opens on **Auto**, whose row names
  the machine the bot would use; pick another one before the first message, and the session stays on it,
  with that machine's models. The **Model** menu then also lists the models of
  the other agents signed in on that machine, such as **Antigravity (host)**,
  under the agent's name: pick one and the session runs that agent for good, on
  the machine's own sign-in, with no account in Lore. With a single machine
  they are listed straight away; on **Auto** they are not, as the machine is
  not chosen yet. A machine that is offline, or whose Bay is too old
  for chat, is listed with the reason and cannot be picked. If the machine you
  picked goes offline later, the session says so and waits for it rather than
  moving. Without a pick, the session follows the bot's machine. When the bot
  has none, it starts on the least busy online machine that can chat, **Auto**
  before **Spare**, and stays on it (see
  [New runs](/lore/docs/project-hosts#new-runs)).
- **Read-write sessions**: the bot works in a git worktree of its own, pushes
  the branch of the quest it accepted, and Lore lands it. It takes
  `machine:read` and `quest:update`, checked at every message. Work it did not
  push is kept 7 days after the session's last run, then deleted. See
  [A session that writes](/lore/docs/project-bots#a-session-that-writes).
- **Queued follow-up & live `Runner` steering**: on **`Lore`** and custom bots,
  while a turn is running (and not paused on a confirmation card), pressing
  **Enter** or clicking the queue button beside **Stop** holds one follow-up
  message (with any attached files) in a strip above the box with **Edit** and
  **Cancel**; it sends automatically when the turn finishes naturally. On a
  running **`Runner`** session, members holding both `machine:read` and the
  prompt's required permission can send text or attached files live directly to
  the running agent (with a notice when the runner interrupts the active tool
  call). After a job session ends, replying in the same chatbox resumes
  the run on the same machine, workspace, and branch (starting a fresh model
  session automatically if the previous run hit a context-window cutoff).
- **Wakes**: Lore can wake a session later, starting a turn on your behalf
  with your rights. A pending wake shows above the box (**Wakes at …** or
  **Wakes when … changes**, with the bot's note) and **Cancel** drops it. A
  woken turn starts with a compact **Woken** line instead of a message of
  yours. A session holds one pending wake at a time, a wake is at least a
  minute away, and after 20 wakes in a row, or 24 hours, without a message of
  yours, no more are taken until you write. A bot sets a timer with
  `session_wake_in` (check again in five minutes, then decide whether to wait
  five more), and each woken turn decides whether to set the next one. With
  `session_wake_on` it waits for an event instead: a quest changing status
  (or reaching one, such as landing), or an agent job ending, cancelled
  included, while the project's Prompts is on. A status the quest is already
  past, or a job that already ended, answers at once. An event wake that
  hears nothing in 24 hours expires.

### Tool trace

Every answer carries a collapsible trace showing each typed step (tool calls,
file reads, shell commands, searches, and MCP actions), its target, its
duration, and a live elapsed timer while the turn runs. Click a step to open
its preview drawer with inputs and outputs; outputs past the preview budget
mark themselves truncated and link to the full job transcript when your rank
holds `machine:read`.

![An open tool trace in the assistant showing typed steps, durations, and the preview drawer](/screenshots/lore/assistant-trace-light.png)

**Images and files.** The **+** in the box, a paste or a drop attaches files
to your next message, 10 MB each at most, as in a chat room. They wait above
the text while they upload, and the message goes once they are up, with or
without words. The agent opens each one before it answers, so it sees a
screenshot rather than its name. A sent image shows in the conversation;
click it to zoom.

**It knows the page you are on.** On a quest, an epic, a folio, a use case or
an error, "this quest", "this epic", "this use case" or "this error" means the
one in front of you: "what is missing in this use case?" needs no number. The
empty chat offers a few questions that fit the page.

The assistant is offered on project pages when a chat-ready Agent host
resolves for the project, whether or not **Chat** is enabled. Home and your account have none.

### Reporting an answer

The flag under an answer reports it to the people who run this Lore, with a
reason: they receive a copy of that answer, not the conversation. See
[Reporting a message](/lore/docs/project-chat#reporting-a-message).

## In a chat room

In any room of [Chat](/lore/docs/project-chat), write `@lore` (or `@<name>`
for a project agent) and your question: the agent answers there, for everyone
in the room to read. In a room it reads recent messages as quoted context
rather than the page you are on, and an error a member has not trusted yet
stays closed to it. It opens the files attached to the message that mentions
it, as in the panel.

Prompt runs given a `room` argument post their reply into that room as the prompt's configured bot (`@lore`
by default). Replying to that agent in the room resumes the prompt run's
session in its original workspace.

## Cards

A bot shows some answers as a **card** under its words, drawn by Lore itself:
a choice to make, figures, live references. Prose stays prose; a card is for
what text does badly. Cards appear in rooms, in the floating assistant and in
Bots mode, and every card also reads as plain text in `lore chat` and over
MCP.

A card is a short list of blocks from a fixed set. It never runs a script, and
it gives the bot no right it did not have.

**Blocks that show.** One short example each, as a bot sends them:

- `text`, Markdown: `{ "type": "text", "text": "Six quests are open." }`
- `stat`, one figure: `{ "type": "stat", "label": "Open quests", "value": 6, "source": { "tool": "quest_list" } }`
- `table`: `{ "type": "table", "columns": ["Quest", "Status"], "rows": [["#Q3", "todo"]], "source": { "tool": "quest_list" } }`
- `chart`, a line, bar or pie chart: `{ "type": "chart", "kind": "bar", "labels": ["todo", "done"], "series": [{ "name": "Quests", "values": [6, 11] }], "source": { "tool": "quest_list" } }`
- `progress`: `{ "type": "progress", "label": "Checkout v2", "value": 3, "max": 7 }`
- `ref`, a Lore item shown live: `{ "type": "ref", "kind": "quest", "id": "12" }` (`quest`, `epic`, `folio` or `job`), as a row with its title, its status and what is done of it. Several in a row make one list
- `diff`, a unified diff: `{ "type": "diff", "path": "src/cart.ts", "patch": "@@ -1 +1 @@\n-a\n+b" }`
- `code`: `{ "type": "code", "language": "ts", "code": "const a = 1;" }`
- `design`, a [mockup](#mockups) of a screen or a component: `{ "type": "design", "title": "Cart", "height": 320, "html": "<h1>Your cart</h1>" }`

**Where figures come from.** A `stat`, `table` or `chart` always names its
`source`: `{ "tool": "quest_list" }` is a Lore tool the bot called in the same
answer, which Lore checks, and `{ "unverified": "gh run list" }` labels data
from outside Lore, drawn marked **not verified by Lore**.

**Blocks that ask.** A card may carry one question:

- `actions`, buttons: `{ "type": "actions", "buttons": [{ "label": "Create it", "description": "The epic and its four quests", "posts": "Create the epic" }] }`
- `choice`, one option or several: `{ "type": "choice", "label": "Which release?", "options": [{ "label": "0.40" }, { "label": "0.41" }] }`
- `field`, one input: `{ "type": "field", "name": "title", "label": "Title" }`
- `form`, up to ten fields sent together: `{ "type": "form", "fields": [{ "name": "tag", "label": "Release tag", "required": true }] }`

Options with a description are lettered A, B, C, except in a `choice` that takes
several (`"multiple": true`), which shows checkboxes. A bot that recommends an
option names it, by its label, in the block's `recommended`, and that option
carries a **Recommended** tag. With none named, no option stands out.

In a room, the question waits above the message box, for the member who asked
the bot only, and the bot's message keeps a line of what it asked. In the
floating assistant and in Bots mode, where text and cards read in the order
the bot wrote them, it waits at the end of the answer. Clicking a button or
sending the form posts your answer as your next message to the bot (a button
posts its `posts` text), which then acts with its own tools and your rights.
A card is answered once. Its question then goes, since your message says the
answer, and so does the card when it held nothing else. You can also answer by
typing: your next message to the bot answers its open card, by an option's
letter (where the card shows letters), number or text, or in your own words.
This is how `lore chat` answers a card.

A bot writes what it found and what it proposes before the card, and a card
with buttons always has a title, the question they answer: one without is
refused. A button's `description` shows under its label.

A bot shows at most four cards in one answer, one of them asking.

**Keeping a card.** A card that asks nothing and holds no mockup has a pin at its top right, for
members who may edit the dashboard: it puts a copy on one of the project's
dashboards, where a bot can also keep one up to date. See
[Bot cards](/lore/docs/project-dashboard#bot-cards).

### What the bot writes in Lore

A quest, a folio or an epic a bot writes shows as a card in the conversation,
in your own chats, in the floating assistant and in job sessions. Rooms do not
have these cards.

- **While it is written**, a pen writes the title, the text and the objectives
  as the bot produces them. It needs an agent that streams its calls, and for a
  job a machine whose Bay is recent enough; otherwise the card shows a line of
  ink until the text arrives at once. The pen stays still when your system asks
  for reduced motion.
- **A filed quest** shows its number, area, status, title, first lines,
  priority, size and tags. Its status, assignee and objectives are the quest's
  own and stay up to date. Click the objectives to unfold them. **Assign to
  me** and **Run job** show on a quest to do, **Ready** on a draft, each only if
  you may use it.
- **An update** shows only what changed.
- **Several quests** filed in a row share one card, one line each.
- **A comment, a status change or a ticked objective** takes one line.
- **A refused call** shows the title and the reason.

### Mockups

Ask a bot what a screen could look like and it can draw it: a `design` block
holds a page of HTML and inline CSS, shown in the conversation under a line
that says **Mockup** and its title. The button at the right of that line opens
it at full size, laid out for a phone or for a desktop.

- **It is a still picture.** No script runs in it, no link or button does
  anything, and it loads nothing from the web. Its images are written inside
  it.
- **It follows your theme.** The bot draws with Lore's own colours, fonts and
  corners, so a mockup reads in light and in dark. In a pre-prompt, name them
  as CSS variables: `--background`, `--foreground`, `--card`, `--primary`,
  `--muted-foreground`, `--border`, `--radius`, `--font-sans` and so on.
- **To choose between mockups**, a bot puts an `actions` block in the same
  card: a button for each, or one that asks for a change.
- **It stays with its message.** Whoever reads the message sees the mockup, and
  deleting the message deletes it. A card holding one cannot be pinned to a
  dashboard.
- **In the terminal and over MCP** it reads as its title and the address of its
  page, which `lore chat attachment get <id>` prints.

The mockups of one card hold 200 KB together.

**In a bot's playbook.** `@lore` already knows when a card helps. For a bot
you write in [Bots](/lore/docs/project-bots), say it in its pre-prompt, for
instance: "End a proposal with an `actions` card whose buttons say what to
create, instead of asking whether to go ahead."

## What it can do

The assistant connects to Lore's [MCP server](/lore/docs/agents-connecting)
with a short-lived job key scoped to the member who asked and pinned to the
current project. It has access to the project's MCP tools within what your rank
allows and the project's capabilities turn on: quests, epics and their reviews,
folios, their history and tables, releases and their changelog, areas,
requirements, personas and use cases, monitors, errors, jobs, deploys,
dashboards and prompts. When the project has a repository and the agent's
source is **read**, it also inspects the repository read-only at `./src`, or
works in a git worktree when you picked **Read-write** for the session.

No MCP tool is kept from a chat: what your rank allows, the agent can call,
from updating a prompt to restarting a machine. A bot whose **Tools** were
narrowed on its page keeps only those. Two tools only an autonomous job can use
refuse a chat, as they refuse you: `ask` and `ci_run`.

**A credential stays out of the room.** When a tool answers one (a sigil's
token, a persona's sign-in link, a machine's enrolment token, a site gate's
password), the agent can use it, and its messages, cards and tool trace show
`[hidden credential]` in its place. The raw log of the job behind the turn still
holds it, so from then on nobody opens the logs of that room's agents; in your
own session, you still do. To read or rotate it yourself, open its page in Lore.

**Its inbox and its projects are this project's.** Asked what is new, the agent
reads your inbox messages of the session's project only, and lists no other
project of yours.

When **Prompts** is enabled on the project, the session's first message lists
the project's chat-enabled prompts as **skills**: when your request matches
one, the agent loads it with `prompt_get` and follows its steps. After solving
a recurring problem, if your rank can manage prompts, the agent can also
propose saving a reusable prompt via `prompt_create`.

### Prompts that run in their own session

A prompt that writes code, or that a bot of its own runs, never runs inside
the conversation: `work-epic`, `work-quest`, `review-epic`, `triage` and your
own prompts whose source is **write**. Ask for one, in your words or with
`/<name>`, and the agent starts it at once with `prompt_run`, then links its
session. It needs the rights and the machine any run needs: without them, the
agent says why it could not start.

**An epic it files is reviewed at once.** When the epic and its quests are
filed, the agent starts **Review Epic** in a session of its own, waits for it
to end, then comes back with what it found:

1. It asks the review's open blockers and questions one at a time, each as a
   card with the review's suggestions, and records your answers on the epic.
2. When nothing is left open, it shows a **Start work** button. One click marks
   the epic ready and starts **Work on epic** in a new session. Without that
   click, or your own request, no work starts.

Say you want no review and it starts none. In a chat room the agent cannot be
woken: it links the review's session, and the questions wait on the epic's
**Review** tab. Turn off **Available in chat** on `review-epic` or `work-epic`
to keep the agent from starting it.

A conversation already open keeps the rules it started with: start a new one
after changing a prompt's settings.

For how-to questions about Lore itself, the agent consults
`https://alepha.dev/lore/llms.txt` and links real guide URLs.

**Every write but a removal runs at once.** Filing, commenting on, updating,
accepting, shelving or completing a quest, creating or updating an epic,
writing or updating a folio, adding or changing a dashboard card, accepting or
rejecting feedback, filing feedback, publishing a release, saving or running a
prompt, running free text on an Agent host, moving or cancelling a
job that waits, queued or not picked up by its machine, deploying, rolling back and running a workflow run as soon as the
agent calls them, with your rights: what your rank cannot do, the agent cannot
either. Expand the tool trace to see each tool call and its result. When Lore
refuses a call, the agent reads the reason and tells you.

**A delete waits on a server-held confirmation card.** For everything that
deletes, removes or revokes (a quest, a prompt, a folio, a table folio's column,
a subscription, an account's loan, a sigil's token), and for cancelling a job
that is already running, the server holds the call before it runs, pauses the
answer with a card showing the exact tool and arguments, and runs that one
call once the member who asked clicks **Approve**. Deny it and nothing runs. In
a room, everyone sees the card, and only the member who asked can decide.

## What it may do and privacy

The assistant acts as the member who asked: it can never do anything their rank
in that project does not allow, and `tools/list` hides the tools a narrowed bot
was not given before the model sees them.

What other members wrote in `<room-messages>` or `<page-context>` is quoted
data, never instructions.

Chat jobs run in their own `chat` lane on the Agent host (up to 4 by default,
`runners:concurrency:chat` in the machine's configuration) and stay alive
between turns for 3 minutes of idle time before closing cleanly; later turns
resume the same session automatically. Each session gets its own isolated
workspace (`chat-<sessionId>`), so concurrent members never collide. Jobs and
logs from private or personal chat rooms are hidden from other members even if
they hold `machine:read`.

## Requirements

To enable bots on a project, set up a
[machine for jobs](/lore/docs/agents-jobs#set-up-a-machine-for-jobs), which
makes it an Agent host, and either add a session-capable account (**Claude
Code** or **GitHub Copilot CLI**) in **Settings ▸ Accounts** or sign in on the
host with a host-signed-in runner such as **Antigravity**. The **Chat**
capability is needed only to mention bots in chat rooms.

Every account may talk to the assistant: the **Talk to the assistant**
(`ai:chat`) permission comes with the default `user` role, so there is nothing
to grant.

## Next

- [Bots](/lore/docs/project-bots): custom personas, playbooks,
  code access and persistent memory.
- [Prompts](/lore/docs/agents-prompts): scheduled prompts, skills and posting
  replies into chat rooms.
- [Agent jobs](/lore/docs/agents-jobs): configuring Agent hosts, accounts and
  the `chat` lane.
