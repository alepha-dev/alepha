# Stacks

A stack is a Compose file Bay runs as one unit: an Alepha app plus the services
it needs (Postgres, Redis, an auth server, a queue), each environment isolated from
the others, with routes, variables and backups managed by Bay.

Use a stack when an app needs more than the SQLite database Bay provisions for
a lone app. For the end-to-end walkthrough of a Postgres and Redis stack from
the project's side, read
[Postgres and Redis on a Bay Stack](/docs/guides-deployment-bay-stack); this
page is the Bay reference. Stacks are part of the `apps` module, so they run on
Linux, with `apps` on.

```mermaid
flowchart LR
  subgraph prod["crm-production (network, volumes, variables)"]
    web["web (app: myapp)"] --> db[(Postgres)]
    web --> redis[(Redis)]
  end
  subgraph staging["crm-staging"]
    web2["web (app: myapp)"] --> db2[(Postgres)]
    web2 --> redis2[(Redis)]
  end
  proxy[Bay proxy] -->|crm.bay.example.com| web
  proxy -->|crm-staging.bay.example.com| web2
```

## The compose file

A standard Compose file (`compose.yaml`, `compose.yml`, `docker-compose.yaml`
or `docker-compose.yml` at the root of the bundle), plus an `x-lore` field on
the services Bay should treat specially. It is named for Lore, not Bay,
because the field means the same on every target a stack can run on.

```yaml
services:
  db:
    image: postgres:17-alpine
    environment:
      POSTGRES_USER: app
      POSTGRES_PASSWORD: ${POSTGRES_PASSWORD}
      POSTGRES_DB: app
    volumes: [pgdata:/var/lib/postgresql/data]
    healthcheck:
      test: ["CMD-SHELL", "pg_isready -h 127.0.0.1 -U app -d app"]
      interval: 2s
      retries: 30
    x-lore:
      backup:
        postgres: { user: app, db: app }
  redis:
    image: redis:7-alpine
    volumes: [redisdata:/data]
  web:
    depends_on: [db, redis]
    x-lore:
      app: myapp
      routes: ["@"]
volumes:
  pgdata:
  redisdata:
```

| `x-lore` key | Meaning                                                                                                  |
| ------------ | -------------------------------------------------------------------------------------------------------- |
| `app`        | the service is an **app service**: Bay runs it itself (blue/green, hardened) from an artifact deployed into it, instead of Compose running an image. It names the app deployed there, and needs no `image` |
| `routes`     | labels under the environment's base domain: `"@"` is the base domain itself, `"auth"` is `auth.<base>`. Lowercase letters, digits and hyphens; a full domain is refused |
| `port`       | the container port routes reach; by default the service's first published port                        |
| `runtime`    | an app service's runtime image, instead of the one Bay picks                                             |
| `replicas`   | how many replicas an app service runs, 1 to 32 (see [Replicas](/bay/docs/guides-operating#replicas))    |
| `tcp`        | a container port Bay opens to the internet as raw TCP, on the same port number. A Compose service only. See [TCP and TLS](#tcp-and-tls) |
| `tls`        | with `tcp`: Bay terminates TLS on that port. See [TCP and TLS](#tcp-and-tls)                             |
| `backup`     | how to dump the service: `{postgres: {user, db}}`, `{sqlite: "/path/in/the/container.db"}`, or `{command, restore}`. See [Backups and volumes](#backups-and-volumes) |

Unknown keys and malformed values are refused at deploy, naming the service,
so a typo is never silently ignored. `runtime` and `replicas` apply to an app
service only, `tcp` to a Compose service only. Full domains never appear in
the file, since production and staging need different ones: they are
[routes](#routes-and-domains).

Bay reads the file through `docker compose config`, with the stack's variables
and none of its own environment, then refuses, naming what it refuses:

- `build`, `container_name` and `privileged`;
- `devices`, `device_cgroup_rules`, `cap_add`, `security_opt`, `sysctls` and
  `cgroup_parent`;
- a GPU or another device of the host, asked for with `gpus` or
  `deploy.resources.reservations.devices`;
- `runtime` and `annotations`: a container runs with the host's default
  runtime;
- a `logging` driver other than `json-file` and `local`: any other sends the
  log elsewhere, from the Docker daemon, which runs as root;
- `use_api_socket`, which mounts the Docker socket, and `provider`, which
  Compose runs as a program on the host;
- `privileged` inside a `post_start` or `pre_stop` hook: the hook would run
  with every capability;
- `external_links`, which reach a container outside the stack;
- any other service key Bay does not know, so a key a later Compose adds is
  refused rather than passed unread. An `x-` key of your own is ignored;
- any `network_mode`, `pid`, `ipc`, `userns_mode`, `uts` or `cgroup` outside
  the [accepted values](#namespaces): `host`, `container:<name>` and the name of
  a network all reach past the stack;
- `container:` under `volumes_from`, which would reach any container on the
  host;
- a service with neither `image` nor `x-lore.app`;
- the Docker socket as a bind mount;
- a bind mount, an `env_file`, a `label_file`, or a `file:` under `secrets` or `configs`,
  outside the bundle or naming a file the bundle does not carry. A stack's
  variables are a plain file on the host, so an `env_file` could otherwise
  read another environment's passwords, and for the same reason the path of
  an `env_file` or a `label_file` cannot hold a variable;
- a bind mount, or a `file:` under `secrets` or `configs`, inside another bind
  mount of the stack, such as `./data/conf` beside `./data`. A bind mount is
  writable, so a container could replace the inner path with a link to `/`, and
  Docker would follow it at the next start. Mount one or the other;
- `include` and `extends` from another file: a stack is one compose file;
- a named volume with `driver_opts`, which are mount options: a bind through
  them would reach any host path;
- a network with a `driver` other than `bridge`, or with `driver_opts`: either
  one reaches the machine's own network;
- a named volume or a network marked `external`, or with a `name` of its own:
  Bay names both after the environment, and either one would reach whatever
  already carries that name, another environment's included;
- a Compose service that `depends_on` an app service: services start first,
  and app services after them;
- a `${VAR}` with no value and no default;
- a variable named `COMPOSE_*`: variables reach Compose's own environment,
  where such a name configures Compose itself.

### Namespaces

| Key            | Accepted values                                    |
| -------------- | -------------------------------------------------- |
| `network_mode` | `none`, `service:<name>`                           |
| `ipc`          | `none`, `private`, `shareable`, `service:<name>`   |
| `pid`          | `service:<name>`                                   |
| `cgroup`       | `private`                                          |
| `userns_mode`  | none: leave it out                                 |
| `uts`          | none: leave it out                                 |

`service:<name>` names a service of the same stack. Docker takes any other
`network_mode` as the name of a network, another environment's included, so
`bridge` is refused too: it is the network containers outside a stack share.
With no `network_mode`, a service joins the stack's own network, which is what
most need.

### Ports

`ports` are rewritten to a loopback port Bay allocates and keeps across
deploys, so the host port in the file is ignored: nothing is published to the
internet but the routes and the [TCP ports](#tcp-and-tls). A Compose service
with no healthcheck is counted ready once it runs, and the deploy warns about
it.

## Environments

A stack is deployed per environment, addressed as `<stack>/<env>`. Each one is
its own Compose project (`crm-production`, `crm-staging`), with its own network,
volumes, variables and containers, under the apps' data folder in
`stacks/<stack>-<env>/`. A file cannot name production's Postgres, its volumes
or its variables from staging, and destroying staging leaves production alone.
Two pairs that make the same project name (`a-b`/`c` and `a`/`b-c`) are
refused rather than handed each other's data.

Each service is also an app of the machine, named `<stack>.<service>`: the
proxy, `bay apps list` and Lore see it like any app. `bay apps start`, `stop`
and `restart` reach one service (`bay apps restart crm.db/production`), through
Compose for a Compose service and blue/green for an app service.

## Deploying

```bash
bay stacks deploy crm/production ./crm            # a folder holding compose.yml
bay stacks deploy crm/production crm.tar.gz       # or its .tar.gz / .tar.zst
bay stacks deploy crm/production ./crm --dry-run  # validate and show the plan
bay stacks deploy crm/production                  # apply the current revision again
```

⚠️ **A bundle is a whole folder.** The CLI packs every file of the folder it
is given, so give each stack a folder of its own, holding the compose file
and the files it mounts, never your home directory. A bundle is capped at
16 MiB unpacked: configuration belongs in a bundle, data in a volume or an
image.

Each deploy is a numbered **revision** that pins the image digests it ran.
Every Compose service's image is resolved to a digest and on the host before
Compose touches a service, so a missing one fails the deploy with nothing
recreated. An image named by digest (`image@sha256:…`) is kept as written. An
image that no registry serves, loaded on the host with `docker load`, is
declared `pull_policy: never` on its service: Bay pulls nothing, pins the
host's image id, and refuses the deploy when the host does not hold it.

`docker compose up --wait` then recreates the services whose definition
changed, starts them in dependency order and waits up to 5 minutes for their
healthchecks, before any app service moves, so an app's migrations never
race its database. Running app services are then replaced blue/green with the
new network and variables. When Compose fails halfway, Bay applies the
revision the environment ran before again (a reapply starts its services
again; a first deploy has nothing to go back to), and the deploy fails saying
so.

A service whose compose file sets no `logging` keeps three log files of 10 MB,
like an app: Docker's own default keeps everything, and fills the disk. A
service that sets `logging` keeps what it sets.

⚠️ A container's log limit is set when it is created. On a machine whose Bay
did not write this limit yet, the first `deploy`, `env` or `rollback` after the
upgrade recreates those services once, a database included, even when their
definition did not change and the deploy's plan does not list them. To choose
the moment, run `bay stacks deploy` in a quiet hour. Named volumes are kept.

A bad revision is undone by applying an earlier one, with the digests it
recorded:

```bash
bay stacks rollback crm/production                 # the revision before
bay stacks rollback crm/production --revision 3
```

Bay keeps the last 10 revisions of an environment, and always the one applied.
An image only a dropped revision named is deleted from the host.

An app service waits for its first artifact: the deploy lists it as pending.
It comes from the project (`alepha deploy`, or Lore), or by hand into one
service:

```bash
bay apps deploy myapp.tar.zst --name crm.web --env production
```

Either way only that service is replaced, blue/green; Postgres and Redis keep
running.

## Variables

```bash
ssh HOST 'bay stacks env crm/production -' < .env.stack.production
bay stacks env crm/production --set LOG_LEVEL=debug
bay stacks env crm/production                       # names only
bay stacks env crm/production --unset KEY
```

Variables fill `${VAR}` in the compose file and reach the app services, from
the next `bay stacks deploy`. `-` reads `KEY=VALUE` lines on stdin, keeping
values out of the process table. They are written to the environment's `.env`,
mode `0600`. A `DATABASE_URL` variable that is not SQLite replaces the SQLite
database Bay provisions for an app service, which an app service needs to run
more than one replica.

## Routes and domains

Each environment gets a base domain from `apps:baseDomain`:
`<stack>.<base-domain>` for production, `<stack>-<env>.<base-domain>`
otherwise. `routes` labels resolve against it, and a label with no base
domain is refused. A real domain is a route of the environment, so it
survives every app deploy:

```bash
bay stacks route crm/production --route web=myapp.com --route web=www.myapp.com
bay stacks route crm/production --base-domain crm.example.com
bay stacks route crm/production                     # list them
bay stacks deploy crm/production                    # apply them
```

`--route` gives **all** the environment's full-domain routes, replacing the
ones it had; `--base-domain` changes what labels resolve against. Both apply
from the next deploy. A deploy connected to Lore sets both from Lore's
**Services** and **Settings** tabs.

A domain another app or another environment serves is refused. One that a
service of the same environment serves is not: the deploy gives each service
its domains again and removes the services the revision drops first, so a
domain moves from one service to another, or from a service you delete, in
one deploy. One domain routed to two services is refused. The proxy and the
[ingress](/bay/docs/guides-installation#ingress) serve these domains like any
app's, certificates included.

The `domain` option of `bay()` is not used for an app in a stack.

## TCP and TLS

Routes carry HTTP. A service that speaks something else (MQTT, a database a
client outside reaches, a game server) gets a raw TCP port with `x-lore.tcp`:

```yaml
services:
  broker:
    image: registry.example.com/acme/broker:1.4
    x-lore:
      tcp: 1883
  broker-tls:
    image: registry.example.com/acme/broker:1.4
    x-lore:
      tcp: 8883
      tls: true
```

- **`tcp: <port>`** publishes that container port on loopback, and Bay itself
  listens on the same port number on every host interface and forwards each
  connection there, byte for byte. There is no `Host` routing and no TLS, so
  the service guards the port itself.
- **`tls: true`**, beside `tcp`, makes Bay terminate TLS on that port and
  forward the plain TCP inside to the same container port, so the service
  holds no certificate. Bay serves the certificate the
  [Caddy ingress](/bay/docs/guides-installation#ingress) holds for the name
  the client asks for (SNI), among the environment's domains: its full-domain
  routes, then its services' domains. A client that names none, or another
  name, gets the first of them. The certificate is read again on every
  handshake, so a renewal is served from the next connection on.

Rules Bay enforces at deploy:

- `tcp` is for a Compose service; an app service is reached over HTTP.
- `tls` needs `tcp`, and the `caddy` ingress (`bay set apps:ingress:mode
  caddy`), whose certificates it serves. With the `cloudflare` ingress, `tcp`
  is refused too: the tunnel carries HTTP only.
- A public port belongs to one stack environment at a time on the machine.
- A TLS port opens only once the environment has a domain to serve a
  certificate for, so give it a route. Bay looks again every 5 minutes, which
  picks up a certificate Caddy issued since.

Bay sends no PROXY header, so the service does not see the client's address.
A port another process already holds, or one Bay serves HTTP on (the proxy's,
and 80 and 443 with the Caddy ingress), stays closed and is logged, and the
deploy still succeeds. Stopping or destroying the environment closes its ports.
`bay stacks list` shows each environment's open TCP ports. Open them in the
host's firewall yourself: Bay adds no firewall rule for them.

## Private registries

Bay has no command to store a registry login on the host. A stack deployed
through Lore pulls with the credentials stored in the project (`lore registry
add`): Lore sends them with each deploy, Bay writes them to the environment's
`registries.json` (mode `0600`, replaced on every deploy from Lore) and hands
the login matching an image's registry host to Docker for that pull. A later
`bay stacks deploy` on the host uses the logins the last deploy from Lore
left. Without Lore, load the image on the host (`docker load`) and declare it
`pull_policy: never`, [as above](#deploying).

## Observing and operating

```bash
bay stacks list                              # every environment, its revision, services and TCP ports
bay stacks list --json
bay stacks logs crm/production               # the last 200 lines of every service
bay stacks logs crm/production db --lines 1000
bay stacks scale crm/production web 3        # an app service at 3 replicas, live
```

`list --json` also carries each running service's start time, restarts and
memory in use, summed over an app service's replicas. `logs` takes up to 2,000
lines. `scale` changes an app service's replicas
without a deploy; the file's `x-lore.replicas`, when it has one, wins again at
the next deploy. For a shell in a service's container, use Docker on the host
(`docker exec`), which needs Docker access that `bay-control` alone does not
give.

## Backups and volumes

A Compose service is data too, so it declares how to dump itself in
`x-lore.backup`:

- `{postgres: {user, db}}` runs `pg_dump` in its custom format inside the
  service's container, and checks the dump with `pg_restore --list` before it
  is kept. A restore runs `pg_restore --clean --if-exists --no-owner` in one
  transaction, so one that fails halfway leaves the database as it was.
- `{sqlite: "/data/app.db"}` copies a SQLite file that lives in one of the
  service's named volumes, from the host with `VACUUM INTO`, consistent while
  the service writes, and checks the copy. A restore stops the service,
  replaces the file and starts it again.
- `{command, restore}` takes the command's stdout, run with `sh -c` in the
  container, as the dump, and restores by running `restore` with the dump on
  stdin. Without `restore`, Bay backs up but cannot restore.

Dumps go to the same [backup target](/bay/docs/guides-backups#where-backups-go)
as the apps' databases, under `stacks/<stack>-<env>/<service>/`, gzipped, each
with a manifest signed with the target's key: a restore refuses a dump it
cannot verify, or one of another service. An empty dump is a failed backup.

**Service dumps follow the same four-layer backup policy as apps** (built-in,
global `apps:backup`, optional `x-lore.backup.policy` in the compose file, and
an operator override via `--policy` that survives stack redeploys). Turning
`apps:backup:enabled` on schedules every running stack service that declares a
hook, with the same retry ladder (1 m, 5 m, 15 m) and retention pruning.
Stopped stacks are skipped.

```bash
bay stacks backup   crm/production db                               # take one now
bay stacks backup   crm/production db --tag pre-deploy              # tagged dump
bay stacks backup   crm/production db --verify                      # restore-test newest dump in a throwaway container
bay stacks backup   crm/production db --policy '{"schedule":{"every":"1h"},"retention":{"hourly":24,"daily":14}}'
bay stacks backup   crm/production db --policy clear                # drop operator override
bay stacks backups  crm/production db                               # policy line, last verify, and dumps newest first
bay stacks backups  crm/production db --plan                        # what retention keeps and deletes
bay stacks restore  crm/production db                               # the newest
bay stacks restore  crm/production db --backup <key>
```

On the policy's `verify` interval (7 days by default), or on demand with
`--verify`, Bay downloads the newest dump, verifies its signed manifest and
SHA-256, and restore-tests it in a throwaway container started from the live
container's image ID with `--network none`, no published ports, and no live
volumes (or with `PRAGMA integrity_check` for SQLite hooks), recording the
result, duration, and object counts in `bay stacks backups` without touching
the live service.

A restore overwrites the service's live data, with no prompt.

An app service is an app: its SQLite databases are backed up on the apps'
schedule and policy, as `bay apps backup crm.web/production`. Files in a
volume no hook covers are in no backup: Redis holding caches and sessions is
fine to leave so; anything else deserves a hook. Lore shows, on the
environment's **Services** tab, which volumes a hook covers.

## Stopping and destroying

```bash
bay stacks stop crm/staging              # every service, app services included, until started again
bay stacks start crm/staging             # back, from the current revision
bay stacks destroy crm/staging           # containers, routes and revisions gone; volumes and variables kept
bay stacks destroy crm/staging --purge   # and delete the volumes, variables and registry logins
```

A stopped environment stays stopped until `start` or a deploy. `--purge` asks no question: no backup undoes it. A
destroy from Lore never purges.

`alepha infra down` refuses for an app in a stack, as `bay apps remove` does:
remove the service from the compose file and deploy the stack again, or
destroy the environment.
