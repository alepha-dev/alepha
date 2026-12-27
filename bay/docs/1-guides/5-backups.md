# Backups

Bay backs up every app's SQLite databases to a bucket or a folder on another
disk: on a schedule, before a deploy when asked, and by hand. Each backup is
checked before it is kept, old ones are pruned by a retention policy, and an
app redeployed onto an empty machine gets its newest backup back before it
starts.

**Backups cover the databases and the key they were sealed with, and nothing
else.** Uploads and the rest of `.env` are never archived, and
`bay apps backup <app>` names what is left out. A backup system's worst
failure is somebody believing it covers more than it does.

| Data                         | Covered                 | How it survives the host                                                                                    |
| ---------------------------- | ----------------------- | ----------------------------------------------------------------------------------------------------------- |
| the app's SQLite files       | yes                     | backups in the target, every SQLite file under the app's `data/`                                            |
| `APP_SECRET`                 | yes, with the databases | each backup carries it; a machine connected to Lore also gets it from Lore. [See below](#the-signing-key)  |
| `storage/` (uploads)         | no                      | `apps:storage` + `bay apps storage migrate`: [uploads live in a bucket](#moving-uploads-to-a-bucket)         |
| the rest of `.env`           | with `hostRecipient`    | [Host backups](#host-backups) encrypt `.env`, `config.json`, `state.json`, stacks and `ingress/` to an age key |
| a stack service              | when it declares a hook | `x-lore.backup` (scheduled under the same policy layers), see [Stacks](/bay/docs/guides-stacks#backups-and-volumes) |
| an image app, a static site  | nothing to back up      | Bay provisions no database for them: keep state in a stack service or a bucket                               |

## Where backups go

Backups are configured with `bay set`, under `apps:backup` (see
[Configuration](/bay/docs/guides-installation#configuration)). For an
S3-compatible bucket, such as R2:

```bash
bay set apps:backup:endpoint https://<account>.r2.cloudflarestorage.com
bay set apps:backup:bucket bay-backups
bay set apps:backup:accessKeyId <key id>
echo "$SECRET" | bay set apps:backup:secretAccessKey -
bay set apps:backup:enabled true
bay doctor
```

`-` reads the value from stdin, out of the process table. `bay get` masks both
keys unless `--reveal`. `apps:backup:prefix` is `apps` and
`apps:backup:region` is `auto` (right for R2) by default. Every change is
validated and a running Bay applies it at once, with no restart.

`apps:backup:enabled` turns the **schedule** on (off by default): with a
target set and the schedule off, `bay apps backup <app> --now` still works,
and `bay doctor` warns. With no target at all, `bay doctor` warns that the
databases exist only on this disk.

⚠️ **Manifest signing key & key rotation.** Each backup's manifest is signed
with an HMAC-SHA256 key, and a restore refuses any backup it cannot verify.
On an S3 target, when `apps:backup:signingKey` is unset, Bay derives the
signing key from `apps:backup:secretAccessKey` (so changing the bucket key
orphans every backup written before the change, and `bay doctor` warns until
you pin it).

To decouple manifest verification from the bucket key—and before rotating
`apps:backup:accessKeyId` / `apps:backup:secretAccessKey`:

```bash
bay set apps:backup:signingKey --pin
bay get apps:backup:signingKey --reveal   # copy into your password manager
```

`--pin` stores the current derived 64-character hex key in
`apps:backup:signingKey` (masked by `bay get` unless `--reveal`, and kept
local across Lore config pushes). Once pinned, every existing backup keeps
verifying when you swap in a new bucket key:

```bash
bay set apps:backup:accessKeyId <new key id>
echo "$NEW_SECRET" | bay set apps:backup:secretAccessKey -
```

A new machine restoring from the bucket needs the same `apps:backup:signingKey`
(or the original `secretAccessKey` if backups were never pinned): keep the
pinned signing key off the host.

**Two credentials.** Uploads go to their own bucket, `apps:storage`, whose key
is written into the `.env` of every app moved there. Bay refuses an
`apps:storage:accessKeyId` equal to the backups' one, since any app holding it
could delete every backup, and refuses the two sharing a bucket under
overlapping prefixes. Scope the backup key to the backup bucket alone.

**One prefix per machine.** Bay refuses to back up an instance whose folder in
the target holds backups another machine wrote: two machines writing one
instance name would prune each other's. Restoring from those backups on the
new machine hands the folder over to it; otherwise give one machine another
`apps:backup:prefix`.

### A folder instead of a bucket

A machine with no bucket, such as a home server, backs up to a folder on
another disk: a second drive, or a NAS mounted on the host.

```bash
bay set apps:backup:target dir
bay set apps:backup:path /mnt/backup/bay
bay set apps:backup:enabled true
bay doctor
```

Everything on this page works the same with a folder: the schedule, the
policies and retention, restores, and the `APP_SECRET` carried in each backup.
The folder holds the same layout a bucket would, and every file lands under a
temporary name before it is renamed into place, so a crash never leaves half a
backup that looks whole.

**The folder must be on another filesystem than the apps' data.** A backup
that dies with the disk it backs up is not one. `apps:backup:path` must be
absolute, Bay refuses one that overlaps `apps:dataDir`, and `bay doctor` fails
while the folder sits on the same filesystem as the data (mount the other disk
first). It also reports the free space left there.

The manifests are signed with a key Bay mints in the folder itself,
`.bay-backup-key` (mode `0600`): moving the disk to a new machine is all a
restore there needs. Keep the folder readable by the Bay user only, as you
would a bucket: whoever reads it reads the databases.

`apps:backup:target` is `s3` unless set: one target per machine.

## What a backup is

Each backup of an app:

1. finds every SQLite file under the app's `data/`, skipping hidden files and
   symbolic links;
2. copies each one hot with `VACUUM INTO`, while the app keeps writing, and
   checks the copy with `PRAGMA integrity_check`;
3. gzips and uploads each copy under
   `<prefix>/<name>-<env>/db/<stamp>[-<tag>]/files/`, with the app's
   `APP_SECRET` beside them as `app-secret`;
4. writes `manifest.json` last, signed, with each file's checksum, size,
   table count and largest tables. A folder with no manifest is an upload
   that did not finish, and is never restored;
5. applies the retention policy.

A backup that looks unlike the one before (a database gone, one that shrank
by half or more, a table emptied, an integrity failure) is logged and reported
as an anomaly, beside the backup itself.

A backup is compressed, not encrypted: whoever reads the target reads the
databases, and the `APP_SECRET` beside them, which signs the app's sessions
and seals its MFA secrets. **Read access to the backups is as sensitive as
access to the host.**

## The schedule

Bay looks once a minute for apps whose backup is due. The schedule is a
five-field cron, `apps:backup:schedule`, `0 3 * * *` by default, read in the
machine's local time. A due app with no database yet is skipped. A failed
scheduled backup is retried after 1 minute, then 5, then every 15 until one
succeeds.

```bash
bay apps backup myapp/production
```

shows the target and whether it answers, the policy in force, the last backup,
a failure in a row with its reason, a [held restore](#disaster-recovery), and
what the backups leave out. A backup is stale once it is older than **twice**
the schedule's interval, so a run that starts a minute late does not alarm
anyone. A machine connected to Lore reports the same to it after every backup.

## Policies

**Each app has a backup policy**, resolved from four layers, lowest first:

| Layer     | Set by                                                                      |
| --------- | --------------------------------------------------------------------------- |
| built-in  | Bay: schedule off, `0 3 * * *`, keep 14, 5 pre-deploy, restore test every 7 days |
| global    | `apps:backup:enabled`, `apps:backup:schedule` and `apps:backup:policy`      |
| app       | the deploy: `bay apps deploy --backup-policy '<json>'` (or `x-lore.backup.policy` on a stack service) |
| operator  | `bay apps backup <app> --policy '<json>'` (or `bay stacks backup <stack> <service> --policy '<json>'`), kept across deploys |

A layer sets only what it names; the rest comes from below. `--policy -`
reads the JSON from stdin, and `--policy clear` removes the operator layer. A
deploy that sends no policy leaves the app layer as it was. `alepha deploy`
sends the environment's `backup` option as `--backup-policy`.

```json
{
  "enabled": true,
  "schedule": { "every": "6h" },
  "onDeploy": true,
  "retention": {
    "keep": 7,
    "daily": 14,
    "weekly": 8,
    "monthly": 12,
    "maxAge": "400d",
    "timezone": "Europe/Paris"
  },
  "verify": "7d"
}
```

| Field                     | Meaning                                                                                       |
| ------------------------- | --------------------------------------------------------------------------------------------- |
| `enabled`                 | the schedule on or off; off, `--now` still works                                              |
| `schedule`                | `{cron: "..."}` or `{every: "6h"}` (at least `5m`), not both. A layer that sets one replaces the whole schedule below it |
| `onDeploy`                | a backup tagged `pre-deploy` before each deploy of an app that has a database                 |
| `retention.keep`          | the newest N backups                                                                          |
| `retention.hourly` … `yearly` | the newest backup of each of the last N hours, days, ISO weeks, months, years that have one (`hourly`, `daily`, `weekly`, `monthly`, `yearly`) |
| `retention.maxAge`        | nothing older than this (at least `1d`), tagged backups excepted                              |
| `retention.keepPreDeploy` | how many `pre-deploy` backups to keep, apart from the rules above (5 by default)              |
| `retention.keepTagged`    | keep every backup with any other tag forever (on by default)                                  |
| `retention.timezone`      | where hours, days and weeks begin (UTC by default)                                            |
| `prune`                   | `bay` (the default), or `lifecycle`: Bay deletes nothing and the bucket's own expiry rules do |
| `verify`                  | how often the [restore test](#testing-a-restore) runs (at least `1h`), or `off`               |

A field Bay does not know is refused, as is a malformed value, naming it, so
a policy never reads as doing more than it does. A policy that keeps nothing
under any rule keeps every backup.

**A failed pre-deploy backup fails the deploy**, and nothing is deployed: the
point of the backup is a way back from that very deploy.

## Retention

After each backup, Bay deletes what no rule keeps. The newest backup is always
kept, and when it is under half the size of the largest of the last 30 days,
the newest backup of normal size is kept too, so an emptied database never
pushes the real data out. An unfinished upload is deleted once it is older
than the oldest backup kept and has been abandoned long enough.

When a bucket lock (such as an R2 Bucket Lock retention rule) refuses deletion
with `ObjectLockedByBucketPolicy`, Bay deletes manifests first, skips the
locked backup without deleting its data or failing the backup, and retries on
a later run once the lock expires.

```bash
bay apps backup myapp/production --plan     # what each rule keeps, what the next prune deletes, and why
bay apps backup myapp/production --list     # every backup, newest first
```

## By hand

```bash
bay apps backup  myapp/production --now                   # take one now
bay apps backup  myapp/production --now --tag before-v2   # a tagged one, kept past retention
bay apps restore myapp/production                         # the newest
bay apps restore myapp/production --key 20261101T030000Z  # this one, by folder or key
bay apps restore myapp/production --at 2026-10-30T14:00:00Z
```

A tag is lowercase letters, digits and single hyphens, 40 characters at most.

## Restoring a point in time

`bay apps restore <app>` puts the newest backup back; `--key` names one, by
its folder (`20261101T030000Z`, with its tag if it has one) or its full key,
and `--at` takes the newest at or before an ISO date and time. A key must be a
backup of the instance being restored.

`--dry-run` downloads the backup, checks each file's checksum, the manifest's
signature and SQLite's integrity, and says what it holds, without stopping the
app.

A real restore is **destructive**: it replaces the live databases. So it:

1. backs up the live databases first, tagged `pre-restore` (kept like any
   tagged backup). If that backup fails, nothing is restored;
2. stops the app, installs every database of the backup, all or none, and
   starts it again. Each replaced file is not deleted but set aside beside
   it, as `<file>.before-restore-<stamp>` (with its `-wal` and `-shm`);
3. names the databases present that the backup does not hold, which it
   leaves as they are.

So a restore of the wrong point can be undone from the target, or by hand
from the files set aside. `--reason` records why.

## Testing a restore

`bay apps backup <app> --verify` is the restore test: it downloads the newest
backup and checks it as a dry run does, without touching the app. The
policy's `verify` (7 days by default) runs it on its own, after the
scheduled backups. The last result shows in `bay apps backup <app>` and in
Lore.

## Disaster recovery

When a deploy creates an app's database, because the machine is new or its
disk was lost, and a backup of that app exists, Bay **restores the newest one
before the app starts**. It never does so over an existing database.

So recovering from a lost host is:

1. [Install Bay](/bay/docs/guides-installation) on a new machine.
2. Set the same backup target, with the same secret key (or mount the same
   disk), and the same `apps:storage` bucket.
3. Point DNS at the new machine, and deploy each app again
   (`alepha deploy`, or through Lore).

Each app comes back with its data as of its last backup, the `APP_SECRET`
that data was sealed with, the secrets the deploy carries, and its uploads
from the storage bucket. Without [Host backups](#host-backups)
(`apps:backup:hostRecipient`), the following do not come back automatically:

- **Values set with `bay apps env --set`.** Covered by [Host backups](#host-backups);
  otherwise set them again.
- **Uploads that were on the old host's disk only**, which is why
  [the last section](#moving-uploads-to-a-bucket) exists.
- **Stacks.** App auto-recovery covers apps only. Stack compose revisions,
  variables, and registries come back via `bay host restore` when
  [Host backups](#host-backups) are enabled; otherwise deploy the stack again
  (Lore sends its variables, routes and registry logins), then
  `bay stacks restore` each service.
- **The `APP_SECRET` of an app Bay does not back up** (one on its own
  non-SQLite `DATABASE_URL`, or with no database): covered by [Host backups](#host-backups)
  and by Lore on a linked machine.
- **Bay's own configuration**: `config.json`, `state.json`, and `ingress/`
  come back via `bay host restore` when [Host backups](#host-backups) are
  configured; otherwise set them again, `lore:token` included.

When the target cannot be read, or the restore fails, the deploy does not
fail: the app starts on an empty database, and the deploy says so with a
warning. That app's scheduled backups and its pruning are **held**, so the
backup it missed stays the newest, and `bay apps backup <app>` shows `HELD`.
End the hold one of two ways:

```bash
bay apps restore myapp/production             # bring the newest backup back
bay apps restore myapp/production --dismiss   # keep the database it has now
```

Bay holds only when a backup may exist: an app with no backup in the target,
or no target configured, starts empty and backs up as usual.

## The signing key

Bay mints an app's `APP_SECRET` on its first deploy. It signs sessions and
links, and the framework seals MFA secrets with it, so a database restored
under another key comes back broken: every user signed out, and every user
with MFA locked out.

So a backup carries the key, as an object of its own beside the databases
(`app-secret`; the manifest records only its SHA-256). A deploy never changes
the key of an instance that already has one. An instance without one gets:

1. **the key Lore holds for the app**, on a machine connected to Lore. Bay
   sends Lore the key each instance runs on at every deploy, so Lore's copy
   follows the machine;
2. otherwise a new key, minted, which **the backup restored into the new
   database then replaces**, since it is the key the restored rows were
   sealed with.

A restore by hand keeps the instance's current key, and warns when the backup
was sealed with another one. Two cases bring the backup's key instead: an
app whose restore was [held](#disaster-recovery), and `--with-key`:

```bash
bay apps restore myapp/production --key 20261101T030000Z --with-key
```

which signs every current session out. A backup of another instance never
brings its key. A backup taken without one leaves the current key, and says
so. To give an instance a new key, or one you kept somewhere, see
[`bay apps secret replace`](/bay/docs/guides-operating#replacing-the-signing-key).

`bay apps restore --dry-run` says whether a backup carries a key.

## Host backups

Bay can back up its own configuration and every secret on the host—encrypted
to an [age](https://age-encryption.org/) public key whose private identity
never touches the server. Both kinds of age key work: the post-quantum one
(`age1pq1...`) that `age-keygen` makes by default since age 1.4, and the
X25519 one (`age1...`) of `age-keygen -pq=false` or an older age. A hardware or
plugin key (`age1tag1...`, `age1yubikey1...`) is refused:

```bash
# On your workstation (store the private identity in your password manager):
age-keygen -o bay-host.key

# On the host (public key only, the "Public key" line age-keygen printed):
bay set apps:backup:hostRecipient age1pq1...
bay host backup --now
bay host backups
```

Each host backup packs `config.json`, `state.json`, every app's `.env` (never
`data/` or `releases/`), every stack directory (compose revisions, `.env`,
`registries.json`, `.owner`; excluding `.backups/` and temporary staging
folders), and regular files under `ingress/` (such as the cloudflared tunnel
token and Caddy certificates; skipping Unix sockets and symlinks).

Once scheduled backups are on (`sudo bay set apps:backup:enabled true`, off by
default), with a backup target set and `apps:enabled` on, host backups run daily
on `apps:backup:schedule` and automatically (debounced to 10 minutes) after
configuration, app `.env`, or stack changes. Setting `hostRecipient` alone
schedules nothing: only `bay host backup --now` then makes one. They are
stored under `<prefix>/host/<stamp>.tar.age` with a signed manifest
`<stamp>.tar.age.json`, and retained for **30 daily + 12 monthly** snapshots
with bucket-lock prune tolerance.

When `apps:backup:hostRecipient` is set, `bay apps backup` stops listing
`.env (secrets)` as uncovered and `bay doctor` (`apps.hostBackup`) reports the
host backup configuration.

### Restoring a host backup

`bay host restore` runs locally and **refuses while Bay is running** (so the
live daemon's `StateStore` cannot overwrite restored `state.json`). It writes
restored files with mode `0600` in `0700` directories, rejects path traversal
or non-regular tar entries, and resets missing-release apps in `state.json` so
`bay stacks deploy` brings services up cleanly while leaving app binaries
pending deployment.

It also **refuses to overwrite an existing `config.json` or `state.json`**
unless you pass `--force`. Bay writes `state.json` at every start, so any host
where it has started once needs the flag. `--force` replaces that host's
configuration and state with the backup's: check that you are on the right one.

To keep the age private identity off the VPS completely, decrypt on your
workstation and pipe the tar over SSH:

```bash
age -d -i bay-host.key host-backup.tar.age \
  | ssh new-host 'sudo bay host restore --force --file -'
```

Or decrypt directly on the host with
`sudo bay host restore --force --identity <file>` (with
`--file <local.tar.age>`, or fetching the verified newest backup from the
configured target when `--file` is omitted), then `shred -u` the identity file. Pause
scheduled backups (`sudo bay set apps:backup:enabled false`) before starting
Bay so scheduled dumps cannot run against an empty database before you restore
your stack services.

## Moving uploads to a bucket

An app that stores files ([`$storage`](/docs/guides-persistence-storage))
writes them under `storage/` on the host's disk. Those files exist in one
place, and `bay apps backup` names them as not covered. To move them, set the
storage bucket once per machine, with a key that is not the backups':

```bash
bay set apps:storage:endpoint https://<account>.r2.cloudflarestorage.com
bay set apps:storage:bucket bay-uploads
bay set apps:storage:accessKeyId <key id>
echo "$SECRET" | bay set apps:storage:secretAccessKey -
bay apps storage migrate myapp/production --dry-run   # what would move
bay apps storage migrate myapp/production
```

`migrate` copies the files to `<apps:storage:prefix>/<name>-<env>/` in the
bucket (`uploads` by default) while the app serves, then stops it, copies what
changed meanwhile, points its `.env` at the bucket, and starts it again, so
the app is down for the second pass only. The local copies are **kept** for
you to delete once you have checked the app.

Every app moved this way holds the same storage key, so any of them can read
and delete the others' uploads. Enable versioning on the bucket if you want
point-in-time recovery of uploads: object storage keeps the current blob, not
yesterday's.
