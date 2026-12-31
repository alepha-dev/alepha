# Security model

What can reach a Bay machine, who may drive it, and how one hosted app is kept
from another and from the machine. Read it before granting deploy rights or
linking a machine to Lore.

```mermaid
flowchart LR
  internet((Internet)) -->|":80 / :443, caddy mode"| caddy["Caddy"]
  cf((Cloudflare)) -.->|"tunnel, cloudflare mode"| cfd["cloudflared replicas"]
  caddy --> proxy["Bay proxy (127.0.0.1:8080)"]
  cfd --> proxy
  proxy -->|"127.0.0.1:port"| app1["app container (own uid)"]
  proxy -->|"127.0.0.1:port"| app2["app container (own uid)"]
  dev["Developer / CI"] -->|SSH| shell["shell on the machine"]
  shell -->|"unix socket, 0660 root:bay-control"| control["control socket"]
  control --> docker["Docker socket (root only)"]
  bay["Bay"] -.->|"outbound wss, optional"| lore["Lore"]
```

## Surfaces

| Surface               | Exposed to          | Notes                                                                                                          |
| --------------------- | ------------------- | -------------------------------------------------------------------------------------------------------------- |
| ports 80 and 443      | the internet        | only with the `caddy` ingress: a managed Caddy in front of Bay's proxy                                         |
| Bay's proxy           | loopback            | `127.0.0.1:8080` by default (`apps:proxy:bind`, `apps:proxy:port`)                                             |
| `x-lore.tcp` ports    | the internet        | a raw listener per port a stack declares, on every interface: no `Host` routing, nothing from the proxy        |
| app ports             | loopback only       | bound to `127.0.0.1`, never to every interface                                                                 |
| control socket        | root, `bay-control` | a unix socket; no TCP port, no token                                                                           |
| SSH                   | whoever you allow   | the only remote way to drive Bay by hand                                                                       |
| Lore link             | nothing inbound     | the machine dials out; a closed list of commands                                                               |

With the `cloudflare` ingress nothing listens on 80 or 443: the tunnel is
dialled out (see [Cloudflare front door](/bay/docs/guides-cloudflare-front-door)).
With `none`, apps answer on the proxy's address only.

Apps bind to loopback deliberately. Docker publishes on every interface by
default, and its iptables rules run before the host firewall's, so a default
binding would put each app on the internet past UFW, beside the proxy rather
than behind it.

The proxy decides what an app learns about a request. It overwrites
`X-Forwarded-Host`, `X-Forwarded-Proto`, `X-Forwarded-For` and `X-Request-Id`,
and drops the headers an edge network sets about the client
(`cf-connecting-ip`, `true-client-ip`, every `cf-ip*` and `cf-region*` header,
`x-vercel-ip-*`, `cloudfront-viewer-*`) unless they come from a peer it
trusts: the tunnel replicas with the `cloudflare` ingress, loopback with
`caddy`. Alepha reads the client IP and location from those headers, so on a
port the internet reaches they would be whatever the visitor chose.

They are stripped in every mode. With `none` Bay trusts nobody and drops
them. With `cloudflare` they come from Cloudflare, which overwrites whatever
the visitor sent. With `caddy` the generated Caddyfile removes every edge
header from each request before proxying it, and sets `cf-connecting-ip` to
the address Caddy saw, so `X-Forwarded-For` names the real client and the app
never sees a location the visitor chose.

## The control socket is root

The control socket deploys code and stacks, stops Bay and upgrades it. It is
root-equivalent, so it gets root's kind of protection: a **unix socket whose
file mode is the authorization**, enforced by the kernel.

| Bay                    | Socket                             | Mode                                                               |
| ---------------------- | ---------------------------------- | ------------------------------------------------------------------ |
| as root (system)       | `/run/bay/control.sock`            | `0660`, owned by root and `bay-control`; `0600` without that group |
| as a user              | `~/.local/share/bay/control.sock`  | `0600`                                                             |

A loopback TCP port with a shared secret would be weaker in every way: any
process on the machine can reach the port, the secret ends up in shell
histories and environment variables, and one bind-address typo publishes it.

So treat **membership of `bay-control` as root on the machine**: grant it to
the people and CI keys that deploy, and nobody else
([Grant a user the right to deploy](/bay/docs/guides-installation#grant-a-user-the-right-to-deploy)).
Revoking it is `gpasswd -d USER bay-control`.

`config.json` and `state.json` are written at mode `0600`: on a system install
only root reads the machine's Lore bearer and its S3 keys.

## The Docker socket

Bay drives Docker over its unix socket only. A `tcp://` `DOCKER_HOST` is
refused: the Docker API is root-equivalent too, and Bay never reaches it over a
network or exposes it.

## What a deploy can carry

An artifact is untrusted input until it is unpacked. Bay refuses an archive
entry that is an absolute path or climbs out with `..`, and an entry that is a
symlink, a hard link or a device; it ignores the archive's mode bits (files
`0644`, directories `0755`, so no setuid survives) and caps every entry at
512 MB. A refused artifact changes nothing on the machine. Artifacts are not
signed: Bay checks their shape, and on a Lore deploy their SHA-256, not who
built them.

An instance's `.env` is written at mode `0600`. The keys Bay owns
(`APP_SECRET`, `DATABASE_URL`, the `S3_*` keys, `NODE_ENV`, `SERVER_PORT`,
...) cannot be set by `bay apps env --set`, and a secret set from Lore never
overwrites them.

A stack's compose file is checked before it runs: no `privileged`, on the
service or on one of its `post_start` and `pre_stop` hooks, no `devices` and no
GPU, no `cap_add`, `security_opt`, `sysctls` or `runtime`, no network, PID or IPC namespace of the
host, of another container or of another stack, no Docker socket, mounted or
asked for with `use_api_socket`, no `provider`, which Compose runs on the host,
and no bind mount outside the bundle's own directory. A bind mount of the
bundle is writable, so none may sit inside another: a container could swap the
inner one for a link to the host. Networks are plain `bridge` ones, and logs
stay with Docker (`json-file` or `local`). A service key Bay does
not know is refused too. See
[The compose file](/bay/docs/guides-stacks#the-compose-file).

## Isolating apps

Every archive app runs in its own container, locked down by default:

- **its own uid** (from 61000) when Bay runs as root, which owns its data
  directory, so one compromised app cannot read another's files or database
  on disk; a Bay running as a user runs its apps as that user;
- **no Linux capabilities**, and `no-new-privileges`, so a setuid binary gains
  nothing;
- a **read-only root filesystem**, with a 64 MB `noexec` `/tmp`;
- a **512 MB memory ceiling** and **256 processes**, so a leak or a fork bomb
  kills the app and not the machine, and at most half the machine's cores.

That isolation stops at the disk. Every app moved to the storage bucket holds
the same `apps:storage` key, with only its prefix differing, so one app can
read another's uploads. Standalone apps share Docker's default bridge network,
so one can reach another's port without going through the proxy.

`bay apps harden <name/env> --relax writable-rootfs` (or `capabilities`)
relaxes one of these for one app when it truly needs it, and `--enforce` puts
it back; `--memory` and `--pids` change the ceilings. `bay apps status` shows
what is relaxed. See
[Isolation and memory](/bay/docs/guides-operating#isolation-and-memory).

An image app runs as its image defines, including its user, with Docker's
default capabilities and a writable root filesystem; of the list above it gets
`no-new-privileges` and the ceilings.

Runtime images are pinned by digest. `bay runtimes pull` moves them to the
newest digest of their tag, and a Bay upgrade ships new pins.

## Keys for object storage

Backups and app uploads use **two different S3 credentials**
(`apps:backup:*` and `apps:storage:*`). Every app moved to the storage bucket
is handed the storage key; if it were also the backups key, any compromised
app could delete every backup. Bay refuses the configuration when the two
access keys are the same, or when both point at the same bucket under
overlapping prefixes. See [Backups](/bay/docs/guides-backups#where-backups-go).

The keys sit in clear in `config.json`, at mode `0600`, and the storage key in
each migrated app's `.env` too. A key set in Lore is held there sealed, and
reaches the machine in its configuration.

**The backups hold the apps' signing keys.** Each backup carries the
instance's `APP_SECRET` beside its databases. So a key that can read the
backups can read every instance's signing key, not only delete its backups:
whoever holds it can sign sessions for those apps. Keep the backups key to
the backups, and the backups in a bucket or prefix the storage key cannot
reach.

## The signing key

An app's `APP_SECRET` signs its sessions and links and seals its MFA secrets.
It lives in three places:

- **the machine**, in the instance's `.env` at mode `0600`;
- **the backups**, in every backup of the instance (see above);
- **Lore**, for a machine linked to it: Bay sends Lore the key each instance
  runs on after a deploy, so a rebuilt machine gets it back.

The key follows its app from one machine to another through Lore. So a
machine an app has left, and that machine's backups, still hold the key the
app runs on now, and whoever controls them can sign sessions for it. After
moving an app off a machine you do not control, change its key on the Bay it
runs on now with
[`bay apps secret replace`](/bay/docs/guides-operating#replacing-the-signing-key):
every session is signed out, and what the old key sealed (MFA enrolled under
it) is lost.

## The Lore link

A linked machine keeps an outbound WebSocket to Lore, and nothing listens for
it. Its bearer sits in `config.json` and authenticates the machine; what Lore
can ask is a closed list of commands, none of which takes a path, a command or
an argument list, and each refused while its module (`apps`, `runners`) is
off. Exec is never one. An `upgrade` names a version only, and never a lower
one; Lore sends it by itself unless
[`upgrade:auto`](/bay/docs/guides-installation#upgrading-bay) is `false`. The jobs are where Lore's text runs: a CI job's steps, and the `setup` of
a repository Lore hosts, are shell scripts Bay runs as the jobs user. See
[What Lore can make the machine do](/bay/docs/guides-lore-connector#what-lore-can-make-the-machine-do).

## Agent jobs

A machine that runs Lore's agent jobs trusts the prompts it runs and whoever
owns them: there is no sandbox. A job has its user's shell, network and
credentials on the machine.

- **Who a job runs as.** Bay running as root runs a job as its jobs user
  (`runners:user`, made by `sudo bay runners setup --user <name>`), never root
  and never Bay's own user. Bay running as a user runs a job as that user.
  Either way it is a guard against accidents, not a security boundary.
- **Docker.** A job cannot use it unless `runners:docker` is on, and then every
  job can, which makes each of them root on the machine: see
  [Docker in jobs](/bay/docs/guides-lore-connector#docker-in-jobs).
- **The agent account.** Bay puts the account's value in the agent's
  environment only, never on a command line or in a file, and replaces it
  with `[redacted]` in the log, the reply and every message it sends Lore
  about the job. A credential in the jobs user's Claude Code or Copilot
  settings that would be used instead of the account fails the job.
- **Git.** A project connected to GitHub or GitLab, or whose repository Lore
  hosts, gives each job a short-lived token for its one repository. Any other
  repository is reached with the jobs user's own git credentials, so give that
  user keys and helpers for the repositories its jobs need, and nothing more.
- **Lore.** A job reaches Lore with a key held to its project. Never sign the
  jobs user's `lore` CLI in: `bay doctor` warns when it is.

See [Jobs](/bay/docs/guides-lore-connector#jobs).

## A checklist for a new machine

- Only ports 22, 80 and 443 open in the firewall (22 alone with the
  `cloudflare` ingress), plus each `x-lore.tcp` port a stack declares.
- SSH by key only; `bay-control` holds the deploying users and nobody else.
- An ingress in front: `caddy` with an ACME email, or `cloudflare`.
- Two S3 credentials, the backups one scoped to the backups.
- `sudo bay doctor` passing.
