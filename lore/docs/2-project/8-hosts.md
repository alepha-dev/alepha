# Machines

A machine is a server of yours running [Bay](/bay/docs/guides-introduction),
linked to Lore. Projects deploy their apps and stacks onto it, run their
[agent jobs](/lore/docs/agents-jobs) on it and read what it reports. It belongs
to one project, its **home**, whose members manage it, and the home can lend it
to other projects.

A project's machines are in **Settings ▸ Machines**: the ones it is the home of
and the ones other projects lend it. Every project has the page, whatever its
[capabilities](/lore/docs/project-capabilities), and a project may exist only
to hold machines and lend them.

Each row starts with the logo of the machine's system (Ubuntu, Debian, macOS...)
beside its name; hover it for the version. A Linux with no logo of its own shows
Tux. The columns read:

| Column         | What it shows                                                                                                                                                                                                                                                                                                                |
| -------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Capacity**   | Cores, CPU and memory, as `12 × i7-8850H · 31 GB`; a Mac shows its chip                                                                                                                                                                                                                                                      |
| **Load**       | CPU, memory and disk in percent; hover it for the bars and the CPU of the last 24 hours. A Mac reports load per core                                                                                                                                                                                                         |
| **New runs**   | Which runs that name no machine it takes in this project: **Auto**, **Spare** or **By name** (see [New runs](#new-runs)); the menu changes it                                                                                                                                                                                |
| **Jobs**       | One bar per lane, write · read · chat, filled by its running jobs over the lane's width, and how many wait; **Busy** when the write lane is full                                                                                                                                                                             |
| **Lent to**    | The projects using it that you can see                                                                                                                                                                                                                                                                                       |
| **Modules**    | One coloured chip per module and for the ingress, dimmed while the machine's health check warns about it                                                                                                                                                                                                                     |
| **Agents**     | One mark per agent (Claude, Copilot, Antigravity, Codex) that at least one of the machines has, hollow where its CLI is missing; hover one for where a job gets its sign-in: on the host, from the project's account, or none yet. A warning sits beside a host-only agent (Antigravity) that needs a sign-in on the machine |
| **Bay**        | Its version: amber when an upgrade is available, violet for a custom build; **latest** for that channel, and the version it skips, with why                                                                                                                                                                                  |
| **Platform**   | Linux or macOS, with the system's logo, and the architecture (hidden at first)                                                                                                                                                                                                                                               |
| **Memory cap** | `runners:memoryMax`, red when a job was killed for memory in the last 24 hours (hidden at first)                                                                                                                                                                                                                             |

The rail on the left narrows the list to the machines **Online**, **Offline**,
**Busy** (a full write lane or jobs waiting), whose Bay can **Upgrade**, or with health **Alerts**; the filters add module, agent, platform and project, and the
search reads a machine's name, display name and hostname. A queued job links to
the machines that could run it. When agent jobs wait for a free machine, the
toolbar says how many, and opens them in **Prompts ▸ Jobs**.

Clicking a row opens the [machine's page](#the-machines-page).

A machine whose health check warns or fails carries a badge with the number of
its alerts. Hover it to read them, and to
[have them fixed](#fix-a-machines-alerts).

Tick machines to act on several at once: **Upgrade**, **Restart Bay**, **Lend
to** or **Unlend from** a project, and **Lanes and memory cap**, which sets
only the fields you fill in and keeps the rest of each machine's configuration.
A borrowed machine cannot be ticked, nor can one you may neither change nor
lend. When an action does not apply to every machine you ticked, its confirm
names those it leaves out. The result
is told per machine, with the reason of any refusal, such as a machine taken
back from a project while one of its jobs runs there. Deleting stays one
machine at a time.

An offline machine keeps its last load, greyed, with its age. Pick the columns
with the column button; the choice is kept per project in this browser.

A Cloudflare account is not a machine: it is an
[account](/lore/docs/project-accounts), under **Settings ▸ Accounts**.

## What a machine does

Bay's modules decide, and each is a switch in the machine's configuration:

| Module    | What it gives                                                            | On a new machine |
| --------- | ------------------------------------------------------------------------ | ---------------- |
| `metrics` | CPU, memory, disk and load, and watched systemd units                    | on               |
| `apps`    | Apps and stacks deployed onto it (Linux only)                            | off              |
| `runners` | [Agent jobs](/lore/docs/agents-jobs#set-up-a-machine-for-jobs) run on it | off              |

## Add a machine

1. Open **Settings ▸ Machines**, click **+** (**Add a machine**) and keep
   **Create a new machine**. The other choice, **Borrow from another project**,
   takes a machine you already have elsewhere: see
   [Lend a machine](#lend-a-machine).
2. Give it a **Name**: letters, digits and hyphens, up to 64, starting with a
   letter or a digit. It is unique among the machines of its home project.
3. Lore shows the install command once. Run it on the server within 30 minutes,
   then click **I ran it**:

```bash
curl -sSL https://alepha.dev/bay/install.sh | sudo LORE_URL=https://lore.example.com LORE_TOKEN=mch_enr_... sh
```

The command Lore shows carries your instance's address and the token. The
installer sets up Bun and Bay on Linux (x64 or arm64) or macOS, not on 32-bit
ARM, and links the machine to Lore. The server connects out to Lore, so no port
has to be opened for it. Run without `sudo`, it installs Bay for your user only.

The machine reads **Waiting for enrolment** until it connects. **New enrolment
token**, in its row menu, mints another one; the token the machine holds stops
working until it enrols again.

⚠️ Whoever may deploy onto the machine, or run agent jobs on it, can run code
on that server.

## Configure it

Change the configuration in one of two places:

- **In Lore**: the machine's page, **Settings** tab. **Runners**, **Metrics**
  and **Apps** each have a section, saved on its own: only the fields you
  changed are sent, and an emptied field goes back to Bay's default. **Status**
  says whether the machine applied the last revision. For a key no section
  shows, unfold **Advanced**, edit the whole **Configuration** as JSON, then
  **Send configuration**: it replaces the configuration, and a secret you leave
  out is kept.
- **On the server**: `sudo bay set <key> <value>`, such as
  `sudo bay set runners:enabled true`.

Lore's copy follows the server: the machine reports its configuration when it
connects and again after every `bay set`, so the next change sent from Lore,
saving an ingress included, starts from what the server has. Three things are
never taken from the server: secrets, which only a member sets in Lore (one set
with `bay set` stays on the server, and Lore never sends it back), the tunnel
and Account a Cloudflare ingress uses, and `runners.user`, `runners.path` and
`runners.workDir`, facts of the host.

What Lore sends replaces the whole file on the server, except the link to Lore,
those three `runners` keys and a secret it leaves out. When it removes or
changes a key set with `bay set` since Lore's last send (say while the machine
was offline), the machine logs the keys and sends them to Lore as a
`config.overridden` event, listed with the machine's events in its details
(`lore machine get`, `machine_get`).

**Docker access**, under **Runners**, lets the machine's jobs use Docker
(`runners:docker`, off by default).

⚠️ It is for every job on the machine, AI jobs included, and a job that uses
Docker can become root on the machine. See
[Docker in jobs](/bay/docs/guides-lore-connector#docker-in-jobs).

Deploys go to a machine that reports the `apps` module, turned on either way:

```json
{ "apps": { "enabled": true, "baseDomain": "apps.example.com" } }
```

With `baseDomain`, a copy with no domain of its own answers on a subdomain of
it. Without it, a first deploy needs a domain
([The domains a copy answers on](/lore/docs/ship-deploying#the-domains-a-copy-on-a-machine-answers-on)).

## Ingress

The **Ingress** section, on the machine's **Settings** tab, says how apps are
reached from outside:

| Mode                  | How it serves                                                               |
| --------------------- | --------------------------------------------------------------------------- |
| **Cloudflare tunnel** | Through a tunnel, with no port to open. HTTP only, no TCP ports.            |
| **Caddy**             | HTTPS on the server's own :80 and :443, with certificates it asks by email. |
| **None**              | Nothing public.                                                             |

For a Cloudflare tunnel, pick a Cloudflare [account](/lore/docs/project-accounts)
serving `ingress`, or paste a tunnel token. With neither, on a machine that
holds neither yet, the project's default account for `ingress` is taken, and
the machine keeps it. With an account, Lore creates the
tunnel and routes to it the domains the machine's apps have when you save.
Lore writes no DNS record: point each domain at the tunnel yourself (a CNAME to
`<tunnel id>.cfargotunnel.com`, the id being in the machine's configuration),
and save the ingress again after adding a domain. With a pasted token, route
the domains at Cloudflare.

With Caddy, point each domain at the server before deploying.

## The machine's page

Click a machine's name:

| Tab          | What it shows                                                                                                                                                                                                                                                                                                                                                                                 |
| ------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Overview** | Bay version, platform, public address, modules, system, the configuration revision or its refusal, and the health alerts with what [fixes them](#fix-a-machines-alerts).                                                                                                                                                                                                                      |
| **Apps**     | The apps it runs: state, release, domains, and each replica of an app running several.                                                                                                                                                                                                                                                                                                        |
| **Metrics**  | The page to watch a machine by: its state, last reading, uptime and Bay, then one card per gauge (CPU, memory, disk, load) with its current value, its min, average and max, and its chart with average and peak lines over the last hour (minute buckets), 24 hours, 7 or 30 days. Minute buckets are kept 48 hours, hourly 30 days and daily 400. A stretch with no reading shows as a gap. |
| **Runners**  | What its runners module reports. The tab shows only on a machine that reports runners.                                                                                                                                                                                                                                                                                                        |
| **Commands** | What Lore asked of it, when, with the status and the reason, newest first and a page at a time, narrowed by command, status, day or words of the reason.                                                                                                                                                                                                                                      |
| **Settings** | A section per subject: **General** (its names, and its **New runs**), **Status**, **Upgrades** (automatic or not, and the channel), **Runners**, **Metrics**, **Apps**, **Resource alerts**, **Ingress** (the mode above) and **Shared with** (its loans). Then **Advanced**, the raw configuration, and the danger zone: upgrade Bay, mint a new enrolment token, delete the machine.        |

A machine lent to the project is read only there: it is managed from its home
project. Two things stay yours to do: set its [New runs](#new-runs) in this
project, and **Detach** it.

### Fix a machine's alerts

The **Overview** tab lists the health alerts, each with its module and whether
it is a warning or an error. The badge of the list shows the same ones when you
hover it. Both offer:

- **Fix with Lore**: a new conversation with Lore about these alerts, where the
  assistant is available.
- **Copy**: the same request on your clipboard, for an agent of your own.
- **Run**: the same request as an [agent job](/lore/docs/agents-jobs), on the
  Agent host and with the model you pick. It needs the Prompts
  [capability](/lore/docs/project-capabilities), and `prompt:manage`,
  `machine:update` and `machine:read` in the project.

## Scale an app

**Scale replicas**, on a row of the **Apps** tab, runs that app as 1 to 32
replicas behind its domain, live: new replicas join once they answer, removed
ones finish their requests first. It is offered on an app or a stack's app
service, never on a service Compose runs, and the machine has to be online.

The machine answers within seconds, and Lore says what it did or why it
refused, in its words: an app that keeps its data in SQLite on the machine runs
one replica, so move it to Postgres first. A stack's compose file can set
`x-lore.replicas` too; its next deploy puts that count back.

## Upgrade Bay

From Bay 1.9.0 on, a machine upgrades itself, with nothing to press. The
**Upgrades** section of its **Settings** tab turns that off, and picks the
channel:

- **stable**: the releases. The machine gets the one your Lore runs, so it
  follows once Lore itself is upgraded.
- **latest**: every build of Bay's main branch, up to the one your Lore was
  built from. On a Lore that is a release, it means the releases too.

An automatic upgrade is sent while no job runs on the machine, whatever its
kind. A machine still busy after a day behind reads **Automatic upgrade
pending**: new jobs stay in its queue, and it upgrades once those running end.
**Cancel pending upgrade** gives it another day, and the upgrade button installs
it without waiting for the jobs that change no code.

A version that did not start on the machine, that failed to install three times,
or that somebody rolled back from is not sent there again: the machine reads
**Skips x.y.z**. The next version is sent, and the button still sends that one.

A machine on an older Bay gets 1.9.0 by the button, then follows by itself.

### By hand

The list shows each machine's Bay version, and a badge when your Lore installs a
newer one. **Upgrade to Bay x.y.z**, in the row menu, upgrades one machine; to
upgrade several, tick them and pick **Upgrade**. The machine has to be online,
and Lore never downgrades. A machine running a pre-release of Bay (its version
in violet, such as `1.3.0-rc.1`) is offered every release from its own `x.y.z`
on, so it gets back on a release from Lore. A build of the `latest` channel is
not one: it is upgraded to that channel's newest build.

The machine installs the new version from npm beside the running one, checks
its provenance, and hands over: no new connection is refused and requests in
flight get up to 30 seconds to finish, but a long-lived connection (a WebSocket)
is closed, and its client reconnects. On macOS, Bay restarts instead. See
[Upgrading Bay](/bay/docs/guides-installation#upgrading-bay) for the detail. The
machine refuses while a deploy, a backup or a restore runs: the reason is on its
**Commands** tab.

While a job that changes code runs, the upgrade waits instead: the machine reads
**Upgrade pending**, new jobs stay in its queue, and the upgrade is sent once
those jobs end and the machine is online. **Cancel pending upgrade**, in the row
menu and on the machine's page, drops it and lets the queue start again.

A job that only reads, or a bot's reply, does not hold the upgrade:
the upgrade stops it, and it ends failed, lost to the restart. **Restart Bay**
is stricter: it refuses while any job runs, and while a deploy, a backup or a
restore does. While an upgrade or a restart of Bay is under way, the machine
starts no new job: the jobs sent to it wait in its queue and start once Bay is
back. Going back to an older version is done on the server: see
[Upgrading Bay](/bay/docs/guides-installation#upgrading-bay).

## Lend a machine

On the machine's **Settings** tab, under **Shared with**, pick a project and
**Lend**; **Unlend** takes it back. Lending needs `machine:lend` in both
projects, taking back in the machine's home project only. The borrower sees the machine in its **Settings ▸ Machines**, marked
**Lent by** your project, and may deploy onto it and run jobs on it. It cannot
manage it.

The loan can start from the borrower's side: **Add a machine ▸ Borrow from
another project** lists the machines of your other projects where you hold
`machine:lend`, and **Borrow machine** takes the one you pick. **Detach**, in
the machine's row menu and in the danger zone of its **Settings** tab, ends the
loan from the borrowing project, with `machine:lend` in it.

Either way, Lore refuses to end a loan while the borrowing project still uses
the machine, and says what uses it.

## New runs

Each machine has a **New runs** setting in each project that uses it: which of
the runs that name no machine it takes there. A run that names no machine is an
agent job started on **Auto**, a prompt with no machine of its own, a new chat
with a bot, or a pipeline's job.

| Value       | The machine takes                                                            |
| ----------- | ---------------------------------------------------------------------------- |
| **Auto**    | Any run that names no machine, when it can run it and has a free slot        |
| **Spare**   | The same, only when no Auto machine that can run it has a free slot          |
| **By name** | Only the runs that name it: a prompt pinned to it, a run where you picked it |

Set it in the **New runs** column of **Settings ▸ Machines**, or in **General**
on the machine's **Settings** tab, with `machine:update` in this project. The
value belongs to the project: a machine lent to two projects may be Auto in one
and Spare in the other. A machine added or lent to a project starts on Auto
there.

**How a run finds its machine.** A run that names no machine waits in the
project's queue until a machine takes it. The first one free goes: among the
Auto machines that can run it (they run its agent, and the account or sign-in
it needs), the least busy, and the one that last ran its workspace when there
is a choice; then the Spare ones. A run is never refused for lack of a free
machine: it waits, and its job says why. A job may be moved to another machine
with **Move to…** while it waits.

**What stays on its machine.** A chat session stays on the machine it started
on, for every later message. A session with no machine picked moves, at its next
message, in two cases: its bot is given another **Agent host**, or the project
can no longer use its machine. The agent then starts its conversation again (see
[A session that writes](/lore/docs/project-bots#a-session-that-writes) for the
work it had not pushed). A resumed job, and a write job continued in the
worktree it kept, run where that worktree is. A run that names a machine runs
there, whatever its New runs.

**Host sign-ins.** A run on an agent signed in on the machine, not on a
project account, spends the sign-in of the machine that takes it.

**After the upgrade.** A project that had a default machine kept it on Auto, and
its other machines became Spare, so runs went where they did before. A project
whose machines did not run jobs keeps them all on Auto. `lore machine default`
still exists: it sets a machine Auto and the project's other Auto machines
Spare.

## Delete a machine

**Delete**, in the row menu, removes its link and history. Nothing on the server
stops. Lore refuses while an app, a stack or a job names the machine. A project
that is the home of a machine cannot be deleted until its machines are.

## Who can do what

The permissions are read in the machine's home project, except to set a
machine's New runs or to detach it, which are read in the project that does so:

| Permission       | Lets a member                                                                                                                        |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| `machine:read`   | See the project's machines and their pages.                                                                                          |
| `machine:create` | Add a machine.                                                                                                                       |
| `machine:update` | Rename, configure, set the ingress, upgrade, scale an app's replicas, stop a job on it and mint a new token.                         |
| `machine:delete` | Delete a machine of the project.                                                                                                     |
| `machine:lend`   | Lend a machine to another project, and take it back. Lending needs it in both projects; ending a loan, only in the one that ends it. |

A plain member has `machine:read`. The owner and the **Admin** rank have all
five (see [Members](/lore/docs/project-members)).

## Who is told

A machine's events are in **Settings ▸ Notifications**, under **Hosts**:
**Machine offline** (once per outage, after five minutes), **Machine back
online**, **Watched unit failed on a machine** and **Watched unit recovered on
a machine**, each for any machine or one. Watched units are listed in the
configuration as `"metrics": { "units": ["docker.service"] }`.

**Machine over a resource threshold** and **Machine back under a resource
threshold** fire for a machine whose **Settings** tab sets **Resource alerts**:
the disk and memory use, in percent, at which it alerts, once, until the
reading falls more than 5 points under. An empty field is off. The list also offers a
time-to-live event: nothing sets that limit on a machine, so it does not fire.

## For an instance admin

**Admin ▸ Machines** lists every machine of the instance: its home project,
state, Bay version, its modules, who it is lent to and when it was last seen. It is read
only.

## From the command line

```bash
lore machine list
lore machine create web-1 --label "Paris rack"
lore machine config set web-1 '{"apps":{"enabled":true,"baseDomain":"apps.example.com"}}'
lore machine config patch web-1 --set runners:concurrency:write=2 --set runners:memoryMax=85%
lore machine ingress set web-1 --mode caddy --acme-email ops@example.com
lore machine lend web-1 --to crm
lore machine runs web-1 spare
lore machine default web-1
lore machine upgrade web-1
lore machine upgrade web-1 --cancel
lore machine upgrade-all
lore machine upgrade-all --cancel
lore machine restart web-1
lore machine apps scale web-1 --app crm.web -e production --replicas 3
lore machine commands web-1
lore machine jobs web-1 --status running
lore machine delete web-1 --yes
```

`runs` sets the machine's New runs in the project: `auto`, `spare` or `named`.
`default` sets it to `auto` and the project's other Auto machines to `spare`.
`lore machine list` shows each machine's New runs, and how many agent jobs wait
for a machine.

`config set` replaces the whole configuration; secrets you leave out are kept.
`config patch` sets the keys you name, by Bay's colon path, and keeps every
other; `null` removes one, and `--expected-revision` refuses the patch when the
configuration moved since you read it.
Read the current one with `lore machine get web-1 --output json`.
`lore machine config patch web-1 --set upgrade:auto=false` turns automatic
upgrades off, and `--set upgrade:channel=latest` moves the machine to that
channel; `lore machine get` shows both, and the version it skips.
`upgrade-all` upgrades every machine of the project that runs an older Bay than
the one your Lore installs on it; `--cancel`, on either upgrade, drops the pending ones.
`restart` restarts Bay through its supervisor, so a tool installed since or a
config edited by hand is read again; it is refused while a job runs on the
machine, and a Bay too old to know it says it needs an upgrade.
`lore machine jobs` lists every job that ran on the machine, whatever its
project, and `--cancel <job>` stops one.

`lore machine provision --provider scaleway` buys a server, installs Bay and
waits until it is online. It needs the `scw` CLI, installed and signed in, and
the server's apps still start off.

```bash
lore machine provision --provider scaleway --project acme
```

The full list is in [The lore CLI](/lore/docs/reference-cli#machines).

## From an agent

An agent manages machines with `machine_list`, `machine_get`, `machine_create`,
`machine_enrol`, `machine_update`, `machine_delete`, `machine_upgrade`,
`machine_upgrade_all`, `machine_restart`, `machine_commands`, `machine_lend`,
`machine_unlend`, `machine_runs`, `machine_default`, `machine_config_set`,
`machine_config_patch`, `machine_ingress_get`, `machine_ingress_set` and
`machine_apps_scale`, and reads
the jobs a machine ran with `host_jobs`. No tool buys a server. See
[MCP tools](/lore/docs/reference-mcp-tools#machines).

## Next

- [Accounts](/lore/docs/project-accounts): the credentials jobs and deploys use.
- [Deploying an app](/lore/docs/ship-deploying): ship a build onto a machine.
- [Stacks](/lore/docs/ship-stacks): run a Compose file on it.
- [Agent jobs](/lore/docs/agents-jobs): run an agent on it.
