# Folios

Folios are a project's memory. A folio is anything filed at a path in the
project: a text in Markdown, a [table](/lore/docs/remember-tables) or a
calendar of typed rows, or a [file](#files) of any kind. Whatever it holds, it
has a number (`#F12`), a place in the tree, a history and links.

Quests record what was done. Folios record what you know: a decision and its
reasons, how a subsystem fits together, a runbook, the conventions of the
codebase, the diagram everybody asks for. Anything the next person, or the
next agent session, should not have to rediscover.

Folios need the **Remember** capability, switched in
**Settings ▸ General ▸ Capabilities**. See
[Capabilities](/lore/docs/project-capabilities).

## The workspace

**Folios** in the sidebar opens on the project's graph: every folio, and a line
for each link between two of them. Above it, **Open or create a folio** opens a
folio by its name, or creates it when there is none: `infra/dns` creates `dns`
in the directory `infra`. Below it are the folios changed last, by whom, and
the ones pinned for agents.

An open folio stands between two panes:

- the **tree** on the left, with every directory and folio of the project, a
  **Filter**, and the graph at its top;
- the **inspector** on the right, with the folio's **Outline** (**Info** for a
  file), **History** and **Links**.

![The folio workspace, with the tree on the left and a folio open](/screenshots/lore/folios-light.png)

Either pane can be collapsed, and dragging the tree's edge resizes it.
**Focus** (`⌘.`), in the `…` menu, hides both. Shortcuts are shown with `⌘`;
use `Ctrl` on Windows and Linux.

## Writing a folio

1. Open **New** (`+`) at the top of the tree and choose **Text**, or
   right-click a directory to create it there. Choose **Table** for a list you
   will change row by row, or **Calendar** for dated entries: see
   [Tables](/lore/docs/remember-tables).
2. Click the title and name it, then write. The text is Markdown, drawn as it
   reads while you type: only the line your cursor is on shows its marks.
3. There is nothing to save. The status beside the path reads **Saved** once
   what you typed is on the server.

Type `/` on an empty line for a heading, a list, a code block, a link to a
folio or a folio embedded in the text. Selecting text shows the formatting
buttons.

The `…` menu holds the rest: **Pin to context**, **Duplicate** (`⌘D`),
**Move to…**, **Export as .md** (a folio with files exports as a `.zip`, the
files beside the Markdown), **Find in folio** (`⌘F`), **Text size**,
**Delete folio**, and **Markdown source** (`⌘E`), which shows the whole text as
raw Markdown and is remembered from one folio to the next.

A deleted folio can be restored for 30 days from **Recently deleted…**, see
[Recently deleted](#recently-deleted).

A few habits keep folios useful:

- **One topic per folio.** The title is the topic.
- **Short and self-contained.** A folio that needs scrolling is two folios.
- **Always a summary.** One or two sentences on what the folio is for, starting
  with the kind of note it is ("Decision: ...", "Runbook: ..."). It is the line
  an agent reads to decide whether to open the folio at all.

Read and write a folio's summary from **Edit summary…**, in the `…` menu.
Agents read and write the same summary.

## Changes made by others

An open folio follows the project. When somebody else changes it, or an agent
you are talking to does, the page shows the new text by itself, with the changed
lines tinted for a moment, and the status names who wrote it. The tree follows
the same way: a folio created, renamed, moved or deleted elsewhere needs no
reload.

What you are typing is never taken from under you: a change waits until your
own text is saved. If two people write the same folio at the same moment, the
last save wins, and the other version stays in **History**.

## The path to copy

The box above a folio shows where it is, `articles / cloudflare`, and a click
copies it in the form an agent finds its way with:

```txt
acme/articles/cloudflare (#F8)
```

The arrow beside it copies the reference (`[[#F8]]`), the page's address, or the
`lore` command that reads the folio. A directory's path is in its right-click
menu.

## Directories

Folios live in a tree of directories, at most 8 levels deep. Create one with
**New ▸ Directory**, rename a folio or a directory by double-clicking it (or
from the right-click menu), and move one by dragging it.

A folio and a directory in the same parent cannot share a name, and names are
compared without regard to case.

⚠️ **Deleting a directory deletes everything in it, folios included, and
cannot be undone.** Move what you want to keep out first.

## Recently deleted

A deleted folio is not gone at once. It leaves the tree, search, links and
every agent's view, and **Recently deleted…**, in the `…` menu, lists it with the date
it was deleted and the days it has left. **Restore** puts it back where it
was, or at the root when its directory is gone, with its links; a title taken
in the meantime gets a number. **Delete permanently** removes it at once.
After 30 days a nightly purge deletes it for good, with its files and its
history.

Deleting a directory is different: everything in it is deleted for good,
folios included.

## Links

Link to another folio, or to anything else in the project, by writing its
reference between double brackets:

| You write   | It links to       |
| ----------- | ----------------- |
| `[[#F12]]`  | folio 12          |
| `[[#Q12]]`  | quest 12          |
| `[[#E3]]`   | epic 3            |
| `[[#R12]]`  | release 12        |
| `[[#P120]]` | feedback item 120 |
| `[[#A1]]`   | persona 1         |
| `[[#U1]]`   | use case 1        |
| `[[#S1]]`   | requirement 1     |

The number is the per-project one shown beside each item. Nothing else between
`[[` and `]]` is a reference: a title, a path or an anchor renders as a broken
link. **Copy wiki-link** in a folio's right-click menu puts its reference on
your clipboard.

Rest the pointer on a reference, or reach it with the keyboard, and a card
opens with what it names: its kind, title and status, and for a quest its
priority, area and objectives done, for an epic its progress, for a release
its tag and whether it is out. The card is the same in a folio, a quest or
epic description, a comment and a chat message. On a touch screen a tap
follows the link.

In a [table](/lore/docs/remember-tables), a reference cell is a link too, and
the item it names lists the table among its backlinks.

Links are recomputed on every save. The **Links** tab shows both directions:
**Outgoing**, what this folio points to, and **Backlinks**, the folios, quests
and epics that point to it. Backlinks are the useful half: they surface context
you did not know was related.

## Files

A file of any kind is a folio: an image, a PDF, a spreadsheet, an archive, up
to 10 MB. Drop it on the tree or on a directory, or choose **New ▸ Upload
files**. It gets a number and a path like everything else, and opens where you
click it: an image and a PDF are shown, any other file offers its download. A
`.md` or `.txt` file becomes a text instead, ready to edit.

Paste or drop a file in a text while writing and it becomes a folio beside that
text, embedded where the cursor is. An embed is a reference with a `!` in
front:

```markdown
![[#F12]]
```

An image shows in the text, a table shows its first rows, and anything else is a
link. The same folio can be embedded in as many texts as you like. See
[Attachments](/lore/docs/remember-attachments) for the files a folio or a quest
carries itself.

## History

Every change is kept as a **revision**: created, edited, renamed or reverted,
by whom and when, with a snapshot of the title, summary and content. The
**History** tab (`⌘Y`) lists them.

Because folios save as you type, one writing session by one person is one
revision, not one per keystroke: an edit within an hour of the previous one by
the same author updates that revision. An agent's writes are revisions of their
own, under the agent's name, even when it signs in as you. A project keeps the 10 most recent
revisions of each folio by default, and older ones drop off. **Keep this
version** (`⌘S`) keeps the folio as it is now, and **Keep** on a revision keeps
that one: a kept revision survives the limit.

**Revert to this** never rewinds. It writes a new revision holding the old
content, so the state you reverted from stays in history and the revert can
itself be undone.

## Pinned folios

**Pin to context**, or the pin above a folio, pins it. A pin marks it in the tree, and its
content is handed to every agent that orients itself on the project. Pinned
folios are the project's equivalent of a `CLAUDE.md` or `AGENTS.md`: the
instructions every session should read.

Pin sparingly. All pinned folios together share a budget of about 8,000
characters, spent every time an agent orients itself, and the inspector of a
pinned folio shows how much of it is used. The newest-updated come first: the
first one past the budget is cut there, the ones after it are left out, and the
agent is told so. Encrypted folios are never included, and neither a table nor a
file can be pinned: they are not text an agent's context can take whole.

## Folios and epics

A design note that belongs to an [epic](/lore/docs/plan-epics) can be filed
under it. On the epic's **Folios** tab, **Attach Folio** picks the folio and
**Detach** takes it out again, without deleting it.

## On a phone

Folios has its own screens on a phone. It opens on the folios changed last and
the directories, and the graph is one tap away. An open folio takes the whole
screen, with **Outline**, **History** and **Links** at the bottom, each in a
sheet. Tap the text to write: a bar above the keyboard adds a heading, a list,
bold text, a link to a folio or a file. A table reads as a list, and tapping a
row opens it to edit its cells.

## Encrypted folios

**Encrypt…**, in the `…` menu, or **Encrypt** on a right-click in the tree,
protects a folio with a passphrase of at least 8 characters. The content is encrypted in your browser: the server only ever
stores ciphertext, never the passphrase or the plain text. Share the passphrase
some other way with whoever should read the folio. Opening it asks for the
passphrase, and **Remove protection** saves it as plain text again.

What that costs:

- ⚠️ **There is no recovery.** Forget the passphrase and the content is gone:
  all that is left to do is delete the folio.
- The title and summary stay readable by every project member. Do not put the
  secret there.
- An encrypted folio is not searchable, its links are not tracked, and it
  cannot carry files.
- An agent reading it gets the ciphertext, not the text.
- Neither a table nor a file can be encrypted: Lore reads them itself, which a
  passphrase only you hold would prevent.
- ⚠️ Turning encryption on, or off, **deletes the folio's revision history**,
  pinned revisions included. Otherwise the plain-text snapshots written before
  encryption would stay readable in **History**.

## From the command line

```bash
lore folio list
lore folio list --epic E45
lore folio get F12
lore folio create --title "Decision: one database per tenant" \
  --summary "Decision: why each tenant gets its own database, and what it costs." \
  --content @decision.md
lore folio create --file ./network.png --summary "The network, drawn."
lore folio download F31 -o ./network.png
```

`lore folio list` shows pinned folios first, then the newest-updated.
`--content @file` reads the body from a file, `@-` from standard input.
`--file` makes the folio the file itself, titled by its name.
`lore directory delete` refuses a directory that is not empty unless it is
given `--cascade`. The full list is in
[The lore CLI](/lore/docs/reference-cli#folios).

## From an agent

An agent starting a task reads the folio index first, opens the folios that
look relevant, and writes down what it learned when it is done. Without that,
every session starts from nothing.

| Tool                           | What it does                                                                        |
| ------------------------------ | ----------------------------------------------------------------------------------- |
| `project_context`              | Orientation: the folio index (titles and summaries, no bodies), and what is pinned. |
| `folio_search`, `folio_get`    | Find a folio by its text, then read it with its outgoing and incoming links.        |
| `folio_create`, `folio_update` | Write. Always set `summary`. `epic_number` files it under an epic, `0` detaches.    |
| `folio_file_add`               | The command line that files a file as a folio of its own.                           |

A good habit to give your agent: orient with `project_context`, read what is
relevant with `folio_get`, and when a session produced a decision that was not
obvious, write a folio about it before finishing. `folio_delete` hides a folio,
which **Recently deleted…** restores for 30 days before it is purged,
and `directory_delete` refuses a directory that is not empty unless it passes
`cascade: true`. The tools for history, directories and files are listed in
[MCP tools](/lore/docs/reference-mcp-tools).

## Next

- [Tables](/lore/docs/remember-tables): folios made of typed rows, read as a
  grid or as a calendar.
- [Attachments](/lore/docs/remember-attachments): files a folio or a quest
  carries.
- [Epics](/lore/docs/plan-epics): the plans a design note is filed under.
- [Connecting an agent](/lore/docs/agents-connecting): give an agent access to
  the project's folios.
