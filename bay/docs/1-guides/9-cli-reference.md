# CLI reference

Every `bay` command, grouped by what it acts on, with its flags and defaults.
`bay` with no arguments prints the same list from the binary itself, which is
the final word for the version you run.

Every command below is a thin client of the control API, except `serve`,
`doctor`, `version`, `connector` and `stack exec`. A client runs on the host, as
root or a member of `bay-control`, and finds the socket from `--control-socket
PATH`, else `BAY_SOCKET`, else at `./bay-data/control.sock`, else at the
installer's `/run/bay/control.sock`. Each default counts only when it is a
socket, so a host installed with the guide's unit needs no flag.

An app instance is written `name/env`, a stack environment `stack/env`. A
stack's service is the instance `stack.service/env`, as in
`bay logs crm.web/production`.

## Server

| Command     | Flags                                                                                                       |
| ----------- | ----------------------------------------------------------------------------------------------------------- |
| `bay serve` | `--root ./bay-data` data directory                                                                          |
|             | `--addr :8080` HTTP listener, `--tls-addr :8443` HTTPS listener                                             |
|             | `--base-domain HOST` domain apps without their own are served under                                         |
|             | `--tls`, `--acme-email MAIL`, `--acme-ca URL`, `--acme-ca-root FILE.pem` (a private CA)                     |
|             | `--acme-http-port N`, `--acme-tls-port N` challenge ports, default 80 and 443                               |
|             | `--control-socket PATH`, `--control-group bay-control`                                                      |
|             | `--backup-interval 24h` (`0` disables), `--keep-releases 2` (minimum 2; per app, and stack revisions too)   |
| `bay agent` | `--root DIR` data directory, default `~/.local/state/bay` for a plain user (the installer's is `~/.local/share/bay/data`). Bay as a normal user: it reports CPU, memory and disk to Lore, runs Lore's agent jobs as that user while the host allows jobs, and takes upgrades from Lore (it exits, and systemd's user instance or launchd starts the new binary). It refuses deploys and every other command. No listener, no Docker, no root. See [Bay as a user](/bay/docs/guides-lore-connector#bay-as-a-user) |
| `bay doctor [--root /opt/bay/data] [--control-socket PATH] [--probe-keys]` | can this host run Bay; exits 1 on a failed check, not on a `WARN`. On a live host it needs the socket (found as above), or ports 80 and 443 fail. Read-only on S3 unless `--probe-keys`, which writes probe objects to re-prove each app key. One `key <name/env>` line per app: whether the latest snapshot carries the `APP_SECRET` it runs on (`WARN` when it holds another), and whether Lore held the same key at the last deploy. With jobs configured, the jobs PATH and each tool it finds or misses on it. As a normal user, the root defaults to `bay agent`'s |
| `bay version`              | the binary's version (`dev` for a local build)                                               |

## Apps

| Command                                                     | Does                                                                     |
| ----------------------------------------------------------- | ------------------------------------------------------------------------ |
| `bay deploy (FILE\|-) [--name N] [--env E] [--domain D]... [--secrets-file F] [--runtime node\|bun]` | deploy an artifact; `-` reads stdin; `--runtime` picks the slice |
| `bay deploy --image REF@sha256:... --port N --name N [--health /path] [--env E] [--domain D]... [--secrets-file F]` | deploy a container image, by digest |
| `bay deploy <stack>/<env>/<service> (FILE\|-\|--image ...)`                 | deploy into a stack's app service                |
| `bay list`                                                  | every instance, as a JSON array                                          |
| `bay status [--json] [--backup-interval D]`                 | releases, process, traffic, backup freshness, warnings; exits 1 on a warning. `D` judges staleness against another schedule. Says where each app's `APP_SECRET` came from (`kept`, `snapshot`, `lore`, `minted`, `replaced`), and warns while one minted over restored data runs |
| `bay logs (<name/env>\|--name N [--env E]) [-n\|--lines 200] [--since 15m] [--grep RE] [--replica N\|all] [--json]` | the container's log, at most 2000 lines; `--since` and `--grep` filter those on the client; every replica's lines, prefixed `[#N]`, unless `--replica` names one |
| `bay apps scale <name/env> <replicas>`                      | run 1 to 32 replicas, live; `bay apps deploy --replicas N` sets it at deploy |
| `bay stop <name/env>`                                       | out of service until `start` or a deploy; survives reboots               |
| `bay start <name/env>`                                      | back into service                                                        |
| `bay remove <name/env> [--purge]`                           | unregister; data kept unless `--purge`                                   |
| `bay env set <name/env> (-\|FILE)`                          | merge `KEY=VALUE` lines; a changed value restarts the app               |
| `bay env list <name/env>`                                   | variable names only                                                      |
| `bay secret replace <name/env> APP_SECRET - [--yes]`        | set the app's `APP_SECRET` from stdin, confirmed: signs every session out, restarts a running app |
| `bay harden <name/env> --relax writable-rootfs[,capabilities]` | lift isolation defaults for this app; replaces the previous set       |
| `bay harden <name/env> --memory 1g\|default`                | memory ceiling, 64m to 64g (default 512m)                                |
| `bay harden <name/env> --clear`                             | remove every relaxation; the memory, pids and mounts stay                |
| `bay harden <name/env> --pids 1024\|default`                | process/thread ceiling for this app                                      |
| `bay harden <name/env> --mount /path[:rw][,...]\|none`      | hand host paths to this app at the same path, read-only unless `:rw`; system trees, the container engine's and Bay's own root are refused, and so is any folder that contains one (symlinks resolved), and any path below a folder that is not root's or that others may write to, since Docker binds the path again on every restart |

See [Deploying](/bay/docs/guides-deploying) and [Operating](/bay/docs/guides-operating).

## Runtimes and images

| Command                                   | Does                                                                |
| ----------------------------------------- | ------------------------------------------------------------------- |
| `bay runtimes`                            | pinned runtime images, and what each app runs                       |
| `bay runtimes update`                     | pull newer digests; restart the apps whose image moved             |
| `bay runtimes set <name/env> <image>`     | this app's own image, from its next start                           |
| `bay runtimes clear <name/env>`           | back to the image Bay picks                                         |
| `bay config registry-mirror (HOST\|--clear)` | pull Docker Hub images through a mirror                          |
| `bay jobs setup [--user NAME]` | make this host ready for agent jobs. As root: create the jobs user (`bay-agent` by default) when none is configured, list each missing tool (`git` and an agent CLI — `antigravity` (`agy`), `claude`, or `copilot` — required; `gh`, optional) with its install line, run `gh`'s sign-in as that user when it is installed and signed out, then print the doctor's tool list (with host sign-in status and Antigravity quota summary). As a normal user: only the missing tools and the tool list, and `--user` is refused. Installs nothing and leaves `agy acp --login` out of the interactive login loop; exits 1 while `git` or every ready agent CLI is missing (including when `antigravity` is the only CLI installed and is signed out), and a second run picks up where it stopped. See [Jobs](/bay/docs/guides-lore-connector#jobs) |
| `bay config jobs [--user NAME\|--clear] [--path PATH\|--path-reset] [--max-jobs N] [--max-read-jobs N] [--max-chat-jobs N] [--fetch-ttl DURATION] [--copilot-host HOST\|--copilot-host-reset]` | how Lore's jobs run. `--user`: the dedicated Unix user they run as, required and accepted only when Bay runs as root (a Bay running as a normal user runs them as itself). `--path`: their PATH, absolute directories only, followed by the agent CLIs' own directories; `--path-reset` goes back to the fixed list. How many at once (1 changing code by default, 8 other one-shot jobs, and 4 persistent chat sessions via `--max-chat-jobs`), and how long a fetch of a project's repository is good for (30 s by default). `--copilot-host`: the GitHub host Copilot jobs sign in to, a bare hostname such as `acme.ghe.com` (GitHub Enterprise Cloud with data residency), set as `COPILOT_GH_HOST` on Copilot jobs only; `--copilot-host-reset` goes back to github.com. `--clear` resets the file. As a normal user, the root defaults to `bay agent`'s. See [Jobs](/bay/docs/guides-lore-connector#jobs) |
| `bay jobs workspaces` | the job workspaces kept under the jobs user's `~/bay-jobs`: each workspace, the project's mirror, its read trees and the write worktrees kept with work not pushed |
| `bay jobs workspace rm <project>[/<name>]` | remove a workspace, or every one of a project; refused while a job runs in it |
| `bay secret (set NAME -\|list\|delete NAME)` | host-local secrets, values from stdin, names only reported to Lore |

## Backups and storage

| Command                                                                   | Does                                                       |
| ------------------------------------------------------------------------- | ---------------------------------------------------------- |
| `bay config s3:backups --endpoint URL --bucket B [--region R] [--keep 14] [--allow-shared-key]` | where backups go; keys from `BAY_S3_ACCESS_KEY`, `BAY_S3_SECRET_KEY`. Refused if an app already holds that key |
| `bay config s3:apps --endpoint URL --bucket B [--region R]`               | where apps store uploads, host-wide; keys from `BAY_STORAGE_ACCESS_KEY`, `BAY_STORAGE_SECRET_KEY` |
| `bay config s3:apps <name/env> --endpoint URL --bucket B [--allow-wide-key] [--moved]` | a key for this app only (same variables), stored once S3 proves it can reach only `apps/<name>-<env>/blobs/` |
| `bay config s3:apps <name/env> --check\|--clear`                          | re-run that proof / fall back to the host-wide key         |
| `bay config s3 --endpoint URL --bucket B [--region R] [--keep N]`         | both from one credential (warned about)                    |
| `bay backup <name/env>`                                                   | snapshot, verify, upload, now                              |
| `bay backups <name/env>`                                                  | stored snapshots                                           |
| `bay restore <name/env> [--key K]`                                        | restore the latest or a given snapshot; old DB set aside. Brings the snapshot's `APP_SECRET` back into an instance with none, or one that ran empty until now |
| `bay restore <name/env> [--key K] --with-key [--yes]`                     | the snapshot's databases and its `APP_SECRET` together, confirmed; refused with `--from` |
| `bay backup verify <name/env> [--key K \| --at TIME] \| --all`              | restore test: checksum and open every database; says whether the snapshot carries an `APP_SECRET` |
| `bay backup list <stack>/<env> [service]`                                 | a stack's service dumps                                    |
| `bay backup restore <stack>/<env> <service> <backup> [--from S/E] [--yes]` | restore a service dump                                    |
| `bay storage migrate <name/env>`                                          | copy local uploads into the apps bucket, then repoint      |

See [Backups](/bay/docs/guides-backups).

## Stacks

| Command                                                              | Does                                                     |
| -------------------------------------------------------------------- | -------------------------------------------------------- |
| `bay stack deploy <stack>/<env> (DIR\|compose.yml\|ARCHIVE\|-) [--dry-run]` | apply a bundle as a new revision (none: reapply)  |
| `bay stack rollback <stack>/<env> --to N`                            | reapply revision N with the digests it pinned; `--keep-releases` prunes older revisions |
| `bay stack list`                                                     | every stack environment                                  |
| `bay stack ps <stack>/<env>`                                         | services, kind, state, domains                           |
| `bay stack logs <stack>/<env> <service> [-n 200]`                    | a service's log                                          |
| `bay stack restart <stack>/<env> <service>`                          | app services blue/green, others in place                 |
| `bay stacks scale <stack>/<env> <service> <replicas>`                | an app service at 1 to 32 replicas, live; the next stack deploy applies the file's `x-lore.replicas` again |
| `bay stack volumes <stack>/<env>`                                    | named volumes, sizes, and which no backup covers         |
| `bay stack exec <stack>/<env> <service> <cmd...>`                    | `docker exec -it` in a service: needs a terminal and Docker access |
| `bay stack env set\|list\|unset <stack>/<env> ...`                   | stack variables; values from stdin or a file             |
| `bay stack route <stack>/<env> <service> <domain>`                   | serve a full domain from a service                       |
| `bay stack route list\|remove <stack>/<env> ...`                     | list or remove routes                                    |
| `bay stack registry add <stack>/<env> HOST --username U`             | private registry; password from stdin                    |
| `bay stack registry list\|remove <stack>/<env> ...`                  | list or remove registries                                |
| `bay stack stop\|start <stack>/<env>`                                | durably out of service, or back                          |
| `bay stack destroy <stack>/<env> [--purge [--yes]]`                  | remove containers, routes and revisions; `--purge` also deletes volumes, variables and registries |

See [Stacks](/bay/docs/guides-stacks).

## Lore connector

These edit a file beside `state.json` directly, so they run as root. The root
is `--root DIR`, else `BAY_ROOT`, else `./bay-data` when it holds a
`state.json`, else the installer's `/opt/bay/data` when it does; the socket is
found as above. When one of those two exists but your user cannot read it, the
command stops and says so rather than writing somewhere else: run it with
`sudo`, or name the root with `--root`. `bay config jobs` and `bay jobs` stop
the same way, unless your user already has a Bay of its own (`bay agent`'s
root), which they then use. `set` and `clear` tell the running `bay serve` to re-read the
file through the socket, and `show` asks it for the connection state.

| Command                              | Does                                                |
| ------------------------------------ | --------------------------------------------------- |
| `bay connector set <lore-url> <secret>` | enrol this machine as a host                    |
| `bay connector show`                 | Lore URL, host, connection state; never the secret |
| `bay connector clear`                | forget the Lore URL and secret                      |

See [Lore connector](/bay/docs/guides-lore-connector).

## Environment variables

| Variable                                          | Read by                          |
| ------------------------------------------------- | -------------------------------- |
| `BAY_SOCKET`                                      | client commands: control socket  |
| `BAY_ROOT`                                        | `bay connector`, `bay agent`: data directory |
| `BAY_S3_ACCESS_KEY`, `BAY_S3_SECRET_KEY`          | `bay config s3:backups`, `s3`    |
| `BAY_S3_ENDPOINT`, `BAY_S3_BUCKET`                | `bay config s3:backups`, when the flags are omitted |
| `BAY_STORAGE_ACCESS_KEY`, `BAY_STORAGE_SECRET_KEY` | `bay config s3:apps`            |
| `BAY_STORAGE_ENDPOINT`, `BAY_STORAGE_BUCKET`      | `bay config s3:apps`, when the flags are omitted |
| `DOCKER_HOST`                                     | `bay serve`, `bay doctor`: the Docker socket, `unix://` only; `tcp://` is refused |
