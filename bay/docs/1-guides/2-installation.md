# Installation

Bay is the npm package `@alepha/bay`: one bundled file, `bay.js`, run by the
exact Bun version its release pins. The installer puts that Bun and that
package on the machine, writes a `bay` launcher and a service, and starts it.
Nothing listens for remote control: the deploy channel is SSH, and the Lore
link dials out.

## What a host needs

A Bay runs up to three modules, each switched on in its
[configuration](#configuration):

| Module    | Default | What it needs                                                                        |
| --------- | ------- | ------------------------------------------------------------------------------------ |
| `metrics` | on      | nothing: it reports CPU, memory, disk and load to Lore, and watches systemd units    |
| `runners` | off     | an agent CLI (`claude`, `copilot`, `agy` or `codex-acp`) and `git` for the user jobs run as       |
| `apps`    | off     | Linux, Docker Engine speaking API 1.44 or later, and an [ingress](#ingress) for HTTPS |

Bay runs on Linux x64, Linux arm64 and macOS. A 32-bit ARM board is refused:
Bun has no build for it. On macOS Bay runs `metrics` and `runners` only; apps
and stacks are Linux only (see [A Mac as an agent host](/bay/docs/guides-mac-host)).

The installer needs `curl`, `unzip`, and `sha256sum` or `shasum`. It does not
install Docker: install Docker Engine first on a host that will run apps.

Bay itself is small. Measured idle on a 1 GB Linux arm64 host:

| Modules on                 | Bay's memory (RSS) | Bay's CPU | Whole host in use |
| -------------------------- | ------------------ | --------- | ----------------- |
| `metrics`                  | 64 MB              | 0.1 %     | 414 MB            |
| `metrics`, `apps`, one app | 52 MB              | 0.1 %     | 442 MB            |

Most of what the host uses is the system and Docker (`dockerd` and
`containerd` hold about 115 MB between them), so 1 GB runs Bay and a few small
apps; give each app the memory it needs on top.

## Try it without installing

```bash
bunx @alepha/bay                              # the command list
bunx @alepha/bay start --user --foreground    # a Bay in this terminal
```

`--user` keeps every file under your home (below), and `--foreground` runs the
daemon in the terminal until you stop it. Nothing is written outside your home,
and no service is created.

## Install

```bash
curl -sSL https://alepha.dev/bay/install.sh | sudo sh
```

To link the machine to Lore in the same step, pass the token Lore gives when
you add the machine (see [Connecting to Lore](/bay/docs/guides-lore-connector#enrolling)):

```bash
curl -sSL https://alepha.dev/bay/install.sh \
  | sudo LORE_URL=https://lore.example.com LORE_TOKEN=mch_enr_... sh
```

The script, in order:

1. Checks the platform, and refuses to run over a [Go Bay](#reinstalling-over-a-go-bay).
2. Downloads the Bun it pins from Bun's GitHub release, checks the zip against
   that release's `SHASUMS256.txt`, and checks that the binary answers with the
   expected version.
3. Runs `bay install` with that Bun. It reads `@alepha/bay` from the npm
   registry (the latest version, or `BAY_VERSION`) and **checks its
   provenance**: the package must carry an SLSA provenance attestation signed
   through Sigstore by the Alepha repository's release workflow, for the very
   tarball the registry serves. A version without one, or signed by anything
   else, is refused. The tarball is then installed at that exact version and
   must answer `bay version` with it.
4. Installs the Bun that version pins (`bay.bun` in its `package.json`), if it
   differs, checked the same way.
5. Writes the launcher and the service, creates the `bay-control` group, and
   starts Bay.

Run on a machine where Bay already runs, the installer asks that Bay to
[upgrade itself](#upgrading-bay) instead of installing beside it.

Then check the host:

```bash
sudo bay doctor
```

One line per check (Bun, platform, service, config, daemon, and each module's
own: Docker, ingress, backups, the jobs user and tools, the registry Bay
upgrades from), marked `ok`, `warn`, `FAIL` or `skip`. It exits with status 1
when a check fails. `--json` prints the report as JSON.

## What the installer writes

As root (system mode):

| Path                                    | What it is                                                            |
| --------------------------------------- | --------------------------------------------------------------------- |
| `/opt/bay/bun/<version>/bun`            | each Bun a kept Bay version pins                                      |
| `/opt/bay/bun/current`                  | a symlink to the active Bun                                           |
| `/opt/bay/versions/<x.y.z>/`            | one installed Bay version (`node_modules/@alepha/bay/dist/bay.js`)    |
| `/opt/bay/current`                      | a symlink to the active version, `versions/<x.y.z>`                   |
| `/usr/local/bin/bay`                    | the launcher: runs `bun/current/bun` on `current`'s `bay.js`          |
| `/etc/systemd/system/bay.service`       | the systemd unit, started and enabled                                 |
| `/etc/bay/config.json`                  | the [configuration](#configuration), written only when a value is set |
| `/var/lib/bay/`                         | the data directory: `state.json`, apps, backups, job logs             |
| `/run/bay/control.sock`, `/run/bay/bay.pid` | the control socket and the PID file, created by the running Bay   |

The launcher never resolves the package from the registry: Bay starts during a
registry outage.

The unit runs `/usr/local/bin/bay start --foreground`, restarts it always, and
names the PID file so that systemd follows Bay across an upgrade. Its first
line marks it as written by `bay install`, which rewrites it on every install:
put your own settings in a drop-in (`systemctl edit bay`), never in the unit.

As a normal user, or with `BAY_USER=1`, everything moves under the home: see
[Bay as a user](#bay-as-a-user).

## Installer options

Every option is an environment variable given to `sh`
(`curl ... | sudo BAY_VERSION=1.2.0 sh`):

| Variable                    | Effect                                                                                       |
| --------------------------- | -------------------------------------------------------------------------------------------- |
| `BAY_VERSION`               | the exact version, `x.y.z`; the registry's latest by default                                 |
| `BAY_USER=1`                | install the user-mode Bay, even as root; the default as a normal user                        |
| `BAY_SKIP_SERVICE=1`        | write no service and start nothing (a container, or a test that runs Bay itself)            |
| `BAY_PREFIX`                | the install root, `/opt/bay` or `~/.local/share/bay`                                         |
| `BAY_SHIM`                  | the launcher, `/usr/local/bin/bay` or `~/.local/bin/bay`                                     |
| `BAY_REGISTRY`              | an npm registry mirror, see [Proxies and mirrors](#proxies-and-mirrors)                      |
| `BAY_BUN_RELEASES`          | a mirror of `https://github.com/oven-sh/bun/releases/download`                               |
| `BAY_INGRESS=caddy`         | public HTTPS on ports 80 and 443 through a managed Caddy, for a Bay with no Lore link        |
| `BAY_ACME_EMAIL`            | the address the certificate authority writes to; required with `BAY_INGRESS=caddy`           |
| `BAY_ACME_CA`               | an ACME directory; Let's Encrypt production by default, its staging directory for a first try |
| `BAY_INGRESS=none`          | nothing public in front of the proxy                                                         |
| `LORE_URL`, `LORE_TOKEN`    | link the machine to Lore                                                                     |

The installer never rewrites `config.json`: `LORE_URL` and `LORE_TOKEN` set
`lore:url` and `lore:token`, the `BAY_INGRESS` variables set the ingress keys,
and nothing else changes. `BAY_INGRESS=cloudflare` is refused: a tunnel is
created by Lore, see [Ingress](#ingress).

## Proxies and mirrors

An install and an upgrade download from two places: the npm registry
(`registry.npmjs.org`) and Bun's GitHub releases. `bay doctor` checks both
(`upgrade.registry`, `upgrade.bun`).

- **A proxy.** `HTTPS_PROXY` is honoured by `curl` and by Bun:
  `curl ... | sudo HTTPS_PROXY=http://proxy.example.com:3128 sh`. The running
  Bay downloads upgrades itself, so give the service the same variable in a
  drop-in:

  ```ini
  # systemctl edit bay
  [Service]
  Environment=HTTPS_PROXY=http://proxy.example.com:3128
  ```

- **An npm mirror.** `BAY_REGISTRY` points the installer at it. Upgrades read
  `lore:registry` first, so record the mirror there too:
  `sudo bay set lore:registry https://npm.example.com`. A mirror must serve the
  package's provenance attestations: Bay checks them whatever the registry.
- **A Bun mirror.** `BAY_BUN_RELEASES` is read by the installer and by an
  upgrade that needs a new Bun; for the latter, set it in the drop-in as above.

## Grant a user the right to deploy

A Bay installed as root is driven through `/run/bay/control.sock`, mode `0660`,
group `bay-control`. Membership of that group **is** the deploy permission:
there is no token to issue or revoke. The installer creates the group; adding
members is up to you:

```bash
sudo usermod -aG bay-control deploy
```

A member runs `bay apps ...` and `bay stacks ...` with no `sudo` and no flag:
a user with no Bay of its own reaches the system socket. Group membership is
read at login, so an SSH session opened before the change keeps its old
groups: open a new one (with `ControlMaster`, close the shared connection first
with `ssh -O exit HOST`).

`alepha deploy` runs `ssh HOST bay ...`, a non-interactive shell: the launcher
at `/usr/local/bin/bay` is on its PATH. Check both at once:

```bash
ssh deploy@HOST 'groups; command -v bay; bay apps list'
```

## Configuration

Bay keeps two files, each written atomically at mode `0600`:

| File          | System mode            | User mode                         | Holds                                                |
| ------------- | ---------------------- | --------------------------------- | ---------------------------------------------------- |
| `config.json` | `/etc/bay/config.json` | `~/.config/bay/config.json`       | what the machine is meant to do: the modules, the Lore link, the ingress, backups |
| `state.json`  | `/var/lib/bay/state.json` | `~/.local/share/bay/state.json` | what the machine is: its Lore machine id, the version running, an upgrade under way, the apps, stacks, ingress and runners as last seen |

`config.json` is yours (and Lore's, which pushes a machine's configuration from
its console). Edit it with `bay get`, `bay set` and `bay del`, by colon path:

```bash
bay get                                  # the effective config, secrets masked
bay get apps:proxy:port
bay get lore:token --reveal              # a secret in full
bay set apps true                        # a module name alone is its switch
bay set apps:baseDomain apps.example.com
bay set metrics:units '["docker.service"]'
echo "$TOKEN" | bay set lore:token -     # - reads the value from stdin
bay del apps:proxy:port                  # back to its default
```

A value is JSON when it parses as JSON (`true`, `8080`, `["a"]`), a string
otherwise. Every change is validated against the whole file before it is
written, so a refused value leaves the file as it was, and a running Bay
reloads at once. Run them with `sudo` for the system Bay; `--user` names the
user-mode Bay's file even as root. A file edited by hand is read at the next
`bay set`, `bay del` or start.

`state.json` is written by the daemon only. A `state.json` this Bay cannot
read is started over, empty: everything in it is learned again.

The keys, with their defaults:

| Key                                | Default            | Meaning                                                                 |
| ---------------------------------- | ------------------ | ----------------------------------------------------------------------- |
| `lore:url`, `lore:token`           |                    | the Lore link, see [Connecting to Lore](/bay/docs/guides-lore-connector) |
| `lore:registry`                    | npmjs              | the npm registry Bay upgrades from                                      |
| `upgrade:auto`                     | `true`             | whether Bay upgrades itself; see [Upgrading Bay](#upgrading-bay)        |
| `upgrade:channel`                  | `stable`           | the versions it follows: `stable`, the releases, or `latest`, every build of Bay's main branch |
| `metrics:enabled`                  | `true`             | the metrics module                                                      |
| `metrics:interval`                 | `1m`               | how often gauges are reported                                           |
| `metrics:units`                    | `[]`               | systemd units reported when they fail or recover                        |
| `apps:enabled`                     | `false`            | the apps module (Linux)                                                 |
| `apps:dataDir`                     | the data directory | where apps keep their releases and data                                 |
| `apps:baseDomain`                  |                    | an app with no domain answers on `<name>[-<env>].<baseDomain>`          |
| `apps:proxy:bind`, `apps:proxy:port` | `127.0.0.1`, `8080` | the reverse proxy's listener                                         |
| `apps:ingress:*`                   | mode `none`        | see [Ingress](#ingress)                                                 |
| `apps:backup:*`, `apps:storage:*`  | off                | see [Backups](/bay/docs/guides-backups#where-backups-go)                |
| `runners:enabled`                  | `false`            | the runners module                                                      |
| `runners:user`                     |                    | the Unix user jobs run as; required when Bay runs as root               |
| `runners:path`                     |                    | the PATH jobs see, recorded by `bay runners setup`                      |
| `runners:workDir`                  |                    | where job workspaces live                                               |
| `runners:concurrency:write`, `:read`, `:chat` | `1`, `8`, `4` | how many jobs each lane runs at once                           |
| `runners:fetchTtlSeconds`          | `300`              | how long a fetch of a project's repository is reused                    |
| `runners:idleTimeout`              | `30m`              | how long an idle conversation keeps the checkout it reads on disk       |
| `runners:workspaceTtl`             | `7d`               | how long a kept `job-*` or `chat-*` worktree, or an idle `chat-*` workspace, stays after its last job before Bay deletes it, work never pushed included; `0d` keeps them |
| `runners:docker`                   | `false`            | whether every job can use Docker, and so become root on the machine; see [Docker in jobs](/bay/docs/guides-lore-connector#docker-in-jobs) |
| `runners:copilotHost`              |                    | a GitHub Enterprise host for Copilot jobs                               |
| `runners:memoryMax`                | `50%`              | the most memory one job may use: a share of the host's (`50%`), a size (`16G`) or `off`; see [A job's memory](/bay/docs/guides-lore-connector#a-jobs-memory) |

A key a newer Bay wrote is kept, not refused, so going back to an older
version never breaks on the file.

## Modules

Each module is one switch, and turning it on or off takes effect at once:

```bash
sudo bay set apps true
sudo bay set runners false
```

- **`metrics`** reports the host's gauges to Lore every `metrics:interval`
  (load, memory, swap, disk, uptime and network, plus CPU on Linux) and
  watches the systemd units in `metrics:units`, reporting
  each time one fails or recovers. It needs a Lore link to report to.
- **`apps`** runs the reverse proxy, the deployer, the container supervisor,
  the ingress, backups and Compose stacks. Linux only: `bay set apps true` is
  refused on macOS. See [Deploying apps](/bay/docs/guides-deploying).
- **`runners`** runs the agent jobs Lore sends. They run in three lanes, each
  with its own limit, so a reader never waits behind a writer: **write** (a job
  that changes code, 1 at a time), **read** (a job that reads code or needs
  none, 8) and **chat** (a conversation, 4). One write job runs per workspace.
  As root, jobs run as `runners:user`, never as root:

  ```bash
  sudo bay runners setup --user bay-agent   # creates the user if missing
  sudo bay set runners true
  ```

  `bay runners setup` records the jobs user and the PATH of the shell it runs
  in (`runners:path`), then lists the tools that user has: each agent CLI, its
  version and whether it is signed in. Claude, Copilot and `gh` need no sign-in
  here, since each job uses the credentials Lore sends: signed out, they read
  "no host sign-in". Only a tool the host itself signs in, such as Antigravity, Codex,
  gets the command to do it. The setup installs nothing, and fails while no
  agent CLI is installed. A Bay running as a normal user runs jobs as that
  user, and `--user` is refused. See [Jobs](/bay/docs/guides-lore-connector#jobs).

## Ingress

The reverse proxy listens on `127.0.0.1:8080`. How the world reaches it is
`apps:ingress:mode`:

| Mode         | What Bay runs                                                                                                                   | Set by                                                      |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------- |
| `none`       | nothing: the proxy answers whoever reaches it. The default                                                                      | `bay set apps:ingress:mode none`                            |
| `caddy`      | a managed Caddy container on ports 80 and 443, with a Let's Encrypt (ACME) certificate per app domain, renewed                  | `BAY_INGRESS=caddy` at install, `bay set`, or Lore          |
| `cloudflare` | a Cloudflare Tunnel: hardened `cloudflared` replicas dial out to Cloudflare, and ports 80 and 443 stay closed                   | Lore, which creates the tunnel through a Cloudflare account |

For `caddy` on a Bay with no Lore link:

```bash
sudo bay set apps:ingress:caddy:acmeEmail ops@example.com
sudo bay set apps:ingress:mode caddy
```

`apps:ingress:caddy:acmeCa` takes another ACME directory (Let's Encrypt's
staging one for a first try: production quotas burn fast), and `httpPort` and
`httpsPort` move the two ports. The ingress runs only while `apps` is on.

`cloudflare` needs `apps:ingress:cloudflare:tunnelToken`, which Lore sends when
it creates the tunnel; `apps:ingress:cloudflare:replicas` (2 by default, up to
4) sets how many `cloudflared` run. See
[Cloudflare front door](/bay/docs/guides-cloudflare-front-door).

## Bay as a user

As a normal user, or with `BAY_USER=1`, the installer installs a user-mode Bay:
no root, and the files live under the home.

```bash
curl -sSL https://alepha.dev/bay/install.sh \
  | LORE_URL=https://lore.example.com LORE_TOKEN=mch_enr_... sh
```

| Path                                | What it is                                   |
| ----------------------------------- | -------------------------------------------- |
| `~/.local/share/bay/`               | the install root and the data directory: `bun/`, `versions/`, `current`, `state.json`, `control.sock` |
| `~/.local/bin/bay`                  | the launcher                                 |
| `~/.config/bay/config.json`         | the configuration                            |
| `~/.config/systemd/user/bay.service`| the systemd user unit, on Linux              |
| `~/Library/LaunchAgents/dev.alepha.bay.plist` | the LaunchAgent, on macOS          |

A user-mode Bay runs `metrics` and `runners`: it reports the machine to Lore
and runs Lore's agent jobs as that user. A user unit stops when its user logs out
unless the user lingers: an administrator runs `loginctl enable-linger <user>`
once, and `bay doctor` warns until then (`metrics.linger`).

Every `bay` command takes `--user` to name the user-mode Bay even as root.

## Upgrading Bay

From 1.9.0 on, Bay upgrades itself. It is on by default; turn it off, and Bay
stays where it is until you upgrade it:

```bash
sudo bay set upgrade:auto false
```

It follows one of two channels:

| `upgrade:channel` | Versions                                                                                           |
| ----------------- | -------------------------------------------------------------------------------------------------- |
| `stable`          | the releases, `x.y.z`: the default                                                                 |
| `latest`          | every build of Bay's main branch, `x.y.z-latest.<n>`, several a day, and a release once it is newer |

```bash
sudo bay set upgrade:channel latest
```

⚠️ The `latest` channel is not what `latest` means to the installer or to npm,
which is the last release.

Leaving `latest` for `stable` never goes back to an older version: Bay stays on
the build it runs until the next release.

An automatic upgrade runs only while no job runs on the machine, whatever its
kind, and never during a deploy, a backup or a restore. Who starts it depends on
the machine:

- **Linked to Lore**, Lore sends it, to a version it knows: on `stable`, the
  release Lore itself runs; on `latest`, a build no newer than Lore. A machine
  still busy after a day behind takes no new job until those running end, then
  upgrades. See [Machines](/lore/docs/project-hosts#upgrade-bay).
- **Not linked**, Bay asks npm about once an hour.

A version that does not work is not tried again by itself: one that did not
start, one that failed to install three times, and one you
[rolled back from](#rolling-back). The next version is.

Bay upgrades itself only when it runs from the folder `bay install` fills, so
never from a checkout.

To upgrade by hand, now or with `upgrade:auto` off:

```bash
sudo bay upgrade 1.9.1
```

`bay upgrade` asks the running Bay to move to that exact version, `x.y.z` or
`x.y.z-latest.<n>`. From Lore, the machine's page has an **Upgrade Bay** action,
and the `lore` CLI has `lore machine upgrade <machine>`. Re-running the
installer on a machine whose Bay runs does the same, to the last release or
`BAY_VERSION`.

Whoever asks, an upgrade goes like this:

1. The new version is installed beside the running one, into
   `versions/<x.y.z>/`, with the same provenance check as an install, and with
   the Bun it pins.
2. **A handoff**, under systemd or with no supervisor: the running Bay starts
   the new one and keeps serving until the new one says it is ready. Only then
   do the `current` symlinks move, and the old process drains and leaves. The
   proxy listener and the stacks' TCP and TLS ports are shared between the two,
   so no connection is refused in between. A long-lived connection the old
   process held (a WebSocket, an MQTT client) is closed and reconnects to the
   new one. systemd follows the new process through the PID file.
   When the symlinks cannot be moved (a full disk, a read-only folder), the new
   Bay runs all the same. The answer to the upgrade says that the next restart
   would start the old version, and gives the command that moves them.
3. Under launchd (macOS), the symlinks move and the LaunchAgent restarts Bay.
   A new version that does not serve within 60 seconds is taken back: the
   symlinks move to the version that ran, and it is started again.
4. Versions older than the one that was running, and the Buns none of the kept
   versions pins, are removed.

An upgrade is refused while Bay works on something it must not drop (a deploy,
a backup, a restore, a write job): the error lists what runs, and you try
again once it is done. The other way round, a deploy, a backup or a restore
that meets an upgrade waits for it, up to 3 minutes. Under systemd or with no
supervisor, a new version that exits, or is not ready within 60 seconds, is
stopped; the symlinks never moved, and the running Bay carries on. Every
failure is reported to Lore.

`bay upgrade` and Lore never go to an older version: a version below the
running one is refused, and the running one is a no-op.

## Rolling back

An upgrade keeps two versions in `versions/`: the one now running, which
`current` points at, and the one it replaced, under its own version number
(`/opt/bay/versions/1.1.0/`, say). There is no separate name for it.

To go back, stop Bay and install the previous version: it is already on disk,
so this needs no network.

```bash
ls /opt/bay/versions                      # 1.1.0  1.2.0
sudo bay stop
sudo bay install --version 1.1.0          # moves the symlinks and starts Bay
bay version
```

The version you left is not installed again automatically: Bay waits for a newer
one. To install it all the same, name it: `sudo bay upgrade 1.2.0`. To stay on
the older version whatever comes out, set `upgrade:auto` to `false`.

`config.json` and `state.json` are never touched by an upgrade or a rollback.
A version no longer in `versions/` is downloaded again, with its provenance
checked.

## Reinstalling over a Go Bay

Bay was a Go binary before it was this package. Both use the same service name
(`bay.service`, or `dev.alepha.bay` on macOS), so the installer refuses to run
over a Go Bay and prints how to remove it. It looks for:

- a `bay.service` unit (or LaunchAgent) that `bay install` did not write, and
- a binary at `<prefix>/bin/bay` (`/opt/bay/bin/bay` as root).

It also refuses `LORE_ESTATE_SECRET`, the Go Bay's enrolment secret: this Bay
takes a machine token, `LORE_TOKEN`, created in Lore.

The installer deletes nothing. On a system install, remove the Go Bay with the
commands it prints:

```bash
sudo systemctl disable --now bay bay-agent
sudo nft delete table inet bay_frontdoor     # only if the Go Bay ran a front door
sudo rm -f /etc/systemd/system/bay.service /opt/bay/bin/bay
sudo rm -rf /etc/systemd/system/bay.service.d
sudo systemctl daemon-reload
```

(With `--user` and the user paths for a user install; on macOS,
`launchctl bootout gui/$(id -u)/dev.alepha.bay` and remove the plist and the
binary.) Then run the installer again.

This Bay does not read the Go Bay's data, its configuration or its connector
secret. Keep the Go Bay's data folder until its apps run again: enrol the
machine in Lore with a new token, and redeploy each app and stack, from Lore or
with `alepha deploy`.
