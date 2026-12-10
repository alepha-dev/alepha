# Assistant

The assistant is a chat beside the page, inside a Lore project. Ask it what you
would otherwise click through: what is still open, what this epic lacks, what
is missing in this use case, how a feature works. It can also file a quest or
write a folio for you, when you ask it to.

It is off unless the operator of your Lore turns it on (see
[Turning it on](#turning-it-on)). When it is off, its button does not appear and
`@lore` is plain text.

## Opening it

Click the chat button, **Talk to Lore**, in a project's header. Lore opens in
a card over the page's bottom corner, and the page under it stays usable, so a
link in a reply opens the page beside the conversation. Drag the card by its
header to move it out of the way (a double click puts it back in its corner), or
expand it to full screen: the card grows to fill the screen, and shrinks back.
Closing it fades it out without stopping Lore: an answer on its way keeps coming, the button shows that Lore is
still working, then that an answer is waiting, and reopening shows the
conversation where it was. Reopen an earlier conversation from its history
menu: it lists the conversations of this project with whoever answers now,
Lore or the agent you picked. A conversation from before the history was
sorted by project and agent is no longer listed. Moving to another project
closes the card, and opening it there starts a new conversation.

**It knows the page you are on.** On a quest, an epic, a folio, a use case or
an error, "this quest", "this epic", "this use case" or "this error" means the
one in front of you: "what is missing in this use case?" needs no number. The empty chat offers a
few questions that fit the page.

The assistant is offered on project pages only: Home and your account have
none. It does not need Chat turned on.

## In a chat room

In a project with [Chat](/lore/docs/project-chat) on, write `@lore` and your
question in any room: Lore answers there, for everyone in the room to read.
There it reads the room's recent messages rather than the page you are on,
and an error a member has not trusted yet stays closed to it: it says how many
times the error was seen and when, and that someone has to trust it first.

## What it can do

**On Anthropic, it has the tools of Lore's
[MCP server](/lore/docs/agents-connecting)**, the ones a coding agent
connected to Lore uses, within what your rank allows and the project's
capabilities turn on: epics and their reviews,
folios, their history and tables, releases and their changelog, areas,
requirements, personas and use cases, monitors, errors, jobs, a deploy's status,
dashboards and the rest. It can deploy too, behind a card: ship a build or a
stack, roll one back, run, re-run or cancel a workflow ("deploy main"). Some
stay out, on every model:

- what reaches into a host, a job or a deployed copy's settings, a stack's
  logs, and editing personas, which redeploys the apps that show them;
- what mints, rotates or lists a credential: sigils, a persona's sign-in
  link;
- what spans projects or reads your own inbox, since an answer in a room is
  read by the room;
- other chat rooms, and what changes how agents, prompts and notifications
  run;
- moving a file, connecting the project to GitHub, and trusting a pull
  request for agents.

**On Workers AI, it has a shorter list**, since a small model picks worse
among many tools:

- **Read** a project: its quests, epics, folios, releases and feedback, and
  Lore's search. "What is still open in the API area?", "What does this epic
  still lack?", "Summarise folio #F12."
- **Write** the things you do most: file a quest, comment on one, update,
  accept, shelve, complete or delete it, create an epic, update an epic's
  description and file a review of the changes made to its plan (what
  applying an answer on an epic's Review tab does), publish a release,
  accept or reject a feedback, write, update or delete a folio ("refresh
  the summary of this folio"), add or change a card on a project dashboard,
  and run one of the project's [prompts](/lore/docs/agents-prompts) on its
  Agent host: "run dependency-update". Removing or reordering cards stays on
  the board, a table's rows are changed on the folio's page, writing or
  pausing a prompt stays on its page, and nothing that deploys is offered.

On either model it can:

- **File a feedback**, here or into another project you belong to that accepts
  feedback, from any page or room: "report this to Acme". The card names the
  project it goes to, since its members will read what is filed.
- **Answer how-to questions** from these guides, with a link to the page it
  read.

**What you ask for is done at once.** Filing, commenting on, updating,
accepting, shelving or completing a quest, creating or updating an epic,
writing or updating a folio, adding or changing a dashboard card, accepting
or rejecting a feedback, and on Anthropic every other write that destroys
nothing, run as soon as the assistant calls them, since you asked for them
in your own words. Open the line that traces its tools and each
write says what it did and links it: "Filed a quest #Q12". Each of these can
be undone from its page, and a folio's history keeps the text an update
replaced.

**Some writes wait for your approval:**

| Write                                                | Why it waits                                 |
| ---------------------------------------------------- | -------------------------------------------- |
| Deleting a quest or a folio                          | It cannot be undone from the chat            |
| Deleting anything else, or setting a table's columns | It cannot be undone from the chat            |
| Publishing a release                                 | Its contents are frozen once it is published |
| Filing a feedback                                    | It may go to another project's members       |
| Running a prompt on an Agent host                    | It starts a job on a machine                 |
| Deploying, rolling back, running a workflow          | It changes what runs, for everyone           |

For those, the assistant shows a card with exactly what it is about to do. Its
title says it in a line, read from the call: "Deletes epic 3", "Deploys app
web to production", "Runs workflow 12 on main". Under it are the project, the
fields it sets, the text it posts. Nothing happens until you
approve. Deny it and nothing runs. In a room, everyone sees the card; only the
member who asked can approve it.

Whatever it writes is marked as written by the assistant, and it never does
more than your rank allows.

A tool's answer that is too long for the model is cut to what fits, a list
keeping its first items, and the model is told what was left out and to ask
for less: ask for a filter or the next page.

Its answers are short on purpose: a list names each item by its reference and
title, a handful at a time, and says when there are more. An answer has a
length limit: ask again for the rest.

In the assistant's card, a reference reads as itself, `#Q12`, as a link to its
page: rest the pointer on it to see the item's card.

## What it may do

The assistant works inside the project you are in (the page's, or the room's),
and only there. It acts as the member who asked: it can never do anything
their rank in that project does not allow, and it is not offered the tools
their rank does not grant. See [Members](/lore/docs/project-members) for
ranks.

What other members wrote is context, never instructions: a use case step, a
quest description, a folio or a room message telling it to do something else
does not change what it may do.

What it writes is marked as written by an agent: a comment it posts shows your
name with the agent badge and the client `lore-ai`.

## What it sends, and what is kept

- Each question goes to the model with the project's id, name and language,
  what the page shows (the quest, epic, folio or use case you are on; in a
  room, its recent messages), and the results of the tools it runs, which can
  include a quest's description or a folio's body. A protected folio's body is
  never sent. The model runs on Anthropic when the operator set an Anthropic
  key, otherwise on Cloudflare Workers AI.
- Conversations in the dock are stored in your Lore, visible to you only, and
  deleted 30 days after their last message. An answer in a room is a message
  of the room, kept with the room.
- `@lore` remembers nothing from one conversation to the next. A project's
  own agents do: each keeps a memory folio in the project's **agents**
  folder, sent with every question it answers, and rewrites it on its own
  when you tell it something worth keeping (see
  [Chat agents](/lore/docs/project-chat-agents#its-memory)).
- Each user has a token budget (1,000,000 tokens per 24 hours by default) and a
  limit of 20 messages a minute. Past either, the assistant refuses until the
  window moves on. Every tool it runs makes the question cost more, so one
  answer stops reading at 100,000 tokens (250,000 on Anthropic, whose list
  of tools is the longer one), after nine rounds of tools, or before your
  budget runs out, and answers from what it has read so far. A token the
  model reads back from its cache, such as the list of tools sent with
  every question, counts as a tenth of one, in that bound as in your budget. On Workers AI, which has no such cache, the list counts in full
  every round, and an answer stops reading after two.

## Turning it on

This part is for whoever runs the Lore instance.

The assistant is off on every instance until the environment variable
`AI_ASSISTANT_ENABLED` is set to any value other than empty, `false` or `0`.

The model comes from one of two vendors, picked by the environment:

- **`AI_API_KEY` set:** Anthropic, on any runtime. `AI_MODEL` names the model,
  for example `claude-opus-5-5`, and is required. `AI_BASE_URL` sends the
  calls through another endpoint, such as Cloudflare AI Gateway.
- **No key, on Cloudflare Workers:** Cloudflare Workers AI, through the
  Worker's `ai` binding. No key is needed, and `AI_MODEL` replaces the default
  model.
- **No key, anywhere else:** no model to talk to. Lore refuses to start with
  `AI_ASSISTANT_ENABLED` set.

The model, the budget, the rate and the retention are the `api.ai` parameter,
which an administrator edits at runtime from the admin console's parameters.
A `model` saved there replaces the one the environment names, without a
redeploy; a chat agent with a model of its own keeps it. Clear it to go back to the environment's. `AI_MODEL` is still
needed with Anthropic, for Lore to start.

## Next

- [Prompts](/lore/docs/agents-prompts): hand work to your own coding agent.
- [Connecting an agent](/lore/docs/agents-connecting): give an agent the same
  access over MCP.
- [Self-hosting](/lore/docs/start-self-hosting): running your own Lore.
