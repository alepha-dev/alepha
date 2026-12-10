# Alepha Bay

**Your own VPS, without the yak shaving.** One static Go binary and a data
directory: the reverse proxy, the deployer, the container supervisor and the
backup schedule for every app on a Linux machine you own.

An artifact goes in over SSH, an HTTPS URL comes out.

```bash
curl -sSL https://alepha.dev/bay/install.sh | sudo sh
```

On any Linux machine with systemd. The installer sets up Docker when it is
missing (Bay runs every app in a container), fetches the newest
[release](https://github.com/alepha-dev/alepha/releases) for the host's
architecture and verifies its checksum. `bay doctor` checks a host.

**→ [INSTALL.md](./INSTALL.md) is the guide.** Four steps to a running Bay, and
a fifth, granting a human or a CI job the right to deploy, that is the one
people miss.

## A deploy, step by step

`alepha build` already writes the artifact, and `alepha deploy` sends it:

```
$ alepha deploy
  ssh host bay deploy -    artifact on stdin
  unpack     manifest.json, checked as it is read
  provision  database, APP_SECRET, .env
  start      beside the running release
  health     GET /health, ready
  switch     traffic moved
  watch      2 minutes, rollback if it dies
  https://myapp.example.com
```

The old release keeps serving until the new one answers its health check. An
app that is just a Docker image deploys the same way. See
[Deploying apps](./docs/1-guides/3-deploying.md).

## What you get

|                   |                                                                                                 |
| ----------------- | ----------------------------------------------------------------------------------------------- |
| **Deploys**       | The `tar.zst` the framework already builds, or a Docker image. Blue/green, health-gated         |
| **Reverse proxy** | Routing by `Host`, static files first, `.br` and `.gz` served, the release's `_headers` applied |
| **TLS**           | Certificates from Let's Encrypt, renewed, HTTP redirected to HTTPS                              |
| **Supervision**   | One hardened container per app: read-only root, no capabilities, its own uid, a memory ceiling  |
| **Provisioning**  | A SQLite database, a stable `APP_SECRET` and a per-instance `.env` at `0600`                    |
| **Backups**       | Every database snapshotted on a schedule, verified, uploaded to S3, pruned, and restore-tested  |
| **Stacks**        | A Compose file of services (Postgres, Redis) beside your apps, routed and backed up             |
| **Agent jobs**    | Claude Code or GitHub Copilot CLI run to an exit, under a deadline, in a prepared workspace     |

`bay` with no arguments prints the full command list. Everything is inspected
over SSH, with no monitoring stack to run:

```bash
bay status                       # instances, memory, restarts, backup freshness
bay logs myapp/production --since 15m --grep ECONN
bay backup verify --all          # the restore test
```

## Three things to know first

- **No inbound control port, no bearer token.** The control API deploys code,
  so it is root-equivalent. It listens on a unix socket whose authorization is
  the file mode, enforced by the kernel. Remote access is SSH and nothing else.
- **Backups cover the databases and nothing else**, and every backup response
  says so. Uploads are made durable by putting them in a bucket, and secrets
  come from the deploy.
- **One host.** Bay is not a cluster scheduler: it hosts what fits on one
  machine, and two hosts are two Bays.

The whole model is in [Security](./docs/1-guides/8-security.md).

## With Lore, and without

Bay works alone. Enrolled in [Lore](../lore/), a host dials out over a
WebSocket and Lore's console shows its apps, releases, backups and
certificates, and can act on it within a fixed list of verbs: none takes a
path, a shell command or an argument list. Nothing on the machine listens for
Lore. See [Connecting to Lore](./docs/1-guides/7-lore-connector.md).

## Documentation

Published at [alepha.dev/bay](https://alepha.dev/bay), from [docs/](./docs/):

| Guides                                                               |                                                           |
| -------------------------------------------------------------------- | --------------------------------------------------------- |
| [Introduction](./docs/1-guides/1-introduction.md)                    | [Stacks](./docs/1-guides/6-stacks.md)                     |
| [Installation](./docs/1-guides/2-installation.md)                    | [Connecting to Lore](./docs/1-guides/7-lore-connector.md) |
| [Deploying apps](./docs/1-guides/3-deploying.md)                     | [Security model](./docs/1-guides/8-security.md)           |
| [Operating](./docs/1-guides/4-operating.md)                          | [CLI reference](./docs/1-guides/9-cli-reference.md)       |
| [Backups](./docs/1-guides/5-backups.md)                              | [A Mac as an agent host](./docs/1-guides/10-mac-host.md)  |
| [Cloudflare front door](./docs/1-guides/11-cloudflare-front-door.md) |                                                           |

Tutorials: [a first app on a VPS](./docs/2-tutorials/1-first-app-on-a-vps.md),
[deploying through Lore](./docs/2-tutorials/2-deploy-through-lore.md),
[a throwaway server](./docs/2-tutorials/3-a-throwaway-server.md).

## Working on Bay

[CONTRIBUTING.md](./CONTRIBUTING.md) covers the checks, testing ACME without a
domain and the layout of the code. [DESIGN.md](./DESIGN.md) holds the reasons
behind the control socket, the backups, the artifact format and what Bay
observes.

MIT licensed.
