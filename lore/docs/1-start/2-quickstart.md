# Quickstart

This page takes you from nothing to a project with a first quest in it, your
team invited and, if you want one, an AI agent connected. It takes a few
minutes, and each step links to the page that covers it in depth.

## 1. Get an account

There are two ways to use Lore, and everything in this documentation works the
same on both:

- **The hosted instance.** Open [lore.alepha.app](https://lore.alepha.app),
  type your email and the code it sends you: your first code creates your
  account. You can add a password or a passkey from your account page
  afterwards, and sign in with either.
- **Your own instance.** One command starts it, and the first account to
  register becomes its administrator:

  ```bash
  docker run -p 3000:3000 -v lore:/data ghcr.io/alepha-dev/lore
  ```

  See [Self-hosting](/lore/docs/start-self-hosting) before you put real work
  in it.

On your own instance, read `https://lore.alepha.app` as your own address
everywhere in these pages.

## 2. Create a project

Choose **New Project** on the home page. The wizard asks three things:

1. **A name.** Lore derives the project's address from it:
   `https://lore.alepha.app/<slug>`.
2. **What the project does.** Pick at least one of the four pillars: **Plan**
   (quests, epics, releases, feedback), **Remember** (folios), **Build** (git
   repositories hosted in Lore) and **Ship** (apps and their deploys). **Plan**
   and **Remember** are on by default, and they are all this page needs.
3. **How to set it up.** The options of what you picked, such as epics,
   releases and feedback.

![The project wizard asking what the project does](/screenshots/lore/new-project-light.png)

The wizard does not ask about the rest: **Prompts** and **Reports** are on in a new project, and **Chat** is off.

Nothing here is final. Every switch can be changed later in
**Settings ▸ General ▸ Capabilities**, and turning one off hides it without
deleting anything. [Capabilities](/lore/docs/project-capabilities) describes
each one.

Once inside a project, the sidebar switches between **Project** (your planning,
memory, and ops pages), **Chat** (project rooms and direct messages, when Chat
is on), and **Bots** (full-page conversations with Lore's assistant and your
project bots, and the agent jobs). **Bots** shows when an Agent host is ready,
and also when Prompts is on, for a member whose rank can see the machines. Click the cog button beside the
project name to open **Settings** in its own sidebar mode, listing **Back to
project** and each visible settings section. **Project** and
**Chat** go back to the last page you visited there; **Bots** opens a new
session.

The status bar at the bottom of a project shows, on the left, the active
release, the health of the apps and the test coverage, and on the right the
agent jobs, the agent quota and the machines. Each part shows only where the
project uses it and your rank may see it. Click the jobs to see what is landing
too. A phone shows the right part only.

## 3. File a first quest

A **quest** is one piece of work: a feature, a bug, a chore. Open **Quests** in
the sidebar and click **+** (**New quest**). Give it:

- a **Name** that says what changes, such as "Add a dark mode toggle";
- an **Area**, the part of your system it touches (`web`, `api`, `mobile`).
  Type a new name to create the area;
- a **Priority**, and optionally objectives: the checklist that says when it
  is done.

Choose **Create quest**, open it, then **Accept the quest** to take it. It
moves to **In progress** under your name; tick the objectives as you go and
choose **Complete quest** when the work has landed.

![A quest in progress, with its objectives and discussion](/screenshots/lore/quest-light.png)

Every quest has a number in its project, written `#Q12`. Use it in commit
messages, comments and folios, and Lore links it. [Quests](/lore/docs/plan-quests)
covers statuses, the board and everything else.

## 4. Invite your team

Open **Settings ▸ Members** and click **+** (**Invite**). Enter an email address and the
person receives an invitation; once they accept it they are a **Member** and
can read and work on the project.

When you need finer access (someone who only reads, someone who can manage
releases), create ranks from **Settings ▸ Members ▸ Ranks**.
[Members and ranks](/lore/docs/project-members) explains what each permission
allows.

## 5. Write down what you know

Open **Folios**, type a name in **Open or create a folio** and press `Enter`. A
folio is a page of the project's memory: how the system is built, why a decision was taken, what to do when
something breaks. Link folios to each other and to quests with `[[#F3]]` and
`[[#Q12]]`.

A good first folio is the one a new teammate, or an agent, should read before
touching anything: your conventions. Pin it and it is handed to every agent
that opens the project. See [Folios](/lore/docs/remember-folios).

## 6. Connect an agent (optional)

If you work with a coding agent, give it the project. Lore is an MCP server at
`https://lore.alepha.app/mcp`. With Claude Code, for example:

```bash
claude mcp add --transport http lore https://lore.alepha.app/mcp
```

The first call sends you to a Lore page that asks you to approve the
connection. From then on the agent acts as you, inside the projects you belong
to: it can read the folios, accept a quest, tick its objectives and leave a
note of what it did. [Connecting an agent](/lore/docs/agents-connecting) covers
other clients, API keys and the `lore` command for terminals and CI.

## Next

- [Quests](/lore/docs/plan-quests), then [Epics](/lore/docs/plan-epics) and
  [Releases](/lore/docs/plan-releases): planning beyond a single quest.
- [Dashboard](/lore/docs/project-dashboard): where the project stands, on one
  page.
- [Feedback](/lore/docs/plan-feedback): let your users file requests.
- [Apps and instances](/lore/docs/ship-instances): watch and deploy what you
  ship.
