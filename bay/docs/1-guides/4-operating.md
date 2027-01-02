# Operating

Day-to-day commands on a Bay host: what is running, an app's logs and
environment, taking an app out of service, replicas, runtime images and
per-app isolation, and checking the host.

The `bay apps` and `bay runtimes` commands are thin clients of Bay's control
socket, and run **on the host**, over SSH or not: as root, or as a member of
the `bay-control` group (see
[Grant a user the right to deploy](/bay/docs/guides-installation#grant-a-user-the-right-to-deploy)).
The socket of a Bay installed as root is `/run/bay/control.sock`, mode `0660`
and group `bay-control`; a user with no Bay of its own reaches it without
anything to export. `BAY_SOCKET` names another socket, and `--user` talks to
the user-mode Bay even as root. Apps run on Linux only, once the module is on
(`bay set apps true`).

An app is named `<name>/<env>`, such as `myapp/production`.

## Status

```bash
bay apps list                      # every app: state, release, canonical domain
bay apps list --json               # the same, with replicas and limits, for a script
bay apps status myapp/production   # one app in full
```

`bay apps status` shows the app's state, release, runtime and the image it
runs on, its domains, each replica with its loopback port, state and restart
count, its memory and process ceilings, what is relaxed, when it was deployed
and when the proxy last saw a request for it. `--json` gives the same as JSON.

The state is the replicas' own (`running`, `exited`, ...), `degraded` when
some run and some do not, `stopped` for an app stopped on purpose, and
`serving` for a static site. A restart count that keeps climbing is an app
that keeps dying: read its logs.

An app's backups have a status of their own, `bay apps backup myapp/production`:
see [Backups](/bay/docs/guides-backups).

## Logs

```bash
bay apps logs myapp/production                 # last 200 lines
bay apps logs myapp/production --lines 1000    # up to 5000
bay apps logs myapp/production --replica 2     # one replica
```

This is the app container's output, stderr lines prefixed with `! `. Docker
keeps three files of 10 MB per container, so a chatty app cannot fill the disk.
An app running several replicas prints every replica's lines merged in time
order, each prefixed with its index (`[#1]`, `[#2]`); `--replica` reads one.
To search or filter, pipe the output to `grep`.

## Replicas

An app runs one container by default. Past what one process serves, run it as
several replicas behind the same domain:

```bash
bay apps scale myapp/production 3      # 1 to 32, live
bay apps deploy app.tar.zst --name myapp --replicas 3
```

`scale` changes a running app in place: new replicas join the pool once their
health check answers, removed ones (the highest indexes) leave the pool, finish
their requests and stop. On an app that is not running, it records the count
for its next start. The count is kept until changed, deploys and restarts
included, and a deploy swaps every replica in one blue/green step. Each replica
gets `BAY_REPLICA_INDEX` (from 1) and `BAY_REPLICAS` in its environment.

The proxy sends each HTTP request to the replica with the fewest in flight, and
WebSockets round-robin. A replica that refuses or resets a connection is taken
out of the pool until a probe of its health path, every second, finds it
healthy again, and its request is retried once on another replica when that is
safe: any request that never reached the app, and a `GET`, `HEAD` or `OPTIONS`
without a body after a reset.

Replicas share nothing but what the app keeps outside its container, so:

- **An app whose SQLite database Bay manages runs one replica**: `scale` and
  `--replicas` refuse more, since SQLite takes one writer. Move it to Postgres
  first, as a [stack](/bay/docs/guides-stacks) does, with `DATABASE_URL` set.
- **Migrations run once.** Every replica boots at the same time and runs the
  app's migrations; on Postgres, Alepha holds an advisory lock while it
  migrates, so one replica applies them and the others wait.
- **Cron jobs and queues need shared state**: with Redis, Alepha's locks and
  queues hand each job to one replica.

Growing the pool is refused, before anything stops, when the replicas it
starts, each at its memory ceiling, would not fit in the memory the host has
available. A service Compose runs in a stack is scaled by its compose file,
not by `bay apps scale`.

## Environment variables

```bash
bay apps env myapp/production                              # KEY=VALUE, then the Bay-owned names
bay apps env myapp/production --names                      # your keys' names only, as JSON
bay apps env myapp/production --set LOG_LEVEL=debug --set FEATURE_X=1
bay apps env myapp/production --unset FEATURE_X
bay apps env myapp/production - < secrets.env              # KEY=VALUE lines, for secrets
```

`--set` and `--unset` repeat, and merge into the instance's `.env`. `-` reads
`KEY=VALUE` lines on stdin, as a `.env` file writes them, and merges them the
same way. A value is at most 1 MiB, and holds on one line: write the newlines of
a PEM key as `\n` between double quotes (`KEY="-----BEGIN...\n...\n"`), and leave
JSON unquoted. On Linux, a command line takes at most 128 KiB per argument, so a
longer value goes through stdin too.

- A change **restarts the app** when it runs, blue/green with no gap: an
  environment variable the process never sees has not been set. Setting a
  value it already has changes nothing and restarts nothing.
- Keys Bay owns (`NODE_ENV`, `APP_SECRET`, `DATABASE_URL`, `SERVER_PORT`,
  `SERVER_HOST`, `APP_NAME`, `DATA_DIR`, `STORAGE_PATH`, `S3_*`) are refused,
  not overwritten. `APP_SECRET` comes from the instance itself, Lore or a
  backup (see [Backups](/bay/docs/guides-backups#the-signing-key)); the one way
  to set it is below.
- `bay apps env` prints your values in clear; `--names` prints names only.
- A value given with `--set` is on the command line, where any user on the
  machine can read it in `ps` while the command runs. Give a secret on stdin
  instead, from another machine as well:
  `ssh HOST 'bay apps env myapp/production -' < secrets.env`. Secrets the project
  declares travel with `alepha deploy` instead, in a `0600` file, so the app
  never boots without them: see
  [Deploying](/bay/docs/guides-deploying#environment-and-secrets).

### Replacing the signing key

```bash
bay apps secret replace myapp/production                           # a fresh key
bay apps secret replace myapp/production --value-file old-key.txt  # this key
```

`bay apps secret replace` is the one deliberate way to set an app's
`APP_SECRET`: to put back the key of a host rebuilt before backups carried it,
or to change a key a machine you no longer control still holds. Without
`--value-file`, Bay mints a new one. It asks for no confirmation, and it costs:

- every session is signed out;
- every link the app signed stops verifying, and what the current key sealed
  can no longer be opened;
- the current key is gone for good, unless you kept a copy.

A key is refused when it is empty, over 4096 bytes, or holds a space or a
control character. A running app restarts on the new key; a stopped one stays
stopped. On a host connected to Lore, the next deploy from Lore hands Lore the
new key.

## Stopping and starting

```bash
bay apps stop myapp/staging       # out of service
bay apps start myapp/staging      # back
bay apps restart myapp/staging    # on its release, with no gap
```

A stop is **durable**: Docker's restart policy is turned off, so the app stays
down across a reboot and a Bay upgrade, and the proxy answers `503` for it until
`bay apps start` or the next deploy. `restart` refuses a stopped app: `start` is
the way back. On a service Compose runs in a stack, these go through Compose. To delete an app
rather than park it, see
[Removing an app](/bay/docs/guides-deploying#removing-an-app).

Bay itself is started and stopped with `bay start`, `bay stop` and
`bay restart`: app containers keep running while Bay is down, though nothing
routes to them, and on start Bay starts
again every app that is not stopped, leaving alone a container that is already
the one it would create.

## Runtimes

An archive app runs in `node:<major>-slim` or `oven/bun:<major>-slim`, the major
its manifest records: node 22, 24 or 26, bun 1. Bay pins each image by digest,
and the digests ship with each Bay release.

```bash
bay runtimes list           # each image and the digest it is pinned to
bay runtimes pull           # resolve each tag to its newest digest, and record it
```

`bay runtimes pull` records the digests it finds in Bay's state, marked
`(pulled)` in the list; they win over the ones the release ships, until the next
pull. Apps take the new image at their next restart (`bay apps restart`). When
Bay starts, it starts again any app whose container no longer matches the image
it would pick, so a Bay upgrade that ships new pins moves apps onto them.

A stack's app service can name its own image in its compose file: see
[Stacks](/bay/docs/guides-stacks).

## Isolation and memory

An archive app runs locked down by default:

| Default                        | Why                                                                     |
| ------------------------------ | ----------------------------------------------------------------------- |
| its own uid (from 61000 up)    | one compromised app cannot read another's files on disk                 |
| no Linux capabilities          | nothing an Alepha app needs                                             |
| `no-new-privileges`            | no setuid binary gives a process more than it started with              |
| read-only root filesystem      | code cannot be rewritten at runtime; `/tmp` is a 64 MB tmpfs            |
| release mounted read-only      | at `/app`; only `data`, `storage` and `scratch` are writable            |
| 512 MB memory ceiling          | a leaking app is killed and restarted, not the host                     |
| 256 processes and threads      | a fork bomb stays in its container                                      |
| half the host's CPUs, at least one | one busy app leaves room for the others                            |
| published on `127.0.0.1` only  | the world reaches it through Bay's proxy, never directly                |

The uid is given when Bay runs as root; a Bay in user mode runs its apps as its
own user. The uid separates files on disk and nothing else: apps whose uploads
moved to the storage bucket (`apps:storage`) share its key, with only
`S3_KEY_PREFIX` differing, and standalone apps share Docker's default bridge
network, so one can reach another's port.

An app that needs more lifts one constraint, for itself only:

```bash
bay apps harden myapp/production --relax writable-rootfs
bay apps harden myapp/production --relax writable-rootfs --relax capabilities
bay apps harden myapp/production --enforce capabilities   # back to the default
bay apps harden myapp/production --memory 1g              # 64m to 64g, or default
bay apps harden myapp/production --pids 1024              # 64 to 32768, or default
```

A running app restarts with the change, and `bay apps status` shows the limits
and relaxations for as long as they last. `--relax` adds to what is already
relaxed and `--enforce` takes away. An image app gets the ceilings, `no-new-privileges`
and the loopback port from this table: it keeps its image's user, Docker's default capabilities and a
writable root filesystem, and `--relax` refuses it. An environment's `memory`
and `pids` in `alepha.config.ts` are applied with `bay apps harden` after each
`alepha deploy`.

## Checking the host

```bash
sudo bay doctor           # the Bay installed as root
bay doctor --user         # a Bay in user mode
bay doctor --json         # { ok, checks: [{ name, status, detail }] }
```

One line per check, each `ok`, `warn`, `FAIL` or `skip`: a check that does not
apply here (a module that is off, a Linux-only check on macOS) says `skip`,
never `ok`.

A warning or a failure ends with the guide section that explains it, such as
`see: bay docs lore-connector#agents`: run that command on the machine to read
it for the installed version. A job Bay refuses (an agent CLI missing or signed
out) names its section the same way.

| Check                             | What it looks at                                                                 |
| --------------------------------- | -------------------------------------------------------------------------------- |
| `bun`, `platform`                 | the Bun Bay runs on is in its tested range; Linux or macOS, 64-bit               |
| `service`                         | a systemd unit (or launchd agent) keeps Bay running                              |
| `config`, `daemon`                | the config file is valid; a Bay answers on the control socket                    |
| `apps.platform`, `apps.docker`    | Linux; Docker answers on its unix socket, API 1.44 or later                      |
| `apps.backup`                     | a backup target is set and answers; a folder target is on another disk           |
| `apps.hostBackup`                 | a key is set to encrypt backups of the host's own configuration and secrets, and when the last one ran; see [Host backups](/bay/docs/guides-backups#host-backups) |
| `apps.ingress`                    | Caddy runs and its certificates are not about to expire, or the tunnel is connected |
| `metrics.*`                       | the link to Lore, the units watched, lingering for a user-mode Bay               |
| `runners.*`                       | the jobs user, its agent CLIs, and whether jobs can use Docker as `runners:docker` says |
| `upgrade.registry`, `upgrade.bun` | the npm registry and Bun's releases are reachable, so an upgrade can run         |

It exits with an error when a check fails; a `warn` does not, so it fits a
monitoring script. It needs no running Bay: before the first start, the
`daemon` check warns and the others still run.

## Troubleshooting

| Symptom                                                         | Cause and fix                                                                                                    |
| --------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| `no Bay answers at /run/bay/control.sock`                       | Bay is not running (`systemctl status bay`, `journalctl -u bay`), or it runs in user mode: `BAY_SOCKET` or `--user` |
| `permission denied on /run/bay/control.sock`                    | the user is not in `bay-control`, or the SSH session predates it: reconnect (`ssh -O exit HOST`)                 |
| `apps is off on this Bay`                                       | `bay set apps true`, on Linux                                                                                    |
| `bay: command not found` over SSH, fine interactively           | `bay` is not on the non-interactive PATH: the installer writes `/usr/local/bin/bay`; reinstall                   |
| `Unknown command` or `Unknown flag` from a deploy               | the host's Bay is older than the CLI: [upgrade it](/bay/docs/guides-installation#upgrading-bay)                  |
| `... is busy (deploy): try again once it is done`               | another operation on that app is running: wait for it                                                           |
| deploy fails with `not ready within 60s`                        | the release never answered its health check; `bay apps logs` shows why, and the previous one serves               |
| `cannot run N replicas: Bay manages its SQLite database`        | move the app to Postgres before scaling it                                                                       |
| `... needs N MiB, and this machine has M MiB available`         | fewer replicas, a lower `--memory`, or free memory                                                               |
| "too many redirects" behind Cloudflare                          | SSL mode is Flexible: set Full (strict)                                                                          |
| restart count climbing in `bay apps status`                     | the app crashes after boot: `bay apps logs`; raise `--memory` if it is killed for memory                         |
