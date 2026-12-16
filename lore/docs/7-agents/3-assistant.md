# Assistant

The assistant is a chat beside the page, inside a Lore project. Ask it what you
would otherwise click through: what is still open, what this epic lacks, what
is missing in this use case, how a feature works, or questions about the
project's codebase. It can also file a quest, write a folio, save a reusable
prompt, or start a prompt run when you ask it to.

Every chat conversation — in the assistant panel or in a chat room — runs on
the project's **Agent host** using a session-capable agent
account (**Claude Code** or **GitHub Copilot CLI**). There are no server-side
model API keys to configure on Lore itself. When a project has **Chat** off or
has no ready Agent host with a session-capable account, the assistant button is
hidden and `@lore` mentions explain what is needed.

## Opening it

Click the chat button, **Talk to Lore**, in a project's header. Lore opens in
a card over the page's bottom corner, and the page under it stays usable, so a
link in a reply opens the page beside the conversation. Drag the card by its
header to move it out of the way (a double click puts it back in its corner), or
expand it to full screen: the card grows to fill the screen, and shrinks back.
Closing it fades it out without stopping the agent: an answer on its way keeps
streaming, the button shows that the agent is still working, then that an
answer is waiting, and reopening shows the conversation where it was.

Each conversation in the assistant panel is stored as a private personal room
visible only to you (hidden from the project's room list and unread counts).
Reopen an earlier conversation from the history menu: it lists your
conversations in this project with whoever answers now, `@lore` or the project
agent you picked. Moving to another project closes the card.

The box sends with **Enter**; **Shift+Enter** starts a new line, and the
round button stops an answer while it runs. The microphone, where the
browser offers speech recognition, types what you say. Type `/` for the
commands: **`/clear`** starts a new conversation. The one you were in is not
deleted: it stays in the history menu. While an answer is on its way,
`/clear` is not offered: stop the answer first.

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

The assistant is offered on project pages when **Chat** is enabled and a
chat-ready Agent host resolves for the project. Home and your account have none.

## In a chat room

In any room of [Chat](/lore/docs/project-chat), write `@lore` (or `@<handle>`
for a project agent) and your question: the agent answers there, for everyone
in the room to read. In a room it reads recent messages as quoted context
rather than the page you are on, and an error a member has not trusted yet
stays closed to it. It opens the files attached to the message that mentions
it, as in the panel.

Prompt runs that take a `room` argument (such as the built-in **Daily brief**)
post their reply into that room as the prompt's configured chat agent (`@lore`
by default). Replying to that agent in the room resumes the prompt run's
session in its original workspace.

## What it can do

The assistant connects to Lore's [MCP server](/lore/docs/agents-connecting)
with a short-lived job key scoped to the member who asked and pinned to the
current project. It has access to the project's MCP tools within what your rank
allows and the project's capabilities turn on: quests, epics and their reviews,
folios, their history and tables, releases and their changelog, areas,
requirements, personas and use cases, monitors, errors, jobs, deploys,
dashboards and prompts. When the project has a repository and the agent's
source is **read**, it also inspects the repository read-only at `./src`.

Some MCP tools stay excluded from every chat session by server policy:

- what reaches into a machine, a job or a deployed copy's settings, a stack's
  logs, and editing personas, which redeploys the apps that show them;
- what mints, rotates or lists a credential: sigils, accounts, a persona's
  sign-in link;
- what spans projects or reads your own inbox, since an answer in a room is
  read by the room;
- other chat rooms, and changing how agents, notifications or capabilities run
  (`prompt_update`, `prompt_delete`, `prompt_duplicate`, `job_freeze` and
  `job_unfreeze` stay on Settings > Prompts);
- moving file bytes, connecting the project to GitHub, and trusting a pull
  request for agents.

When **Prompts** is enabled on the project, the session's first message lists
the project's chat-enabled prompts as **skills**: when your request matches
one, the agent loads it with `prompt_get` and follows its steps. After solving
a recurring problem, if your rank can manage prompts, the agent can also
propose saving a reusable prompt via `prompt_create`.

For how-to questions about Lore itself, the agent consults
`https://alepha.dev/lore/llms.txt` and links real guide URLs.

**Every write but a delete runs at once.** Filing, commenting on, updating,
accepting, shelving or completing a quest, creating or updating an epic,
writing or updating a folio, adding or changing a dashboard card, accepting or
rejecting feedback, filing feedback, publishing a release, saving or running a
prompt, deploying, rolling back and running a workflow run as soon as the agent
calls them, with your rights: what your rank cannot do, the agent cannot
either. Expand the tool trace to see each tool call and its result. When Lore
refuses a call, the agent reads the reason and tells you.

**A delete waits on a server-held confirmation card.** Deleting a quest, an
epic, a release or anything else for good, or removing a table folio's column,
cannot be undone, so the server holds the call before it runs, pauses the
answer with a card showing the exact tool and arguments, and runs that one
call once the member who asked clicks **Approve**. Deny it and nothing runs. In
a room, everyone sees the card, and only the member who asked can decide.

## What it may do and privacy

The assistant acts as the member who asked: it can never do anything their rank
in that project does not allow, and `tools/list` hides excluded or disallowed
tools before the model sees them.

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

To enable chat agents on a project:

1. Turn on the **Chat** capability in **Settings > General > Capabilities**.
2. Set up a
   [machine for jobs](/lore/docs/agents-jobs#set-up-a-machine-for-jobs), which
   makes it an Agent host, and add a session-capable account (**Claude Code** or
   **GitHub Copilot CLI**) in **Settings ▸ Machines ▸ Accounts**.

Every account may talk to the assistant: the **Talk to the assistant**
(`ai:chat`) permission comes with the default `user` role, so there is nothing
to grant.

## Next

- [Chat agents](/lore/docs/project-chat-agents): custom personas, playbooks,
  code access and persistent memory.
- [Prompts](/lore/docs/agents-prompts): scheduled prompts, skills and posting
  replies into chat rooms.
- [Agent jobs](/lore/docs/agents-jobs): configuring Agent hosts, accounts and
  the `chat` lane.
