# Bay Deployment

[Bay](https://alepha.dev/bay) is a self-hosted application server for Alepha apps. Where
Cloudflare gives you someone else's serverless infra, Bay runs your apps as ordinary long-lived
processes on a machine you own, with TLS, rollback and process isolation handled for you.

This page covers the framework's side: the `bay()` adapter used by `alepha deploy` and `alepha infra`, which deploys an app
to a host that already runs Bay. Bay itself (installing it, running it, upgrading it, its own CLI) is
documented in [its documentation](https://alepha.dev/bay). The short version of installing
it, on the host:

```bash
curl -sSL https://alepha.dev/bay/install.sh | sudo sh
```

Use Bay when you want a long-lived runtime (background work between requests, in-process caches, a
local SQLite file), when you would rather pay for one VPS than per-request, or when the data has to
stay on hardware you control.

## Build

```bash
alepha build --runtime=node   # or --runtime=bun, with bay({ runtime: "bun" })
```

Bay reads the build manifest, so it needs no Wrangler configuration. The adapter builds a Node slice by default, a Bun slice when the environment sets `runtime: "bun"`, or preserves `runtime: ["static"]` for a site. `alepha deploy` builds this artifact during the full lifecycle. A workerd-only artifact cannot run on Bay and is refused before upload.

`alepha infra deploy` authenticates and deploys a prebuilt Node, Bun or static artifact, whichever the environment ships. It skips the separate local provision/build/migrate/secrets steps, while Bay's host still provisions from the uploaded manifest and Alepha still applies migrations on startup. See [Static Deployment](/docs/guides-deployment-static) for sites without a server process.

## Configuration

```typescript
infra({
  environments: {
    production: bay({
      host: "deploy@bay.example.com",
      domain: "myapp.com",
    }),
  },
});
```

`host` is the SSH destination of the machine, and it is **required** - unlike Cloudflare there is no
global endpoint to fall back on, because a Bay is a machine someone owns. Set it in the config or
export `BAY_HOST`.

`domain` is optional. Without it Bay composes `<name>[-<env>].<baseDomain>` itself. It also takes a
comma-separated list (`"myapp.com,www.myapp.com"`), each host passed to Bay as its own `--domain`.

`runtime` is `"node"` (the default) or `"bun"`. With `"bun"`, the deploy builds and ships the `bun`
slice alone, and Bay runs it on its Bun image instead of Node. A static site ignores it: nothing is
spawned.

```typescript
bay({ host: "deploy@bay.example.com", runtime: "bun" });
```

It is handed to your own `ssh` binary verbatim, so it can be an alias from `~/.ssh/config`:

```txt
Host bay-prod
  HostName 203.0.113.10
  User deploy
  IdentityFile ~/.ssh/bay
  ProxyJump bastion.example.com
```

```typescript
bay({ host: "bay-prod" });
```

That is deliberate. There is no port, identity-file, jump-host or ssh-flags field here, because
`~/.ssh/config` already has all of them and having two places to configure one connection is worse
than having one. It also means `host` rejects a bare IPv6 literal (`2001:db8::1`) and an `ssh://` URI
outright - the pattern that keeps this value off a command line safely accepts a hostname, an IPv4
address, or `user@host`, but not a colon. Reach an IPv6-only host through a `~/.ssh/config` alias
instead, the same as any other connection detail this field does not carry directly.

`socket` is for a Bay that the deploy user would not find on its own. A deploy user of the system
Bay needs nothing: `bay` dials `/run/bay/control.sock`, which the `bay-control` group may open. A Bay
run in user mode by another account keeps its socket in that account's home, so name it, as an
**absolute** path:

```typescript
bay({
  host: "deploy@bay.example.com",
  socket: "/home/apps/.local/share/bay/control.sock",
});
```

It is set as `BAY_SOCKET=<path>` in front of every `bay` command the adapter runs, since a
non-interactive ssh command reads no shell profile to export it from. Exporting `BAY_SOCKET` in the
CLI's own environment overrides the config, the same way `BAY_HOST` overrides `host`.

`memory` and `pids` cap the app's container, applied with `bay apps harden` after every deploy, so a
small host's limit lives in the app's config rather than in a command someone has to remember:

```typescript
bay({ host: "deploy@bay.example.com", memory: "384m", pids: 256 });
```

`memory` takes `768m`, `2g` or `default`; `pids` a count from 64 to 32768. Left out, Bay's own
defaults stand.

`replicas` runs the app as 1 to 32 containers behind its domain, with Bay's proxy spreading requests
between them. Exporting `BAY_REPLICAS` overrides it for one deploy:

```typescript
bay({ host: "deploy@bay.example.com", replicas: 3 });
```

Left out, a deploy keeps the count the app runs at, so a `bay apps scale` on the host survives the
next deploy. More than one replica needs state the replicas share: an app whose SQLite database Bay
manages is refused, so give it Postgres and Redis first, as a
[stack](/docs/guides-deployment-bay-stack) does. Into a stack's app service whose compose file sets
`x-lore.replicas`, the file's count wins, and the deploy says so rather than passing its own.

## Prerequisites on the host

Bay itself, installed and running (see above), and two things outside Alepha:

1. **Your public key is in `~/.ssh/authorized_keys`** for the user you connect as. Alepha never
   handles the key - it runs `ssh`, and `ssh` does what it always does.
2. **That user is in the `bay-control` group.** The system Bay publishes its control socket at mode
   `0660` owned by that group, so membership _is_ the deploy permission - there is no token to issue,
   store or revoke, and the user needs no root.

```bash
sudo usermod -aG bay-control deploy   # on the host; the user must then reopen their session
```

Check both in one command:

```bash
alepha infra login --env production
```

It confirms the key, the group, and Bay's control socket itself: after checking that the user is in
`bay-control`, it makes a real `bay apps list` call over the socket, rather than the version check
alone that would prove no more than "ssh works and `bay` is on PATH". Those failures look nothing
alike and only one of them is about SSH, so it is worth running once before the first deploy.

When it fails, the message says which layer: the SSH key, `bay` missing from the user's PATH (the
installer writes it to `/usr/local/bin/bay`), no Bay answering on the socket (not running, or a
user-mode Bay whose `socket` was not set), the user outside `bay-control`, or a host still running
the Go Bay, which this adapter no longer drives.

`alepha infra logout --env production` exists but always refuses: nothing was stored, so there is nothing to
forget, and refusing loudly is safer than doing nothing quietly, which would look like access had been
revoked. Revoke access for real by removing the key from `authorized_keys`, or drop the user from
`bay-control` to stop deploys without closing the account.

## Deploy

```bash
alepha deploy --env production
```

Under the hood: `alepha build --runtime=node` (or `bun`, or the static build), then `alepha pack --name <project>` - which produces
`<project>-latest.tar.zst` containing the bundle and its `migrations/` directory - then one `ssh`
invocation that pipes the artifact straight into the Bay's own CLI:

```bash
ssh -o BatchMode=yes deploy@bay.example.com \
  'bay apps deploy - --name myapp --env production --json --domain myapp.com' < myapp-latest.tar.zst
```

Nothing is staged on the host first, so a deploy that dies mid-way leaves no half-uploaded artifact
behind. `BatchMode=yes` is always set: in CI a passphrase prompt would hang forever, and a hung prompt
is indistinguishable from a hung deploy.

Bay takes it from there: it reads the manifest, creates what the app declares, starts the new release,
waits for `/health` to answer, swaps traffic over, and keeps the previous release around to roll back
to if readiness never arrives.

```mermaid
sequenceDiagram
  participant CLI as alepha deploy
  participant Host as Bay host
  participant Old as Current release
  participant New as New release
  CLI->>CLI: alepha build, then alepha pack
  CLI->>Host: ssh, stage the secrets file
  CLI->>Host: ssh, pipe the artifact to bay apps deploy
  Host->>Host: read the manifest, create what it declares
  Host->>New: start, with the secrets merged into .env
  New-->>Host: /health answers
  Host->>Old: swap traffic away, keep for rollback
```

Each release runs in a container of its own, on Bay's Node or Bun image for the major the build
recorded in the manifest, from `engines` in `package.json` (`node` or `bun`) or else the runtime that
ran the build when it is the same one, so the app runs on the runtime it was built for whatever the
host has installed.

### Into a stack

An app that needs Postgres or Redis next to it runs in a Bay **stack**: a `compose.yml` applied on the
host, where the app is the service marked `x-lore: { app: <name> }`. Give `bay()` the stack's name:

```typescript
infra({
  environments: {
    staging: bay({ host: "deploy@bay.example.com", stack: "crm" }),
  },
});
```

`alepha deploy --env staging` then asks the Bay which service of `crm/staging` runs this app and
redeploys that service alone, blue/green, leaving Postgres and Redis running. On the Bay the service
is the app `crm.<service>`:

```bash
ssh -o BatchMode=yes deploy@bay.example.com \
  'bay apps deploy - --name crm.api --env staging --json' < myapp-latest.tar.zst
```

The service keeps its `x-lore.app`, so the next deploy finds it again. The stack environment must
exist first (`bay stacks deploy crm/staging <folder>` on the host, or `lore stack deploy`). `domain`
is not used: a stack service is routed by its stack (`x-lore.routes`, `bay stacks route`).
`alepha infra status` reports the service, and `alepha infra down` refuses: a stack is taken down as
a whole, with `bay stacks destroy`. `BAY_STACK` overrides `stack`, like
`BAY_HOST`. The walkthrough, with the compose file, variables, staging and backups, is
[Postgres and Redis on a Bay Stack](/docs/guides-deployment-bay-stack).

## Secrets

`alepha deploy` pushes them, and **which keys** it pushes is decided by what your app declares
via `$env` - captured into `dist/manifest.json` at build time. That list is the allowlist, and every
key of `.env.<env>.local` joins it. Each value then resolves from `.env.<env>` (and
`.env.<env>.local`) first, and from `process.env` second.

⚠️ **A key of `.env.<env>.local` is pushed even when no `$env` declares it.** That file is the
per-deploy override layer, where a tool driving the deploy writes the values it injects, so its keys
are taken as meant for the app. A credential of your own kept there travels to the host. Only the
keys dropped below and `VITE_*` ones stay behind. `.env.<env>` itself adds nothing: the deploy does
not push a key it sets that is not on the list, and warns about it (unless the key is one of the
deploy's own, `BAY_*`, `LORE_*` or `CLOUDFLARE_*`). It is the list only when there is no manifest.

That second step is what makes CI work: a runner checks out, builds, and holds the secrets in the job
environment with no `.env` file on disk anywhere. It is also the step that has to be bounded, because
the machine running a deploy has other people's credentials in its environment - `GITHUB_TOKEN`,
`AWS_SECRET_ACCESS_KEY`, another project's Cloudflare key. The bound is that **the key set never
comes from `process.env`**: an unlisted variable is never looked up, so it can never travel. With
no manifest and no `.env.<env>` file there is no allowlist at all, and nothing is pushed.

Two options in `alepha.config.ts` change the list:

- **`infra({ secrets: { extra: [...] } })` adds keys to it.** The build only sees the modules
  registered while it runs, so it misses the keys of one registered under a condition, such as
  `AlephaEmailSmtp` when `EMAIL_HOST` is set: name them here
  (`extra: ["EMAIL_HOST", "EMAIL_PORT", "EMAIL_USER", "EMAIL_PASS", "EMAIL_FROM"]`). The same goes for a key the app
  reads through `process.env` rather than `$env`.
- **`infra({ secrets: { keys: [...] } })` replaces it**, to narrow it. Only the keys you name are
  pushed, with those of `extra`: a declared key left out no longer travels, nor does one of
  `.env.<env>.local`.

**They travel with the deploy, not after it.** The values are staged to a 0600 file on the host and
that file's path is handed to `bay apps deploy`:

```bash
ssh -o BatchMode=yes deploy@bay.example.com 'umask 077; cat > /tmp/.bay-secrets-<random>' \
  < the-filtered-assignments
ssh -o BatchMode=yes deploy@bay.example.com \
  'bay apps deploy - --name myapp --env production --json --secrets-file /tmp/.bay-secrets-<random>' < myapp-latest.tar.zst
```

Bay merges that file into the instance's `.env` before the release is swapped in and before the
process starts, so the app boots with its secrets, and a host that rejects them rejects the whole
deploy with the previous release still serving.

The file never holds a value on a command line - an argument sits in the host's process table for any
user running `ps`, and in the local shell's history. `umask 077` before the redirect rather than a
`chmod` after it, so the file is 0600 from the instant it exists; the name is 16 random bytes, so a
predictable path cannot be pre-created by another user as a symlink. `bay apps deploy` reads it as
the deploying user and hands the values to Bay over its socket, and the CLI removes it once the
deploy is over, whatever its outcome, so no plaintext credentials stay on the host.

Two classes of key are dropped even when the app declares them, each with a line in the deploy log
saying so:

- **Keys Bay writes itself**: `APP_SECRET`, `DATABASE_URL`, `SERVER_HOST`, `SERVER_PORT`, `APP_NAME`, `DATA_DIR`,
  `STORAGE_PATH` and the `S3_*` family. Bay refuses these on its own side too, naming the key.
- **Framework infra knobs**: `LOG_LEVEL`, `DEBUG`, `NODE_ENV` and friends, which have defaults and
  are the platform's business rather than the app's.

`alepha infra status` reports the names that are actually set on the host, asked of it with
`bay apps env <app>/<env> --names` - names only, never a value.

If there is nothing to send, the deploy says so rather than finishing quietly. A **static site** is
skipped entirely and says so too: it has no process, so it has no environment, and anything it needs
at build time is already inside the artifact.

To change a running app's configuration **without** redeploying it, use Bay's own
`bay apps env <app>/<env> --set KEY=VALUE` on the host; see [Bay's documentation](https://alepha.dev/bay).

## Backups

Bay backs up each app's SQLite databases (everything under its `data/`) to the host's S3 bucket by
itself, and restores them on a fresh host. The bucket, its keys and the host-wide defaults are the
host's (`bay set apps:backup:...`); the app chooses only when and how many, with `backup`:

```typescript
bay({
  host: "deploy@bay.example.com",
  backup: {
    enabled: true,
    // Either every (a duration) or cron (in the host's local time).
    schedule: { every: "6h" },
    // A backup tagged pre-deploy before each deploy of an app with data.
    onDeploy: true,
    // A backup survives when any rule keeps it; days count in timezone.
    retention: {
      keep: 10,
      daily: 7,
      weekly: 4,
      monthly: 6,
      maxAge: "400d",
      timezone: "Europe/Paris",
    },
    // How often the newest backup is downloaded and checked like a restore.
    verify: "7d",
  },
});
```

It is sent with each deploy as `bay apps deploy --backup-policy '<json>'`. Fields left out come from
the host's defaults, and an operator override on the host (`bay apps backup --policy`, or Lore) still
wins over it.

Unknown keys are refused here, because Bay refuses them too. Bay also bounds what an app may ask for
(keep 1 to 365 per rule, never "keep everything"): a refused policy fails the deploy with Bay's
reason, with the release that was serving still serving. A static site has no database, so `backup` there is refused before
the pack. The fields, the layers and the restore commands are in
[Bay's documentation](https://alepha.dev/bay).

## Resources

You do not provision anything from the CLI. Cloudflare needs `provision` because D1, R2 and KV are
account-level resources created through an API; Bay creates what the manifest asks for on the machine
itself, at deploy time.

The practical consequence: `alepha infra status` reports the running app and its release, and
reports **empty** database and storage lists. That is deliberate honesty rather than a gap - Bay
exposes no inventory of what it created, and listing what the manifest _asked for_ would report
intent as fact.

## Migrations

The adapter's separate migrate step is a no-op, including `alepha infra db migrate --env production` on Bay.

Migrations are the app's own business here: Alepha runs them during its own boot as soon as a
`migrations/` directory sits next to the bundle, and `alepha pack` always includes one. Redeploying
the app _is_ migrating it.

With several replicas every one of them boots, and migrates, at the same time. On Postgres, Alepha
takes an advisory lock around its migrations, so one replica applies them while the others wait for
it, then find nothing left to do.

## Status and teardown

```bash
alepha infra status --env production
alepha infra down --env production
```

`down` unregisters the app and stops serving it. The database and the uploads are **kept**, in the
app's own directory on the host - on Bay they live inside the instance rather than in a managed
service, so a teardown that deleted them would have no way back. Destroying them is a separate,
deliberate act on the host itself, with Bay's own CLI.

## Bay versus Cloudflare

|                | Bay                                                     | Cloudflare                                 |
| -------------- | ------------------------------------------------------- | ------------------------------------------ |
| Runtime        | long-lived Node or Bun process, in its own container    | `workerd` isolate, per request             |
| Build artifact | Node or Bun (or static)                                 | `workerd` slice                            |
| Provisioning   | by Bay, from the manifest, at deploy                    | by the CLI, via the Cloudflare API         |
| Database       | SQLite file (or your own Postgres) in the app directory | D1, or Postgres via Hyperdrive             |
| Migrations     | at app boot                                             | `alepha infra db migrate`                  |
| Access         | SSH key + `bay-control` group membership                | `CLOUDFLARE_API_TOKEN` or `wrangler login` |
| Rollback       | automatic on failed readiness                           | redeploy the previous version              |
| Scaling        | one machine                                             | Cloudflare's edge                          |

Both provision from your `$repository` / `$storage` / `$cache` / `$job` declarations - you do not
maintain infrastructure config by hand on either.

## Full example

```typescript
// alepha.config.ts
import { defineConfig } from "alepha/cli/config";
import { bay, infra } from "alepha/cli/infra";

export default defineConfig({
  plugins: [
    infra({
      environments: {
        production: bay({
          host: "deploy@bay.example.com",
          domain: "myapp.com",
        }),
        staging: bay({
          host: "deploy@bay.example.com",
        }),
      },
    }),
  ],
});
```

```bash
alepha infra login --env production   # checks the key and the group, changes nothing
alepha infra plan --env production         # shows what will happen, touches nothing
alepha deploy --env production
```
