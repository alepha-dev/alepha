# Connecting an agent

Lore is built to be shared with AI agents. A coding agent that can reach your
project reads its folios before it starts, picks up a quest, ticks objectives
as it goes and leaves a note of what it did, in the same place your team
works.

There are three ways to connect something that is not a person in a browser.
Pick by what you are connecting:

| You are connecting                                | Use                                     |
| ------------------------------------------------- | --------------------------------------- |
| An AI agent on your machine (Claude Code, an IDE) | [MCP with OAuth](#an-ai-agent-over-mcp) |
| Yourself, in a terminal                           | [`lore login`](#the-lore-command)       |
| A CI job, or a client that cannot open a browser  | [An API key](#api-keys)                 |

## An AI agent, over MCP

Lore's MCP server lives at `/mcp` on the instance:

```text
https://lore.alepha.app/mcp
```

On your own instance, use your own address. Any client that supports remote
MCP servers needs nothing but this URL. With Claude Code, for example:

```bash
claude mcp add --transport http lore https://lore.alepha.app/mcp
```

The first time the agent calls Lore, your browser opens on a Lore page that
asks you to approve the connection. Approve, and the agent is connected **as
you**.

### What a connected agent can do

An agent can do what you can do **as a member of your projects**: read and
write quests, epics, folios and feedback, talk to the project's bots in its
chat rooms, look at apps, deploy where your rank allows it. Every call goes
through the same rank and capability checks as a click in the browser.

It cannot go further than that, even when you can:

- no instance administration, even if you are an administrator;
- no API keys: it cannot create or revoke one;
- no account settings.

A well-behaved agent starts with the `project_context` tool, which answers
what the project does, its areas, your quests in progress and its pinned
folios in one call. [MCP tools](/lore/docs/reference-mcp-tools) lists
everything an agent can call.

### A job you start shows as a live card

Some apps can draw a small page inside the conversation: they support **MCP
Apps**, as Claude Desktop does. When Lore is connected over MCP in one of
them, a [job](/lore/docs/agents-jobs) you start from the conversation shows as
a card. Ask for one in your own words:

> Review the plan of E12 with a job.

The card stays where the job was started and follows it to its end:

- its status, and why it waits when it does;
- how far it is: the steps done, or how long this prompt usually takes;
- the machine and the agent that run it;
- at the end, how long it took and the agent's reply, or why it failed.

**Stop** asks you to confirm, then stops the job. **Open in Lore** opens its
page, where you read the whole session and answer a question it asks.

When Lore continues the work in another job, after the agent ran out of room
for example, the card goes on with that one and is marked **Continued**.

The card is in English. The agent you talk to is not told when the job ends:
ask it to read the job if you want to go on from its reply. An app that draws
no card, such as a terminal, answers in words.

### Seeing and revoking connections

Open your account (the person icon at the top right, then **User Account**)
and go to **Connected apps**. Every connection you approved is listed there,
and can be revoked.

## The lore command

The `lore` command drives a project from a terminal. It needs Node.js.

```bash
npm i -g @alepha/lore
lore login
```

`lore login` prints an address and a code. Open the address in a browser where
you are signed in to Lore, enter the code and approve. The machine then stays
signed in: the login renews itself, and ends after 30 days without a command,
after 180 days at most, or when you revoke it under **Connected apps**.
`lore logout` forgets it.

A login made this way has the same limits as an agent's connection: the
projects you are a member of, nothing above them.

For your own instance, name it once: later commands use the last instance you
logged in to, and `LORE_URL` overrides it for one shell or a CI job.
`lore whoami` prints the instance and the account.

```bash
lore login https://lore.example.com
```

In a repository whose `package.json` has the project's name, commands already
know the project. For any other, tie the working copy to it once:

```bash
cd my-app
lore project link acme
lore quest list
```

`lore project link` writes `lore.json`, which every later command
finds by walking up from the current directory. It names the project by its
address, `{ "project": "https://lore.example.com/acme" }`, or by its slug
beside a `url`.
[The lore CLI](/lore/docs/reference-cli) lists every command.

## API keys

A CI job has nobody to approve a code, and some clients cannot open a browser.
For them, create an API key: open your account, go to **API keys** and choose
**+** (**New key**).

![The API keys section of the account dialog](/screenshots/lore/api-keys-light.png)

A key starts with `ak_` and is shown once, when you create it. Give it a name
that says where it runs (`github-actions`), an expiry, and the narrowest scope
that does the job.

The `lore` command reads the key from `LORE_API_KEY`:

```bash
export LORE_API_KEY=ak_...
lore quest list -p acme
```

On your own instance, set `LORE_URL` as well. The key goes only to the
instance `LORE_URL` names, or to lore.alepha.app when it is unset. It never
goes to an instance picked from `lore.json` or your last `lore login`:
there the command stops, exit code 3, and asks you to set `LORE_URL`.

```bash
export LORE_URL=https://lore.example.com
export LORE_API_KEY=ak_...
lore quest list -p acme
```

Any other client sends it as a bearer token, to the MCP server or to the API:

```http
Authorization: Bearer ak_...
```

⚠️ **A key with full access is you, entirely.** Unlike an OAuth connection or
a `lore login`, an API key is not limited to project work: it carries every
role your account has, administrator included, unless you gave it a narrower
scope when you created it. Prefer OAuth for an agent on your own machine, and
a scoped key with an expiry for CI. Revoke a key from the same **API keys**
list the moment it may have leaked.

## Giving the agent a good start

Connecting is the easy part. What makes an agent useful is what it finds:

- **Pin a folio with your conventions.** Pinned folios are handed to every
  agent with the project's context. See [Folios](/lore/docs/remember-folios).
- **Ask for a table when the agent keeps a list.** A comparison, an
  inventory or a set of dated goals belongs in a
  [table](/lore/docs/remember-tables): the agent adds and changes one row at a
  time instead of rewriting a Markdown table, and two writers on two rows never
  collide. Prose stays a text folio.
- **Describe your areas**, so a new quest lands in the right one. See
  [Quests](/lore/docs/plan-quests).
- **Use [agent prompts](/lore/docs/agents-prompts)** to hand an agent a quest
  or an epic with one click, with the instructions your team agreed on.

## Next

- [Prompts](/lore/docs/agents-prompts): ready-made instructions, copied or
  run from a quest, an epic or a feedback item.
- [Assistant](/lore/docs/agents-assistant): the chat built into Lore itself.
- [MCP tools](/lore/docs/reference-mcp-tools) and
  [The lore CLI](/lore/docs/reference-cli): the full lists.
