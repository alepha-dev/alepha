# Agent jobs

An agent job is an agent CLI — Claude Code, GitHub Copilot CLI, or Antigravity
(`agy`) — run by Lore on one of your own hosts: a
[prompt](/lore/docs/agents-prompts) run there, to triage the feedback inbox and
the open errors into quests, review an epic's plan, or work a quest into a pull
request. You provide the machine and install the tools; Lore says what to run,
starts it, and shows its log. The agent does the rest itself, with the tools it
finds on the host, and writes what it did back to Lore.

A job needs [Prompts](/lore/docs/agents-prompts) on in the project that asks
for it, whichever project the host belongs to: a host lent to your project
runs your jobs while Prompts is on in yours. With Prompts off, no job starts
and the pages offer none, but the jobs already run stay listed with their
logs.

Claude Code and Copilot CLI jobs usually sign in with one of the project's
[agent accounts](#agent-accounts), which Lore holds and sends with each job,
keeping the secret out of the job's log. Any agent signed in on the host itself
(including Antigravity, which has no API key or token and uses a personal
Google AI Pro or Ultra sign-in on the machine, or a host-signed-in Claude Code)
can also be picked explicitly as **`<Agent> (host)`** (see
[Host sign-ins](#host-sign-ins)).

## Set up an Agent host

An agent job runs on a host enrolled with Bay (see
[Hosts](/lore/docs/project-hosts)). There is no sandbox: a job runs as a Unix
user of that host, with that user's tools and credentials. Pick a machine you
would hand to a colleague for the same work, and give that user only the
access the jobs need.

**1. Install Bay.** On a server, follow
[Bay's install guide](/bay/docs/guides-installation): Bay runs as root, and
its jobs run as a dedicated jobs user. Docker is needed only if the host also
deploys apps. On a desktop or a support account, install Bay as yourself
instead, with `BAY_USER=1` on the installer line and no `sudo`
([Bay as a user](/bay/docs/guides-installation#bay-as-a-user)): its jobs run as
you, and there is no jobs user to create. A Mac always installs that way, see
[A Mac as an agent host](/bay/docs/guides-mac-host).

**2. Make it ready for jobs.** On a server, one command does it:

```bash
sudo bay jobs setup
```

It creates the jobs user, `bay-agent` (or the one `--user NAME` names), when
the host has none, and saves it. It lists each tool the user lacks (`git` and
at least one supported agent CLI — Claude Code, Copilot CLI, or Antigravity —
which jobs need, plus `gh`, which they may use) with the line that installs it,
and installs nothing itself. It ends on the list `bay doctor` prints, and fails
while `git` or every agent CLI is missing (or when the only installed agent CLI
is a host-only agent that is signed out): install or sign in to what it named
and run it again, it picks up where it stopped. Then go to step 3.

The steps below are the same work by hand, and what to read to change any of
it.

**Create the jobs user, and tell Bay about it.** On a server only: a Bay
running as you runs its jobs as you.

```bash
sudo useradd --create-home bay-agent
```

```bash
sudo bay config jobs --user bay-agent
```

Bay running as root never runs a job as root or as its own user. The jobs user
guards against accidents, a job writing over Bay's files or running as root;
it is not a security boundary. A host runs its jobs in three lanes, each with
its own limit, and Lore sends it up to that many of each:

- the jobs that **change code**, one at a time unless `--max-jobs` says more
  (`--max-jobs 2` runs two at once). Each runs the project's checks, so the
  machine's cores decide how many it takes. A prompt whose source is write
  is one, even in a project with no repository, where its job finds no code
  prepared and clones it as the project says.
- **read and no-code jobs**, one-shot prompts that read the code or take none:
  8 at a time, or what `--max-read-jobs` says (16 at most). Such a job mostly
  waits on its model.
- **chat sessions**, persistent interactive turns from rooms and the assistant
  panel: 4 at a time by default, or what `--max-chat-jobs` says
  (1 to 16). A chat session stays warm for 3 minutes of idle time between turns
  and never blocks one-shot read or write jobs.

All three limits are also on the host's **Agent** tab, under **Jobs that change
code at once**, **Other jobs at once** and **Chat sessions at once**. A member
who may update the host clicks **Edit limits**, sets each from 1 to 16 and
saves. Lore sends the values to Bay, which writes them into the same file as
`bay config jobs`, and the tab shows the new values once the host answers. A
Bay too old to take them says so there: upgrade it, or run `bay config jobs` on
the machine.

So a triage or a review never waits behind a job that works a quest. Jobs that
only read the code share a workspace; a job that changes code has its
workspace to itself.

**Install an agent CLI for the jobs user**: Claude Code, GitHub Copilot CLI,
Antigravity (`agy`), or any combination of them. Claude Code and Copilot CLI
need no host sign-in when used with project agent accounts; Antigravity signs
in on the host itself (`agy acp --login`).

```bash
sudo -iu bay-agent bash -c 'curl -fsSL https://claude.ai/install.sh | bash'
```

Copilot CLI needs Node 22 or later:

```bash
sudo -iu bay-agent bash -c 'npm install --prefix ~/.npm-global -g @github/copilot'
```

Antigravity (`agy`) installs from its official installer (or Homebrew on macOS:
`brew install --cask antigravity-cli`):

```bash
curl -fsSL https://antigravity.google/cli/install.sh | bash
```

The jobs user's `~/.claude/settings.json` still sets the model a job runs with
when it names none. A credential set there (or in the machine's managed
settings) that Claude Code would use instead of the agent account, such as
`ANTHROPIC_API_KEY`, `ANTHROPIC_AUTH_TOKEN`, `apiKeyHelper` or a cloud
provider's variable, fails every job at start, naming the setting to remove.

For Copilot, the jobs user's `~/.copilot/settings.json` sets the default model
the same way. A model provider of your own in that folder (a `providers.json`
that declares one, or a `modelProviderId` in `settings.json`) fails every
Copilot job at start, naming the file. The MCP servers the jobs user declares
in `~/.copilot/mcp-config.json` load beside Lore's in every Copilot job:
`bay doctor` lists them, and each job's log names them.

**Install `git`.** A job that reads or changes the project's code needs it,
and the project's repository (see [Repositories](#repositories)). Install `gh`
too if a job works on GitHub pull requests of a project that is not connected
to Lore's GitHub integration, and `cf` if your prompts deploy with
Cloudflare's CLI.

Install the `lore` CLI only if a prompt asks for it, and **never sign it in**
as the jobs user: a job reaches Lore with a key held to its project and its
subject, and a signed-in CLI would reach past that.

**Install `playwright-cli` so a job can open the app in a browser.** It is
optional. With it, every job is told it may start the app and look at it
whenever seeing it tells more than reading its code: a triage reproduces a
report about a screen at the reported viewport, a job that builds a change
the user sees checks the screens it changed against the quest, a review
opens the screens a pull request changes, and a use case run plays the app.
Each says on the quest, the pull request or the run what it looked at.
Without it, the job says no browser check was made.

```bash
sudo -iu bay-agent npm install -g @playwright/cli
```

`playwright-cli` opens Google Chrome by default, so the host needs Chrome
itself: on Debian and Ubuntu, Google's `google-chrome-stable` package.
Playwright's own Chromium is not enough for it.

A job cannot attach a screenshot: it describes what it saw in words.

**A host that runs a project's checks needs the project's toolchain.** A job
runs the checks the repository's agent instructions name, as the jobs user,
on this host: its runtime and package manager (Node and Yarn, Go, ...), and
for end-to-end suites the browser they drive (`npx playwright install chromium`
for a Playwright suite).
A check the host cannot run fails the job's work, not the host.

A job finds its tools on the jobs PATH, which Bay records: the installer for
a Bay running as you records your shell's, and
`bay config jobs --path "$PATH"` records it again after you install a tool
somewhere new.

There is no sandbox: the app a job starts and the browser it opens reach
whatever the jobs user reaches, on this machine and on the network.

**Check what the host has.** `bay doctor` shows the jobs PATH and lists the
tools found on it: Antigravity (`agy`), Claude Code, and Copilot CLI, then
`docker`, `node`, `bun`, `git`, `gh`, `playwright-cli`, `cf` and `lore`, each
with its version, host sign-in status (and live quota summary for Antigravity),
and whether `gh`, `cf` and `lore` are signed in. It says plainly when no agent
CLI is ready or when `lore` is signed in.

```bash
sudo bay doctor
```

**3. Allow jobs, and make it an Agent host.** On the host's page in Lore,
turn on **Allow jobs** in its **Settings** tab, then **Agent host** in its
**Agent** tab. The host shows **Available** once a ready agent CLI answers on
it (for host-only Antigravity, that also requires being signed in on the host),
from the tools the host reports, or **Unavailable** with the error. The
**Agent** tab's **Tools** section lists what the jobs user has, installed or
not, with its version, host sign-in status, and compact 5-hour and weekly quota
bars when reported (for example from `agy usage --json`). The **Agent host**
card says how many jobs run, of how many the host allows in each lane.

From the CLI:

```bash
lore host update agent-1 --allow-jobs --agent-host
```

```bash
lore agent hosts
```

**4. Add an agent account.** See [Agent accounts](#agent-accounts).

A project uses its own Agent hosts and the ones lent to it. Its **default
Agent host** is the one set by hand, with **Set as default** in **Settings ▸
Hosts**, else the oldest. A run that names no host goes there, and
**Run** opens on it.

## Agent accounts

An agent account is what a job's agent signs in with. Lore holds it for the
project, sealed, and sends it with each job; the host puts it in the agent's
environment only and replaces it with `[redacted]` in the job's log, its reply
and everything else it sends back. Once added, the secret is never shown
again: Lore shows its last 4 characters only.

Three kinds:

- **Subscription**, for Claude Code: a Claude subscription token, from
  `claude setup-token`. The agent gets it as `CLAUDE_CODE_OAUTH_TOKEN`.
- **API key**, for Claude Code: an Anthropic API key. The agent gets it as
  `ANTHROPIC_API_KEY`.
- **GitHub token (Copilot)**, for GitHub Copilot CLI: a **fine-grained**
  GitHub token with the Copilot permission, made on GitHub under Settings ▸
  Developer settings ▸ Fine-grained tokens. A classic `ghp_` token does not
  sign Copilot in. The agent gets it as `COPILOT_GITHUB_TOKEN`. Your
  organization's Copilot policy must allow Copilot CLI.

The account decides the agent CLI a job runs, and an account never reaches
the other agent's job. A model stored on a prompt that is not one of that
agent's fails the job: Copilot takes `auto`, which lets Copilot choose, or a
model your plan offers, such as `mai-code-2-flash`.

A triage, a prompt run or a quest's work runs on a Copilot account like on a
Claude one, and so does a run that keeps a conversation: continuing a
Copilot run resumes its conversation, on the Agent host that started it. The
job's page shows the new turn only: the conversation so far, which Copilot
replays first, stays in the raw log.

**GitHub Enterprise Cloud with data residency** (an address under `ghe.com`):
the Agent host names your tenant, since a host serves one company. On the
host, as the user Bay runs as:

```bash
bay config jobs --copilot-host acme.ghe.com
```

Bay sets it as `COPILOT_GH_HOST` on Copilot jobs only; a job never takes
`GH_HOST` from the machine. The account's token is then one made on your
tenant. `bay config jobs --copilot-host-reset` goes back to github.com.

Add one in **Settings ▸ Hosts ▸ Accounts**, with **Add an account**,
or from a terminal, which reads the secret without printing it:

```bash
lore agent account add "Team subscription" --claude
```

```bash
lore agent account add "Billing key" --api-key
```

```bash
lore agent account add "Team Copilot" --copilot
```

`--claude` and `--copilot` say where the token comes from, then reads it from the terminal
without echo, or from stdin when it is piped. The secret is never taken from
an argument, where the shell history would keep it.

**Defaults.** A project's **default agent account** is the one set by hand
(**Set as default**, or `lore agent account default <name>`), else the oldest.
A run that names no account, by hand, on a schedule, from the CLI or from an
agent, takes it, and **Run** opens on it. A prompt may store its own account in
its settings, or keep **Project default**. `lore prompt run` and
`lore prompt update` take `--agent-account <name>`.

**Lending.** An account is lent to another project like a host:
`lore agent account lend <name> <project>`, or **Lend to a project**. Lending
hands the secret to the borrower's jobs, on the hosts the borrower trusts, so
it needs `agent_account:manage` in both projects. Either side ends the loan
(`lore agent account unlend`).

**Moving.** An account changes home project like a host:
`lore agent account move <name> --to <project>`, with `agent_account:manage` in
both projects. Its token, its last use and its loans stay; a name the new home
already holds is refused. The project it leaves stops using it: when it was
that project's default, its jobs take its next account, and its prompts that
name the account fail until they name another.

**Revoking.** **Revoke** (`lore agent account revoke <name>`) stops the account
for good: it stays listed as a record, and every job that uses it fails from
then on. **Delete** erases the secret and the account.

`lore agent account list` lists the project's accounts, its own and the ones
lent to it, and `lore agent account rename` renames one.

| Permission             | Lets a member                                              |
| ---------------------- | ---------------------------------------------------------- |
| `agent_account:read`   | see the accounts the project's jobs sign in with (members) |
| `agent_account:manage` | add, lend, revoke and delete them (owner, admin)           |

**No agent account, no job — unless a host sign-in is available.** On a host
whose Bay takes agent accounts, a run with no project account and no signed-in
host agent fails at start:

```
No agent account selected: add one in Settings > Accounts, or run `lore agent account add <name> --claude` (or `--copilot`)
```

A project with zero agent accounts can still run jobs on any host that reports
a signed-in host agent (such as **Antigravity (host)** or **Claude (host)**). A
named or revoked project account never silently falls back to a host sign-in.

### Host sign-ins

Any registered agent CLI that is signed in on the Agent host itself appears in
the **Agent account** picker alongside the project's agent accounts as
**`<Agent> (host)`** — for example **Antigravity (host)** or **Claude (host)**:

- **Antigravity (`agy`)** is host-only: it uses a personal Google AI Pro or
  Ultra subscription signed in on the host with `agy acp --login` (there is no
  API key or token to store in Lore). Bay probes `agy usage --json` for sign-in
  status and live 5-hour/weekly quota buckets, and `agy models` for the live
  model list (such as `gemini-4-neon-high` and `gemini-pro-orchestrator-neon`).
  Because Antigravity uses a personal Google subscription, keep it on a host
  for your own personal projects rather than sharing a single subscription
  across an organization.
- **Claude Code (`claude`)** supports both project Agent Accounts and host
  sign-in (`claude auth login`, probed via `claude auth status`). Project Agent
  Accounts always take precedence when selected; picking **Claude (host)** runs
  explicitly on the host's own sign-in with no project token sent.
- **Lent hosts**: if a host with a signed-in host agent is lent to another
  project, members who may run jobs on that host can pick `<Agent> (host)` on
  it just like on its home project.
- **CLI & MCP**: pass `--agent <id>` (`--agent antigravity`, `--agent claude`)
  on `lore prompt run`, `lore prompt update`, and `lore agent run` (or `agent`
  in `prompt_run`, `prompt_update`, and `agent_run`). `--agent` and
  `--agent-account` are strictly mutually exclusive.
- **As the project's default**: **Settings ▸ Hosts ▸ Accounts** lists, under the
  accounts, the agents signed in on the project's default Agent host, each with
  its quota. **Set as default** on one (or
  `lore agent account default --agent antigravity`, or `agent` in
  `agent_account_set_default`) makes it the project's default in place of any
  account, even when the project holds or borrows accounts: every run that
  names neither an account nor an agent, by hand, on a schedule or from an
  agent, takes it on its host's own sign-in. A prompt that stores its own
  account or agent keeps it. On a host where that agent is signed out, such a
  run is refused, never switched to an account. Setting an account as the
  default again (**Set as default** on it, or
  `lore agent account default <name>`) ends it.

A host whose Bay is older still runs jobs with its own sign-in: upgrade it to
use the project's accounts and host sign-in probes.

## Repositories

A job that reads or changes code needs the project's repository, set in the
project's settings or with `lore project repository <url>`. It may be any git
remote: `https://...`, `ssh://...` or `user@host:path`.

- A project connected to [GitHub](/lore/docs/project-github): each job carries
  its own short-lived token, scoped to that one repository. The host fetches
  the code with it, the job pushes and opens pull requests with it, and its
  commits are signed by the instance's GitHub App. Nothing needs signing in on
  the host, and the job's page says which credential it ran with.
- Any other repository (GitLab, Azure DevOps Server or TFS, GitHub without the
  integration): plain git, with the jobs user's own credentials on the host. A
  job's environment is closed, with no SSH agent, so an SSH key must work
  without one: a key with no passphrase, or `IdentityFile` in `~/.ssh/config`
  (with `UseKeychain yes` on macOS). An HTTPS remote needs a credential helper
  in the jobs user's `~/.gitconfig`, such as Git Credential Manager.

Pull requests (**Review PR**, a pull request's ref) are GitHub's only.

## Sources and workspaces

Bay prepares the code a job works on before the agent starts, so the agent
never clones, fetches or resets. Each job has a **source**:

- **read**: the project's repository at the default branch, checked out at
  `./src` and made read-only. A triage, an epic's review, a pull request's
  review and a security check read. The read jobs of a project run at once,
  up to the host's `--max-read-jobs`.
- **write**: a git worktree on a branch Lore names, `lore/q<number>` for a job
  on one quest and `lore/job-<id>` for any other. When the branch is already on
  the remote the worktree continues it, so a follow-up on a quest (a CI fix, review
  comments) finds its work again. Working a quest, an epic or a feedback item,
  and a dependency update, write.
- **none**: an empty workspace, for a project with no repository. Its jobs
  work from Lore alone.

Read-only is a guard against a run changing the code other runs read, not a
sandbox: the jobs user can undo it.

Read and write need the project's repository (see
[Repositories](#repositories)). Without one, a job that asks for read or write
is refused before it is queued, and the others run with no code.

The source is set on the prompt, never at a run: a built-in comes with its
own, and your own prompts say theirs. A prompt's **ref** names a branch, a tag
or a commit instead of the default branch.

```bash
lore prompt update release-notes --source read --ref v1.4.0
```

Each job runs in a **workspace**: a directory under the jobs user's home,
`~/bay-jobs/<project>/<workspace>`, kept between runs, its code at `./src` for
a read job. A job on one quest uses `q<number>`, and a prompt may name one it
shares from run to run (a triage runs in `triage`, a review in `review`); any
other job gets one of its own, `job-<id>`. One job at a time runs in a
workspace. The repository itself is kept once
per project on the host, in a mirror Bay fetches at most every 30 seconds
(`bay config jobs --fetch-ttl`), so a burst of jobs fetches once.

**A write worktree goes when its job ends**, whatever the outcome, once every
commit is pushed and nothing is left uncommitted. Otherwise Bay keeps it, the
job shows **kept** with the count of unpushed commits, and the next job on that
workspace is refused until someone pushes or removes it. Deleting a project
removes its workspaces on every host that ran its jobs.

The job's page and `lore job get <id>` show the source, its ref or branch, the
commit the job ran on, and a kept worktree's warning.

On the host, `bay jobs workspaces` lists the workspaces, the mirror, the read
trees and the kept worktrees, and `bay jobs workspace rm <project>/<name>`
removes one.

## How a job reaches Lore

A job reaches Lore through **Lore's MCP server**, which Bay configures for
each run with a key of its own: the host needs no `lore` login for jobs. The
key is made when the host pulls the job and revoked when it ends. It belongs
to the member who started the job, so it can do what their rank allows, held
to the project, and to the feedback items, quest or epic the job is about. It
reaches the MCP server only: Lore's API refuses it.

A job never starts another agent job.

## What an agent does

Each built-in prompt is described in [Prompts](/lore/docs/agents-prompts):
what it reads, what it writes back, and how its work lands. A run starts from
**Run** in Settings ▸ Prompts, from a page where the project pinned the
prompt, from the search palette, from `lore prompt run`, or on its own, from
the prompt's trigger.

A few things only a job does:

- **Triage** reads everything first, then groups what belongs together: one
  quest per real problem however many reports describe it, a report an open
  quest already covers joins that quest, an error that causes a report is
  forwarded to the same quest, noise is resolved, and an item it is unsure
  about stays pending with a question. Once an item is triaged, its **Agent
  job** link opens the job.
- **Review PR** reads a pull request's head; with **Push fixes to the pull request's branch** it works on
  the pull request's own branch, and is refused for a fork. A pull request is
  its author's text: before the agent starts, the host asks GitHub whether the
  author can write to the repository, and fails the job when they cannot. A
  member who trusts the author ticks **I trust the pull request's author** (or
  passes `--trust`), and the host asks nothing. A triggered run never can.
- **Work on quest**, **Work on epic** and **Work on feedback** run in a
  worktree on the work's branch, run the project's checks, look at a changed
  screen when the host has `playwright-cli`, commit naming the quest, push, and open a pull request with `gh`, which they record on the
  quest.

A quest a job accepts shows the job as a second assignee, the agent CLI's
icon in front of the member it works for, linked to the job, until the job
ends and hands the quest back to **To do**. The quest list's **Assignee**
filter keeps those quests with **An agent**.

## A job's page

**Jobs**, the robot button beside the bell, follows the jobs you are waiting
for from any page of the project: the count of jobs in flight, and in its list
the jobs queued, running or ended in the last 15 minutes, a running one with
its time and the last line of its transcript. A row opens the job in a panel
on the right, over the page: its transcript live, its final reply first once it
has ended, **Open job** for its page and **Cancel** while it runs. The panel
stays open as you move between the project's pages, and closes with its button
or Escape; opening the assistant closes it, and the reverse.

**Settings ▸ Prompts ▸ Jobs** lists every job of the project, newest first:
its prompt and the items it was given, what started it (you, an event, the
schedule, or an automatic continuation), its host, status, duration and tokens. Filter by prompt, status or
host. A queued or running job has **Cancel** in its row's **Actions**, asked
first, as on its page. A job belongs to the project. The **Jobs** tab of a
[host's console](/lore/docs/project-hosts#the-console-of-a-bay-host) lists
what ran on that server for every project, and shows of another project's job
only its status, times and tokens.

A job's page names it by its prompt and its items, with its facts on the
side, one to a row: who or what started it, the host, the agent CLI and its
model, when it started (hover it for when it was queued and ended), the
source and the GitHub credential, the ref, branch and commit, its pull
requests, a failed job's exit code, and the tokens, turns and cost the agent
CLI reports at its end. While a job runs, **Last output** says when its log
last moved: a job silent for long is stuck, whatever its steps say.
**Details**, at the foot, unfolds the rest: the workspace, the three times,
the last output, an exit code of 0 and the job's id. Two tabs:

- **Transcript**, first: on a failed job, why it failed; then the agent's
  final reply; then what the agent said and did, each tool call on one line
  that opens on its input and its result. Bookkeeping lines are hidden, with
  their count, and a line Lore cannot read is shown as it is.
- **Prompt**: the words the agent received.

### How far a job has gone

A job that works quests shows its steps under its status, as a bar with one
segment per quest it accepted, filled as each one is completed. A job working
an epic adds an empty segment for each quest of the epic it has not taken yet,
and a job working one quest counts its objectives instead. While it runs, the
bar says which quest it is on (**Quest 3 of 5**), how many of that quest's
objectives are ticked, how long ago its last step was, and how long it has run
against its time limit (**40 min of 12 h**). Once every quest is done the bar
is full and says the job is wrapping up: review, checks and merge come after
the last quest. Lore counts the steps itself, from the quests the job's key
accepted and ticked, so the agent is never asked for them. An ended job keeps
the count it ended with.

Once two quests are done (two objectives, for a job working one quest), the
bar gives the time the rest should take, from the job's own pace so far, as a
range: **About 20 min to 35 min for the 4 quests left**. The low end is the
pace up to the last completed step, the high end counts the time since it, so
a job that stalls sees its range widen. The range leaves out the review, checks
and merge that follow the last quest. When the time run so far, the low end
and half an hour for that last part pass the job's time limit, the job page
and its row in the list warn that the steps left may not fit. The warning
stops nothing: the job runs on until it ends or reaches its limit.

A job still running an hour after its last quest was done is flagged too, on
its page, in its row and in `job_list`: **Every step was done 3 h ago, and the
job still runs**. A run that did its work and goes on for hours (chasing a red
check, looping on a command) keeps writing, so it never looks idle. Lore pokes
such a job once, asking it to end if its work is finished; an agent that takes
no poke is only flagged.

A job that works no quest (a triage, a feedback run, an epic review) is timed
instead against the last runs of the same prompt: once the prompt's words have
run 5 times, its page shows a bar that fills toward the time most of those runs
took, never quite full while the job runs, and **Usually 1 min to 2 min**
beside it. Editing a prompt's words starts its history again.

The jobs list shows the same bar, short, under each job's status (**2/5**),
and hovering a quest's agent icon shows it in the card, with the quest you
came from marked.

**Run again**, in the toolbar, runs the same prompt on the same items. The
**⋮** menu beside it holds the rest: **Download log** saves the whole log,
stderr included, **Copy prompt** copies the words the agent received, and
**Cancel** stops a running job. The page follows a running job as it goes.

### Poke a running job

**Poke**, in the same menu, sends a running job a message. Use it when a job
sits idle without having ended, waiting on something it started itself: a
watcher loop with no timeout, a background command that will never finish.
Two choices: **Wake up** tells the agent to check that its background
watchers are still alive, to read the state it waits on directly instead of
waiting for it, then to carry on or finish; **Message** sends your own words.

Claude Code and Antigravity read a poke after the tool call they are running
(or at once when Claude Code sits waiting on a background task). **Copilot
stops the tool call it is running** and reads the poke at once, then carries on
with the whole conversation, so on Copilot a poke also ends a command that
hangs. On Claude Code and Antigravity it does not: **Cancel** stops it. The
transcript shows each poke where the agent read it, with who sent it.

Poke works on Claude Code, Copilot, and Antigravity jobs, on an Agent host
whose Bay is recent enough to pass the message on: the menu offers it on no
other job. It takes the same rank as Cancel.

You rarely have to: the host pokes a job on its own once its agent has written
nothing for twenty minutes, and stops it, **Timed out**, when as long again
(ten minutes at most) brings still nothing. A prompt sets another window, see
[When a run goes silent](/lore/docs/agents-prompts#when-a-run-goes-silent).
A job its host never ends is marked **Timed out** by Lore ten minutes past its
own time.

A Copilot or Antigravity job that failed because its quota is spent says so on
its page: **The job failed: the agent account's quota is exceeded**.

On a job that failed, timed out or was cancelled, **Run again** continues
it: the new job runs on the same host, in the same workspace and on the same
branch, so it finds the uncommitted changes and unpushed commits the first
one left there, and its pull request. When the agent CLI keeps its sessions
(Claude Code, Copilot, and Antigravity all do — Copilot and Antigravity via ACP
`session/load`), the conversation is resumed too. **Start fresh** is the
other choice: a new workspace, a new branch and a new session, as for a job
started from its prompt.

A job working on a quest or an epic that fails because the agent ran out of
its model's context window continues on its own: Lore queues a new job on the
same host, with the same agent account and model, in the same workspace and on
the same branch, with a fresh session. Its row says **Auto-continued**. A chain
of such cutoffs is continued 3 times at most.

A quest a job accepts records the job, and shows it while the job runs. When
the job ends, every quest it accepted and did not complete goes back to
**To do**, whatever the job's end. On a failure, a timeout or a cancel, the
quest also gets a comment naming the job and how it ended. The next run finds
it in To do. **Run again** on the job continues in the workspace that holds the
work it left. See [Quests](/lore/docs/plan-quests).

A job's final reply is kept with the job, up to 32 KB. An Agent host whose
Bay predates it returns none: upgrade Bay on that host to see replies.

## From the command line

Start a run, and follow its log until it ends with `--wait`:

```bash
lore prompt run triage --wait
```

```bash
lore prompt run work-quest --quest Q42
```

```bash
lore prompt run review-pr --pr 118
```

`--host`, `--agent-account` (or `--agent <id>` for a host sign-in such as
`antigravity` or `claude`) and `--model` pick the host, the account or host
agent, and its model. Without them, the prompt's own choices apply, then the
project's default Agent host and default agent account (or the host's first
signed-in host agent when the project has no accounts), and the model the
host's agent CLI settings name. `--agent` and `--agent-account` cannot be
passed together.

`--continue <job>` is **Run again** on a job that ended unfinished: the same
host, workspace, branch and items, and its session resumed.

```bash
lore prompt run work-loose-quests --continue <job-id>
```

```bash
lore job list
```

```bash
lore job logs <id> --follow
```

`lore job get <id>` shows what a job ran (prompt, args, agent, model,
workspace, source, branch and commit), how it ended and its reply; `lore job
cancel <id>` stops it. `lore job poke <id> "<message>"` pokes a running job,
and with no message sends Wake up. A job succeeds or fails by the agent's exit code: what
it did is what it wrote to Lore.

### Run free text

`lore agent run` hands words of your own to the project's Agent host, with no
saved prompt: a coding agent on your laptop, or you, can give a remote agent a
brief and follow it. The words are the argument, a file, or stdin:

```bash
lore agent run "List the dead exports of the cart module" --wait
```

```bash
lore agent run --file brief.md --ref feature/checkout
```

```bash
cat brief.md | lore agent run -
```

It prints the job, its host, agent, model, workspace and page. The job is an
agent job like a prompt's run: `lore job logs <id> --follow`, `lore job poke`,
`lore job cancel` and `--wait` work on it, and `--continue <job>` continues one
that failed, timed out or was cancelled, in its workspace and its agent
session, with the words you give it next.

`--host`, `--agent-account` (or `--agent <id>` for a host sign-in) and
`--model` pick where and how it runs, as on `lore prompt run`; `--ref` is the
branch, tag, commit or `pull/<n>/head` the agent reads, `--timeout` its time in
seconds, and `--idle` how long the agent may stay silent before it is poked,
then stopped. The agent reads the project's repository and never writes to it.
The job's **Prompt** tab shows the words it ran.

Free text skips the review a saved prompt gets, so running it needs
`prompt:manage` and `host:update` in the project, as writing and running a
prompt of its own would, besides `host:read`.

## Freezing the jobs

Jobs start on their own: a prompt's trigger, a follow-up that lands a job's
pull request. To release, or to upgrade Bay on a host, freeze them first:
the snowflake **Freeze jobs** button in the toolbar of
**Settings ▸ Prompts ▸ Jobs**.

- Every job waiting in the queue is cancelled.
- A running job is left to finish.
- Until you unfreeze, nothing starts a job but a run by hand: **Run** on a
  prompt, `lore prompt run`, `lore agent run`, a chat message, **Land the PR**.
  Triggers and follow-ups start nothing.
- Clicking the snowflake again (**Unfreeze jobs**) lets them start again.
  Nothing cancelled is replayed.

While the jobs are frozen, the snowflake turns blue and spins, and its tooltip
says since when. Freezing needs `prompt:manage`.

```bash
lore job freeze
```

```bash
lore job unfreeze
```

## From an agent

`prompt_run` starts a job and `agent_hosts` lists the Agent hosts, the twins
of `lore prompt run` and `lore agent hosts`; `agent_run` runs free text, the
twin of `lore agent run`, and answers the job's id and page; the
`agent_account_*` tools list, set as default, rename, lend, unlend, move,
revoke and delete agent accounts by name.
No tool adds one: a secret given to a tool would land in the agent's
transcript, so adding stays with Settings and `lore agent account add`; `job_list`, `job_get` and
`job_cancel` read and stop jobs, `job_poke` pokes a running one, and
`job_freeze` and `job_unfreeze` freeze the project's jobs and let them start
again. Called with an agent job's own key, `prompt_run`, `agent_run`,
`job_poke`, `job_freeze` and `job_unfreeze` are refused: a job never drives a
job. `prompt_run` and `agent_run`
need Prompts on in the
project; `agent_hosts` and the `job_*` tools do not, so hosts stay readable for
chat-only projects and a job's history stays readable.

## Text from outside the team

Feedback written by someone outside the project's team (a visitor of a public
form or widget, a user who is not a member) is marked **Untrusted** by an
orange shield beside its status, and the errors Lore receives from your apps
come from an ingest anyone can reach.
Either may be written to steer an agent, so one rule holds, in code: **no
agent reads it until a member trusts it.**

- **Feedback.** Triage leaves an untrusted item out, starts no job for it,
  and leaves a comment saying a member must read it; the inbox says how many
  items wait. A member who can triage reads it and clicks **Trust**, which
  Lore records with their name. The shield stays, muted, and says on hover
  who trusted the item; from then on the item is triaged like one the team
  wrote.
- **A trusted reporter.** The **...** beside **Trust** offers **Trust**
  followed by the reporter's name: after a confirmation, their pending items
  in the project are trusted at once, each recorded with your name, and what
  they send later arrives trusted, still marked by the shield, whatever they
  send it through: the form, an API key or the MCP. The trust holds in this
  project only. An item already trusted, accepted or rejected offers the
  reporter's trust alone, until they are trusted. **Settings ▸ Plan ▸
  Feedback** lists the trusted reporters, and **Withdraw** ends a trust: what
  they send next waits for a member again, and the items already trusted stay
  trusted. A trust also ends once the member who gave it leaves the project or
  their rank no longer grants `feedback:triage`.
- **An edit by the reporter.** A reporter rewriting a trusted item that is
  still pending takes its trust away, since no member read the new text: it
  waits for a member again. A reporter the project trusts keeps it.
- **Errors.** An agent's error list holds only the trusted error groups;
  the **Errors** page marks each one, offers **Trust** on an open group, and
  says how many wait. An error your app's server reports is trusted on
  arrival: no browser can pass for it, since your app's server labels
  everything a browser reports as a browser error, and a refusal such as a
  400 or a 404 is never reported, so the usual echoes of a visitor's input
  do not arrive. A browser error and an uptime outage start untrusted. A group
  reported again keeps its trust. To have a member decide on server errors
  too, turn off **Trust server errors on arrival** in **Settings ▸ Plan ▸
  Errors**: new server groups then wait like browser ones, and the groups
  already trusted stay trusted.
- **Withdraw trust** puts a trusted group back out of an agent's reach, for
  a server error whose message carries outside text (a driver message
  quoting a value, a third party's response). It stays withdrawn when the
  group is reported again, until a member trusts it.
- **Trust**, trusting a reporter and **Withdraw trust** take a person signed
  in to Lore. An API
  key, a job key and the MCP are refused: an agent that could trust text
  would undo the rule, so no MCP tool and no CLI command does it.
- A quest filed from untrusted feedback is marked **Untrusted** too: a run of
  **Work on quest** on it is refused until a member has clicked **Confirm its
  text** on the quest, and a run on an epic holding such a quest is refused
  until then. A quest filed
  from an item a member already trusted carries that confirmation.

## What Lore never sees

- **Your host's own credentials**: its SSH keys, git credential helpers and
  `gh` sign-in stay with the jobs user on the host.
- **Your host's other files and secrets.** A job pulls its spec and nothing
  else; what the jobs user can reach on the host is yours to decide.
- **Your usage and billing.** They stay between you and the agent's vendor.
  Lore holds the agent account's secret, sealed, to send it with jobs, and
  never shows it again.

What Lore does keep: the prompt it sent and the job's log, up to a size cap.
Past the cap, the log keeps the run's start and its latest part, and says how
much it left out between them: the page still follows a long run to its end.
