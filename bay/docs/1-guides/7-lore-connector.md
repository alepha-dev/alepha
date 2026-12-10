# Lore connector

Enrol a Bay host as a **host** of a Lore instance, so Lore can show what the
machine runs and send it a small, fixed set of commands, without opening any
port on the host.

The connector is optional. A Bay that never enrols is fully operable over SSH,
and an enrolled one still is: the console is a second door, never the only one.

## How it works

```mermaid
sequenceDiagram
  participant Bay as bay serve (host)
  participant Lore
  participant You as Operator (browser)
  Bay->>Lore: dial wss://lore.example.com/ws/estates with the host secret
  Lore-->>Bay: accepted, with the host's name
  Bay->>Lore: inventory: host load, apps, releases, backups, certificates
  You->>Lore: queue "restart myapp/production"
  Lore-->>Bay: command (arrives immediately over the open socket)
  Bay->>Bay: validate the verb, run it
  Bay->>Lore: outcome
```

The machine dials **out** and holds a websocket open, so a command queued in
Lore arrives the instant it is queued. Nothing listens for it: there is no
inbound port, and the secret authenticates the machine to Lore without granting
anything on the host.

## Enrolling

A fresh server installs Bay, starts it under systemd and enrols it in one line,
when `install.sh` is given the Lore URL and the host's secret:

```bash
curl -sSL https://alepha.dev/bay/install.sh \
  | sudo LORE_URL=https://lore.example.com LORE_ESTATE_SECRET=est_... sh
```

The installer writes the unit from the installation guide unless one exists,
waits for `bay serve`, runs `bay connector set`, and never prints the secret.
On a host already running Bay:

1. In Lore, create a host in a project with Apps on: from its
   **Settings ▸ Apps ▸ Hosts**, or with `lore host add <slug>`. The
   host belongs to that project. The secret is shown **once**.
2. On the host, as root:

```bash
sudo bay connector set https://lore.example.com est_...
sudo bay connector show
```

`set` stores the Lore URL and the secret at mode `0600` beside Bay's
`state.json`, then tells the running `bay serve` over the control socket to
re-read them: nothing restarts. The connector commands edit that file directly
and the data root is `0700`, so they need root; a member of `bay-control`
cannot run them. On a host installed with `install.sh` and its unit they find
`/opt/bay/data` and `/run/bay/control.sock` on their own; elsewhere pass
`--root` (or `BAY_ROOT`) and `--control-socket` (or `BAY_SOCKET`). Without the
socket `bay serve` is not told, and a host enrolling for the first time dials
nothing until its next restart.

The secret is a command-line argument, so `ps` shows it while `set` runs and the
shell history keeps it: clear that entry.

| Command                        | Effect                                                                           |
| ------------------------------ | ------------------------------------------------------------------------------ |
| `bay connector set URL SECRET` | enrol, or re-enrol with a rotated secret                                         |
| `bay connector show`           | the Lore URL, the host name and whether the connection is up; never the secret |
| `bay connector clear`          | forget both: the machine dials nobody                                            |

`http://` is accepted for a loopback Lore only, so a secret never crosses a
network in clear.

## What Lore can make the machine do

A **closed vocabulary of twenty verbs**, each naming one app instance or stack
environment, or, for `upgrade`, the machine's own Bay, or, for `job-run`,
`job-cancel`, `job-message` and `job-workspace-remove`, a one-shot job or its workspace, or, for `jobs-limits`, how many jobs the machine runs at once (see [Jobs](#jobs)). `deploy` and `stack-deploy` create what they name, `remove` and
`stack-remove` answer done for one that is already gone, and the others refuse
an instance this Bay does not run:

| Verb            | What it does                                                                                                                                                                            |
| --------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `restart`       | blue/green, as a deploy replaces a running app; a Compose service restarts in place. Refused for an app that is not running: use `start`                                                |
| `deploy`        | an artifact named by **digest**, which the machine pulls and verifies before anything touches disk                                                                                      |
| `stop`          | out of service, durably: it stays down through a reboot and a Bay upgrade                                                                                                               |
| `start`         | back into service. A no-op on an app already running, never a restart                                                                                                                   |
| `backup`        | the snapshot the schedule takes, now. Refused for an app with no database Bay owns                                                                                                      |
| `logs`          | a tail, uploaded back to Lore. A read, so it answers during a deploy rather than queueing behind it                                                                                     |
| `stack-deploy`  | a stack bundle named by digest, pulled and verified, then applied as a revision                                                                                                         |
| `backups-list`  | the instance's backups in the bucket, newest first, uploaded back to Lore                                                                                                               |
| `backup-verify` | downloads a backup (the newest by default) and checks it as a restore would, without touching the app                                                                                   |
| `target-probe`  | checks the S3 bucket now and reports whether it answers                                                                                                                                 |
| `backup-policy` | sets or clears the instance's operator backup policy, which wins over the app's and the host's                                                                                          |
| `restore`       | brings a backup back (by key, by time, or from another instance); needs a reason unless it is a dry run                                                                                 |
| `remove`        | unregisters an app and stops serving it, as `bay remove` without `--purge`: its database, uploads and `.env` stay on the machine. Refused for a stack member, which goes with its stack |
| `stack-remove`  | takes a stack environment down and forgets it, as `bay stack destroy` without `--purge`: its volumes, variables and registry credentials stay                                           |
| `job-run`       | runs one one-shot job to its end, its output streamed back to Lore as it happens. See [Jobs](#jobs)                                                                                    |
| `job-cancel`    | stops the running job it names                                                                                                                                                          |
| `job-message`   | writes a member's message to the running job it names, on an agent that reads messages while it runs (Claude Code, Copilot CLI). Refused for any other                                   |
| `job-workspace-remove` | deletes a project's job workspace, or all of them; refused while a job runs in it |
| `jobs-limits`   | sets how many jobs run at once — code-changing jobs, other one-shot jobs and persistent chat sessions — each from 1 to 16, in the same file as `bay config jobs --max-jobs`, `--max-read-jobs` and `--max-chat-jobs`. Refused on a Bay running as root with no jobs user |
| `upgrade`       | replaces Bay's own binary with a newer release, named by its version, and hands over to it without closing a port. See [Upgrading Bay](/bay/docs/guides-installation#upgrading-bay)     |

⚠️ **This list is a security boundary, not a menu.** It is all that Lore, or
whoever controls Lore, can ask of this machine. No verb takes a path, a shell
command or an argument list; `logs` carries a line count, a time window and a
pattern, all bounded and validated; `backup-policy` carries a policy checked
like `bay backup config`'s, and `restore` a backup key or a time, the instance
to restore from and a reason. Both are held to the same switch as `deploy`,
and Lore refuses them while the machine is offline rather than queueing them.
`upgrade` is built-in for every connected Bay — it is not held to the deploy or
jobs switches — and because it replaces Bay's own binary, it is told as little
as possible: a version, as `x.y.z`, and nothing else. No address, no path and no
checksum come from Lore; the release is fetched from the repository the
installer uses and checked against its `SHA256SUMS`. **A version older than the
one running is refused**, so a Lore that was taken over cannot put a host back
on a release with a known flaw: going back is the installer, run on the machine.
And Bay takes it only when it can hand its sockets over (under systemd, with the
handoff drop-in) or restart under its supervisor (`bay agent`), answering with
the command to run by hand otherwise.
`remove` and `stack-remove` are held to that switch too, and ⚠️ **neither can
delete data**: there is no purge on the wire. Deleting a copy's data is
`bay remove --purge` or `bay stack destroy --purge`, run on the machine, and it
has to come instead of a removal through Lore, since a machine that has
forgotten the copy no longer knows where its data is.
**Exec into a container is not a verb and
never will be**: it takes SSH.

The secret points the other way. It sits on the host in clear, and it is the
bearer the machine shows Lore when it dials, so whoever holds it can pose as
this machine to Lore, down to pulling the artifacts and secret sets of the
commands queued for it. That includes an app's `APP_SECRET`, which Lore hands
to a deploy whose instance has none, and the copy Lore holds of it, which the
holder can replace: Lore says so on that deploy's log. It sends no command to
the host.

**Deploys are refused until somebody who manages the host allows them** (a
member of its project whose rank grants `host:update`), and
the machine enforces that switch on its own side too. `stack-deploy` is held to
the same switch: it runs containers of the bundle's choosing, so allowing
deploys on a host is trusting Lore with the host. A bundle goes through the
checks of any [compose file](/bay/docs/guides-stacks#the-compose-file), and only
those: no bind mount outside its own directory and no Docker socket, but
`devices`, `cap_add` and `security_opt` pass, and `x-lore.tcp: N` opens public
port N.

Stack members are addressed by the same verbs, as the instance
`<stack>.<service>`. A Lore `stack-deploy` also carries the environment's routes
and base domain, which replace those set with `bay stack route`.

## Jobs

A job is not an app: it runs once, to an exit, under a deadline. The first kind
is an **agent job**: an agent CLI (Claude Code or GitHub Copilot CLI) run on a
prompt in a workspace directory, which Lore starts from its own pages. Before the agent starts, Bay
prepares the code the job asks for (its **source**, below). The log is the
agent's raw output and the status its exit code. The agent works in Lore
itself, through Lore's MCP server. The one thing Bay reads from what it prints
is its **final reply**: the line of its stream that ends the run (Claude Code's
`result` event), or Copilot's last message, kept as the stream passes, so a log
cut at its size limit still has it. The same end says what the run cost: for
Claude Code its turns, its tokens in (the cache's reads and writes counted) and
out, and its cost in dollars; for Copilot its tokens in and out. Bay sends them
with the job's end, a failed run's too, and Lore shows them on the job's page
and its list of jobs.

A `job-run` carries nothing but its id. The machine pulls the job's spec over
HTTPS by that id and checks every field before anything runs: the kind, the
agent (one of the CLIs Bay has an adapter for), the model, the agent account,
the project and workspace names, the source, the Lore MCP URL (on the Lore this
machine is connected to), the prompt and the timeout. Bay builds the command
line itself from the agent's adapter, so nothing Lore sends is run as written.
A field Bay does not know refuses the job.

The job's Lore key is on no command line `ps` shows and in no file. Claude Code
gets it in its environment, where its MCP configuration names the variable,
never the key. Copilot gets it in the protocol Bay drives it with (below), as
the header of Lore's server, and not in its environment at all.

### The agent account

The agent signs in with either the **agent account** the job carries (which
Lore holds for the project) or, when explicitly requested or required by a
host-only agent, the **host's own sign-in**:

- **Claude Code** (`claude`): takes a Claude subscription token
  (`CLAUDE_CODE_OAUTH_TOKEN`) or an Anthropic API key (`ANTHROPIC_API_KEY`)
  from a project agent account, or runs on a host sign-in (`claude auth login`,
  probed via `claude auth status`).
- **GitHub Copilot CLI** (`copilot`): takes a fine-grained GitHub token with
  the Copilot permission (`COPILOT_GITHUB_TOKEN`) from a project agent account.
- **Antigravity** (`agy`): host-only — it has no API key or token and rejects
  any `agentAccount` on the spec. It signs in on the host with
  `agy acp --login` (personal Google AI Pro or Ultra subscription). Bay probes
  `agy usage --json` for sign-in status and live 5-hour/weekly quota buckets,
  and `agy models` for the host's live model list.

An account's variable is refused on another agent's job, and any host-login run
(`agentAccount` absent) runs a fresh sign-in probe before starting the agent so
a signed-out host fails fast with the exact login command to run.

- The value is put in the agent's environment only: never on a command line,
  never in a file.
- Bay **redacts** it from everything it sends Lore about the job: the log, both
  streams, the final reply, the warning and the reason of a failure. A job
  that prints its environment shows `[redacted]` where the value was.
- Claude Code also reads credentials from its settings files. When the jobs
  user's `~/.claude/settings.json`, or the machine's managed settings, set one
  that Claude Code would use instead of the account (a cloud provider
  variable, `ANTHROPIC_AUTH_TOKEN`, `ANTHROPIC_API_KEY` or `apiKeyHelper`), the
  job fails at start and names the setting to remove. The rest of those
  settings stays the host's: the default model a job runs with when it names
  none comes from there.
- Copilot keeps its configuration in the jobs user's `~/.copilot`. A model
  provider of your own there (a `providers.json` that declares one, or a
  `modelProviderId` in `settings.json` other than Copilot's) would run the
  job on that provider instead of the account: the job fails at start and
  names the file. The default model (`model` in `settings.json`) stays the
  host's. A job's environment is built from nothing, so `GH_TOKEN`,
  `GITHUB_TOKEN`, `GH_HOST`, `COPILOT_GH_HOST`, `COPILOT_PROVIDER_*` and
  `COPILOT_HOME` set on the host never reach it.
- Copilot signs in to github.com. A company on GitHub Enterprise Cloud with
  data residency names its tenant on the host instead,
  `bay config jobs --copilot-host acme.ghe.com`: a hostname only, no scheme
  or path. Bay sets it as `COPILOT_GH_HOST` on Copilot jobs, never on Claude
  ones and never as `GH_HOST`, which `gh` and `git` in the job would read
  too; `bay doctor` shows it. `--copilot-host-reset` removes it.

A Bay too old to take an agent account says so in its inventory, and Lore
sends it no account: such a host still runs jobs with its own sign-in. On a
host whose Bay takes accounts, a job with none fails before it starts.

### Running a job

The output goes back up the connection as it is printed, with Bay's own
timestamped steps (mirror fetched, workspace ready, agent started, agent
exited). The job's last acknowledgement carries the commit its source resolved,
a kept worktree's warning, and the agent's final reply (up to 32 KB, marked when
it was cut). An agent that ended on an error has no reply: its words are the
failure's reason. A job that printed no final line simply has none. The
machine's inventory says it returns replies, so Lore can tell a host running an
older Bay. If the link drops mid-job, the job keeps running and its output
waits on disk until Lore is back. A timeout kills the job's whole process
group; so does `job-cancel`. A process the job started outside its group (a
`setsid`, a daemon) survives the kill, and may hold the job's output open:
Bay stops reading it 10 seconds after the agent itself exited, so the job
ends at its own timeout whatever it left behind.

An agent job that writes nothing, on either stream, for its idle window (the
spec's `idleSeconds`, 20 minutes by default) is poked once, as a `job-message`
would: a live agent reads it and answers. If nothing follows within as long
again, 10 minutes at most, its process group is killed and the job acks
`timed_out`, "no output for 20 min". A job is poked once: an agent that
answered and then falls silent as long again is killed without a second poke.
Bay's own lines do not count as output.
The inventory says `idleGuard`, and Lore sends `idleSeconds` only to a Bay
that does.

A Claude Code job takes its prompt on its standard input rather than its
command line, and that input stays open while the job runs: `job-message`
writes a member's message to it, which the agent reads after the tool call it
is running, or at once when it sits waiting on a background task. Bay closes
the input once a turn ended with no background task left, so a job nobody
writes to ends as it would have. A CLI still running a minute after Bay
closed its input, held by something it started, is stopped then, and the job
acks as its last turn says: `done` with its reply, `failed` on an error.

A Copilot job runs `copilot --acp`, the Agent Client Protocol: Bay talks to it
on its standard input and output, opens a session in the job's directory with
Lore's server, then sends the prompt. Copilot asks nothing (Bay starts it with
`--allow-all-tools`, and grants any permission it would ask). `job-message` is
one more prompt in the same session: **Copilot stops the tool call it is
running** and reads it at once, with the whole conversation, where Claude Code
waits for the call to end. The job ends when every prompt has its answer. A
turn Copilot could not run (its quota spent, a model the account does not
have) fails the job, its reason starting with `quota_exceeded:` when the quota
is the cause. The log is the protocol both ways, the key left out.

A Copilot run can keep its conversation, as a Claude one does. Copilot names
its sessions itself, so Bay records which of them each of Lore's sessions is,
under its own directory (`acp-sessions/`), and a run that continues the
conversation loads it again (`session/load`): Copilot first replays it into
the log, then answers the new prompt. A conversation lives in the jobs user's
`~/.copilot`, so it continues on the bay that started it: a run asked to
continue one this bay never recorded starts a new conversation, and its log
says so. A conversation nobody continued for 30 days is removed when the next
Copilot job starts: its record, and its directory in
`~/.copilot/session-state`. Continuing one restarts its 30 days. When Bay runs as root, the
conversation of a run that kept no session goes the same way, once nothing
was written in it for 30 days; under `bay agent`, where jobs run as you, Bay
leaves alone every conversation it has no record of, including the ones you
had with Copilot yourself.

An **Antigravity** job runs `agy acp --dangerously-skip-permissions --disable-telemetry`
over the same Agent Client Protocol handshake: Bay opens a session in the job's
directory with Lore's MCP server, sends `session/set_model` when the job names
a model (before any queued poke is delivered), and streams the protocol both
ways with the job's MCP key redacted. Unlike Copilot, Antigravity finishes its
active tool call before reading a mid-turn `job-message` poke. Sessions are
mapped under `acp-sessions/` and resumed via `session/load` on `--continue`. A
quota failure (`quota_exceeded` / `resource_exhausted`) fails the job with a
reason starting with `quota_exceeded:`.

Copilot also loads the MCP servers its jobs user declares in
`~/.copilot/mcp-config.json`: no option keeps them out of a run. The host is
trusted, so they are allowed, and shown: `bay doctor` lists them, and a job's
log names them at its start.

**Jobs are refused until somebody who manages the host allows them**, with a
switch of their own, separate from deploys. A host runs its jobs in two lanes,
each with its own limit: the jobs that change code, one at a time unless
`--max-jobs` says more, and the others, which read the code or take none, 8 at a
time unless `--max-read-jobs` says otherwise. Lore names a job's lane in its
spec, so a job that changes code with no source prepared still counts as one;
a spec without a lane is sorted by its source. Lore sends up to that many of each,
so a job that only reads never waits behind one that changes code. A job on one
quest runs in that quest's workspace, a prompt may name one its runs share (a
triage, a review), and any other job has one to itself; one job at a time runs in
a workspace. A job the host cannot
start yet (its slots are full, its workspace is held) is acknowledged **busy**,
and Lore sends it again once one of the host's jobs ends. A job never makes a
deploy wait. A host that only runs jobs needs no Docker.

### Who a job runs as

- **Bay running as root** (`bay serve`, a server that may also deploy): a job
  runs as a **dedicated Unix user**, the jobs user, never root and never the
  user Bay runs as.
- **Bay running as a normal user** (`bay agent`, a desktop or a Mac, see
  [Bay as a user](#bay-as-a-user)): a job runs as that same user. There is no
  jobs user to create.

The jobs user is a guard against accidents (a job writing over Bay's files, a
job running as root), not a security boundary: the host and the prompts it
runs are trusted by whoever owns them.

On a server, one command makes the host ready:

```bash
sudo bay jobs setup                    # or: --user NAME
```

It creates `bay-agent` when no jobs user is configured (or takes the account
`--user` names) and saves it, lists each tool that user lacks (`git` and an
agent CLI — `claude`, `copilot`, or `antigravity` (`agy`) — which jobs need,
and `gh`, which they may use) with the line that installs it, and installs
nothing. When `gh` is installed and signed out, it runs `gh`'s sign-in as that
user on your terminal (`agy acp --login` is left out of the setup loop because
it opens a browser flow; if `agy` is the only agent CLI installed and is signed
out, `bay jobs setup` reports `"antigravity signed out"` and exits non-zero).
It ends on the `bay doctor` tool list — including host sign-in state and
Antigravity's live quota summary — and exits non-zero while `git` or every
agent CLI is missing or unready, so running it again picks up where it stopped.
A host already configured keeps its user. Run as a normal user, `bay jobs setup`
only says what is missing.

By hand, the same work: create the user, install an agent CLI for it, and name
it to Bay. Nothing is signed in: the job brings its agent account.

```bash
sudo useradd --create-home bay-agent
sudo -iu bay-agent bash -c 'curl -fsSL https://claude.ai/install.sh | bash'
sudo bay config jobs --user bay-agent
```

GitHub Copilot CLI needs Node 22 or later, and installs under the user's home:

```bash
sudo -iu bay-agent bash -c 'npm install --prefix ~/.npm-global -g @github/copilot'
```

Antigravity (`agy`) installs via its official installer (or Homebrew on macOS)
and signs in on the host:

```bash
curl -fsSL https://antigravity.google/cli/install.sh | bash
agy acp --login
```

### The jobs PATH

A job runs with a recorded PATH, then the directories where the agent CLIs'
installers put them for one user (`~/.local/bin`, `~/.claude/local`,
`~/.npm-global/bin`, `~/bin`). The installer for a Bay running as a user records
the PATH of the shell it ran in. After installing a tool somewhere new (a Node
version through nvm, a Homebrew prefix), record it again from a shell that
finds it:

```bash
bay config jobs --path "$PATH"
```

`bay config jobs --path-reset` goes back to the fixed list, which is what a
root install uses unless `--path` is set: the agent CLIs' directories, then
`/usr/local/bin`, `/usr/bin` and `/bin`. `bay doctor` shows the jobs PATH and
the tools it finds on it.

### Tools and repositories

`bay doctor` lists what the jobs user has, and the host reports the same list
to Lore: `claude` and `copilot`, then `docker`, `node`, `bun`, `git`, `gh`,
`playwright-cli`, `cf` (Cloudflare's CLI) and `lore`, each with a version or the
error of its version command, and, for `gh`, `cf` and `lore`, whether it is
signed in, read with the tool's own status command. One agent CLI and, for a
job with code, `git` are required. The host is ready for agent jobs when an
agent CLI answers its version, and runs the jobs of the accounts whose agent it
has. For Copilot, `bay doctor` also lists the MCP servers the jobs user
declares. `lore` must **not** be signed in as the jobs user, since a job
reaches Lore with a key held to its project, and `bay doctor` warns when it is
(`sudo -iu bay-agent lore logout`).

A job's repository is any git remote: `https://...`, `ssh://...` or
`user@host:path`.

- A project **connected to GitHub** in Lore: each job carries its own GitHub
  token, one hour, one repository, renewed by Bay while the job runs. Bay's
  fetches and pushes for that job, and the agent's `git` and `gh`, use it, and
  its commits are authored by the Lore instance's GitHub App bot. The token
  lives in a directory only the jobs user can read, removed when the job ends,
  and never in the project's shared clone, a log or a command line.
- **Any other repository** (GitLab, Azure DevOps Server or TFS, GitHub without Lore's
  integration): plain git, with the jobs user's own credentials. A job's
  environment is closed and holds no `SSH_AUTH_SOCK`, so an SSH key must work
  without an agent: a key with no passphrase, or `IdentityFile` in
  `~/.ssh/config` (with `UseKeychain yes` on macOS). An HTTPS remote needs a
  credential helper in the jobs user's `~/.gitconfig` (Git Credential Manager,
  for Azure DevOps Server or TFS).

Pull request refs (`pull/<n>/head`) and the author check below are GitHub's
only. `gh` is needed only for a job on a pull request of a project that is
not connected: a job that needs it fails at once when it says it is signed
out.

`bay config jobs --max-jobs 2` lets two jobs that change code run at once (one
by default). `bay config jobs --max-read-jobs 4` sets how many of the other
read-only jobs run beside them (8 by default, 16 at most), and
`bay config jobs --max-chat-jobs 4` sets how many persistent chat sessions run
at once (1 to 16, 4 by default). All three can also be set from the host's
Agent section in Lore, which writes them into the same file, so neither copy
can disagree with the other.
`bay config jobs --fetch-ttl 30s` is how long a fetch of a project's repository
is good for (30 seconds by default, `0` fetches before every job).
`bay config jobs --clear` resets the whole file (jobs user, PATH, limits), and
a Bay running as root then refuses every job again.

⚠️ **There is no sandbox.** A job has the jobs user's shell on the machine, its
network and its credentials. Give that user only what the jobs need, and run the
jobs on a machine you would trust a colleague with for the same work. Lore
gives an agent no text written outside the project's team until a member has
trusted it.

### Sources and workspaces

A job's **source** is the code it finds when it starts, prepared by Bay so the
agent never clones or fetches:

- **none**: an empty workspace;
- **read**: the repository at a ref (the default branch unless the job names a
  branch, a tag, a commit or `pull/<n>/head`), checked out once per commit and
  made read-only, at `./src` in the job's workspace. Read jobs of a project run
  together; `./src` moves to a newer commit only when no job holds the
  workspace;
- **write**: a git worktree on the job's branch, which continues the branch on
  the remote when it exists and starts from the ref otherwise.

Bay keeps one **mirror** of each project's repository,
`~/bay-jobs/<project>/.mirror`, a bare clone fetched as the jobs user, with
the job's GitHub token or the user's own git credentials, at most once per
`--fetch-ttl`. Read trees and worktrees are made from it.

A job runs in `~/bay-jobs/<project>/<workspace>`, kept between runs. Lore names
the workspace (`triage`, `review`, `q<number>` for a quest's work, `job-<id>`
for a job that shares none) and
asks the machine to remove one when a quest is completed or its project
deleted.

**A write worktree is removed when its job ends**, whatever the exit, once
every commit is pushed and the tree is clean. Otherwise Bay **keeps** it, says
so in the log and in the job's warning, and refuses the next job on that
workspace until someone pushes or removes it.

A job at `pull/<n>/head` may ask Bay to check its author: Bay asks GitHub, with
the job's GitHub token or the jobs user's `gh`, whether the author can write to the repository, and fails
the job before its agent starts when they cannot. A write job on a pull
request works on the pull request's own branch, and is refused for a fork.

```bash
sudo bay jobs workspaces
sudo bay jobs workspace rm acme/q12
```

`bay jobs workspaces` lists the workspaces, the mirror, the read trees and the
kept worktrees. A removal is refused while a job runs in that workspace.

A Bay older than job sources has no `sources` in its inventory: Lore refuses to
send it a job that reads or changes code, and says to upgrade Bay there. Its
jobs with no code keep running.

## The console

Once the machine has said hello, `/<project>/hosts/<host>` in Lore shows,
to every member of the host's project (acting on it takes `host:update`
there):

- the host's memory, disk and load;
- every instance with its state, release, memory, restarts and backup freshness;
- the commands anyone queued, and what came back.

Its apps table also answers what the host cannot answer alone: an instance Lore
expects that the machine did not report is a failed deploy or a removed unit.

## Bay as a user

`bay agent` runs Bay as a normal user, for a machine Bay does not deploy apps
on: a desktop, a Mac, a support account. It reports the host's CPU, memory,
disk and load to Lore, and, while somebody who manages the host has allowed
jobs, runs Lore's agent jobs as that same user (see [Jobs](#jobs)). It opens no
port (no proxy, no TLS, no ACME, no control socket), needs no Docker and no
root, and keeps its data under the user's home.

It takes the job commands (`job-run`, `job-cancel`, `job-message`,
`job-workspace-remove`, `jobs-limits`) while jobs are allowed, and `upgrade`
always (regardless of whether jobs are on or off), refusing everything else on
the machine: a deploy, a restart, a backup. On an upgrade from Lore, Bay
replaces its binary and exits, and its supervisor (systemd's user instance, or
launchd on a Mac) starts the new one.

The installer sets it up for the user who runs it, with no `sudo`:

```bash
curl -sSL https://alepha.dev/bay/install.sh \
  | BAY_USER=1 LORE_URL=https://lore.example.com LORE_ESTATE_SECRET=est_... sh
```

`BAY_MONITOR_ONLY=1`, its earlier name, still works. It installs Bay under
`~/.local/share/bay`, records the PATH of the shell it ran in as the jobs PATH,
writes a systemd user unit (`~/.config/systemd/user/bay.service`) running
`bay agent`, starts it and enrols it. A unit named `bay-agent` from an earlier
install is replaced. To keep it running after the user logs out, an
administrator runs `loginctl enable-linger <user>` once.

On a Mac the installer needs no flag, refuses `sudo`, and writes a LaunchAgent
instead: see [A Mac as an agent host](/bay/docs/guides-mac-host).

By hand, without the installer:

```bash
bay agent --root ~/.local/state/bay &
bay connector set --root ~/.local/state/bay <lore-url> <secret>
```

The agent reads the connector file before each dial, so it connects at its
next attempt whichever runs first. Every `bay config jobs`, `bay jobs` and
`bay doctor` command takes the same `--root`: the installer's is
`~/.local/share/bay/data`.

## Rotating and revoking

Rotating the secret in Lore refuses the machine on its next dial; run
`bay connector set` again with the new one. Deleting the host refuses it for
good. Neither touches what runs on the host.

For the Lore side (creating hosts, allowing deploys, `lore deploy`), see the
[Lore documentation](/lore/docs/start-introduction).
