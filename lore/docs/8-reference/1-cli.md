# The lore CLI

`lore` is Lore's command-line client. It signs in to an instance, reads and
writes a project's quests, epics, folios and feedback, and builds, pushes and
deploys apps from a laptop or a CI job. This page lists every command with the
flags it takes; `lore <command> --help` prints the same list with a sentence
for each flag.

## Install

```bash
npm i -g @alepha/lore
lore --help
lore --version
```

`lore --version` (or `-v`) prints the version alone, so
`VERSION=$(lore --version)` holds just the number.

A project that already depends on `@alepha/lore` can run `yarn lore ...`
without the global install.

## Signing in

| Where                    | How                                                                                   |
| ------------------------ | ------------------------------------------------------------------------------------- |
| A machine with a browser | `lore login <url>`, then approve the code it prints. `lore logout` forgets the login. |
| CI, or anything headless | Set `LORE_URL` to the instance and `LORE_API_KEY` to an API key.                      |

`lore whoami` prints the instance, the project and the account a command would
use, and what named the first two.

`LORE_API_KEY` is sent only to the instance `LORE_URL` names, or to the
default one: with a key set
and the instance coming from `lore.json` or the last login, a command
refuses rather than hand the key to a host a repository chose. `alepha deploy`
is the exception, since it already runs the repository's own code.

`LORE_API_KEY` wins over a stored login. With neither, a command fails and says
how to fix it: it never starts a login by itself, and `lore login` refuses to
run in CI, where nobody could approve the code.

See [how agents and the CLI connect](/lore/docs/agents-connecting) for where an
API key comes from, how long a login lasts and how to revoke one.

## Choosing the instance

Every command looks for the instance in this order:

1. the `LORE_URL` environment variable;
2. the instance the nearest `lore.json` names: its `project`'s address, or
   its `url`;
3. the last `lore login <url>`;
4. `https://lore.alepha.app`.

`alepha deploy` reads the first two, `lore({ url })` in `alepha.config.ts` and
the default, never the last login, and prints the instance it deploys to.

## Choosing the project

Every command that works inside a project looks for it in this order:

1. `--project <slug>` (or `-p`);
2. the `LORE_PROJECT` environment variable;
3. the nearest `lore.json`, found by walking up from the current
   directory;
4. the `name` in the repository's `package.json`, slugified (`@acme/app` is
   `acme-app`).

So a repository whose package is named like its project needs no file and no
flag. In a repository with several packages, the name is the root's. When Lore
has no project of that name, the error says which `package.json` it came from.

`alepha deploy` follows the same order, with `lore({ project })` in
`alepha.config.ts` after `LORE_PROJECT`.

`lore.json` is for a project with another name, or on another instance. It is written by `lore project link <slug>` and
`lore project create <name>`. It names the project by its address, the URL
its page has in your browser, which names the instance too:

```json
{ "project": "https://lore.example.com/acme" }
```

An instance served under a path works the same way
(`https://example.com/lore/acme`). The project can also be a bare slug, with
the instance in `url` or left to the steps above:

```json
{ "project": "acme", "url": "https://lore.example.com" }
```

`lore project link` keeps the form the file already uses, and writes the
address form in a new file when you named the instance (`LORE_URL`, a parent
`lore.json` or `lore login`). A `url` naming another instance than the
`project` beside it, or an address with a query or a fragment, stops the
command with a message naming the file. `LORE_PROJECT` still wins for the
project, and `LORE_URL` for the instance.

Before 1.4.0 the file lived at `.alepha/lore.json`. That path is deprecated
and still read in a directory with no `lore.json`, with a warning on stderr
to move it (`git mv .alepha/lore.json lore.json`); where both exist,
`lore.json` wins. `lore project link` writes `lore.json` and carries the old
file's keys over, leaving the old file for you to delete.

The same file holds the project's checks, which Lore reads from the default
branch of its repository rather than the command: `setup`, `verify` and
`cache` (see [CI pipelines](/lore/docs/build-ci)).

## Conventions

- **Names follow the [MCP tools](/lore/docs/reference-mcp-tools).** The agent
  tool `quest_create` is `lore quest create`, and every tool but
  `host_jobs` has its command. Three subjects are plural here: `lore apps`,
  `lore artifacts` and `lore releases`. The CLI also does what no tool does:
  uploading a file, building and pushing an app, adding an account, buying a
  server, and managing secrets and registries.
- **Flags left out of the tables.** Every command that works inside a project
  takes `--project` (`-p`), and most take `--output`. The tables below list
  the others.
- **Output** is human-readable by default. `--output json` prints JSON for
  scripts on the commands whose `--help` lists it: the planning commands, the
  machines and most reads, but not `lore deploy` or `lore secrets`, for
  instance. Logs go to standard error, so piping the output stays clean; a
  command that only logs, like `lore secrets list`, leaves standard output
  empty.
- **A delete needs `--yes`**, and refuses without it rather than prompting: a
  script has nothing to answer with. Two commands do ask in a terminal, and
  `--yes` answers for a script: `lore stack destroy` and `delete`.
  `lore project delete`, `lore apps destroy` and `lore artifacts delete` want a
  name typed again in `--confirm` instead.
- **Long text** (descriptions, folio content, comments, a rule's JSON) can be
  read from a file with `@file`, or from standard input with `@-`, on the flags
  whose help says so.
- **References.** A quest is `12`, `Q12` or `'#Q12'` (quoted, or the shell
  treats `#` as a comment). The same goes for an epic (`45`, `E45`), a folio
  (`F12`), a feedback item (`P120`), an error (`B12`), a directory (`D12`) and
  a folio's attachment (`A12`). The exceptions take the bare number:
  `--quest` and `--folio` on `lore attachments push`, and `--directory` on
  `lore folio create` and `update`.
- **Repeatable flags.** A flag marked _repeatable_ is passed once per value:
  `--tag bug --tag api`.
- **Exit codes.** `0` success, `1` failure (including a partial write), `3` not
  signed in, `4` not allowed. A credential Lore rejects (expired or revoked) is
  `3` and a refused permission is `4`, except on the build, push and
  release-job commands, which exit `1` for both: `lore deploy`,
  `lore apps build`, `redeploy` and `destroy`, `lore secrets`,
  `lore artifacts push` and `push-image`, `lore attachments push`,
  `lore quality push`, and `lore releases check`, `cut`, `publish` and
  `changelog` (without `--frozen`).

## Environment variables

| Variable       | What it does                                                                                                                      |
| -------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| `LORE_API_KEY` | The API key to authenticate with. Takes precedence over `lore login`.                                                             |
| `LORE_URL`     | The instance, e.g. `https://lore.example.com`. Wins over `lore.json`, the last `lore login` and `https://lore.alepha.app`.        |
| `LORE_PROJECT` | The project, when `--project` is not given.                                                                                       |
| `LORE_APP`     | The app, for app commands, when `--app` is not given. Defaults to the name in `package.json`, slugified.                          |
| `LORE_ENV`     | The environment, for the deploy commands, when `--env` is not given. Without either, an app with exactly one environment uses it. |

## Projects

| Command                                 | What it does                                                                                                                                                          | Flags                                                          |
| --------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------- |
| `lore project list`                     | The projects you are a member of, by slug.                                                                                                                            |                                                                |
| `lore project info`                     | One project: your rank and permissions in it, its areas, and its members.                                                                                             |                                                                |
| `lore project context`                  | Orient yourself: areas, your quests, open epics, releases, the folio index and the pinned folios.                                                                     | `--all-epics`, `--limit` (folios indexed: default 30, max 200) |
| `lore project activity`                 | What happened since a timestamp, oldest first, your own events included.                                                                                              | `--since` (required), `--limit` (default and max 100)          |
| `lore project report [section]`         | One [Reports](/lore/docs/project-reports) section, always as JSON. `overview` by default.                                                                             | `--days` (the period, default 30)                              |
| `lore project create <name>`            | Create a project and link the current directory to it. No `lore.json` is written where `package.json` already has its name.                                           | `--no-link`                                                    |
| `lore project link <slug>`              | Link the current directory to an existing project.                                                                                                                    | `--force` (replace a link to another project)                  |
| `lore project icon [file]`              | Print the project's icon, or set it from a JPEG, PNG, GIF or WebP file of 2 MB at most. Square and 256 pixels wide is enough.                                         | `--clear` (remove it)                                          |
| `lore project merge`                    | Merge one project into another, owners only. A dry run unless `--no-dry-run`: read the plan first. The source is left empty.                                          | `--source`, `--target` (both required), `--no-dry-run`         |
| `lore project delete <slug>`            | Delete a project you own, with everything in it. This cannot be undone.                                                                                               | `--confirm <slug>` (required)                                  |
| `lore project capability list`          | Every capability, whether the project has it on, and each option.                                                                                                     |                                                                |
| `lore project capability enable <key>`  | Turn a capability on, or change its options. Options not named keep their value; an off capability starts from its default options. Owner only (`capability:manage`). | `--option name` (on) or `--option name=false`, repeatable      |
| `lore project capability disable <key>` | Turn a capability off. Its data is hidden, never deleted. Owner only.                                                                                                 |                                                                |

The sections of `lore project report` are `summary`, `flow`, `backlog`,
`planning`, `support`, `knowledge`, `delivery` and `team`.

`lore project create` makes a project with the **Ship**
capability only, its **Deploy apps** option on and **Track apps** off. Turn on
the rest with `lore project capability enable` or in the project's settings:
see [Capabilities](/lore/docs/project-capabilities).

`lore project delete` prints what goes with the project first (its quests,
folios and deployed copies), whether `--confirm` matches or not. There is no
`--yes`: the slug is typed twice. Nothing running on a machine is stopped.

## Dashboards

A project's [dashboards](/lore/docs/project-dashboard) and their cards. Reading
needs membership; changing a dashboard needs `project:update`, as on the page.
Every command takes `--dashboard <id>`, as `lore dashboard list` prints it;
none means the project's first.

| Command                        | What it does                                                                                      | Flags                                                                                                                                                                                |
| ------------------------------ | ------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `lore dashboard list`          | The project's dashboards, in order.                                                               |                                                                                                                                                                                      |
| `lore dashboard metrics`       | The metrics a card can show, the scopes each accepts, its default filters and what it needs.      |                                                                                                                                                                                      |
| `lore dashboard cards`         | A dashboard's stored cards, in grid order. Empty while the first one shows the default dashboard. | `--dashboard`                                                                                                                                                                        |
| `lore dashboard add <metric>`  | Add a card at the end of a dashboard, on the project unless a scope flag narrows it.              | `--app` (names or sigil ids, comma-separated), `--epic`, `--release`, `--viewer`, `--filters` (JSON, or `@file`), `--size` (1 to 6), `--height` (1 or 2), `--section`, `--dashboard` |
| `lore dashboard update <card>` | Change a card; what is not given is left alone.                                                   | `--metric`, and the flags of `add` but `--dashboard`                                                                                                                                 |
| `lore dashboard remove <card>` | Remove a card.                                                                                    |                                                                                                                                                                                      |
| `lore dashboard reorder <ids>` | Put a dashboard's cards in a new order: every card id, comma-separated.                           | `--dashboard`                                                                                                                                                                        |

For example, a unique-visitors card for one app:
`lore dashboard add uniqueVisitors --app docs`.

The metric `card` is a [Bot card](/lore/docs/project-dashboard#bot-cards), whose
content is its filters:
`lore dashboard add card --filters '{"card":{"v":1,"title":"CI","blocks":[{"type":"text","text":"All green."}]}}'`.
`add` prints its id, and
`lore dashboard update <card> --filters '...'` with the whole card refreshes it.
A longer card reads better from a file: `--filters @card.json`, or `@-` for stdin.
The first card added to a dashboard that still shows the default one keeps the
cards on screen: they are stored with it.

## Quests

| Command                            | What it does                                                                                                                                                         | Flags                                                                                                                                                                                                                                                      |
| ---------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `lore quest list`                  | Quests, newest-updated first. Drafts and shelved quests are left out unless `--status` names them; `--epic` lists that epic's drafts too.                            | `--status`, `--tag`, `--epic` (all repeatable), `--loose` (under no epic), `--search` (in titles), `--assignee` (`me`, `none`, `agent` or a member), `--limit` (default 20, max 100), `--offset`                                                           |
| `lore quest get <ref>`             | One quest: its fields, description, objectives with their ids, and discussion.                                                                                       |                                                                                                                                                                                                                                                            |
| `lore quest create`                | Create a quest, optionally filed into an epic and accepted in the same run, or as a draft.                                                                           | `--title`, `--area`, `--priority` (all required); `--description`, `--size`, `--tag`, `--objective` (both repeatable), `--epic`, `--accept`, `--assignee`, `--draft`, `--depends-on`, `--due-at`, `--feedback`, `--release`                                |
| `lore quest update <ref>`          | Change a quest.                                                                                                                                                      | `--title`, `--description`, `--area`, `--priority`, `--size`, `--tag`, `--epic`, `--depends-on`, `--due-at`, `--objectives`, `--completion-message`, `--feedback`, `--release`, `--expected-updated-at`                                                    |
| `lore quest accept <ref>`          | Start the quest. An unassigned one is assigned to you; one assigned to somebody else is refused.                                                                     | `--branch` (the branch it is worked on, when several quests share one)                                                                                                                                                                                     |
| `lore quest ready <ref>`           | Mark a draft in no epic ready: it becomes todo and can be accepted. An epic's quests become ready with their epic.                                                   |                                                                                                                                                                                                                                                            |
| `lore quest draft <ref>`           | Mark a todo quest in no epic as a draft, not ready to be taken. An epic's quests follow their epic.                                                                  |                                                                                                                                                                                                                                                            |
| `lore quest objective set <ref>`   | Tick an objective of a quest in progress.                                                                                                                            | `--objective <id>` (required), `--no-completed` (untick it)                                                                                                                                                                                                |
| `lore quest comment add <ref>`     | Comment on a quest. An `@handle` reaches that member's inbox.                                                                                                        | `--body` (required), `--as <name>` (marks it as written by an agent)                                                                                                                                                                                       |
| `lore quest commit add <ref>`      | Record a commit on a quest, a completed one included.                                                                                                                | `--sha` (required), `--message`, `--repo`                                                                                                                                                                                                                  |
| `lore quest usage add <ref>`       | Record what working a quest cost. With no figures, measures it from this session's own agent log, one entry per model since the quest was accepted.                  | `--agent`, `--session`, `--since`, `--dry-run`; with figures: `--source` (required), `--model`, `--input-tokens`, `--output-tokens`, `--cache-read-tokens`, `--cache-write-tokens`, `--requests`, `--turns`, `--duration-sec`, `--cost-usd`, `--cost-kind` |
| `lore quest hold <ref>`            | Put a quest on hold. The reason is posted to its discussion; with `--until` the hold lifts on its own on that date.                                                  | `--reason` (required), `--until`                                                                                                                                                                                                                           |
| `lore quest unhold <ref>`          | Lift a hold: the quest gets its previous status back.                                                                                                                |                                                                                                                                                                                                                                                            |
| `lore quest shelve <ref>`          | Set a quest aside without deleting it; an accepted one is unassigned in the same step.                                                                               |                                                                                                                                                                                                                                                            |
| `lore quest unshelve <ref>`        | Bring a shelved quest back: todo, or draft if it was a draft before.                                                                                                 |                                                                                                                                                                                                                                                            |
| `lore quest assign <ref> <member>` | Assign a quest to a member, by handle or user id: a todo quest stays todo, theirs to start.                                                                          |                                                                                                                                                                                                                                                            |
| `lore quest unassign <ref>`        | Send a quest back to todo, nobody's.                                                                                                                                 | `--keep-assignee` (only stop it)                                                                                                                                                                                                                           |
| `lore quest reminder set <ref>`    | Set or clear your reminder on a quest you hold.                                                                                                                      | `--interval` (`daily`, `weekly`, `monthly` or `off`)                                                                                                                                                                                                       |
| `lore quest complete <ref>`        | Complete a quest in progress whose objectives are all ticked or waived.                                                                                              | `--message`, `--commit <sha>`, `--waive <id>=<reason>` (both repeatable)                                                                                                                                                                                   |
| `lore quest review <ref>`          | Ask for a review of a quest in progress: it moves to Review.                                                                                                         | `--message` (a note for the reviewer, posted to the Discussion)                                                                                                                                                                                            |
| `lore quest approve <ref>`         | Approve a quest in review: it is Landing while its branch has not landed, else Completed. Refused to an agent job.                                                   | `--message` (the completion summary)                                                                                                                                                                                                                       |
| `lore quest request changes <ref>` | Send a quest in review back to In progress.                                                                                                                          | `--reason` (required, posted to the Discussion)                                                                                                                                                                                                            |
| `lore quest landed <ref>`          | Mark a landing quest landed, or every landing quest of an epic (`E3`): its work reached the default branch without Lore landing its branch. Refused to an agent job. |                                                                                                                                                                                                                                                            |
| `lore quest delete <ref>`          | Delete a quest for good. To keep the record, shelve it.                                                                                                              | `--yes` (required)                                                                                                                                                                                                                                         |
| `lore quest tags`                  | The tags the project's quests use.                                                                                                                                   |                                                                                                                                                                                                                                                            |
| `lore area delete <name>`          | Delete an empty area by its exact name. One that holds quests is refused, with how many.                                                                             |                                                                                                                                                                                                                                                            |
| `lore quest attachment get <ref>`  | Read a file attached to a quest. Text is printed; `--out` saves anything.                                                                                            | `--attachment <id>` (required, as `lore quest get` lists it), `--out <path>`                                                                                                                                                                               |

Worth knowing about the values:

- `--status` is `draft`, `todo`, `in_progress`, `review`, `on_hold`,
  `landing`, `completed` or `shelved`.
- `--draft` files work that is not to be taken now. It is refused with
  `--accept`, and with an `--epic` that is not a draft; into a draft epic, a
  quest is a draft without it.
- `--priority` is `optional`, `low`, `medium` or `high`. `--size` runs from `1`
  (XS) to `5` (XL) and defaults to `3`.
- `--waive` closes an objective that was **not** done, with the reason. An
  objective that was done is ticked with `lore quest objective set`.
- `--accept` on `lore quest create` that is refused leaves the quest created
  and exits `1`.

On `lore quest update`, a flag replaces what was there:

- `--tag` replaces the whole set: pass every tag to keep, or `'[]'` to clear
  them.
- `--objectives` takes the whole list as JSON, to reword or reorder it. Carry
  the id of each objective that survives.
- `--epic 0` takes the quest out of its epic, `--depends-on 0` clears the
  dependency and `--feedback 0` unlinks the feedback item.
- An empty string clears `--due-at`, `--completion-message` and `--release`.
  With `--epic`, a quest whose release is cleared takes the epic's.
- `--expected-updated-at` takes the `updatedAt` of your last read: an edit
  that landed since is refused rather than overwritten.

See [Quests](/lore/docs/plan-quests) for the statuses and rules behind these.

## Epics

| Command                         | What it does                                                                                       | Flags                                                                                   |
| ------------------------------- | -------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| `lore epic list`                | Every epic, whatever its status.                                                                   |                                                                                         |
| `lore epic get <ref>`           | One epic: status, progress, plan, folios, open review blockers and questions, and log.             |                                                                                         |
| `lore epic create`              | Create an epic, as a draft: its quests are drafts until it is marked ready.                        | `--title` (required), `--description`, `--depends-on`                                   |
| `lore epic update <ref>`        | Change an epic's title, plan or predecessor.                                                       | `--title`, `--description`, `--depends-on` (`0` clears it)                              |
| `lore epic set status <ref>`    | Set an epic to draft or ready, and its quests nobody took with it. The other statuses follow.      | `--status draft` or `--status ready` (required)                                         |
| `lore epic shelve <ref>`        | Set an epic and its open quests aside.                                                             |                                                                                         |
| `lore epic unshelve <ref>`      | Bring a shelved epic back with the quests its shelving took: in progress if started, else a draft. |                                                                                         |
| `lore epic delete <ref>`        | Delete a draft, ready or shelved epic **and every quest in it**, for good.                         | `--yes` (required)                                                                      |
| `lore epic review create <ref>` | File a review of a draft or ready epic: its blockers, questions, decisions and changes.            | `--items` (required: a JSON array, usually `@file` or `@-`), `--summary`                |
| `lore epic review answer <ref>` | Record the owner's answer to one review item.                                                      | `--item <number>` (required), then one of `--answer`, `--suggestion <index>`, `--waive` |
| `lore epic export <ref>`        | Save the epic, its quests and the folios it files as a zip of Markdown files.                      | `-o` (default `E<number>.zip`)                                                          |

See [Epics](/lore/docs/plan-epics), and
[Reviewing an epic](/lore/docs/plan-epics#reviewing-an-epic) for what a review
holds.

## Releases

Every command names its release by `--tag` (`-t`), byte for byte.

Four commands serve a release job:

| Command                   | What it does                                                                                  | Flags                                                                                                                |
| ------------------------- | --------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| `lore releases check`     | Fail when the open release with this tag still has unfinished quests.                         | `--tag` (required)                                                                                                   |
| `lore releases changelog` | Print that release's changelog as Markdown.                                                   | `--tag` (required), `--frozen`                                                                                       |
| `lore releases cut`       | Bump `package.json`, prepend the notes to `CHANGELOG.md`, commit and tag. All of it is local. | `--bump major`, `minor` or `patch` (required), `--notes <file>`, `--env-file <file>` (appends `VERSION=x.y.z` to it) |
| `lore releases publish`   | Publish the release with this tag, when there is one.                                         | `--tag` (required), `--title`                                                                                        |

`lore releases changelog --frozen` prints a release's changelog as Lore holds
it, open or published. Without it the command serves a release job, and
refuses a published or incomplete release.

The others manage the release's own record:

| Command                     | What it does                                                                             | Flags                                                                                                                                        |
| --------------------------- | ---------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| `lore releases list`        | Every release: draft, open and published.                                                |                                                                                                                                              |
| `lore releases get`         | One release, with the epics and quests attached to it.                                   | `--tag` (required)                                                                                                                           |
| `lore releases create`      | Create a release. Several can be open at once, and a new one is never the default.       | `--tag` (required), `--title`, `--description`, `--target-date`, `--depends-on`, `--draft`                                                   |
| `lore releases update`      | Edit, open or draft a release.                                                           | `--tag` (required), `--new-tag`, `--title`, `--description`, `--target-date`, `--depends-on` (empty clears either), `--draft` / `--no-draft` |
| `lore releases attach`      | Put an epic or a quest in a release. An epic carries its quests.                         | `--tag` (required), `--epic` or `--quest`                                                                                                    |
| `lore releases detach`      | Take an epic or a quest out. An epic takes the quests that followed it.                  | `--tag` (required), `--epic` or `--quest`                                                                                                    |
| `lore releases set default` | Choose the release that work filed without one lands in. A published release is refused. | `--tag`, or `--clear`                                                                                                                        |
| `lore releases delete`      | Delete a release. What is in it is detached, never deleted.                              | `--tag`, `--yes` (both required)                                                                                                             |

Two of these lose something:

- `--new-tag` moves the release's URL and breaks every link already shared.
  There is no redirect.
- `lore releases delete` on a published release also deletes its frozen
  changelog and counts, which exist nowhere else.

See [Releases](/lore/docs/plan-releases) for how these fit in a release job.

## Folios

| Command                              | What it does                                                                                      | Flags                                                                                                                                                                                                                               |
| ------------------------------------ | ------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `lore folio list`                    | Folios, pinned first, then newest-updated.                                                        | `--epic`, `--search` (title or text), `--limit` (default 20, max 100), `--offset`                                                                                                                                                   |
| `lore folio search <query>`          | The folios that match, each with a snippet around the match.                                      | `--limit` (default 10, max 50)                                                                                                                                                                                                      |
| `lore folio get <ref>`               | One folio: its summary and Markdown content.                                                      | `--links` (what it references, and what references it)                                                                                                                                                                              |
| `lore folio download <ref>`          | Download a file folio's file.                                                                     | `-o` (a file or a directory, default the current one)                                                                                                                                                                               |
| `lore folio create`                  | Create a folio, optionally in a directory and under an epic.                                      | `--title`, `--summary` (required), `--content` (required for text, `@file` works); `--file` (a file of any kind, `--title` then optional); `--type table` with `--column Name:type` (repeated); `--directory`, `--epic`, `--pinned` |
| `lore folio update <ref>`            | Change a folio. Omitted flags stay as they are.                                                   | `--title`, `--summary`, `--content`, `--directory` (`0` is the root), `--pinned` / `--no-pinned`, `--epic` (`0` out)                                                                                                                |
| `lore folio history <ref>`           | Its revisions, newest first. `--output json` carries their content.                               |                                                                                                                                                                                                                                     |
| `lore folio revert <ref>`            | Put a folio back to a revision. What it replaces stays in the history.                            | `--revision <id>` (required, from `lore folio history`)                                                                                                                                                                             |
| `lore folio delete <ref>`            | Delete a folio for good.                                                                          | `--yes` (required)                                                                                                                                                                                                                  |
| `lore folio row list <ref>`          | A table's rows, cells by column name.                                                             | `--where` (JSON filters, or `@file`), `--sort`, `--direction`, `--limit` (default 20, max 100), `--offset`                                                                                                                          |
| `lore folio row add <ref>`           | Add rows to a table.                                                                              | `--rows` (required, JSON; `@file` and `@-` work)                                                                                                                                                                                    |
| `lore folio row update <ref>`        | Change some cells of one row.                                                                     | `--row` (required), `--cells` (required, JSON, or `@file`), `--version`                                                                                                                                                             |
| `lore folio row delete <ref>`        | Delete rows of a table by number.                                                                 | `--rows 3,5` (required), `--yes` (required)                                                                                                                                                                                         |
| `lore folio column set <ref>`        | Change a table's columns, operations applied in order.                                            | `--operations` (required, JSON)                                                                                                                                                                                                     |
| `lore folio import <file.csv>`       | Create a table from a CSV file, or add its rows to one.                                           | `--into <ref>`, `--title`, `--summary`                                                                                                                                                                                              |
| `lore folio export <ref>`            | Print a table as CSV, or save a folio as Markdown: `F<n>.md`, or `F<n>.zip` with its attachments. | `--csv` or `--md` (one required), `-o` with `--md`                                                                                                                                                                                  |
| `lore folio attachment list <ref>`   | A folio's files, each with its number.                                                            |                                                                                                                                                                                                                                     |
| `lore folio attachment rename <ref>` | Rename a file, named by its own number. A name already taken gets a suffix.                       | `--name` (required)                                                                                                                                                                                                                 |
| `lore folio attachment delete <ref>` | Delete a file, named by its own number, and reclaim its storage.                                  | `--yes` (required)                                                                                                                                                                                                                  |

A pinned folio's whole content opens every `lore project context`, so pin
sparingly.

See [Folios](/lore/docs/remember-folios).

## Exports

| Command       | What it does                                                                                                                                                                                            | Flags                                                                                                                                    |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| `lore export` | Save a project's quests, epics and folios as a zip of Markdown files with a `manifest.json`, its quests as CSV, or each kind in its own format (`native`: quests and epics as CSV, folios as Markdown). | `--quests`, `--epics`, `--folios` (none means all), `--epic`, `--status`, `--area`, `--tag`, `--since`, `--format md\|csv\|native`, `-o` |

The export runs on the server; the command waits for it and saves the file,
by default `<project>-<date>.zip` in the current directory. `--output json`
prints the manifest instead of the line naming the file. What the reader may
not read, or a protected folio, is left out and listed in the manifest.

## Directories

| Command                        | What it does                                                 | Flags                                  |
| ------------------------------ | ------------------------------------------------------------ | -------------------------------------- |
| `lore directory list`          | What a directory holds. The root by default.                 | `--directory <ref>`                    |
| `lore directory create <name>` | Create a directory. A name already taken gets a suffix.      | `--parent <ref>` (the root by default) |
| `lore directory rename <ref>`  | Rename a directory. A name already taken gets a suffix.      | `--name` (required)                    |
| `lore directory move <ref>`    | Move a directory under another, or to the root.              | `--parent <ref>` (the root without it) |
| `lore directory delete <ref>`  | Delete a directory. One that is not empty needs `--cascade`. | `--yes` (required), `--cascade`        |

`--cascade` also deletes everything the directory holds: its folios, their
attachments and its directories.

## Attachments

```bash
lore attachments push ./chart.png --quest 1208
lore attachments push ./notes.pdf --folio 12 --name "Meeting notes.pdf"
lore attachments push ./receipt.png --run 41 --criterion C2
```

`lore attachments push <file>` puts one file per call onto a quest, a folio or
a use case run.

| Flag                  | What it does                                                                 |
| --------------------- | ---------------------------------------------------------------------------- |
| `--quest` / `--folio` | The target, by its bare number. One of these or `--run`.                     |
| `--run`               | A use case run, by the id `lore usecase run record` prints.                  |
| `--criterion`         | With `--run`: the criterion the file shows, such as `C2`.                    |
| `--step`              | With `--run`: the scenario step the file shows.                              |
| `--name`              | The name to store the file under. Defaults to the file's name on disk.       |
| `--type`              | The media type, such as `text/html`. Defaults to a guess from the extension. |

A folio adds a suffix to a name it already holds, and the command prints the
name it stored.

```bash
lore attachments pull reports-mockup.html --folio 12
lore attachments pull 4 --folio 12 --out ./mockups/
lore attachments pull chart.png --quest 1208 --out chart-before.png
```

`lore attachments pull <name>` downloads one file back: from a folio by its
name or its number (`lore folio attachment list` shows both), from a quest by
its name. It writes the file in the current directory under its own name, or
to `--out`, a file path or a directory, and prints where it put it. See
[Attachments](/lore/docs/remember-attachments).

## Feedback

| Command                              | What it does                                                                    | Flags                                                                             |
| ------------------------------------ | ------------------------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| `lore feedback list`                 | Feedback, newest first: the pending inbox unless `--status` says otherwise.     | `--status`, `--limit` (1 to 50, default 50), `--offset`                           |
| `lore feedback get <ref>`            | One item: its report, where it was made from, its files, quests and discussion. |                                                                                   |
| `lore feedback attachment get <ref>` | Read a file of an item or of one of its comments. Text is printed.              | `--attachment <id>` (required, as `lore feedback get` lists it), `--out`          |
| `lore feedback comment add <ref>`    | Comment on an item. The reporter reads it on their report, and can answer.      | `--body` (required), `--as <name>` (marks it as written by an agent)              |
| `lore feedback accept <ref>`         | Accept a pending item: the request is valid.                                    |                                                                                   |
| `lore feedback reject <ref>`         | Reject a pending item. The item stays, for the record.                          |                                                                                   |
| `lore feedback targets`              | The projects you belong to that accept feedback: where `submit` can file.       |                                                                                   |
| `lore feedback submit`               | File a feedback item, pending in the project's inbox.                           | `--title`, `--description` (both required), `--type`, `--tags a,b`, `--as <name>` |

`--status` is `pending`, `accepted`, `rejected` or `all`. Accepting creates no
quest: file one with `lore quest create --feedback <ref>`.

See [Feedback](/lore/docs/plan-feedback).

## Personas, use cases and requirements

The commands of Plan's Requirements option. See [Personas](/lore/docs/plan-personas),
[Use cases](/lore/docs/plan-use-cases), [Requirements](/lore/docs/plan-requirements),
[Tests and runs](/lore/docs/plan-verify) and [Traceability](/lore/docs/plan-traceability).

| Command                              | What it does                                                                     | Flags                                                                                                                                                                               |
| ------------------------------------ | -------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `lore persona list`                  | A project's personas.                                                            | `--kind`                                                                                                                                                                            |
| `lore persona get <ref>`             | One persona: who they are, their goals, their demo account and their discussion. |                                                                                                                                                                                     |
| `lore persona create`                | Create a persona, numbered `A<n>`.                                               | `--name` (required), `--kind`, `--role`, `--who`, `--goals`, `--frustrations`, `--alepha-role`, `--demo-account`, `--demo-seed`, `--environment-app`, `--environment-env`, `--area` |
| `lore persona update <ref>`          | Change a persona; omitted flags stay as they are.                                | as `create`                                                                                                                                                                         |
| `lore persona delete <ref>`          | Delete a persona; its number is never reused.                                    |                                                                                                                                                                                     |
| `lore persona comment add <ref>`     | Comment on a persona.                                                            | `--body` (required)                                                                                                                                                                 |
| `lore usecase list`                  | A project's use cases.                                                           | `--status`                                                                                                                                                                          |
| `lore usecase get <ref>`             | One use case: actors, steps, alternatives, criteria and covering epics.          |                                                                                                                                                                                     |
| `lore usecase create`                | Create a use case, as a draft.                                                   | `--title` (required), `--actor`, `--step`, `--alternative`, `--criteria`, `--priority`, `--preconditions`                                                                           |
| `lore usecase update <ref>`          | Change a use case; each list given replaces its own.                             | as `create`, `--status`                                                                                                                                                             |
| `lore usecase delete <ref>`          | Delete a use case; its number is never reused.                                   |                                                                                                                                                                                     |
| `lore usecase comment add <ref>`     | Comment on a use case.                                                           | `--body` (required)                                                                                                                                                                 |
| `lore usecase link epic <ref>`       | Make an epic cover a use case, or stop with `--no-linked`.                       | `--epic` (required), `--linked`                                                                                                                                                     |
| `lore usecase validate <ref>`        | Answer a use case's validation.                                                  | `--decision` (`validated` or `changes_requested`), `--note`                                                                                                                         |
| `lore usecase run record <ref>`      | Record a run: one result per criterion, where it ran, and a note.                | `--result` (`C1=passed,C2=failed:why`), `--by`, `--client`, `--app`, `--env`, `--note`                                                                                              |
| `lore requirement list`              | A project's requirements.                                                        | `--type`, `--priority`                                                                                                                                                              |
| `lore requirement get <ref>`         | One requirement: its criteria, covering epics, release, status and measure.      |                                                                                                                                                                                     |
| `lore requirement create`            | Create a requirement, numbered `S<n>`.                                           | `--statement` (required), `--type`, `--priority`, `--chapter`, `--paragraph`, `--source-folio`, `--source-anchor`, `--metric-*`                                                     |
| `lore requirement update <ref>`      | Change a requirement; omitted flags stay as they are.                            | as `create`, `--metric-clear`                                                                                                                                                       |
| `lore requirement delete <ref>`      | Delete a requirement; its number is never reused.                                |                                                                                                                                                                                     |
| `lore requirement set release <ref>` | Set the release a requirement ships in; its covering epics move with it.         | `--release` (required), `--confirm`                                                                                                                                                 |
| `lore requirement coverage`          | A release's readiness and the coverage gaps, or the whole project's.             | `--release`                                                                                                                                                                         |
| `lore criterion link`                | Say which requirement a use case's criterion verifies.                           | `--usecase`, `--key`, `--requirement` (empty to unlink)                                                                                                                             |

A measure takes `--metric-kind` (`vital`, `availability`, `latency` or `api`),
`--metric-threshold`, and as it needs `--metric-vital`, `--metric-percentile`,
`--metric-path`, `--metric-method`, `--metric-monitor`, `--metric-app`,
`--metric-env` and `--metric-window-days`. Run evidence is pushed with
`lore attachments push --run <id> [--criterion C2 | --step 3] <file>`.

## Chat

A project's chat rooms, for a script or a coding agent that reports into a
room. A private room you are not in does not exist here, as in the app.
`@name` in a message notifies that member; `@lore`, or a bot's name, in any case, asks
that bot, which answers in the room with your rights.

| Command                                | What it does                                                             | Flags                                                             |
| -------------------------------------- | ------------------------------------------------------------------------ | ----------------------------------------------------------------- |
| `lore chat room list`                  | The rooms you can see, open and private, with what is unread in each.    |                                                                   |
| `lore chat message list <room>`        | A room's latest messages, newest first, with the id each one replies to. | `--before <message id>`, `--limit` (1 to 100)                     |
| `lore chat message send <room> <text>` | Post a message as you.                                                   | `--reply-to <message id>`, `--silent` (a reply that pings nobody) |
| `lore chat attachment get <file>`      | Read a file attached to a message: text is printed.                      | `--out <path>` saves any file                                     |

## Bots

A project's bots: `@lore` and the personas the project made, with their
playbooks. Every member reads them; creating, editing and deleting one needs
the **Create, edit and delete the project's bots** permission (`bot:manage`).
See [Bots](/lore/docs/project-bots).

| Command                  | What it does                                                                             | Flags                                                                                                                                                                                       |
| ------------------------ | ---------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `lore bot list`          | The bots: the built-ins (`lore`, `runner`...) and the project's own.                     |                                                                                                                                                                                             |
| `lore bot get <name>`    | One bot, its persona and playbook included.                                              |                                                                                                                                                                                             |
| `lore bot create`        | Create a bot.                                                                            | `--name`, `--pre-prompt` (text, `@file.md` or `@-` for stdin), `--host`, `--agent-account`, `--model`, `--source read\|none`, `--tool` (once per tool it uses), `--sprite <name>`           |
| `lore bot update <name>` | Edit a bot: only the flags given change.                                                 | `--new-name`, `--pre-prompt`, `--host`, `--agent-account`, `--model` (empty for the default), `--source read\|none`, `--tool` (replaces the list; `'[]'` for every tool), `--sprite <name>` |
| `lore bot delete <name>` | Delete a bot: its past answers stay, its name is freed. A built-in bot is never deleted. |                                                                                                                                                                                             |
| `lore bot reset <name>`  | Reset a built-in bot to its defaults: its host, account, model, playbook and tools.      |                                                                                                                                                                                             |

| Command                         | What it does                                                                                                  |
| ------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| `lore session wake list [room]` | The pending wakes of your Agents sessions, or of one session: when each fires and the bot's note.             |
| `lore session wake cancel <id>` | Cancel a pending wake: the session is not woken.                                                              |
| `lore session wake in <room>`   | Wake a session in `--minutes` (1 to 1440), `--note` being what the woken turn reads.                          |
| `lore session wake on <room>`   | Wake a session when `--quest` changes status (or reaches `--status`) or an agent `--job` ends, with `--note`. |

## Notifications

Who is told when something changes in a project, and your own inbox. A
channel's URL is its credential: `lore channel` reads it from stdin with
`--url-stdin`, never from a flag, so it does not land in a shell history, and
prints a webhook's signing secret once. See
[Notifications](/lore/docs/project-notifications).

| Command                      | What it does                                                                                                       | Flags                                                                                                                                                           |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `lore event catalog`         | The events this project can emit, with what each needs and why an unavailable one is so.                           |                                                                                                                                                                 |
| `lore event list`            | The recent events, newest first, to check that one fired.                                                          | `--name`, `--subject`, `--limit` (1 to 100), `--offset`                                                                                                         |
| `lore subscription list`     | Who is notified of what, on which channel, and the project's channels (never a URL).                               |                                                                                                                                                                 |
| `lore subscription set [id]` | Notify a member (you by default) or a channel of an event, or mute, unmute or remove a row.                        | `--event`, `--filter`, `--member`, `--channel`, `--channels`, `--not-mine`, `--not-members`, `--verb`                                                           |
| `lore channel list`          | The project's channels: Inbox, Email, Phone, then its Discord and webhook channels.                                |                                                                                                                                                                 |
| `lore channel add`           | Add a Discord or webhook channel, the URL from stdin (a webhook's signing secret is printed once), or a chat room. | `--kind` (`discord`, `webhook` or `chat`), `--name` (required except with `chat`, whose channel is named after its room), `--url-stdin`, `--room` (with `chat`) |
| `lore channel update <id>`   | Rename a channel, or replace its URL from stdin.                                                                   | `--name`, `--url-stdin`                                                                                                                                         |
| `lore channel delete <id>`   | Delete a channel and every notification sent to it.                                                                | `--yes` (required)                                                                                                                                              |
| `lore channel rotate <id>`   | Give a webhook channel a new signing secret, printed once; the old one signs for 24 more hours.                    |                                                                                                                                                                 |
| `lore threshold get`         | The coverage and open-errors alert thresholds.                                                                     |                                                                                                                                                                 |
| `lore threshold set`         | Set or clear a threshold; `none` clears one.                                                                       | `--coverage-min`, `--open-errors-max`                                                                                                                           |
| `lore inbox list`            | Your inbox, newest first, across every project unless one is named.                                                | `--project`, `--unread`, `--limit` (1 to 100), `--cursor`                                                                                                       |
| `lore inbox read [id]`       | Mark one message read, or all of them.                                                                             | `--all`, `--project`                                                                                                                                            |
| `lore notifications get`     | Your notification preferences: email on or off, and the kinds you muted.                                           |                                                                                                                                                                 |
| `lore notifications set`     | Turn email on or off, mute or unmute kinds of message. Needs `lore login`: an API key is refused.                  | `--email` (`on` or `off`), `--mute`, `--unmute`                                                                                                                 |

## Errors and insights

| Command                        | What it does                                                                                        | Flags                                                                                                                                                                                                                         |
| ------------------------------ | --------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `lore error list`              | The inbox: one row per root cause, most widespread first. Open ones only by default.                | `--include-resolved`, `--type crash\|violation`                                                                                                                                                                               |
| `lore error get <ref>`         | One error whole: where it stands, the apps that reported it, its quest, its 30 days and its thread. |                                                                                                                                                                                                                               |
| `lore error comment add <ref>` | Comment on an error's thread.                                                                       | `--body` (required), `--as <name>` (marks it as written by an agent)                                                                                                                                                          |
| `lore error resolve <ref>`     | Close an error. A later report raises its count and reopens it.                                     |                                                                                                                                                                                                                               |
| `lore error reopen <ref>`      | Put a resolved or forwarded error back in the inbox, dropping its link to the quest.                |                                                                                                                                                                                                                               |
| `lore error forward <ref>`     | Turn an error into a new quest and close it, or link a quest already filed. One error, one quest.   | `--quest`                                                                                                                                                                                                                     |
| `lore insights read`           | Visitors, visits and views, Web Vitals and the error budget, for the project or one app.            | `--range`, `--from`, `--to`, `--grain`, `--app`, `--env`, `--segment`, `--traffic`, `--path`, `--entry`, `--exit`, `--referrer`, `--campaign`, `--country`, `--device`, `--browser`, `--os`, `--auth`, `--network`, `--limit` |

Before resolving an error, check `lore insights read --segment errors`: it is
what says whether the failure is still happening.

| Flag                 | Values                                                                                                                                                                                                                   |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `--range`            | `1d`, `7d` (the default), `30d`, `90d`, `12mo`, `thisMonth`, `lastMonth` or `thisYear`.                                                                                                                                  |
| `--from`, `--to`     | A custom window: the first and last day, `YYYY-MM-DD`, UTC. At most 400 days back.                                                                                                                                       |
| `--grain`            | `hour`, `day`, `week` or `month`: the timeline's bucket. By default hourly up to 2 days, daily up to 92, monthly beyond.                                                                                                 |
| `--app`, `--env`     | Read one deployed copy instead of the whole project. `--env` defaults to `production`.                                                                                                                                   |
| `--segment`          | `errors`, `vitals`, `analytics`. Repeatable; all three by default.                                                                                                                                                       |
| `--traffic`          | `all` (the default), `humans` or `bots`. It narrows analytics, never errors.                                                                                                                                             |
| `--path`             | One page, as the Analytics tab's filter: `--path /blog/first`. Every number and leaderboard follows, visitors included.                                                                                                  |
| `--entry` and others | The tab's other filters, by the value its leaderboard shows: `--entry`, `--exit`, `--referrer`, `--campaign`, `--country`, `--device`, `--browser`, `--os`, `--auth`, `--network`. Filters combine; none touches errors. |
| `--limit`            | Rows in each leaderboard, 1 to 100. The top 10 by default.                                                                                                                                                               |

See [Telemetry](/lore/docs/ship-telemetry).

## Quality

`lore quality push` sends the coverage and test totals of the last run to the
project's **Quality** report. It reads `coverage/coverage-summary.json` and
`coverage/test-results.json`, the two files `alepha test --coverage` writes.
`--branch` files the run under another branch than the checked-out one. See
[Quality](/lore/docs/project-quality).

## Code

A project's git repository on Lore, when **Build** is on. See
[Repository](/lore/docs/build-repositories).

| Command                              | What it does                                                                                                          |
| ------------------------------------ | --------------------------------------------------------------------------------------------------------------------- |
| `lore clone <project> [dir]`         | Clone the project's Lore repository and install `lore` as git's credential helper for that instance.                  |
| `lore code remote`                   | Print the clone URL; `--add` adds it as the `lore` remote of this checkout.                                           |
| `lore code import`                   | Push this checkout into the project's repository in byte-budgeted slices (`--max-mb`).                                |
| `lore code tree [path]`              | A folder at a revision (`--ref`).                                                                                     |
| `lore code cat <path>`               | A file, numbered: 200 lines unless `--start-line` and `--end-line` say otherwise.                                     |
| `lore code log [path]`               | The history, newest first, 30 a page (`--page`), of one file or folder when given, each commit with its quests.       |
| `lore code show <sha>`               | One commit (a full sha or a unique prefix): its message, parents, quests and changed files.                           |
| `lore code diff <from>..<to> [path]` | The files changed between two revisions, or one file's diff.                                                          |
| `lore code blame <path>`             | Each line's commit, author and quests.                                                                                |
| `lore code status <sha>`             | Create or update a commit status (`--context`, `--state pending\|passing\|failing`, `--description`, `--target-url`). |
| `lore git-credential`                | The credential helper git calls. Not for typing.                                                                      |

### CI pipelines, runs, and secrets

See [CI pipelines](/lore/docs/build-ci).

| Command                          | What it does                                                                                  | Flags                                                   |
| -------------------------------- | --------------------------------------------------------------------------------------------- | ------------------------------------------------------- |
| `lore ci pipelines`              | List DB-defined CI pipelines configured for the project.                                      | `--output`                                              |
| `lore ci runs`                   | List recent CI runs for the project.                                                          | `--pipeline`, `--ref`, `--event`, `--status`, `--limit` |
| `lore ci run <run>`              | Show a CI run by UUID or `#runNumber`, including its DAG jobs and step summaries.             | `--output`                                              |
| `lore ci logs <jobId>`           | Show logs for a CI job, optionally filtered to one step or tailed.                            | `--step`, `--tail`, `--output`                          |
| `lore ci dispatch <pipeline>`    | Manually dispatch an enabled CI pipeline that declares a `dispatch` trigger.                  | `--ref`, `--inputs`, `--wait`, `--output`               |
| `lore ci cancel <run>`           | Cancel a queued or running CI run and its active jobs.                                        | `--output`                                              |
| `lore ci rerun <run>`            | Rerun a CI run (all jobs fresh, or only failed jobs with `--failed`).                         | `--failed`, `--output`                                  |
| `lore ci pipeline create <slug>` | Create a DB-defined CI pipeline from a JSON file (`code:admin`).                              | `--file` / `-f`, `--output`                             |
| `lore ci pipeline update <slug>` | Update, enable, or disable a DB-defined CI pipeline (`code:admin`).                           | `--file` / `-f`, `--enable`, `--disable`, `--output`    |
| `lore ci pipeline delete <slug>` | Delete a DB-defined CI pipeline (`code:admin`); historical runs stay visible.                 | `--output`                                              |
| `lore ci secret set <NAME>`      | Set an encrypted CI secret (`ci:secrets`), reading the value hidden from `/dev/tty` or stdin. | `--unprotected`, `--output`                             |
| `lore ci secret list`            | List encrypted CI secret names and protection metadata (`ci:secrets`).                        | `--output`                                              |
| `lore ci secret delete <NAME>`   | Delete an encrypted CI secret (`ci:secrets`).                                                 | `--output`                                              |

## Apps and deploys

These commands build and deploy the app in the current directory, which has to
be an app built with the Alepha framework. A [stack](#stacks) deploys any
Compose file.

| Command                | What it does                                                                                                                        | Flags                                                                                                        |
| ---------------------- | ----------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| `lore apps build`      | Build this app for one or more deploy targets.                                                                                      | `--target` (several separated by commas), `--env`, `--tag`, `--app`                                          |
| `lore deploy`          | Deploy this app onto one of its environments. Without `--tag` it builds, pushes and deploys; with one it deploys that stored build. | `--tag`, `--env`, `--app`, `--sigil` / `--no-sigil`, `--domain`, `--replicas` (1 to 32, a copy on a machine) |
| `lore apps deploy`     | The same command as `lore deploy`.                                                                                                  | The same                                                                                                     |
| `lore apps redeploy`   | Deploy a stored build onto every copy of the app whose environment ends with `--suffix`. It never builds.                           | `--suffix` (required), `--tag` (default `latest`), `--app`                                                   |
| `lore apps destroy`    | Take a copy down: its Worker, queue and cache are deleted, or it is removed from its machine. The data is kept.                     | `--env`, `--confirm <app>/<env>` (both required), `--purge`, `--app`                                         |
| `lore deploy status`   | Where a run got to, and the tail of its log.                                                                                        | `--deployment <id>`, or `--app` with `--env` for a copy's newest run                                         |
| `lore deploy rollback` | Point a copy back at a run that succeeded. The code goes back, never the database.                                                  | `--deployment <id>` (required), `--acknowledge-migrations`                                                   |
| `lore deploy record`   | Record that a copy Lore does not deploy now runs a stored build.                                                                    | `--env` (required), `--app`, `--tag` (default `latest`), `--commit` (default: the one checked out)           |

- `--app` defaults to `LORE_APP`, then to the name in `package.json`.
- `--env` on `lore deploy` falls back to `LORE_ENV`, then to the app's
  environment when it has exactly one. `lore apps destroy` never guesses it.
- `--env` on `lore apps build` builds what that environment can run.
- `--suffix` starts with a dash, so write it with `=`: `--suffix=-staging`.
- `--sigil` forces a sigil for the copy and stores its key in the copy's
  environment. A build that declares `SIGIL_KEY` gets one without the flag.
- `lore apps destroy` keeps the copy's data, with one exception: a copy
  created as ephemeral on Cloudflare loses its database and its bucket too.
- `--purge` is for a copy on a machine. Lore never asks a machine to delete
  data: the flag removes nothing, and the data stays on the server.
- `--acknowledge-migrations` is required when that build will not fit the
  current schema (the refusal names each change), or, when its schema is
  unknown, when migrations landed since that run.

See [Deploying an app](/lore/docs/ship-deploying) for the whole flow.

## App instances

An instance is one deployed copy of an app, named by `--app` and `--env`. Both
are required on every command here but `list`: neither is ever guessed. See
[Apps and instances](/lore/docs/ship-instances).

| Command                     | What it does                                                                                                       | Flags                                                                                                                                               |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| `lore apps instance list`   | Every copy this project tracks.                                                                                    |                                                                                                                                                     |
| `lore apps instance get`    | One copy, with what it has unlocked.                                                                               | `--app`, `--env`                                                                                                                                    |
| `lore apps instance create` | Track a copy. Nothing is minted: `lore sigil create` adds its key.                                                 | `--app`, `--env`, `--url`, `--ephemeral`, `--machine <slug>`                                                                                        |
| `lore apps instance update` | Rename either half, pin the address, point the copy at a machine or a Cloudflare account, or make it follow a tag. | `--app`, `--env`, `--new-app`, `--new-env`, `--url`, `--machine <slug>` or `--account <name or id>` (`0` clears), `--follow-tag <tag>` (`""` stops) |
| `lore apps instance delete` | Forget a copy, its sigil and everything it reported. This cannot be undone.                                        | `--app`, `--env`, `--yes` (required)                                                                                                                |

`lore apps move <app> --to <project>` gives an app and all its copies to another
project, with nothing redeployed: see
[Moving an app](/lore/docs/ship-instances#moving-an-app-to-another-project).

`lore apps instance delete` undeploys nothing, and is refused while the copy
still runs: take it down with `lore apps destroy` first. `--machine` names a
machine lent to the project; pass it or `--account`, not both. An empty
`--url` clears the pinned address.

## Sigils

A sigil is the key one copy reports its telemetry with. See
[Telemetry](/lore/docs/ship-telemetry).

| Command                  | What it does                                                         | Flags                                              |
| ------------------------ | -------------------------------------------------------------------- | -------------------------------------------------- |
| `lore sigil list`        | Every sigil, with its copy and when it last reported. Never a token. |                                                    |
| `lore sigil create`      | Mint the key for one copy, creating the copy if it is missing.       | `--app` (required), `--env` (default `production`) |
| `lore sigil rotate <id>` | Replace a sigil's token and keep everything it reported.             |                                                    |
| `lore sigil delete <id>` | Delete a sigil and that copy's analytics. This cannot be undone.     | `--yes` (required)                                 |

`create` and `rotate` print the token once, and nothing can show it again. To
revoke a leaked token, use `rotate`: `delete` throws the history away.

## Monitors

A monitor checks one target on an interval, or waits for a job to push, and
belongs to one app copy. See [Healthchecks](/lore/docs/ship-healthchecks). A
monitor is named by its id, as `lore monitor list` prints it, so only `list`
and `create` take `--project`.

| Command                    | What it does                                                                    | Flags                                                          |
| -------------------------- | ------------------------------------------------------------------------------- | -------------------------------------------------------------- |
| `lore monitor list`        | Every monitor, down first, with its status and uptime.                          | `--window` (`24h`, `7d`, `30d`)                                |
| `lore monitor get <id>`    | One monitor: settings, uptime over 24h, 7d and 30d, incidents, its last checks. |                                                                |
| `lore monitor create`      | Add a monitor to an app copy. A push monitor's token is printed once.           | `--app`, `--env`, `--name`, `--kind`, `--target`, the settings |
| `lore monitor update <id>` | Change the settings passed, and keep the rest.                                  | The settings                                                   |
| `lore monitor pause <id>`  | Stop its checks, keeping its history.                                           |                                                                |
| `lore monitor resume <id>` | Start its checks again.                                                         |                                                                |
| `lore monitor delete <id>` | Remove it with its checks and incidents. This cannot be undone.                 | `--yes` (required)                                             |

| Setting               | Values                                                                                                             |
| --------------------- | ------------------------------------------------------------------------------------------------------------------ |
| `--app`, `--env`      | The app copy the monitor belongs to, on `create`. An `http` monitor checks its address unless `--target` is given. |
| `--kind`              | `http`, `tcp` (host:port), `cert` (a certificate's expiry at host:port) or `push`.                                 |
| `--interval-secs`     | Seconds between checks, a multiple of 60. For a push monitor, the longest gap.                                     |
| `--timeout-secs`      | Seconds before a check gives up, 1 to 30.                                                                          |
| `--confirmations`     | Failed checks in a row before the monitor goes down.                                                               |
| `--expect-status`     | The HTTP status a passing check answers.                                                                           |
| `--keyword`           | Text a passing check's body contains.                                                                              |
| `--latency-budget`    | Milliseconds over which a passing check is recorded as slow. The monitor stays up.                                 |
| `--cert-warning-days` | Days before a certificate's expiry that count as failing.                                                          |

```bash
lore monitor create --app acme --env production --name Website --kind http --expect-status 200
lore monitor create --app backups --env production --name "Nightly backup" --kind push --interval-secs 86400
```

## Secrets

`lore secrets` manages the variables a deployed copy runs with. `--env` is
required, and no command ever prints a whole value (`list` shows a masked
prefix):

```bash
lore secrets set DATABASE_URL=postgres://... --env production
lore secrets set DATABASE_URL --env production   # value read from $DATABASE_URL
lore secrets set --file .env.production --env production
lore secrets list --env production
lore secrets unset DATABASE_URL --env production
```

`--file` (`-f`) sets every key of a dotenv file, `SIGIL_KEY` aside. `--app`
names another app than the current directory's.

## Artifacts

| Command                             | What it does                                                                                  | Flags                                                                   |
| ----------------------------------- | --------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| `lore artifacts push`               | Pack the current build and push it.                                                           | `--tag` (default `latest`), `--app`, `--force`                          |
| `lore artifacts push-image`         | Record a container image that CI pushed, by reference.                                        | `--image`, `--digest`, `--tag` (default `latest`), `--app`, `--force`   |
| `lore artifacts list`               | What the project has built, newest push first, one line per tag.                              | `--app`, `--tag`, `--limit`                                             |
| `lore artifacts get`                | One tag's builds: runtimes, formats, sizes, digests and commits.                              | `--app`, `--tag` (both required), `--runtime`, `--format`, `--manifest` |
| `lore artifacts delete <app> <tag>` | Delete a tag's builds. Prints what goes first, and deletes only with `--confirm <app>@<tag>`. | `--confirm`, `--runtime`, `--format`                                    |

`latest` is the one tag that may be replaced. `--force` moves any other tag
that already holds different bytes, or names a different image. `--digest` is
checked: the push is refused if the registry reports another one. A public
image on `ghcr.io` is read anonymously. A private one, on `ghcr.io` or any
other registry, is read with the project's credential for that host, stored
first: see [Container registries](#container-registries).
`--format` is `archive` or `image`.

See [Artifacts](/lore/docs/ship-artifacts).

## Accounts

An account is a credential at an outside provider (Cloudflare, Claude,
Copilot), serving some capabilities (`agent`, `deploy`, `ingress`). A secret is
read from the terminal without echo, or from stdin when piped, never from a
flag.

| Command                       | What it does                                                                                                                                                              | Flags                                                                                              |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| `lore account list`           | The project's accounts, own and lent, with their status, capabilities, defaults, quota and whether out of credit. Never a secret.                                         | `--provider`, `--capability`                                                                       |
| `lore account get <name>`     | One account: provider, kind, capabilities, status, out of credit, expiry, defaults, loans, quota.                                                                         |                                                                                                    |
| `lore account create <name>`  | Add an account. A Cloudflare token is checked with Cloudflare, and saved as Invalid when a check fails. `--provider github` prints the GitHub App's install link instead. | `--provider` (required), `--kind`, `--account-id`, `--base-url`, `--token-scope`, `--capabilities` |
| `lore account update <name>`  | Rename an account, or change the capabilities it serves.                                                                                                                  | `--new-name`, `--capabilities`                                                                     |
| `lore account rotate <name>`  | Replace the secret, read like `create`'s.                                                                                                                                 |                                                                                                    |
| `lore account verify <name>`  | Check the account with its provider again.                                                                                                                                |                                                                                                    |
| `lore account default <name>` | Make an account, own or lent, the project's default for one capability.                                                                                                   | `--capability` (required)                                                                          |
| `lore account lend <name>`    | Lend an account to another project, for all its capabilities or only some. Needs `account:lend` in both projects.                                                         | `--to` (required), `--capabilities`                                                                |
| `lore account unlend <name>`  | End a loan, from the home or the borrower.                                                                                                                                | `--to` (required)                                                                                  |
| `lore account move <name>`    | Give an account another home project. Its secret and loans stay.                                                                                                          | `--to` (required)                                                                                  |
| `lore account revoke <name>`  | Revoke an account: kept as a record, everything that uses it fails.                                                                                                       |                                                                                                    |
| `lore account delete <name>`  | Erase the secret and the account. Refused while a copy deploys through it.                                                                                                |                                                                                                    |

`--capabilities` takes a comma-separated list, such as `deploy,ingress`. Every
command takes `--project`. See [Accounts](/lore/docs/project-accounts).

## Machines

A [machine](/lore/docs/project-hosts) is a server running Bay. A `<machine>`
is its slug in the project, or its id.

| Command                                      | What it does                                                                                                                                   | Flags                                                                                                                                        |
| -------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| `lore machine list`                          | The machines the project holds or borrows: state, New runs, Bay version, modules and ingress, then how many agent jobs wait.                   |                                                                                                                                              |
| `lore machine get <machine>`                 | One machine: what it reported, how its Bay is upgraded, and its last commands.                                                                 |                                                                                                                                              |
| `lore machine create <name>`                 | Add a machine to the project, and print the install command once. Its token is valid 30 minutes.                                               | `--label`                                                                                                                                    |
| `lore machine enrol <machine>`               | A new one-time token; the one the machine holds stops working.                                                                                 |                                                                                                                                              |
| `lore machine update <machine>`              | Rename a machine, change its label, or set its resource alerts.                                                                                | `--name`, `--label` (empty clears it), `--alert-disk`, `--alert-memory` (a percent, or `none` to turn it off)                                |
| `lore machine delete <machine>`              | Delete a machine. Refused while an app, a stack or a job names it. Nothing on the server stops.                                                | `--yes` (required)                                                                                                                           |
| `lore machine upgrade <machine>`             | Upgrade its Bay, to the version your Lore installs on its channel.                                                                             | `--version` (`x.y.z` or `x.y.z-latest.<n>`), `--cancel` (drops a pending upgrade)                                                            |
| `lore machine upgrade-all`                   | Upgrade every machine of the project that runs an older Bay.                                                                                   | `--cancel` (drops every pending upgrade)                                                                                                     |
| `lore machine commands <machine>`            | What the machine was sent, newest first.                                                                                                       | `--limit` (1 to 200)                                                                                                                         |
| `lore machine jobs <machine>`                | Every job that ran on the machine, newest first, whatever its project.                                                                         | `--status`, `--limit` (1 to 500, default 50), `--cancel <job>` (stops that job instead of listing)                                           |
| `lore machine restart <machine>`             | Restart its Bay through its supervisor. Refused offline and while a job runs on it.                                                            |                                                                                                                                              |
| `lore machine apps scale <machine>`          | Run one of its apps at 1 to 32 replicas, live.                                                                                                 | `--app`, `-e`, `--replicas` (all required)                                                                                                   |
| `lore machine lend <machine>`                | Lend it to another project. Needs `machine:lend` in both.                                                                                      | `--to` (required)                                                                                                                            |
| `lore machine unlend <machine>`              | Take a loan back.                                                                                                                              | `--from` (required)                                                                                                                          |
| `lore machine runs <machine> <value>`        | Which runs naming no machine it takes in the project: `auto`, `spare` (when no Auto machine has room) or `named` (only the runs that name it). |                                                                                                                                              |
| `lore machine default [machine]`             | Set it to `auto` and the project's other Auto machines to `spare`. It must run jobs.                                                           | `--ci` and `--clear` are retired: CI follows each machine's New runs                                                                         |
| `lore machine config set <machine> <config>` | Replace its configuration: JSON, `@file` or `-`. Secrets left out are kept.                                                                    |                                                                                                                                              |
| `lore machine config patch <machine>`        | Set some keys and keep the rest. A value parses as JSON, else text; `null` removes the key.                                                    | `--set key=value` (repeated, required), `--expected-revision`                                                                                |
| `lore machine ingress get <machine>`         | How it takes public traffic.                                                                                                                   |                                                                                                                                              |
| `lore machine ingress set <machine>`         | Set it: a Cloudflare tunnel, Caddy or nothing public.                                                                                          | `--mode cloudflare\|caddy\|none` (required), `--account <id>`, `--tunnel-token`, `--replicas`, `--acme-email`, `--http-port`, `--https-port` |
| `lore machine provision`                     | Buy a server, install Bay on it, add it as a machine and wait until it is online.                                                              | `--provider` (`scaleway`), `--name`, `--type`, `--zone`, `--timeout` (seconds, default 300)                                                  |

`--provider scaleway` buys the server through the provider's own CLI: it needs
`scw` installed and `scw login` done. Without `--provider` the command lists the
providers and what each needs. A new machine has apps and runners off.
`--tunnel-token -` reads the token from stdin. `--mode cloudflare` with
neither `--account` nor `--tunnel-token`, on a machine that holds neither yet,
creates the tunnel with the project's default account for `ingress`, and says
which one.

See [Machines](/lore/docs/project-hosts).

## Prompts

A prompt is what Lore hands a coding agent: copied, or run on one of the
project's Agent hosts. See [Prompts](/lore/docs/agents-prompts). Every `lore
prompt` command and `lore agent run` need the Prompts capability on in the
project; `lore agent hosts` reads the project's Agent hosts with `machine:read`
alone (including projects using Chat without Prompts).

| Command                        | What it does                                                                                                                                                                             | Flags                                                                                                                                                                                                                                                                                                                         |
| ------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `lore prompt list`             | The project's prompts: built-in then its own, with args, source, trigger, pins and last run.                                                                                             |                                                                                                                                                                                                                                                                                                                               |
| `lore prompt get <name>`       | One prompt, its words and its rules folio included.                                                                                                                                      |                                                                                                                                                                                                                                                                                                                               |
| `lore prompt create <name>`    | A custom prompt.                                                                                                                                                                         | `--text` (required, `@file` or `@-`), `--title`, `--description`, `--arg name:type[:status\|status]` (or `name:choice:a\|b!`, `!` asking for a confirmation), `--source`, `--ref`, `--pipeline`, `--timeout-seconds`, `--idle-seconds`, `--concurrency queue\|unique`, `--settle-seconds`, `--chat-skill` / `--no-chat-skill` |
| `lore prompt update <name>`    | Change the flags given: a custom prompt's words and args, any prompt's source and where it runs.                                                                                         | the same, `--host`, `--agent-account`, `--agent`, `--model`, `--enabled`, `--on`, `--check`, `--set`, `--max-per-hour`, `--max-per-day`, `--pin`, `--chat-agent`, `--rules '#F12'` (a folio of rules, empty clears it)                                                                                                        |
| `lore prompt duplicate <name>` | Copy any prompt into a custom one.                                                                                                                                                       | `--new-name` (required), `--title`                                                                                                                                                                                                                                                                                            |
| `lore prompt delete <name>`    | Delete a custom prompt; its jobs stay.                                                                                                                                                   |                                                                                                                                                                                                                                                                                                                               |
| `lore prompt render <name>`    | Print its words with its args filled.                                                                                                                                                    | `--epic`, `--quest`, `--feedback`, `--pr`, `--member`, `--error`, `--room`, `--set arg=reference`                                                                                                                                                                                                                             |
| `lore prompt run <name>`       | Run it on an Agent host; prints the job and its page, or the job it is queued behind.                                                                                                    | the same, `--host`, `--agent-account`, `--agent`, `--model`, `--fix`, `--continue <job>`, `--confirm`, `--wait`                                                                                                                                                                                                               |
| `lore agent run [<text> \| -]` | Run free text on the project's Agent host, with no saved prompt; prints the job, its host, agent, model, workspace and page. Needs `prompt:manage`, `machine:update` and `machine:read`. | `--file`, `--host`, `--agent-account`, `--agent`, `--model`, `--ref`, `--timeout <seconds>`, `--idle <seconds>`, `--continue <job>`, `--confirm`, `--wait`                                                                                                                                                                    |
| `lore prompt trigger <name>`   | When it runs on its own.                                                                                                                                                                 | `--on`, `--check`, `--set`, `--max-per-hour`, `--max-per-day`, `--settle-seconds`                                                                                                                                                                                                                                             |
| `lore prompt pin <name>`       | Pin it to pages.                                                                                                                                                                         | `--on` (required: quests, quest, epics, epic, feedback, feedback-item, releases, release, errors, error; with Build on, dependencies; with Plan's Requirements option on, requirements, requirement, use-cases, use-case, persona)                                                                                            |
| `lore prompt unpin <name>`     | Unpin it from pages, or from every page.                                                                                                                                                 | `--on`                                                                                                                                                                                                                                                                                                                        |
| `lore prompt enable <name>`    | Turn its trigger on.                                                                                                                                                                     |                                                                                                                                                                                                                                                                                                                               |
| `lore prompt disable <name>`   | Turn its trigger off; a run by hand still works.                                                                                                                                         |                                                                                                                                                                                                                                                                                                                               |

`--on` is `manual`, `event:<key>[,<key>]` (the keys of `lore event catalog`),
`hourly`, `6h`, `daily@<hour>` or `weekly@<day>@<hour>`, hours in UTC, or an
event part and a schedule part joined by a comma. A run takes no source: it is
set on the prompt. `--wait` follows the job's log and exits with `1` when it
does not succeed.

## Agent jobs

An agent job is a prompt run on one of the project's Agent hosts. The `lore
job` commands work whatever the capabilities: a job's history outlives the
switch.

| Command                      | What it does                                                                                                                                                                  |
| ---------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `lore agent hosts`           | The project's Agent hosts: whether each is available, its agent CLIs, the tools its jobs user has (including host sign-in state and compact quota), and which is the default. |
| `lore agent default <agent>` | Make a signed-in host agent (`claude`, `copilot`, `antigravity` or `codex`) the project's default. An account as the default is `lore account default`.                       |
| `lore job list`              | The project's jobs, newest first.                                                                                                                                             |
| `lore job get <id>`          | One job: its prompt, args and cause, what it ran (agent, model, workspace, source, ref, branch, commit), how it ended and its reply.                                          |
| `lore job logs <id>`         | A job's output.                                                                                                                                                               |
| `lore job cancel <id>`       | Stop a job.                                                                                                                                                                   |
| `lore job move <id>`         | Move a job that waits, queued or not picked up by its machine, to another machine of the project that runs jobs, named by `--machine` (slug or id).                           |
| `lore job poke <id>`         | Send a running agent job (Claude Code, Copilot, Antigravity, or Codex) a message, the second argument; without one, Wake up.                                                  |
| `lore job land-now`          | Land now: every branch waiting to land, without the five-minute wait.                                                                                                         |
| `lore job freeze`            | Freeze the project's jobs: cancel the queued ones, and start nothing but a run by hand.                                                                                       |
| `lore job unfreeze`          | Let triggers and the landing job start jobs again.                                                                                                                            |

See [Agent jobs](/lore/docs/agents-jobs).

## Commits

| Command             | What it does                                                            | Flags                                       |
| ------------------- | ----------------------------------------------------------------------- | ------------------------------------------- |
| `lore commits push` | Record the quests the current commit's history names, with no artifact. | `--branch`, `--default-branch`, `--project` |

A project that does not deploy through Lore runs it on every push of its
default branch, so each quest shows the commits that reached it. In GitHub
Actions, after a checkout with its history
(`fetch-depth: 0`) and with `LORE_API_KEY` set:

```yaml
- run: npx @alepha/lore commits push --project acme
```

The branch comes from `GITHUB_REF_NAME`, the default branch from the event's
repository; elsewhere from git, and `main` when nothing names it. A project
that deploys through Lore needs nothing more: `lore artifacts push` records the
same quests.

## GitHub

See [GitHub](/lore/docs/project-github).

| Command                  | What it does                                                                                          | Flags                                                                           |
| ------------------------ | ----------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| `lore github status`     | Whether the instance offers GitHub, and the project's repository.                                     |                                                                                 |
| `lore github disconnect` | Disconnect the project's repository.                                                                  |                                                                                 |
| `lore github app`        | The instance's GitHub App: its source, slug, install link and webhook (an instance admin's key).      |                                                                                 |
| `lore github rotate`     | Replace the stored App's private key, webhook secret or client secret (an instance admin's key).      | `--private-key`, `--webhook-secret`, `--client-secret`, each as `@file` or `@-` |
| `lore repo status`       | The repository the project is connected to, on GitHub or GitLab.                                      |                                                                                 |
| `lore repo repositories` | The repositories a GitHub or GitLab account the project holds can push to.                            | `--account` (required), `--search`                                              |
| `lore repo connect`      | Connect a repository through a GitHub or GitLab account the project holds, its own or lent.           | `--account`, `--repo` (both required): a full path or a numeric id              |
| `lore repo disconnect`   | Disconnect the project's repository, on GitHub or GitLab.                                             |                                                                                 |
| `lore repo move-to-lore` | Switch a GitHub or GitLab project to its Lore repository, once `lore code import` put its code there. |                                                                                 |
| `lore workflow list`     | The workflows that declare `workflow_dispatch`, with their inputs, and the recent runs.               |                                                                                 |
| `lore workflow run`      | Start a workflow on a branch or tag.                                                                  | `--workflow-id`, `--ref` (both required), `--inputs name=value`, repeated       |
| `lore workflow rerun`    | Re-run a run, or only its failed jobs.                                                                | `--run-id` (required), `--failed-only`                                          |
| `lore workflow cancel`   | Cancel a run.                                                                                         | `--run-id` (required)                                                           |

## Container registries

A project stores one credential per registry host. Private images are pulled
with it: by `lore artifacts push-image` to verify them, and by the machine at
deploy.

| Command                       | What it does                                   | Flags                                                                        |
| ----------------------------- | ---------------------------------------------- | ---------------------------------------------------------------------------- |
| `lore registry add <host>`    | Store the project's credential for a registry. | `--username` (`-u`, required), then `--password-stdin` or `--password @file` |
| `lore registry list`          | Hosts and usernames, never a secret.           |                                                                              |
| `lore registry remove <host>` | Forget the credential.                         |                                                                              |

The token is never typed inline: it comes from standard input
(`--password-stdin`, as `docker login` does) or from a file (`--password
@file`).

## Stacks

A stack is a group of apps and services deployed together from one
`compose.yml` onto a machine. `--name` picks the stack and defaults to the
project slug. `--env` (`-e`) picks the environment.

| Command                              | What it does                                                                                           | Flags                                                                                              |
| ------------------------------------ | ------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------- |
| `lore stack create`                  | Create a stack with its default machine, and upload its first revision.                                | `--file` (`-f`), `--machine`                                                                       |
| `lore stack deploy`                  | Deploy to an environment, `production` by default, uploading the compose file as a new revision first. | `--env`, `--file`, `--revision`, `--machine`, `--app` with `--tag`, `--test-hostname`, `--dry-run` |
| `lore stack rollback`                | Deploy an earlier revision again. Volumes and their data are untouched.                                | `--env`, `--to <revision>` (both required)                                                         |
| `lore stack destroy`                 | Remove an environment from its machine, its volumes kept, then forget it in Lore.                      | `--env` (required), `--purge`, `--yes`                                                             |
| `lore stack delete [name]`           | Delete a stack with no environment left, with its routes and revisions.                                | `--yes`                                                                                            |
| `lore stack list`                    | The project's stacks and their environments.                                                           |                                                                                                    |
| `lore stack get`                     | One stack: each environment's routes, members, services and newest deploys. Never a variable's value.  | `--env` (only this environment)                                                                    |
| `lore stack revisions`               | A stack's revisions, newest first.                                                                     |                                                                                                    |
| `lore stack secrets set [KEY=VALUE]` | Set a variable of an environment: `KEY=VALUE`, or `KEY` to read `$KEY`.                                | `--env` (required), `--file` (a dotenv file), `--generate`, `--length`                             |
| `lore stack secrets list`            | An environment's variables: names and masks, never a value.                                            | `--env` (required)                                                                                 |
| `lore stack secrets unset <KEY>`     | Remove one variable.                                                                                   | `--env` (required)                                                                                 |
| `lore stack route add <service>`     | Serve a full domain from one service of an environment.                                                | `--env`, `--domain` (`-d`) (both required)                                                         |
| `lore stack route list`              | An environment's routes.                                                                               | `--env` (default `production`)                                                                     |
| `lore stack route remove <domain>`   | Stop serving a domain.                                                                                 | `--env` (required)                                                                                 |
| `lore stack ps`                      | The services: state, memory, restarts and the image digest each runs.                                  | `--env` (default `production`)                                                                     |
| `lore stack logs <service>`          | The tail of one service's logs, asked of the machine.                                                  | `--env` (default `production`), `--lines` (default 200, max 2000), `--grep`, `--since-seconds`     |
| `lore stack restart <service>`       | Restart one service.                                                                                   | `--env` (default `production`)                                                                     |

On `lore stack deploy`:

- An environment is created on its first deploy. `--machine` then picks its
  machine instead of the stack's default.
- `--revision` deploys that revision instead of the newest. Without it or
  `--file`, the compose file in the current directory is uploaded.
- `--app` deploys one member app alone, blue/green, from a stored build.
  `--tag` names the build and defaults to `latest`.
- `--test-hostname <service>` also serves that service on
  `<env>-<stack>.<ip>.sslip.io`: HTTPS with no DNS to set up.
- `--dry-run` says what would happen and changes nothing.

`lore stack secrets set --generate` makes a random value on the server for the
key you name; `--length` sets its size in hex characters, 16 to 256, 64 by
default.

`lore stack destroy --purge` is for an environment whose volumes should go as
well. Lore never asks a machine to delete data: it forgets the environment, and
you delete the volumes there with `bay stacks destroy <stack>/<env> --purge`.
`lore stack delete` is refused while an environment remains, and changes
nothing on a machine.

See [Stacks](/lore/docs/ship-stacks) for Lore's side, and
[Stacks](/bay/docs/guides-stacks) in the Bay documentation for the file's
format.

## Next

- [How agents and the CLI connect](/lore/docs/agents-connecting)
- [MCP tools](/lore/docs/reference-mcp-tools)
- [Deploying an app](/lore/docs/ship-deploying)
- [Quests](/lore/docs/plan-quests)
