# Installing Bay on a host

Bay is a single static Go binary plus a data directory. Installing it is four steps; **granting a
human or a CI job the right to deploy is a fifth, and it is the one people miss.** Three separate
failures on a first real deploy all came from that fifth step, so it has its own section below.

This guide describes a Linux host reached over SSH, which is the only remote surface Bay has:
the Alepha CLI (`alepha deploy`, `alepha infra ...`) drives your own `ssh` binary and talks to Bay's
control socket on the other side.
There is no admin panel and no inbound control port.

## 0. Docker

Bay runs every app in a container, so the host needs **Docker Engine 25 or newer** (Engine API
1.44) with the **compose plugin**, on **cgroup v2**. `install.sh` installs Docker through
get.docker.com when it is missing (`BAY_INSTALL_DOCKER=no` makes it stop instead), and refuses an
older one. Check a host before the first start with:

```bash
sudo bay doctor
```

One line per check (Docker reachable and recent, cgroup v2, compose, ports 80 and 443, free disk),
exit status 1 when any fails. Once Bay runs it holds ports 80 and 443, and the doctor accepts that
when it finds the socket, which it does at `/run/bay/control.sock` on a host set up this way.

⚠️ **The Docker socket is root-equivalent**, like Bay's own control socket: whoever can talk to it
can start a privileged container and own the host. Bay reaches it as root and never exposes it;
add a human to the `docker` group only if you would give them root.

## 1. Build the binary

Bay is `CGO_ENABLED=0`, so it cross-compiles to a static binary from any machine — including a Mac,
for a Linux host:

```bash
GOOS=linux GOARCH=amd64 CGO_ENABLED=0 go build -o bay ./cmd/bay
```

Check the host's architecture first (`uname -m`): `x86_64` is `GOARCH=amd64`, `aarch64` is
`GOARCH=arm64`. A binary built for the wrong one fails with `cannot execute binary file`.

## 2. Put it on the host

```bash
scp bay root@HOST:/opt/bay/bin/bay
```

The layout the rest of this guide assumes:

| Path                    | What it is                                                  |
| ----------------------- | ----------------------------------------------------------- |
| `/opt/bay/bin/bay`      | the binary                                                  |
| `/opt/bay/data`         | `--root`: app releases, state, per-app `.env`, SQLite files |
| `/run/bay/control.sock` | the control socket, created at startup                      |

`/opt/bay/data` is the only directory that must survive an upgrade. It holds every app's releases
and durable state.

Apps run in containers and see their own files through bind mounts, so the data root can be `0700`
(the installer sets it): nothing but root ever lists or traverses it on the host. Each archive app
runs as its own uid (20000 and up), and Bay hands that uid the app's writable directories. Keep the
data root on a filesystem Docker can bind-mount; `/opt/bay/data` is the guide's choice over the
`./bay-data` default.

## 3. Run it under systemd

```ini
# /etc/systemd/system/bay.service
[Unit]
Description=Bay — Alepha application server
After=network-online.target docker.service
Wants=network-online.target

[Service]
Type=simple
# Bay IS the reverse proxy: if it dies, every hosted app goes dark. Always come
# back, and come back fast.
Restart=always
RestartSec=2
WorkingDirectory=/opt/bay
RuntimeDirectory=bay
RuntimeDirectoryMode=0755
ExecStart=/opt/bay/bin/bay serve \
  --root /opt/bay/data \
  --base-domain bay.example.com \
  --addr :80 \
  --tls --tls-addr :443 \
  --acme-email you@example.com \
  --control-socket /run/bay/control.sock

[Install]
WantedBy=multi-user.target
```

`RuntimeDirectory=bay` has systemd create `/run/bay` on start and remove it on stop; Bay creates the
directory itself when it is missing. Ports 80 and 443 both matter even if you only serve HTTPS:
ACME's HTTP-01 challenge answers on 80.

With `--tls`, port 80 answers that challenge first and then sends every other request for a
registered domain to HTTPS with a `308`, path and query kept (and the `--tls-addr` port, when it is
not 443). A host no app is registered for keeps its `404`. Without `--tls`, port 80 serves the apps
as before.

⚠️ **Behind a Cloudflare proxy, use SSL mode Full (strict), never Flexible.** Flexible talks plain
HTTP to the origin, so every request lands on port 80, is redirected to HTTPS, and comes back to
port 80 again: the browser reports "too many redirects" and Bay's logs show nothing wrong. Full
(strict) talks HTTPS to 443, and Bay's real certificates are what make strict possible.

```bash
systemctl daemon-reload && systemctl enable --now bay
```

## 4. Check it came up

```bash
bay status
```

As root that should print the hosted apps (none yet, on a fresh install).

`bay` looks for the socket at `./bay-data/control.sock`, then at `/run/bay/control.sock`, the unit
above, so a client command on this host needs no flag. A unit with other paths is told with
`export BAY_SOCKET=...` for a session or `--control-socket` for one command.

## 5. Grant a user the right to deploy — the step that bites

Everything above leaves a Bay that only **root** can drive. A deploy over SSH runs as an ordinary
user, and it needs two things root never did. Both failures are silent about their real cause until
you know to look.

### 5a. The `bay-control` group exists, and starts empty

At startup Bay creates a system group (`bay-control` by default, `--control-group` to change it),
chowns the socket to it and sets mode `0660` — so the socket is `root:bay-control`, and **nobody but
root can reach it until you add someone**. Bay creates the group; adding members is yours.

```bash
sudo usermod -aG bay-control ubuntu
```

Group membership is read at login, so an **existing SSH session keeps the old groups**. Open a new
one. If your `~/.ssh/config` uses `ControlMaster`/`ControlPersist`, the multiplexed connection is
reused too and hides the change — close it with `ssh -O exit HOST` first.

Without this, the symptom is:

```
error: control api unreachable (is `bay serve` running?):
  dial unix /run/bay/control.sock: connect: permission denied
```

Note the message blames `bay serve` for being down. It is running; you simply cannot reach it.

### 5b. `bay` must be on the _non-interactive_ PATH

The Alepha CLI runs its commands as `ssh HOST bay ...`, which starts a **non-interactive** shell.
That shell reads neither `~/.profile` nor `~/.bashrc`'s interactive section, so a PATH exported there
does not apply. Put the binary somewhere already on the default PATH:

```bash
sudo ln -s /opt/bay/bin/bay /usr/local/bin/bay
```

Without this:

```
Signed in to HOST, but `bay` is not on that user's PATH.
  (bash: line 1: bay: command not found)
```

### 5c. Verify both at once

```bash
ssh HOST 'groups; command -v bay; bay status'
```

You want `bay-control` in the groups, a path for `bay`, and real app output — not a permission error.

## 6. Point a project at it

In the deploying project's `alepha.config.ts`:

```typescript
import { defineConfig } from "alepha/cli/config";
import { bay, infra } from "alepha/cli/infra";

export default defineConfig({
  plugins: [
    infra({
      environments: {
        production: bay({
          host: "bay-prod",
          socket: "/run/bay/control.sock",
        }),
      },
    }),
  ],
});
```

`host` is an SSH destination handed verbatim to your `ssh`, so a `~/.ssh/config` alias is the best
value — it carries the port, identity file and any jump host, none of which this config has fields
for. `$BAY_HOST` overrides it.

**Do not point `host` at the app's public domain if that domain sits behind a CDN.** A proxied
record resolves to the CDN's addresses, which serve HTTP and not SSH, and the connection simply
fails. Use the machine's own name, its address, or an alias.

`socket` is required whenever `--root` is not `./bay-data` under the deploying user's home. The
adapter's default guess is `<root>/control.sock` resolved from `$HOME` — an SSH command's shell
starts there — so every `--root /opt/bay/data` install needs the path spelled out. It must be
absolute.

To set this app's own backup schedule and retention, add `backup` to the environment. It is sent
with each deploy as `bay deploy --backup-policy`, and overrides the host's defaults
(`bay config backup`) for this app only:

```typescript
production: bay({
  host: "bay-prod",
  socket: "/run/bay/control.sock",
  backup: {
    enabled: true,
    schedule: { every: "6h", timezone: "Europe/Paris" },
    onDeploy: true,
    retention: { keep: 10, daily: 7, weekly: 4, monthly: 6 },
  },
}),
```

The bucket and its keys stay on the host (`bay config s3:backups`, and `bay config s3:apps` for a
per-app key): an app chooses when and how many, never where. What is
backed up is always the SQLite databases under the app's `data/`. The fields and their bounds are in
the [README's backup policy section](README.md).

Then, from the project:

```bash
alepha infra status -e production
```

## 6b. Connect it to Lore (optional)

A Bay can dial a Lore instance and hold a websocket open, so a command queued in Lore arrives the
instant it is queued, and what the machine is running shows on a page. Nothing listens for it: the
machine dials OUT, there is no inbound port, and the secret it dials with authenticates the machine
and grants nothing on this host.

**A fresh server, in one line.** With `LORE_URL` and `LORE_ESTATE_SECRET` set, `install.sh` does
steps 2 to 4 and this one: it installs the binary, writes the unit of step 3 (unless one exists,
`--addr :80 --tls --tls-addr :443`, plus `BAY_BASE_DOMAIN` and `BAY_ACME_EMAIL` when set), starts it,
waits up to 30 s for `state.json` and the control socket, and runs `bay connector set`. It never
prints the secret. Without systemd it installs the binary and stops with the two commands to run.

```bash
curl -sSL https://alepha.dev/bay/install.sh \
  | sudo LORE_URL=https://lore.example.com LORE_ESTATE_SECRET=est_... sh
```

`lore host add <slug> --allow-deploys --output json` prints the secret for a script, and
`lore host wait <slug>` blocks until the machine is online. Step 5 is still yours.

By hand, on a host already running Bay: create a **host** in a project's **Settings ▸ Apps ▸ Hosts** on Lore. The
secret is shown once. Then, on the host, as root:

```bash
sudo bay connector set https://lore.example.com est_...
sudo bay connector show
```

`set` stores the sink and the secret at mode 0600 beside `state.json` and tells the running
`bay serve` over the control socket to re-read them, so nothing restarts. Those files are under the
`0700` data root, so a member of the control group cannot run these commands. Without the socket
(found at `/run/bay/control.sock` for the unit above) `bay serve` is not told, and a host enrolling
for the first time dials nothing until its next restart. `show` prints the sink, the host Lore named and whether
the connection is up; it never prints the secret. `clear` forgets both and the machine dials nobody
again. The secret is a command-line argument, so `ps` shows it while `set` runs and the shell
history keeps it: clear that entry.

### What the machine will do, and nothing else

What Lore may make the machine do is a **closed vocabulary of thirteen verbs**, each naming one instance
or stack environment, or, for `upgrade`, the machine's own Bay. `deploy` and `stack-deploy` create what they name; the others refuse an
instance this Bay does not run:

| verb            | what it does                                                                                                                             |
| --------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| `restart`       | blue/green, as a deploy replaces a running app; a Compose service restarts in place. Refused for an app that is not running: use `start` |
| `deploy`        | an artifact named by DIGEST, which the machine pulls and verifies before anything touches disk                                           |
| `stop`          | out of service and disabled, so it stays down through a reboot and a Bay upgrade                                                         |
| `start`         | back into service, clearing that intent. A no-op on an app already running, never a restart                                              |
| `backup`        | the same snapshot the schedule takes, now. Refused for an app with no database Bay owns                                                  |
| `logs`          | a tail, uploaded back to Lore. A READ, so it answers during a deploy rather than queueing behind it                                      |
| `stack-deploy`  | a stack bundle named by DIGEST, pulled and verified like an artifact, then applied as a revision                                         |
| `backups-list`  | the instance's backups in the bucket, newest first, uploaded back to Lore                                                                |
| `backup-verify` | downloads a backup (the newest by default) and checks it as a restore would, without touching the app                                    |
| `target-probe`  | checks the S3 bucket now and reports whether it answers                                                                                  |
| `backup-policy` | sets or clears the instance's operator backup policy, which wins over the app's and the host's                                           |
| `restore`       | brings a backup back (by key, by time, or from another instance); needs a reason unless it is a dry run                                  |
| `upgrade`       | replaces Bay's own binary with a newer release, named by its version, and hands over to it (step 7). Never an older version              |

Deploys stay refused until the host's owner allows them on the host, and the machine honours
that switch on its own side too.

⚠️ **This list is a security boundary, not a menu.** It is all that Lore, or whoever controls Lore,
can ask of this machine. Every verb names an instance and takes no path, no shell command and no
argument list; `logs` carries a line count, a window and a pattern, all bounded and validated.
`backup-policy` carries a policy checked like `bay backup config`'s, and `restore` a backup key or a
time, the instance to restore from and a reason; both are held to the same switch as `deploy`, Lore
refuses them while the machine is offline rather than queueing them, and a restore first backs up what it replaces (and says so when it could not).
`upgrade` carries a version and nothing else: no address, no path and no checksum come from Lore, the
release is fetched from the repository the installer uses, and a version older than the one running
is refused, so a Lore that was taken over cannot put a host back on an old release. It is held to the
deploy switch too. Adding a verb widens what a
compromised Lore is worth, so it is a decision about that, not a feature.

The secret points the other way. It is on the host in cleartext, and it is the bearer the machine
shows Lore when it dials, so whoever holds it can pose as this machine to Lore, down to pulling the
artifacts and secret sets of the commands queued for it. It sends no command to the host.

`stack-deploy` is the one verb that runs a compose file, which is to say containers of the
bundle's choosing: allowing deploys on a host is trusting Lore with the host. It is held to the
same switch as `deploy`, it takes a digest and a revision number and nothing else, and a bundle goes
through the checks of any compose file, and only those: no bind mount outside its own directory and
no Docker socket, but `devices`, `cap_add` and `security_opt` pass, and `x-lore.tcp: N` opens public
port N. Stack members are addressed by the existing verbs, as the
instance `<stack>.<service>`: `restart` and `start` on a Compose service go through Compose, and
`deploy` on an app service is the ordinary artifact deploy. Exec into a container is not a verb
and never will be; it takes SSH.

A Lore stack-deploy also carries the environment's routes and base domain, which replace the
ones set with `bay stack route`, and pulls the project's registry credentials by command id
(`/estates/commands/<id>/registries`), the way the secret set comes down: never in the frame
Lore stores. A host Lore no longer names is forgotten. When the revision is applied, the machine
uploads what it did (revision, plan, digests) to `/estates/commands/<id>/outcome` before acking.

### After enrolment: the console

Once the machine has said hello, `/<project>/hosts/<host>` in Lore is what an operator reads: the host's
memory, disk and load, every instance with its state, release, memory, restarts and backup
freshness, and the commands anyone has queued with what came back. Its Apps table also answers the
one question this host cannot answer alone - an instance Lore expects here that the machine did not
report is a failed deploy or a removed unit, and nothing else notices.

The console is a second door, never the only one. Every verb above has a CLI equivalent, `bay logs`
still answers on the machine, and a host that never enrols is fully operable over SSH.

Rotating the secret on Lore refuses the machine on its next dial; run `set` again with the new
one. Deleting the host does the same for good. `http://` is accepted for a loopback sink only,
so a secret never crosses a network in clear.

## 7. Upgrading Bay

Bay replaces itself without closing a port: the running process hands its listening sockets to the
new one, serves until the new one is ready, then drains and leaves. Apps keep running, since a Bay
that starts adopts every container that is already the one it would create; an app whose container
the new version would build differently restarts once. A new version that exits, or is not ready
within 60 seconds, is stopped and the old one carries on, with the reason in `journalctl -u bay`.
`/opt/bay/data` is untouched.

systemd has to follow Bay from one process to the next, which takes two settings. Put them in a
drop-in beside the unit of step 3:

```ini
# /etc/systemd/system/bay.service.d/handoff.conf
[Service]
PIDFile=/run/bay/bay.pid
ExecReload=/bin/kill -HUP $MAINPID
```

```bash
systemctl daemon-reload && systemctl restart bay
sudo bay doctor   # its `handoff` line says ok
```

The installer writes that file itself on a host with no unit yet, and on one that has a unit when
run with `BAY_UPDATE_UNIT=yes`. From then on:

```bash
# A binary you built: replace it, then hand over to it.
sudo install -m 0755 bay /opt/bay/bin/bay && sudo systemctl reload bay

# A release, by its version. Also the way back to an older one.
curl -sSL https://alepha.dev/bay/install.sh | sudo BAY_VERSION=0.40.0 sh
```

On a host connected to Lore (step 6b), the host's page has an **Upgrade Bay** button when a newer
release exists, and `lore host upgrade <host>` does the same. Bay fetches the release, checks it
against its `SHA256SUMS`, keeps the binary it replaces as `bay.previous`, and hands over. It takes
that command only on a host that accepts deploys, only towards a newer version (going back is the
installer line above, on the machine), and only with the drop-in in place: otherwise it answers
with the command to run here.

Without the drop-in, Bay refuses `systemctl reload` (systemd would stop the new process and start
Bay again), and `systemctl restart bay` still works, closing the ports for the second or two it
takes. A Bay started outside systemd is upgraded by hand.

**Keep the host's Bay at least as new as the `alepha` CLI deploying to it.** The CLI streams the
deploy artifact to `bay deploy -`, reading it from stdin; a Bay predating that support tries to open
a file literally named `-`:

```
Signed in to HOST, but its `bay` is too old to read the deploy artifact from stdin —
  it tried to open a file literally named "-". Upgrade `bay` on the host.
  (error: open -: no such file or directory)
```

A Bay predating `--secrets-file` is the second version gate. `alepha deploy` stages the app's
declared secrets to a 0600 file on this host and hands `bay deploy` its path, so that Bay can merge
them before the release is swapped in. A Bay that does not know the flag refuses it:

```
Signed in to HOST, but its `bay` does not know `--secrets-file`, so this app's secrets
  have nowhere to go. Upgrade `bay` on the host. Nothing was deployed — the release
  that was serving still is. (error: unknown flag "--secrets-file")
```

**Nothing lands.** The flag is refused while the artifact is still on stdin, so no release is
unpacked, `current` is not moved, and the app that was serving keeps serving. Upgrade the binary and
re-run `alepha deploy`. (The CLI removes the staged secrets file itself when a deploy fails this
way — see below.)

A project with nothing to send never reaches this and keeps deploying to an old Bay unchanged — an
app that declares no `$env` keys, or whose declared keys are set neither in `.env.<env>` nor in the
deploying environment. Static sites are skipped outright, having no process to configure.

A Bay predating `bay env` is a third, softer gate: `alepha infra status` reads back which
variables are configured with `bay env list`, and an older Bay prints its usage banner instead. That
one affects reporting only, never a deploy.

**Do not add `PrivateTmp=yes` to `bay.service`.** The staged secrets file is written to `/tmp` by the
deploying user and read by Bay as root; a private `/tmp` makes those two different directories and
every deploy carrying secrets fails with `no secrets file at /tmp/…`. The error names this cause.

`bay --version` prints `dev` for a plain `go build`, so it will not tell you how old an installed
binary is. Its mtime (`ls -l /opt/bay/bin/bay`) is the practical answer.

## Setting an app's environment by hand

For changing a **running** app's configuration without redeploying it. (A deploy delivers its own
secrets through `--secrets-file`, above, so that they are in place before the process starts; this is
the other door, for afterwards.) Values are read from stdin — never from the command line, where an
argument is visible in `ps` to every user on the machine and is kept in the shell's history:

```bash
bay env set myapp/production -   <<'ENV'
STRIPE_KEY=sk_live_…
MAILER_DSN=smtp://…
ENV

bay env list myapp/production    # which variables are set, by NAME only
```

Keys Bay writes itself (`NODE_ENV`, `APP_SECRET`, `DATABASE_URL`, `SERVER_PORT`, `SERVER_HOST`,
`APP_NAME`, `DATA_DIR`, `STORAGE_PATH`, `S3_*`) are **refused**, naming the key. `APP_SECRET` is the reason: it is generated
once per instance and never regenerated, because a new value signs every user out and the one it
replaced is gone. A rebuilt host gets it back from the app's snapshot, or from Lore; never from a
push. `bay secret replace <name/env> APP_SECRET -` (the key on stdin, confirmed) is the one deliberate
way to set it, and signs every session out.

Anything whose value actually changes restarts the app — an environment variable the running process
never sees has not been set. An identical push writes nothing and restarts nothing.

## Taking an app out of service

```bash
bay stop  myapp/production    # down, and stays down
bay start myapp/production    # back
```

⚠️ **`bay stop` is durable, and that is the whole point of it.** The intent is written to
`state.json` AND the container's restart policy is switched off, so the app survives neither a host
reboot nor a Bay upgrade in a running state. Either half alone is a bug that only appears hours
later: the record without the policy change lets Docker start the container again when the daemon
restarts, and the policy change without the record lets Bay's own boot loop start it again on the
next upgrade.

The way back is `bay start`, or a deploy. A deploy is an instruction to run this release, so it
clears the intent unconditionally: every other runtime-owned field is carried forward across a
deploy and this one is deliberately not.

`restart` on a stopped app is **refused**, naming `start`. Whoever stopped it owns that decision,
and a restart is not the command that reverses it. `start` on an app that is already running is a
no-op success rather than a restart in disguise, because starting recreates the container and would
bounce production for a click that asked for nothing.

Both verbs are also in the connector's vocabulary (section 6b), so a stop asked for from Lore's
console is the same stop, with the same durability.

## Diagnosing a failed deploy

The Alepha CLI's pre-flight distinguishes these for you, so read its message before digging:

| Message                                     | Fix                                                                                                        |
| ------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| `bay` is not on that user's PATH            | §5b — symlink into `/usr/local/bin`                                                                        |
| `connect: permission denied` on the socket  | §5a — add the user to `bay-control`, then reconnect                                                        |
| too old to read the artifact from stdin     | §7 — upgrade the host binary                                                                               |
| `bay` does not know `--secrets-file`        | §7 — upgrade the host binary; nothing was deployed                                                         |
| `bay` does not know the command it was sent | §7: upgrade the host binary; any subcommand an older host lacks (`env`, behind `infra status`, among them) |
| `no secrets file at /tmp/…`                 | §7 — remove `PrivateTmp=` from `bay.service`                                                               |
| `control api unreachable` as root           | Bay really is down: `systemctl status bay`                                                                 |
