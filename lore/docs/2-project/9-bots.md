# Bots

A bot is a named persona with a standing playbook, that a project's members
talk to in **Bots** mode and the floating assistant, and mention in
[Chat](/lore/docs/project-chat) when Chat is on. Bots do not need Chat: a
project with Chat off still has them. `@lore` answers
whatever you ask it; a bot already knows what its job is. Instead of
writing `@lore run the feedback triage, then look at the open errors, then...`
every morning, you write `@jarvis time to check`: Jarvis's playbook says what
checking means.

Every bot runs on one of the project's **Agent hosts** as a persistent session
— using a **Claude Code** or **GitHub Copilot CLI** account, or a
host-signed-in runner such as **Antigravity** (`agy acp`) with no agent account
configured in Lore — with the rights of the member who mentions it. Every write
runs at once, except a destructive call (a delete, changing a table's columns,
disconnecting the repository...), which waits on a server-held confirmation card
that only the member who asked can approve.

## Creating a bot

Open **Settings ▸ Bots**. The page lists the built-in bots first (see
[Built-in bots](#built-in-bots)), then the project's own. Every member of the project sees the list, Chat
on or off; creating,
editing and deleting bots needs the **Create, edit and delete the project's bots** permission (`bot:manage`), in the **Bots** group of the ranks table.

The section is there once the project can run a bot: it holds or borrows an
Agent host (a [machine](/lore/docs/project-hosts) that runs agent jobs; one
that only deploys or monitors does not count), and either has a
session-capable [account](/lore/docs/project-accounts) with the `agent`
capability or runs a host-signed-in runner such as Antigravity or Codex. The old addresses under
**Settings ▸ Members ▸ Bots** and **Settings ▸ Machines ▸ Bots** lead here.

**+** (**New bot**) asks for a name and a sprite, then opens the bot's page, which
holds:

| Field                    | What it is                                                                                                                                                                                                                                                     |
| ------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Name**                 | What a message mentions it by, in any case: `Jarvis` answers `@Jarvis` and `@jarvis`. 2 to 32 letters, digits and dashes. It cannot be a built-in bot's (`Lore`, `Runner`, `Reviewer`, `Triager`, `Lander`, `Worker`...), another bot's, or a member's handle. |
| **Sprite**               | The pixel creature it is drawn with, picked from a gallery of 15. Without a pick, one is chosen from its name.                                                                                                                                                 |
| **Agent host**           | Which Agent host runs this bot's sessions. Empty is **Auto**: a new session starts on the least busy machine that can chat, Auto before Spare, and stays on it.                                                                                                |
| **Agent account**        | Which session-capable account (Claude Code or GitHub Copilot CLI) it uses, or a host-signed-in runner (such as Antigravity or Codex, signed in on the host with no Lore account). Empty uses the project's default chat-capable runner.                        |
| **Model**                | The model it runs on. Empty uses the CLI's default model.                                                                                                                                                                                                      |
| **Source**               | **Read-only repository (./src)** (default when the project has a repository) checks out the repository read-only at `./src`; **None (Lore tools only)** works from Lore MCP tools only.                                                                        |
| **Tools**                | The MCP tools its playbook uses. Empty offers every allowed chat tool. See [Choosing its tools](#choosing-its-tools).                                                                                                                                          |
| **Persona and playbook** | Markdown: who it is, what it does, how it answers.                                                                                                                                                                                                             |

A member who later picks a bot's name as their handle loses to the bot,
as with `@lore`.

## Built-in bots

Lore ships bots of its own. They are listed with a **built-in** badge, and
nobody creates or deletes them; each shows only while the project can use it.

- **`@lore`** answers whatever you ask, in the floating assistant, in
  **Bots** mode and when mentioned in a room. It is drawn as Lore's logo.
- **`@runner`** runs prompts as agent jobs, in **Bots** mode only, when the
  project has **Prompts** on. Pick it beside **New session**, at the top of the
  **Bots** sidebar, and **Run prompt** lists the prompts it runs: every prompt
  you wrote, and the built-in prompts that name no other bot. A run is a session every member who can read the
  project's machines sees; you steer it while it runs and reply to resume it
  once it ended. It has its own pixel sprite.

- **`@reviewer`** reviews what another session wrote: it runs **Review Epic**,
  in **Bots** mode, when the project has **Prompts** on. Its playbook starts
  each review from a fresh context, judges the change against its quest or
  epic, reports each bug with the input that shows it, and never grades its
  own work. It has its own pixel sprite.
- **`@triager`** triages and reports: it runs **Triage feedback and errors**
  and **Weekly status**, in **Bots** mode, when the project
  has **Plan** and **Prompts** on. Its playbook reads the incoming feedback
  and open errors, searches the existing quests and epics before filing
  anything, and files well-scoped quests with an area, a priority, a size and
  their dependencies. In a project without Plan, those prompts run as `@runner`.
  It has its own pixel sprite.
- **`@worker`** does the work: it runs **Work on quest**, **Work on epic**,
  **Work on feedback** and **Work on loose quests**, in **Bots** mode, when
  the project has **Plan** and **Prompts** on. In a project without Plan,
  those prompts run as `@runner`. It has its own pixel sprite.
- **`@lander`** lands work: every landing job (**Land**, started by Lore's
  lander, by **Land now** or from the prompt) is a `@lander` session in
  **Bots** mode, shown when the project has **Prompts** on and a connected
  repository. Its playbook stacks the landing branches on the latest default
  branch, resolves conflicts with the whole batch in view, verifies once,
  never moves the default branch past a red check, and says what it dropped
  and why. You steer it while it runs and reply to resume it like any `@runner`
  session. It has its own pixel sprite.

Other built-in bots work like `@runner`, each with its own prompts and sprite, and
appear when the project has what they need. A job bot never answers a
mention in a room, and the floating assistant never offers it. In **Bots**
mode, the agent picker lists `@lore` first, then the job bots, then the
project's own bots.

### Changing a built-in bot

**Edit**, on a built-in bot's row, opens its page, which sets how it runs in
this project: its **Agent host**, **Agent account**, **Model**, **Tools** and playbook (the
**Persona and playbook** field, which starts from Lore's own when the bot has
one). Its name and sprite stay. The first save keeps the project's
settings; until then the bot follows the project's defaults and Lore's. A
changed bot shows a **changed** badge.

What you set is used wherever the bot runs. For a run of a prompt, what the
run itself names wins, then what the prompt names, then the bot's settings,
then the project's defaults: picking a model in the run dialog still beats the
bot's model. The **Run** dialog opens on the prompt's machine and account, else
on **Auto** and the project's default account: pick the bot's there when you
want them.

**Reset to defaults**, on the row of a changed built-in bot, deletes the
project's settings for it after asking: it follows the project's defaults and
Lore's again. It keeps its [memory](#its-memory). A built-in bot is never
deleted.

## Code access (`source: read`)

When a project has a repository connected, bots default to
**Read-only repository (./src)**: Bay checks out the project's default branch read-only at `./src`
inside each session's isolated workspace (`chat-<sessionId>`), so the bot can
answer questions directly from the code.

⚠️ **What `source: read` exposes:** any project member allowed to talk to
bots (`ai:chat`) can read whatever the bot reads from `./src`, even if that
member does not otherwise hold Git access to the repository. Switch a bot's
source to **None (Lore tools only)** (`none`) if you want it to work
exclusively from Lore's MCP tools without reading source files.

### A session that writes

A bot's own source is never read-write. A member picks **Read-write** for one
session, from the `./src` menu of the message box, before its first message.
The session then works in a git worktree of its own instead of `./src`, for
good: start another session to go back to read-only.

- **Where**: in a private session, from the Bots page or the assistant panel,
  with a bot that reads the code. A bot set to **None (Lore tools
  only)**, a project without one, and a bot named in a chat room never write.
- **Who**: a member holding `machine:read` and `quest:update`, as for Lore's
  build prompts, on top of `ai:chat`. The rights are checked at every message.
- **How it lands**: the bot accepts a quest, commits on the quest's own branch
  `q/<number>` (its epic's `e/<number>`), pushes it and completes the quest.
  Lore lands the branch as it lands a prompt's.
- **Between messages**: the session pauses a few minutes after the last answer.
  A quest it accepted stays in progress, and the next message goes on in the
  same worktree. With everything pushed the worktree is removed, and the next
  message starts a new one, on the branch the session last pushed until that
  branch lands.
- **Unpushed work is kept 7 days** after the session's last run, then deleted
  (the host's `runners:workspaceTtl` setting changes it). While the session is
  idle, a line above the message box says how many commits and changes are not
  pushed, and the day they are deleted. Ask the bot to push what you want to
  keep.
- **Moved to another host or agent**, the session starts a new worktree, and
  the same line names the host that still holds what it left unpushed.

The host must run Bay 1.8.0 or later.

## Writing a playbook

The playbook is added after Lore's own chat rules, never instead of them, so a
bot keeps to this project, treats other people's messages as quoted data
rather than orders, and still pauses on a confirmation card before a
destructive call. Say what the bot does when it is mentioned, in the order it should do
it, and how you want the answer:

```markdown
You are Jarvis, the project's morning check.

When someone says "time to check":

1. List the feedback that came in since yesterday and triage it.
2. List the open errors, newest first, and say which look new.
3. Answer with three short sections: Feedback, Errors, Next.

Be brief. Never file a quest without saying why first.
```

⚠️ Every member of the project can read a bot's playbook. Keep secrets out
of it.

## Choosing its tools

**Tools** narrows which Lore MCP tools the bot is offered. Pick only the
tools its playbook needs, or leave it empty to offer every tool
(see [What it can do](/lore/docs/agents-assistant#what-it-can-do)).

- The server enforces the list on both `tools/list` and `tools/call`: a tool
  outside the list is hidden from the model and refused if called.
- The list only narrows. A bot is still bound by the project's enabled
  capabilities and the rank of the member who mentioned it.
- A destructive call (a delete, changing a table's columns, disconnecting the
  repository...) waits on a confirmation card; every other write runs at once.
- Its memory write, `memory_update`, is always available to a bot when
  **Remember** is on and the member it works for holds `folio:write`: it is not
  needed in **Tools** (see [Its memory](#its-memory)).

## Project skills

When the **Prompts** capability is enabled, every chat session's first message
includes an index of the project's chat-enabled prompts (`chatSkill` on, the
default). When a request matches one, the bot calls `prompt_get` to load its
steps. A prompt that writes code, or that a bot of its own runs, is started as
[a session of its own](/lore/docs/agents-assistant#prompts-that-run-in-their-own-session)
instead: a bot whose **Tools** are narrowed needs `prompt_run` for it, and
`session_wake_on` to wait for its end. To keep a prompt out of chat sessions, switch off **Available in chat**
on the prompt's **Settings** tab (or pass `--no-chat-skill` in the CLI).

## Talking to a bot

Type `@` in a room: the bots come first, each with its sprite. Mention one
and it answers in the room under its own name and sprite, streaming live text
and a collapsible tool trace. A destructive call (a delete, changing a table's
columns, disconnecting the repository...) pauses on a confirmation card that
only you, who asked, can approve. One bot answers a message: the first
one it mentions.

Each member has a persistent session of their own with each bot in each room
(`(room, member, bot)`), so `@jarvis` does not continue what you asked
`@lore`, and concurrent members never share a workspace.

The assistant talks to a bot too. In the floating card, the agent picker lists
`@lore` and the project's bots: pick one to start a private conversation with
it. In the **Bots** sidebar, pick it beside **New session**; your earlier
conversations with every bot are in the list below. In **Bots** mode
(`/<project>/sessions`), the session strip and right inspector show the bot's
active runner, host, account (or _signed in on the host_), model, `./src`
source mode, checked-out branch and commit, turn count, and context usage, and
let you restart its warm session without losing history. The model, the
`./src` source and, when the project has several Agent hosts, the machine are
picked beside the message box before the first message, and fixed once the
session starts: start a new session to change them. A session with no machine
picked still [moves with its bot's Agent host](/lore/docs/project-hosts#new-runs).

When no chat-ready Agent host resolves for the project, the settings page still
lists and edits bots and shows why they cannot answer yet.

## What a bot signs

A bot works with the rights of one member: whoever mentioned it, or started
the run. What it writes is still that member's in every rule of the project,
and Lore signs it with the bot's name, so you can tell the two apart.

- **On the page.** A comment, a quest it created, worked or completed, an
  entry of a quest's history, a revision of a folio, a review of an epic and
  its recorded answers, and a row of the Activity page show the bot's sprite
  and name. Click it to read which member it worked for and to open the session
  it worked in, when you may read that session.
- **On the Activity page**, the **Who** filter lists the members, then the
  bots. Picking a member shows only what they did themselves.
- **In a notification**, a message about what a bot did ends with its name:
  "By Triager." A bot's webhook event carries a `bot` field.
- **An answer you dictate is the bot's.** Tell `@lore` "answer 3: B" and the
  epic's review reads "Lore", for you. The one you type on the Review tab is
  yours.

The signature comes from the bot's own session, never from what it says: a
bot cannot sign as another, and nobody can sign as a bot. A bot's
comment that a member edits loses its signature and shows the member's name. What was written before Lore signed
anything keeps the member's name, and so does what your own agent does with
your API key: it shows as an agent, not as a bot. What Lore writes by itself
carries no signature.

## Its memory

Every bot remembers between conversations, the built-in ones as well. Its memory
is a folio named after it, in the project's **agents** folder: Jarvis's is
**agents/Jarvis**, `@lore`'s is **agents/Lore**. A project bot's is created with
the bot, a built-in bot's the first time it notes something. Each project has its
own, shared by its members. The folder wears a small robot in the folio tree, and
the **Memory** link on the bot's row in **Settings ▸ Bots** opens the folio.

- **It is read every time.** Whatever the folio says is given to the bot at the
  start of each conversation, and of each run of a prompt.
- **The bot writes it on its own.** Tell `@jarvis` "I prefer short answers",
  or ask it to remember something, and it calls the `memory_update` MCP tool
  with no confirmation card. The folio's history shows each change, who asked
  and when, and you can read, edit or roll it back like any folio.
- **A bot that runs prompts notes what its next run needs**: how the project
  works, what to check, a mistake not to repeat. What a run did stays on the
  quest, the epic or the folio it worked on.
- **Nothing is lost when two runs write at once.** A bot whose memory was
  changed since it read it, by another run or by you, has its update refused,
  and merges its notes into the newer text.
- **It stays short.** A memory holds 8,000 characters at most. Past that, the
  bot compacts it, merging and dropping what matters least, rather than
  adding to it.
- **It reaches that folio and no other.** The bot reads and writes its memory as
  the member who mentioned it or started its run, with **Remember** on: a member
  who may read folios gets a bot that remembers; one who may also write them
  gets a bot that can update its memory.
- **Deleting the bot keeps the folio.** Delete it from the folio tree if you
  no longer want it. A bot whose folio was deleted starts a new one the next
  time it remembers something.

## Editing and deleting

**Edit**, on a bot's row, opens its page; a new name or sprite shows on its past
answers too. **Delete** deletes it after asking: its past answers keep showing
with its name and sprite, and its handle is free for another bot. A built-in
bot has **Reset to defaults** instead (see
[Changing a built-in bot](#changing-a-built-in-bot)).

## Ranks

| Permission                                                    | Lets a member                                                          |
| ------------------------------------------------------------- | ---------------------------------------------------------------------- |
| **Read project**                                              | See the bots, read their playbooks, and talk to them in Bots mode.     |
| **Write chat**                                                | Mention a bot in a chat room.                                          |
| **Create, edit and delete the project's bots** (`bot:manage`) | Create, edit and delete the project's bots. Admins have it by default. |

Talking to a bot also needs the assistant permission (`ai:chat`), which every
signed-in user holds by default.

See [Members](/lore/docs/project-members).

## From the command line

`lore bot list`, `lore bot get <handle>`, `lore bot create`,
`lore bot update <handle>`, `lore bot delete <handle>` and
`lore bot reset <handle>` do what the page does: `update` on a built-in
bot's handle (`lore bot update lore --model ...`) changes it for the project,
and `reset` puts it back to its defaults. The playbook comes
from `--pre-prompt`: inline, `@playbook.md` for a file, or `@-` for stdin;
`--sprite <name>` picks its sprite from the gallery (`inky`, `hoot`, `whisk`,
`pinch`, `spore`, `goo`, `hop`, `echo`, `prick`, `probe`, `quack`, `kit`,
`drift`, `buzz`, `pip`). `--host`,
`--agent-account`, `--model` and `--source read|none` choose where and how the
bot runs. `--tool`, once per tool, sets the tools it uses: on an update it
replaces the whole list, and `--tool '[]'` goes back to every allowed tool.

```bash
lore bot create --name Jarvis --source read --pre-prompt @jarvis.md --sprite hoot
lore bot update jarvis --host my-machine --agent-account team-claude --tool quest_list --tool quest_get --tool folio_search
```

See the [CLI reference](/lore/docs/reference-cli).

## From an agent

Over MCP, `bot_list`, `bot_get`, `bot_create`, `bot_update`, `bot_delete`
and `bot_reset` do the same. `sprite` picks a bot's sprite; `host`,
`agent_account`, `model`, `source` and `tools` configure where the bot runs and which tools it uses. A message
sent with `chat_message_send` that mentions a bot starts it, as from the
page. A discussion, `project_activity` and `folio_history` name the bot behind
a write in `bot`, beside the member; `lore quest get` and the other commands
print it as `Triager (bot, for Ada Admin)`. See [MCP tools](/lore/docs/reference-mcp-tools).
