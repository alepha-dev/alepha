# Design notes

Why Bay is built the way it is: the decisions behind the control socket, the
backups, the artifact format and what Bay observes. This page is for someone
reading or changing the code. To use Bay, read [INSTALL.md](./INSTALL.md) and
the guides under [docs/](./docs/1-guides/1-introduction.md).

## Control and security

**There is no inbound control port and no bearer token.** The control API
deploys code, and a stack it deploys runs containers with the devices and
capabilities they ask for, so it is root-equivalent. A loopback port with a
shared secret is the wrong shape for that: any process on the host can reach the
port, the secret ends up in a shell history, and a bind-address typo publishes
it. The socket's authorization is the file mode, enforced by the kernel. Remote
access is SSH and nothing else.
The Docker socket Bay drives is root-equivalent for the same reason, and gets
the same treatment: reached as root, over a unix socket only (a `tcp://`
`DOCKER_HOST` is refused), never exposed.

The user-facing side is in [Security model](./docs/1-guides/8-security.md).

## Backups

**Backups cover the databases and nothing else**, and every backup response says
so in words. `storage/` (uploads) and `.env` are never archived - uploads are
shared by putting them in a bucket (`bay config s3:apps`, a _second_ credential
that is never the backup one) or they are not shared at all, and secrets come
from the deploy. The worst failure of a backup system is somebody believing it
covers more than it does.

**One upload key per app, proved by S3.** The `s3:apps` key is written into
every app's `.env`, so on its own any app can read and delete every other
app's uploads: `apps/<name>-<env>/blobs/` is a convention, not a permission.
`bay config s3:apps <name/env> --endpoint … --bucket …` gives one instance a
key of its own, and Bay stores it only after trying it: it must write, list,
read and delete under its own prefix, and be **refused** (401/403) when listing or
reading an object Bay plants in the host backups, every other app's backups and
every other app's uploads on the same S3 service - including apps still on the
host-wide key. Endpoints are compared as services (`localhost` is `127.0.0.1`,
every AWS region is AWS), and each bucket is probed in its own region. A probe
that succeeds is a leak; one that times out (10 s per call) proves nothing, and
neither does a key tried against nothing while the host keeps data elsewhere -
all refuse the key (`--allow-wide-key` stores it anyway, remembers it, and
`doctor --probe-keys` then warns instead of failing). The key is stored only
once the app's `.env` holds it, and never while a deploy or a restore works on
the app. R2 scopes a token to a
bucket, not a prefix: there, isolation means one bucket per app. A key already
held by the backups, the host-wide `s3:apps` or another app is always refused
(the host-wide `s3:apps` likewise refuses an app's own key),
and `s3:apps` / `s3:backups` refuse each other's key unless
`--allow-shared-key`.

**A backup never sits in memory.** The snapshot is compressed file to file and
streamed to the bucket (in one PUT up to 16 MiB, as a multipart upload in
16 MiB parts beyond (a failed part is retried, a failed upload aborted so no
invisible parts stay billed), then checked with HEAD: it counts only when the
bucket reports the size that was sent. A restore streams back through gunzip
into a file, and a download cut short is an error, never a smaller database.
The size of a database is bounded by the disk, not by Bay's RAM.

**Every SQLite file in `data/` is backed up, together.** Bay finds them by
their header, whatever they are called (an empty `.db`, `.sqlite` or
`.sqlite3` counts too); `-wal`/`-shm`/`-journal`, the copies a restore sets
aside, hidden files and folders (a browser profile's or `HOME`'s own SQLite
stores live there) and symbolic links are left out, each named in the
manifest's `skipped`. Each file is snapshotted with `VACUUM INTO` and integrity-checked in the app's own
runtime, then uploaded as one bundle:

```
apps/<name>-<env>/db/<stamp>/files/<path>.gz
apps/<name>-<env>/db/<stamp>/manifest.json   # uploaded last
```

The manifest is what makes a bundle exist. It records the release, what
triggered the backup, and per file its sizes, sha256, integrity, page counts,
journal mode, the row counts of its 50 biggest tables and its migration
journals (`migrations_<schema>`, `__drizzle_migrations`). A bundle without one
is a backup that died halfway: never listed, never restored, removed by
retention once older than every backup kept. One file failing fails the whole
bundle. A restore checks every file against its sha256 and SQLite before the
app is stopped, then installs them all or none - a failure puts back the
files already replaced. Backups taken before bundles (`<stamp>.sqlite.gz`,
`app.db` only) stay listed and restorable.

A deploy that creates the database restores the latest backup first. When it
cannot find out whether there is one (no bucket configured yet, bucket
unreachable, download or install failed) the app still starts, on an empty
database, and the instance is marked **restore pending**: its new data keeps
being backed up, but pruning is paused while a backup older than that empty
start exists, so `keep N` never deletes the real data on its own. It shows as
a problem in `bay status` and the inventory until `bay restore <name/env>`
brings the data back or `bay restore <name/env> --dismiss` keeps the new
database.

**Lore sees backups without asking the bucket.** Each backup leaves a record on
the instance (key, trigger, tag, release, sizes, duration, and per database its
sha256, integrity, table count, five biggest tables and migration journals) and
is compared with the one before: a database that halves or disappears, a big
table emptied, a failed integrity check are reported as anomalies, never
refusals. The inventory carries it all in a `backup` block with one `state`
word (`unconfigured`, `restore-pending`, `off`, `failing`, `never`, `stale`,
`ok`), the bucket's health, the next scheduled run, the catalog counted at the
last listing, the last restore test and the last restore. The bucket is probed
every 5 minutes: three failures in a row is `down`, and a backup failure while
the bucket does not answer is a `target` failure rather than the app's.
What changes is also sent as events (`backup.*`: completed, failed,
anomaly, pruned, policy-changed; `restore.*`: completed, failed, auto, pending,
dismissed; `verify.passed|failed`; `target.down|up`), spooled in `connector-events.json`
(500 newest) and sent only to a Lore whose welcome lists the `events` feature.
The console's verbs are the CLI's, through the same functions:
`backup` (with a tag), `backups-list`, `backup-verify`, `target-probe`,
`backup-policy` (the operator layer, sent from the host owner's console
only: a project declares its policy at deploy) and `restore` (a reason, or a
dry run).
The two writes are refused while the host's `deployAllowed` is off, and a
restore and a deploy of one instance refuse each other with a 409.

A stack service is data too, so it declares how to dump itself in
`x-lore.backup`: `{postgres: {user, db}}` runs `pg_dump` in the service's
container and verifies with `pg_restore --list`, and `{command, restore}` takes
a command's stdout as the dump. Dumps ride the same schedule, upload and
pruning as the SQLite snapshot; an empty or failing hook is a failed backup.
The service's other files are not covered, and the response says so. A
volume no hook covers is named, by name, in every backup response, in
`bay status`, in `bay stack volumes` (with its size) and in the inventory
Lore reads: "not backed up: volume keycloak-data".

Policies, retention, restores and restore tests are documented for operators in
[Backups](./docs/1-guides/5-backups.md).

## The artifact

Bay consumes the format the framework already produces:

```
example-api-latest.tar.zst
├── manifest.json         ← derived by `alepha build`
├── index.node.js         ← one entry per server slice
├── index.workerd.js
├── server/
│   ├── node/             ← each slice's chunks, namespaced
│   └── workerd/
├── public/
└── migrations/
```

The archive root is the contents: there is no `dist/` wrapper. An artifact may
carry several **server slices**, one per runtime it was linked for, and
`manifest.json` is the only thing that says which is which - there is no
`index.js` sniffing its host, because a second discovery mechanism able to
disagree with the manifest is worse than none.

Bay takes the **first slice it can run, in declared order**, applying no
preference of its own: `(node, bun)` spawns node and `(bun, node)` spawns bun,
from the same two slices. The build's declared order is the decision.

The slices are the manifest's `runtimes` list, and it is the only runtime
declaration: each entry names its runtime, its entry file and the runtime's
major, and a static site is one `static` slice with no entry. A manifest
without `runtimes` is refused by name and asks for a rebuild.

It arrives compressed with zstd. `.tar.gz` is read too, and is not going away:
hosts hold artifacts pulled before the change, and the compression is detected
from the stream's own first bytes rather than from the file name.

`manifest.json` is the contract between the build and all of its
consumers - `alepha deploy --prebuilt`, Lore Deploy, and Bay. Declaring
`$repository` is what puts `hasDatabase: true` in it, and that `true` is what
provisions the database **and** grants write access in the sandbox. Nobody
writes the same fact twice, so code ↔ infra drift is impossible by
construction.

⚠️ **An artifact needs a slice Bay can run.** A workerd bundle is resolved
against Cloudflare's export conditions and has no entry point node can execute,
so a workerd-only artifact is refused at deploy time and the message names what
it is - otherwise the app deploys, never boots, and the only message is "never
became ready". A `node` + `workerd` artifact is fine: Bay falls through to the
node slice.

A tar untarred as root earns its guards: absolute paths and `..` refused,
symlinks / hardlinks / devices refused (the classic escape is planting a link
to `/etc` then writing "through" it on the next entry), archive mode bits
ignored (a setuid bit in an uploaded tarball would be a privilege-escalation
primitive), and a per-entry size cap (a full disk takes down every app, not
just the one being deployed).

## Observing an app without storing anything

Two commands. No time series, no job, no table - a series database that has to
be administered, pruned and backed up to answer two fixed questions costs more
than the answers.

```bash
bay status --json            # up, restarts, traffic, backup freshness
bay logs lore/production --since 15m --grep 'ECONN' --json
```

`bay logs`' primary reader is an agent over SSH, not an eyeball, hence `--json`,
`--since` and `--grep` (a regular expression). Entries come from the app
container's log, capped at three files of 10 MB.

⚠️ `--since` filters every line: one with no timestamp of its own takes Docker's.
Both filters run on the client over the last `-n` lines (200 by default, 2000 at
most), so widen `-n` for a longer window.

### The same two answers, on a page

A Bay connected to Lore pushes what `bay status --json` computes, on its
report interval and after every command that changes something, and Lore
renders it at `/:projectSlug/hosts/:hostSlug`. `computeStatus` is one function with two
callers for that reason: a second copy of the backup-staleness rule would
drift invisibly, since each copy looks right on its own.

**No time series was added.** The console reads the LATEST frame, stored as
one row per host and replaced on every push, which is the same "no table to
prune" position as above rather than an exception to it. The CPU and memory
chart is the one series, it is off by default, and what it stores is a mean
that discloses its own sampling.

Nothing here makes the CLI a second-class reader: the host is still fully
operable over SSH with no Lore at all, and `bay logs` still answers on the
machine. What the console adds is the reconciliation, which is the one
question a host cannot answer alone: the machine reports `(app, env)` and
knows nothing about projects, so "an instance Lore expects here that is not
running" only exists where both sides are visible.

### Application metrics are deliberately absent

A `bay top` reading the Prometheus `/metrics` of `alepha/server/metrics` existed
and was removed: that module is opt-in and none of the deployed apps imported
it, so the feature worked on zero apps out of two and an example had to be
deployed on purpose to see it run at all.

Two observations that will decide the retry:

1. **Bay is already in the right place to count.** The proxy sees every request
   with its status code, and the cgroup gives memory, CPU and restarts. Req/s,
   err/s and _client-observed_ latency therefore ask nothing of the app, and
   would work for all of them - non-Alepha included.
2. **What only the app can say**: event-loop lag (the best early signal of a
   Node app about to fall over, and invisible from outside), the heap/RSS
   distinction, and business metrics.

⚠️ **The console does not change either observation, and it is not the retry.**
It renders what the cgroup and the proxy already give - memory, restarts, last
request, backup freshness - which is the first observation acted on, not the
second answered. Event-loop lag is still invisible from outside a process; a
heap figure is still something only the runtime holds; a business metric is
still the app's to define. What moved is the premise the removal rested on:
there is a consumer now, so a number worth computing has somewhere to be
read.

When the rest returns it will not be by re-parsing Prometheus text; it will be
an `@alepha/telemetry` built on OpenTelemetry, and it will report from inside
the app rather than being guessed at from outside it.
