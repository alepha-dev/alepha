# Chat

Chat is where a project's members talk: to each other, and to Lore's
assistant. It is a capability, like Plan or Ship: a project has it once
someone turns it on, in the creation wizard or later in
**Settings ▸ General ▸ Capabilities**. A project that existed before Chat
starts without it.

## Rooms

Switch the sidebar to **Chat** using the **Project / Chat / Bots** mode
switch at the top of the project sidebar. In Chat mode, the sidebar lists the
project's rooms and your direct messages while the active conversation fills the
page, with a collapsible right inspector showing the room's members, files and
links. Switching back to **Project** or **Bots** remembers the last room you had
open.

![Chat mode with rooms and direct messages in the sidebar, the conversation, and the collapsible inspector with its Members, Files and Links tabs](/screenshots/lore/chat-light.png)

- Every project with Chat has **general**, created when Chat is turned on.
  It is the project's room: everyone in the project who reads chat is in it,
  and nobody can leave, rename, archive or delete it, so its menu offers none
  of those.
- A room is **open** or **private**. An open room is for everyone in the
  project who reads chat. A private room is for its members only: to anyone
  else it does not exist, in the list, by its link, in notifications and for
  agents.
- **Create a room** with the **+** beside **Rooms** in the sidebar: a name
  (lowercase letters, digits and hyphens) and whether it is private. You are
  its first member.
- Rooms appear under **Rooms** in the order set by dragging or by creation
  date.
- A room's link is `/<project>/chat/<room>`.

On a phone, `/<project>/chat` lists rooms and direct messages, and opening one
shows the conversation on its own screen.

## Direct messages

Under **Direct messages** in the Chat sidebar, you can open a private
one-to-one talk with any other member of the project:

- Click the **+** beside **Direct messages** and pick a member. If a direct
  conversation with them already exists, Lore opens it instead of creating a
  second one.
- A direct message is a private room of two members, ordered newest-message-first
  in the **Direct messages** group. Nobody else in the project can see it, not
  even admins, unless one of you [reports a message](#reporting-a-message).
- Because a direct conversation is fixed to its two members, it cannot be
  renamed, archived, left, or invited to.
- Every message sent to you in a direct conversation notifies like a mention
  and counts as `@N` on the **Chat** segment of the sidebar mode switch while
  you are away.

### Blocking a person

**Block**, in the menu of a direct message or on the person's card, stops what
they send you:

- They can no longer send you a direct message.
- Their mentions no longer notify you, in the inbox, by email or on your phone.

The block is your account's: it holds in every project you share. They are not
told, and a direct message they try to send is only refused. Rooms, quests and
comments stay as they are, since you still work in the same project; taking
somebody out of a project is its owner's decision.

**Unblock** is in the same two places, and **Blocked people** in your account
settings lists everybody you blocked.

## Members of a room

The right inspector lists the room's members and the agents that answered in
it, under **Members**. Its **Files** tab lists every file shared in the room, and
**Links** the quests, epics, folios and other Lore items its messages refer to.
On wide screens the inspector stays open beside the conversation and collapses
to a narrow rail on the right edge; on narrower viewports it opens as a drawer.

Under **Members**:

- In a private room (not a direct message), its members **invite** other
  project members with the **+** button, and its creator or a rank with chat
  management **removes** them. Someone removed stops seeing the room at once.

The rest is elsewhere:

- The room row's **...** menu in the sidebar (and in the conversation toolbar)
  holds **Join** (an open room, to follow it) and **Leave**, and, for the
  room's creator or a rank with chat management, **Rename**, **Archive** and
  **Delete**. An archived room stays readable and takes no new message, until
  **Unarchive** opens it again. **Delete** removes the room and its messages for
  good, for everyone.
- The bell in the room's header, once you have joined, sets when you are
  notified: when you are mentioned (the default), or never.

## Writing

The box at the bottom sends with **Enter**; **Shift+Enter** starts a new line.
Messages are Markdown, 4,000 characters at most, and arrive for everyone in
the room as they are sent.

- **Mentions.** Type `@` to pick a member who can see the room: they are
  notified (see [Notifications](#notifications)). In a private room you can
  only mention its members.
- **References.** `#Q12`, `#E3` or `#F7` link to that quest, epic or folio. On
  wide screens, clicking one opens a read-only view of the item inside the
  right inspector without leaving the conversation, with a back arrow to return
  to the tab you were on and **Open** to jump into Project mode. Cmd/Ctrl-click and
  middle-click still open the page in a new tab.
- **Files.** Attach with **+**, by pasting, or by dropping a file on the
  box: images show in the message, other files as a link. A private room's
  files open for its members only.
- **Dictation.** The microphone, where the browser offers speech
  recognition, types what you say.
- **No `/clear` in a room.** A room is shared, so nothing typed in it clears
  it for everyone. `/clear` belongs to the assistant (see
  [The assistant](/lore/docs/agents-assistant)).
- **Replies.** **Reply**, beside a message, answers that one: your message
  shows a line above it with who wrote the original and how it starts, for
  everyone. Click the line to go to the original. It follows the original when
  it is edited or deleted.

  While you write, the bar above the text says who you answer, with an **@**
  switch. **On**, the author is notified as by a mention, and a bot answers;
  **Off**, your reply is quiet. There is no switch when there is nobody to
  notify: your own message, someone who left, or a direct message, where every
  message notifies already. **Esc** or **✕** goes back to a plain message and
  keeps your text.

- **Reactions.** The smile beside a message adds one of six emoji; click a
  reaction again to take yours back.
- **Edit and delete** your own messages with the buttons beside them. An edited message
  says so. A deleted one disappears, except when a bot answered it: a line
  then says it was deleted. A rank with chat management deletes anyone's.

- **Report** somebody else's message with the flag beside it (see
  [Reporting a message](#reporting-a-message)).

On a touch screen, tap a message to show these buttons, and tap elsewhere to
hide them.

While someone else types in the room you see it under the conversation.

## Reporting a message

The flag beside a message reports it to the people who run this Lore: in a
room, in a direct message, and on a bot's answer, in a room or in its own
conversation. Pick a reason, add details if you want, and send.

- The admins of the instance receive a **copy** of the message and its files,
  with who wrote it and who reported it. They see that copy only: reporting a
  direct message or a private room does not let them in.
- They remove the message, for everyone, or leave it.
- The person who wrote it is not told.

Comments are reported the same way, with the flag on the comment: on a quest,
an error or a feedback item.

The people who run this Lore can also block words: a message or a comment
holding one is refused, and the refusal names the word so you can change it.
See [Moderation](/lore/docs/start-self-hosting#moderation).

## Asking Lore

When the project has a chat-ready Agent host (see
[Assistant](/lore/docs/agents-assistant)), write `@lore` followed by your
question in any room, or reply to one of its answers. Lore answers in the room, where everyone can read the
answer:

- It runs **as you** on the project's Agent host: it can only do what your rank
  allows.
- It reads **this project only**, this room's recent messages, and the message
  yours replies to, however old, with its files. What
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
playbook and a model: see [Bots](/lore/docs/project-bots).

To ask Lore something on your own, about the page you are on, open the
[Assistant](/lore/docs/agents-assistant) from the **Talk to Lore** agent button
in the top bar, or switch to **Bots** in the sidebar.

## Notifications

A mention or a reply (or any direct message) reaches the member who is away: an item in
their bell, a notification on their phone when they use
[the mobile app](/lore/docs/start-mobile-app), and an email if their
notification settings ask for one. It links to the room. Someone who has the room open when the message arrives is not
notified, nor is anyone who muted the room. A mention added by an edit notifies
once, and editing a reply notifies nobody again.

The **Chat** segment of the sidebar mode switch counts what is unread in the
project's rooms and direct messages you are in, muted rooms left out, and shows
`@` when some of it mentions you or arrives in a direct message.

## Ranks

| Permission      | Lets a member                                                                    |
| --------------- | -------------------------------------------------------------------------------- |
| **Read chat**   | Read the open rooms and the private rooms they are in.                           |
| **Write chat**  | Write, create rooms, join open ones, invite to private ones.                     |
| **Manage chat** | Rename, archive, unarchive and delete any room, remove members, delete messages. |

Viewers read; members write; admins manage. See
[Members](/lore/docs/project-members).

## From the command line

`lore chat room list`, `lore chat message list <room>` and
`lore chat message send <room> <text>` read and post as you, so a script can
report into a room. Pass `--to <handle>` instead of a room name to read or send
a direct message (`lore chat message send --to alice "Ready for review?"` or
`lore chat message list --to alice`), which opens the direct room if needed.
`lore chat attachment get <file> [--out <path>]` reads a file attached to a
message: text is printed, `--out` saves anything. A sent `@lore` asks Lore with
your rights. See the [CLI reference](/lore/docs/reference-cli).

## From an agent

Over MCP, `chat_room_list`, `chat_message_list`, `chat_message_send` and
`chat_attachment_get` do the same. Pass `to` (the member's handle or user id)
on `chat_message_list` or `chat_message_send` to read or write a direct
message. See [MCP tools](/lore/docs/reference-mcp-tools).
