# Introduction

Bay is a self-hosted application server for Alepha apps: one npm package,
`@alepha/bay`, run by the Bun it pins, that is the reverse proxy, the deployer,
the container supervisor and the backup schedule for every app on a machine you
own. It also reports the machine to Lore and runs Lore's agent jobs.

Where Cloudflare gives you someone else's serverless platform, Bay runs your
apps as ordinary long-lived processes, each in its own container, with HTTPS
and health-gated rollback handled for you, and scheduled backups once you point
it at a bucket. An artifact goes in over SSH, an HTTPS URL comes out.

```mermaid
flowchart LR
  Dev[alepha deploy] -->|ssh + artifact| Bay
  Bay -.->|WebSocket, dialled out| Lore[Lore console]
  Browser -->|HTTPS| Ingress[Caddy or Cloudflare Tunnel]
  Ingress --> Bay
  Bay --> AppA[app container]
  Bay --> AppB[app container]
  Bay --> Stack[compose stack]
  Bay -->|snapshots| S3[(S3 bucket)]
```

## When to use it

- You want a long-lived runtime: background work between requests, in-process
  caches, a local SQLite file.
- You would rather pay for one VPS than per request.
- The data has to stay on hardware you control.
- You run a few apps and their services (Postgres, Redis, an MQTT broker) and
  want one tool to deploy, route, back up and watch all of them.
- You want a machine, a Linux server or a Mac, to run Lore's agent jobs.

Bay is not a cluster scheduler. It runs on one host and hosts what fits there;
two hosts are two Bays.

## Three modules

A Bay runs any of three modules, each one switch in its configuration:

| Module    | What it does                                                                                     | Runs on        |
| --------- | ------------------------------------------------------------------------------------------------ | -------------- |
| `metrics` | reports CPU, memory, disk and load to Lore, and watches systemd units. On by default             | Linux, macOS   |
| `apps`    | deploys, the reverse proxy, HTTPS, container supervision, backups and Compose stacks             | Linux          |
| `runners` | runs Lore's agent jobs (Claude Code, GitHub Copilot CLI, Antigravity, Codex) as a dedicated user | Linux, macOS   |

## What the apps module does

| Concern            | What Bay does                                                                                         |
| ------------------ | ----------------------------------------------------------------------------------------------------- |
| **Artifact**       | the `tar.zst` that `alepha build` already produces, or a container image by digest                   |
| **Deployment**     | unpack under guard, provision, start beside the running release, switch once healthy, roll back if it dies |
| **Supervision**    | one hardened Docker container per app replica, in the runtime image its manifest names               |
| **Reverse proxy**  | routing by `Host`, static files first, then the app; `.br` and `.gz` served when present             |
| **Static headers** | the release's `_headers` file applied to every static file, the way Cloudflare does                   |
| **Ingress**        | a managed Caddy with Let's Encrypt certificates, a Cloudflare Tunnel, or nothing in front             |
| **Provisioning**   | a SQLite database, a stable `APP_SECRET` and a per-instance `.env`, written at `0600`                 |
| **Backups**        | a scheduled, verified, compressed snapshot of each database, uploaded to S3 or a folder, and pruned   |
| **Stacks**         | a Compose file of services beside your apps, routed over HTTP, TCP or TLS, and backed up              |
| **Control**        | an HTTP API on a unix socket, reached over SSH only. No open port, no token                           |

Apart from `bay start --foreground`, which is the daemon, and a few host-side
commands (`install`, `doctor`, `get`, `set`, `del`), every `bay` command is a
thin client of that control API, so a command means the same from a terminal
and from `alepha deploy`. Lore's commands run inside the daemon, on the same
functions.

## How the pieces fit

- **The framework** builds the artifact and drives Bay over SSH: the `bay()`
  target of `alepha deploy` and `alepha infra`. Its side is documented in
  [Bay Deployment](/docs/guides-deployment-bay), and services next to an app
  in [Postgres and Redis on a Bay Stack](/docs/guides-deployment-bay-stack).
- **Bay** runs on the host. These pages document installing and operating it.
- **Lore** can hold a link to the host, to deploy and scale from its console,
  to push the machine's configuration, to run agent jobs and to show what the
  machine runs. See [Connecting to Lore](/bay/docs/guides-lore-connector).

## Where to go next

1. [Installation](/bay/docs/guides-installation): put Bay on a host, configure
   its modules, grant a user the right to deploy, upgrade it.
2. [Deploying apps](/bay/docs/guides-deploying): what a deploy does, domains,
   HTTPS, static files and rollback.
3. [Operating](/bay/docs/guides-operating): status, logs, environment
   variables, stopping, runtimes and troubleshooting.
4. [Backups](/bay/docs/guides-backups): what is backed up, where, and how to
   restore.
5. [Stacks](/bay/docs/guides-stacks): Compose services next to your apps.
6. [Connecting to Lore](/bay/docs/guides-lore-connector): the link, and agent
   jobs.
7. [Security model](/bay/docs/guides-security): why there is no admin port,
   and how apps are isolated.
8. [CLI reference](/bay/docs/guides-cli-reference): every command on one page.
