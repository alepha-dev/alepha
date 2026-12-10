# Chat agents

A chat agent is a named persona that a project's members mention in
[Chat](/lore/docs/project-chat), with a standing playbook. `@lore` answers
whatever you ask it; an agent already knows what its job is. Instead of
writing `@lore run the feedback triage, then look at the open errors, then...`
every morning, you write `@jarvis time to check`: Jarvis's playbook says what
checking means.

Every agent runs on one of the project's **Agent hosts** as a persistent
**Claude Code** or **GitHub Copilot CLI** session, with the rights of the
member who mentions it. Non-destructive writes run at once; destructive writes,
release publishes, deploys, prompt creation and prompt runs wait on a
server-held confirmation card that only the member who asked can approve.

## Creating an agent

Open **Settings ▸ Members ▸ Agents**. The page lists `@lore`, the built-in
agent, then the project's own. Everyone who reads chat sees the list; creating,
editing and deleting agents needs the **Chat agents** permission.

**New agent** asks for:

| Field                    | What it is                                                                                                                                                  |
| ------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Handle**               | What a message mentions, `jarvis` for `@jarvis`: 2 to 32 lowercase letters, digits and dashes. It cannot be `lore`, another agent's, or a member's handle.  |
| **Name**                 | How the room shows it: Jarvis.                                                                                                                              |
| **Avatar**               | An image of up to 2 MB. Without one, the agent's initials are drawn on a colour.                                                                            |
| **Agent host**           | Which Agent host runs this agent's sessions. Empty uses the project's default Agent host.                                                                   |
| **Agent account**        | Which session-capable account (Claude Code or GitHub Copilot CLI) it uses. Empty uses the project's default chat-capable account.                           |
| **Model**                | The model it runs on. Empty uses the CLI's default model.                                                                                                   |
| **Source**               | **Read-only** (default when the project has a repository) checks out the repository read-only at `./src`; **No repository** works from Lore MCP tools only. |
| **Tools**                | The MCP tools its playbook uses. Empty offers every allowed chat tool. See [Choosing its tools](#choosing-its-tools).                                       |
| **Persona and playbook** | Markdown: who it is, what it does, how it answers.                                                                                                          |

A member who later picks an agent's handle as their own loses to the agent,
as with `@lore`.

## Code access (`source: read`)

When a project has a repository connected, chat agents default to **Source:
read-only**: Bay checks out the project's default branch read-only at `./src`
inside each session's isolated workspace (`chat-<sessionId>`), so the agent can
answer questions directly from the code.

⚠️ **What `source: read` exposes:** any project member allowed to talk to chat
agents (`ai:chat`) can read whatever the agent reads from `./src`, even if that
member does not otherwise hold Git access to the repository. Switch an agent's
source to **No repository** (`none`) if you want it to work exclusively from
Lore's MCP tools without reading source files.

## Writing a playbook

The playbook is added after Lore's own chat rules, never instead of them, so an
agent keeps to this project, treats other people's messages as quoted data
rather than orders, and still pauses on confirmation cards for sensitive
writes. Say what the agent does when it is mentioned, in the order it should do
it, and how you want the answer:

```markdown
You are Jarvis, the project's morning check.

When someone says "time to check":

1. List the feedback that came in since yesterday and triage it.
2. List the open errors, newest first, and say which look new.
3. Answer with three short sections: Feedback, Errors, Next.

Be brief. Never file a quest without saying why first.
```

⚠️ Every member who reads chat can read an agent's playbook. Keep secrets out
of it.

## Choosing its tools

**Tools** narrows which Lore MCP tools the agent is offered. Pick only the
tools its playbook needs, or leave it empty to offer every tool permitted in
chat (see [What it can do](/lore/docs/agents-assistant#what-it-can-do)).

- The server enforces the list on both `tools/list` and `tools/call`: a tool
  outside the list is hidden from the model and refused if called.
- The list only narrows. An agent is still bound by the project's enabled
  capabilities and the rank of the member who mentioned it.
- Destructive tools and carded writes (`release_publish`, `feedback_submit`,
  `prompt_create`, `prompt_run`, deploys, rollbacks, workflows) always wait on
  a confirmation card.
- Its memory write, `memory_update`, is always available to a project agent
  when **Remember** is on and the mentioner holds `folio:write`: it is not
  needed in **Tools** (see [Its memory](#its-memory)).

## Project skills

When the **Prompts** capability is enabled, every chat session's first message
includes an index of the project's chat-enabled prompts (`chatSkill` on, the
default). When a request matches one, the agent calls `prompt_get` to load its
steps. To keep a prompt out of chat sessions, switch off **Available in chat**
on the prompt's **Settings** tab (or pass `--no-chat-skill` in the CLI).

## Talking to an agent

Type `@` in a room: the agents come first, each with its avatar. Mention one
and it answers in the room under its own name and avatar, streaming live text
and a collapsible tool trace. A sensitive write pauses on a confirmation card
that only you, who asked, can approve. One agent answers a message: the first
one it mentions.

Each member has a persistent session of their own with each agent in each room
(`(room, member, agent)`), so `@jarvis` does not continue what you asked
`@lore`, and concurrent members never share a workspace.

The assistant panel talks to an agent too: the picker beside its title lists
`@lore` and the project's agents. Pick one to start or reopen a private
personal conversation with it.

You can also connect a [Telegram bot](/lore/docs/agents-telegram) in **Settings
▸ Members ▸ Agents** to talk to your project's agents away from Lore.

When no chat-ready Agent host resolves for the project, the settings page still
lists and edits agents and shows why they cannot answer yet.

## Its memory

Each project agent remembers between conversations. Its memory is a folio named
after it, in the project's **agents** folder, created with the agent: Jarvis's
is **agents/Jarvis**. The folder wears a small robot in the folio tree, and the
**Memory** link on the agent's row in **Settings ▸ Members ▸ Agents** opens the
folio.

- **It is read every time.** Whatever the folio says is included in the
  session's first-message preamble after the agent's playbook.
- **The agent writes it on its own.** Tell `@jarvis` "I prefer short answers",
  or ask it to remember something, and it calls the `memory_update` MCP tool
  with no confirmation card. The folio's history shows each change, who asked
  and when, and you can read, edit or roll it back like any folio.
- **It stays short.** A memory holds 8,000 characters at most. Past that, the
  agent compacts it, merging and dropping what matters least, rather than
  adding to it.
- **It reaches that folio and no other.** The agent reads and writes its memory
  as the member who mentioned it, with **Remember** on: a member who may read
  folios gets an agent that remembers; one who may also write them gets an
  agent that can update its memory.
- **Deleting the agent keeps the folio.** Delete it from the folio tree if you
  no longer want it. An agent whose folio was deleted starts a new one the next
  time it remembers something.

Only a project's own agents have a memory folio: `@lore` starts fresh from its
rules and the room context.

## Editing and deleting

The pencil on an agent's row edits it; a new name or avatar shows on its past
answers too. The bin deletes it after asking: its past answers keep showing
with its name and avatar, and its handle is free for another agent.

## Ranks

| Permission      | Lets a member                                                            |
| --------------- | ------------------------------------------------------------------------ |
| **Read chat**   | See the agents and read their playbooks.                                 |
| **Write chat**  | Mention an agent in a message.                                           |
| **Chat agents** | Create, edit and delete the project's agents. Admins have it by default. |
| **Manage chat** | Configure the project's Telegram bot and manage rooms.                   |

See [Members](/lore/docs/project-members).

## From the command line

`lore chat agent list`, `lore chat agent get <handle>`,
`lore chat agent create`, `lore chat agent update <handle>` and
`lore chat agent delete <handle>` do what the page does. The playbook comes
from `--pre-prompt`: inline, `@playbook.md` for a file, or `@-` for stdin;
`--avatar <image>` uploads an avatar and `--no-avatar` removes it. `--host`,
`--agent-account`, `--model` and `--source read|none` choose where and how the
agent runs. `--tool`, once per tool, sets the tools it uses: on an update it
replaces the whole list, and `--tool '[]'` goes back to every allowed tool.

```bash
lore chat agent create --handle jarvis --name Jarvis --source read --pre-prompt @jarvis.md --avatar jarvis.png
lore chat agent update jarvis --host my-host --agent-account team-claude --tool quest_list --tool quest_get --tool folio_search
```

See the [CLI reference](/lore/docs/reference-cli).

## From an agent

Over MCP, `chat_agent_list`, `chat_agent_get`, `chat_agent_create`,
`chat_agent_update` and `chat_agent_delete` do the same, the avatar aside,
which only the command line uploads. `host`, `agent_account`, `model`, `source`
and `tools` configure where the agent runs and which tools it uses. A message
sent with `chat_message_send` that mentions an agent starts it, as from the
page. See [MCP tools](/lore/docs/reference-mcp-tools).
