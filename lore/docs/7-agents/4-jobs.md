# Agent jobs

An agent job is an agent CLI (Claude Code, GitHub Copilot CLI, Antigravity or Codex,
`agy`) run by Lore on one of your own machines: a
[prompt](/lore/docs/agents-prompts) run there, to triage the feedback inbox and
the open errors into quests, review an epic's plan, or work a quest into a
branch that Lore lands. You provide the machine and install the tools; Lore says
what to run, starts it, and shows its log. The agent does the rest itself, with
the tools it finds there, and writes what it did back to Lore.

A job needs [Prompts](/lore/docs/agents-prompts) on in the project that asks
for it, whichever project the machine belongs to: a machine lent to your
project runs your jobs while Prompts is on in yours. With Prompts off, no job starts
and the pages offer none, but the jobs already run stay listed with their
logs.

Claude Code and Copilot CLI jobs usually sign in with one of the project's
[agent accounts](#agent-accounts), which Lore holds and sends with each job,
keeping the secret out of the job's log. Any agent signed in on the machine
itself (including Antigravity, which has no API key or token and uses a
personal Google AI Pro or Ultra sign-in there, or a signed-in Claude Code) can
also be picked explicitly as **`<Agent> (host)`** (see
[Host sign-ins](#host-sign-ins)).

## Set up a machine for jobs

An agent job runs on a [machine](/lore/docs/project-hosts) whose `runners`
module is on: Lore calls it an **Agent host**. There is no sandbox: a job runs
as a Unix user of that server, with that user's tools and credentials. Pick a
server you would hand to a colleague for the same work, and give that user only
the access the jobs need.

To run a job you need the machine with runners on, an account serving `agent`
(or a signed-in host agent), and **Prompts** on in the project.

**1. Add the machine.** See
[Add a machine](/lore/docs/project-hosts#add-a-machine). Installed as root, Bay
runs its jobs as a dedicated jobs user; installed without `sudo`, it runs them
as you.

**2. Set up the jobs user.** On the server:

```bash
sudo bay runners setup --user bay-agent
```

It creates the user when the server has none, records it and the PATH jobs see,
lists the tools that user has with their versions and sign-ins, and prints the
command that signs in each one only the machine can sign in (Antigravity, Codex, the
`cf` CLI). Claude Code, Copilot CLI and `gh` need no sign-in there: each job
gets its credentials from the project, an agent account for the first two and
a GitHub token of its own for `gh`. It installs nothing, and
fails while no agent CLI (Claude Code, Copilot CLI, Antigravity or Codex) is installed
for that user: install one and run it again. A Bay installed without `sudo`
takes no `--user`: run `bay runners setup`.

A job never runs as root. The jobs user guards against accidents, such as a job
writing over Bay's files; it is not a security boundary.

**Install an agent CLI for the jobs user**: Claude Code, GitHub Copilot CLI,
Antigravity (`agy`), OpenAI Codex (`codex-acp`), or any combination of them.
Claude Code and Copilot CLI need no sign-in on the machine when used with
project accounts; Antigravity (`sudo -iu bay-agent agy acp --login`) and Codex
(below) sign in there.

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

Codex installs as its Agent Client Protocol adapter, which brings its own
Codex and needs Node. Then sign it in with a ChatGPT subscription: it prints a
code to enter in a browser on any device.

```bash
sudo -iu bay-agent bash -c 'npm install --prefix ~/.npm-global -g @agentclientprotocol/codex-acp'
sudo -iu bay-agent bash -c '~/.npm-global/bin/codex-acp cli login --device-auth'
```

The jobs user's `~/.claude/settings.json` still sets the model a job runs with
when it names none. A credential set there (or in the machine's managed
settings) that Claude Code would use instead of the account, such as
`ANTHROPIC_API_KEY`, `ANTHROPIC_AUTH_TOKEN`, `apiKeyHelper` or a cloud
provider's variable, fails every job at start, naming the setting to remove.

For Copilot, the jobs user's `~/.copilot/settings.json` sets the default model
the same way. A model provider of your own in that folder (a `providers.json`
that declares one, or a `modelProviderId` in `settings.json`) fails every
Copilot job at start, naming the file. The MCP servers the jobs user declares
in `~/.copilot/mcp-config.json` load beside Lore's in every Copilot job, and
each job's log names them.

**Install `git`.** A job that reads or changes the project's code needs it,
and the project's repository (see [Repositories](#repositories)). Install `gh`
too if a job reads the GitHub Actions runs of a project that is not connected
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
opens the screens a branch changes, and a use case run plays the app.
Each says on the quest or the run what it looked at.
Without it, the job says no browser check was made.

```bash
sudo -iu bay-agent npm install -g @playwright/cli
```

`playwright-cli` opens Google Chrome by default, so the server needs Chrome
itself: on Debian and Ubuntu, Google's `google-chrome-stable` package.
Playwright's own Chromium is not enough for it.

A job cannot attach a screenshot: it describes what it saw in words.

**A machine that runs a project's checks needs the project's toolchain.** A job
runs the checks the repository's agent instructions name, as the jobs user: its
runtime and package manager (Node and Yarn, Go, ...), and for end-to-end suites
the browser they drive (`npx playwright install chromium` for a Playwright
suite). A check the machine cannot run fails the job's work, not the machine.

A job finds its tools on the jobs PATH, which `bay runners setup` records from
the shell it runs in, plus the agents' own folders under the jobs user's home:
run it again after you install a tool somewhere new.

There is no sandbox: the app a job starts and the browser it opens reach
whatever the jobs user reaches, on this machine and on the network.

Docker is the exception: a job cannot use it until you turn on **Docker
access**, under **Runners** on the machine's **Settings** tab (`runners:docker`,
off by default).

⚠️ **Docker access** is for every job on the machine, AI jobs included, and a job
that uses Docker can become root on the machine. See
[Docker in jobs](/bay/docs/guides-lore-connector#docker-in-jobs).

**3. Turn runners on.**

```bash
sudo bay set runners:enabled true
```

⚠️ Once Lore holds a configuration for the machine, what it sends replaces the
file on the server: add `"runners": { "enabled": true }` to the configuration
on the machine's **Settings** tab instead (see
[Configure it](/lore/docs/project-hosts#configure-it)).

A machine runs its jobs in three lanes, each with its own limit:

| Lane                                                          | Default | Key                         |
| ------------------------------------------------------------- | ------- | --------------------------- |
| Jobs that **change code**                                     | 1       | `runners:concurrency:write` |
| **Read and no-code jobs**: one-shot prompts that do not write | 8       | `runners:concurrency:read`  |
| **Chat sessions**, from rooms and the assistant panel         | 4       | `runners:concurrency:chat`  |

Each job that changes code runs the project's checks, so the server's cores
decide how many it takes. A prompt whose source is write is one, even in a
project with no repository, where its job finds no code prepared and clones it
as the project says. Jobs that only read the code share a workspace; a job that
changes code has its workspace to itself. A triage or a review never waits
behind a job that works a quest, and a chat session stays warm for 3 minutes of
idle time between turns. A CI job marked **Exclusive** takes every write slot of
its machine, so jobs that change code wait there until it ends: see
[A job that runs alone](/lore/docs/build-ci#a-job-that-runs-alone).

**Check the machine.** `sudo bay doctor` checks the jobs user, that an agent CLI
is installed, that the tools only the machine signs in are signed in, and that
`lore` is not. A Claude Code, Copilot CLI or `gh` with no sign-in on the machine
is noted, not warned about: jobs sign them in with the project's credentials.
`lore agent hosts` (and `agent_hosts`) says for each tool where a job gets its
sign-in, and only a tool marked `needed` asks for one on the machine.
The machine's **Runners** tab in Lore shows what its runners module reports,
and `lore agent hosts` lists the project's Agent hosts.

**4. Add an account.** See [Agent accounts](#agent-accounts):

```bash
lore account create team-max --provider claude
```

**5. Run a job.** From a terminal, or with the `agent_run` MCP tool:

```bash
lore agent run "List the dead exports of the cart module" --wait
```

A project uses its own Agent hosts and the ones lent to it. A run that names no
host, and whose prompt and bot set none, runs on **Auto**: it waits in the
project's queue and starts on the first machine free that can run it, the ones
set to Auto first, then the Spare ones (see
[New runs](/lore/docs/project-hosts#new-runs)). **Run** opens on the prompt's
machine, else on **Auto**, which names the machine it would take now, or says
that the run would wait. Each machine in the dialog's **Machine** list shows its
free slots, or why it cannot run the prompt.
On Auto, the accounts and models offered are those of every Auto and Spare
machine. Pick a machine to run there instead, a By name one included.

## Agent accounts

An agent account is what a job's agent signs in with. Lore holds it for the
project, sealed, and sends it with each job; the machine puts it in the agent's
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
job's session shows the new turn only: the conversation so far, which Copilot
replays first, stays in the raw log.

**GitHub Enterprise Cloud with data residency** (an address under `ghe.com`):
the Agent host names your tenant, since a server serves one company. On the
server:

```bash
sudo bay set runners:copilotHost acme.ghe.com
```

Bay sets it as `COPILOT_GH_HOST` on Copilot jobs only; a job never takes
`GH_HOST` from the machine. The account's token is then one made on your
tenant. `sudo bay del runners:copilotHost` goes back to github.com. Once Lore
holds a configuration for the machine, set `runners.copilotHost` there instead.

Add one in **Settings ▸ Accounts**, with **+** (**Add an account**), or from a
terminal, which reads the secret without printing it:

```bash
lore account create "Team subscription" --provider claude
```

```bash
lore account create "Billing key" --provider claude --kind api_key
```

```bash
lore account create "Team Copilot" --provider copilot
```

The secret is read from the terminal without echo, or from stdin when it is
piped, never from an argument, where the shell history would keep it.

An agent account is an [account](/lore/docs/project-accounts) serving the
`agent` capability: defaults, lending, moving, revoking and the permissions
are the same for every account, and that page covers them. What is particular
to jobs:

- **The default.** The project's default for `agent` (**Set as default**, or
  `lore account default <name> --capability agent`), else its oldest
  account, is what a run that names no account takes, by hand, on a
  schedule, from the CLI or from an agent, and what **Run** opens on. A
  prompt may store its own account in its settings, or keep **Project
  default**. `lore prompt run` and `lore prompt update` take
  `--agent-account <name>`.
- **Lending** hands the secret to the borrower's jobs, on the machines the
  borrower trusts.
- **Moving.** The project an account leaves stops using it: when it was that
  project's default, its jobs take its next account, and its prompts that
  name the account fail until they name another.
- **Revoking** fails every job that uses the account from then on.
- **A Claude subscription's or a Copilot account's quota** shows on the
  Accounts page: a Claude subscription's as of its last job, a Copilot
  account's as GitHub last said, within 15 minutes. While a window is spent, a job that
  would take the account is refused, naming the account and when it resets.

**No account, no job, unless a host sign-in is available.** A run with no
account and no signed-in host agent fails at start. A project with zero accounts
can still run jobs on any machine that reports a signed-in host agent (such as
**Antigravity (host)** or **Claude (host)**). A named or revoked project account
never silently falls back to a host sign-in.

### Host sign-ins

Any registered agent CLI that is signed in on the machine itself appears in the
**Agent account** picker alongside the project's accounts as
**`<Agent> (host)`**, for example **Antigravity (host)** or **Claude (host)**:

- **Antigravity (`agy`)** is host-only: it uses a personal Google AI Pro or
  Ultra subscription signed in on the machine with `agy acp --login` (there is
  no API key or token to store in Lore). Bay probes `agy usage --json` for
  sign-in status and live 5-hour/weekly quota buckets, and `agy models` for the
  live model list (such as `gemini-4-neon-high` and
  `gemini-pro-orchestrator-neon`). Because Antigravity uses a personal Google
  subscription, keep it on a machine for your own personal projects rather than
  sharing a single subscription across an organization.
- **Codex (`codex-acp`)** is host-only: it uses a ChatGPT subscription signed
  in on the machine with `codex-acp cli login --device-auth`, never an API key.
  Bay reads its sign-in, its live quota and its model list from Codex itself,
  with no model call. Both depend on the ChatGPT plan: a free plan has one
  30-day quota window and only the Luna models, and a job that asks for a model
  outside the plan's list, such as `gpt-6.3-astra` there, fails at start naming
  it. Bay keeps the account's email out of the job's log. Sign each
  machine in on its own: Codex rewrites its login as it refreshes it, so one
  copied to a second machine stops working. As with Antigravity, keep a
  personal subscription on a machine for your own projects.
  Codex support is **experimental**: it was tested on a free ChatGPT plan, not
  yet on a paid one.
- **Claude Code (`claude`)** supports both project accounts and host sign-in
  (`claude auth login`, probed via `claude auth status`). A project account
  takes precedence when selected; picking **Claude (host)** runs explicitly on
  the machine's own sign-in with no project token sent.
- **Lent machines**: if a machine with a signed-in host agent is lent to another
  project, members who may run jobs there can pick `<Agent> (host)` on it just
  like on its home project.
- **CLI & MCP**: pass `--agent <id>` (`--agent antigravity`, `--agent claude`)
  on `lore prompt run`, `lore prompt update` and `lore agent run` (or `agent`
  in `prompt_run`, `prompt_update` and `agent_run`). `--agent` and
  `--agent-account` are strictly mutually exclusive.
- **As the project's default**: **Settings ▸ Accounts** lists,
  under the accounts, the agents signed in on each machine set to Auto or Spare,
  each with its machine and its quota; the default agent, signed in on none of
  them, keeps one row that says so. **Set as default** on one (or
  `lore agent default antigravity`; no MCP tool does this) makes it the
  project's default in place of any account, even when the project holds or
  borrows accounts: every run that names neither an account nor an agent, by
  hand, on a schedule or from an agent, takes it on the sign-in of the machine that takes the run.
  A prompt that stores its own account or agent keeps it. On a machine where
  that agent is signed out, such a run is refused, never switched to an
  account. Setting an account as the default again (**Set as default** on it,
  or `lore account default <name> --capability agent`) ends it.

## Repositories

A job that reads or changes code needs the project's repository, set in the
project's settings or with `lore project repository <url>`. It may be any git
remote: `https://...`, `ssh://...` or `user@host:path`.

- A project connected to [GitHub](/lore/docs/project-github): each job carries
  its own short-lived token, scoped to that one repository. The machine
  fetches the code with it, the job pushes with it, and its
  commits are signed by the instance's GitHub App. Nothing needs signing in on
  the machine, and the job's session says which credential it ran with.
- Any other repository (GitLab, Azure DevOps Server or TFS, GitHub without the
  integration): plain git, with the jobs user's own credentials on the machine. A
  job's environment is closed, with no SSH agent, so an SSH key must work
  without one: a key with no passphrase, or `IdentityFile` in `~/.ssh/config`
  (with `UseKeychain yes` on macOS). An HTTPS remote needs a credential helper
  in the jobs user's `~/.gitconfig`, such as Git Credential Manager.

## Sources and workspaces

Bay prepares the code a job works on before the agent starts, so the agent
never clones, fetches or resets. Each job has a **source**:

- **read**: the project's repository at the default branch, checked out at
  `./src` and made read-only. A triage, an epic's review and a security check
  read. The read jobs of a project run at once,
  up to the machine's read limit.
- **write**: a git worktree on a branch Lore names, `q/<number>` for a job on
  one quest and `e/<number>` for one on an epic. **Work on loose quests**,
  **Work on feedback**, **Write the end-to-end spec**, **Dependency update** and
  **Vendor sync** work on one branch for the run, `b/<job>` (the first eight characters of the
  job's id), one commit per quest: each quest the run accepts keeps it, and Lore lands them from there.
  Any other job on no single quest starts on a local `scratch/job-<id>` branch
  it never pushes. When the branch is already on the remote the worktree continues it, so a follow-up on a quest (a CI fix, review
  comments) finds its work again. Working a quest, an epic or a feedback item,
  writing an end-to-end spec, a dependency update and a vendor sync write.
- **none**: an empty workspace, for a project with no repository. Its jobs
  work from Lore alone.

Read-only is a guard against a run changing the code other runs read, not a
sandbox: the jobs user can undo it.

In a repository hosted in Lore, Bay installs what the code needs, the `setup`
of `lore.json` or the install of the repository's lockfile (see
[CI pipelines](/lore/docs/build-ci)),
before the agent starts, a chat session that only reads aside: in a write
worktree every time, and in a read checkout once per commit, before it is made
read-only. A failing setup fails
the job before its agent spends anything, except when a Read-write chat session
goes on in its own worktree: what it left there may be what breaks the setup, so
the failure is logged and the bot carries on. `lore.json` is read from the default
branch, never from the branch the job works on.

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
`~/bay-jobs/<project>/<workspace>` (`runners:workDir` moves it), kept between
runs, its code at `./src` for
a read job. A job on one quest uses `q<number>`, and a prompt may name one it
shares from run to run (a triage runs in `triage`, a review in `review`); any
other job gets one of its own, `job-<id>`. One job at a time runs in a
workspace: a job that changes code holds its workspace on every machine of the
project, so two machines never work the same one at once. The repository itself is kept once
per project on the machine, in a mirror Bay fetches at most every 5 minutes
unless a ref is unknown (`runners:fetchTtlSeconds`), so a burst of jobs fetches
once.

**A write worktree goes when its job ends**, whatever the outcome, once every
commit is pushed and nothing is left uncommitted. Otherwise Bay keeps it, the
job carries a warning with the count of unpushed commits, and the next job on
that workspace is refused until someone removes it, unless it resumes that work
or its content is always rebuilt. Push its work first: completing a quest
removes its `q<number>` worktree, unpushed work included.

⚠️ **A kept `job-<id>` worktree is deleted after 7 days**, its branch with it,
unpushed commits and uncommitted changes included. `runners:workspaceTtl` on the
machine sets that time. Push what you want to keep before then. Deleting a
project removes its workspaces on every machine that ran its jobs.

The job session's **Workspace** tab and `lore job get <id>` show the source, its
branch and the commit the job ran on. `lore job get <id>` also shows a kept
worktree's warning, as does the card that ends the job's session, however the
job ended.

On the machine, `sudo bay runners workspaces` lists the workspaces, the mirror,
the read trees and the kept worktrees, and
`sudo bay runners workspace rm <project>/<name>` removes one.

## How a job reaches Lore

A job reaches Lore through **Lore's MCP server**, which Bay configures for
each run with a key of its own: the machine needs no `lore` login for jobs. The
key is made when the machine pulls the job and revoked when it ends. It belongs
to the member who started the job, so it can do what their rank allows, held
to the project, and to the feedback items, quest or epic the job is about. It
reaches the MCP server only: Lore's API refuses it.

A prompt run also gets a **run key**, for the `lore` command line: Bay puts it
in the agent's environment as `LORE_API_KEY`, with `LORE_URL` naming the Lore
the job came from, so `lore` works in the run without a `lore login` on the
machine. It belongs to the same member, is made and revoked with the job key,
and is scrubbed from the job's log. It is held to the job's project: a request
for another project, or one that names no project (the account, API keys,
other projects' lists), is refused, and so is git. It may read the project,
push and read artifacts, manage releases, push quality reports and deploy,
within the member's rank; it never edits pipelines or CI secrets. It reads no
quest: the job reads its quests through Lore's tools, which hide what nobody
on the team trusted yet. A
chat's job gets none, and neither does a job on a Bay older than 1.5.0.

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
- **Work on quest**, **Work on epic** and **Work on feedback** run in a
  worktree on the work's branch, run the project's checks, look at a changed
  screen when the machine has `playwright-cli`, commit naming the quest, push
  the branch and complete the quest. They open no pull request: Lore lands the
  branch (see [How work lands](#how-work-lands)).

A quest a job accepts shows the job as a second assignee, the agent CLI's
icon in front of the member it works for, linked to the job, until the job
ends and hands the quest back to **To do**. The quest list's **Assignee**
filter keeps those quests with **An agent**.

## How work lands

Lore lands work by branch, with no pull request. An epic is worked on its
branch `e/<n>`, one commit per quest; a loose quest on its branch `q/<id>`,
or with the others of its run on the run's `b/<job>`.
Nobody merges by hand and no job pushes to the default branch.

A quest a job accepts keeps the branch that job works on, shown under
**Branch** on the quest: that is where Lore looks for its commits. Outside a
job, `lore quest accept --branch` records one the same way. A quest with no
recorded branch is looked for on its epic's `e/<n>`, or its own `q/<id>`.

1. **Completing** a quest whose branch holds commits the default branch lacks
   makes it **Landing** (see [Epics](/lore/docs/plan-epics#the-statuses)). On
   an epic's `e/<n>` or a run's `b/<job>`, other quests' commits do not count:
   one closed with nothing to change is **Completed** at once.
   When the repository does not answer, the quest is **Landing**, so its work is
   never left behind.
   Under a review policy it may go to **Review** first, and lands once a member
   approves it.
2. **Waiting.** Lore waits **five minutes** after the last quest went landing,
   or the last write job ended, so the work of several jobs ending close
   together lands in one run. Each new one starts the five minutes again. A
   branch a job is still working on waits for that job to end, so a run
   pushing one quest after another is never landed half-way.
3. **Landing.** Lore starts the built-in **Land** job. When the machine is busy
   the job waits its turn, and takes every branch landing by the time it starts.
   It stacks them onto the latest default branch on the branch `lore/land`, runs the
   project's checks once on the whole stack ([Verify](/lore/docs/build-ci),
   when the project has a `verify` command, in `lore.json` or as a
   `package.json` script), fixes what goes red, and fast-forwards the default
   branch once it is green. With Verify, Lore itself refuses a default branch moved
   past a red or missing check. It deletes the branches
   whose quests all landed.
4. **Landed.** The push to the default branch records each commit on the
   quest it names, and completes the landing quests and their epics. A quest
   lands with the commit whose subject carries it, `fix: the login (#Q12)`. A
   commit that only mentions it, and a deploy or `lore commits push` whose
   history does, leave it **Landing** while the default branch lacks its own
   commit.

Lore lands quest by quest. A quest whose commit is too hard to land with the
others (a conflict, or a red check whose fix is not plain) is **dropped**, with
the later commits of its branch that need it: the job comments on it and tags
it `needs-answer`, and lands the rest of the branch. The branch is kept as it
is until all of its quests landed, and the dropped quest lands with a later
run once it is fixed. An epic stays **Landing** until its last quest lands.
If the default branch itself fails the same check, the job files the fix as a
quest and lands nothing: the branches stay landing until the next run.

A run that landed nothing is not started again on the same work. The next one
starts once something changed: a push to the default branch or to a waiting
branch, which Lore looks for every five minutes, or another quest going landing.
**Land now** starts one at any time.
A run that timed out, or whose machine was lost, is tried once more on the same
work. When a run cannot start, because no Agent host answers for example, Lore
keeps watching, and the next push to the default branch or to a waiting one
starts a run.

**Settings ▸ General ▸ Repository ▸ Landing** says when Lore lands:

- **Lore lands**, the default: on its own, once the five minutes run out.
- **Leave for review**: only when a member presses **Land now**.

**Review policy**, just below, says which finished quests a member approves
before they can land:

- **None (AI Fast Lane)**, the default: every one goes straight to **Landing**.
- **Always require review**: every one waits in **Review** until a member
  approves it. A job cannot approve one.
- **Risk-gated review**: only the quests tagged `migration`, `security`, `auth`,
  `billing`, `breaking`, `compliance` or `risk` wait in **Review**.

**Land now** skips the wait and lands what is waiting: the button beside the
policy in Settings, the one beside the waiting branches in the **Jobs** popover
(see [A job's session](#a-jobs-session)), `lore job land-now`, or the `job_landing_now` MCP tool. It
is refused while a landing job runs, when nothing waits to land, when the
project has no Agent host, or when Prompts is off.

Outside contributors' pull requests on GitHub stay outside this: Lore does
not land them, and merging one is a person's call on GitHub.

## A job's session

**Jobs** (the terminal button in the project footer status bar) follows the
agent jobs you are waiting for from any page of the project: the count of jobs
in flight (`0 jobs` when idle; the number alone on a phone), and in its upward popover the jobs queued,
running or ended in the last 15 minutes, a running one with its time and the
last line of its transcript. A row opens the job's session in **Bots**
mode. A middle or Ctrl/Cmd click opens it
in a new tab. **Move to…** and **Cancel** are in the session's toolbar. A right click on a
queued or running job, or the bell at the end of its row, offers
**[Notify me when it's done](/lore/docs/project-notifications)**: once, whatever
the outcome.

**Settings ▸ Prompts ▸ Jobs** lists every job of the project, newest first:
its prompt and the items it was given, what started it (you, an event, the
schedule, an automatic continuation, or the run before it), its host, status, duration and tokens. Search it, or filter by prompt, status or
host. A queued or running job has **Cancel** in its row's **Actions**, asked
first, as in its session. A job belongs to the project. The `host_jobs` MCP tool
lists what ran on a machine for every project, and shows of another project's job
only its status, times, tokens and
project.

A job's session is titled by its prompt and its items. The conversation shows
what the agent said and did, each tool call on one line that opens on its input
and its result, and its final reply. Once the job ends, a card sums it up: how
it ended and when, its time, turns, tokens and cost, and what it produced
(files, commits, Lore items, tests). On a failed job the card also says why, in
plain words when Lore knows the cause, with the raw reason below.

The inspector on the right has three tabs:

- **Touched**: the items and files the job worked on, and how far it has gone.
  A failed job's exit code is here too.
- **Workspace**: the workspace, the source, the branch and the commit, the
  GitHub credential when the repository is on GitHub, and the files sent in the
  conversation.
- **Session**: the prompt, the status and duration, the machine, the agent CLI,
  the account and the model, and the turns, tokens and cost.

The words the agent received are under **Prompt**, in the toolbar's **⋮** menu.

### Follow a check while it runs

A command that says how far it is gets a card that moves while it runs:

- **Verify** (`alepha verify`, `yarn v`) lists its steps, each with its state
  and its time. Click a step for the last lines it printed. Once the project
  has a run that passed, the steps to come show how long they usually take, and
  the header says about how long is left. The card folds to one line when the
  check passes, and says which step failed when it does not.
- **Tests** counts the tests passed and failed and the spec files left. Each
  failing test is named with its file and its message as soon as it fails, not
  at the end of the run. The shards of one suite share the card, even when the
  agent starts each by hand or in the background.

Both read what the command writes, on a machine whose Bay is recent enough: see
[Follow a run from another program](/docs/guides-testing-before-commit#follow-a-run-from-another-program).
Any other command keeps its line, and its card once it fails.

### See what a job does from anywhere

A running job that says how far it is shows it without being opened, as
**test 43%**: in the sidebar of **Bots**, in the jobs list of the status bar, on
the status bar itself (not on a phone) and in the title of its browser tab. It turns red as soon
as a test fails.

The right pane of a session has an **Activity** bar: how long the agent spent
thinking, running commands, and waiting on work it left in the background.

### A job that writes nothing

A job silent for half its idle time, ten minutes at most, turns amber and reads
**silent 14m** in the same places. Its session says above the message box when
its machine pokes it, then when it stops it, with **Poke** to wake the agent up
now and **Stop** to end the job. See
[When a run goes silent](/lore/docs/agents-prompts#when-a-run-goes-silent).

### How far a job has gone

A job that works quests shows its steps under its status, as a bar with one
segment per quest it accepted, filled as each one is completed. A job working
an epic adds an empty segment for each quest of the epic it has not taken yet,
and a job working one quest counts its objectives instead. While it runs, the
bar says which quest it is on (**Quest 3 of 5**), how many of that quest's
objectives are ticked, how long ago its last step was, and how long it has run
against its time limit (**40 min of 12 h**). Once every quest is done the bar
is full and says the job is wrapping up: review, checks and push come after
the last quest. Lore counts the steps itself, from the quests the job's key
accepted and ticked, so the agent is never asked for them. An ended job keeps
the count it ended with.

Once two quests are done (two objectives, for a job working one quest), the
bar gives the time the rest should take, from the job's own pace so far, as a
range: **About 20 min to 35 min for the 4 quests left**. The low end is the
pace up to the last completed step, the high end counts the time since it, so
a job that stalls sees its range widen. The range leaves out the review, checks
and push that follow the last quest. When the time run so far, the low end
and half an hour for that last part pass the job's time limit, the job's session
and its row in the list warn that the steps left may not fit. The warning
stops nothing: the job runs on until it ends or reaches its limit.

A job still running an hour after its last quest was done is flagged too, in
its session, in its row and in `job_list`: **Every step was done 3 h ago, and the
job still runs**. A run that did its work and goes on for hours (chasing a red
check, looping on a command) keeps writing, so it never looks idle. Lore pokes
such a job once, asking it to end if its work is finished; an agent that takes
no poke is only flagged.

A job that works no quest (a triage, a feedback run, an epic review) is timed
instead against the last runs of the same prompt: once the prompt's words have
run 5 times, its session shows a bar that fills toward the time most of those runs
took, never quite full while the job runs, and **Usually 1 min to 2 min**
beside it. Editing a prompt's words starts its history again.

The jobs list shows the same bar, short, under each job's status (**2/5**),
and hovering a quest's agent icon shows it in the card, with the quest you
came from marked.

**Run again**, in the job session toolbar, runs the same prompt on the
same items. The **⋮** menu beside it holds the rest: **Download log** saves the
whole raw log, stderr included, **Prompt** opens the rendered prompt the agent
received, **Copy prompt** copies it (until the prompt is cleared, 90 days after
the job ends), and **Cancel** stops a running job. Existing `/jobs/<jobId>`
links redirect automatically to the job session in **Bots** mode (or to
the CI run page for CI jobs).

### Move a waiting job

A job waits while its machine is busy or offline. A job that named no machine
waits for a free one: its card says **Waits for a free machine**, with the
reason, and how many of the project's jobs wait ahead of it; the jobs lists show
**Auto** where its machine goes, until one takes it. **Move to…**,
in the toolbar of a waiting job's session, sends it to
another machine of the project, its own or one lent to it, that runs jobs and
can run it.
Each machine says whether it could take the job now: **Free**, **Busy** in the
job's lane, or **Offline**, with how many jobs already wait there. A free one
starts it at once.

Lore sends a job that names its machine there as soon as its lane has room,
online or not. A job on **Auto** goes only to an online machine, and returns to
the queue when that machine stays offline for a minute before picking it up.
Until the machine picks it up, the job reads **waiting for its machine**, not
running: it still moves, and **Cancel** ends it at once. Once you move it, the
machine it left never runs it when it comes back.

Once a job runs, it stays where it started. A machine
that cannot run the job is refused with the reason, for instance when the
job's agent is not installed or not signed in there. A chat's turn, a job
resuming a conversation and a job continuing the worktree its machine kept
stay on their machine; a landing run, which rebuilds its worktree, moves. Moving a job moves that job only: a prompt pinned to a
machine keeps its pin. It takes the same rank as Cancel.

### Live steering and resuming a job session

While a job session runs on a message-capable runner (Claude Code, GitHub
Copilot CLI, Antigravity, or Codex), members holding both `machine:read` and the
prompt's required permission can send messages or drop files directly in the
session chatbox. Use it to share missing context, attach logs or screenshots,
or nudge a run waiting on a background task.

Claude Code, Codex and Antigravity read a mid-run message after the tool call they are
running (or at once when Claude Code waits on a background task). **Copilot
interrupts the running tool call** to read your message immediately before
carrying on, and the composer shows a notice when that applies. Attached files are shared
with the running job's scoped key only (even when the **Chat** capability is
off). Every member holding `machine:read` can view job sessions; members
without the prompt's permission see the composer in read-only mode.

Once a job session has ended (succeeded, failed, timed out, or
cancelled), replying in the chatbox starts a continuation run in the same
job session thread on the same machine, workspace, and branch, minting a
fresh job key bounded by the replying member's rank. If the previous run failed
because it hit the model's context-window limit, the reply automatically starts
a fresh model conversation in that same workspace instead of overflowing again.

A job that changes code for a quest or an epic can also ask you something, with
the `ask` tool: a decision it should not take alone. The question shows in its
session, a quest it was started on shows under **Asks**, and its run ends while
it waits.
**Answer and resume** starts it again with your answer, in the same workspace
and on the same branch, and **Skip** lets it decide alone. A triage, review or
landing run cannot ask.

You rarely need to nudge a quiet job by hand: the machine pokes a job on its
own once its agent has written nothing for twenty minutes, and stops it,
**Timed out**, when as long again (ten minutes at most) brings still nothing. A
prompt sets another window, see
[When a run goes silent](/lore/docs/agents-prompts#when-a-run-goes-silent). A
job its machine never ends is marked **Timed out** by Lore ten minutes past its
own time.

A Copilot, Antigravity or Codex job that failed because its quota is spent says so on
the card that ends its session: **The job failed: the agent account's quota is exceeded**.

On a job that failed, timed out or was cancelled, **Run again** continues
it: the new job runs on the same machine, in the same workspace and on the same
branch, so it finds the uncommitted changes and unpushed commits the first
one left there. When the agent CLI keeps its sessions
(Claude Code, Copilot, Antigravity and Codex all do; the last three via ACP
`session/load`), the conversation is resumed too. **Start fresh** is the
other choice: a new workspace, a new branch and a new session, as for a job
started from its prompt. A job that ran on Auto starts fresh on Auto again; one
that named its machine starts there.

A job working on a quest or an epic that fails because the agent ran out of
its model's context window continues on its own: Lore queues a new job on the
same machine, with the same account and model, in the same workspace and on
the same branch, with a fresh session. Its row says **Auto-continued**. A chain
of such cutoffs is continued 3 times at most.

A job changing code whose agent exits with a quest it accepted still in progress
is not **Succeeded**: it reads **Failed**, its reason starting with
`unfinished:` and naming the quests left. Lore continues it the same way,
whatever its prompt (a dependency update, a feedback item or a prompt of your
own as much as a quest or an epic), in the same workspace and on the same
branch, and resumes its conversation, 2 times at most. The comment Lore writes
on each quest left says whether a continuation follows. Past the second one,
the quests wait in **To do** for the next run.

A job its machine lost reads **Failed**, its reason starting with `lost:`, and
its session says it was lost: the machine restarted while it ran (Bay reports
it once it is back), or Lore found the job silent for ten minutes while the
machine, connected again, no longer ran it. A lost job never reads
**Cancelled** unless a member had asked to stop it. Lore continues a prompt's
lost run once, whatever the prompt, in the same workspace and on the same
branch, resuming its conversation when the agent had started one.

A job its agent account's provider stops for want of credit reads **Failed**,
its reason starting with `out_of_credit:`, and its session says the account
ran out of credit. Lore marks the account **Out of credit** (see
[Accounts](/lore/docs/project-accounts)), and resumes the job, when it left a
quest in progress, once the account works
again: in the same workspace, on the same branch, in the same conversation.
One job is resumed once; a resume that stops the same way waits for the next
time the account works.

A quest a job accepts records the job, and shows it while the job runs. When
the job ends, every quest it accepted and did not complete goes back to
**To do**, whatever the job's end. On a failure, a timeout or a cancel, the
quest also gets a comment naming the job and how it ended. The next run finds
it in To do. **Run again** on the job continues in the workspace that holds the
work it left. See [Quests](/lore/docs/plan-quests).

A job's final reply is kept with the job, up to 32 KB.

## From the command line

Start a run, and follow its log until it ends with `--wait`:

```bash
lore prompt run triage --wait
```

```bash
lore prompt run work-quest --quest Q42
```

`--host`, `--agent-account` (or `--agent <id>` for a host sign-in such as
`antigravity` or `claude`) and `--model` pick the Agent host, the account or host
agent, and its model. Without them, the prompt's own choices apply, then Auto
and the project's default agent account (or the first host agent signed in on
an Auto or Spare machine when the project has no accounts), and the model the
agent CLI settings name. `--agent` and `--agent-account` cannot be
passed together.

`--continue <job>` is **Run again** on a job that ended unfinished: the same
machine, workspace, branch and items, and its session resumed.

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
cancel <id>` stops it, and `lore job move <id> --machine <slug>` moves one
that waits, queued or not picked up by its machine, to another machine. `lore job poke <id> "<message>"` pokes a running job,
and with no message sends Wake up. `lore job land-now` lands every waiting
branch without the five-minute wait (see [How work lands](#how-work-lands)).
A job succeeds or fails by the agent's exit code: what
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
**Prompt**, in the **⋮** menu of the job's session, shows the words it ran, for
90 days after the job ends: the rendered prompt is then cleared, and the entry
goes from the menu.

Free text skips the review a saved prompt gets, so running it needs
`prompt:manage` and `machine:update` in the project, as writing and running a
prompt of its own would, besides `machine:read`.

## Freezing the jobs

Jobs start on their own: a prompt's trigger, the landing job that lands the
waiting branches. To release, or to upgrade Bay on a machine, freeze them first:
the snowflake **Freeze jobs** button in the toolbar of
**Settings ▸ Prompts ▸ Jobs**.

- Every agent job that waits is cancelled: those in the queue, and those sent to
  a machine that has not picked them up, an offline one for example. CI jobs are
  not: those waiting still run and new ones still start, so before you upgrade Bay on a
  machine that runs CI, wait for its CI jobs to end too.
- A job its machine has picked up is left to finish.
- Until you unfreeze, nothing starts a job but a run by hand: **Run** on a
  prompt, `lore prompt run`, `lore agent run`, a chat message and Land now. Triggers and the landing job start nothing.
- Clicking the snowflake again (**Unfreeze jobs**) lets them start again.
  Nothing cancelled is replayed, but the branches that wait to land are landed
  five minutes later, when Lore lands on its own.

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
`account_*` tools list, verify, set as default, lend, move, revoke and delete
accounts by name. No tool adds one: a secret given to a tool would land in the
agent's transcript, so adding stays with Settings and `lore account create`; `job_list`, `job_get` and
`job_cancel` read and stop jobs, `job_move` moves a waiting one to another
machine, `job_poke` pokes a running one,
`job_landing_now` lands every waiting branch without the wait, and
`job_freeze` and `job_unfreeze` freeze the project's jobs and let them start
again. Called with an agent job's own key, `prompt_run`, `agent_run`,
`job_poke`, `job_freeze` and `job_unfreeze` are refused: a job never drives a
job. `prompt_run` and `agent_run`
need Prompts on in the
project; `agent_hosts` and the `job_*` tools do not, so hosts stay readable for
chat-only projects and a job's history stays readable.

In an app that draws MCP Apps, such as Claude Desktop, a job started with
`prompt_run` or `agent_run` [shows as a live card](/lore/docs/agents-connecting#a-job-you-start-shows-as-a-live-card).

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
  reporter's trust alone, until they are trusted. **Settings ▸
  Quests** (under **Feedback**) lists the trusted reporters, and **Withdraw** ends a trust: what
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
  too, turn off **Trust server errors on arrival** in **Settings ▸
  Quests ▸ Feedback** (under **Errors**): new server groups then wait like browser ones, and the groups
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

- **Your machine's own credentials**: its SSH keys, git credential helpers
  and `gh` sign-in stay with the jobs user on the server.
- **Your machine's other files and secrets.** A job pulls its spec and nothing
  else; what the jobs user can reach there is yours to decide.
- **Your usage and billing.** They stay between you and the agent's vendor.
  Lore holds the agent account's secret, sealed, to send it with jobs, and
  never shows it again.

What Lore does keep, for a time: the prompt it sent, for 90 days after the job
ends, and the job's log, for 30 days and up to a size cap. Past the cap, the log
keeps the run's start and its latest part, and says how much it left out between
them: the page still follows a long run to its end.
