# Lore connector

Link a Bay machine to a Lore instance, so Lore can show what the machine runs,
send it its configuration and a fixed set of commands, and run agent jobs on
it, without opening any port on the machine.

The link is optional. A Bay with no `lore:url` dials nobody and is fully
operable over SSH, and a linked one still is: Lore is a second door, never the
only one. The browser side (adding a machine, its page, its ingress, lending
it) is in Lore's [Machines](/lore/docs/project-hosts).

## How it works

```mermaid
sequenceDiagram
  participant Bay as Bay (machine)
  participant Lore
  participant You as Member (browser)
  Bay->>Lore: wss://lore.example.com/ws/machines, Bearer mch_live_...
  Bay->>Lore: hello: version, platform, modules, config revision
  Lore-->>Bay: welcome
  Bay->>Lore: inventory: host, apps, tools, ingress
  Lore-->>Bay: config (when the machine runs an older revision)
  You->>Lore: restart myapp/production
  Lore-->>Bay: command (over the open socket)
  Bay->>Lore: ack running, then done or failed
```

The machine dials **out** and holds one WebSocket open on `/ws/machines`, so a
command reaches it as soon as it is queued. Anything that carries bytes or a
secret (an artifact, a secret set, a job's spec, a job's outcome) goes over
HTTPS to Lore's machine API, with the same bearer. Nothing listens on the
machine for Lore.

When the link drops, Bay dials again with a backoff from 1 second up to 1
minute. Meanwhile it keeps what it would have sent (acknowledgements, events
and a job's log, up to 1000 frames) and sends it on the next open; gauges are
dropped, since a later reading replaces them. Lore sends again every command
the machine has not acknowledged. A command runs once per id: a command
delivered twice gets its last acknowledgement again, never a second run.

## Enrolling

In Lore, **Settings ▸ Machines ▸ Add a machine** shows an install line with a
one-time enrolment token (`mch_enr_...`); see
[Add a machine](/lore/docs/project-hosts#add-a-machine). On a fresh server it
installs Bay and links it in one go:

```bash
curl -sSL https://alepha.dev/bay/install.sh \
  | sudo LORE_URL=https://lore.example.com LORE_TOKEN=mch_enr_... sh
```

On a machine already running Bay, set the two keys yourself. `-` reads the
value from standard input, which keeps the token out of `ps` and the shell
history:

```bash
sudo bay set lore:url https://lore.example.com
echo 'mch_enr_...' | sudo bay set lore:token -
```

When Bay starts with an enrolment token in `lore:token`, it trades it with Lore
for the machine's own bearer (`mch_live_...`) and writes that over it, then
opens the link. The enrolment token is never sent again. An enrolment that
fails (an expired token, Lore unreachable) is tried again at the next start,
or as soon as `lore:url` or `lore:token` changes: a running Bay restarts its
link on any change to either.

Check it:

```bash
sudo bay get lore          # the URL; the token masked (--reveal shows it)
sudo bay doctor            # metrics.lore: linked to https://lore.example.com
```

`bay doctor` reports the link with the metrics module: with metrics off, its
check is skipped and the machine's page in Lore says whether it is online.

## Configuration from Lore

The machine's configuration can be edited in Lore (the machine's **Settings**
tab, or `lore machine config set`) as well as with `bay set`. The two stay one:

- **The machine reports its configuration** on every hello and again after
  every `bay set`, so Lore's next change starts from what the machine has.
  The report leaves out the `lore` section, the facts of the host
  (`runners:user`, `runners:path`, `runners:workDir`) and every secret.
- **What Lore sends replaces `config.json`**, in one rename, except the
  `lore` section, those three `runners` keys, and a secret Lore leaves out
  (one set with `bay set`, which Lore never had). Bay validates it first: a
  configuration it refuses leaves the file as it was, and Lore shows the
  refusal on the machine's page.
- **A key set here that Lore's configuration drops or sets otherwise** (say,
  set while the machine was offline) is not lost silently: Bay logs the keys
  and sends Lore a `config.overridden` event naming them, a secret by its key
  only.

The secrets are `apps:ingress:cloudflare:tunnelToken`,
`apps:backup:accessKeyId`, `apps:backup:secretAccessKey`,
`apps:backup:signingKey`, `apps:storage:accessKeyId` and
`apps:storage:secretAccessKey`. Lore seals them
apart from the rest; `bay get` masks them, and `lore:token`, unless
`--reveal`.

So once Lore holds a configuration for the machine, change it in Lore, or
expect Lore's next send to report what it overrode.

## What Lore can make the machine do

A command names one kind and carries a payload Bay checks against its schema
before anything runs. These are all the kinds Bay takes:

| Kind                   | Module    | What it does                                                                                                 |
| ---------------------- | --------- | ------------------------------------------------------------------------------------------------------------ |
| `deploy`               | `apps`    | pulls an artifact by its **digest**, checks the digest, then deploys it with the secret set Lore holds         |
| `start`                | `apps`    | puts an app back in service                                                                                  |
| `stop`                 | `apps`    | takes an app out of service, until it is started again                                                       |
| `restart`              | `apps`    | restarts an app                                                                                              |
| `scale`                | `apps`    | runs an app at 1 to 32 replicas                                                                              |
| `logs`                 | `apps`    | the last lines of an app's logs (200 by default, 2000 at most), of every replica or one                       |
| `remove`               | `apps`    | unregisters an app and stops serving it; its data stays on the machine. Refused for a stack's service          |
| `backup`               | `apps`    | a backup now                                                                                                 |
| `backups-list`         | `apps`    | the app's backups, newest first                                                                              |
| `backup-verify`        | `apps`    | downloads a backup (the newest by default) and checks it as a restore would, without touching the app         |
| `backup-policy`        | `apps`    | sets or clears the operator's layer of the app's backup policy                                               |
| `restore`              | `apps`    | puts a backup back, by key or by time; a real one needs a reason, a dry run does not                           |
| `target-probe`         | `apps`    | checks the backup target now                                                                                 |
| `stack-deploy`         | `apps`    | pulls a stack bundle by digest, with its variables, registry credentials and routes, and deploys it            |
| `stack-remove`         | `apps`    | takes a stack environment down and forgets it, as `bay stacks destroy` without `--purge`                      |
| `job-run`              | `runners` | runs one agent job (see [Jobs](#jobs)) or one CI job (see [Lore CI runner](#lore-ci-runner))                  |
| `job-cancel`           | `runners` | stops a running job                                                                                          |
| `job-message`          | `runners` | writes a member's message to a running job                                                                   |
| `job-workspace-remove` | `runners` | removes a project's job workspace, or all of them; refused while a job runs in it                             |
| `upgrade`              | always    | installs a newer Bay, named by its exact version, and hands over to it; Lore sends it by itself unless `upgrade:auto` is `false` |
| `bay-restart`          | always    | restarts Bay through its supervisor; refused while a job runs, or when no supervisor would start Bay again    |

A command of a module that is off fails with the key that turns it on
(`apps:enabled`, `runners:enabled`). A kind Bay does not know fails as such.

⚠️ **This list is a security boundary, not a menu.** It is all that Lore, or
whoever controls Lore, can ask of this machine:

- No command takes a path, a shell command or an argument list. An agent
  job's command line is built by Bay from the agent it names, never from what
  Lore sends.
- ⚠️ **Two things a job's spec carries are run as written**, as shell scripts
  and as the jobs user: a CI job's steps, and the `setup` of a repository
  hosted in Lore (see [Sources and workspaces](#sources-and-workspaces)). A CI
  job's `services` also start the Docker images it names, where Bay reaches
  Docker. So with the `runners` module on, whoever controls Lore can run code
  on the machine.
- An artifact or a bundle is named by its SHA-256 and checked before it is
  unpacked. A stack bundle goes through the same checks as a
  [compose file](/bay/docs/guides-stacks#the-compose-file) deployed by hand.
- `upgrade` carries a version, `x.y.z` or `x.y.z-latest.<n>`, and whether to
  refuse while any job runs; nothing else: no address, no checksum. Bay installs it from the npm registry it installs itself from,
  with its provenance checked, and **refuses a version older than the one
  running**, so a Lore that was taken over cannot put the machine back on a
  release with a known flaw. See
  [Upgrading Bay](/bay/docs/guides-installation#upgrading-bay).
- `remove` and `stack-remove` **never delete data**: there is no purge on the
  wire. Deleting a stack's volumes is `bay stacks destroy --purge`, run on the
  machine.
- **Exec into a container is not a command.** It takes SSH.

Allowing deploys onto a machine is trusting Lore with it: a deploy runs code,
and a stack runs images of the bundle's choosing. Who may deploy and run jobs
is decided in Lore, by the machine's project and the projects it is lent to
([Who can do what](/lore/docs/project-hosts#who-can-do-what)).

The bearer points the other way. It sits in `config.json` (mode `0600`, root's
on a system install), and whoever holds it can pose as this machine to Lore,
down to pulling the artifacts, secret sets and app signing keys of the
commands queued for it. It runs nothing on the machine.

## Events and inventory

Beside acknowledgements, the machine sends Lore:

- its **inventory** on every welcome and whenever the metrics module finds it
  due: the host, its apps, the job tools, the ingress, the backup target, and
  whether it upgrades itself and on which channel, sent again when that changes;
- **gauges** every `metrics:interval` (1 minute by default);
- **events**: `config.overridden`, `upgraded` and `upgrade-failed`,
  with the step that failed (`install`, `handoff` or `restart`),
  `unit.changed` for a watched systemd unit, and the backups' own
  (`backup.completed`, `backup.failed`, `restore.completed`, ...).

## Jobs

A job is not an app: it runs once, to an exit, under a deadline. Lore starts
it from its own pages; Bay runs an agent CLI on its prompt, in a workspace
prepared for it, and streams its output back. What a job does and how a
project sets one up is in Lore's
[Agent jobs](/lore/docs/agents-jobs#set-up-a-machine-for-jobs); this section
is the machine's side.

### Turning jobs on

```bash
sudo bay runners setup --user bay-agent   # as root: the dedicated jobs user
sudo bay set runners true
```

As root, `bay runners setup` creates the jobs user when it does not exist
(`useradd --create-home`) and records it as `runners:user`. It refuses root
and Bay's own user. As a normal user it takes no `--user`: a Bay running as
you runs its jobs as you. Either way it records the PATH of the shell it runs
in as `runners:path`, lists each tool of the jobs user with its version and
sign-in, prints the command that signs in each tool only the host can sign
in (Antigravity, Codex, `cf`), and warns when the jobs user's `lore` CLI is signed
in. Claude Code, Copilot CLI and `gh` need no sign-in on the host: Lore hands
each job its credentials, the project's agent account or a GitHub token of the
job's own, so `bay runners setup` and `bay doctor` say `no host sign-in`
rather than asking for one. It installs nothing, and
fails while no agent CLI is installed for that user: install one, then run it
again.

A Bay running as root with no jobs user refuses every job. `runners:user`,
`runners:path` and `runners:workDir` are the machine's: a configuration from
Lore never changes them.

### Agents

| Agent             | Binary    | Signs in with                                                                    |
| ----------------- | --------- | -------------------------------------------------------------------------------- |
| Claude Code       | `claude`  | an account's `CLAUDE_CODE_OAUTH_TOKEN` or `ANTHROPIC_API_KEY`, or the host's sign-in |
| GitHub Copilot CLI | `copilot` | an account's `COPILOT_GITHUB_TOKEN`, or the host's sign-in                       |
| Antigravity       | `agy`     | the host's sign-in only (`agy acp --login`)                                      |
| OpenAI Codex      | `codex-acp` | the host's sign-in only (`codex-acp cli login --device-auth`)                  |

The job carries the project's agent account, or none for a run on the host's
own sign-in; a host sign-in is probed before the agent starts, so a signed-out
host fails the job at once with the command to run. An account's variable is
refused on another agent's job, and any account on an Antigravity or a Codex job.

- **The account's value** goes into the agent's environment only, never on a
  command line or in a file, and Bay replaces it with `[redacted]` in the log,
  the final reply, the warning and the reason of a failure.
- **The job's Lore key** is in Claude Code's environment, which its MCP
  configuration names, and in the protocol header Bay sends Copilot,
  Antigravity and Codex. Every Lore URL in a job's spec must be on the Lore this
  machine is linked to.
- **A closed environment.** A job sees `HOME`, `USER`, `LOGNAME`, `PATH`,
  `LANG`, `CI=1` and `GIT_TERMINAL_PROMPT=0`, plus what its agent and its git
  credentials need: nothing of the host's environment. An agent job may also
  get `LORE_API_KEY` and `LORE_URL`, so the `lore` CLI works in it with no
  sign-in: the key reaches the job's project only.
- **Claude Code's settings.** A credential in the jobs user's
  `~/.claude/settings.json` or the machine's managed settings that Claude Code
  would use instead of the account (a cloud provider's variable,
  `ANTHROPIC_AUTH_TOKEN`, `ANTHROPIC_API_KEY`, an `apiKeyHelper`) fails the
  job at start, naming the setting.
- **Copilot's settings.** A model provider of your own in the jobs user's
  `~/.copilot` (a `providers.json` that declares one, or a `modelProviderId`
  in `settings.json`) fails a Copilot job at start, naming the file. The MCP
  servers declared in `~/.copilot/mcp-config.json` load in every Copilot job,
  and its log names them.
- **Codex's sign-in.** Codex runs through its Agent Client Protocol adapter,
  `npm install --prefix ~/.npm-global -g @agentclientprotocol/codex-acp` as the
  jobs user, which brings its own Codex and needs Node. It uses a ChatGPT
  subscription signed in on this machine, with no API key. Codex rewrites that
  login in `~/.codex` as it refreshes it: sign each machine in on its own,
  never copy `auth.json` between two. OpenAI also advises against running
  several jobs at once on one login; if Codex starts to answer that it is
  signed out, sign in again and lower the lanes' limits below. The jobs user's
  `~/.codex/config.toml` applies to every Codex job.
- **GitHub Enterprise.** A Copilot account on GitHub Enterprise Cloud with
  data residency names its host, `sudo bay set runners:copilotHost
  acme.ghe.com`: Bay sets it as `COPILOT_GH_HOST` on Copilot jobs only.

### Running a job

A `job-run` carries nothing but its id. Bay pulls the job's spec by that id
and checks every field before anything runs (the kind, the agent, the model,
the project and workspace names, the source, the prompt, the timeout); a
field it does not know refuses the job.

Jobs run in three lanes, each with its own limit:

| Lane    | Jobs                                          | Default | Key                         |
| ------- | --------------------------------------------- | ------- | --------------------------- |
| `write` | jobs that change code                         | 1       | `runners:concurrency:write` |
| `read`  | jobs that read the code, or take none         | 8       | `runners:concurrency:read`  |
| `chat`  | chat sessions, from rooms and the assistant   | 4       | `runners:concurrency:chat`  |

A job its lane cannot take yet, or whose workspace another job holds, is
answered **busy**, and Lore sends it again once a job of the machine ends. A
job never waits behind a deploy, and a machine that only runs jobs needs no
Docker.

While it runs:

- its output streams back to Lore as it is printed, with Bay's own steps; if
  the link drops, the job keeps running and its log waits on disk;
- a command its agent starts can report its own progress: the job's
  `ALEPHA_PROGRESS_FILE` names a file in its temp folder, `alepha verify` and
  `alepha test` append their steps, counts and failures there, and Bay puts each
  valid line in the job's output, so Lore shows them while the command runs, one
  the agent left in the background included;
- `job-message` writes a member's message to it: Claude Code reads it after
  the tool call it is running, Codex too (Bay steers it into the running
  turn), Copilot and Antigravity take it as one more prompt in the same
  session;
- an agent job that prints nothing for its idle window (20 minutes unless the
  job says otherwise), and whose commands report no progress either, is poked
  once, as a message would; if nothing follows within as long again, 10 minutes
  at most, it is stopped and ends `timed_out`;
- its deadline and `job-cancel` kill its whole process group. A process it
  started outside the group (a `setsid`, a daemon) survives.

A job that was running when Bay stopped or restarted, however it stopped, is
reported failed and lost on the next welcome, its log first; its branch and
workspace are kept as the agent left them. A cancel for a job this Bay has no
record of is answered the same way: lost, never cancelled. Lore continues a
prompt's run it lost once, in the same workspace and branch, its agent's
session resumed when it had one.

### A job's memory

On Linux, each agent job runs in a cgroup of its own with a memory cap, its
processes together: by default half the host's memory. A job that goes past
it is killed by the kernel, alone, and ends failed saying it went over its
memory cap; Bay, its other jobs and the apps beside them keep running. Without
it, one job's runaway test could exhaust the host and take the whole Bay
service down with it.

Set the cap with `runners:memoryMax`: a share of the host's memory (`60%`), a
size (`16G`, `512M`) or `off`. On a machine linked to Lore, set it in the
machine's configuration in Lore (its **Settings** tab: `"runners":
{"memoryMax": "16G"}`), which replaces what `bay set` wrote; on any other,
`sudo bay set runners:memoryMax 16G`. A new cap holds from the next job.

Half the memory is little on a small host. A job that installs and checks a
large TypeScript monorepo (a typecheck, a linter and a test suite with a worker
per core) can need 6 to 7 GB at its peak, the agent CLI included: on an 11 GB
host the default cap of about 5.7 GB kills it partway. Give such a host a larger
share, such as `85%`, and keep `runners:concurrency.write` at 1 so two write
jobs never share it. When a job is killed anyway, its reason says how much it
used at its peak and names the process that held the most, such as
`largest process node tsc --noEmit (pid 4242, 3.9 GB of the job's 5.6 GB)`.

The cap needs the unit `bay install` writes: it carries `Delegate=yes`, which
gives Bay its cgroup, and `OOMPolicy=continue`, so a process the kernel kills
for memory never stops the service. A Bay upgraded from a version without them
adds both lines to its unit when it starts; `Delegate` holds from the
service's next restart (`sudo systemctl restart bay`). Until then, and on
macOS, jobs run without a cap, and the machine's inventory in Lore says why
(`runners.memory.off`). The cap takes `off`, `1%` to `100%`, or 64M and more.

With Bay running as root, jobs run as the jobs user and cannot change their
own cap. With Bay running as a user, jobs run as that same user and own their
cgroup: the cap then guards against a runaway, not against a job set on
getting round it.

### A job's temp files

Each job, an agent's or a CI one, has a temp folder of its own under
`<runners:workDir>/.tmp`, on the disk its workspaces are on. `TMPDIR`, `TMP`
and `TEMP` name it, unless a CI pipeline sets them itself, and Bay removes it
when the job ends, whatever its outcome. What a job left when Bay stopped is
removed when Bay starts again. Keep nothing there that the next run needs: the
workspace is the folder that stays.

On Linux with Bay running as root, the folder is also the job's `/tmp`: what a
tool writes to `/tmp/...` lands in it, and the host's own `/tmp` is not visible
to the job. Two cases follow from it:

- a container a job starts through the host's Docker does not see the job's
  `/tmp`: mount a path under `$TMPDIR` or the workspace instead;
- when the jobs user's home, `runners:workDir` or a directory of
  `runners:path` is under `/tmp`, or the host refuses the mount, jobs share the
  host's `/tmp`, and Bay's log says why.

With Bay running as a user, and on macOS, a job shares the host's `/tmp`: only
the variables point to its folder, and what it writes to `/tmp/...` stays until
someone removes it.

### Who a job runs as

- **Bay running as root**: as the jobs user, never root and never Bay's own
  user.
- **Bay running as a user** (see
  [Bay as a user](/bay/docs/guides-installation#bay-as-a-user)): as that user.

The jobs user is a guard against accidents (a job writing over Bay's files, a
job running as root), not a security boundary.

⚠️ **There is no sandbox.** A job has the jobs user's shell on the machine, its
network and its credentials. Give that user only what the jobs need.

### Docker in jobs

A job cannot use Docker by default. `sudo bay set runners:docker true`, or
**Docker access** in the machine's Settings in Lore, lets every job of the
machine use it: CI jobs that build or start images, and agent jobs too. There is
no setting per job, per project or per pipeline.

⚠️ **A job that can use Docker can become root on the machine**, and read
everything on it, the other projects' files and sign-ins included. Turn it on for
a machine you can rebuild, such as a virtual machine that only runs jobs.

- **Bay running as root** gives each job the group that opens the Docker socket,
  or takes it away: the jobs user's own groups on the machine do not matter.
  Do not add that user to the `docker` group.
- **Bay running as a user** cannot change groups: its jobs can use Docker when
  that user can, whatever the setting says. `bay doctor` warns when the two
  differ (`runners.docker`).

It takes effect from the next job. The containers, images and volumes a job
leaves behind stay on the machine: remove them in the job.

Bay tells Lore whether jobs can use Docker, so a pipeline job that needs it goes
only to a machine where they can: see
[The machine a job needs](/lore/docs/build-ci#the-machine-a-job-needs).

A pipeline that only needs a database beside its steps does not need this
setting: Bay starts its `services` itself.

### A job that takes every write slot

A pipeline job can ask to run as the only job that changes code on the machine:
see [A job that runs alone](/lore/docs/build-ci#a-job-that-runs-alone). Bay refuses
it as busy while another `write` job runs, and refuses every other `write` job
while it runs. Lore sends the refused one again later. The `read` and `chat` lanes
are not concerned.

### The jobs PATH

A job's PATH is `runners:path`, then the directories where the agents'
installers put them under the jobs user's home (`~/.local/bin`,
`~/.claude/local`, `~/.npm-global/bin`, `~/bin`). With no `runners:path`, it is
those directories, then `/usr/local/bin`, `/usr/bin` and `/bin`. After
installing a tool somewhere new (a Node version through nvm, a Homebrew
prefix), run `bay runners setup` again from a shell that finds it.

### Sources and workspaces

A job's **source** is the code it finds when it starts, prepared by Bay so the
agent never clones:

- **none**: an empty workspace;
- **read**: the repository at a ref (a branch, a tag, a commit or
  `pull/<n>/head`), checked out once per commit, read-only, and linked as
  `./src` in the workspace. Read jobs share it. A job whose repository sets
  a `setup` command reads a checkout where that command ran, shared by the
  jobs with the same one;
- **write**: a git worktree on the job's branch, held by that job alone.

Everything lives under `runners:workDir`, `~/bay-jobs` of the jobs user by
default: one **mirror** per project (`<project>/.mirror`, a bare clone fetched
at most every `runners:fetchTtlSeconds`, 300 by default, unless a ref is
unknown or a CI job starts), the read trees, and each workspace,
`<project>/<workspace>`, named by Lore and kept between runs.

**A write worktree is removed when its job ends**, once every commit is pushed
and the tree is clean. Otherwise Bay keeps it and says so in the job's warning.

⚠️ **A kept worktree named `job-...` or `chat-...` is deleted after 7 days**,
with its branches and **the work in it that was never pushed**: push what you
want to keep before then. The delay is `runners:workspaceTtl` (`7d` by default,
`0d` for never), counted from the end of the last job that ran in it. A `job-...`
one goes sooner when its last commit is already in the default branch and no
tracked file has changed; a `chat-...` one never does. A kept worktree with any
other name stays until someone removes it, or Lore does: a quest's (`q12`) goes
when the quest is completed, and all of a project's go when the project is
deleted, work never pushed included.

The next job on a workspace that holds a kept worktree:

- **continues in it**, uncommitted changes included, when it resumes the job
  that left it and the worktree is still on that job's branch;
- **empties it first**, when Lore marked its source as disposable, because its
  content is always rebuilt;
- **is refused** otherwise, until someone removes the worktree: push its work
  from there first.

**A chat session that writes** gets a write worktree of its own,
`chat-<session>`, and stays in the `chat` lane. Its next message continues in the
worktree whatever branch it is on, after a Bay restart too. When everything was
pushed and the worktree removed, the new one starts from the branch the session
pushed until that work is in the default branch, then from the default branch.
A session's job ends 3 minutes after its last answer: with every commit pushed
and nothing uncommitted, new files included, its worktree goes then. An upgrade
does not wait for it, as for any chat: it can stop a turn, and the next message
finds the worktree as the turn left it.
Between two messages the session does not hold its branch: a write job that needs
it takes it, and the session keeps its commits and changes, on no branch.

A write job on a pull request works on its branch, and is refused for a fork.

```bash
sudo bay runners workspaces               # workspaces, mirrors, trees, kept worktrees
sudo bay runners workspace rm acme/q12    # one workspace
sudo bay runners workspace rm acme        # every workspace of a project
```

A removal is refused while a job runs in the workspace. Lore removes a
workspace itself when its quest is completed.

**`setup` prepares the checkout.** A repository hosted in Lore has a
`setup`, a shell script: the one in the `lore.json` of its default branch, else
the install of its lockfile. Bay runs it
at the root of the checkout as the jobs user, before the agent starts: in
every write worktree, a resumed one included, and once per commit in a read
tree, when the tree is made. A chat session that only reads runs none, and
neither does a project on GitHub or GitLab. Its output goes to the job's log. It has 30
minutes, and a `setup` that fails fails the job before its agent runs, except in
the worktree a writing chat session resumes: what it left there may be what
breaks the `setup`, so the failure goes to the job's log and the session goes on.

### Repositories and git credentials

A job's repository is any git remote: `https://...`, `ssh://...` or
`user@host:path`.

- **A project connected to GitHub or GitLab, or hosted in Lore**: the job
  carries a short-lived token for its repository, renewed while it runs. It
  lives in a directory only the jobs user reads, removed with the job, behind
  a git credential helper, and on GitHub a `gh` wrapper, set for that job's
  processes only: in no log, no git config and no command line. Its commits
  carry the bot identity Lore sends.
- **Any other repository**: plain git with the jobs user's own credentials.
  The job's environment holds no `SSH_AUTH_SOCK`, so an SSH key must work
  without an agent, and an HTTPS remote needs a credential helper in the jobs
  user's `~/.gitconfig`.

### Lore CI runner

When a Lore project runs native CI pipelines on a linked Bay machine, Bay runs
each CI job on the `write` lane through `CiDispatcher`:

- **Ephemeral checkouts and mirrors**: Bay maintains a repository-scoped bare
  mirror under `.ci-mirrors/<repoSlug>`, fetches it for every job, and makes a
  fresh checkout per job at the requested commit SHA, removed when the job ends.
  The checkout has its own branches and tags: a tag a job makes and does not push
  is never seen by another job. The short-lived read-only git credential is
  removed from the job environment before the first shell step runs.
- **Child CI slot inheritance (`parentCommandId`)**: When an active coding or
  landing job invokes a child CI run, Lore attaches the parent job's
  `parentCommandId` to the CI spec. Bay runs the child job inside the parent's
  existing `write` slot without waiting for a second slot, and aborts the child
  automatically if the parent exits or is cancelled.
- **Host caches**: Relative paths listed in `cachePaths` are symlinked into the
  ephemeral checkout from `.ci-cache/<repoSlug>/<hash>` before steps start so
  dependencies and build artifacts persist across runs. A `node_modules` is moved
  into the checkout instead, because neither Node nor a package manager works
  through a link there, and moved back once the job passed: a job that runs at
  the same time, or after a failed one, installs from scratch. Unused caches and
  orphaned CI checkouts are swept automatically during workspace cleanup.
- **Docker services**: Sidecar containers declared in `services` are started on
  `127.0.0.1` with ephemeral host ports, labelled for orphan cleanup on restart,
  waited on until healthy or accepting TCP connections, exposed to steps via
  `SERVICES_<NAME>_HOST` and `SERVICES_<NAME>_PORT_<PORT>`, and removed
  unconditionally when the job finishes.
- **Step framing and secret redaction**: Steps run sequentially with
  `bash -eo pipefail` (falling back to `/bin/sh -e`), writing merged output with
  `::group::<index>:<name>` and `::endgroup::<index>:<exitCode>:<durationMs>`
  markers and reporting structured `ciSteps` in the job outcome. Every injected
  secret and git token is scrubbed across stream chunk boundaries before any log
  frame is sent back to Lore.

## Rotating and revoking

**New enrolment token**, in the machine's row menu in Lore, mints another
`mch_enr_...`; the bearer the machine holds stops working. Put the new token
on the machine with `bay set lore:token -`, and it enrols again. Deleting the
machine in Lore refuses it for good. `sudo bay del lore:token` unlinks it from
this side. None of these touches what runs on the machine.
