# Chat agents

A chat agent is a named persona that a project's members mention in
[Chat](/lore/docs/project-chat), with a standing playbook. `@lore` answers
whatever you ask it; an agent already knows what its job is. Instead of
writing `@lore run the feedback triage, then look at the open errors, then...`
every morning, you write `@jarvis time to check`: Jarvis's playbook says what
checking means.

Every agent runs on the same engine as `@lore`, with the rights of the
member who mentions it, on the project's AI budget for agents when it has one
and on that member's own otherwise (see [The AI budget](#the-ai-budget)), and
writes as `@lore` does: what you ask for at once, a delete or a step outside
the project after your approval. An agent changes what is asked and how it
answers, never what it may do.

## Creating an agent

Open **Settings ▸ Members ▸ Agents**. The page lists `@lore`, the
built-in agent, then the project's own. Everyone who reads chat sees the
list; creating, editing and deleting agents needs the
**Chat agents** permission.

**New agent** asks for:

| Field                    | What it is                                                                                                                                                 |
| ------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Handle**               | What a message mentions, `jarvis` for `@jarvis`: 2 to 32 lowercase letters, digits and dashes. It cannot be `lore`, another agent's, or a member's handle. |
| **Name**                 | How the room shows it: Jarvis.                                                                                                                             |
| **Avatar**               | An image of up to 2 MB. Without one, the agent's initials are drawn on a colour.                                                                           |
| **Model**                | The model it runs on. Empty uses your Lore's default model.                                                                                                |
| **Tools**                | The tools its playbook uses. Empty offers every tool. See [Choosing its tools](#choosing-its-tools).                                                       |
| **Persona and playbook** | Markdown: who it is, what it does, how it answers.                                                                                                         |

A member who later picks an agent's handle as their own loses to the agent,
as with `@lore`.

## Writing a playbook

The playbook is added after Lore's own instructions, never instead of them,
so an agent keeps to this project, reads other people's messages as context
rather than orders, and still asks before writing anything. Say what the
agent does when it is mentioned, in the order it should do it, and how you
want the answer:

```markdown
You are Jarvis, the project's morning check.

When someone says "time to check":

1. List the feedback that came in since yesterday and triage it.
2. List the open errors, newest first, and say which look new.
3. Answer with three short sections: Feedback, Errors, Next.

Be brief. Never file a quest without saying why first.
```

An agent reads in rounds: it runs one or several tools, looks at what came
back, and decides what to run next. One message gets it up to nine rounds,
then it answers from what it has read. Keep a playbook's steps under that:
a check that needs more is two messages, or two agents. Nine is what a model
that caches its instructions gets; on one that does not, an agent offered
every tool gets two, and [choosing its tools](#choosing-its-tools) gives it
the rest back.

⚠️ Every member who reads chat can read an agent's playbook. Keep secrets
out of it.

## Choosing its tools

Every step of a run sends the model the description of each tool the agent
may use: about forty of them on Workers AI, and every tool of Lore's MCP
server on Anthropic (see [the assistant](/lore/docs/agents-assistant#what-it-can-do)),
which is most of what a run costs. An agent
whose playbook lists quests and reads one needs two.

**Tools** is the list of tools the agent uses. Pick them, and each run sends
those descriptions alone: the first step costs a fraction of what it did, and
on a model that does not cache its instructions the agent gets its rounds
back, nine with a short list, instead of two. Leave it empty and the agent
is offered every tool, as `@lore` is.

- Name every tool the playbook needs, the ones it reaches for without saying
  so included: `search` to find something by its name, `quest_get` to read
  what `quest_list` found. An agent asked for something its tools cannot do
  says so; it does not get the tool.
- The list only narrows. An agent is still offered only what the member who
  mentions it may use: a tool of a capability the project has off, or one
  that member's rank does not allow, is left out for that run, whatever the
  list says.
- A write the agent declares runs as `@lore`'s does: at once, or on its
  card for a delete, a publish, a feedback or a prompt's run. A tool only
  Anthropic is offered is left out of a run on Workers AI.
- Its memory write, `memory_update`, is always there: it is not a tool to
  pick (see [Its memory](#its-memory)).

## Choosing a model

Leave **Model** empty to run on your Lore's default, or name a model your
provider serves: a cheap one for a routine check, a stronger one for a
reviewer. The model is free text and is only checked when the agent runs: a
name the provider refuses makes the agent's answer say so in the room.

The AI budget counts tokens whatever the model, so an agent on a stronger
model costs more than the budget shows.

## The AI budget

**AI budget for agents**, under the agent list, is what this project's agents
may spend: a number of tokens per window, the same window as every member's
own budget (24 hours by default). It shows what the agents spent over the
window, and when it is spent, when enough of it frees up.

A run draws on the project's budget while it has tokens left, and the member
who asked pays nothing for it. Once it is spent, a run falls back to that
member's own budget. When both are spent, the agent answers that it could not
run, naming each budget and when it frees up.

Leave the field empty for no project budget: every run is then the
member's. Setting it needs the **Chat agents** permission; every member who
reads chat sees what was spent.

## Talking to an agent

Type `@` in a room: the agents come first, each with its avatar. Mention one
and it answers in the room under its own name and avatar, with the trace of
the tools it runs and a line linking each thing it wrote. A delete, a
release's publish, a feedback, a prompt's run or a deploy waits on a card, which only
you, who asked, can approve. One agent answers a message: the first one it mentions.

Each member has a conversation of their own with each agent in each room, so
`@jarvis` does not continue what you asked `@lore`, and the other way round.

When the assistant is off for your Lore, no agent answers, `@lore` included:
the settings page still lists and edits them, and says so.

## Its memory

Each agent remembers between conversations. Its memory is a folio named after
it, in the project's **agents** folder, created with the agent: Jarvis's is
**agents/Jarvis**. The folder wears a small robot in the folio tree, and the
**Memory** link on the agent's row in **Settings ▸ Members ▸ Agents** opens the
folio.

- **It is read every time.** Whatever the folio says goes to the model with
  the agent's playbook, in every conversation, in every room.
- **The agent writes it on its own.** Tell `@jarvis` "I prefer short
  answers", or ask it to remember something, and it rewrites its memory with
  no card to approve. The folio's history shows each change, who asked and
  when, and you can read, edit or roll it back as any folio.
- **It stays short.** A memory holds 8,000 characters at most. Past that,
  the agent compacts it, merging and dropping what matters least, rather
  than adding to it.
- **It reaches that folio and no other.** The agent reads and writes its
  memory as the member who mentioned it, with Remember on: a member who may
  read folios here gets an agent that remembers, one who may also write them
  gets an agent that can change what it remembers.
- **Deleting the agent keeps the folio.** Delete it from the folio tree if
  you no longer want it. An agent whose folio was deleted starts a new one
  the next time it remembers something.

Only a project's own agents have a memory: `@lore` starts every conversation
from its own guide and what the room says.

## What an agent can read

An agent runs as the member who mentioned it, so it is offered only what that
member's rank reads in this project:

- **Plan and Remember**: quests, epics, releases, feedback, folios, the
  dashboards and search, and Lore's own guides.
- **How the apps run**, with the **Ship** capability on: uptime monitors, the
  errors inbox, Agent host jobs and their logs, deploys, and stacks. Monitors,
  deploys and stacks need **See the deployed copies**, errors **Read the crash
  inbox**, and jobs the permission to see the project's hosts.
- **Trusted errors, and only those.** Error text comes from the apps that
  report it, so an agent reads a server error, trusted on arrival, or a group
  a member trusted on the Errors page, and is told how many others wait.

It writes what you ask for: a quest, a comment, a folio, a dashboard card or a
feedback item, the ones that wait on your approval included (see
[What it can do](/lore/docs/agents-assistant#what-it-can-do)). It deploys,
rolls back or runs a workflow only behind a card, and never reaches into a
host or a credential.

## Editing and deleting

The pencil on an agent's row edits it; a new name or avatar shows on its past
answers too. The bin deletes it after asking: its past answers keep showing
with its name and avatar, and its handle is free for another agent.

## Ranks

| Permission      | Lets a member                                                                                     |
| --------------- | ------------------------------------------------------------------------------------------------- |
| **Read chat**   | See the agents and read their playbooks.                                                          |
| **Write chat**  | Mention an agent in a message.                                                                    |
| **Chat agents** | Create, edit and delete the project's agents, and set their AI budget. Admins have it by default. |

See [Members](/lore/docs/project-members).

## From the command line

`lore chat agent list`, `lore chat agent get <handle>`,
`lore chat agent create`, `lore chat agent update <handle>` and
`lore chat agent delete <handle>` do what the page does. The playbook comes
from `--pre-prompt`: inline, `@playbook.md` for a file, or `@-` for stdin;
`--avatar <image>` uploads an avatar and `--no-avatar` removes it. `--tool`,
once per tool, sets the tools it uses: on an update it replaces the whole
list, and `--tool '[]'` goes back to every tool.
`lore chat agent list --output json` names the tools an agent may declare.

```bash
lore chat agent create --handle jarvis --name Jarvis --pre-prompt @jarvis.md --avatar jarvis.png
lore chat agent update jarvis --tool quest_list --tool quest_get --tool search
```

See the [CLI reference](/lore/docs/reference-cli).

## From an agent

Over MCP, `chat_agent_list`, `chat_agent_get`, `chat_agent_create`,
`chat_agent_update` and `chat_agent_delete` do the same, the avatar aside,
which only the command line uploads. `tools` on a create or an update is the
list of tools the agent uses, and `chat_agent_list` answers the names it may
hold. A message sent with `chat_message_send`
that mentions an agent starts it, as from the page. See
[MCP tools](/lore/docs/reference-mcp-tools).
