# Deploying apps

What happens on the host when an artifact reaches Bay: how an app is named and
routed, what Bay provisions for it, how a new release replaces the old one, and
when Bay rolls it back on its own.

Apps are a Linux module, off until you turn it on (`bay set apps true`; see
[Modules](/bay/docs/guides-installation#modules)). On macOS Bay refuses it.

Most deploys come from `alepha deploy --env <env>`, which builds the artifact
and streams it to the host over SSH. That side is documented in
[Bay Deployment](/docs/guides-deployment-bay). A deploy from Lore reaches Bay
over its link instead: Bay downloads the artifact, checks its SHA-256 against
the one the command names, and deploys it the same way (see
[Lore connector](/bay/docs/guides-lore-connector)). This page is what Bay does
with an artifact, and what you can do by hand on the host.

## A deploy, step by step

```mermaid
sequenceDiagram
  participant CLI as alepha deploy
  participant Bay
  participant Old as running release
  participant New as new release
  CLI->>Bay: ssh HOST bay apps deploy - --name ... (artifact on stdin)
  Bay->>Bay: unpack under guard, read manifest.json
  Bay->>Bay: provision database, APP_SECRET, .env
  Bay->>New: start containers beside the old ones
  Old-->>Bay: keep serving meanwhile
  Bay->>New: GET /health until ready
  Bay->>Bay: switch traffic to the new release
  Bay->>Old: drain, then stop
  Bay->>New: watch for two minutes, roll back if it fails
```

1. **Unpack.** The archive is checked as it is read: absolute paths and `..`
   are refused, so are symbolic links, hard links and device files; mode bits
   are ignored (files `0644`, folders `0755`) and each entry is capped at
   512 MB. A refused artifact moves nothing.
2. **Provision.** From `manifest.json`: a SQLite database when the app declares
   one and brings no `DATABASE_URL` of its own, a stable `APP_SECRET`, the
   instance `.env` at mode `0600`, and the secrets the deploy carried.
3. **Start beside the old one.** When the app is running, the new release
   starts in fresh containers while the old ones keep serving (blue/green). On
   a first deploy, or for an app that was stopped, requests are held rather
   than answered with a `502`, for up to 60 seconds.
4. **Wait until ready.** Bay polls `GET /health` on every new replica, for up
   to 60 seconds. An Alepha app binds its port before its migrations have run,
   so "the port answers" is not "the app works": an answer is ready unless it
   is a `5xx` or a body saying `"ready": false`. An app without a `/health`
   route (a `404`) counts as ready once it answers.
5. **Switch and watch.** Traffic moves to the new replicas, and the old ones
   finish their requests (up to 15 seconds) and stop. For the next **two
   minutes**, Bay probes every replica every 10 seconds; three failures in a
   row put the previous release back. That catches the release that boots,
   answers once and dies on its first real traffic, which no check at deploy
   time can see. A newer deploy, a stop or a removal cancels the watch.
6. **Prune.** As soon as the new release is up, old releases are removed.
   Bay keeps **three** per app: the serving one, its predecessor (the rollback
   target) and the newest other. The proxy serves static files from every
   kept release, so a browser holding the previous page can still fetch its
   hashed chunks during a deploy.

When a deploy fails, the answer says what is serving: a refused artifact
leaves the previous release up; a release that never became ready was never
switched to; on an app that was not serving, a release that will not boot is
replaced by the previous one, with both named in the message. One operation
runs per app at a time: a second deploy, restart or stop is refused while the
first runs, naming it.

When the app's backup policy asks for one, Bay takes a backup before it
deploys over an existing app, and a failed backup stops the deploy. A first
deploy whose database is empty may restore the latest backup into it. Both are
covered in [Backups](/bay/docs/guides-backups).

An app has no `bay apps rollback`. The watch goes back one release on its own;
to go back by hand, deploy the earlier artifact again. Either way only the code
moves: migrations already applied stay applied.

## Names, environments and domains

An app instance is the pair `name/env`, such as `myapp/production`. `--name`
is required; `--env` defaults to `production`. Both take lowercase letters,
digits and inner dashes, 63 characters at most.

| Deploy                                          | Served at                        |
| ----------------------------------------------- | -------------------------------- |
| `myapp`, `production`, no domain                | `myapp.<apps:baseDomain>`        |
| `myapp`, `staging`, no domain                   | `myapp-staging.<apps:baseDomain>` |
| `--domain myapp.com --domain www.myapp.com`     | both; the first is canonical     |

`--domain` repeats, since an apex and its `www` are one site. A redeploy
without `--domain` keeps the app's domains. With no domain and no
`apps:baseDomain`, the deploy is refused, and so is a domain another app
already serves.

By hand, on the host, as root or as a member of `bay-control` (see
[Grant a user the right to deploy](/bay/docs/guides-installation#grant-a-user-the-right-to-deploy)):

```bash
bay apps deploy myapp.tar.zst --name myapp --env staging --domain staging.myapp.com
```

Over SSH, with the artifact on stdin, which is the command `alepha deploy`
runs:

```bash
ssh HOST bay apps deploy - --name myapp --env production --json < myapp.tar.zst
```

`bay` finds the control socket on its own: `/run/bay/control.sock` for a user
with no Bay of its own. `BAY_SOCKET` names another. `--json` prints the
outcome (release, previous release, URL, image, warnings) for a script.

| Flag                       | What it does                                                        |
| -------------------------- | ------------------------------------------------------------------- |
| `--name`, `--env`          | the instance                                                        |
| `--domain` (repeatable)    | a domain it answers on, canonical first                             |
| `--runtime node\|bun\|static` | the slice of the artifact to run                                 |
| `--secrets-file <path>`    | `KEY=VALUE` lines merged into its `.env` before it starts           |
| `--backup-policy <json>`   | the backup policy the app declares                                  |
| `--replicas <1..32>`       | how many replicas it runs; kept until changed                       |
| `--image`, `--port`, `--health`, `--volume` | an [image app](#image-apps) instead of an artifact |
| `--json`                   | the outcome as JSON                                                 |
| `--user`                   | the user-mode Bay, even as root                                     |

## Where an app lives

Under the apps data folder: `apps:dataDir` when set, else Bay's data folder
(`/var/lib/bay`, or `~/.local/share/bay` for a Bay in user mode). Each instance
is a folder of its own:

```
/var/lib/bay/apps/myapp-production/
├── .env           ← 0600: Bay's keys and yours
├── current        → releases/<the serving release>
├── releases/      ← one folder per release, named by its UTC time
├── data/          ← app.db, the SQLite Bay manages
├── storage/       ← uploads (STORAGE_PATH)
└── scratch/       ← DATA_DIR
```

`data`, `storage` and `scratch` belong to the instance, not to a release: a
deploy never touches them.

## The artifact

Bay reads the `tar.zst` that `alepha pack` produces; a `.tar.gz` is accepted
too, detected from the stream's first bytes rather than the file name.
`manifest.json` sits at the archive's root, beside one entry file per server
slice, `public/` and the migrations.

`manifest.json` is the contract. Its `runtimes` list names each **slice** the
build produced (its runtime, entry file and major version), and Bay runs the
**first node or bun slice, in declared order**. A `node` + `workerd` build
runs its node slice; a workerd-only build is refused at deploy and the message
says why, rather than deploying something that never boots. A static site is
one `static` slice with no process: Bay serves its files and nothing else, and
refuses secrets or replicas for it.

`--runtime node|bun|static` names the slice instead, for one artifact built
for several runtimes. A slice the artifact lacks refuses the deploy. A deploy
from Lore that names a runtime sends it the same way.

The runtime image comes from the slice: `node:<major>-slim` or
`oven/bun:<major>-slim`, pinned by digest. A slice with no major runs on
Bay's default (node 26, bun 1) and the deploy warns; an exact version such as
`24.1.0` is refused, as is a major this Bay has no image for. See
[Runtimes](/bay/docs/guides-operating#runtimes).

### Image apps

Bay also runs an app that is a container image rather than an Alepha
artifact, by digest only:

```bash
bay apps deploy --image ghcr.io/acme/tool@sha256:... --port 8080 --name tool --health /healthz --volume /data
```

It is ready when `--health` answers below `500`; without `--health`, by the
image's own `HEALTHCHECK`; without one, when `/` answers. It runs as its image
defines it, including its user, with Docker's default capabilities and a
writable root filesystem; `no-new-privileges` and the memory, process and CPU
ceilings still apply. Pass repeatable `--volume /data` (auto-named
`bay-<name>-<env>-data`) or `--volume <name>:/data` to mount persistent Docker
named volumes shared across every replica; omitting `--volume` on a redeploy
keeps the volumes already configured. Host bind paths are refused.

An image app can also be deployed into a stack's `x-lore.app` service,
transitioning from an archive member when needed while keeping its stack
network, routes, `APP_SECRET`, and user-set variables. When an image app is
replaced by a new digest, the two-minute health watch rolls back to the
previous digest, port, health path, and volumes if three consecutive probes
fail. Bay keeps the images of the last three deploys, the running one and the
rollback target always among them, and deletes older ones from the host. A
standalone archive app and a standalone image app still cannot share a
name: remove one first.

Bay sends registry credentials only for a stack member, so a standalone image
has to be public. A private image runs in a stack, with
[its registry credentials](/bay/docs/guides-stacks#private-registries).

## Environment and secrets

Bay writes some keys itself and refuses to let anything set them:
`NODE_ENV`, `APP_SECRET`, `DATABASE_URL`, `SERVER_PORT`, `SERVER_HOST`,
`APP_NAME`, `DATA_DIR`, `STORAGE_PATH` and the `S3_*` keys (`S3_ENDPOINT`,
`S3_BUCKET_NAME`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`, `S3_REGION`,
`S3_KEY_PREFIX`). A secrets file holding one is refused.

`APP_SECRET` is generated once per instance and kept: a new one would sign
every user out. An instance without one takes the key Lore holds for it, on a
deploy from Lore, and otherwise mints one; a first deploy that restores a
backup takes the backup's key over a freshly minted one (see
[Backups](/bay/docs/guides-backups#the-signing-key)). The one way to set it on
purpose is
[`bay apps secret replace`](/bay/docs/guides-operating#replacing-the-signing-key),
which signs every session out.

Your own variables arrive two ways:

- **With the deploy.** `alepha deploy` writes the app's declared secrets to a
  `0600` file under `/tmp` on the host and passes `--secrets-file`. `bay` reads
  it and hands the values to Bay, which merges them into `.env` before the new
  release starts, so there is no moment the app runs without them. `alepha
  deploy` deletes the file afterwards, whether the deploy succeeded or not.
  See [Secrets](/docs/guides-deployment-bay#secrets).
- **Afterwards**, with `bay apps env --set`: see
  [Environment variables](/bay/docs/guides-operating#environment-variables).

## Static files and their headers

Bay's proxy serves every file it finds under the release's `public` folder
itself, without waking the app: a page pulls tens of them. So the app's own
headers never reach those files, and Bay applies `public/_headers` instead, the
file `alepha build` writes and Cloudflare applies to the same build. With a
`_headers` file, a file no rule caches gets
`public, max-age=0, must-revalidate`; without one, content-hashed files are
cached for a year as immutable and the rest get `no-cache`. A `.br` or `.gz`
beside a file is sent to a browser that accepts it.

Rules match the path the browser asked for, never the file Bay found. A request
the app answers is left alone, as on Cloudflare.

A release whose `_headers` does not parse is refused at deploy, naming the
line, and the running release keeps serving. `/_headers`, `/_redirects` and
`/.assetsignore` are never served. See
[Static File Headers](/docs/guides-deployment-headers) for the file's syntax.

A static site also answers an extensionless path from `<path>.html` or
`<path>/index.html`, then `/200.html` (a single-page app's shell), then
`/404.html` with a `404`.

## HTTPS

Bay's proxy speaks plain HTTP on `apps:proxy` (`127.0.0.1:8080` by default),
routing by `Host`. HTTPS is the ingress's job, set by `apps:ingress:mode`:

- `caddy`: a managed Caddy on ports 80 and 443 obtains and renews a
  certificate for every domain an app answers on, and redirects plain HTTP to
  HTTPS. Try a new setup against Let's Encrypt's **staging** directory first
  (`bay set apps:ingress:caddy:acmeCa https://acme-staging-v02.api.letsencrypt.org/directory`):
  production quotas are shared and burn fast.
- `cloudflare`: a Cloudflare Tunnel, with no public port at all: see
  [Cloudflare front door](/bay/docs/guides-cloudflare-front-door).
- `none` (the default): apps answer on the proxy's address only.

See [Ingress](/bay/docs/guides-installation#ingress) to set one up.

⚠️ With `caddy` behind a proxied Cloudflare record, set its SSL mode to
**Full (strict)**, never **Flexible**, or every request loops between HTTP and
HTTPS.

The proxy answers `404` to visitors on `/health`, `/healthz`, `/livez`,
`/readyz` and `/metrics`: those paths are Bay's, not the public's.

## Removing an app

```bash
bay apps remove myapp/staging
```

The app stops serving and Bay forgets it; its folder stays, data, `.env` and
releases included, so deploying it again brings it back as it was. To delete
the data too, remove the instance's folder by hand once the app is removed. A
service of a stack is removed from its compose file instead (see
[Stacks](/bay/docs/guides-stacks)).

To take an app down without forgetting it, use `bay apps stop`: see
[Operating](/bay/docs/guides-operating#stopping-and-starting).
