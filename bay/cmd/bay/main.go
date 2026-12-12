// Command bay is the Bay control plane: reverse proxy, app supervisor and
// control API in one binary.
//
// On Linux apps run as systemd units behind the runner interface; elsewhere
// (macOS, development) as plain child processes. TLS included: point --acme-ca
// at Pebble to exercise ACME without a domain.
package main

import (
	"bytes"
	"context"
	"crypto/x509"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net"
	"net/http"
	neturl "net/url"
	"os"
	"os/signal"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"syscall"
	"time"

	"github.com/alepha-dev/bay/internal/backup"
	"github.com/alepha-dev/bay/internal/backuppolicy"
	"github.com/alepha-dev/bay/internal/connector"
	"github.com/alepha-dev/bay/internal/control"
	"github.com/alepha-dev/bay/internal/deploy"
	"github.com/alepha-dev/bay/internal/frontdoor"
	"github.com/alepha-dev/bay/internal/health"
	"github.com/alepha-dev/bay/internal/manifest"
	"github.com/alepha-dev/bay/internal/naming"
	"github.com/alepha-dev/bay/internal/proxy"
	"github.com/alepha-dev/bay/internal/runner"
	"github.com/alepha-dev/bay/internal/schedule"
	"github.com/alepha-dev/bay/internal/stack"
	"github.com/alepha-dev/bay/internal/state"
	"github.com/alepha-dev/bay/internal/tlsconf"
	"github.com/cloudflare/tableflip"
)

const (
	defaultRoot      = "./bay-data"
	defaultProxyAddr = ":8080"
	defaultTLSAddr   = ":8443"
	// stopGrace is what an app gets to shut down cleanly, and it is the ONLY
	// number in play — it becomes the unit's TimeoutStopSec.
	//
	// Sized against what an Alepha app actually does on SIGTERM: the HTTP
	// server stops accepting and waits out in-flight requests for up to 10
	// seconds, then database pools close and buffered telemetry flushes. 15
	// left almost no margin past the HTTP drain alone.
	stopGrace    = 30 * time.Second
	readyTimeout = 60 * time.Second
	// deployHoldWindow bounds how long requests wait during a deploy. Longer
	// than readyTimeout because the app is down for the unpack and the swap
	// too, not only for its own boot.
	deployHoldWindow = 90 * time.Second
	// defaultBackupInterval is deliberately ON by default. Backups that must be
	// switched on are backups that stay off.
	defaultBackupInterval = 24 * time.Hour
	// defaultKeepReleases bounds how many releases each app keeps on disk.
	//
	// ON by default, for the same reason backups are: nothing removed releases
	// before this, and on a host with twenty apps that is the disk filling up.
	// A full disk does not take down the app being deployed, it takes down every
	// app on the machine plus the backups and Bay's own state writes.
	//
	// TWO: the one being served and the one before it. Not a depth setting —
	// the number the two mechanisms that read releases actually need.
	//
	// The automatic rollback needs exactly one predecessor: a release that will
	// not boot goes back to the one that was demonstrably serving a moment ago,
	// and nothing consults the one before that. And the proxy serves static
	// files from every retained release, so a client holding the previous
	// page's HTML can still fetch its hashed chunks through a deploy — which is
	// a one-deploy window, not five.
	//
	// Bay is not an archive. Lore holds the artifacts, so history on this disk
	// is both duplicated and, worse, unrecoverable: the whole premise is that
	// this VPS can be destroyed and rebuilt in seconds, and anything only
	// stored here is what makes that untrue. Measured on the real host, five
	// releases of one app was 245 MB.
	defaultKeepReleases = 2
	// How long a deploy may take once the artifact is on disk; it no longer
	// follows the client's connection.
	deployTimeout = 30 * time.Minute
	// defaultControlGroup is the unix group whose members may reach the control
	// socket. Membership is the whole authorization: joining it is equivalent to
	// being handed the token.
	defaultControlGroup = "bay-control"
	// How long a new release is watched before it is considered settled.
	// Minutes, not hours: past that a failure is an incident for an operator,
	// and undoing a release that has served correctly is worse than the fault.
	rollbackWindow    = 2 * time.Minute
	rollbackInterval  = 10 * time.Second
	rollbackThreshold = 3
)

// version is stamped at link time by the release workflow:
//
//	go build -ldflags "-X main.version=0.25.0"
//
// "dev" for any locally built binary, which is the honest answer — a hand-built
// binary corresponds to no release.
//
// This exists because "which binary is running?" is the first question when
// something is wrong, and the release/redeploy coupling makes it load-bearing:
// a Bay newer than its releases refuses to start apps whose release predates
// the derived manifest, and the operator needs to see that mismatch.
var version = "dev"

func main() {
	if len(os.Args) < 2 {
		usage()
		os.Exit(2)
	}
	// Asking for help must never do anything. `serve` in particular starts a
	// daemon that binds ports and takes over the state directory, and every
	// parse loop below ignores what it does not recognise — so without this,
	// `bay serve --help` silently boots a server.
	for _, arg := range os.Args[1:] {
		if arg == "--help" || arg == "-h" {
			usage()
			os.Exit(0)
		}
	}
	var err error
	// `serve` binds the socket; for every other command it is the one thing to
	// resolve, and the few that are no client of the control API ignore it.
	if os.Args[1] != "serve" && os.Args[1] != "agent" {
		readControlFlag(os.Args[2:])
	}
	switch os.Args[1] {
	case "agent":
		err = cmdAgent(os.Args[2:])
	case "serve":
		err = cmdServe(os.Args[2:])
	case "deploy":
		err = cmdDeploy(os.Args[2:])
	case "list":
		err = cmdList(os.Args[2:])
	case "status":
		err = cmdStatus(os.Args[2:])
	case "logs":
		err = cmdLogs(os.Args[2:])
	case "remove":
		err = cmdRemove(os.Args[2:])
	case "stop":
		err = cmdStop(os.Args[2:])
	case "start":
		err = cmdStart(os.Args[2:])
	case "config":
		// Named by CONSUMER, not by technology. `s3` vs `storage` said "S3"
		// twice and never said which one an app gets — a distinction you could
		// only recover by reading the source.
		switch {
		case len(os.Args) > 2 && os.Args[2] == "s3:backups":
			err = cmdConfigS3(os.Args[3:])
		case len(os.Args) > 3 && os.Args[2] == "s3:apps" && !strings.HasPrefix(os.Args[3], "--"):
			// `s3:apps <name/env>`: a key for that instance alone.
			err = cmdConfigInstanceStorage(os.Args[3:])
		case len(os.Args) > 2 && os.Args[2] == "s3:apps":
			err = cmdConfigStorage(os.Args[3:])
		case len(os.Args) > 2 && os.Args[2] == "s3":
			err = cmdConfigS3Both(os.Args[3:])
		case len(os.Args) > 2 && os.Args[2] == "backup":
			err = cmdConfigBackup(os.Args[3:])
		case len(os.Args) > 2 && os.Args[2] == "registry-mirror":
			err = cmdConfigMirror(os.Args[3:])
		case len(os.Args) > 2 && os.Args[2] == "jobs":
			err = cmdConfigJobs(os.Args[3:])
		default:
			err = errors.New("usage: bay config (s3|s3:apps|s3:backups) --endpoint … --bucket … | bay config backup " + policyFlagsUsage + " | bay config registry-mirror (HOST|--clear) | bay config jobs (--user NAME|--clear|--copilot-host HOST)")
		}
	case "storage":
		if len(os.Args) > 2 && os.Args[2] == "migrate" {
			err = cmdStorageMigrate(os.Args[3:])
		} else {
			err = errors.New("usage: bay storage migrate <name/env>")
		}
	case "jobs":
		err = cmdJobs(os.Args[2:])
	case "secret":
		switch {
		case len(os.Args) > 2 && os.Args[2] == "replace":
			err = cmdSecretReplace(os.Args[3:])
		default:
			err = errors.New(secretReplaceUsage)
		}
	case "env":
		switch {
		case len(os.Args) > 2 && os.Args[2] == "set":
			err = cmdEnvSet(os.Args[3:])
		case len(os.Args) > 2 && os.Args[2] == "list":
			err = cmdEnvList(os.Args[3:])
		default:
			err = errors.New("usage: bay env (set <name/env> - | list <name/env>)")
		}
	case "connector":
		err = cmdConnector(os.Args[2:])
	case "backup":
		if len(os.Args) > 2 && (os.Args[2] == "list" || os.Args[2] == "restore") {
			err = cmdStackBackup(os.Args[2], os.Args[3:])
		} else if len(os.Args) > 2 && os.Args[2] == "config" {
			err = cmdBackupConfig(os.Args[3:])
		} else if len(os.Args) > 2 && os.Args[2] == "verify" {
			err = cmdBackupVerify(os.Args[3:])
		} else {
			err = cmdBackup(os.Args[2:])
		}
	case "backups":
		err = cmdBackups(os.Args[2:])
	case "restore":
		err = cmdRestore(os.Args[2:])
	case "doctor":
		err = cmdDoctor(os.Args[2:])
	case "runtimes":
		err = cmdRuntimes(os.Args[2:])
	case "harden":
		err = cmdHarden(os.Args[2:])
	case "stack":
		err = cmdStack(os.Args[2:])
	case "version", "--version", "-v":
		fmt.Println(version)
	default:
		usage()
		os.Exit(2)
	}
	if err != nil {
		fmt.Fprintln(os.Stderr, "error:", err)
		os.Exit(1)
	}
}

func usage() {
	fmt.Fprint(os.Stderr, usageText())
}

/*
usageText is what `bay` prints when it does not recognise a command.

Separate from usage() for two reasons. It is testable - os.Stderr is not - and
every default in it is INTERPOLATED from the constant that actually governs the
flag, rather than typed out beside it. The four numbers here had all drifted
from the code at least once, which is the failure mode a help text is uniquely
bad at surfacing: nothing reads it, so nothing notices, and the operator who
does read it is the one person who cannot check.

The durations render the way Go prints a time.Duration, so --backup-interval
reads "24h0m0s" rather than "24h". Uglier, and deliberate: time.ParseDuration
accepts it, so it is a value the operator can copy, and it cannot disagree with
defaultBackupInterval the way a hand-written "24h" did.
*/
func usageText() string {
	return fmt.Sprintf(`bay — Alepha application server

  bay serve   [--root %s] [--addr %s]
              [--base-domain bay.example.com]
              [--tls] [--tls-addr %s] [--acme-ca URL] [--acme-email MAIL]
              [--acme-ca-root FILE.pem]   # trust a private CA (Pebble, step-ca)
              [--acme-http-port N] [--acme-tls-port N]   # challenge ports, default 80/443
              [--control-socket PATH] [--control-group %s]
              [--backup-interval %s]   # 0 disables; needs "bay config s3"
              [--keep-releases %d]   # per app; min 2, the serving one is always kept
  bay agent   [--root DIR]
              # Monitor only: reports CPU, memory and disk to Lore and runs no
              # command. No listener, no Docker, no root needed; the root
              # defaults to ~/.local/state/bay for a plain user. Enrol it with
              # "bay connector set --root DIR <lore-url> <secret>".
  bay deploy  (<app.tar.zst>|-) [--name NAME] [--env ENV] [--domain HOST]...
              [--secrets-file PATH]
              # --secrets-file names a 0600 file of KEY=VALUE lines holding the
              # app's own environment. It is merged into the instance .env
              # BEFORE the release is swapped in, so the app boots with its
              # secrets — there is no window where it runs without them.
              # Bay CONSUMES it: the file is unlinked whether the deploy
              # succeeds or fails. Keys Bay owns are refused. A symlink, a
              # group/world-readable file or a line that is not an assignment
              # is refused too, and the file is left where it is.
              # --name defaults to the artifact's project, and drives BOTH the
              # instance key and the subdomain: one app, one identity
              # --domain is repeatable and accepts a comma-separated list —
              # apex + www are one site. The first is the canonical one.
              # -  reads the artifact from stdin, e.g.
              #    ssh HOST 'bay deploy - --name app' < app.tar.zst
              [--backup-policy JSON|FILE]
              # the app's own backup wishes, e.g. {"enabled":true,
              # "schedule":{"every":"6h"},"retention":{"keep":30}}. Checked
              # before anything is staged: an unknown field, every < 5m or
              # > 31d, keep 0 or > 365 refuse the deploy. Replaced by each
              # deploy; the operator's "bay backup config" still wins.
              [--runtime node|bun]
              # the slice to run, for an artifact built for several runtimes
              # (node, workerd, bun): absent takes the first runnable one in
              # the order the build declared; one the artifact lacks refuses
              # the deploy. Recorded, so a restart runs the same slice.
  bay deploy  <stack>/<env>/<service> (<app.tar.zst>|-|--image REF ...)
              # into a stack's app service: blue/green, only that service
  bay stack ...                   # stacks: see "bay stack" for the commands
  bay deploy  --image REF@sha256:... --port N --name NAME [--health /path]
              [--env ENV] [--domain HOST]... [--secrets-file PATH]
              # an image app: run as its image defines it, by digest only.
              # Ready when --health answers 2xx, else by the image's own
              # HEALTHCHECK, else when the port accepts a connection
  bay list
  bay status  [--json]            # releases, traffic + backup freshness
  bay logs    <name/env> [-n 200] [--since 15m] [--grep RE] [--json]
              # the app container's log
  bay stop    <name/env>          # out of service until "bay start" or a deploy;
                                  # survives a reboot and a bay upgrade
  bay start   <name/env>          # back into service
  bay remove  <name/env> [--purge]  # unregister; data is KEPT unless --purge
  bay version
  bay doctor  [--root /opt/bay/data]
              # can this host run Bay: Docker, cgroup v2, compose, ports
              # 80/443, free disk, and every configured bucket: reachable,
              # backup key held by no app, versioning on the blob bucket,
              # each app's own key still isolated. One line per check;
              # exits 1 on a failure
  bay runtimes                    # pinned runtime images, and what each app runs
              # an app runs its archive in node:<major>-slim / oven/bun:<major>-slim,
              # the major its manifest records; a major Bay lacks is refused
  bay runtimes update             # pull newer digests of every pinned image,
                                  # restart the apps whose image moved
  bay runtimes set <name/env> <image>  # this app's own image, from its next start;
                                  # runtimes update leaves it alone
  bay runtimes clear <name/env>   # back to the image Bay picks
  bay stack env set <stack>/<env> (-|FILE)   # a stack environment's variables,
              # merged from KEY=VALUE lines on stdin; they fill ${VAR} in the
              # compose file and reach app services, from the next stack deploy
  bay stack env list <stack>/<env>   # names only
  bay stack env unset <stack>/<env> KEY...
  bay harden  <name/env> (--relax writable-rootfs[,capabilities] | --clear | --memory 1g|default | --pids 1024|default | --mount /path[:rw][,...]|none)
              # an archive app runs as its own uid, with no capabilities, on a
              # read-only root filesystem (a 64 MB /tmp). --relax lifts one of
              # those for this app only, recorded and flagged by "bay status";
              # the app restarts with it. Image apps keep their image's user.
              # --memory lifts or lowers the 512m ceiling (64m..64g) for this app
  bay config s3:backups --endpoint URL --bucket NAME [--keep N] [--allow-shared-key]
                # where BACKUPS go. Credentials from BAY_S3_ACCESS_KEY /
                # BAY_S3_SECRET_KEY. Never handed to an app: refused if an app
                # already holds it, unless --allow-shared-key.
  bay config s3:apps --endpoint URL --bucket NAME
                # where hosted APPS put their blobs. Credentials from
                # BAY_STORAGE_ACCESS_KEY / BAY_STORAGE_SECRET_KEY. Every app
                # that declares a bucket is given these. Refused if it is the
                # backup key, unless --allow-shared-key.
  bay config s3:apps <name/env> --endpoint URL --bucket NAME [--allow-wide-key] [--moved]
                # a key for THIS app only (same env vars). Bay proves it with S3
                # itself: it must write under apps/<name>-<env>/blobs/ and be
                # REFUSED on the backups and every other app's prefix, or it is
                # not stored. --allow-wide-key stores a key that failed that
                # (R2 scopes tokens per bucket: use one bucket per app there).
                # --moved: you already copied its blobs to the new bucket.
  bay config s3:apps <name/env> (--check|--clear)
                # re-run the isolation proof / fall back to the host-wide key
  bay config s3 --endpoint URL --bucket NAME [--keep N]
                # both of the above, from ONE credential. Convenient and less
                # safe: an app given that key can delete every backup here.
                # Warned about on use, and flagged by "bay status" while it lasts.
  bay config registry-mirror (HOST|--clear)
                # a pull-through mirror for Docker Hub images (rate limits,
                # company policy): postgres:17 is pulled as HOST/library/postgres:17
  bay config jobs [--user NAME|--clear] [--path PATH|--path-reset]
                  [--max-jobs N] [--max-read-jobs N] [--max-chat-jobs N]
                # one-shot jobs from Lore (agent jobs: an agent CLI run on a
                # prompt in a workspace kept under ~/bay-jobs), and how many
                # run at once: those changing code (1 by default), the
                # others beside them (8), and chat sessions (4). As root, they run as the Unix user
                # --user names, never root nor bay's own; as a normal user
                # (bay agent), as that user. --path sets their PATH (the
                # installer records its shell's, before the agent CLIs' own
                # directories); claude and git must be on
                # it. Lore must also allow jobs on the host. ⚠ No sandbox: a
                # job has that user's shell, network and sign-ins here.
  bay jobs workspaces            # the job workspaces under ~<jobs user>/bay-jobs
  bay jobs workspace rm <project>[/<name>]
                # delete a workspace, or every one of a project; refused while
                # a job runs in it. Lore asks for the same when a project is
                # deleted or a quest's build is done with
  bay storage migrate <name/env>  # copy local uploads into the bucket, then
                # repoint the app; local files are KEPT for you to delete
  bay secret replace <name/env> APP_SECRET - [--yes]
                # put a known key back (stdin only): every session is signed
                # out and what the current key sealed is lost. Confirmed,
                # audited; Lore follows on the next deploy from Lore
  bay env set <name/env> (-|FILE)  # merge KEY=VALUE lines into the app's .env
                # Values are read from stdin, never from argv — an argument is
                # visible in "ps" to every user here. Keys Bay owns are
                # REFUSED, not overwritten. A key whose value actually changes
                # restarts the app, because an env var the process never sees
                # has not been set. e.g.
                #    ssh HOST 'bay env set demo/production -' < .env.production
  bay env list <name/env>         # which variables are set, by NAME only
  bay backup  <name/env> [--tag T] # every SQLite file of data/: snapshot + verify +
                                  # upload, then a manifest that names them. A
                                  # tagged backup (a-z0-9-) is never pruned
  bay backup config <name/env> [policy flags] [--on|--off|--inherit-enabled] [--reset]
              # the operator's override for one app. No flag shows every layer
              # and the effective policy; "inherit" hands a field back down.
  bay config backup [policy flags] [--on|--off|--inherit-enabled] [--reset]
              # the host-wide default policy. Precedence, lowest first:
              # built-in (--backup-interval, keep 14) < global < app < operator
              # policy flags (each also takes "inherit"):
              #   schedule  --every 6h | --at 03:00,15:00 | --cron "0 3 * * *"
              #             --tz Europe/Paris --jitter 10m --window 01:00-06:00
              #             --min-gap 1h --on-deploy | --no-on-deploy
              #   retention --keep N --hourly N --daily N --weekly N --monthly N
              #             --yearly N --max-age 400d --keep-pre-deploy N
              #             --keep-tagged true|false --prune bay|lifecycle
              #   test      --verify-every 7d|off
  bay backups <name/env> [--plan] # list what is stored, with kind and file count;
                                  # --plan: what retention keeps or deletes, and why
  bay restore <name/env> [--key K | --at TIME [--tz ZONE]] [--from <name/env>] [--dry-run]
              [--with-key [--yes]]
              # destructive: the newest backup, key/stamp K, or the newest at
              # or before TIME ("2026-10-30 14:00", read in the policy's
              # timezone). --from reads another instance's backups (staging
              # into production). The data replaced is first backed up,
              # tagged pre-restore, and kept aside on disk. --dry-run only
              # verifies the backup and says what would change.
              # The backup's APP_SECRET comes back with its data when the
              # instance has no key of its own, or ran empty until now;
              # --with-key also replaces a key it has (every session signed
              # out), and is refused with --from.
  bay backup verify <name/env> [--key K | --at TIME] | --all
              # restore test: download, checksum and open every database of a
              # backup (the newest by default) without touching the app
  bay restore <name/env> --dismiss # keep the empty db; resume pruning old backups
  bay backup list <stack>/<env> [service]   # a stack's service dumps
  bay backup restore <stack>/<env> <service> <backup> [--from <stack>/<env>] [--yes]
  bay connector set <lore-url> <secret>
                # enrol this machine as a HOST of a Lore instance: "bay
                # serve" dials wss://<host>/ws/estates with the secret and holds
                # it open, so restarts and deploys arrive the instant Lore queues
                # them. The secret is stored 0600 beside state.json and never
                # printed again; http:// is accepted for a loopback host only.
                # Takes effect without restarting "bay serve". Edits the file
                # directly, so it takes --root (or $BAY_ROOT); the socket only
                # tells a running Bay to re-read it.
  bay connector show              # sink, host, connection state; never the secret
  bay connector clear             # forget the sink and the secret: dials nobody

Every command except "serve", "agent", "doctor", "version", "connector" and "stack exec"
is a thin client of the control API. There is no second code path.

That API listens on a unix socket and nothing else. It deploys code, and a stack
it deploys runs containers with the devices and capabilities they ask for, so it
is root-equivalent, and a loopback TCP port with a shared secret is the wrong
shape for that: any process on the host can reach the port, the secret ends up
in a shell history and an environment variable, and a bind-address typo
publishes it to the internet. The socket's authorization is the file mode,
enforced by the kernel: reaching it already requires being root or in the
control group.

Remote access is SSH, and nothing else: reach the host that way and run bay
commands there directly, e.g. "ssh host ./bay deploy app.tar.zst --name app".
Client commands accept --control-socket PATH (or $BAY_SOCKET) and must run on
the Bay host.
`,
		defaultRoot,
		defaultProxyAddr,
		defaultTLSAddr,
		defaultControlGroup,
		defaultBackupInterval,
		defaultKeepReleases,
	)
}

// checkFlags refuses any `--flag` a command does not know.
//
// Every parse loop here is a hand-rolled `switch` that ignores what it does not
// match, so a typo is silent: `--base-domian` starts a Bay with no base domain,
// `--nmae` deploys under the manifest's project instead of the one asked for.
// Both look like success. This is the same reasoning `--backup-interval`
// already applies to its value, applied to the names as well.
//
// `boolFlags` stand alone; `valueFlags` consume the argument after them, which
// is skipped so a value that happens to start with `--` is not mistaken for a
// flag.
func checkFlags(args []string, boolFlags, valueFlags map[string]bool) error {
	for i := 0; i < len(args); i++ {
		arg := args[i]
		if !strings.HasPrefix(arg, "--") {
			continue
		}
		switch {
		case boolFlags[arg]:
		case valueFlags[arg]:
			if i == len(args)-1 {
				return fmt.Errorf("%s needs a value", arg)
			}
			i++
		default:
			return fmt.Errorf("unknown flag %q (run `bay --help`)", arg)
		}
	}
	return nil
}

// ---------------------------------------------------------------------------
// serve
// ---------------------------------------------------------------------------

type server struct {
	// frontDoor is the host's front door as Bay booted with it, from the
	// cached welcome (#E200): it decides the listener set, and a change
	// reloads Bay through the handoff rather than switching in place.
	frontDoor *connector.FrontDoor
	// frontDoorProbe decides whether this Bay can run a front door; the zero
	// value probes the machine.
	frontDoorProbe frontDoorProbe
	// watchFrontDoor is set by `serve`, the one process whose listener set a
	// front door decides: a welcome that changes it reloads Bay
	// (frontdoorlistener.go). frontDoorMu guards frontDoorReloading and
	// frontDoorErr; frontDoorReload replaces handOver in tests.
	watchFrontDoor     bool
	frontDoorMu        sync.Mutex
	frontDoorReloading bool
	frontDoorErr       string
	frontDoorReload    func() error
	// frontDoorLive is what Lore last said, under frontDoorMu: frontDoor is
	// the boot value, which a change of listener set replaces only through a
	// reload. The adopted domains and whether public ports are closed are read
	// here, so they hold from the welcome on, even on a unit that cannot hand
	// over (#Q4874).
	frontDoorLive *connector.FrontDoor
	// replicas runs the cloudflared replicas (#Q4858); nil outside `serve`.
	replicas *frontDoorReplicas
	// controlSocket is where the control API listens, so a granted app can be
	// given write access to exactly that directory and nothing more.
	controlSocket string
	root          string
	store         *state.Store
	runner        runner.Runner
	isolated      bool
	// readyWait overrides readyTimeout for a blue/green candidate when set:
	// tests waiting for a release that never comes up need not wait a minute.
	readyWait time.Duration
	// adoptTimeout overrides adoptWait when set, for the same reason.
	adoptTimeout time.Duration
	// watchWindow and watchEvery override rollbackWindow and rollbackInterval
	// when set: tests of the rollback watch need not sit through two minutes.
	watchWindow time.Duration
	watchEvery  time.Duration
	tls         *tlsconf.Manager
	// tcp holds the raw TCP ports stack services opted into (x-lore.tcp).
	tcp *proxy.TCP
	// probe answers "is this app serving?", which is a different question from
	// "is something listening?" — see internal/health.
	probe *health.Probe
	// router is told when an app is being restarted, so requests wait for the
	// new process instead of failing. Nil in the CLI paths that never serve.
	router *proxy.Proxy
	// backupLocks serialises snapshots of ONE instance across the scheduler,
	// `bay backup` and the console's verb, so two `VACUUM INTO` runs never
	// read the same database at once. Per instance: two different databases
	// are fine at once, and a machine-wide lock here would be the action mutex
	// a backup deliberately stays out of. `backupMu` guards the map only.
	backupMu    sync.Mutex
	backupLocks map[string]*sync.Mutex
	// backupRetries holds, per instance, the scheduled backups failing in a
	// row and when the scheduler may try again. Only the scheduler goroutine
	// touches it; in memory, because a restart retrying at once is fine.
	backupRetries map[string]backupRetry
	// keepReleases is how many releases survive a prune. Zero in the CLI paths
	// that never deploy, where `deploy.Prune` treats it as "delete nothing".
	keepReleases int
	// backupInterval is what `serve` was actually started with, so `bay
	// status` can judge staleness against the schedule that is running rather
	// than the one this binary was compiled with.
	//
	// It reaches `status` over the control API rather than out of the state
	// file: `status` may run as an operator who can reach the socket but not
	// read a root-owned 0600 document, and it needs the server up regardless
	// - every one of its numbers comes from `GET /apps`.
	backupInterval time.Duration
	// connectorStatus is what the dial loop knows about its connection, read
	// by `GET /connector`; connectorReload wakes that loop after a `bay
	// connector set` or `clear`. Both nil in the CLI paths that never serve,
	// where there is no loop to report on and none to wake.
	connectorStatus *connector.Status
	connectorReload chan struct{}
	// events is the spool of what Lore should hear about (backups, restores,
	// the bucket going down); targets watches the backup bucket. Both nil in
	// the CLI paths, where emit and probes are no-ops.
	events  *connector.EventSpool
	targets *targetHealth
	// busy is the instances a deploy or a restore is working on, so one is
	// refused while the other runs (see claimInstance).
	busyMu sync.Mutex
	busy   map[string]string
	// watches holds the cancel of each app's in-flight rollback watch, so a new
	// deploy can supersede the previous one's and a stop can end it. See
	// beginWatch and cancelWatch.
	watchMu sync.Mutex
	watches map[string]context.CancelFunc
	// repoint rewrites an instance's `.env` for blob storage; nil means
	// deploy.RepointStorage. A seam rather than a permission trick because the
	// failure path has to be testable as root, where mode bits mean nothing.
	repoint func(instance, name, env string, storage *state.S3Target) error
	log     *slog.Logger
	// The socket handoff (handoff.go). ledger is the work in flight and the
	// freeze; upgrade starts a successor and waits for it, nil in the CLI
	// paths that never serve; booting is set while this process starts the
	// apps it could not adopt; commands counts the Lore commands still to
	// acknowledge, which a process that handed over waits for before it
	// closes the connection; upgradeMode is how this Bay says it can be
	// upgraded.
	ledger      ledger
	upgrade     func() error
	booting     atomic.Bool
	commands    sync.WaitGroup
	upgradeMode string
}

func cmdServe(args []string) (err error) {
	if runtime.GOOS == "darwin" && version != "dev" {
		// The deploy role is Linux's (#Q4641): systemd, Docker, ports 80 and
		// 443. A Mac runs Bay as the logged-in user, monitor and jobs.
		return errors.New("bay serve, the deploy role, runs on Linux only: on a Mac run bay agent (install.sh installs it as a LaunchAgent)")
	}
	root, addr := defaultRoot, defaultProxyAddr
	tlsAddr, acmeCA, acmeEmail, acmeCARoot := defaultTLSAddr, "", "", ""
	acmeHTTPPort, acmeTLSPort := 0, 0 // 0 = CertMagic defaults, i.e. 80 and 443
	baseDomain := ""
	useTLS := false
	backupInterval := defaultBackupInterval
	badBackupInterval := ""
	keepReleases := defaultKeepReleases
	badKeepReleases := ""
	controlSocket := ""
	controlGroup := defaultControlGroup
	if err := checkFlags(args,
		map[string]bool{"--tls": true},
		map[string]bool{
			"--root": true, "--base-domain": true,
			"--addr": true, "--tls-addr": true,
			"--acme-ca": true, "--acme-email": true, "--acme-ca-root": true,
			"--acme-http-port": true, "--acme-tls-port": true,
			"--control-socket": true, "--control-group": true,
			"--backup-interval": true, "--keep-releases": true,
		}); err != nil {
		return err
	}
	for i, arg := range args {
		if arg == "--tls" {
			useTLS = true
		}
		if i >= len(args)-1 {
			continue
		}
		switch arg {
		case "--root":
			root = args[i+1]
		case "--base-domain":
			baseDomain = args[i+1]
		case "--addr":
			addr = args[i+1]
		case "--tls-addr":
			tlsAddr = args[i+1]
		case "--acme-ca":
			acmeCA = args[i+1]
		case "--acme-email":
			acmeEmail = args[i+1]
		case "--acme-ca-root":
			acmeCARoot = args[i+1]
		case "--acme-http-port":
			// Named, like --keep-releases: a typo used to mean "80" silently,
			// and the CA then validated on the wrong port.
			port, err := strconv.Atoi(args[i+1])
			if err != nil {
				return fmt.Errorf("--acme-http-port: %q is not a port", args[i+1])
			}
			acmeHTTPPort = port
		case "--acme-tls-port":
			port, err := strconv.Atoi(args[i+1])
			if err != nil {
				return fmt.Errorf("--acme-tls-port: %q is not a port", args[i+1])
			}
			acmeTLSPort = port
		case "--control-socket":
			controlSocket = args[i+1]
		case "--control-group":
			controlGroup = args[i+1]
		case "--backup-interval":
			d, parseErr := time.ParseDuration(args[i+1])
			if parseErr == nil {
				backupInterval = d
			} else {
				// Refusing is better than silently falling back to the default:
				// a typo would leave someone believing backups are configured.
				badBackupInterval = args[i+1]
			}
		case "--keep-releases":
			n, parseErr := parseKeepReleases(args[i+1])
			if parseErr == nil {
				keepReleases = n
			} else {
				badKeepReleases = args[i+1]
			}
		}
	}
	if badBackupInterval != "" {
		return fmt.Errorf("--backup-interval %q is not a duration (try 24h, 12h, 0 to disable)", badBackupInterval)
	}
	if badKeepReleases != "" {
		return fmt.Errorf("--keep-releases %q must be a whole number of at least 2 (try 5): automatic rollback needs a previous release to return to, and the serving release is always kept on top", badKeepReleases)
	}
	root, err = filepath.Abs(root)
	if err != nil {
		return err
	}

	if controlSocket == "" {
		controlSocket = filepath.Join(root, "control.sock")
	}

	log := slog.New(slog.NewTextHandler(os.Stdout, &slog.HandlerOptions{Level: slog.LevelInfo}))

	// The socket handoff (handoff.go). Before anything listens: every public
	// listener below is opened through it, so that a successor inherits the
	// socket instead of binding the port again.
	pidFile := pidFilePath()
	upg, err := tableflip.New(tableflip.Options{PIDFile: pidFile, UpgradeTimeout: handoffTimeout})
	if err != nil {
		return fmt.Errorf("socket handoff: %w", err)
	}
	defer upg.Stop()
	// `systemctl reload bay`, through the drop-in's ExecReload. Caught from
	// here on, and acted on once this process is up: an unhandled SIGHUP ends
	// a Go process, and one sent during a slow boot must not.
	reload := make(chan os.Signal, 1)
	signal.Notify(reload, syscall.SIGHUP)
	// A successor is a Bay started by a running one to take over from it.
	successor := upg.HasParent()
	ready := false
	if successor {
		log.Info("taking over from a running bay", "version", version)
		// The parent can only see that its child exited. Tell it why.
		defer func() {
			if err != nil && !ready {
				leaveHandoffError(root, err)
			}
		}()
	}

	store, err := state.Open(filepath.Join(root, "state.json"))
	if err != nil {
		return err
	}
	if baseDomain != "" {
		if err := store.SetBaseDomain(baseDomain); err != nil {
			return err
		}
	}
	// Every app runs in a container (epic E73). No Docker is a refusal to
	// start, not a fallback: a Bay that ran apps as its own children would put
	// every app's secrets and database within reach of every other app, and
	// would do it quietly.
	docker, err := runner.NewDocker("")
	if err != nil {
		return fmt.Errorf("Bay runs every app in Docker, and %w; run `bay doctor` for what to fix", err)
	}
	var sup runner.Runner = docker
	isolated := true
	// The front door decides the listener set, so it is read before anything
	// listens, from what Lore last said (frontdoorlistener.go).
	frontDoor := cachedFrontDoor(root)
	srv := &server{root: root, store: store, runner: sup,
		isolated: isolated, log: log, controlSocket: controlSocket,
		keepReleases: keepReleases, backupInterval: backupInterval,
		probe:           &health.Probe{},
		connectorStatus: connector.NewStatus(), connectorReload: make(chan struct{}, 1),
		events: connector.NewEventSpool(root, 0), targets: newTargetHealth(),
		upgradeMode: detectUpgradeMode(pidFile, successor),
		frontDoor:   frontDoor, frontDoorLive: frontDoor, watchFrontDoor: true}
	/*
		Closed public ports (#Q4874): the host serves HTTP through its tunnel
		only. No certificate is managed, at boot, at deploy or on demand, and
		neither 80 nor 443 is opened. Reopening them, or a front door back to
		`none`, reloads Bay into today's set.
	*/
	openPlain, openTLS := publicListeners(frontDoor, useTLS)
	publicClosed := !openPlain
	if publicClosed {
		log.Info("the front door closed the public ports: no certificate, nothing on 80 or 443",
			"tunnel", frontDoor.TunnelID)
	}
	useTLS = openTLS
	// Said at boot: it is what Lore is told, and what decides whether a reload
	// is taken or refused.
	log.Info("upgrade mode", "mode", srv.upgradeMode, "pidFile", pidFile)
	srv.upgrade = func() error {
		_ = os.Remove(handoffErrorFile(root))
		if err := upg.Upgrade(); err != nil {
			return withHandoffError(root, err)
		}
		return nil
	}

	router := proxy.New(root, store, log)
	srv.router = router
	// Stays nil without TLS, which leaves port 80 the plain router it always was.
	var challenge func(http.Handler) http.Handler
	var tlsSrv *http.Server
	var tlsLn net.Listener

	// TLS is obtained synchronously at startup: a certificate that cannot be
	// issued must surface now, not as a browser warning in three months.
	if useTLS {
		domains := make([]string, 0, len(store.Apps()))
		for _, a := range store.Apps() {
			domains = append(domains, a.Domains...)
		}
		// Trusting a private CA (Pebble, step-ca) is what makes the whole TLS
		// path exercisable without a public domain.
		var roots *x509.CertPool
		if acmeCARoot != "" {
			pem, err := os.ReadFile(acmeCARoot)
			if err != nil {
				return fmt.Errorf("read acme ca root: %w", err)
			}
			roots = x509.NewCertPool()
			if !roots.AppendCertsFromPEM(pem) {
				return errors.New("acme ca root contains no usable certificate")
			}
		}
		mgr, err := tlsconf.New(context.Background(), tlsconf.Options{
			Domains:      domains,
			TrustedRoots: roots,
			Email:        acmeEmail,
			CADirectory:  acmeCA,
			StoragePath:  filepath.Join(root, "certs"),
			// On-demand issuance for subdomains deployed after startup, gated on
			// the app registry: an unknown host must never reach the CA, or a
			// stray DNS record burns the failed-validation quota.
			Allow: store.HasDomain,
			// These must match where the CA is told to look, otherwise the
			// challenge is served on one port and validated on another.
			HTTPPort: acmeHTTPPort,
			TLSPort:  acmeTLSPort,
			// A domain the front door adopted is Cloudflare's to certify.
			Skip:   srv.adopted,
			Logger: log,
		})
		if err != nil {
			return err
		}
		srv.tls = mgr
		// ACME HTTP-01 challenges ride the plain-HTTP listener, answered first;
		// every other request for a registered domain is sent to HTTPS. See
		// portEighty.
		challenge = mgr.HTTPChallengeHandler

		// The challenge handler goes on BOTH listeners. A proxy in front with
		// "Always Use HTTPS" turns the plain-HTTP challenge into a 301, and the
		// CA follows it — so the challenge must also be answerable over TLS,
		// otherwise issuance fails behind Cloudflare and the error says nothing
		// useful.
		tlsSrv = &http.Server{
			Addr:      tlsAddr,
			Handler:   mgr.HTTPChallengeHandler(router),
			TLSConfig: mgr.TLSConfig(),
		}
		if tlsLn, err = upg.Listen("tcp", tlsAddr); err != nil {
			return fmt.Errorf("listen on %s: %w", tlsAddr, err)
		}
		log.Info("tls proxy listening", "addr", tlsAddr, "domains", domains, "inherited", successor)
	}

	var proxySrv *http.Server
	var proxyLn net.Listener
	if !publicClosed {
		proxySrv = &http.Server{Addr: addr, Handler: portEighty(router, challenge, store, tlsAddr)}
		// Fatal, where a failed bind used to be one log line under a Bay that
		// then ran with no proxy: a successor that cannot have the socket must
		// not be told it is ready, and a first process without its port
		// serves nothing.
		if proxyLn, err = upg.Listen("tcp", addr); err != nil {
			return fmt.Errorf("listen on %s: %w", addr, err)
		}
		log.Info("proxy listening", "addr", addr, "inherited", successor)
	}
	/*
		startProxies begins accepting on the public listeners.

		A first process does it at once, as it always has. A successor waits
		until its adopt pass is done: until then the old process accepts, and a
		successor killed for not being ready has then accepted nothing, so its
		death cuts no request.
	*/
	var proxies []*handedServer
	if proxySrv != nil {
		proxies = append(proxies, newHandedServer(proxySrv, proxyLn, false, "proxy", log))
	}
	if tlsSrv != nil {
		proxies = append(proxies, newHandedServer(tlsSrv, tlsLn, true, "tls proxy", log))
	}
	// The front-door listener (#E200), on the gateway of the network only the
	// cloudflared replicas sit on. Never fatal: Bay keeps serving what else it
	// serves, and says why on its inventory.
	var frontDoorSrv *http.Server
	frontDoorLn, err := srv.openFrontDoor(upg.Listen, func() error {
		return docker.EnsureBridgeNetwork(frontdoor.Network, frontdoor.Bridge, frontdoor.Subnet, frontdoor.Gateway)
	})
	if err != nil {
		log.Error("front door", "err", err)
		srv.setFrontDoorError(err.Error())
	} else if frontDoorLn != nil {
		frontDoorSrv = frontDoorServer(router.FrontDoor(frontdoor.ReplicaAddresses()...))
		proxies = append(proxies, newHandedServer(frontDoorSrv, frontDoorLn, false, "front door", log))
		log.Info("front door listening", "addr", frontdoor.ListenAddr(), "tunnel", frontDoor.TunnelID, "inherited", successor)
	}
	// The cloudflared replicas follow the front door from here on: adopted
	// when their containers are the ones Bay would create now, recreated one
	// at a time otherwise, and stopped once the front door is `none`.
	srv.replicas = newFrontDoorReplicas(root, docker, cloudflaredImage(store.RuntimeLocks), func() error {
		return docker.EnsureBridgeNetwork(frontdoor.Network, frontdoor.Bridge, frontdoor.Subnet, frontdoor.Gateway)
	}, log)
	srv.replicas.Apply(frontDoor)
	go srv.replicas.Supervise(context.Background(), replicaSuperviseEvery)
	startProxies := func() {
		for _, p := range proxies {
			go p.serve()
		}
	}
	// The control API listens on a unix socket and nowhere else.
	//
	// It deploys code, and a stack it deploys runs containers with the devices
	// and capabilities they ask for, so it is root-equivalent.
	// A loopback TCP port with a shared secret was the wrong shape for that:
	// every process on the host could reach the port, the secret had to live in
	// a shell history and an environment variable to be usable, and a typo in
	// the bind address published it to the internet. The socket's authorization
	// is the file mode, enforced by the kernel, and reaching it already
	// requires being root or in the control group.
	//
	// Remote access is SSH, not a second door into this socket: an operator (or
	// CI) logs into the host and the bay commands run there are ordinary local
	// clients of this same socket, authorized the same way. Accounts and
	// revocation live entirely in sshd; nothing here has to duplicate them.
	socketSrv := &http.Server{Handler: srv.guardControl(srv.controlMux())}
	// Fatal now that it is the only way in. A Bay that serves traffic but
	// cannot be deployed to, rolled back or stopped is a Bay nobody can fix,
	// and it would fail at the worst possible moment — the next incident.
	//
	// Never inherited: a successor opens it once the old process has closed
	// its own, so one process at a time answers the control API.
	openControl := func() (net.Listener, error) {
		ln, reachableBy, err := control.Listen(controlSocket, controlGroup)
		if err != nil {
			return nil, fmt.Errorf("control socket %s: %w", controlSocket, err)
		}
		// Logged because "who can talk to the root-equivalent API" is the fact an
		// operator should be handed, not have to derive from a mode bit.
		log.Info("control socket listening", "path", controlSocket,
			"auth", "unix permissions", "reachableBy", reachableBy)
		go func() {
			if err := socketSrv.Serve(ln); err != nil && !errors.Is(err, http.ErrServerClosed) {
				log.Error("control socket stopped", "err", err)
			}
		}()
		return ln, nil
	}
	if !successor {
		startProxies()
		ln, err := openControl()
		if err != nil {
			return err
		}
		defer ln.Close()
	}

	// Trim release history BEFORE starting anything, and this order is the whole
	// reason there is a prune at startup at all.
	//
	// An installation that predates the retention policy has every release it
	// has ever deployed still on disk. If the disk is already full, the next
	// deploy fails during the unpack — before it could ever reach the prune that
	// runs after a successful one — so the only code that can free space would
	// never run. Doing it on the way up is what lets a full machine recover
	// without someone SSHing in with `rm -rf`.
	for _, app := range store.Apps() {
		srv.pruneReleases(app)
	}

	// The raw TCP ports of stack services, opened through the handoff like the
	// proxy's own, and before Ready: an inherited socket nobody has asked for
	// by then is closed.
	srv.tcp = proxy.NewTCP(log)
	srv.tcp.Listen = upg.Listen
	srv.syncTCP()

	// The apps. First the ones that need nothing (#Q3742), then Ready, then
	// the ones that need a start: a successor's rollback window must not grow
	// with the number of apps it has to start. See handoff.go.
	srv.booting.Store(true)
	pending := srv.adoptApps()
	if successor {
		startProxies()
	}
	// Writes the PID file too, for systemd to follow the handoff.
	if err := upg.Ready(); err != nil {
		return fmt.Errorf("socket handoff: %w", err)
	}
	ready = true
	if successor {
		go func() {
			srv.startApps(pending)
			srv.booting.Store(false)
		}()
		// The old process drains, then closes its control socket and its Lore
		// connection. Only then does this one open its own.
		waitCtx, cancelWait := context.WithTimeout(context.Background(), 2*time.Minute)
		if err := upg.WaitForParent(waitCtx); err != nil {
			log.Warn("the old bay did not leave cleanly", "err", err)
		}
		cancelWait()
		ln, err := openControl()
		if err != nil {
			return err
		}
		defer ln.Close()
	} else {
		srv.startApps(pending)
		srv.booting.Store(false)
	}

	// Scheduled backups. Started after the apps are up so the first catch-up run
	// snapshots databases that are being served, which is the state a restore has
	// to cope with anyway.
	backupCtx, stopBackups := context.WithCancel(context.Background())
	defer stopBackups()
	go srv.backupLoop(backupCtx, backupInterval)

	// Traffic bookkeeping, drained from the proxy on its own schedule.
	go srv.flushLastSeenLoop(backupCtx)

	// The Lore connection, held open for the life of the process when a sink
	// is configured and inert otherwise; `bay connector set` wakes it through
	// the control socket. Nothing the proxy or an app does waits on it.
	//
	// A context of its own: a process that handed over keeps the connection
	// after its backups have stopped, to acknowledge what it was asked.
	connectorCtx, stopConnector := context.WithCancel(context.Background())
	defer stopConnector()
	go srv.connectorLoop(connectorCtx)

	stop := make(chan os.Signal, 1)
	signal.Notify(stop, syscall.SIGINT, syscall.SIGTERM)
	handedOver := false
wait:
	for {
		select {
		case <-stop:
			break wait
		case <-upg.Exit():
			handedOver = true
			break wait
		case <-reload:
			if srv.upgradeMode == upgradeRestart {
				// systemd would not follow the new process: it would see this
				// one exit, kill the other with the cgroup and start Bay again.
				log.Warn("reload refused: this unit lacks the handoff drop-in ("+handoffDropIn+"), so systemd would restart Bay instead of following the new process",
					"hint", "re-run install.sh with BAY_UPDATE_UNIT=yes")
				continue
			}
			// Not on this goroutine: a handoff waits up to a minute, and a
			// SIGTERM during it must still stop Bay.
			go func() { _ = srv.handOver() }()
		}
	}

	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	if handedOver {
		/*
			The successor is serving on the same sockets. This process stops
			accepting, lets what it is serving finish, and leaves without
			writing anything: the state file is the successor's from the moment
			it read it.
		*/
		log.Info("handed over, draining")
		stopBackups()
		// Not a bare Shutdown, which drops a connection it has accepted and
		// not read yet: see handedServer.
		for _, p := range proxies {
			p.leave(ctx)
		}
		srv.tcp.Drain(ctx)
		_ = socketSrv.Shutdown(ctx)
		// The command that asked for the handoff, if one did, is acknowledged
		// by this process: it is the one holding the connection.
		waitGroup(&srv.commands, 10*time.Second)
		stopConnector()
		log.Info("left to the new process")
		return nil
	}

	log.Info("shutting down")
	// Before draining: a backup in flight holds the app's runtime and would
	// outlive the process it belongs to.
	stopBackups()

	if proxySrv != nil {
		_ = proxySrv.Shutdown(ctx)
	}
	if tlsSrv != nil {
		_ = tlsSrv.Shutdown(ctx)
	}
	if frontDoorSrv != nil {
		_ = frontDoorSrv.Shutdown(ctx)
	}
	_ = socketSrv.Shutdown(ctx)

	// Synchronously, and only once the proxy has drained: anything served during
	// the shutdown window is still traffic, and this is the last moment it can
	// be recorded.
	//
	// Not left to the flush loop's own ctx.Done branch. Cancelling a context
	// only makes a goroutine runnable, so that flush would race `main` returning
	// — and an operator restarting Bay a few times in a row would keep discarding
	// the freshness they are about to go and read.
	srv.flushLastSeen()

	srv.runner.StopAll(stopGrace)
	return nil
}

// waitGroup waits for wg, for at most `limit`.
func waitGroup(wg *sync.WaitGroup, limit time.Duration) {
	done := make(chan struct{})
	go func() {
		wg.Wait()
		close(done)
	}()
	select {
	case <-done:
	case <-time.After(limit):
	}
}

/*
holdDuring makes requests for an app wait, from now until the returned function
is called.

Held from the moment Bay decides to take the app down, NOT from when it brings
it back up. The first version armed this inside `start`, which is after the
stop, after the upload has been unpacked and after the release has been swapped
— so every request in that window still got a 502. Measured: five out of 469
during a real redeploy, all of them `connection refused`, all of them before the
hold existed.

The returned release is safe to call twice, and safe not to call at all: the
deadline is a backstop for the path where Bay dies mid-deploy.
*/
func (s *server) holdDuring(key string) func() {
	if s.router == nil {
		return func() {}
	}
	s.router.HoldFor(key, deployHoldWindow)
	return func() { s.router.Release(key) }
}

// instanceDir is where an app instance's durable state lives — its .env, its
// database, its storage and its releases.
func (s *server) instanceDir(app state.App) string {
	return filepath.Join(s.root, "apps", naming.Instance(app.Name, app.Env))
}

/*
pruneReleases trims an app's release history and reports what it removed.

Never fatal, at either call site. A prune that fails is a disk that fills up
later — something an operator needs to read in the log, not a reason to fail a
deploy that has already succeeded, nor to stop Bay from booting the other apps.

The returned list is handed back to the deploy caller as well as logged. A
retention policy nobody can observe is indistinguishable from releases
vanishing on their own.
*/
func (s *server) pruneReleases(app state.App, protect ...string) []string {
	removed, err := deploy.Prune(s.instanceDir(app), s.keepReleases, protect...)
	if err != nil {
		// Logged alongside whatever was already deleted: a half-completed prune
		// that reports nothing is how disk usage stops adding up.
		s.log.Error("prune releases failed", "app", app.Key(), "removed", removed, "err", err)
	}
	if len(removed) > 0 {
		s.log.Info("pruned old releases",
			"app", app.Key(), "keep", s.keepReleases, "removed", removed)
	}
	return removed
}

// start launches an app and waits for it to answer.
//
// Starting and being ready are different things: routing traffic at a process
// that is still running migrations is exactly the mistake this separation
// prevents.
/*
restoreApps brings previously deployed apps back up after a bay restart.

Except the ones somebody took out of service. Before the flag existed, this
loop was what undid `bay stop` on the next upgrade: the app came back with
nothing saying why, which is the surprise that pages somebody at 3 am. On
systemd the parked unit is already disabled and would stay down through a
REBOOT on its own; this skip is what keeps a Bay RESTART from resurrecting it,
and on the child runner it is the whole mechanism.

A method rather than a loop inside `cmdServe` so a test can run it: `cmdServe`
binds sockets and never returns.

Two passes, and the split is the point. adoptApps leaves alone every app whose
container is already the one Bay would create (#Q3742): before it, a Bay
restart recreated every archive and image app, one at a time, so an upgrade of
the proxy took every site on the host down. startApps then starts what could
not be adopted. A Bay taking over from a running one says it is ready between
the two, so its rollback window does not grow with the number of apps to
start.
*/
func (s *server) restoreApps() {
	s.startApps(s.adoptApps())
}

// pendingStart is an app the adopt pass could not leave alone, and why.
type pendingStart struct {
	app    state.App
	reason string
}

// adoptWait is how long a running container gets to answer before a boot
// stops trusting it and starts it again.
const adoptWait = 5 * time.Second

// adopter is a runner that can tell whether the container it holds for a
// spec is the one it would create now: the Docker runner.
type adopter interface {
	Adoptable(spec runner.Spec) string
}

/*
adoptApps is the first pass of a boot: it adopts every app whose container
needs nothing, and answers the ones that need a start.

It starts nothing and stops nothing, so it is bounded by adoptWait per app
whatever state the host is in.
*/
func (s *server) adoptApps() []pendingStart {
	var pending []pendingStart
	for _, app := range s.store.Apps() {
		if app.Stopped {
			s.log.Info("skipping a stopped app", "app", app.Key(),
				"hint", "bay start "+app.Key())
			continue
		}
		reason := s.adopt(app)
		if reason == "" {
			s.log.Info("app adopted", "app", app.Key(), "port", app.UpstreamPort(), "domain", app.Domain())
			continue
		}
		pending = append(pending, pendingStart{app: app, reason: reason})
	}
	return pending
}

// startApps is the second pass of a boot: every app the first one could not
// adopt goes through start, as all of them did before adoption existed.
func (s *server) startApps(pending []pendingStart) {
	for _, p := range pending {
		if err := s.start(p.app); err != nil {
			s.log.Error("restore failed", "app", p.app.Key(), "reason", p.reason, "err", err)
			continue
		}
		s.log.Info("app started", "app", p.app.Key(), "reason", p.reason)
	}
}

// Why an app goes through start at boot, beside the runner's own reasons
// (runner.NotRunning, NoLabel, SpecChanged, ImageChanged).
const (
	// noAnswer: the container matches, and nothing answers on its port.
	noAnswer = "no answer"
	// notAContainer: a static site, a Compose service, an app service with no
	// artifact yet. start already costs those nothing.
	notAContainer = "not an app container"
)

/*
adopt decides whether a boot may leave an app's container alone: empty when it
may, the reason for a start otherwise.

The container must be the one start would create now (runner.Adoptable: same
definition, same image, running), and it must answer on its port within
adoptWait. Anything else is a start, which is the safe side: a definition that
differs between two Bay versions for the same intent restarts the app once.
*/
func (s *server) adopt(app state.App) string {
	if app.Static || app.ServiceKind == "service" || (app.ServiceKind == "app" && app.Release == "" && app.Image == "") {
		return notAContainer
	}
	ad, ok := s.runner.(adopter)
	if !ok {
		return runner.NotRunning
	}
	spec, _, err := s.specFor(app)
	if err != nil {
		// start will say why, with the app's name on it.
		return runner.SpecChanged
	}
	if reason := ad.Adoptable(spec); reason != "" {
		return reason
	}
	wait := adoptWait
	if s.adoptTimeout > 0 {
		wait = s.adoptTimeout
	}
	if err := s.waitReady(app, app.UpstreamPort(), false, wait); err != nil {
		return noAnswer
	}
	return ""
}

/*
stopInstance takes one instance out of service, durably.

The one implementation behind `bay stop`, the control route and the connector's
`stop` verb, so the CLI, the socket and Lore cannot end up meaning three
different things by the same word.

Two halves, and both are needed. The persisted intent is what the boot loop
reads, and it is what makes the stop survive a Bay upgrade on any runner. The
park is what makes it survive a host reboot on systemd, where an enabled unit
comes back whatever Bay thinks.

⚠️ No `holdDuring`. A stop means the site goes dark on purpose, and holding
requests for ninety seconds before answering 502 is worse than answering 502
now.

⚠️ The intent is recorded FIRST. A park that fails leaves an app that is still
running and is marked stopped, which the next boot corrects; the other order
leaves one that is down and marked running, which nothing corrects.
*/
func (s *server) stopInstance(key string) error {
	if err := s.notRestoring(key); err != nil {
		return err
	}
	app, ok := s.store.Get(key)
	if !ok {
		return fmt.Errorf("unknown app %q", key)
	}
	if app.Static {
		return fmt.Errorf("%s is a static site: it has no process to stop", key)
	}
	if err := s.store.SetStopped(key, true); err != nil {
		return err
	}
	s.cancelWatch(key)
	return s.runner.Park(key, stopGrace)
}

/*
startInstance puts a stopped instance back into service.

Clears the intent, then starts, which on systemd re-enables the unit: `Start`
runs `systemctl enable` before it restarts, so the two halves of a stop are
undone by the two halves of a start.

⚠️ An instance that is already running is left ALONE and reported as started.
`Systemd.Start` runs `systemctl restart`, so calling it here would restart a
healthy app in disguise - a "start" that bounces production is not what anyone
clicking it expects.
*/
func (s *server) startInstance(key string) error {
	if err := s.notRestoring(key); err != nil {
		return err
	}
	app, ok := s.store.Get(key)
	if !ok {
		return fmt.Errorf("unknown app %q", key)
	}
	if app.Static {
		return fmt.Errorf("%s is a static site: it has no process to start", key)
	}
	if err := s.store.SetStopped(key, false); err != nil {
		return err
	}
	if s.runner.Running(key) {
		return nil
	}
	app.Stopped = false
	return s.start(app)
}

func (s *server) start(app state.App) error {
	// A static site has no process. It is serving the moment `current` points at
	// the new release, because the proxy reads the files straight off disk —
	// there is no interpreter to resolve, nothing to supervise, and no port to
	// probe. Readiness is the release switch itself, so a rollback is instant
	// and cannot fail a health check.
	//
	// Checked before the .env is loaded, which is the ordering that matters: a
	// static app has no .env, and letting `LoadEnvFile` see a missing file first
	// would decide the outcome by whatever that function happens to do rather
	// than by anything anyone designed.
	if app.Static {
		s.log.Info("static app ready", "app", app.Key(), "domain", app.Domain())
		return nil
	}

	// A stack service Compose runs is Compose's to start: its restart policy
	// brings it back, and `docker compose up` recreates it. An app service
	// with no artifact yet has nothing to start.
	if app.ServiceKind == "service" {
		if s.runner.Running(app.Key()) {
			return nil
		}
		se, ok := s.store.StackEnv(app.Stack, app.Env)
		if !ok || se.Revision == 0 || se.Stopped {
			return nil
		}
		return stack.StartService(stack.RevisionDir(s.root, app.Stack, app.Env, se.Revision),
			naming.StackProject(app.Stack, app.Env), app.Service)
	}
	if app.ServiceKind == "app" && app.Release == "" && app.Image == "" {
		s.log.Info("app service waits for its first artifact", "app", app.Key())
		return nil
	}

	// In containers, archive and image apps alike.
	if _, inContainers := s.runner.(containerRunner); inContainers {
		spec, choice, err := s.specFor(app)
		if err != nil {
			return err
		}
		if choice.Warning != "" {
			s.log.Warn("runtime image chosen for the app", "app", app.Key(), "image", choice.Ref, "warning", choice.Warning)
		}
		if err := s.runner.Start(spec); err != nil {
			return err
		}
		if err := s.waitReady(app, app.UpstreamPort(), false, readyTimeout); err != nil {
			return fmt.Errorf("%s never became ready: %w", app.Key(), err)
		}
		s.log.Info("app ready", "app", app.Key(), "port", app.UpstreamPort(), "domain", app.Domain())
		return nil
	}

	return fmt.Errorf("%s: Bay runs apps only in containers, and this runner is not one", app.Key())
}

/*
writablePaths lists, and creates, the only host paths an app may write to.

Every one exists because the manifest declared the resource that needs it.
Declaring `$storage` is what grants write access to storage/; not declaring it
denies it. (The manifest key is still `hasBucket` — a wire-format name kept
after the `$bucket` → `$storage` rename; there is no `$bucket` primitive
anymore.) Created up front: a bind mount of a missing directory fails the
container create with a message about the daemon, not about the app.
*/
func (s *server) writablePaths(app state.App, m *manifest.Manifest, instance string) ([]string, error) {
	writable := []string{filepath.Join(instance, "scratch")}
	if m.Resources.Database {
		writable = append(writable, filepath.Join(instance, "data"))
	}
	// An S3-backed app writes its blobs to the bucket, so the directory is dead
	// weight — and a writable path granted "just in case" is one an exploit can
	// use. The manifest says the app needs blob storage; the backend says where,
	// and only one of the two answers needs a directory on this disk.
	if m.Resources.Bucket && app.StorageBackend != deploy.BackendS3 {
		writable = append(writable, filepath.Join(instance, "storage"))
	}
	for _, p := range writable {
		if err := os.MkdirAll(p, 0o755); err != nil {
			return nil, fmt.Errorf("create writable path %s: %w", p, err)
		}
	}
	return writable, nil
}

// ---------------------------------------------------------------------------
// control API — the single contract, consumed by every command but "serve"
// ---------------------------------------------------------------------------

// controlMux builds the routes. Authorization is applied by the caller: unix
// permissions on the socket.
func (s *server) controlMux() *http.ServeMux {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /apps", func(w http.ResponseWriter, _ *http.Request) {
		writeJSON(w, http.StatusOK, s.listApps())
	})
	mux.HandleFunc("POST /apps", s.handleDeploy)
	mux.HandleFunc("DELETE /apps/{name}/{env}", s.handleRemove)
	mux.HandleFunc("POST /apps/{name}/{env}/stop", func(w http.ResponseWriter, r *http.Request) {
		key := r.PathValue("name") + "/" + r.PathValue("env")
		if err := s.stopInstance(key); err != nil {
			writeError(w, http.StatusInternalServerError, err.Error())
			return
		}
		writeJSON(w, http.StatusOK, map[string]string{"stopped": key})
	})
	mux.HandleFunc("POST /apps/{name}/{env}/start", func(w http.ResponseWriter, r *http.Request) {
		key := r.PathValue("name") + "/" + r.PathValue("env")
		if err := s.startInstance(key); err != nil {
			writeError(w, http.StatusInternalServerError, err.Error())
			return
		}
		writeJSON(w, http.StatusOK, map[string]string{"started": key})
	})
	mux.HandleFunc("GET /apps/{name}/{env}/logs", s.handleLogs)
	mux.HandleFunc("PUT /apps/{name}/{env}/runtime-image", s.handleRuntimeImage)
	mux.HandleFunc("PUT /apps/{name}/{env}/relax", s.handleRelax)
	mux.HandleFunc("PUT /apps/{name}/{env}/memory", s.handleMemory)
	mux.HandleFunc("PUT /apps/{name}/{env}/pids", s.handlePids)
	mux.HandleFunc("PUT /apps/{name}/{env}/mounts", s.handleHostMounts)
	s.registerStackRoutes(mux)
	mux.HandleFunc("GET /runtimes", s.handleRuntimes)
	mux.HandleFunc("POST /runtimes/update", s.handleRuntimesUpdate)
	// What this server was started with, for the commands that have to judge
	// against it. `bay status` used the compiled default, so a host backing up
	// every 6 hours was called stale after 24, and one backing up weekly was
	// never called stale at all - the column that exists to notice a stopped
	// schedule was answering about a different schedule.
	mux.HandleFunc("GET /settings", func(w http.ResponseWriter, _ *http.Request) {
		writeJSON(w, http.StatusOK, serverSettings{
			BackupInterval: s.backupInterval.String(),
		})
	})
	s.registerBackupRoutes(mux)
	s.registerStorageRoutes(mux)
	s.registerEnvRoutes(mux)
	s.registerSecretRoutes(mux)
	s.registerConnectorRoutes(mux)
	return mux
}

// maxLogRequest caps how much one call may ask for.
//
// The control API answers in memory and holds a lock nothing else can take
// while it does. Two thousand lines is more than anyone reads at once and small
// enough that a caller asking for a million cannot stall the supervisor.
const maxLogRequest = 2000

// logsResponse distinguishes "not supervised here" from "supervised and quiet".
//
// Two empty results that mean different things: one sends the operator to check
// whether they are on the right machine, the other to check whether the app is
// actually doing anything. An empty array alone cannot say which.
type logsResponse struct {
	Supervised bool `json:"supervised"`
	// Static marks a site served from disk, which is a THIRD empty result. It
	// has no process and never will, so "not supervised by this Bay" — which
	// reads as "you are on the wrong machine" — would send an operator looking
	// for something that does not exist.
	Static bool             `json:"static,omitempty"`
	Lines  []runner.LogLine `json:"lines"`
}

func (s *server) handleLogs(w http.ResponseWriter, r *http.Request) {
	key := r.PathValue("name") + "/" + r.PathValue("env")
	lines := 200
	if raw := r.URL.Query().Get("lines"); raw != "" {
		parsed, err := strconv.Atoi(raw)
		if err != nil || parsed <= 0 {
			writeError(w, http.StatusBadRequest, "lines must be a positive integer")
			return
		}
		lines = min(parsed, maxLogRequest)
	}
	entries, supervised, err := s.runner.Logs(key, lines)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	if entries == nil {
		entries = []runner.LogLine{}
	}
	// Read from the store rather than inferred from the empty result: a static
	// site and an app this Bay has never heard of both come back unsupervised,
	// and only the store can tell them apart.
	app, known := s.store.Get(key)
	writeJSON(w, http.StatusOK, logsResponse{
		Supervised: supervised,
		Static:     known && app.Static,
		Lines:      entries,
	})
}

// serverSettings is what the running `serve` was configured with, for the
// client commands that have to judge against it rather than against whatever
// this binary's defaults happen to be.
//
// A durations-as-strings document on purpose: `time.Duration` marshals as a
// nanosecond integer, which is neither readable in a `curl` nor safe to widen
// later.
type serverSettings struct {
	BackupInterval string `json:"backupInterval"`
}

// listedApp is a registered app plus whether it is actually answering.
//
// The stored record says what was deployed, never what is happening now: after
// `bay stop`, or after a process dies on its own, the list looked exactly like a
// healthy app. An operator reading it could not tell a running site from a dead
// one, which is the first thing the list exists to answer.
//
// Asked of the runner per request rather than written down on stop, so a crash
// reads the same as a deliberate stop — the truth, not the intent.
type listedApp struct {
	state.App
	Running bool `json:"running"`
	// Usage is what the app is costing right now — memory, CPU, restarts.
	// Absent when the supervisor has nothing to say, which is the honest
	// answer for an unsupervised child process or a stopped app. A snapshot,
	// with no history: keeping a series in the orchestrator would mean losing
	// it on every Bay upgrade, so that belongs upstack.
	Usage *runner.Usage `json:"usage,omitempty"`
	// NotBackedUp names the stack volumes this member mounts that no backup
	// hook covers, so a green status line never reads as covering them.
	NotBackedUp []string `json:"notBackedUp,omitempty"`
	// BackupPolicy is the app's effective backup policy, resolved here so
	// `bay status`, the inventory and the scheduler read the same answer.
	// Absent when Bay owns no database for the app.
	BackupPolicy *backuppolicy.Effective `json:"backupPolicy,omitempty"`
}

func (s *server) listApps() []listedApp {
	apps := s.store.Apps()
	// The store holds traffic as of the last flush, up to lastSeenFlushInterval
	// ago. The proxy's unflushed stamps are newer, and without them an app
	// that answered a request seconds after its deploy read "never answered a
	// request" in `bay status` (#Q3152).
	var unflushed map[string]time.Time
	if s.router != nil {
		unflushed = s.router.PeekLastSeen()
	}
	out := make([]listedApp, 0, len(apps))
	for _, app := range apps {
		app.LastRequestAt = newerRequestStamp(app.LastRequestAt, unflushed[app.Key()])
		entry := listedApp{
			App:         app,
			Running:     s.runner.Running(app.Key()),
			NotBackedUp: s.uncoveredFor(app),
		}
		if usage, ok := s.runner.Usage(app.Key()); ok {
			entry.Usage = &usage
		}
		if app.Backups {
			policy := s.effectiveBackupPolicy(app)
			entry.BackupPolicy = &policy
		}
		out = append(out, entry)
	}
	return out
}

// newerRequestStamp returns the later of the stored stamp and an unflushed
// one, in the store's format (RFC3339, UTC, seconds). An unparseable stored
// stamp is kept unless there is an unflushed one to replace it.
func newerRequestStamp(stored string, unflushed time.Time) string {
	if unflushed.IsZero() {
		return stored
	}
	if prev, err := time.Parse(time.RFC3339, stored); err == nil && !unflushed.After(prev) {
		return stored
	}
	return unflushed.UTC().Format(time.RFC3339)
}

func (s *server) handleDeploy(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	name, env := q.Get("name"), q.Get("env")
	// Repeated rather than joined: a hostname cannot contain a comma, but a
	// query parameter can be sent more than once, and letting the URL carry the
	// list keeps the CLI from having to invent an escaping rule.
	domains := q["domain"]
	if env == "" {
		env = "production"
	}
	// A PATH, never a value. The file it names is read, unlinked and merged
	// during provision — see `deploy.ConsumeSecretsFile`. Putting the secrets
	// themselves in a query string would be the argv mistake with extra steps.
	secretsFile := q.Get("secretsFile")

	// An image app: no archive in the body, the image named by digest.
	if image := q.Get("image"); image != "" {
		port, _ := strconv.Atoi(q.Get("port"))
		app, failure := s.deployImage(r.Context(), imageDeployOptions{
			Name: name, Env: env, Domains: domains, Image: image,
			ContainerPort: port, HealthPath: q.Get("health"), SecretsFile: secretsFile,
		})
		if failure != nil {
			writeError(w, failure.Status, failure.Error(), failure.Detail)
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{
			"app":         app,
			"release":     app.Release,
			"url":         "https://" + app.Domain() + "/",
			"healthCheck": app.HealthCheck,
		})
		return
	}

	// The app's own backup policy, validated BEFORE the upload is staged: it is
	// untrusted input written by whoever builds the app, and a deploy that
	// would run with a policy Bay refuses must not start.
	declared, err := declaredBackupPolicy(q.Get("backupPolicy"))
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}

	tmp, err := os.CreateTemp("", "bay-upload-*.tar.zst")
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	defer os.Remove(tmp.Name())
	if _, err := io.Copy(tmp, r.Body); err != nil {
		tmp.Close()
		writeError(w, http.StatusBadRequest, "upload failed: "+err.Error())
		return
	}
	tmp.Close()

	// Detached from the request: once the artifact is uploaded the deploy has
	// to finish whether or not the client is still listening. Bound to the
	// request, the auto-restore was cancelled with a dropped connection (or the
	// CLI's own timeout) and the app booted on the empty database it had just
	// created, which nothing restores a second time.
	ctx, cancel := context.WithTimeout(context.WithoutCancel(r.Context()), deployTimeout)
	defer cancel()
	out, derr := s.deployArtifact(ctx, deployArtifactOptions{
		Artifact: tmp.Name(), Name: name, Env: env, Domains: domains,
		SecretsFile: secretsFile, BackupPolicy: declared, Slice: q.Get("runtime"),
	})
	if derr != nil {
		writeError(w, derr.Status, derr.Error(), derr.Detail)
		return
	}

	writeJSON(w, http.StatusOK, map[string]any{
		"app":             out.Result.App,
		"release":         out.Result.Release,
		"url":             "https://" + out.Result.App.Domain() + "/",
		"restore":         out.Restore,
		"pruned":          out.Pruned,
		"runtime":         out.Runtime,
		"preDeployBackup": out.PreDeployBackup,
		"appSecret":       out.AppSecret,
	})
}

/*
preDeployBackup takes the backup a policy with onDeploy asks for before an
instance is redeployed, tagged pre-deploy so retention keeps those apart.

The policy is resolved with the layer THIS deploy declares, since that is the
one about to take effect: an app turning onDeploy on gets its first one now.

It never stops the deploy. A deploy is how a broken app gets fixed, and a
bucket that is down must not hold that hostage: a failure is logged, recorded
like any failed backup (so `bay status` shows it) and reported in the
deploy's answer. Nil when there is nothing to do: a first deploy, a static
site, a service, an app without a Bay database or without data yet.
*/
func (s *server) preDeployBackup(ctx context.Context, key string, declared *backuppolicy.Policy) map[string]any {
	app, ok := s.store.Get(key)
	if !ok || app.Static || !app.Backups || app.BackupHook != nil {
		return nil
	}
	app.BackupDeclared = declared
	if !s.effectiveBackupPolicy(app).OnDeploy {
		return nil
	}
	if _, dataDir, err := s.appPaths(app); err == nil {
		if files, _, err := backup.DiscoverSQLite(dataDir); err == nil && len(files) == 0 {
			return map[string]any{"skipped": "no database yet in data/"}
		}
	}
	out, err := s.backupInstanceAs(ctx, app, "deploy", backup.TagPreDeploy)
	var refused backupRefused
	if errors.As(err, &refused) {
		return map[string]any{"skipped": refused.Error()}
	}
	if err != nil {
		s.log.Warn("pre-deploy backup failed; deploying anyway", "app", key, "err", err)
		return map[string]any{"error": err.Error(), "deployed": "anyway: a failed backup does not block a deploy"}
	}
	return map[string]any{"key": out.Result.Key, "storedBytes": out.Result.StoredBytes, "pruned": keys(out.Pruned)}
}

// deployArtifactOptions is one deploy, whatever asked for it.
type deployArtifactOptions struct {
	// Artifact is an archive already on local disk. Getting it there is the
	// caller's problem — currently always an upload staged by the control
	// API's deploy handler.
	Artifact string
	Name     string
	Env      string
	Domains  []string
	// MigratedStorage says `bay storage migrate` has already copied this app's
	// local files into the bucket. Set only by that command; a deploy that
	// would otherwise strand files is refused without it.
	MigratedStorage bool
	// SecretsFile is a path on this host holding `KEY=VALUE` lines: the app's
	// own environment, delivered with the deploy so it is in place before the
	// process starts. Consumed — read and unlinked — before anything else
	// happens. Empty for a deploy that carries no configuration.
	SecretsFile string
	// BackupPolicy is the app's declared backup policy, validated at the API
	// boundary. Nil declares nothing.
	BackupPolicy *backuppolicy.Policy
	// KeepBackupPolicy is a deploy whose source cannot carry a policy (an
	// artifact pushed from the Lore console): it keeps the one the last
	// deploy declared instead of reading its silence as "none".
	KeepBackupPolicy bool
	// Slice is the runtime slice the deploy asked for (`--runtime bun`),
	// empty for the artifact's declared order (see deploy.Options.Slice).
	Slice string
	// AppSecretCandidate is the key Lore holds for this copy, pulled only
	// for an instance with no key of its own and passed in memory, never
	// through the secrets file. Used only when the instance has no key
	// before this deploy (see deploy.Options.AppSecretCandidate).
	AppSecretCandidate string
}

// deployOutcome is what a completed deploy has to say for itself.
type deployOutcome struct {
	Result  deploy.Result
	Restore map[string]any
	Pruned  []string
	// PreDeployBackup is what the backup taken before this deploy did, nil
	// when the policy asked for none.
	PreDeployBackup map[string]any
	// Runtime is the image the app now runs on and, when Bay had to decide
	// something the build did not say, why. Reported to whoever deployed,
	// because "it runs on Node 26" is a fact they may not have chosen.
	Runtime *deployRuntime `json:"runtime,omitempty"`
	// AppSecret is where the instance's key came from in this deploy: kept,
	// snapshot, lore or minted; empty for a static site. A minted key over
	// restored data is also a warning, in Restore["warning"].
	AppSecret string `json:"appSecret,omitempty"`
}

// deployRuntime is the runtime part of a deploy's answer.
type deployRuntime struct {
	Image   string `json:"image"`
	Warning string `json:"warning,omitempty"`
}

// deployFailure carries how a deploy failed, not just that it did.
//
// The two cases want opposite handling and always have: a refused artifact is a
// bad build and nothing on the host has moved except the process the deploy
// stopped, while "deployed but would not boot" leaves files on disk, a `current`
// that has already been swapped and a rollback target. Collapsing them into one
// error would lose the release name at exactly the moment someone needs it.
//
// Whichever it is, the status says whether the app is serving. A 400 means the
// artifact was refused and the previous release is up; a 502 means it is not,
// and the message names both what failed and what could not be put back.
// Neither is ever returned before the recovery has been attempted — see
// restoreRefused and restoreUnstartable.
type deployFailure struct {
	Status int
	Err    error
	Detail map[string]any
}

func (e *deployFailure) Error() string { return e.Err.Error() }
func (e *deployFailure) Unwrap() error { return e.Err }

// deployArtifact unpacks, provisions, starts and prunes.
//
// Kept separate from its one production caller — the control API's POST /apps
// handler — so tests can drive the whole deploy sequence directly, without
// going through HTTP. That sequence has five ordering constraints that were
// each learned the hard way: stop before swapping `current`, restore before
// starting, watch before pruning, prune only after the app is proven to boot,
// and never answer a failure before putting the app back.
func (s *server) deployArtifact(ctx context.Context, opts deployArtifactOptions) (*deployOutcome, *deployFailure) {
	key := opts.Name + "/" + opts.Env

	// A restore swapping the database under this deploy would leave an app
	// nobody can describe.
	if holder, ok := s.claimInstance(key, "deploy"); !ok {
		if opts.SecretsFile != "" {
			_ = os.Remove(opts.SecretsFile)
		}
		return nil, &deployFailure{Status: http.StatusConflict, Err: fmt.Errorf("%s is busy (%s): deploy again once it is done", key, holder)}
	}
	defer s.releaseInstance(key)

	// Consumed BEFORE anything moves: before the hold, before the running app
	// is stopped, before a byte is unpacked. A secrets file that is a symlink,
	// world-readable, or full of keys Bay owns is a deploy that must not start
	// — refusing it here costs the caller nothing, while refusing it after the
	// stop would be an outage caused by a validation.
	//
	// A file that reads as secrets is gone either way, so a refused key does not
	// leave plaintext credentials on the disk of the host somebody is about to go
	// and debug. One that does not is left alone: see `ConsumeSecretsFile`.
	var secrets map[string]string
	if opts.SecretsFile != "" {
		parsed, err := deploy.ConsumeSecretsFile(opts.SecretsFile)
		if err != nil {
			return nil, &deployFailure{Status: http.StatusBadRequest, Err: err}
		}
		secrets = parsed
	}

	// A stack member's provision reads its stack's variables, read before anything
	// moves like the secrets: a DATABASE_URL there is the stack's own database
	// (see deploy.Options.StackVars).
	var stackVars map[string]string
	if member, ok := s.store.Get(key); ok && member.Stack != "" {
		vars, err := stack.LoadVars(s.root, member.Stack, member.Env)
		if err != nil {
			return nil, &deployFailure{Status: http.StatusInternalServerError, Err: err}
		}
		stackVars = vars
	}

	if opts.KeepBackupPolicy && opts.BackupPolicy == nil {
		if current, ok := s.store.Get(key); ok {
			opts.BackupPolicy = current.BackupDeclared
		}
	}

	// Before anything moves, so it holds exactly what the outgoing release
	// left; never a reason to refuse the deploy (see preDeployBackup).
	preDeploy := s.preDeployBackup(ctx, key, opts.BackupPolicy)

	// Whether it was serving is read first, because it decides both how this
	// deploy runs and what a failed one has to put back.
	wasRunning := s.runner.Running(key)

	// Blue/green when the app is up in a container: the live container keeps
	// serving through the unpack and the swap, because it runs from the release
	// it was started on (mounted by its resolved path, not through `current`),
	// and the new release is started beside it and switched to only once
	// healthy. Nothing is stopped and nothing is held here; `replace` holds
	// requests for the switch alone.
	_, inContainers := s.runner.(containerRunner)
	blueGreen := inContainers && wasRunning
	if !blueGreen {
		// Requests wait from here rather than 502, and keep waiting through the
		// unpack, the swap and the new process's boot.
		defer s.holdDuring(key)()
		// Stop the previous process before swapping `current` under it.
		_ = s.runner.Stop(key, stopGrace)
	}

	// Before deploy.Run creates the database: any backup from here on may be
	// of that empty file, and auto-restore must not pick it.
	deployStart := time.Now()
	res, err := deploy.Run(deploy.Options{
		Root: s.root, Artifact: opts.Artifact, Name: opts.Name, Env: opts.Env,
		Domains: opts.Domains, BaseDomain: s.store.BaseDomain(),
		// Read per deploy rather than captured at boot, so `bay config s3:apps`
		// takes effect on the next deploy without restarting the proxy — the
		// same contract `backupManager` has.
		// The instance's own key when it has one (`bay config s3:apps
		// <name/env>`), so no other app's credential ever lands in its .env.
		Storage:            s.store.StorageFor(key),
		MigratedStorage:    opts.MigratedStorage,
		Secrets:            secrets,
		StackVars:          stackVars,
		BackupPolicy:       opts.BackupPolicy,
		AppSecretCandidate: opts.AppSecretCandidate,
		Slice:              opts.Slice,
	}, s.store)
	if err != nil {
		if blueGreen {
			// Refused before anything moved: the live container never stopped.
			return nil, &deployFailure{Status: http.StatusBadRequest, Err: err,
				Detail: map[string]any{"running": true}}
		}
		return nil, s.restoreRefused(err)
	}

	// Restore BEFORE starting: the app must open the recovered database, not an
	// empty one that gets swapped under it. And only when Bay just created that
	// empty file — never over an existing database.
	restore := map[string]any{"database": "existing"}
	if res.DatabaseCreated && res.DatabasePath != "" {
		var halfRestored error
		restore, halfRestored = s.maybeAutoRestore(ctx, res.App, res.DatabasePath, deployStart, res.SecretFresh())
		if halfRestored != nil {
			return nil, &deployFailure{Status: http.StatusInternalServerError,
				Err: fmt.Errorf("%s is left stopped: the auto-restore failed half way and could not put the data folder back, so the app is not started on it: %w",
					res.App.Key(), halfRestored),
				Detail: map[string]any{"release": res.Release, "restore": restore}}
		}
	}

	if blueGreen {
		if err := s.replace(res.App); err != nil {
			return nil, s.restoreCandidate(res, restore, err)
		}
	} else if err := s.start(res.App); err != nil {
		return nil, s.restoreUnstartable(res, restore, err)
	}
	if s.tls != nil {
		if err := s.tls.Manage(ctx, res.App.Domains); err != nil {
			s.log.Error("certificate for new domain failed", "domains", res.App.Domains, "err", err)
		}
	}
	// Watched in the background: the deploy has succeeded as far as the caller
	// is concerned, and holding the response open for a minute would make every
	// deploy feel broken. What this catches is the release that boots, answers
	// once, and dies on its first real traffic — which is exactly what a
	// readiness check at deploy time cannot see.
	if res.Previous != "" && res.Previous != res.Release {
		go s.watchAndRollback(res.App, res.Previous)
	}

	// Trimmed only now, after the app has been proven to boot.
	//
	// Pruning before the health check would destroy rollback targets on behalf
	// of a release that turns out not to start — taking away the escape route at
	// exactly the moment it is needed.
	//
	// `res.Previous` is named explicitly rather than left to the keep window,
	// which does not cover it. It is whatever `state.Release` held before this
	// deploy, and an automatic rollback sets that to the previous release
	// chose — so after rollback-then-deploy the target of the watch started just
	// above can sit well outside the kept releases, with `current` already
	// repointed here and no longer protecting it.
	pruned := s.pruneReleases(res.App, res.Previous)

	outcome := &deployOutcome{Result: *res, Restore: restore, Pruned: pruned, PreDeployBackup: preDeploy}
	outcome.AppSecret = s.recordSecretSource(res, restore)
	if _, inContainers := s.runner.(containerRunner); inContainers && !res.App.Static {
		if sel, err := s.runtimeSelection(res.App); err == nil {
			outcome.Runtime = &deployRuntime{Image: sel.Ref, Warning: sel.Warning}
		}
	}
	return outcome, nil
}

/*
restoreRefused answers a deploy whose artifact was refused, for an app that was
not serving: nothing was stopped and nothing is put back.

A running app never reaches here: its deploy is blue/green, and a refused
artifact leaves its container untouched (see deployArtifact). Starting this
one would resurrect something somebody stopped on purpose, or, on a first
deploy, start nothing at all.
*/
func (s *server) restoreRefused(cause error) *deployFailure {
	return &deployFailure{
		Status: http.StatusBadRequest,
		Err:    cause,
		Detail: map[string]any{"running": false},
	}
}

/*
restoreUnstartable rolls a release that will not boot back to its predecessor.

`watchAndRollback` does not cover this, and cannot: it is armed only once `start`
has returned successfully, so a release that never becomes ready has nothing
watching it. By the time this is reached `current` and the store both name the new
release, the process is not running, and no timer will ever put it back — the app
would stay down until somebody noticed — which on a CI-driven deploy is the
problem, not the fix.

Rolled back to what was demonstrably serving a moment ago: the same target and the
same steps the health watch uses, for the same reason. Migrations are forward-only
and stay applied — the known cost of both paths, and the smaller of the two when
the alternative is a site that is down.

The release name is still reported either way: once `current` has moved back it
is the one thing an operator cannot recover from the logs.
*/
func (s *server) restoreUnstartable(
	res *deploy.Result, restore map[string]any, cause error,
) *deployFailure {
	detail := map[string]any{"release": res.Release, "restore": restore}
	key := res.App.Key()

	// A first deploy, or a redeploy of the same release. Nothing to go back to,
	// and saying so is what stops an operator waiting for a rollback that is not
	// coming.
	if res.Previous == "" || res.Previous == res.Release {
		return &deployFailure{
			Status: http.StatusBadGateway,
			Err: fmt.Errorf(
				"%s is DOWN: release %s did not become ready and there is no earlier release to fall back to, see logs/app.log: %w",
				key, res.Release, cause),
			Detail: detail,
		}
	}

	if err := s.rollbackTo(res.App, res.Previous); err != nil {
		s.log.Error("ROLLBACK FAILED — the app is down", "app", key,
			"bad", res.Release, "to", res.Previous, "err", err)
		return &deployFailure{
			Status: http.StatusBadGateway,
			Err: fmt.Errorf(
				"%s is DOWN: release %s did not become ready AND the rollback to %s failed, see logs/app.log: %w (rollback: %w)",
				key, res.Release, res.Previous, cause, err),
			Detail: detail,
		}
	}

	s.log.Warn("release did not become ready, rolled back",
		"app", key, "bad", res.Release, "now", res.Previous, "err", cause)
	detail["rolledBackTo"] = res.Previous
	return &deployFailure{
		Status: http.StatusBadGateway,
		Err: fmt.Errorf(
			"release %s did not become ready and was rolled back to %s, which is serving again, see logs/app.log: %w",
			res.Release, res.Previous, cause),
		Detail: detail,
	}
}

/*
restoreCandidate answers a blue/green deploy whose new container never became
ready.

Nothing went down: the previous container was serving the whole time and still
is. What has moved is `current` and the store, which the deploy pointed at the
new release; both go back, so the next restart starts what is actually serving
rather than the release that just failed.
*/
func (s *server) restoreCandidate(res *deploy.Result, restore map[string]any, cause error) *deployFailure {
	detail := map[string]any{"release": res.Release, "restore": restore, "running": true}
	if res.Previous != "" && res.Previous != res.Release {
		if err := deploy.SwapRelease(s.instanceDir(res.App), res.Previous); err != nil {
			s.log.Error("candidate failed and current could not be put back", "app", res.App.Key(), "err", err)
		} else if err := s.store.SetRelease(res.App.Key(), res.Previous); err != nil {
			s.log.Error("candidate failed, current put back on disk but not in state", "app", res.App.Key(), "err", err)
		}
		detail["rolledBackTo"] = res.Previous
	}
	s.log.Warn("release did not become ready; the previous container kept serving",
		"app", res.App.Key(), "bad", res.Release, "err", cause)
	return &deployFailure{
		Status: http.StatusBadGateway,
		Err: fmt.Errorf("release %s did not become ready and was never switched to; %s kept serving: %w",
			res.Release, res.App.Key(), cause),
		Detail: detail,
	}
}

/*
rollbackTo puts an app back on a release: on disk, in the store, and running.

The order is load-bearing. `current` is what a start reads, so the swap comes
first; the store is what every status call and the next deploy report, so it
follows immediately; starting comes last, because a failure there leaves the app
pointing wholly at the release the caller asked for rather than half at each.

Shared by the deploy path and the health watch on purpose — the same three steps
were written twice, and the second copy would have missed the first fix. The
errors name the consequence rather than the step, because they are read in a log
by somebody who has just been woken up.
*/
func (s *server) rollbackTo(app state.App, release string) error {
	if err := deploy.SwapRelease(s.instanceDir(app), release); err != nil {
		return fmt.Errorf("could not point current at %s, the app is still on %s: %w",
			release, app.Release, err)
	}
	if err := s.store.SetRelease(app.Key(), release); err != nil {
		// Not fatal: the app boots from `current`, which has already moved. Said
		// loudly because from here on every report disagrees with the disk.
		s.log.Error("rolled back on disk but not in state", "app", app.Key(), "err", err)
	}
	app.Release = release
	// In containers the bad release is still serving, so the good one is
	// started beside it and switched to: a rollback costs no request either.
	if _, ok := s.runner.(containerRunner); ok && s.runner.Running(app.Key()) {
		if err := s.replace(app); err != nil {
			return fmt.Errorf("%s is current again but did not start: %w", release, err)
		}
		return nil
	}
	// The bad release's process may still be alive (ready never came, or the
	// health window failed while it kept answering). The systemd runner's
	// restart replaces it; the child runner refuses to start a running key,
	// so every automatic rollback used to fail there with the bad process
	// still serving.
	_ = s.runner.Stop(app.Key(), stopGrace)
	if err := s.start(app); err != nil {
		return fmt.Errorf("%s is current again but did not start: %w", release, err)
	}
	return nil
}

/*
watchAndRollback undoes a release that fails in its first minutes.

Only ever back to the release that was serving a moment ago — the one that was
demonstrably working. Walking further back would be guessing, and each step
takes the app further from what the operator believes is deployed.

Code only. Migrations are forward-only and stay applied, which is why this
window is short: the further a bad release runs, the more likely it has written
something the old code cannot read.
*/
func (s *server) watchAndRollback(app state.App, previous string) {
	// One watch per app. A deploy supersedes whatever was being watched: the
	// old watch is probing a release that is no longer installed, and its
	// verdict — reached against the NEW release's process — would roll back to
	// something older than what the operator just replaced.
	//
	// Observed, not theoretical. Two deploys six seconds apart left two watches
	// running; both saw the same wedged process, and they rolled back in
	// sequence. The second undid the first's correct work and put the app on a
	// release older than the one the deploy had replaced.
	// A static site has no port, so every probe in the window fails and the
	// verdict is always "unhealthy" — the watch would roll back a release that
	// is answering every request off disk perfectly well.
	//
	// This only arms on a REDEPLOY, so it would not have shown up until the
	// second time someone shipped a static site: the deploy that succeeds, then
	// silently reverts a minute later with nothing wrong.
	if app.Static {
		return
	}
	// An image app has no release directory to roll back to; its failed
	// deploys never switch (blue/green), and the record is restored instead.
	if app.Image != "" {
		return
	}

	ctx := s.beginWatch(app.Key())
	defer s.endWatch(ctx, app.Key())

	window, every := rollbackWindow, rollbackInterval
	if s.watchWindow > 0 {
		window = s.watchWindow
	}
	if s.watchEvery > 0 {
		every = s.watchEvery
	}
	verdict := (&health.Watch{
		Probe: s.probe,
		// Read from the store, as the proxy reads it for every request. `app`
		// is the copy the deploy held before its switch, and even a fresh one
		// would go stale: a restart inside the window moves the host port
		// again, and the port it left is closed.
		Port: func() int {
			current, _ := s.store.Get(app.Key())
			return current.UpstreamPort()
		},
		Window:    window,
		Interval:  every,
		Threshold: rollbackThreshold,
	}).Run(ctx)

	if ctx.Err() != nil {
		// Superseded by a newer deploy, whose watch owns this app now, or ended
		// by a stop or a restore (see cancelWatch).
		s.log.Info("watch cancelled by a newer deploy, a stop or a restore",
			"app", app.Key(), "release", app.Release)
		return
	}
	if verdict.Healthy {
		s.log.Info("release held up", "app", app.Key(),
			"release", app.Release, "checks", verdict.Checks)
		return
	}

	// Only roll back what this watch actually deployed. Between the verdict and
	// this line an operator may have deployed or rolled back by hand, and
	// reverting their release to one they never asked for is worse than leaving
	// a bad one running — they are standing right there.
	current, ok := s.store.Get(app.Key())
	if !ok || current.Release != app.Release {
		s.log.Warn("release failed, but the app has already moved on — not rolling back",
			"app", app.Key(), "watched", app.Release, "reason", verdict.Reason)
		return
	}
	// Down on purpose. A stop ends the watch, but it can land just after this
	// verdict was reached, and a rollback ends in a start, which would undo the
	// stop on a release nobody asked for.
	if current.Stopped {
		s.log.Info("app stopped during its watch, not rolling back",
			"app", app.Key(), "release", app.Release)
		return
	}

	s.log.Error("release failed its health window, rolling back",
		"app", app.Key(), "bad", app.Release, "to", previous,
		"reason", verdict.Reason, "checks", verdict.Checks)

	// From `current`, not `app`: a container that is down is started again on
	// the host port it is given, and only the store's is the one the proxy dials.
	if err := s.rollbackTo(current, previous); err != nil {
		// Nothing left to try automatically. Said loudly rather than retried:
		// an app stuck between two releases needs a human, and a loop here
		// would bury the one line that says so. What went wrong is in the
		// error — it names whether the app is still on the bad release or on
		// the old one that would not start.
		s.log.Error("ROLLBACK FAILED — the app is down", "app", app.Key(), "err", err)
		return
	}
	s.log.Warn("rolled back", "app", app.Key(), "now", previous)
}

/*
beginWatch registers this goroutine as the app's only watch.

Cancels whatever was watching that app before returning, so at most one watch
can reach a verdict for a given app at a time.
*/
func (s *server) beginWatch(key string) context.Context {
	s.watchMu.Lock()
	defer s.watchMu.Unlock()
	if s.watches == nil {
		s.watches = map[string]context.CancelFunc{}
	}
	if cancel, ok := s.watches[key]; ok {
		cancel()
	}
	ctx, cancel := context.WithCancel(context.Background())
	s.watches[key] = cancel
	return ctx
}

/*
stopForMaintenance takes an app down for a job that brings it back itself: a
restore, a storage migration.
*/
func (s *server) stopForMaintenance(key string) error {
	s.cancelWatch(key)
	return s.runner.Stop(key, stopGrace)
}

/*
cancelWatch ends the app's rollback watch, if it has one, before somebody takes
the app down on purpose: a stop, a restore, a storage migration.

From the outside each of those is a release that died. Left running, the watch
would start the previous release in the middle of a job, on a database being
swapped, or after a `bay start` whose boot outlasts the threshold, when nothing
says stopped any more. Not armed again afterwards: what comes back is not what
the watch was judging, and somebody is at the controls, so a bad release
restarted inside its window stays theirs to deal with.
*/
func (s *server) cancelWatch(key string) {
	s.watchMu.Lock()
	defer s.watchMu.Unlock()
	if cancel, ok := s.watches[key]; ok {
		cancel()
		delete(s.watches, key)
	}
}

/*
endWatch drops the entry of a watch that ran its course.

⚠️ A cancelled watch has no entry left to drop: whoever cancelled it replaced or
removed it. What is under the key now is a newer watch, and deleting it would
leave that one running where no deploy and no stop can reach it.
*/
func (s *server) endWatch(ctx context.Context, key string) {
	s.watchMu.Lock()
	defer s.watchMu.Unlock()
	if ctx.Err() == nil {
		delete(s.watches, key)
	}
}

// handleRemove stops an app and unregisters it.
//
// Data is KEPT by default — the database, the uploads and the `.env` stay on
// disk. Removing an app from the registry is usually "stop serving this", and a
// command that also destroys data cannot be undone by redeploying. `?purge=yes`
// asks for the destructive version, and says what it deleted.
func (s *server) handleRemove(w http.ResponseWriter, r *http.Request) {
	key := r.PathValue("name") + "/" + r.PathValue("env")
	out, err := s.removeInstance(key, r.URL.Query().Get("purge") == "yes")
	if err != nil {
		code := http.StatusInternalServerError
		if errors.Is(err, errUnknownApp) {
			code = http.StatusNotFound
		}
		writeError(w, code, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"removed": key,
		"domain":  out.Domain,
		"purged":  out.Purged,
		// Said even when nothing was deleted, so "where did my data go" never
		// needs asking.
		"dataKeptAt": map[string]any{"path": out.DataPath, "kept": !out.Purged},
	})
}

// errUnknownApp is what removeInstance answers for a key this Bay does not
// hold, so the control route can say 404 and the connector can say "already
// gone" without matching on a message.
var errUnknownApp = errors.New("unknown app")

// removedInstance is what a removal did: the domain it stopped serving, and
// where the data is (or was).
type removedInstance struct {
	Domain   string
	DataPath string
	Purged   bool
}

/*
removeInstance stops an app and unregisters it, keeping its data unless
`purge`.

One function behind `bay remove` (the control route) and the connector's
`remove` verb, so the two cannot come to mean different things by one word.
The connector never passes `purge`: deleting data is a command run on the
machine (folio #F1455 of the Alepha project).
*/
func (s *server) removeInstance(key string, purge bool) (removedInstance, error) {
	app, existed, err := s.store.Remove(key)
	if err != nil {
		return removedInstance{}, err
	}
	if !existed {
		return removedInstance{}, fmt.Errorf("%w %s", errUnknownApp, key)
	}
	s.cancelWatch(key)
	if err := s.runner.Stop(key, stopGrace); err != nil {
		s.log.Error("stop failed while removing", "app", key, "err", err)
	}

	instance := filepath.Join(s.root, "apps", naming.Instance(app.Name, app.Env))
	out := removedInstance{Domain: app.Domain(), DataPath: instance}
	if purge {
		if err := os.RemoveAll(instance); err != nil {
			return out, fmt.Errorf("purge: %w", err)
		}
		out.Purged = true
	}
	// After the data, so the unix user is never deleted while files it owns
	// are still on disk — the window deleteUser exists to avoid. Logged rather
	// than returned: the app is already out of the registry and no longer
	// served, so failing the request here would report a removal that did
	// happen as one that did not, and the operator would retry against an app
	// that is already gone.
	if err := s.runner.Remove(key, out.Purged); err != nil {
		s.log.Error("uninstall failed while removing", "app", key, "err", err)
	}
	s.log.Info("removed app", "app", key, "domain", out.Domain, "purged", out.Purged)
	return out, nil
}

func writeJSON(w http.ResponseWriter, code int, body any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(code)
	_ = json.NewEncoder(w).Encode(body)
}

// writeError answers with Alepha's HTTP error shape.
//
// `{error, status, message}` — where `error` is the error NAME and `message` is
// the human text. Bay used to put the message in `error`, which is exactly
// where Alepha's `HttpClient` looks for the *name*: any Alepha app calling the
// control API got an `HttpError` with an empty message, and
// the operator lost the one sentence that said what to do — "rebuild with
// `alepha build --runtime=node`", "redeploy the app to migrate it".
//
// One error shape across the whole system, so every Alepha client understands
// Bay for free.
func writeError(w http.ResponseWriter, code int, message string, extra ...map[string]any) {
	body := map[string]any{
		"error":   http.StatusText(code),
		"status":  code,
		"message": message,
	}
	for _, e := range extra {
		for k, v := range e {
			body[k] = v
		}
	}
	writeJSON(w, code, body)
}

// ---------------------------------------------------------------------------
// client commands
// ---------------------------------------------------------------------------

// artifactBody resolves the artifact argument to something the control API can
// be handed.
//
// `-` means stdin, which is what makes a remote deploy one command:
//
//	ssh HOST 'bay deploy - --name app' < app.tar.zst
//
// `/dev/stdin` happens to work for a pipe on Linux, so this is not strictly
// required — but it depends on a /proc coincidence, it is absent on macOS, and
// the failure mode if it ever stops holding is a deploy that uploads an empty
// artifact rather than one that errors. Ten lines is cheaper than that.
//
// The returned closer is always safe to call, so the caller needs no branch.
func artifactBody(artifact string, stdin io.Reader) (io.Reader, func(), error) {
	if artifact == "-" {
		return stdin, func() {}, nil
	}
	f, err := os.Open(artifact)
	if err != nil {
		return nil, func() {}, err
	}
	return f, func() { f.Close() }, nil
}

func cmdDeploy(args []string) error {
	// `bay deploy <stack>/<env>/<service> ...` deploys into a stack's app
	// service: the member app <stack>.<service> in <env>.
	if rewritten, member := memberDeployArgs(args); member {
		args = rewritten
	}
	for _, arg := range args {
		if arg == "--image" {
			return cmdDeployImage(args)
		}
	}
	if len(args) == 0 {
		return errors.New("usage: bay deploy (<app.tar.zst>|-) --name NAME --domain HOST [--env ENV]\n" +
			"  -  reads the artifact from stdin, e.g. ssh HOST 'bay deploy - --name app' < app.tar.zst")
	}
	artifact := args[0]
	if err := checkFlags(args[1:],
		map[string]bool{},
		map[string]bool{"--name": true, "--env": true, "--domain": true,
			"--secrets-file": true, "--control-socket": true, "--backup-policy": true,
			"--runtime": true}); err != nil {
		return err
	}
	name, env := "", "production"
	secretsFile, backupPolicy, slice := "", "", ""
	var domains []string
	for i := 1; i < len(args); i++ {
		if i >= len(args)-1 {
			continue
		}
		switch args[i] {
		case "--name":
			name = args[i+1]
		case "--env":
			env = args[i+1]
		case "--runtime":
			slice = args[i+1]
		case "--secrets-file":
			// Absolute, because the server resolves it. This command runs as the
			// deploying user with cwd $HOME; `bay serve` is a different process
			// with a different working directory, and a relative path would land
			// somewhere neither of them meant.
			abs, err := filepath.Abs(args[i+1])
			if err != nil {
				return err
			}
			secretsFile = abs
		case "--backup-policy":
			raw, err := readBackupPolicyFlag(args[i+1])
			if err != nil {
				return err
			}
			backupPolicy = raw
		case "--domain":
			// Repeatable AND comma-separated, because both shapes turn up: a
			// hand-typed apex plus www, and a value pasted out of a config file.
			// Accepting one and silently ignoring the other is the kind of thing
			// nobody notices until a certificate is missing.
			for _, host := range strings.Split(args[i+1], ",") {
				if host = strings.TrimSpace(host); host != "" {
					domains = append(domains, host)
				}
			}
		}
	}
	body, closeBody, err := artifactBody(artifact, os.Stdin)
	if err != nil {
		return err
	}
	defer closeBody()

	query := neturl.Values{"name": {name}, "env": {env}}
	for _, host := range domains {
		query.Add("domain", host)
	}
	if secretsFile != "" {
		query.Set("secretsFile", secretsFile)
	}
	if backupPolicy != "" {
		query.Set("backupPolicy", backupPolicy)
	}
	if slice != "" {
		query.Set("runtime", slice)
	}
	url := controlHost + "/apps?" + query.Encode()
	res, err := call(http.MethodPost, url, body)
	if err != nil {
		return err
	}
	fmt.Println(res)
	return nil
}

/*
cmdDeployImage deploys an image app:

	bay deploy --image REF@sha256:... --port N [--health /path] --name NAME [--env ENV] [--domain HOST]... [--secrets-file PATH]
*/
func cmdDeployImage(args []string) error {
	if err := checkFlags(args, map[string]bool{},
		map[string]bool{"--image": true, "--port": true, "--health": true, "--name": true, "--env": true,
			"--domain": true, "--secrets-file": true, "--control-socket": true}); err != nil {
		return err
	}
	query := neturl.Values{"env": {"production"}}
	for i := 0; i < len(args)-1; i++ {
		switch args[i] {
		case "--image", "--port", "--health", "--name", "--env":
			query.Set(strings.TrimPrefix(args[i], "--"), args[i+1])
		case "--secrets-file":
			abs, err := filepath.Abs(args[i+1])
			if err != nil {
				return err
			}
			query.Set("secretsFile", abs)
		case "--domain":
			for _, host := range strings.Split(args[i+1], ",") {
				if host = strings.TrimSpace(host); host != "" {
					query.Add("domain", host)
				}
			}
		}
	}
	if query.Get("name") == "" {
		return errors.New("usage: bay deploy --image REF@sha256:... --port N --name NAME [--health /path] [--env ENV] [--domain HOST]")
	}
	res, err := call(http.MethodPost, controlHost+"/apps?"+query.Encode(), nil)
	if err != nil {
		return err
	}
	fmt.Println(res)
	return nil
}

func cmdList([]string) error {
	res, err := call(http.MethodGet, controlHost+"/apps", nil)
	if err != nil {
		return err
	}
	fmt.Println(res)
	return nil
}

// cmdStatus renders what an operator needs to decide whether anything is wrong.
//
// The backup column is the reason this command exists. A schedule that runs is
// not what protects data — noticing that it stopped is — and nobody notices by
// reading JSON. So the age is spelled out, and a stale one is called out rather
// than left for the reader to compute.
func cmdStatus(args []string) error {
	// The server's own schedule, not this binary's default. Overridden below
	// by an explicit `--backup-interval`: someone who states one is asking
	// what WOULD be stale under it, which is a different and legitimate
	// question from what is stale now.
	interval := serveBackupInterval()
	asJSON := false
	for i, arg := range args {
		if arg == "--json" {
			asJSON = true
		}
		if arg == "--backup-interval" && i < len(args)-1 {
			d, err := time.ParseDuration(args[i+1])
			if err != nil {
				return fmt.Errorf("--backup-interval: %q is not a duration", args[i+1])
			}
			interval = d
		}
	}

	raw, err := call(http.MethodGet, controlHost+"/apps", nil)
	if err != nil {
		return err
	}
	// listedApp rather than a struct literal of the fields this command happens
	// to print: the control API is the one contract, and re-declaring a subset
	// here is how a field added on the server silently fails to reach the CLI.
	var apps []listedApp
	if err := json.Unmarshal([]byte(raw), &apps); err != nil {
		return fmt.Errorf("parse control api response: %w", err)
	}
	if len(apps) == 0 {
		if asJSON {
			fmt.Println("[]")
			return nil
		}
		fmt.Println("no apps deployed")
		return nil
	}

	now := time.Now()
	if asJSON {
		return printStatusJSON(apps, now, interval)
	}

	problems := 0
	// Host-wide, printed once above the fleet. `bay config s3` is a decision
	// that outlives the terminal it was made in, so the reminder has to live
	// somewhere an operator returns to rather than only in that command's
	// output.
	if sharedCredentialConfigured() {
		problems++
		fmt.Printf("⚠ apps and backups share ONE credential — any hosted app can delete\n" +
			"  every backup on this host. Split them with `bay config s3:apps`.\n\n")
	}
	for _, a := range apps {
		fmt.Printf("%s/%s\n", a.Name, a.Env)
		fmt.Printf("  domain   %s\n", strings.Join(a.Domains, ", "))
		fmt.Printf("  release  %s\n", a.Release)
		if a.Image != "" {
			check := a.HealthCheck
			if check == "" {
				check = "not yet checked"
			}
			fmt.Printf("  image    %s  (ready by: %s)\n", a.Image, check)
		}
		if a.RuntimeImage != "" {
			fmt.Printf("  runtime  %s  (set by hand; bay runtimes update leaves it alone)\n", a.RuntimeImage)
		}
		if a.MemoryBytes > 0 {
			fmt.Printf("  memory   %d MiB  (set by bay harden --memory; the default is 512)\n", a.MemoryBytes>>20)
		}
		if a.PidsLimit > 0 {
			fmt.Printf("  pids     %d  (set by bay harden --pids; the default is %d)\n", a.PidsLimit, defaultPids)
		}
		for _, m := range a.HostMounts {
			mode := "read-only"
			if !m.ReadOnly {
				mode = "read-write"
			}
			fmt.Printf("  host     %s  (%s, set by bay harden --mount)\n", m.Path, mode)
		}
		if len(a.Relaxed) > 0 {
			problems++
			fmt.Printf("  ⚠ isolation relaxed: %s (bay harden %s/%s --clear restores it)\n", strings.Join(a.Relaxed, ", "), a.Name, a.Env)
		}

		// A registered app that is not running is the loudest thing this
		// command can say, and it used to say nothing at all.
		//
		// Except for a static site, which has no process by design. Saying NOT
		// RUNNING there would be a permanent false alarm on a healthy host.
		if a.Static {
			fmt.Printf("  process  static — served from disk\n")
		} else if !a.Running {
			problems++
			fmt.Printf("  process  ⚠ NOT RUNNING\n")
		} else if u := a.Usage; u != nil {
			fmt.Printf("  process  %s, %s cpu%s\n",
				humanBytes(u.MemoryBytes), time.Duration(u.CPUSeconds*float64(time.Second)).Round(time.Second),
				uptimeSuffix(u.StartedAt, now))
			// Restarts are what distinguishes an app that is up from an app
			// that keeps coming back up. `is-active` cannot tell them apart.
			if u.Restarts > 0 {
				problems++
				fmt.Printf("           ⚠ restarted %d time(s) — check logs/app.log\n", u.Restarts)
			}
		} else {
			fmt.Printf("  process  running\n")
		}

		// Traffic answers the question an operator actually asks once twenty
		// prototypes share a host: which of these is dead? Crons are named on
		// the same line because an app whose whole job is a weekly email serves
		// no requests and would otherwise read as abandoned.
		fmt.Printf("  traffic  %s\n", trafficLine(a, now))

		switch {
		case !a.Backups:
			// Not a warning: there is nothing Bay could have backed up — either the
			// app declares no database, or it supplied its own DATABASE_URL. Bay
			// cannot tell which from here, so the message does not claim a cause it
			// does not know. Said out loud regardless, because "no backup" must
			// never be something the reader infers from an absent line.
			fmt.Printf("  backup   no Bay-managed database — nothing to snapshot\n")
		default:
			every := backupIntervalFor(a, interval)
			stale, _ := schedule.Stale(a.LastBackupAt, now, every)
			age, _ := backupAge(a.LastBackupAt, now)
			switch {
			case a.LastBackupAt == "":
				fmt.Printf("  backup   NEVER\n")
			default:
				fmt.Printf("  backup   %s (%s ago)\n", a.LastBackupAt, age.Round(time.Minute))
			}
			if p := a.BackupPolicy; p != nil {
				fmt.Printf("           %s\n", policyLine(*p))
			}
			if stale {
				problems++
				fmt.Printf("           ⚠ stale: expected every %s\n", backuppolicy.FormatDuration(every))
			}
		}
		if a.LastBackupError != "" {
			problems++
			fmt.Printf("           ⚠ last attempt failed: %s\n", a.LastBackupError)
		}
		switch {
		case a.LastVerifyError != "":
			problems++
			fmt.Printf("           ⚠ restore test failed (%s): %s\n", a.LastVerifyAt, a.LastVerifyError)
		case a.LastVerifyAt != "":
			fmt.Printf("           restore test passed %s\n", a.LastVerifyAt)
		}
		if p := a.RestorePending; p != nil {
			problems++
			fmt.Printf("           ⚠ %s\n", restorePendingProblem(a.Key(), *p))
		}
		if a.BackupHold != "" {
			problems++
			fmt.Printf("           ⚠ scheduled backups are held after a failed restore: %s\n", a.BackupHold)
		}
		if st := a.AppSecret; st != nil && !a.Static {
			lore := ""
			if st.Lore != "" {
				lore = ", Lore " + st.Lore + " at the last deploy"
			}
			fmt.Printf("  key      APP_SECRET %s by %s %s%s\n", st.Source, st.By, st.At, lore)
			if st.Warning != "" {
				problems++
				fmt.Printf("           ⚠ %s\n", st.Warning)
			}
		}
		// Named, not counted as a problem: an unhooked volume is a choice the
		// stack's author made, and a status that always fails is one nobody
		// reads. It is still said on every run.
		for _, v := range a.NotBackedUp {
			fmt.Printf("           not backed up: volume %s (declare x-lore.backup to cover it)\n", v)
		}
		// What is NOT covered even on success, stated on every healthy line:
		// someone reading a green status should know the shape of it before
		// they need it, not after.
		if a.Backups {
			fmt.Printf("           .env is not backed up, APP_SECRET aside: the other secrets come from the deploy\n")
			// Uploads are not in the backup set at all. An app still on local
			// storage therefore has exactly one copy of them, on this disk, and
			// a green backup line must not be read as covering that.
			if a.StorageBackend == deploy.BackendLocal {
				fmt.Printf("           uploads are on this disk ONLY — `bay config s3:apps` to put them in a bucket\n")
			}
		}
		fmt.Println()
	}
	if problems > 0 {
		// Non-zero exit so this is usable from a cron or a monitor without
		// parsing the text.
		return fmt.Errorf("%d problem(s) above", problems)
	}
	return nil
}

// humanBytes renders a byte count an operator can read at a glance.
//
// Rounded to one decimal: the difference between 431.2M and 431.7M has never
// changed anyone's mind, and the extra digits make a column harder to scan.
func humanBytes(n int64) string {
	switch {
	case n >= 1<<30:
		return fmt.Sprintf("%.1fG", float64(n)/(1<<30))
	case n >= 1<<20:
		return fmt.Sprintf("%.0fM", float64(n)/(1<<20))
	case n >= 1<<10:
		return fmt.Sprintf("%.0fK", float64(n)/(1<<10))
	default:
		return fmt.Sprintf("%dB", n)
	}
}

// uptimeSuffix says how long the CURRENT run has lasted.
//
// Empty when systemd did not report a start time rather than printing "up 0s",
// which would read as an app that just restarted.
func uptimeSuffix(startedAt, now time.Time) string {
	if startedAt.IsZero() {
		return ""
	}
	return fmt.Sprintf(", up %s", now.Sub(startedAt).Round(time.Second))
}

// cmdRemove unregisters an app, keeping its data unless asked otherwise.
func cmdRemove(args []string) error {
	key, err := appKey(args, "remove")
	if err != nil {
		return err
	}
	if err := checkFlags(args[1:],
		map[string]bool{"--purge": true},
		map[string]bool{"--control-socket": true}); err != nil {
		return err
	}
	url := controlHost + "/apps/" + key
	for _, arg := range args {
		if arg == "--purge" {
			fmt.Fprintln(os.Stderr,
				"⚠ --purge deletes "+key+"'s database, uploads and .env. This cannot be undone by redeploying.")
			url += "?purge=yes"
		}
	}
	res, err := call(http.MethodDelete, url, nil)
	if err != nil {
		return err
	}
	fmt.Println(res)
	return nil
}

// appKey validates the "name/env" argument shared by the per-app commands.
func appKey(args []string, cmd string) (string, error) {
	if len(args) == 0 {
		return "", errors.New("usage: bay " + cmd + " <name/env>")
	}
	key := args[0]
	if !strings.Contains(key, "/") {
		return "", errors.New("expected <name/env>, got " + key)
	}
	return key, nil
}

/*
cmdStop takes an instance out of service until somebody puts it back.

⚠️ Durable since the console's stop verb landed, and that is a change in what
this command means. It used to be undone by the next reboot (the unit stayed
enabled) and by the next `bay serve` restart (the boot loop started every
stored app). Both are closed now: the intent is persisted and the unit is
disabled, so the way back is `bay start` or a deploy.
*/
func cmdStop(args []string) error {
	key, err := instanceKey(args, "stop")
	if err != nil {
		return err
	}
	res, err := call(http.MethodPost, controlHost+"/apps/"+key+"/stop", nil)
	if err != nil {
		return err
	}
	fmt.Println(res)
	return nil
}

/*
cmdStart puts a stopped instance back into service.

It exists because the stop became durable. Without it an operator over ssh who
stopped an app would have no way back short of a redeploy, and `restart` is not
that way: it refuses an app that is not running, on purpose, because whoever
stopped it owns that decision.
*/
func cmdStart(args []string) error {
	key, err := instanceKey(args, "start")
	if err != nil {
		return err
	}
	res, err := call(http.MethodPost, controlHost+"/apps/"+key+"/start", nil)
	if err != nil {
		return err
	}
	fmt.Println(res)
	return nil
}

// instanceKey reads the `<name/env>` argument these two share, defaulting the
// environment the way `bay stop` always has.
func instanceKey(args []string, cmd string) (string, error) {
	if len(args) == 0 {
		return "", errors.New("usage: bay " + cmd + " <name/env>")
	}
	key := args[0]
	if !strings.Contains(key, "/") {
		key += "/production"
	}
	return key, nil
}

/*
controlHost is the host part of every control-API URL.

The transport dials a unix socket, so the host is never resolved and never
connected to — but net/http still needs the URL to parse, and a request with no
Host header is rejected before it reaches the socket. A name rather than an
address so nothing about this reads as a network destination.
*/
const controlHost = "http://bay"

// readControlFlag extracts `--control-socket PATH` from a client command.
func readControlFlag(args []string) {
	for i, arg := range args {
		if i >= len(args)-1 {
			continue
		}
		if arg == "--control-socket" {
			socketFlag = args[i+1]
		}
	}
}

// dropControlFlag takes `--control-socket PATH`, which readControlFlag has already
// read, out of the arguments of a command that reads them by position.
func dropControlFlag(args []string) []string {
	out := make([]string, 0, len(args))
	for i := 0; i < len(args); i++ {
		if args[i] == "--control-socket" && i < len(args)-1 {
			i++
			continue
		}
		out = append(out, args[i])
	}
	return out
}

// controlSocketPath returns the socket to prefer, if one is reachable.
//
// On the host itself the socket is both the simpler path and the safer one:
// no secret has to be fetched, exported, or left in a shell history. `--control-socket` and $BAY_SOCKET override; otherwise
// ./bay-data/control.sock, then the installer's /run/bay/control.sock (paths.go).
func controlSocketPath() string {
	if p := socketFlag; p != "" {
		return p
	}
	if p := os.Getenv("BAY_SOCKET"); p != "" {
		return p
	}
	// Only the two layouts Bay itself sets up are guessed (#Q3156): a checkout's
	// ./bay-data first, then the installer's unit. A custom --root moves the
	// socket, and silently probing the wrong path would be worse than not
	// probing. Each must be a socket, never just a file.
	if candidate := filepath.Join(defaultRoot, "control.sock"); isSocket(candidate) {
		return candidate
	}
	if isSocket(installerSocket) {
		return installerSocket
	}
	return ""
}

// errNoControlSocket is what call answers when no control socket was found to
// dial, so a caller can tell "nothing to ask" from "asked and refused".
var errNoControlSocket = errors.New("no control socket found")

// controlSocketProbeError returns the first error other than "does not exist"
// met while looking at the two guessed socket paths: a permission error there
// means the socket may well exist, and the server be running, out of sight.
func controlSocketProbeError() error {
	for _, candidate := range []string{filepath.Join(defaultRoot, "control.sock"), installerSocket} {
		if _, err := os.Lstat(candidate); err != nil && !errors.Is(err, os.ErrNotExist) {
			return err
		}
	}
	return nil
}

// socketFlag holds --control-socket for client commands.
var socketFlag string

// controlTransport dials the socket instead of the network. The URL's host is
// ignored by the transport but still has to parse, so callers keep composing
// http://bay/path exactly as before.
func controlTransport(sock string) *http.Transport {
	return &http.Transport{
		DialContext: func(ctx context.Context, _, _ string) (net.Conn, error) {
			return (&net.Dialer{}).DialContext(ctx, "unix", sock)
		},
	}
}

func call(method, url string, body io.Reader) (string, error) {
	client := &http.Client{Timeout: 5 * time.Minute}

	sock := controlSocketPath()
	if sock == "" {
		hint := fmt.Errorf("%w: these commands run on the Bay host, "+
			"as root or as a member of the control group "+
			"(see --control-socket / $BAY_SOCKET). "+
			"For remote deploys, ssh into the Bay host and run bay there", errNoControlSocket)
		// A socket we may not even look at reads as absent to isSocket: say
		// so, since "not found" sends the reader looking for a stopped server.
		if probe := controlSocketProbeError(); probe != nil {
			return "", fmt.Errorf("%w (%w)", hint, probe)
		}
		return "", hint
	}
	client.Transport = controlTransport(sock)

	req, err := http.NewRequest(method, url, body)
	if err != nil {
		return "", err
	}
	res, err := client.Do(req)
	if err != nil {
		return "", fmt.Errorf("control api unreachable (is `bay serve` running?): %w", err)
	}
	defer res.Body.Close()

	raw, err := io.ReadAll(res.Body)
	if err != nil {
		return "", err
	}
	var pretty bytes.Buffer
	if json.Indent(&pretty, raw, "", "  ") == nil {
		raw = pretty.Bytes()
	}
	if res.StatusCode >= 400 {
		// The control API answers Alepha's error shape, so `message` is the
		// sentence written for whoever is reading — print that rather than the
		// whole JSON body.
		var apiErr struct {
			Message string `json:"message"`
		}
		if json.Unmarshal(raw, &apiErr) == nil && apiErr.Message != "" {
			return "", fmt.Errorf("%s: %s", res.Status, apiErr.Message)
		}
		return "", fmt.Errorf("%s: %s", res.Status, raw)
	}
	return string(raw), nil
}

// appKeyArg extracts a "name/env" argument, defaulting the environment.
func appKeyArg(args []string, usage string) (string, error) {
	if len(args) == 0 {
		return "", errors.New("usage: " + usage)
	}
	key := args[0]
	if !strings.Contains(key, "/") {
		key += "/production"
	}
	return key, nil
}

func bytesReader(b []byte) io.Reader { return bytes.NewReader(b) }

// serveBackupInterval asks the running server what it backs up on.
//
// Falls back to the compiled default rather than failing: an older `serve`
// has no `/settings` route, and a status report that refuses to print because
// one column cannot be judged perfectly is worse than one that judges that
// column the way it always used to. Every other number in the report comes
// from a separate call that fails loudly on its own.
func serveBackupInterval() time.Duration {
	raw, err := call(http.MethodGet, controlHost+"/settings", nil)
	if err != nil {
		return defaultBackupInterval
	}
	var settings serverSettings
	if err := json.Unmarshal([]byte(raw), &settings); err != nil {
		return defaultBackupInterval
	}
	d, err := time.ParseDuration(settings.BackupInterval)
	if err != nil {
		return defaultBackupInterval
	}
	return d
}
