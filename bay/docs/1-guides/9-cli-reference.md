# CLI reference

Every `bay` command, grouped by what it acts on, with its flags. `bay` with no
arguments prints the same list from the version you run, and `bay <command>
--help` a command's own flags: they are the final word.

Commands that act on apps, stacks, runtimes and workspaces are thin clients of
the running Bay's control socket. A client finds it in `BAY_SOCKET`, else in
its own mode's place: `/run/bay/control.sock` as root,
`~/.local/share/bay/control.sock` as a user who runs a Bay of their own.
A user with no Bay of their own (a member of `bay-control`) reaches the system
socket, so a deploy user needs no flag.

`--user` on any command names the user-mode Bay, even as root. `--json` prints
the answer as JSON where the command has one.

An app instance is written `<name>/<env>`, a stack environment
`<stack>/<env>`.

## Bay itself

| Command                                                 | Does                                                                                                         |
| ------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| `bay version [--json]`                                  | Bay's version, the Bun it runs on, and the platform                                                          |
| `bay doctor [--json] [--user]`                          | check the machine: Bun, platform, service, config, daemon and every module; exits 1 when a check fails      |
| `bay docs [<page>[#<section>]] [--grep <text>]`         | print these guides for the installed version, offline: the index, a page, one section, or every line containing the text (200 at most); an unknown page prints the closest and exits 1 |
| `bay start [--foreground] [--user]`                     | start the service; `--foreground` runs the daemon in this process until stopped (what the service runs)     |
| `bay stop [--user]`                                     | stop the service, or a Bay started with `--foreground`                                                       |
| `bay restart [--user]`                                  | restart the service                                                                                          |
| `bay install [--version x.y.z] [--skip-service] [--user]` | install a version from npm, provenance checked, with its Bun, the launcher and the service; on a running Bay, upgrade it instead |
| `bay upgrade <x.y.z> [--user]`                          | ask the running Bay to upgrade to that exact version; never to an older one                                  |

See [Installation](/bay/docs/guides-installation), and
[Upgrading Bay](/bay/docs/guides-installation#upgrading-bay).

`bay docs` reads the pages the package installed, the ones you are reading, so
they always match the Bay that runs, with no network. A page is named by its
file, `bay docs lore-connector`, or by its address on alepha.dev,
`guides-lore-connector`; a section by its heading,
`bay docs lore-connector#agents`. The output is plain markdown, for a person or
an agent on the machine.

## Configuration

| Command                                    | Does                                                                                           |
| ------------------------------------------ | ---------------------------------------------------------------------------------------------- |
| `bay get [<key>] [--reveal] [--json] [--user]` | the effective config, or one key by colon path (`apps:proxy:port`); secrets masked unless `--reveal` |
| `bay set <key> [<value>] [--pin] [--user]` | set a key, validated against the whole config; `-` reads the value from stdin; `--pin` pins the derived signing key into `apps:backup:signingKey`; a module name alone (`apps`) is its `enabled` switch; a running Bay reloads |
| `bay del <key> [--user]`                   | remove a key, back to its default; a running Bay reloads                                       |

The keys are listed in [Configuration](/bay/docs/guides-installation#configuration).

## Apps

Linux, with `apps:enabled`.

| Command                                                                                     | Does                                                                                          |
| ------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| `bay apps list [--json]`                                                                    | the apps this machine runs                                                                    |
| `bay apps status <name/env> [--json]`                                                       | one app: state, release, runtime, domains, port, replicas, limits, relaxations, last request |
| `bay apps deploy (<artifact>\|-) [--name N] [--env production] [--domain D]... [--runtime node\|bun\|static] [--secrets-file F] [--backup-policy JSON] [--replicas N] [--json]` | deploy an `alepha pack` artifact; `-` reads it from stdin |
| `bay apps deploy --image REF@sha256:... --name N [--port P] [--health /path] [--volume /path\|name:/path]... [--env E] [--domain D]... [--secrets-file F] [--replicas N]` | deploy a container image, by digest only |
| `bay apps start <name/env>`                                                                 | start a stopped app                                                                           |
| `bay apps stop <name/env>`                                                                  | stop an app, durably: it stays down across a reboot                                           |
| `bay apps restart <name/env>`                                                               | restart an app on its release, with no gap                                                    |
| `bay apps remove <name/env>`                                                                | stop serving an app and forget it; its data, `.env` and releases stay                        |
| `bay apps logs <name/env> [--lines 200] [--replica N\|all]`                                 | the tail of its output (1 to 5000 lines), every replica's prefixed `[#N]`                     |
| `bay apps scale <name/env> <replicas>`                                                      | run 1 to 32 replicas, live                                                                    |
| `bay apps env <name/env> [-] [--set KEY=VALUE]... [--unset KEY]... [--names] [--json]`      | list its variables, or change them (`-` reads `KEY=VALUE` lines from stdin; a change restarts it) |
| `bay apps secret replace <name/env> [--value-file F]`                                       | a new `APP_SECRET`, minted or read from a file: every session and signed link stops working  |
| `bay apps harden <name/env> [--memory 768m\|default] [--pids N\|default] [--relax writable-rootfs\|capabilities]... [--enforce ...]...` | memory and pids ceilings, relax or enforce its hardening (restarts it) |
| `bay apps backup <name/env> [--now [--tag T]] [--list] [--plan] [--verify] [--policy JSON\|-\|clear] [--json]` | its backups: state and policy; take one, list them, show what retention keeps, restore-test the newest, set the operator policy |
| `bay apps restore <name/env> [--at ISO] [--key K] [--dry-run] [--with-key] [--reason R] [--dismiss] [--json]` | put a backup back; `--dry-run` checks it and changes nothing; `--dismiss` keeps the database a pending restore waits on |
| `bay apps storage migrate <name/env> [--dry-run]`                                           | move its uploads from `storage/` to the `apps:storage` bucket, then switch it over           |
| `bay runtimes list [--json]`                                                                | the runtime images apps run on, and the digest each is pinned to                              |
| `bay runtimes pull`                                                                         | resolve each runtime tag to its newest digest; apps take it at their next restart             |

See [Deploying apps](/bay/docs/guides-deploying), [Operating](/bay/docs/guides-operating)
and [Backups](/bay/docs/guides-backups).

## Stacks

Linux, with `apps:enabled`.

| Command                                                                       | Does                                                                            |
| ----------------------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| `bay stacks list [--json]`                                                    | the stack environments this machine runs, their services and TCP ports          |
| `bay stacks deploy <stack/env> [<folder or archive>] [--dry-run] [--json]`    | deploy a revision: a folder holding a compose file, or its `.tar.gz`/`.tar.zst` |
| `bay stacks rollback <stack/env> [--revision N]`                              | run an earlier revision again (the one before by default), on its recorded digests |
| `bay stacks start <stack/env>`, `bay stacks stop <stack/env>`                 | start a stopped stack; stop every service, durably                              |
| `bay stacks destroy <stack/env> [--purge]`                                    | take it down and forget it; volumes and variables stay unless `--purge`         |
| `bay stacks logs <stack/env> [<service>] [--lines N]`                         | the last lines of its services, or of one                                       |
| `bay stacks scale <stack/env> <service> <replicas>`                           | an app service at 1 to 32 replicas, live, until the file declares `x-lore.replicas` |
| `bay stacks env <stack/env> [-] [--set KEY=VALUE]... [--unset KEY]...`        | set its variables (`-` reads `KEY=VALUE` lines from stdin), or list their names |
| `bay stacks route <stack/env> [--route service=domain]... [--base-domain D]`  | its full-domain routes (replacing them all) and base domain; deploy again to apply |
| `bay stacks backup <stack/env> <service> [--tag T] [--verify] [--policy JSON\|-\|clear] [--json]` | back up one service now by its `x-lore.backup`, restore-test the newest dump in a throwaway `--network none` container (`--verify`), or set/clear its operator backup policy |
| `bay stacks backups <stack/env> <service> [--plan] [--json]`                  | one service's policy line, last restore test result, and backups newest first, or `--plan` to explain retention |
| `bay stacks restore <stack/env> <service> [--backup K]`                       | put a service's backup back (the newest by default)                             |

See [Stacks](/bay/docs/guides-stacks).

## Host backups

Encrypted backups of Bay's `config.json`, `state.json`, apps' `.env`, stack
directories and `ingress/`.

| Command                                                                                 | Does                                                                                                         |
| --------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| `bay host backup [--now] [--json] [--user]`                                             | show host backup status (recipient, schedule, last backup), or take an encrypted host backup now (`--now`)   |
| `bay host backups [--json] [--user]`                                                    | list encrypted host backups in the target, newest first                                                      |
| `bay host restore [--identity F] [--file PATH\|-] [--key K] [--force] [--json] [--user]` | restore host config/secrets locally (Bay must be stopped); accepts `.tar.age` with `--identity` or pre-decrypted `.tar` via `--file` / stdin `-`; resets missing-release apps in `state.json` |

See [Host backups](/bay/docs/guides-backups#host-backups).

## Runners

| Command                                            | Does                                                                                                        |
| -------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| `bay runners setup [--user NAME] [--json]`         | record the jobs user (`--user`, as root only; created if missing) and the PATH of this shell, then list the user's tools and their sign-in state; installs nothing |
| `bay runners workspaces [--json]`                  | the jobs' workspaces, mirrors and read trees                                                                |
| `bay runners workspace rm <project>[/<name>]`      | remove a workspace, or every workspace of a project                                                         |

Jobs are turned on with `bay set runners true`. See
[Jobs](/bay/docs/guides-lore-connector#jobs).

## Lore link

There is no separate connector command: the link is two configuration keys.

```bash
sudo bay set lore:url https://lore.example.com
echo "$TOKEN" | sudo bay set lore:token -
```

See [Connecting to Lore](/bay/docs/guides-lore-connector).

## Environment variables

| Variable                                         | Read by                                                                  |
| ------------------------------------------------ | ------------------------------------------------------------------------ |
| `BAY_SOCKET`                                     | client commands: the control socket                                      |
| `BAY_PREFIX`, `BAY_SHIM`                         | `bay install`, upgrades: the install root and the launcher               |
| `BAY_REGISTRY`                                   | `bay install`, upgrades: the npm registry, when `lore:registry` is unset |
| `BAY_BUN_RELEASES`                               | `bay install`, upgrades: a mirror of Bun's GitHub releases               |
| `HTTPS_PROXY`                                    | every download, through Bun                                              |
| `LORE_URL`, `LORE_TOKEN`                         | `bay install`: written to `lore:url` and `lore:token`                    |
| `BAY_INGRESS`, `BAY_ACME_EMAIL`, `BAY_ACME_CA`   | `bay install`: the ingress, see [Ingress](/bay/docs/guides-installation#ingress) |
| `DOCKER_HOST`                                    | the apps module: the Docker socket, `unix://` only                       |
| `LOG_LEVEL`, `LOG_FORMAT`                        | every command: the log level and format                                  |
