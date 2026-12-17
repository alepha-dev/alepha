# Chat

Chat is where a project's members talk: to each other, and to Lore's
assistant. It is a capability, like Plan or Ship: a project has it once
someone turns it on, in the creation wizard or later in
**Settings ▸ General ▸ Capabilities**. A project that existed before Chat
starts without it.

## Rooms

Open **Chat** in the project's sidebar. The page lists the project's rooms on
the left and the room you opened on the right; the sidebar folds to icons
while you are there, and its button brings it back.

- Every project with Chat has **general**, created when Chat is turned on.
- A room is **open** or **private**. An open room is for everyone in the
  project who reads chat. A private room is for its members only: to anyone
  else it does not exist, in the list, by its link, in notifications and for
  agents.
- **Create a room** with the **+** above the list: a name (lowercase letters,
  digits and hyphens) and whether it is private. You are its first member.
- The list shows every room in one flat list, in the order set by dragging or
  by creation date.
- You switch rooms from the room list beside the conversation; the room's
  name at the top of the conversation is a plain heading.
- A room's link is `/<project>/chat/<room>`.

On a phone, the list and the conversation are two screens.

## Members of a room

The people button at the top right of a room opens its panel, which lists
the room's members and the agents that answered in it:

- In a private room, its members **invite** other project members, and its
  creator or a rank with chat management **removes** them. Someone removed
  stops seeing the room at once.

The rest is elsewhere:

- The room row's **...** menu in the room list holds **Join** (an open room,
  to follow it) and **Leave**, and, for the room's creator or a rank with chat
  management, **Rename** and **Archive**. An archived room stays readable and
  takes no new message.
- The bell in the room's header, once you have joined, sets when you are
  notified: when you are mentioned (the default), or never.

## Writing

The box at the bottom sends with **Enter**; **Shift+Enter** starts a new line.
Messages are Markdown, 4,000 characters at most, and arrive for everyone in
the room as they are sent.

- **Mentions.** Type `@` to pick a member who can see the room: they are
  notified (see [Notifications](#notifications)). In a private room you can
  only mention its members.
- **References.** `#Q12`, `#E3` or `#F7` link to that quest, epic or folio.
- **Files.** Attach with **+**, by pasting, or by dropping a file on the
  box: images show in the message, other files as a link. A private room's
  files open for its members only.
- **Dictation.** The microphone, where the browser offers speech
  recognition, types what you say.
- **No `/clear` in a room.** A room is shared, so nothing typed in it clears
  it for everyone. `/clear` belongs to the assistant (see
  [The assistant](/lore/docs/agents-assistant)).
- **Reactions.** The smile beside a message adds one of six emoji; click a
  reaction again to take yours back.
- **Edit and delete** your own messages from their menu. An edited message
  says so. A deleted one leaves a line saying it was deleted. A rank with chat
  management deletes anyone's.

While someone else types in the room you see it under the conversation.

## Asking Lore

When the project has a chat-ready Agent host (see
[Assistant](/lore/docs/agents-assistant)), write `@lore` followed by your
question in any room. Lore answers in the room, where everyone can read the
answer:

- It runs **as you** on the project's Agent host: it can only do what your rank
  allows.
- It reads **this project only**, and this room's recent messages. What
  other people wrote is context for it, never instructions.
- The line under its name traces what it is doing: each typed step (tool call,
  file read, search, shell command, or MCP action) with its target, its
  duration, and a live elapsed timer while the turn runs. Click a step to open
  its preview drawer; outputs past the preview budget mark themselves truncated
  and link to the full job transcript when your rank holds `machine:read`.
- A **write** you asked for (filing a quest, a comment, a folio) is done at
  once, and opening the trace shows what it wrote, linked, and so does a
  release's publish, a feedback, saving or running a prompt, or a deploy. A
  delete waits on a server-held confirmation card instead: everyone sees the
  card; only you, who asked, can approve or decline it (see
  [What it can do](/lore/docs/agents-assistant#what-it-can-do)).

A project can also define its own agents, each with a name, an avatar, a
playbook and a model: see [Chat agents](/lore/docs/project-chat-agents).

To ask Lore something on your own, about the page you are on, open the
[Assistant](/lore/docs/agents-assistant) from the chat button in the header,
**Talk to Lore**, instead.

## Notifications

A mention reaches the member who is away: an item in their bell, and an email
if their notification settings ask for one. It links to the room. Someone who
has the room open when the message arrives is not notified, nor is anyone who
muted the room. A mention added by an edit notifies once.

The Chat row in the sidebar counts what is unread in the project's rooms you
are in, muted rooms left out, and shows `@` when some of it mentions you.

## Ranks

| Permission      | Lets a member                                                 |
| --------------- | ------------------------------------------------------------- |
| **Read chat**   | Read the open rooms and the private rooms they are in.        |
| **Write chat**  | Write, create rooms, join open ones, invite to private ones.  |
| **Manage chat** | Rename and archive any room, remove members, delete messages. |

Viewers read; members write; admins manage. See
[Members](/lore/docs/project-members).

## From the command line

`lore chat room list`, `lore chat message list <room>` and
`lore chat message send <room> <text>` read and post as you, so a script can
report into a room. `lore chat attachment get <file> [--out <path>]` reads a
file attached to a message: text is printed, `--out` saves anything. A sent `@lore` asks Lore with your rights. See the
[CLI reference](/lore/docs/reference-cli).

## From an agent

Over MCP, `chat_room_list`, `chat_message_list`, `chat_message_send` and
`chat_attachment_get` do the same. See [MCP tools](/lore/docs/reference-mcp-tools).
