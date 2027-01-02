# Repository

Each project can hold its git repository directly on Lore. You clone and push
it with plain git over HTTPS, and the `lore` command answers git when it asks
who you are, so nobody copies a token by hand. A new project can live on Lore
with no other git host; an existing repository can move in, or be copied in
from GitHub and kept up to date.

The repository needs the **Build** capability switched on in **Settings ▸
General ▸ Capabilities**. See [Capabilities](/lore/docs/project-capabilities).
With it on, Lore automatically creates the project's repository (with `main`
as its default branch) and **Code** joins the sidebar.

Its clone URL is:

```txt
https://<instance>/<project>.git
```

## The project's repository

With Build on, the Lore repository **is** the project's repository: there is
nothing to connect. Commit shas and the header's repository button open the
in-app code browser, and agent jobs clone and push with short-lived,
job-scoped git tokens that stop working the moment the job ends. **Settings ▸
General ▸ Repository** shows it, and it has no **Disconnect** while Build is
on. `lore repo connect --provider lore` is no longer needed: it says the
repository is already connected and changes nothing.

GitHub stays for a project whose code lives there: a project connected to
GitHub or GitLab keeps that connection when Build is turned on (see
[GitHub](/lore/docs/project-github)).

### Moving to Lore

A project connected to GitHub or GitLab moves its code to Lore in two steps:

1. Import the code from an up-to-date checkout, with `lore code import`
   ([below](#moving-a-repository-in)).
2. Click **Move to Lore** in **Settings ▸ General ▸ Repository**, or run
   `lore repo move-to-lore`.

Lore refuses the move while an agent job of the project is queued or running,
and while its repository does not hold the default branch's latest commit on
GitHub or GitLab yet: run `lore code import` again, then move. Once moved, the
external connection ends as a disconnect does (on GitLab, Lore removes its
webhook).

## Cloning and pushing

```bash
lore clone acme
cd acme
git push
```

`lore clone <project> [dir]` clones the project's repository and installs the
`lore` command as git's credential helper for that instance. From then on,
`git fetch`, `git pull` and `git push` work as with any other host.

The helper runs the `lore` you typed. When that one is later removed, for
instance with the project whose `node_modules` it was in, git runs the `lore`
on your `PATH` instead, and without one, `npx @alepha/lore`. A helper that an
older `lore` installed has no such fallback: run `lore login` again to replace
it.

In an existing checkout, `lore code remote --add` adds the project's repository
as a remote named `lore`.

Members push; Viewers clone and read. Deleting the default branch is refused,
and so is a push to a repository over its size cap. A force-push that rewrites
the default branch's history is refused as well: pull, then push again. Other
branches still take one.

A push that moves the default branch to a commit Verify has not passed is
refused too, when the project has a `verify` command, in `lore.json` or as a
`package.json` script: see
[The default branch is protected](/lore/docs/build-ci#the-default-branch-is-protected).

A quest's branch `q/<id>` and an epic's branch `e/<n>` belong to that quest and
that epic, and Lore refuses a push to one, forced or not:

- when the project has no such quest or epic;
- when it is not in progress. Accept the quest first, then push: accepting an
  epic's first quest starts the epic;
- while it is in review or landing, since its work is being read or landed. A
  landing one that waits on a fix, its quest tagged `needs-answer`, takes a push
  again;
- to `q/<id>` when the quest belongs to an epic: push to the epic's `e/<n>`.

Deleting such a branch is always allowed, and a branch of any other name takes
a push whatever its quests' statuses.

### In CI

Lore's own CI needs no key to clone: each job checks the commit out with a
short-lived token of its own. On a protected run (a push to the default
branch, a tag, a scheduled run, or a manual dispatch on that branch
or a tag), that token may also **create
tags**, and nothing else: it cannot push a branch, move a tag or delete one.
Bay drops the checkout's credentials before the first step, so the token is in
the steps' environment as `LORE_GIT_TOKEN`:

```bash
git tag v1.2.0
git push "https://x-lore-token:${LORE_GIT_TOKEN}@lore.example.app/acme.git" v1.2.0
```

Any other CI sets `LORE_API_KEY` to an API key, and the credential helper
answers git with it. A key narrowed to **Clone and fetch repositories** and
**Push to repositories** is all a pipeline needs. A job's run key (see
[CI pipelines](/lore/docs/build-ci)) is not accepted by git.

## Browsing code

**Code** in the sidebar opens the project's repository (`/<project>/code`),
with its tabs: **Files**, **Commits**, **Branches**, **Tags** and, for a
repository with a `package.json`, **Dependencies**. **Clone**, at the end of the
tabs, holds the `lore clone` command, the HTTPS address and a zip of the branch
you are on.

**Go to file** (`⌘P`, or `Ctrl P`) opens any file of the repository from any of
these pages, by a few letters of its path. Type `#` and a quest's number to open
that quest's latest commit.

### Files

The repository's tree stays on the left while you read. Pick another branch or
tag from the menu above it. A dot marks what changed since the last tag, and one
button keeps only those files. A folder lists its files with the last commit
that touched each, and its `README` under them. Links and images of a `README`
stay in the repository, at the same branch.

A file shows its lines highlighted and numbered, with a thin band beside the
numbers: the stronger its colour, the newer the line. Point at the band to see
the commit a line came from and the quest behind it.

- **Select lines**: click a line number, then Shift-click another. The address
  carries them (`#L10-L20`), and a bar offers to copy the link, ask Lore about
  them or start a quest from them.
- **Blame** writes each line's commit, author and age beside it, in the same
  page, with a way to the blame before that commit. A long history answers its first lines at once and fills in the rest
  while the page is open.
- **Details**, on the right, says which quests the file's lines come from, and
  lights up a quest's lines when you pick it. Under them are the file's latest
  commits, and **All commits** opens the rest. **Outline** lists what the file
  declares.
- **More** copies a permalink, which swaps the branch for the commit it points
  at, so the link keeps showing the same lines after the branch moves. It also
  opens the raw file or downloads it.
- A Markdown file opens rendered, with **Code** beside **Preview**.

### Commits

The branch's history by day, newest first, or a file's or a folder's own.
Commits that landed together are joined, with the result of their
Verify. Tags and deployed commits show where they sit in the history. Keep only
people's commits, bots' commits or one kind of change with the filters above the
list.

A commit's page shows its message, its parents and every file it changed in one
scroll, beside the tree of those files. Read the changes **Unified** or
**Split**. **About this commit**, on the right, shows the quest it was for with
its objectives, the bot session that wrote it, and where it is now: which
release has it, and which environments run it.

### Branches

Branches are grouped by what they are for: the default branch, **Landing**
(`lore/land`, where Lore stacks and verifies the branches it is about to land),
epics, quests, runs, and the others. Each shows its quest or epic, how far it is ahead of and
behind the default branch, and the bot working on it. Find one by its name, or
by a quest's title or number.

A branch whose work is on the default branch already is marked **Landed**, and a
member who pushes can delete all of those at once. The default branch is never
deleted.

**Compare** shows what one branch has since it left another,
`/compare/main...feature`: its commits, the quests they are for, and their diff.

### Tags

Each tag lists what it brought since the one before it, with its release notes
when the release is in Lore. **Unreleased**, at the top, is what the default
branch has since the last tag.

A `.git` URL opened in a browser lands on its repository's page.

### Dependencies

The tab is there when the default branch has a `package.json` at its root. The
number beside it counts the packages that are behind npm, and the source you
vendor when it is behind too.

Every package is on one list, whichever `package.json` asks for it:

| Column         | What it holds                                                     |
| -------------- | ----------------------------------------------------------------- |
| **Current**    | the installed version, with its `^` or `~`                        |
| **Range**      | the newest version a `^` on it accepts, when there is a newer one |
| **Latest**     | the newest version, when that range leaves it out: a new major    |
| **Behind for** | how long ago the first newer version came out                     |
| **Used in**    | the first `package.json` that asks for it, and how many others do |

Under `0.x`, a new minor counts as a major, since it may break.

- **The buttons on the left** keep what is behind, in range, out of range, up to
  date, or not checked. The toolbar filters by name, `package.json` and type.
- **Select a package** to see which `package.json` files ask for it, with what
  range, what pins it, and the releases it missed.
- **Copy command**, in a package's menu or for the ones you tick, copies the
  command that moves them to their latest version with the repository's package
  manager.
- **Create quest**, in the same places, starts a quest filled in with the
  packages, their versions and where each is used.
- **Prompts**, in the toolbar, runs a prompt pinned to this page.
  **Dependency update** and **Vendor sync** are there from the start.

**A source you vendor.** When the repository holds a `.vendor/vendor.json`,
which `alepha vendor sync` writes, the list has one more line for it, first
while it is behind:

| Package           | Current | Latest  | Behind for  |
| ----------------- | ------- | ------- | ----------- |
| Alepha (vendored) | f13d153 | 805f248 | 105 commits |

- **Latest** is what the project follows: the last commit of its branch
  (`latest`), the newest release (`release`), or, for a project on an exact
  version, the newest release out.
- It counts as **In range** when the next `alepha vendor sync` moves it, and as
  **Latest** when the project is on an exact version and a newer release is out.
  A project that follows the releases and is already ahead of the newest one is
  up to date.
- Select it to see the packages it covers, and the commits or the releases it
  missed.
- **Copy command** gives the `alepha vendor sync` command.
- Only a public repository on github.com is checked, and only in the folder
  `.vendor`.

What only a `package.json` under `.vendor` asks for is not listed: those
packages move with the source, and editing one of these files stops the next
sync. Yarn, pnpm and Bun edit them when they update a package, so **Copy
command** then also puts them back.

The installed versions come from the lockfile: `yarn.lock`, `bun.lock`,
`pnpm-lock.yaml` or `package-lock.json`. Bun's older binary `bun.lockb` is not
read. Only direct dependencies are listed, not the ones they bring.

Lore checks every repository each night, and after a push to its default
branch. **Check now** asks npm again, at most once every five minutes, and the
vendored source's repository when it was last read over ten minutes ago.

**What leaves your server**: the names of the packages, sent to
`registry.npmjs.org`, and, when the repository vendors a source, a request to
`github.com` for that source's own public address. Nothing of your project goes
with either. A package from another registry is
never sent: it is listed under **Not checked**. Lore knows about that registry
from the repository's own files (`.npmrc`, `.yarnrc.yml`, `.yarnrc`,
`pnpm-workspace.yaml`, `bunfig.toml`) or from the lockfile. A registry set only on a developer's
machine or in CI is not known to Lore.

### Limits

A file over 1 MiB, or a binary one, is named and downloaded rather than shown.
A diff lists at most 1,000 files, loads them as you reach them, and shows a
file's changes only up to 256 KiB or 5,000 lines a side; a lockfile or a
minified bundle is folded until you open it. Blame takes files up to 256 KiB or 5,000 lines, and walks
200 commits back at most: lines older than that say so.

History, the last commits of a folder and blame come from an index Lore keeps
of every pushed commit. A repository pushed before it existed, or a very large
push, is indexed in the background: the pages say **Indexing history…** until
it has caught up.

## A commit names a quest

A pushed commit whose message names a quest, `#Q123`, is recorded on that
quest's commit list, by whoever pushed it. Nothing else is needed: no hook, no
CI step. A commit the quest already lists is not added twice, even when it
was recorded under a shorter sha.

Only commits that reach an existing branch count. Pushing a new branch records
nothing until its commits land on a branch that already existed, and an import
(below) records nothing at all. Every push appears in the project's activity.

## Moving a repository in

`lore code import` pushes a checkout into the project's repository: the
default branch first, then the other branches and the tags. It needs no access
to the old host, so it works from any clone.

```bash
git clone https://github.com/acme/api.git
cd api
lore code import
```

Large histories are sliced by byte budget (60 MiB per push by default, halving
automatically if a proxy answers HTTP 413) so imports pass through reverse
proxies and tunnels reliably. Run it again after an interruption: it reads what
the repository already holds and carries on.

### Keeping a copy of GitHub

A repository whose home stays on GitHub can still have a copy on Lore, so the
`lore` command and Lore itself can read it. Import it once as above, then add
a step to the pipeline that runs after each merge:

```bash
git push https://<instance>/<project>.git "$GITHUB_SHA:refs/heads/main"
```

Push the commit as it is, never with `--force`: without it, git itself
refuses a push that would rewrite the copy's history.

## Backups and automatic hydration

After pushes (debounced) and on a daily sweep, Lore writes each repository as a
git bundle into its object storage, keeping the last seven backups. A busy hour
can replace all seven, so the nightly sweep also keeps one bundle per repository
per day, for 30 days. A repository nobody pushes to always keeps at least one.

Deleting a project deletes its seven recent bundles. Its daily ones stay until
their 30 days end, so a repository deleted by mistake can still be brought back.
They are under `code-backup-daily-<id>/`, in the same storage or in
[a bucket of their own](/lore/docs/start-self-hosting#daily-repository-backups).

A bundle is one file `git clone` reads, so a repository comes back without a
running Lore:

```bash
git clone code-backup.bundle restored
cd restored
lore code import
```

When a repository is missing from local disk (for example after moving to a new
host), Lore automatically hydrates it atomically from the latest stored bundle
on first read or push. See [Self-hosting](/lore/docs/start-self-hosting).

## From the command line

| Command                              | What it does                                                      |
| ------------------------------------ | ----------------------------------------------------------------- |
| `lore clone <project> [dir]`         | Clone the project repository, with the credential helper          |
| `lore code remote`                   | Print the clone URL; `--add` adds it as a remote of this checkout |
| `lore code import`                   | Push this checkout into the project's repository                  |
| `lore repo move-to-lore`             | Switch a GitHub or GitLab project to its Lore repository          |
| `lore code tree [path]`              | A folder at a branch, tag or commit                               |
| `lore code cat <path>`               | A file, numbered, 200 lines at a time                             |
| `lore code log [path]`               | The history, of one file or folder if given                       |
| `lore code show <sha>`               | One commit, its quests and the files it changed                   |
| `lore code diff <from>..<to> [path]` | The changed files, or one file's diff                             |
| `lore code blame <path>`             | Each line's commit and quest                                      |

In a checkout of a Lore repository, the read commands find the project from its
`lore` remote, so `lore code blame src/app.ts` needs no flag. Elsewhere,
`--project` names it, and `--ref` picks a branch, tag or commit.

The full list is in [The lore CLI](/lore/docs/reference-cli#code).

## From an agent

An agent reads code without a checkout: `code_tree`, `code_file`, `code_log`,
`code_commit`, `code_diff` and `code_blame`, the six commands above. A file and
a blame answer 200 lines at a time; a diff answers its files first and one
file's changes when asked. See [MCP tools](/lore/docs/reference-mcp-tools).
